"""Open-Meteo 天气查询工具，供智能体按需调用。

支持通过监测点名称/UUID 自动解析经纬度，或直接传入经纬度坐标。
字段选择聚焦降雨、气温、降雪与风况（滑坡监测关心的气象因子）。历史数据走 Archive API，
当前天气与预报走 Forecast API；两者相互独立，一个失败时保留另一个并说明缺失。逐小时降水只在需要时请求。
"""

import asyncio
from collections import OrderedDict
import logging
from dataclasses import asdict
from datetime import date, datetime, timedelta
import math
import time

import httpx
from langchain_core.tools import tool
from app.agent.tool_inputs import WeatherInput
from app.agent.tool_protocol import ToolFailure, ToolInputError, tool_result

from app.agent.retry import is_transient_error
from app.monitoring_data import MAX_WINDOW_DAYS, monitoring, series_artifact_data, station_coordinates
from app.open_meteo import ARCHIVE_ENDPOINT, FORECAST_ENDPOINT, HTTP_TIMEOUT_SECONDS, shared_http_client
from app.rainfall import HEAVY_RAIN_MM, RESPONSE_WINDOW_DAYS, heavy_rain_events, with_displacement_rates
from app.business_time import BUSINESS_TIMEZONE, BUSINESS_TZ, TIME_FORMAT, business_now


DEFAULT_HISTORY_DAYS = 7
MAX_HOURLY_VALUES_FOR_MODEL = 168
MAX_DAILY_VALUES_FOR_MODEL = 30
_ARCHIVE_CACHE_TTL_SECONDS = 6 * 3600
_ARCHIVE_CACHE_MAX_ENTRIES = 128
_archive_cache: OrderedDict[tuple, tuple[float, dict]] = OrderedDict()

CURRENT_FIELDS = (
    "temperature_2m",
    "relative_humidity_2m",
    "apparent_temperature",
    "precipitation",
    "rain",
    "weather_code",
    "wind_speed_10m",
    "wind_direction_10m",
    "wind_gusts_10m",
)
FORECAST_DAILY_FIELDS = (
    "precipitation_sum",
    "precipitation_hours",
    "precipitation_probability_max",
    "wind_speed_10m_max",
    "wind_gusts_10m_max",
)
HISTORY_DAILY_FIELDS = (
    "precipitation_sum",
    "precipitation_hours",
    "temperature_2m_max",
    "temperature_2m_min",
    "snowfall_sum",
    "wind_speed_10m_max",
    "wind_gusts_10m_max",
)

_WMO_CODES = {
    0: "晴", 1: "基本晴", 2: "局部多云", 3: "阴",
    45: "雾", 48: "雾凇",
    51: "轻毛毛雨", 53: "毛毛雨", 55: "浓毛毛雨",
    61: "小雨", 63: "中雨", 65: "大雨",
    66: "冻雨", 67: "强冻雨",
    71: "小雪", 73: "中雪", 75: "大雪",
    80: "小阵雨", 81: "阵雨", 82: "强阵雨",
    95: "雷暴", 96: "雷暴伴冰雹", 99: "强雷暴伴冰雹",
}


async def _fetch_json(endpoint: str, params: dict) -> dict:
    cache_key = None
    if endpoint == ARCHIVE_ENDPOINT:
        cache_key = (
            endpoint,
            round(float(params.get("latitude", 0)), 3),
            round(float(params.get("longitude", 0)), 3),
            params.get("start_date"),
            params.get("end_date"),
            params.get("hourly"),
            params.get("daily"),
        )
        cached = _archive_cache.get(cache_key)
        if cached is not None and time.monotonic() - cached[0] < _ARCHIVE_CACHE_TTL_SECONDS:
            _archive_cache.move_to_end(cache_key)
            return cached[1]
    client = shared_http_client(timeout=HTTP_TIMEOUT_SECONDS)
    response = await client.get(endpoint, params=params)
    response.raise_for_status()
    payload = response.json()
    if cache_key is not None and isinstance(payload, dict) and payload:
        _archive_cache[cache_key] = (time.monotonic(), payload)
        _archive_cache.move_to_end(cache_key)
        while len(_archive_cache) > _ARCHIVE_CACHE_MAX_ENTRIES:
            _archive_cache.popitem(last=False)
    return payload


