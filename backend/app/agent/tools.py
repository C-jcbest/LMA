"""测点与位移工具：按问题取数，返回模型可直接使用的特征；逐点数据按需提供。"""

import asyncio
from collections import Counter
from datetime import datetime, timedelta

from langchain_core.tools import tool

from app.agent.numerical import common_period_features, compare_windows, horizontal_direction, window_features
from app.agent.tool_inputs import DisplacementInput, FindStationsInput
from app.agent.tool_protocol import ToolInputError, tool_result
from app.business_time import TIME_FORMAT
from app.config import get_settings
from app.monitoring_data import (
    BASE_STATION_NOTE,
    BASE_STATION_TYPE,
    DISPLACEMENT_STATION_TYPES,
    STATION_STATUS_TEXT,
    DisplacementSeries,
    displacement_mm,
    match_names,
    monitoring,
    name_key,
    non_displacement_note,
    series_artifact_data,
    station_summary,
)
from app.observations import station_reference

_MAX_REQUESTED_POINTS = 1000
_MAX_EVENTS_FOR_MODEL = 2
_PRIMARY_AXES = frozenset({"n", "e", "u"})
_FEATURE_FIELDS_FOR_MODEL = (
    "metric_name", "count", "begin_time", "end_time", "effective_span_hours",
    "cum_start_mm", "cum_end_mm", "net_change_mm", "robust_slope_mm_day", "trend_supported",
    "residual_noise_mm", "max_step_mm", "max_step_time", "level_shift_mm",
    "event_count", "gap_crossing_count",
)
_EVENT_FIELDS_FOR_MODEL = (
    "time", "step_mm", "level_shift_mm", "followup_shifts_mm", "tail_shift_mm",
    "observed_until", "held_until", "held_hours",
)


@tool(response_format="content_and_artifact", args_schema=FindStationsInput)
async def find_stations(group_name: str | None = None, station_name: str | None = None, station_status: str | None = None):
    """查询有权访问的监测点分组与测点：名称、分组、类型（基准站/移动站）、状态、WGS84 坐标。

    查台账、分组或消除歧义时使用。已知测点名称可直接查询位移，无需先查台账。
    条件都不传时返回全部分组和测点。名称匹配忽略大小写、空格、连字符等分隔符和编号前导零。
    分组请求得到整个分组的测点集合；基准站与中继站没有形变序列。
    """
    async with monitoring() as data:
        groups = await data.groups()
        stations = await data.stations()
    if group_name:
        matched = match_names(groups, group_name, lambda group: group.group_name)
        if not matched:
            raise ToolInputError(f"未找到名称与“{group_name}”相符的分组；可不带条件列出全部分组后确认名称")
        if len(matched) > 1:
            raise ToolInputError(f"匹配到 {len(matched)} 个分组，请确认具体分组：" + "、".join(group.group_name for group in matched[:20]))
        groups = matched
        stations = [station for station in stations if station.group_uuid == matched[0].group_uuid]
    if station_name:
        key = name_key(station_name)
        stations = [station for station in stations if key in name_key(station.station_name)]
    if station_status:
        stations = [station for station in stations if STATION_STATUS_TEXT.get(station.station_status) == station_status]
    return tool_result(
        {
            "total": len(stations),
            "groups": [
                {"group_name": group.group_name, "station_count": group.station_count, "description": group.description}
                for group in groups
            ],
            "stations": [station_summary(station) for station in stations],
        },
        kind="station_list",
    )


