"""巡检初筛：确定性计算产品规则（docs/product/rules.md）第 6 节的数值特征，决定哪些测点值得让智能体调查。

初筛只给出调查优先级，不是调查结论，也不是预警。判定以测点自身噪声为基准
（产品规则第 4 节不采用统一形变阈值）；下面的倍数是初筛灵敏度，需用真实数据校准。
"""

import math
from bisect import bisect_left
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from statistics import median
from typing import Literal, Sequence

from app.beidou.schemas import GnssDataPoint
from app.business_time import TIME_FORMAT
from app.observations import AXIS_NAMES, finite_number, normalize_observations, observation_quality, sampling_calendar, theil_sen_slope

Screening = Literal["建议调查", "未见明显变化", "数据不足", "暂无法分析"]

LONG_WINDOW_DAYS = 90
RECENT_WINDOW_DAYS = 7
ACCELERATION_WINDOW_DAYS = 14

_MIN_VALID_DAYS = 14
_MIN_COMPLETENESS = 0.5
_STALE_AFTER_HOURS = 48

_TREND_NOISE_MULTIPLE = 4.0
_STEP_NOISE_MULTIPLE = 6.0
_ACCELERATION_RATIO = 2.0
_MIN_DIRECTION_CONSISTENCY = 0.7
_DIRECTION_LAG_POINTS = 7
_STEP_PERSISTENCE_POINTS = 5
_MIN_HOLD_DAYS = 1.0
_NOISE_FLOOR_MM = 0.5

_MILLIMETERS_PER_METER = 1000.0
_ROBUST_SIGMA_FACTOR = 1.4826
_MIN_COMMON_MODE_STATIONS = 3
_COMMON_MODE_SHARE = 0.6
_MIN_COMMON_SPIKE_STATIONS = 2
_MAX_COMMON_SPIKE_HOURS_LISTED = 3

_AXIS_NAMES = AXIS_NAMES


@dataclass
class AxisSeries:
    days: list[float]
    values: list[float]
    cadence_days: float = 1.0
    start: datetime | None = None


Window = Literal["long", "recent"]
_WINDOW_PREFIX = {"long": "", "recent": "近 7 天："}


@dataclass
class Finding:
    """一条初筛线索。role=trigger 是建议调查的理由，role=quality 是数据质量说明，两者在界面上分开呈现。

    text 是给人和推荐模型读的完整句子；其余字段供界面按类型、方向和窗口组织，不必再解析句子。
    """
    kind: Literal["trend", "acceleration", "gap_jump", "tail_step", "held_step", "spike", "common_spike", "gap", "data"]
    role: Literal["trigger", "quality"]
    text: str
    axis: str | None = None
    window: Window | None = None
    value_mm: float | None = None
    days: float | None = None
    time: str | None = None


@dataclass
class ScreeningResult:
    screening: Screening
    reasons: list[str] = field(default_factory=list)
    metrics: dict = field(default_factory=dict)
    trend: list[float | None] = field(default_factory=list)
    trend_directions: dict[str, int] = field(default_factory=dict)
    findings: list[Finding] = field(default_factory=list)


def _point_time(point: GnssDataPoint) -> datetime:
    return datetime.strptime(point.data_time, TIME_FORMAT)


def _axis_series(points: Sequence[GnssDataPoint], axis: str, cadence_days: float = 1.0) -> AxisSeries:
    """相对该方向首个有效值的变化（mm）；缺测点不进入序列。"""
    if not points:
        return AxisSeries([], [])
    start = _point_time(points[0])
    days: list[float] = []
    values: list[float] = []
    first: float | None = None
    for point in points:
        value = finite_number(getattr(point, axis))
        if value is None:
            continue
        first = value if first is None else first
        days.append((_point_time(point) - start).total_seconds() / 86400)
        values.append((value - first) * _MILLIMETERS_PER_METER)
    return AxisSeries(days, values, cadence_days, start)


def _robust_sigma(values: Sequence[float]) -> float:
    if not values:
        return _NOISE_FLOOR_MM
    center = median(values)
    return max(_ROBUST_SIGMA_FACTOR * median(abs(value - center) for value in values), _NOISE_FLOOR_MM)