async def _resolve_coordinates(
    station_name_or_uuid: str | None, latitude: float | None, longitude: float | None
) -> tuple[float, float, str | None, str | None]:
    """把“站点名/UUID”或经纬度解析为坐标；测点坐标的颠倒判定与地图、场地分析共用同一规则。"""
    if station_name_or_uuid is None:
        return float(latitude), float(longitude), None, None
    async with monitoring() as data:
        station = await data.resolve_station(station_name_or_uuid)
    station_latitude, station_longitude = station_coordinates(station)
    if station_latitude is None:
        raise ToolFailure(f"监测点 {station.station_name} 未登记有效经纬度，无法查询天气")
    return station_latitude, station_longitude, station.station_name, station.station_uuid


async def _fetch_part(endpoint: str, params: dict, label: str) -> tuple[dict | None, BaseException | None]:
    """单独请求一类资料；失败只记录日志，由调用方决定是否整体失败。"""
    try:
        return await _fetch_json(endpoint, params), None
    except (httpx.HTTPError, ValueError) as error:
        logging.getLogger(__name__).warning("weather %s request failed", label, exc_info=True)
        return None, error


def _raise_unavailable(error: BaseException):
    """两类资料都没有取得时整体失败；瞬时故障交给官方工具重试。"""
    if is_transient_error(error):
        raise error
    raise ToolFailure("天气服务暂不可用，请稍后重试")


def _series(payload: dict, group: str, field: str) -> list:
    values = payload.get(group, {}).get(field, [])
    return values if isinstance(values, list) else []


def _sum(values: list) -> float | None:
    numeric = [v for v in values if isinstance(v, (int, float)) and not isinstance(v, bool)]
    return round(sum(numeric), 3) if numeric else None


def _max(values: list):
    numeric = [v for v in values if isinstance(v, (int, float))]
    return max(numeric) if numeric else None


def _max_daily_item(payload: dict, field: str):
    dates = _series(payload, "daily", "time")
    values = _series(payload, "daily", field)
    pairs = [
        (str(dates[i]), float(v))
        for i, v in enumerate(values)
        if i < len(dates) and isinstance(v, (int, float))
    ]
    if not pairs:
        return None
    day, value = max(pairs, key=lambda item: item[1])
    return {"date": day, "value": round(value, 3)}


def _select_daily(payload: dict, fields: tuple[str, ...]) -> dict:
    daily = payload.get("daily", {})
    selected = {"time": daily.get("time", [])}
    for field in fields:
        selected[field] = daily.get(field, [])
    return selected


def _recent_precipitation(payload: dict, now: datetime) -> dict:
    """按小时结束时间取最近 24 个完整小时；缺测不能作为零降雨。"""
    end = now.astimezone(BUSINESS_TZ).replace(minute=0, second=0, microsecond=0)
    start = end - timedelta(hours=24)
    expected = {start + timedelta(hours=i) for i in range(1, 25)}
    samples = {}
    for stamp, value in zip(_series(payload, "hourly", "time"), _series(payload, "hourly", "precipitation")):
        try:
            dt = datetime.fromisoformat(stamp)
            dt = dt.replace(tzinfo=BUSINESS_TZ) if dt.tzinfo is None else dt.astimezone(BUSINESS_TZ)
        except (TypeError, ValueError):
            continue
        if dt in expected and isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
            samples[dt] = value
    return {
        "start_time": start.isoformat(),
        "end_time": end.isoformat(),
        "available_hours": len(samples),
        "expected_hours": 24,
        "complete": len(samples) == 24,
        "precipitation": round(sum(samples.values()), 3) if len(samples) == 24 else None,
    }


def _select_hourly_precipitation(payload: dict) -> dict:
    return {
        "time": _series(payload, "hourly", "time"),
        "precipitation": _series(payload, "hourly", "precipitation"),
    }