@tool(response_format="content_and_artifact", args_schema=DisplacementInput)
async def get_displacement(
    station_name_or_uuid: str,
    begin_time: str,
    end_time: str,
    sampling: str = "hourly",
    sample_times: list[str] | None = None,
    split_time: str | None = None,
    compare_stations: list[str] | None = None,
    include_points: bool | None = None,
):
    """查询移动站任意时间窗的 GNSS 位移，并直接给出数值特征。

    特征由本系统根据平台观测计算，非平台判定。位移单位 mm，速率 mm/day，缺失值为 null 或省略（不是 0）。
    可按测点名并行查多个时间窗；支持 split_time 分段比速率、compare_stations 按共同有效时刻对比移动站。

    返回核心字段：
    - reference_m：平台登记固定参考坐标（m），无变更历史；为 null 的方向累计偏移未知。
    - quality：按请求采样日历统计至 evaluated_until（未来不计缺测）；unavailable_samples = coordinate_excluded_samples + missing_samples。
    - features（n/e/u/h/d）：count、effective_span_hours、cum_start_mm/cum_end_mm（相对固定参考）、net_change_mm（窗末减窗首）、
      robust_slope_mm_day（Theil–Sen 速率）、trend_supported（false 时斜率仅作描述）、residual_noise_mm（本窗波动）、
      max_step_mm/max_step_time、gap_crossing_count（跨缺测不计单步）、event_count 与前 5 个候选跳变 events
      （含单步 step_mm、相对跳前水平的 level_shift_mm/followup_shifts_mm/tail_shift_mm、observed_until、held_until/held_hours、later_gap_count）。
    - split / stage_comparison：显式 split_time 返回完整前后两段；未传 split_time 且跨度 ≥ 28 天时自动附带精简前后段速率对比，用于直接判断是否加速。
    - common_period：对比站按共同有效时刻计算的特征及失败列表。
    - horizontal_direction：水平方位角 azimuth_deg（正北顺时针）与长度 magnitude_mm，含 cumulative 与 window_change。
    - points：点数少时按 point_columns 附逐点位移；无论是否内联，compute 均可按本依据编号读取完整数据与对比站。
    """
    async with monitoring() as data:
        station = await data.resolve_station(station_name_or_uuid)
        note = non_displacement_note(station.station_type)
        if note is not None:
            return note, None
        group_stations = [
            item for item in await data.stations()
            if item.group_uuid == station.group_uuid and item.station_uuid != station.station_uuid
        ]
        others = []
        skipped_peers: dict[str, tuple[str, str]] = {}
        for identifier in dict.fromkeys(compare_stations or []):
            other = await data.resolve_station(identifier)
            if other.station_uuid == station.station_uuid:
                continue
            if other.station_type not in DISPLACEMENT_STATION_TYPES:
                skipped_peers[other.station_uuid] = (other.station_name, "非移动站，无形变序列")
                continue
            others.append(other)
        # 对比站与主站取数互不依赖，共享数据层的并发上限。
        series, *outcomes = await asyncio.gather(
            *(data.displacement(item, begin_time, end_time, sampling, sample_times) for item in [station, *others]),
            return_exceptions=True,
        )
        if isinstance(series, BaseException):
            raise series

    features = window_features(series.observations, station, begin_time, end_time, series.cadence_hours)
    comparisons = {}
    if split_time:
        comparisons.update(_split_comparison(series, split_time))
    if others or skipped_peers:
        comparisons.update(_station_comparison(series, others, outcomes, skipped_peers))

    display = series_artifact_data(series, features=features, comparisons=comparisons, group_stations=group_stations)
    facts = _model_facts(series, features, comparisons, include_points)
    return tool_result(facts, kind="gnss_series", display=display, observed_at=series.acquired_at)


def _split_comparison(series: DisplacementSeries, split_time: str) -> dict:
    station = series.station
    first = [point for point in series.observations if point.data_time < split_time]
    second = [point for point in series.observations if point.data_time >= split_time]
    first_features = window_features(first, station, series.begin_time, split_time, series.cadence_hours, "first_window")
    second_features = window_features(second, station, split_time, series.end_time, series.cadence_hours, "second_window")
    return {axis: compare_windows(first_features[axis], second_features[axis]) for axis in first_features}


