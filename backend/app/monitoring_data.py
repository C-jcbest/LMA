"""监测平台数据入口：模型工具与测点页共用的测点解析、分片取数、会话缓存和清洗。

平台单次请求没有明确上限，但长窗口一次返回过多数据会拖慢请求；这里按固定日历块拆分，
同一会话内追问或窗口重叠时复用已取得的块。缓存只为减少重复请求，过期后重新读取，
不作为业务事实来源。
"""

import asyncio
import re
import time
from collections import OrderedDict
from contextlib import asynccontextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Literal
from weakref import WeakKeyDictionary

from app.agent.tool_protocol import ToolFailure, ToolInputError
from app.beidou.client import BeidouClient
from app.beidou.schemas import GnssDataPoint, Station
from app.business_time import BUSINESS_TIMEZONE, TIME_FORMAT, business_now
from app.config import get_settings
from app.observations import (
    AXES,
    Observation,
    finite_number,
    comparable_points,
    coordinate_note,
    normalize_observations,
    observation_quality,
    station_reference,
)

Sampling = Literal["hourly", "daily"]

DAILY_SAMPLE_TIMES = ("15:00",)
MAX_WINDOW_DAYS = {"hourly": 366, "daily": 3660}
_BLOCK_DAYS = {"hourly": 30, "daily": 360}
_BLOCK_EPOCH = datetime(2000, 1, 1)
_CURRENT_BLOCK_TTL_SECONDS = 120
_HISTORICAL_BLOCK_TTL_SECONDS = 1800
_MAX_CACHED_BLOCKS = 1024
_MAX_CACHED_SESSIONS = 32
_UPSTREAM_CONCURRENCY = 4

STATION_TYPE_TEXT = {1: "基准站", 2: "移动站单点模式", 3: "移动站RTK模式", 4: "中继站"}
STATION_STATUS_TEXT = {10: "正常", 20: "离线", 30: "告警", 40: "故障"}
BASE_STATION_TYPE = 1
DISPLACEMENT_STATION_TYPES = {2, 3}
BASE_STATION_NOTE = "未查询形变数据：该监测点为基准站，仅提供差分基准，不适用移动站形变序列分析；这不表示监测异常。"
RELAY_STATION_NOTE = "未查询形变数据：该监测点为中继站，仅用于通信中继，不产生移动站形变序列；这不表示监测异常。"


def non_displacement_note(station_type: int | None) -> str | None:
    if station_type == BASE_STATION_TYPE:
        return BASE_STATION_NOTE
    if station_type not in DISPLACEMENT_STATION_TYPES:
        return RELAY_STATION_NOTE
    return None

_UUID_PATTERN = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


_shared_clients: WeakKeyDictionary[asyncio.AbstractEventLoop, dict[tuple[str, str, str], BeidouClient]] = WeakKeyDictionary()
_shared_station_list: tuple[tuple[str, str, str], list[Station], float] | None = None


class _BorrowedBeidouClient:
    """借用应用级共享北斗客户端：保留 8 小时会话和连接池，退出局部作用域时不关闭底层连接。"""

    def __init__(self, target: BeidouClient):
        self._target = target

    async def __aenter__(self) -> "_BorrowedBeidouClient":
        return self

    async def __aexit__(self, *exc_info) -> None:
        return None

    async def aclose(self) -> None:
        return None

    def __getattr__(self, name: str):
        return getattr(self._target, name)


def build_platform_client() -> BeidouClient:
    settings = get_settings()
    key = (settings.beidou_api_base_url, settings.beidou_username, settings.beidou_password)
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return BeidouClient(base_url=key[0], username=key[1], password=key[2])
    bucket = _shared_clients.setdefault(loop, {})
    client = bucket.get(key)
    if client is None or client._client.is_closed:
        client = BeidouClient(base_url=key[0], username=key[1], password=key[2])
        bucket[key] = client
    return _BorrowedBeidouClient(client)  # type: ignore[return-value]