def _direction_consistency(series: AxisSeries, slope: float) -> float:
    """按实际时间比较；长窗七天，近期用四分之一窗跨度，不把七点称为一周。"""
    if len(series.days) < 7 or slope == 0:
        return 0.0
    lag_days = min(7.0, (series.days[-1] - series.days[0]) / 4)
    if lag_days < 3 * series.cadence_days:
        return 0.0
    changes = []
    for index, day in enumerate(series.days):
        later = bisect_left(series.days, day + lag_days)
        if later < len(series.days) and series.days[later] - day <= lag_days + series.cadence_days * 1.5:
            changes.append(series.values[later] - series.values[index])
    return sum(change * slope > 0 for change in changes) / len(changes) if changes else 0.0


@dataclass
class StepHold:
    points: int
    days: float
    returned: bool


def _step_hold(series: AxisSeries, index: int, step: float, adjacent_steps: set[int]) -> StepHold:
    """跳变后连续停在新位置的观测数与时长；遇到缺测即停止计数，returned 表示之后回到了跳变前的水平。"""
    before = series.values[max(0, index - _STEP_PERSISTENCE_POINTS + 1):index + 1]
    level = median(before)
    last = index
    returned = False
    for position in range(index + 1, len(series.values)):
        if position > index + 1 and position - 1 not in adjacent_steps:
            break
        if abs(series.values[position] - level) <= abs(step) / 2:
            returned = True
            break
        last = position
    points = last - index
    days = series.days[last] - series.days[index + 1] if points > 0 else 0.0
    return StepHold(points, days, returned)


def _is_held(hold: StepHold) -> bool:
    return hold.days >= _MIN_HOLD_DAYS and hold.points >= _STEP_PERSISTENCE_POINTS


def _duration_text(days: float) -> str:
    return f"{days:.1f} 天" if days >= 1 else f"{days * 24:.0f} 小时"


def _axis_findings(series: AxisSeries, axis: str, window: Window) -> tuple[list[Finding], int, float, float]:
    """返回 (线索, 趋势方向, 斜率, 噪声)；线索按 role 区分调查理由与数据质量说明。"""
    slope = theil_sen_slope(series.days, series.values)
    residuals = [value - slope * day for day, value in zip(series.days, series.values)]
    noise = _robust_sigma(residuals)
    span = series.days[-1] - series.days[0]
    total_change = slope * span
    name = _AXIS_NAMES[axis]
    prefix = _WINDOW_PREFIX[window]

    findings: list[Finding] = []

    def add(kind, role, text, value_mm=None, days=None, time=None):
        rounded = None if value_mm is None else round(value_mm, 1)
        findings.append(Finding(kind, role, f"{prefix}{text}", axis, window, rounded, days, time))

    def time_at(index: int) -> str | None:
        if series.start is None:
            return None
        return (series.start + timedelta(days=series.days[index])).strftime(TIME_FORMAT)

    direction = 0
    is_trending = (
        abs(total_change) > _TREND_NOISE_MULTIPLE * noise
        and _direction_consistency(series, slope) >= _MIN_DIRECTION_CONSISTENCY
    )
    if is_trending:
        direction = 1 if slope > 0 else -1
        add("trend", "trigger", f"{name} {span:.0f} 天持续同向变化，约 {total_change:+.1f} mm", total_change, round(span))

    comparison_days = min(ACCELERATION_WINDOW_DAYS, span / 2)
    split_day = series.days[-1] - comparison_days
    recent = [(day, value) for day, value in zip(series.days, series.values) if day >= split_day]
    earlier = [(day, value) for day, value in zip(series.days, series.values) if day < split_day]
    if len(recent) >= _DIRECTION_LAG_POINTS and len(earlier) >= _DIRECTION_LAG_POINTS:
        recent_slope = theil_sen_slope(*zip(*recent))
        earlier_slope = theil_sen_slope(*zip(*earlier))
        is_faster = abs(recent_slope) >= _ACCELERATION_RATIO * abs(earlier_slope)
        is_significant = abs(recent_slope) * (recent[-1][0] - recent[0][0]) > _TREND_NOISE_MULTIPLE * noise
        if is_faster and is_significant and recent_slope * earlier_slope >= 0:
            add("acceleration", "trigger", f"{name}近 {round(comparison_days)} 天变化较此前加快",
                days=round(comparison_days, 1))

    steps = [series.values[i + 1] - series.values[i] for i in range(len(series.values) - 1)]
    adjacent = [i for i in range(len(steps))
                if 0 < series.days[i + 1] - series.days[i] <= series.cadence_days * 1.5]
    adjacent_set = set(adjacent)
    if len(adjacent) != len(steps):
        add("gap", "quality", f"{name}存在缺测时段")
    for index, change in enumerate(steps):
        if index not in adjacent_set and abs(change) > _STEP_NOISE_MULTIPLE * noise:
            hold = _step_hold(series, index, change, adjacent_set)
            if _is_held(hold):
                add("gap_jump", "trigger",
                    f"{name}缺测前后偏移约 {change:+.1f} mm，已保持约 {_duration_text(hold.days)}",
                    change, round(hold.days, 1))
            elif not hold.returned:
                add("gap_jump", "quality",
                    f"{name}缺测前后偏移约 {change:+.1f} mm，后续仅 {hold.points} 个观测，待继续观察",
                    change, round(hold.days, 1))
    if adjacent:
        step_noise = _robust_sigma([steps[i] for i in adjacent])
        threshold = _STEP_NOISE_MULTIPLE * step_noise
        candidates = sorted(
            (i for i in adjacent if abs(steps[i]) > threshold),
            key=lambda i: abs(steps[i]),
            reverse=True,
        )
        emitted_held = False
        emitted_spike = False
        emitted_tail = False
        for candidate_index in candidates:
            change = steps[candidate_index]
            hold = _step_hold(series, candidate_index, change, adjacent_set)
            held_days = round(hold.days, 1)
            if _is_held(hold):
                if not emitted_held:
                    ending = "后回落" if hold.returned else ""
                    add("held_step", "trigger",
                        f"{name}出现约 {change:+.1f} mm 台阶，已保持约 {_duration_text(hold.days)}{ending}",
                        change, held_days, time=time_at(candidate_index + 1))
                    emitted_held = True
            elif hold.returned:
                if not emitted_spike:
                    add("spike", "quality", f"{name}出现约 {change:+.1f} mm 瞬时跳点，随后恢复", change,
                        time=time_at(candidate_index + 1))
                    emitted_spike = True
            elif not emitted_tail:
                add("tail_step", "quality",
                    f"{name}末端跳变约 {change:+.1f} mm，后续仅 {hold.points} 个观测（约 {_duration_text(hold.days)}），待继续观察",
                    change, held_days, time=time_at(candidate_index + 1))
                emitted_tail = True
            if emitted_held and emitted_spike and emitted_tail:
                break

    return findings, direction, slope, noise