def _station_comparison(
    series: DisplacementSeries,
    others,
    outcomes,
    skipped_peers: dict[str, tuple[str, str]] | None = None,
) -> dict:
    observations = {series.station.station_uuid: series.observations}
    names = {series.station.station_uuid: series.station.station_name}
    failures = {}
    for uuid, (peer_name, reason) in (skipped_peers or {}).items():
        names[uuid] = peer_name
        failures[uuid] = reason
    for other, outcome in zip(others, outcomes):
        names[other.station_uuid] = other.station_name
        if isinstance(outcome, BaseException):
            failures[other.station_uuid] = "未取得可用数据"
            observations[other.station_uuid] = []
        else:
            observations[other.station_uuid] = outcome.observations
    return {
        "common_period": {
            axis: common_period_features(observations, axis, cadence_hours=series.cadence_hours)
            for axis in ("n", "e", "u")
        },
        "station_names": names,
        "failures": failures,
        "snapshots": {
            other.station_uuid: [point.as_dict() for point in observations[other.station_uuid]]
            for other in others if other.station_uuid not in failures
        },
        "references": {other.station_uuid: station_reference(other) for other in others},
    }


def _rounded(value):
    if isinstance(value, float):
        return round(value, 3)
    if isinstance(value, list):
        return [_rounded(item) for item in value]
    return value


def _model_event(event: dict) -> dict:
    compact = {key: _rounded(event[key]) for key in _EVENT_FIELDS_FOR_MODEL if event.get(key) is not None}
    if compact.get("observed_until") == compact.get("time"):
        compact.pop("observed_until", None)
    if compact.get("held_hours") == 0 and compact.get("held_until") == compact.get("time"):
        compact.pop("held_until", None)
    compact["later_gap_count"] = len(event["later_unknown_intervals"])
    return compact


def _event_summary(events: list[dict], *, total_count: int, cadence_hours: float | None) -> dict:
    """对全部候选跳变做客观数值汇总，不作平台定性；避免截取前几条时遮蔽整体分布。"""
    def _above_noise(event: dict, field: str) -> bool:
        value = event.get(field)
        if value is None:
            return False
        noise = event.get("noise_mm") or 0.0
        return abs(value) >= max(3.0 * noise, 1.0)

    shifted_holds = [event.get("held_hours") or 0.0 for event in events if _above_noise(event, "level_shift_mm")]
    summary: dict = {
        "total": total_count,
        "zero_hold_count": sum(1 for event in events if (event.get("held_hours") or 0) == 0),
        "max_shifted_held_hours": _rounded(max(shifted_holds) if shifted_holds else 0.0),
        "max_abs_step_mm": _rounded(max(abs(event["step_mm"]) for event in events)),
        "nonzero_tail_shift_count": sum(1 for event in events if _above_noise(event, "tail_shift_mm")),
    }
    if len(events) < total_count:
        summary["summarized_count"] = len(events)
    tail_shifts = [abs(event["tail_shift_mm"]) for event in events if event.get("tail_shift_mm") is not None]
    if tail_shifts:
        summary["max_abs_tail_shift_mm"] = _rounded(max(tail_shifts))
    if cadence_hours is not None and cadence_hours < 24 and len(events) >= 3:
        hour_counts = Counter(str(event["time"])[11:16] for event in events if len(str(event.get("time", ""))) >= 16)
        if hour_counts:
            summary["hour_counts"] = dict(hour_counts.most_common(6))
    return summary


def _select_representative_events(events: list[dict], limit: int) -> list[dict]:
    if len(events) <= limit:
        return events
    ranked = sorted(
        events,
        key=lambda event: (
            abs(event["tail_shift_mm"]) if event.get("tail_shift_mm") is not None else -1.0,
            event.get("held_hours") or 0.0,
            abs(event.get("step_mm") or 0.0),
        ),
        reverse=True,
    )
    selected = ranked[:limit]
    selected.sort(key=lambda event: event.get("time", ""))
    return selected