_default_platform_client = build_platform_client


async def close_shared_platform_clients() -> None:
    loop = asyncio.get_running_loop()
    bucket = _shared_clients.pop(loop, None)
    if not bucket:
        return
    await asyncio.gather(*(client.aclose() for client in bucket.values()), return_exceptions=True)


def station_coordinates(station: Station) -> tuple[float | None, float | None]:
    """平台登记的 WGS84 纬度、经度；无效时为 None。

    纬度超出 ±90° 而经度字段落在纬度范围内时，判定为两个字段登记颠倒并交换；
    其余情况原样使用，不猜测两个值都在合法范围内的颠倒。
    """
    latitude = finite_number(station.latitude)
    longitude = finite_number(station.longitude)
    if latitude is None or longitude is None:
        return None, None
    if abs(latitude) > 90 and abs(longitude) <= 90:
        latitude, longitude = longitude, latitude
    if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
        return None, None
    return latitude, longitude


def name_key(name: str) -> str:
    """名称匹配用的规范形式：忽略大小写、空白与常见分隔符，数字去掉前导零（SCWM-04 与 scwm4 相同）。"""
    compact = re.sub(r"[\s\-_·.,，、()（）\[\]【】#]+", "", name.casefold())
    return re.sub(r"\d+", lambda match: str(int(match.group())), compact)


def match_names(items, query: str, name_of):
    """原文完全一致优先，其次规范形式完全一致，最后规范形式包含查询词。"""
    exact = [item for item in items if name_of(item) == query]
    if exact:
        return exact
    key = name_key(query)
    if not key:
        return []
    normalized = [item for item in items if name_key(name_of(item)) == key]
    if normalized:
        return normalized
    return [item for item in items if key in name_key(name_of(item))]


def station_summary(station: Station) -> dict:
    """平台枚举转为中文，坐标转为数值；只保留业务需要的字段。"""
    latitude, longitude = station_coordinates(station)
    return {
        "station_uuid": station.station_uuid,
        "station_name": station.station_name,
        "group_name": station.group_name,
        "station_type": STATION_TYPE_TEXT.get(station.station_type, f"未知类型({station.station_type})"),
        "station_status": STATION_STATUS_TEXT.get(station.station_status, f"未知状态({station.station_status})"),
        "location": station.location,
        "description": station.description,
        "latitude": latitude,
        "longitude": longitude,
        "altitude": finite_number(station.altitude),
        "coordinate_system": "WGS84",
    }


@dataclass
class _Block:
    points: list[GnssDataPoint]
    fetched_at: float
    ttl_seconds: float = _CURRENT_BLOCK_TTL_SECONDS


_STATION_LIST_TTL_SECONDS = 60


class _SeriesCache:
    """有界日历块与短期测点台账缓存；已结束历史块长缓存，当前进行中块短缓存，过期即重读。"""

    def __init__(self, max_blocks: int = _MAX_CACHED_BLOCKS):
        self._max_blocks = max_blocks
        self.blocks: OrderedDict[tuple, _Block] = OrderedDict()
        self.stations_cache: tuple[list[Station], float] | None = None
        self.loop_locks: WeakKeyDictionary[asyncio.AbstractEventLoop, dict[tuple, asyncio.Lock]] = WeakKeyDictionary()

    def lock_for(self, key: tuple) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        locks = self.loop_locks.setdefault(loop, {})
        return locks.setdefault(key, asyncio.Lock())

    def fresh(self, key: tuple) -> _Block | None:
        block = self.blocks.get(key)
        if block is None or time.monotonic() - block.fetched_at > block.ttl_seconds:
            return None
        self.blocks.move_to_end(key)
        return block

    def store(self, key: tuple, block: _Block) -> None:
        self.blocks[key] = block
        self.blocks.move_to_end(key)
        while len(self.blocks) > self._max_blocks:
            self.blocks.popitem(last=False)

    def fresh_stations(self) -> list[Station] | None:
        if self.stations_cache is None:
            return None
        items, fetched_at = self.stations_cache
        if time.monotonic() - fetched_at > _STATION_LIST_TTL_SECONDS:
            return None
        return items


