"""测点逐日降雨与强降雨前后的位移速率对比，供测点页直接读取，不经过模型。

降雨来自 Open-Meteo 历史接口（与天气工具同源），是格网再分析资料，不等同于现场雨量计。
强降雨过程按国标 GB/T 28592 日降水量等级识别：日降雨不低于大雨下限的连续日合并为一次过程。
速率对比只陈述过程前后的数值差异，不判断降雨是否导致位移。
"""

from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta

from app.observations import AXIS_NAMES, finite_number, theil_sen_slope
from app.open_meteo import (
    ARCHIVE_ENDPOINT,
    HTTP_TIMEOUT_SECONDS,
    cache_daily_precipitation,
    get_cached_daily_precipitation,
    shared_http_client,
)
from app.business_time import BUSINESS_TIMEZONE, TIME_FORMAT

HEAVY_RAIN_MM = 25.0
RESPONSE_WINDOW_DAYS = 7
_MIN_RATE_POINTS = 4
_MILLIMETERS_PER_METER = 1000.0


def padded_displacement_window(start: date, end: date, now: datetime) -> tuple[datetime, datetime]:
    """为强降雨前后速率对比扩展前后缓冲窗口，截止不超过当前时刻。"""
    begin = datetime.combine(start - timedelta(days=RESPONSE_WINDOW_DAYS), datetime.min.time())
    end_dt = min(datetime.combine(end + timedelta(days=RESPONSE_WINDOW_DAYS + 1), datetime.min.time()), now)
    return begin, end_dt


@dataclass
class RainEvent:
    start: str
    end: str
    total_mm: float
    peak_mm: float
    antecedent_7d_mm: float | None
    axis: str | None = None
    axis_name: str | None = None
    rate_before_mm_day: float | None = None
    rate_after_mm_day: float | None = None


async def daily_rainfall(latitude: float, longitude: float, start: date, end: date) -> list[dict]:
    """逐日降雨 [{date, value}]，value 缺测时为 None；与天气工具共享有界历史降雨缓存。"""
    start_iso = start.isoformat()
    end_iso = end.isoformat()
    cached = get_cached_daily_precipitation(latitude, longitude, start_iso, end_iso)
    if cached is not None:
        return cached
    params = {
        "latitude": latitude,
        "longitude": longitude,
        "start_date": start_iso,
        "end_date": end_iso,
        "timezone": BUSINESS_TIMEZONE,
        "precipitation_unit": "mm",
        "daily": "precipitation_sum",
    }
    client = shared_http_client(timeout=HTTP_TIMEOUT_SECONDS)
    response = await client.get(ARCHIVE_ENDPOINT, params=params)
    response.raise_for_status()
    daily = response.json().get("daily", {})
    days = [
        {"date": day, "value": finite_number(value)}
        for day, value in zip(daily.get("time", []), daily.get("precipitation_sum", []))
    ]
    cache_daily_precipitation(latitude, longitude, start_iso, end_iso, days)
    return days


def heavy_rain_events(days: list[dict], threshold_mm: float = HEAVY_RAIN_MM) -> list[RainEvent]:
    """日降雨不低于阈值的连续日合并为一次过程，并给出过程前 7 天累计降雨。"""
    events: list[RainEvent] = []
    current: list[tuple[int, dict]] = []

    def close():
        if not current:
            return
        first_index = current[0][0]
        antecedent = days[max(0, first_index - RESPONSE_WINDOW_DAYS):first_index]
        antecedent_values = [finite_number(day["value"]) for day in antecedent]
        has_full_antecedent = len(antecedent_values) == RESPONSE_WINDOW_DAYS and all(v is not None for v in antecedent_values)
        values = [float(day["value"]) for _, day in current]
        events.append(RainEvent(
            start=current[0][1]["date"],
            end=current[-1][1]["date"],
            total_mm=round(sum(values), 1),
            peak_mm=round(max(values), 1),
            antecedent_7d_mm=round(sum(antecedent_values), 1) if has_full_antecedent else None,
        ))
        current.clear()

    for index, day in enumerate(days):
        amount = finite_number(day["value"])
        if amount is not None and amount >= threshold_mm:
            current.append((index, day))
        else:
            close()
    close()
    return events


def _axis_samples(points: list[dict], axis: str) -> list[tuple[datetime, float]]:
    samples = []
    for point in points:
        value = finite_number(point.get(axis))
        if value is not None:
            samples.append((datetime.strptime(point["time"], TIME_FORMAT), value * _MILLIMETERS_PER_METER))
    return samples


def _rate(samples: list[tuple[datetime, float]], begin: datetime, end: datetime) -> float | None:
    window = [(moment, value) for moment, value in samples if begin <= moment <= end]
    if len(window) < _MIN_RATE_POINTS:
        return None
    origin = window[0][0]
    days = [(moment - origin).total_seconds() / 86400 for moment, _ in window]
    return round(theil_sen_slope(days, [value for _, value in window]), 3)


def main_displacement_axis(
    points: list[dict], window_start: date | None = None, window_end: date | None = None
) -> str | None:
    """分析窗口内净变化最大的方向；缓冲点仅用于过程前后速率，不参与主轴选择。"""
    start_iso = window_start.isoformat() if window_start is not None else None
    end_iso = window_end.isoformat() if window_end is not None else None
    first: dict[str, float] = {}
    last: dict[str, float] = {}
    counts: dict[str, int] = {"n": 0, "e": 0, "u": 0}
    for point in points:
        day_text = str(point.get("time", ""))[:10]
        if start_iso is not None and day_text < start_iso:
            continue
        if end_iso is not None and day_text > end_iso:
            continue
        for axis in ("n", "e", "u"):
            value = finite_number(point.get(axis))
            if value is None:
                continue
            if axis not in first:
                first[axis] = value
            last[axis] = value
            counts[axis] += 1
    best: tuple[str, float] | None = None
    for axis in ("n", "e", "u"):
        if counts[axis] < 2:
            continue
        change = abs(last[axis] - first[axis])
        if best is None or change > best[1]:
            best = (axis, change)
    return best[0] if best else None


def with_displacement_rates(
    events: list[RainEvent],
    points: list[dict],
    *,
    window_start: date | None = None,
    window_end: date | None = None,
) -> list[RainEvent]:
    """为每次过程补上主方向在过程前 7 天与结束后 7 天的鲁棒速率；观测不足时为 None。"""
    axis = main_displacement_axis(points, window_start=window_start, window_end=window_end)
    if axis is None:
        return events
    samples = _axis_samples(points, axis)
    for event in events:
        start = datetime.fromisoformat(event.start)
        end = datetime.fromisoformat(event.end) + timedelta(days=1)
        event.axis = axis
        event.axis_name = AXIS_NAMES[axis]
        event.rate_before_mm_day = _rate(samples, start - timedelta(days=RESPONSE_WINDOW_DAYS), start)
        event.rate_after_mm_day = _rate(samples, end, end + timedelta(days=RESPONSE_WINDOW_DAYS))
    return events


def rainfall_payload(days: list[dict], events: list[RainEvent]) -> dict:
    return {
        "daily": days,
        "events": [asdict(event) for event in events],
        "threshold_mm": HEAVY_RAIN_MM,
        "source": {"name": "Open-Meteo 历史天气", "url": "https://open-meteo.com/en/docs/historical-weather-api"},
        "limitations": ["格网再分析降雨，不等同于现场雨量计实测；最近几天的资料可能尚未更新。"],
    }