def _cumulative_offset(points: Sequence[GnssDataPoint], reference: dict[str, float | None]) -> dict | None:
    """各方向使用自身最新有效观测；合成量只使用同刻有效的分量。"""
    ordered = sorted(points, key=lambda point: point.data_time, reverse=True)
    offsets = {}
    observed_at = {}
    components_by_metric = {
        'n': ('n',), 'e': ('e',), 'u': ('u',),
        'h': ('n', 'e'), 'd': ('n', 'e', 'u'),
    }
    for metric, components in components_by_metric.items():
        offsets[metric] = None
        observed_at[metric] = None
        if any(finite_number(reference.get(axis)) is None for axis in components):
            continue
        latest = next((point for point in ordered
                       if all(finite_number(getattr(point, axis)) is not None for axis in components)), None)
        if latest is None:
            continue
        changes = [(finite_number(getattr(latest, axis)) - finite_number(reference[axis])) * 1000
                   for axis in components]
        value = changes[0] if len(components) == 1 else math.sqrt(sum(change ** 2 for change in changes))
        offsets[metric] = round(value, 1)
        observed_at[metric] = latest.data_time
    valid_times = [time for time in observed_at.values() if time is not None]
    if not valid_times:
        return None
    return {**offsets, 'observed_at': max(valid_times), 'observed_at_by_metric': observed_at}


def _horizontal_trend(points, now: datetime) -> list[float | None]:
    """按完整日历保留断点，以首个北东共同有效的时刻为相对起点。"""
    calendar = sampling_calendar(
        (now - timedelta(days=LONG_WINDOW_DAYS)).strftime(TIME_FORMAT),
        now.strftime(TIME_FORMAT), sample_times=["15:00"],
    )
    by_time = {point.data_time: point for point in points}
    origin = None
    trend = []
    for moment in calendar:
        point = by_time.get(moment)
        if point is None or point.n is None or point.e is None:
            trend.append(None)
            continue
        if origin is None:
            origin = point
        distance = math.hypot(point.n - origin.n, point.e - origin.e)
        trend.append(round(distance * _MILLIMETERS_PER_METER, 2))
    return trend