_platform_caches: dict[tuple[str, str], _SeriesCache] = {}
_session_caches: OrderedDict[str, _SeriesCache] = OrderedDict()


def _cache_for(session_id: str | None, *, shared_platform: bool = False) -> _SeriesCache:
    if session_id is None:
        return _SeriesCache()
    # 生产默认平台客户端跨测点页、巡检与不同会话共享有界块缓存；自定义或测试替换工厂按会话隔离。
    if shared_platform:
        settings = get_settings()
        platform_key = (settings.beidou_api_base_url, settings.beidou_username)
        cache = _platform_caches.get(platform_key)
        if cache is None:
            cache = _SeriesCache()
            _platform_caches[platform_key] = cache
        return cache
    cache = _session_caches.pop(session_id, None) or _SeriesCache()
    _session_caches[session_id] = cache
    while len(_session_caches) > _MAX_CACHED_SESSIONS:
        _session_caches.popitem(last=False)
    return cache


@dataclass
class DisplacementSeries:
    """清洗后的单站序列；质量统计按请求采样日历计算，原始快照保留供复核。"""

    station: Station
    begin_time: str
    end_time: str
    sampling: Sampling
    sample_times: list[str] | None
    observations: list[Observation]
    quality: dict
    acquired_at: str
    reference: dict = field(init=False)

    def __post_init__(self):
        self.reference = station_reference(self.station)

    @property
    def cadence_hours(self) -> float:
        return 24.0 if self.sampling == "daily" else 1.0