def _today_hourly_precipitation(payload: dict, today: date) -> dict:
    """当天逐小时降水：已过去的小时来自当前观测，之后的小时是预报。"""
    prefix = today.isoformat()
    pairs = [
        (stamp, value)
        for stamp, value in zip(_series(payload, "hourly", "time"), _series(payload, "hourly", "precipitation"))
        if str(stamp).startswith(prefix)
    ]
    return {"time": [stamp for stamp, _ in pairs], "precipitation": [value for _, value in pairs]}


async def _rain_events_with_rates(
    station_uuid: str, daily: dict, history_start: date, history_end: date,
) -> tuple[list[dict], str | None]:
    """强降雨过程与测点主方向前后速率；与测点页同一算法（app/rainfall.py），取每日固定时刻位移。"""
    days = [
        {"date": day, "value": value if isinstance(value, (int, float)) else None}
        for day, value in zip(daily.get("time", []), daily.get("precipitation_sum") or [])
    ]
    events = heavy_rain_events(days)
    if not events:
        return [], None
    now = business_now().replace(tzinfo=None)
    begin = datetime.combine(history_start - timedelta(days=RESPONSE_WINDOW_DAYS), datetime.min.time())
    end = min(datetime.combine(history_end + timedelta(days=RESPONSE_WINDOW_DAYS + 1), datetime.min.time()), now)
    if (end - begin).days > MAX_WINDOW_DAYS["daily"]:
        return [asdict(event) for event in events], "历史期间过长，未计算降雨前后的位移速率；缩短到一年以内可得到"
    async with monitoring() as data:
        station = await data.resolve_station(station_uuid)
        series = await data.displacement(station, begin.strftime(TIME_FORMAT), end.strftime(TIME_FORMAT), "daily")
    points = series_artifact_data(series)["points"]
    return [asdict(event) for event in with_displacement_rates(events, points)], None


def _summarize_daily_for_model(daily: dict) -> dict:
    """长历史窗口不把几十天的全部逐日数组塞进模型上下文，只保留有明显降雨的日期摘要；完整表供 compute 与前端使用。"""
    dates = daily.get("time") or []
    rain = daily.get("precipitation_sum") or []
    tmax = daily.get("temperature_2m_max") or []
    tmin = daily.get("temperature_2m_min") or []
    snow = daily.get("snowfall_sum") or []
    rows = []
    for index, day in enumerate(dates):
        value = rain[index] if index < len(rain) else None
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            rows.append((index, str(day), float(value)))
    notable = [row for row in rows if row[2] >= 10.0]
    if not notable:
        notable = sorted((row for row in rows if row[2] > 0), key=lambda item: item[2], reverse=True)[:8]
    elif len(notable) > 15:
        notable = sorted(notable, key=lambda item: item[2], reverse=True)[:15]
        notable.sort(key=lambda item: item[0])
    items = []
    for index, day, value in notable:
        entry: dict = {"date": day, "precipitation_sum": round(value, 2)}
        if index < len(tmax) and isinstance(tmax[index], (int, float)):
            entry["temperature_2m_max"] = round(float(tmax[index]), 1)
        if index < len(tmin) and isinstance(tmin[index], (int, float)):
            entry["temperature_2m_min"] = round(float(tmin[index]), 1)
        if index < len(snow) and isinstance(snow[index], (int, float)) and snow[index] > 0:
            entry["snowfall_sum"] = round(float(snow[index]), 2)
        items.append(entry)
    return {
        "days_count": len(dates),
        "rainy_days": sum(1 for _, _, value in rows if value >= 0.1),
        "notable_rain_days": items,
        "daily_note": f"已取得 {len(dates)} 天完整逐日资料，未逐日展开；需自定义时段统计时把本依据编号交给 compute",
    }