def _window_points(points: Sequence[GnssDataPoint], start: datetime, end: datetime) -> tuple[list[GnssDataPoint], int]:
    """重复时间无法确定哪个观测可信，整个时间戳剔除，不以输入顺序选值。"""
    normalized, cleaning = normalize_observations(points, start.strftime(TIME_FORMAT), end.strftime(TIME_FORMAT))
    return normalized, cleaning["duplicate_records"]


def screen_station(
    long_points: Sequence[GnssDataPoint],
    recent_points: Sequence[GnssDataPoint],
    reference: dict[str, float | None],
    now: datetime,
    *,
    long_duplicates: int | None = None,
    recent_duplicates: int | None = None,
    long_excluded_times: set[str] | None = None,
    recent_excluded_times: set[str] | None = None,
    already_normalized: bool = False,
) -> ScreeningResult:
    """long_points 为每日固定时刻序列，recent_points 为近期小时序列。"""
    if already_normalized:
        long_duplicates = long_duplicates or 0
        recent_duplicates = recent_duplicates or 0
    else:
        long_points, long_duplicates = _window_points(long_points, now - timedelta(days=LONG_WINDOW_DAYS), now)
        recent_points, recent_duplicates = _window_points(recent_points, now - timedelta(days=RECENT_WINDOW_DAYS), now)
    series = {axis: _axis_series(long_points, axis) for axis in _AXIS_NAMES}
    long_quality = observation_quality(
        long_points, (now - timedelta(days=LONG_WINDOW_DAYS)).strftime(TIME_FORMAT),
        now.strftime(TIME_FORMAT), sample_times=["15:00"], excluded_times=long_excluded_times or (),
    )
    recent_quality = observation_quality(
        recent_points, (now - timedelta(days=RECENT_WINDOW_DAYS)).strftime(TIME_FORMAT),
        now.strftime(TIME_FORMAT), excluded_times=recent_excluded_times or (),
    )
    valid_days = min(axis['valid'] for axis in long_quality['axes'].values())
    completeness = round(valid_days / max(long_quality['expected'], 1), 2)
    metrics: dict = {"valid_days": valid_days, "completeness": completeness}

    findings: list[Finding] = []
    history_insufficient = valid_days < _MIN_VALID_DAYS or completeness < _MIN_COMPLETENESS
    if history_insufficient:
        findings.append(Finding(
            "data", "quality", f"近 {LONG_WINDOW_DAYS} 天仅有 {valid_days} 天有效数据，无法判断长期趋势", window="long",
        ))
    duplicate_parts = []
    if long_duplicates:
        duplicate_parts.append(f"长期 {long_duplicates} 条")
    if recent_duplicates:
        duplicate_parts.append(f"近期 {recent_duplicates} 条")
    duplicate_note = f"已剔除重复时间记录（{'、'.join(duplicate_parts)}）" if duplicate_parts else None
    directions: dict[str, int] = {}
    metrics["net_change_mm"] = {}
    metrics["slope_mm_per_day"] = {}
    for axis in _AXIS_NAMES:
        if len(series[axis].values) < max(_MIN_VALID_DAYS, LONG_WINDOW_DAYS * _MIN_COMPLETENESS):
            metrics["net_change_mm"][axis] = None
            metrics["slope_mm_per_day"][axis] = None
            continue
        axis_findings, direction, slope, _ = _axis_findings(series[axis], axis, "long")
        findings += axis_findings
        directions[axis] = direction
        metrics["net_change_mm"][axis] = round(series[axis].values[-1], 1)
        metrics["slope_mm_per_day"][axis] = round(slope, 3)
    metrics["cumulative_offset_mm"] = _cumulative_offset([*long_points, *recent_points], reference)

    for axis in _AXIS_NAMES:
        recent_series = _axis_series(recent_points, axis, 1 / 24)
        if len(recent_series.values) < 2:
            continue
        axis_findings, _, _, _ = _axis_findings(recent_series, axis, "recent")
        findings += axis_findings

    valid_hours = min(axis['valid'] for axis in recent_quality['axes'].values())
    recent_completeness = round(valid_hours / max(recent_quality['expected'], 1), 2)
    metrics["recent_completeness"] = recent_completeness
    metrics["recent_quality"] = recent_quality
    metrics["long_quality"] = long_quality
    def last_valid_time(points):
        return max((_point_time(point) for point in points
                    if any(finite_number(getattr(point, axis)) is not None for axis in _AXIS_NAMES)), default=None)

    latest_time = last_valid_time(recent_points)
    last_observed = latest_time or last_valid_time(long_points)
    metrics["last_observed_at"] = last_observed.strftime(TIME_FORMAT) if last_observed is not None else None
    is_stale = latest_time is None or (now - latest_time).total_seconds() > _STALE_AFTER_HOURS * 3600
    data_problems: list[Finding] = []
    if duplicate_note:
        data_problems.append(Finding("data", "quality", duplicate_note))
    if is_stale:
        data_problems.append(Finding("data", "quality", f"最近 {_STALE_AFTER_HOURS} 小时没有数据", window="recent"))
    elif recent_completeness < _MIN_COMPLETENESS:
        data_problems.append(Finding(
            "data", "quality", f"近 {RECENT_WINDOW_DAYS} 天数据完整度 {recent_completeness:.0%}", window="recent",
        ))

    trend = [] if history_insufficient else _horizontal_trend(long_points, now)
    triggers = [finding for finding in findings if finding.role == "trigger"]
    notes = [finding for finding in findings if finding.role == "quality"]
    unconfirmed_steps = [finding for finding in notes if finding.kind in ("tail_step", "gap_jump")]
    if triggers:
        screening: Screening = "建议调查"
        ordered = [*triggers, *data_problems, *notes]
    elif data_problems or history_insufficient or unconfirmed_steps:
        screening = "数据不足"
        ordered = [*data_problems, *notes]
    else:
        screening = "未见明显变化"
        ordered = notes
    return ScreeningResult(screening, [finding.text for finding in ordered], metrics, trend, directions, ordered)