class MonitoringData:
    """一次运行内的平台访问：共用登录、测点台账、并发上限和会话缓存。"""

    def __init__(self, cache: _SeriesCache, client_factory):
        self._cache = cache
        self._client_factory = client_factory
        self._client: BeidouClient | None = None
        self._stations: list[Station] | None = None
        self._station_lock = asyncio.Lock()
        self._limiter = asyncio.Semaphore(_UPSTREAM_CONCURRENCY)

    async def aclose(self):
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    def client(self) -> BeidouClient:
        if self._client is None:
            self._client = self._client_factory()
        return self._client

    async def stations(self) -> list[Station]:
        global _shared_station_list
        async with self._station_lock:
            if self._stations is None:
                cached = self._cache.fresh_stations()
                if cached is not None:
                    self._stations = cached
                else:
                    client = self.client()
                    shared_key = None
                    if isinstance(client, _BorrowedBeidouClient):
                        settings = get_settings()
                        shared_key = (settings.beidou_api_base_url, settings.beidou_username, settings.beidou_password)
                        if (
                            _shared_station_list is not None
                            and _shared_station_list[0] == shared_key
                            and time.monotonic() - _shared_station_list[2] <= _STATION_LIST_TTL_SECONDS
                        ):
                            self._stations = _shared_station_list[1]
                    if self._stations is None:
                        self._stations = await client.get_stations()
                        now = time.monotonic()
                        self._cache.stations_cache = (self._stations, now)
                        if shared_key is not None:
                            _shared_station_list = (shared_key, self._stations, now)
            return self._stations

    async def groups(self):
        return await self.client().get_station_groups()

    async def resolve_station(self, name_or_uuid: str) -> Station:
        """站名或 UUID 解析为唯一测点；找不到或有歧义时交给模型修正或请用户确认，不算取数失败。"""
        stations = await self.stations()
        if _UUID_PATTERN.match(name_or_uuid):
            for station in stations:
                if station.station_uuid.lower() == name_or_uuid.lower():
                    return station
            raise ToolInputError("未找到指定 UUID 对应的监测点，请确认站点。")
        matched = match_names(stations, name_or_uuid, lambda station: station.station_name)
        if not matched:
            raise ToolInputError(f"未找到名称与“{name_or_uuid}”相符的监测点；可不带条件列出全部测点后确认名称")
        if len(matched) > 1:
            names = [f"{item.station_name}（{item.group_name}，{item.station_uuid}）" for item in matched[:20]]
            raise ToolInputError(f"匹配到 {len(matched)} 个监测点，请确认具体站点：" + "、".join(names))
        return matched[0]

    async def displacement(
        self, station: Station, begin_time: str, end_time: str,
        sampling: Sampling = "hourly", sample_times: list[str] | None = None,
    ) -> DisplacementSeries:
        note = non_displacement_note(station.station_type)
        if note is not None:
            raise ToolFailure(note)
        start = datetime.strptime(begin_time, TIME_FORMAT)
        end = datetime.strptime(end_time, TIME_FORMAT)
        if start >= end:
            raise ToolInputError("查询窗口必须正向")
        if end - start > timedelta(days=MAX_WINDOW_DAYS[sampling]):
            raise ToolInputError(f"{sampling} 单次查询最多 {MAX_WINDOW_DAYS[sampling]} 天，请缩短窗口、分段查询或改用每日采样")
        now_text = business_now().strftime(TIME_FORMAT)
        if begin_time > now_text:
            raise ToolInputError("查询窗口在当前时间之后，还没有观测数据")
        quality_end = min(end_time, now_text)
        times = None
        if sampling == "daily":
            times = list(sample_times or DAILY_SAMPLE_TIMES)

        blocks = await asyncio.gather(*(
            self._block(station.station_uuid, sampling, times, index)
            for index in _block_indexes(start, end, sampling)
        ))
        points = [point for block in blocks for point in block.points]
        normalized, cleaning = normalize_observations(points, begin_time, end_time)
        normalized, excluded_times = comparable_points(normalized, station_reference(station))
        quality = observation_quality(
            normalized, begin_time, quality_end, sample_times=times, cleaning=cleaning, excluded_times=excluded_times,
        )
        if excluded_times:
            quality["coordinate_note"] = coordinate_note(excluded_times)
        quality["requested_end"] = end_time
        quality["evaluated_until"] = quality_end
        oldest_fetch = min(block.fetched_at for block in blocks)
        acquired_at = business_now() - timedelta(seconds=time.monotonic() - oldest_fetch)
        return DisplacementSeries(
            station=station, begin_time=begin_time, end_time=end_time, sampling=sampling,
            sample_times=times, observations=normalized, quality=quality, acquired_at=acquired_at.isoformat(timespec="seconds"),
        )

    async def _block(self, station_uuid: str, sampling: Sampling, sample_times: list[str] | None, index: int) -> _Block:
        key = (station_uuid, sampling, tuple(sample_times or ()), index)
        lock = self._cache.lock_for(key)
        async with lock:
            cached = self._cache.fresh(key)
            if cached is not None:
                return cached
            block_start = _BLOCK_EPOCH + timedelta(days=index * _BLOCK_DAYS[sampling])
            block_end = block_start + timedelta(days=_BLOCK_DAYS[sampling]) - timedelta(seconds=1)
            now = business_now().replace(tzinfo=None)
            if block_start > now:
                return _Block(points=[], fetched_at=time.monotonic())
            async with self._limiter:
                points = await self.client().get_daily_data(
                    station_uuid=station_uuid,
                    begin_time=block_start.strftime(TIME_FORMAT),
                    end_time=min(block_end, now).strftime(TIME_FORMAT),
                    sample_times=sample_times,
                )
            ttl = _HISTORICAL_BLOCK_TTL_SECONDS if block_end < now else _CURRENT_BLOCK_TTL_SECONDS
            block = _Block(points=points, fetched_at=time.monotonic(), ttl_seconds=ttl)
            self._cache.store(key, block)
            return block


