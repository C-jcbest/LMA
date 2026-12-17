"""测点与位移工具：按问题取数，返回模型可直接使用的特征；逐点数据按需提供。"""

import asyncio

from langchain_core.tools import tool

from app.agent.numerical import common_period_features, compare_windows, horizontal_direction, window_features
from app.agent.tool_inputs import DisplacementInput, FindStationsInput
from app.agent.tool_protocol import ToolInputError, tool_result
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
_MAX_EVENTS_FOR_MODEL = 5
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

    这些特征由本系统根据平台观测计算，不是监测平台给出的判定。位移单位 mm，速率 mm/day，缺失值为 null 或省略，不是 0。
    可直接按测点名并行查不同时间窗。可选分段比较速率（split_time）或按共同有效时刻对比其他移动站（compare_stations）。
    单站趋势使用本站特征。需要区分共同干扰与局部变化时再选取参照。

    结果字段：
    - reference_m：获取时平台登记的固定参考坐标（m），平台不提供变更历史；为 null 的方向累计偏移未知。
    - quality：按请求采样日历统计到当前时间（evaluated_until 为实际统计终点，未来时刻不算缺测），
      expected_samples 应采数，unavailable_samples 为三向均不可用的时刻数，等于坐标不相容排除数
      coordinate_excluded_samples 加其余缺测数 missing_samples。gaps 和各方向 missing 均已包含坐标排除，
      不重复相加。坐标异常记录的总条数可能含日历外记录。
    - features 按方向（n 北向、e 东向、u 垂向、h 水平合成、d 三维合成）给出：
      count 有效点数；effective_span_hours 首末有效点跨度；
      cum_start_mm / cum_end_mm 窗口首末点相对固定参考的累计偏移；net_change_mm 窗口末点减首点；
      robust_slope_mm_day Theil–Sen 鲁棒速率；trend_supported 样本数、跨度与完整度是否足以把速率当作趋势，
      为 false 时速率只是描述；residual_noise_mm 去趋势后残差的稳健离散，只描述本窗波动，不是仪器精度；
      max_step_mm 相邻采样间最大单步变化的绝对值；gap_crossing_count 跨越缺测的相邻间隔数，这些间隔不计入单步；
      event_count 候选跳变总数（单步明显超出本窗噪声），events 只列前 5 个，level_shift_mm 为其中最大候选的偏移。
    - events 中每个候选跳变：time 跳后首点时刻；step_mm 该单步变化；
      以下偏移都是相对跳前水平（跳前至多 6 个连续点的中位数）的差值，与累计偏移无关：
      level_shift_mm 跳后首点的偏移；followup_shifts_mm 跳后至多 5 个连续观测各自的偏移；
      tail_shift_mm 跳后连续段（到缺测或下一个候选为止）末尾 3 点中位数的偏移，跳后不足 3 点时省略；
      observed_until 跳后连续段的最后时刻；held_until / held_hours 跳后各点与跳后首点之差保持在容差内
      （3 倍噪声与偏移 20% 中的较大者）的最后时刻与时长；later_gap_count 跳后到窗口末尾的缺测段数。
      是维持、回落还是继续变化，据这些数值判断。
    - split：分段比较时各方向的 first / second 两段特征（字段同上），velocity_difference_mm_day 后段减前段速率，
      comparison_supported 两段都满足 trend_supported。
    - common_period：对比时按各测点都有有效观测的同一时刻计算的特征，failures 为未取得数据的测点。
    - horizontal_direction：方位角 azimuth_deg 从正北顺时针，magnitude_mm 为长度；
      cumulative 为相对固定参考的累计水平位移，window_change 为本窗口首末水平变化（地图箭头）。
      两者仅使用北、东分量同时有效的观测，按各自实际时刻解读。
    - points：按 point_columns 标明的列顺序给出时间和固定参考位移 dn/de/du。速率、跳变、净变化已在 features 中。
      自定义分段或同刻差值可将本结果编号直接交给 compute，含对比站的完整序列也可用。
      同一问题的独立窗口可以一起查询。只需要前后段速率时，split_time 在一次查询中同时提供整窗与分段统计。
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
    compact["later_gap_count"] = len(event["later_unknown_intervals"])
    return compact


def _model_feature(feature: dict) -> dict:
    compact = {
        key: _rounded(feature.get(key))
        for key in _FEATURE_FIELDS_FOR_MODEL if feature.get(key) not in (None, [], "")
    }
    events = feature.get("events") or []
    if events:
        compact["events"] = [_model_event(event) for event in events[:_MAX_EVENTS_FOR_MODEL]]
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
        "features": {axis: _model_feature(feature) for axis, feature in features.items()},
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