def apply_group_checks(results: Sequence[ScreeningResult]) -> None:
    """需要整组结果才能判断的线索：多数测点同向变化、多个测点同一时刻跳点。"""
    _apply_common_direction(results)
    _apply_common_spikes(results)


def _apply_common_direction(results: Sequence[ScreeningResult]) -> None:
    """同组多数测点同向变化时提示共同因素，局部变化与系统性漂移的处理方向不同。"""
    usable = [result for result in results if result.trend_directions]
    if len(usable) < _MIN_COMMON_MODE_STATIONS:
        return
    for axis, name in _AXIS_NAMES.items():
        for direction in (1, -1):
            moving = [result for result in usable if result.trend_directions.get(axis) == direction]
            if len(moving) >= _MIN_COMMON_MODE_STATIONS and len(moving) / len(usable) >= _COMMON_MODE_SHARE:
                for result in moving:
                    finding = Finding("data", "quality", f"同组多数测点{name}同向变化，优先核查基准或共同因素", axis, "long")
                    result.findings.append(finding)
                    result.reasons.append(finding.text)


def _apply_common_spikes(results: Sequence[ScreeningResult]) -> None:
    """同组多个测点在同一小时出现异常跳点时，提示优先核查平台解算或基准站，不必逐站调查同一个问题。"""
    stations_by_hour: dict[str, set[int]] = {}
    for position, result in enumerate(results):
        for finding in result.findings:
            if finding.kind == "spike" and finding.window == "recent" and finding.time:
                stations_by_hour.setdefault(finding.time[:13], set()).add(position)
    shared_hours: dict[int, list[str]] = {}
    for hour, positions in sorted(stations_by_hour.items()):
        if len(positions) >= max(_MIN_COMMON_SPIKE_STATIONS, len(results) / 2):
            for position in positions:
                shared_hours.setdefault(position, []).append(hour)
    for position, hours in shared_hours.items():
        listed = "、".join(f"{hour[5:]}:00" for hour in hours[:_MAX_COMMON_SPIKE_HOURS_LISTED])
        more = f" 等 {len(hours)} 个时段" if len(hours) > _MAX_COMMON_SPIKE_HOURS_LISTED else ""
        finding = Finding(
            "common_spike", "quality", f"同组多个测点在 {listed}{more}同时出现跳点，优先核查平台解算或基准站", window="recent",
        )
        results[position].findings.append(finding)
        results[position].reasons.append(finding.text)