@tool(response_format="content_and_artifact", args_schema=WeatherInput)
async def query_weather(
    station_name_or_uuid: str | None = None,
    latitude: float | None = None,
    longitude: float | None = None,
    start_date: str | None = None,
    end_date: str | None = None,
    hourly: bool = False,
    forecast_days: int = 0,
    rain_response: bool | None = None,
) -> tuple[str, dict]:
    """查询监测点或坐标位置的天气：当前天气、指定历史日期的逐日降雨/气温/降雪与风况，可选逐小时降水和未来预报。

    适用于用户询问某天或某段时间的天气、降雨，或气象背景有助于解释已发现的监测现象时。
    历史资料最多到昨天，单次最多 366 天，与位移小时级取数上限相同，可一次取得整个位移窗口对应的天气，不必分段；hourly 为 true 时同时给出历史和当天的逐小时降水（当天未来时刻为预报）。
    当前天气与历史资料分别来自两个接口，其中一个不可用时结果会说明缺了哪一部分。
    数据来自公开气象服务，不等同于现场雨量计实测。
    需要按时段统计降雨（例如变化前 3 天累计雨量）时，可把本结果的依据编号交给 compute。
    """
    lat, lon, station_name, station_uuid = await _resolve_coordinates(station_name_or_uuid, latitude, longitude)

    now = business_now()
    today = now.date()
    yesterday = today - timedelta(days=1)
    include_today_note = False
    skip_archive = False
    if start_date is None and end_date is None:
        history_end = yesterday
        history_start = history_end - timedelta(days=DEFAULT_HISTORY_DAYS - 1)
    else:
        history_start = date.fromisoformat(start_date)
        requested_end = date.fromisoformat(end_date)
        if requested_end >= today:
            include_today_note = True
            history_end = yesterday
            if history_start > yesterday:
                skip_archive = True
                history_start = yesterday
        else:
            history_end = requested_end

    forecast_params = {
        "latitude": lat,
        "longitude": lon,
        "timezone": BUSINESS_TIMEZONE,
        "forecast_days": max(1, forecast_days),
        "past_days": 1,
        "temperature_unit": "celsius",
        "wind_speed_unit": "kmh",
        "precipitation_unit": "mm",
        "current": ",".join(CURRENT_FIELDS),
        "hourly": "precipitation",
        "daily": ",".join(FORECAST_DAILY_FIELDS),
    }
    history_params = {
        "latitude": lat,
        "longitude": lon,
        "start_date": history_start.isoformat(),
        "end_date": history_end.isoformat(),
        "timezone": BUSINESS_TIMEZONE,
        "temperature_unit": "celsius",
        "wind_speed_unit": "kmh",
        "precipitation_unit": "mm",
        "daily": ",".join(HISTORY_DAILY_FIELDS),
    }
    if hourly:
        history_params["hourly"] = "precipitation"

    if skip_archive:
        forecast, forecast_error = await _fetch_part(FORECAST_ENDPOINT, forecast_params, "forecast")
        history, history_error = {}, None
    else:
        (forecast, forecast_error), (history, history_error) = await asyncio.gather(
            _fetch_part(FORECAST_ENDPOINT, forecast_params, "forecast"),
            _fetch_part(ARCHIVE_ENDPOINT, history_params, "archive"),
        )
    if forecast is None and (history is None or skip_archive):
        _raise_unavailable(history_error or forecast_error)
    limitations = []
    if forecast is None:
        limitations.append("当前天气、最近 24 小时降水与预报暂不可用")
        forecast = {}
    if history is None:
        limitations.append(f"{history_start.isoformat()} 至 {history_end.isoformat()} 的历史逐日资料暂不可用")
        history = {}
    if include_today_note:
        limitations.append("历史再分析资料截至昨天，今天的数据来自当前观测与预报")

    current = forecast.get("current", {})
    weather_code = current.get("weather_code")
    history_series = {"daily": _select_daily(history, HISTORY_DAILY_FIELDS)}
    if hourly:
        history_series["hourly"] = _select_hourly_precipitation(history)
    forecast_series = {"daily": _select_daily(forecast, FORECAST_DAILY_FIELDS)} if forecast_days > 0 and forecast else None

    rain_summary = {
        "history_total_precipitation": _sum(_series(history, "daily", "precipitation_sum")),
        "history_max_daily_precipitation": _max_daily_item(history, "precipitation_sum"),
    }
    if forecast:
        recent_24h = _recent_precipitation(forecast, now)
        rain_summary.update(recent_24h_precipitation=recent_24h["precipitation"], recent_24h_window=recent_24h)
    wind_summary = {
        "current_wind_speed": current.get("wind_speed_10m"),
        "current_wind_gust": current.get("wind_gusts_10m"),
        "history_max_wind_speed": _max(_series(history, "daily", "wind_speed_10m_max")),
        "history_max_wind_gust": _max(_series(history, "daily", "wind_gusts_10m_max")),
    }
    if forecast_series is not None:
        rain_summary.update(
            forecast_total_precipitation=_sum(_series(forecast, "daily", "precipitation_sum")),
            forecast_max_daily_precipitation=_max_daily_item(forecast, "precipitation_sum"),
            forecast_max_precipitation_probability=_max(_series(forecast, "daily", "precipitation_probability_max")),
        )
        wind_summary.update(
            forecast_max_wind_speed=_max(_series(forecast, "daily", "wind_speed_10m_max")),
            forecast_max_wind_gust=_max(_series(forecast, "daily", "wind_gusts_10m_max")),
        )

    data = {
        "ok": True,
        "location": {
            "station_uuid": station_uuid,
            "station_name": station_name,
            "latitude": round(lat, 4),
            "longitude": round(lon, 4),
            "timezone": forecast.get("timezone") or history.get("timezone"),
        },
        "query": {
            "timezone": BUSINESS_TIMEZONE,
            "history_start_date": history_start.isoformat(),
            "history_end_date": history_end.isoformat(),
            "forecast_days": forecast_days,
            "hourly": hourly,
        },
        "units": {"temperature": "celsius", "wind_speed": "km/h", "precipitation": "mm"},
        "current": {
            "time": current.get("time"),
            "temperature_2m": current.get("temperature_2m"),
            "apparent_temperature": current.get("apparent_temperature"),
            "relative_humidity_2m": current.get("relative_humidity_2m"),
            "condition": _WMO_CODES.get(weather_code, "未知天气") if weather_code is not None else None,
            "precipitation": current.get("precipitation"),
            "wind_speed_10m": current.get("wind_speed_10m"),
            "wind_gusts_10m": current.get("wind_gusts_10m"),
        } if current else None,
        "rain_summary": rain_summary,
        "wind_summary": wind_summary,
        "history": history_series,
        "today_hourly": _today_hourly_precipitation(forecast, today) if hourly and forecast else None,
        "forecast": forecast_series,
        "source": {"provider": "Open-Meteo"},
    }
    history_span_days = 0 if skip_archive else (history_end - history_start).days + 1
    include_rain_response = (
        rain_response if rain_response is not None else (station_uuid is not None and history_span_days >= 14)
    )
    if include_rain_response and station_uuid and history:
        events, note = await _rain_events_with_rates(station_uuid, history_series["daily"], history_start, history_end)
        data["rain_events"] = events
        data["rain_threshold_mm"] = HEAVY_RAIN_MM
        if note:
            limitations.append(note)
    facts = {**data, "limitations": limitations} if limitations else dict(data)
    history_for_model = dict(history_series)
    daily_count = len(history_series.get("daily", {}).get("time", []))
    if daily_count > MAX_DAILY_VALUES_FOR_MODEL:
        history_for_model.pop("daily", None)
        history_for_model["daily_summary"] = _summarize_daily_for_model(history_series["daily"])
    hourly_count = len(history_series.get("hourly", {}).get("time", []))
    if hourly_count > MAX_HOURLY_VALUES_FOR_MODEL:
        history_for_model.pop("hourly", None)
        history_for_model["hourly_note"] = f"已取得 {hourly_count} 个逐小时降水值，未放入本结果；需要按小时统计时用 compute 读取本依据"
    if history_for_model != history_series:
        facts["history"] = history_for_model
    return tool_result(
        facts, kind="weather", display=data,
        status="partial" if limitations else "success",
        limitations=limitations or None,
    )
