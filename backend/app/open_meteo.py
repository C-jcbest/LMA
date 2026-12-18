"""Open-Meteo 与外部公开数据接口：共用地址、超时、连接池与历史日雨量缓存。"""

import asyncio
import time
from collections import OrderedDict
from weakref import WeakKeyDictionary

import httpx

FORECAST_ENDPOINT = "https://api.open-meteo.com/v1/forecast"
ARCHIVE_ENDPOINT = "https://archive-api.open-meteo.com/v1/archive"
HTTP_TIMEOUT_SECONDS = 30

_PRECIP_CACHE_TTL_SECONDS = 6 * 3600
_PRECIP_CACHE_MAX_ENTRIES = 256
_daily_precip_cache: OrderedDict[tuple[float, float, str, str], tuple[float, list[dict]]] = OrderedDict()

_clients: WeakKeyDictionary[asyncio.AbstractEventLoop, dict[tuple[float, bool], httpx.AsyncClient]] = WeakKeyDictionary()


def _precip_key(latitude: float, longitude: float, start_date: str, end_date: str) -> tuple[float, float, str, str]:
    return (round(float(latitude), 3), round(float(longitude), 3), start_date, end_date)


def get_cached_daily_precipitation(latitude: float, longitude: float, start_date: str, end_date: str) -> list[dict] | None:
    key = _precip_key(latitude, longitude, start_date, end_date)
    cached = _daily_precip_cache.get(key)
    if cached is None or time.monotonic() - cached[0] >= _PRECIP_CACHE_TTL_SECONDS:
        return None
    _daily_precip_cache.move_to_end(key)
    return cached[1]


def cache_daily_precipitation(latitude: float, longitude: float, start_date: str, end_date: str, days: list[dict]) -> None:
    if not days:
        return
    key = _precip_key(latitude, longitude, start_date, end_date)
    _daily_precip_cache[key] = (time.monotonic(), days)
    _daily_precip_cache.move_to_end(key)
    while len(_daily_precip_cache) > _PRECIP_CACHE_MAX_ENTRIES:
        _daily_precip_cache.popitem(last=False)


def shared_http_client(*, timeout: float = HTTP_TIMEOUT_SECONDS, follow_redirects: bool = True) -> httpx.AsyncClient:
    """按当前事件循环复用连接池，避免每次外部请求重新握手；测试隔离循环互不污染。"""
    loop = asyncio.get_running_loop()
    bucket = _clients.setdefault(loop, {})
    key = (float(timeout), follow_redirects)
    client = bucket.get(key)
    if client is None or client.is_closed:
        client = httpx.AsyncClient(
            timeout=timeout,
            follow_redirects=follow_redirects,
            limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
        )
        bucket[key] = client
    return client


async def close_shared_http_clients() -> None:
    loop = asyncio.get_running_loop()
    bucket = _clients.pop(loop, None)
    if not bucket:
        return
    await asyncio.gather(*(client.aclose() for client in bucket.values() if not client.is_closed), return_exceptions=True)