def _model_feature(feature: dict, *, include_events: bool = True) -> dict:
    compact = {
        key: _rounded(feature.get(key))
        for key in _FEATURE_FIELDS_FOR_MODEL if feature.get(key) not in (None, [], "")
    }
    events = feature.get("events") or []
    if events:
        total_count = feature.get("event_count") or len(events)
        compact["event_summary"] = _event_summary(
            events, total_count=total_count, cadence_hours=feature.get("cadence_hours"),
        )
        if include_events:
            representative = _select_representative_events(events, _MAX_EVENTS_FOR_MODEL)
            compact["events"] = [_model_event(event) for event in representative]
    return compact


def _model_quality(quality: dict) -> dict:
    return {
        "coordinate_note": quality.get("coordinate_note"),
        "expected_samples": quality["expected"],
        "unavailable_samples": quality["missing"],
        "coordinate_excluded_samples": quality["coordinate_excluded"],
        "missing_samples": quality["missing"] - quality["coordinate_excluded"],
        "evaluated_until": quality.get("evaluated_until"),
        "axes": {axis: {"valid": item["valid"], "missing": item["missing"]} for axis, item in quality["axes"].items()},
        "gap_count": quality["gap_count"],
        "gaps": [
            {key: gap[key] for key in ("first_missing_time", "last_missing_time", "missing_count", "boundary")}
            for gap in quality["gaps"][:10]
        ],
    }


def _horizontal_directions(series: DisplacementSeries) -> dict:
    """水平矢量的两个分量必须同时观测。各轴独立统计的起止点可能不同。"""
    shared = [point for point in series.observations if point.n is not None and point.e is not None]
    if not shared:
        return {}
    first, last = shared[0], shared[-1]
    offset = displacement_mm(last, series.reference)
    cumulative = horizontal_direction(offset["dn"], offset["de"])
    change = horizontal_direction((last.n - first.n) * 1000, (last.e - first.e) * 1000)
    directions = {}
    if cumulative:
        directions["cumulative"] = {**cumulative, "time": last.data_time}
    if change:
        directions["window_change"] = {**change, "begin_time": first.data_time, "end_time": last.data_time}
    return directions


def _auto_stage_comparison(series: DisplacementSeries) -> dict | None:
    """长窗口未传 split_time 时自动附带前后段速率对比，避免模型为判断是否加速额外发起一轮计算或查询。"""
    if len(series.observations) < 14:
        return None
    first_dt = datetime.strptime(series.observations[0].data_time, TIME_FORMAT)
    last_dt = datetime.strptime(series.observations[-1].data_time, TIME_FORMAT)
    span_days = (last_dt - first_dt).total_seconds() / 86400
    if span_days < 28:
        return None
    split_dt = last_dt - timedelta(days=30) if span_days >= 45 else first_dt + (last_dt - first_dt) / 2
    split_time = split_dt.strftime(TIME_FORMAT)
    compared = _split_comparison(series, split_time)
    axes = {}
    for axis in ("n", "e", "u", "h"):
        item = compared.get(axis)
        if not item:
            continue
        first_f, second_f = item["first"], item["second"]
        if first_f.get("count", 0) < 2 and second_f.get("count", 0) < 2:
            continue
        axes[axis] = {
            "earlier_slope_mm_day": _rounded(first_f.get("robust_slope_mm_day")),
            "earlier_net_mm": _rounded(first_f.get("net_change_mm")),
            "recent_slope_mm_day": _rounded(second_f.get("robust_slope_mm_day")),
            "recent_net_mm": _rounded(second_f.get("net_change_mm")),
            "velocity_difference_mm_day": _rounded(item.get("velocity_difference_mm_day")),
            "comparison_supported": item.get("comparison_supported", False),
        }
    if not axes:
        return None
    result = {
        "split_time": split_time,
        "earlier_span": f"{series.observations[0].data_time[:10]} 至 {split_time[:10]}",
        "recent_span": f"{split_time[:10]} 至 {series.observations[-1].data_time[:10]}",
        "axes": axes,
    }
    if series.cadence_hours >= 24:
        cutoff_7d = (last_dt - timedelta(days=7)).strftime(TIME_FORMAT)
        tail = [point for point in series.observations if point.data_time >= cutoff_7d]
        if len(tail) >= 3:
            tail_features = window_features(tail, series.station, tail[0].data_time, tail[-1].data_time, series.cadence_hours, "recent_7d")
            recent_7d_axes = {}
            for axis in ("n", "e", "u", "h"):
                tf = tail_features.get(axis)
                if tf and tf.get("net_change_mm") is not None:
                    recent_7d_axes[axis] = {
                        "net_mm": _rounded(tf["net_change_mm"]),
                        "slope_mm_day": _rounded(tf.get("robust_slope_mm_day")),
                    }
            if recent_7d_axes:
                result["recent_7d_same_cadence"] = {
                    "span": f"{tail[0].data_time} 至 {tail[-1].data_time}",
                    "count": len(tail),
                    "axes": recent_7d_axes,
                }
    return result