def _block_indexes(start: datetime, end: datetime, sampling: Sampling) -> range:
    days = _BLOCK_DAYS[sampling]
    first = (start - _BLOCK_EPOCH).days // days
    last = (end - _BLOCK_EPOCH).days // days
    return range(first, last + 1)


_current: ContextVar[MonitoringData | None] = ContextVar("lma_monitoring_data", default=None)


@asynccontextmanager
async def monitoring_scope(session_id: str | None = None, client_factory=None):
    """一次运行的平台访问范围；默认平台客户端跨入口复用历史数据块，退出时关闭局部作用域。"""
    use_shared = client_factory is None and build_platform_client is _default_platform_client
    cache = _cache_for(session_id, shared_platform=use_shared)
    data = MonitoringData(cache, client_factory or build_platform_client)
    token = _current.set(data)
    try:
        yield data
    finally:
        _current.reset(token)
        await data.aclose()


@asynccontextmanager
async def monitoring():
    """工具使用当前运行的范围；单独调用（测试、评估）时临时建立一个。"""
    data = _current.get()
    if data is not None:
        yield data
        return
    async with monitoring_scope() as scoped:
        yield scoped


def displacement_mm(observation: Observation, reference: dict) -> dict:
    """相对平台固定参考的位移（mm）；参考缺失的方向为 None，不用窗口首点替代。"""
    values = {}
    for axis in AXES:
        value = getattr(observation, axis)
        base = reference.get(axis)
        values[f"d{axis}"] = None if value is None or base is None else round((value - base) * 1000, 3)
    return values


def series_artifact_data(
    series: DisplacementSeries,
    *,
    features: dict | None = None,
    comparisons: dict | None = None,
    group_stations: list[Station] | None = None,
) -> dict:
    """GNSS 序列的客户端展示结构；工具产物与测点页共用，前端用同一张时间轴绘制。"""
    station = series.station
    latitude, longitude = station_coordinates(station)
    points = [observation.as_dict() for observation in series.observations]
    return {
        "station_uuid": station.station_uuid,
        "station_name": station.station_name,
        "begin_time": series.begin_time,
        "end_time": series.end_time,
        "timezone": BUSINESS_TIMEZONE,
        "acquired_at": series.acquired_at,
        "coordinate_unit": "m",
        "summary_unit": "m",
        "total_points": len(points),
        "returned_points": len(points),
        "downsampled": False,
        "sampling": {
            "mode": "sample_times" if series.sampling == "daily" else "hourly",
            "sample_times": series.sample_times,
            "points_limit": len(points),
        },
        "summary": {
            **{axis: _axis_summary([getattr(observation, axis) for observation in series.observations]) for axis in AXES},
            "gaps": series.quality["gaps"],
        },
        "quality": series.quality,
        "reference": {
            "coordinates_m": series.reference,
            "device_uuid": station.device_uuid,
        },
        "features": features or {},
        "comparisons": comparisons or {},
        "location": {
            "group_name": station.group_name,
            "latitude": latitude,
            "longitude": longitude,
            "coordinate_system": "WGS84",
            "group_stations": [
                {
                    "station_uuid": other.station_uuid,
                    "station_name": other.station_name,
                    "station_type": STATION_TYPE_TEXT.get(other.station_type),
                    "latitude": coordinates[0],
                    "longitude": coordinates[1],
                }
                for other, coordinates in ((other, station_coordinates(other)) for other in group_stations or [])
            ],
        },
        "points": points,
    }


def _axis_summary(values: list[float | None]) -> dict:
    numbers = [value for value in values if value is not None]
    if not numbers:
        return {"count": 0}
    return {
        "count": len(numbers), "first": numbers[0], "last": numbers[-1],
        "change": numbers[-1] - numbers[0], "min": min(numbers), "max": max(numbers),
    }