def _model_facts(series: DisplacementSeries, features: dict, comparisons: dict, include_points: bool | None) -> dict:
    station = series.station
    facts = {
        "station": {
            "station_uuid": station.station_uuid, "station_name": station.station_name, "group_name": station.group_name,
        },
        "window": {
            "begin_time": series.begin_time, "end_time": series.end_time,
            "sampling": series.sampling, "sample_times": series.sample_times, "acquired_at": series.acquired_at,
        },
        "reference_m": series.reference,
        "quality": _model_quality(series.quality),
        "features": {
            axis: _model_feature(feature, include_events=axis in _PRIMARY_AXES)
            for axis, feature in features.items()
        },
    }
    directions = _horizontal_directions(series)
    if directions:
        facts["horizontal_direction"] = directions
    if any(axis in comparisons for axis in features):
        facts["split"] = {
            axis: {
                "first": _model_feature(comparison["first"]), "second": _model_feature(comparison["second"]),
                "velocity_difference_mm_day": _rounded(comparison["velocity_difference_mm_day"]),
                "comparison_supported": comparison["comparison_supported"],
            }
            for axis, comparison in comparisons.items() if axis in features
        }
    else:
        stage = _auto_stage_comparison(series)
        if stage is not None:
            facts["stage_comparison"] = stage
    if "common_period" in comparisons:
        facts["common_period"] = {
            "station_names": comparisons["station_names"],
            "failures": comparisons["failures"],
            "features": {
                axis: {identifier: _model_feature(feature) for identifier, feature in by_station.items()}
                for axis, by_station in comparisons["common_period"].items()
            },
        }

    count = len(series.observations)
    inline_limit = get_settings().agent_inline_points_limit
    if include_points is True and count > _MAX_REQUESTED_POINTS:
        raise ToolInputError(f"本窗口共 {count} 点，逐点返回最多 {_MAX_REQUESTED_POINTS} 点；请缩小窗口，或用 compute 计算所需统计")
    if include_points is True or (include_points is None and count <= inline_limit):
        # 每列只标注一次，保留每个观测时刻和缺测位置，避免随窗口重复输送字段名。
        facts["point_columns"] = ["time", "dn", "de", "du"]
        points = []
        for point in series.observations:
            offsets = displacement_mm(point, series.reference)
            points.append([point.data_time, offsets["dn"], offsets["de"], offsets["du"]])
        facts["points"] = points
        facts["points_unit"] = "mm，相对平台固定参考"
    else:
        facts["points_note"] = f"共 {count} 个有效时刻未逐点返回；需要逐条数值时缩小窗口、传 include_points，或用 compute 计算"
    return facts
