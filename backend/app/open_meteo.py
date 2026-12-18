"""Open-Meteo 与外部公开数据接口：共用地址、超时、连接池与有界 TTL-LRU 缓存。"""

import asyncio
import time
from collections import OrderedDict
from typing import Generic, TypeVar
from weakref import WeakKeyDictionary

import httpx

FORECAST_ENDPOINT = "https://api.open-meteo.com/v1/forecast"
ARCHIVE_ENDPOINT = "https://archive-api.open-meteo.com/v1/archive"
HTTP_TIMEOUT_SECONDS = 30

_K = TypeVar("_K")
_V = TypeVar("_V")


class TtlLruCache(Generic[_K, _V]):
    """进程内有界 TTL-LRU 缓存，供外部公开接口的短时结果复用。"""

    def __init__(self, *, ttl_seconds: float, max_entries: int):
        self._ttl_seconds = ttl_seconds
        self._max_entries = max_entries
        self._entries: OrderedDict[_K, tuple[float, _V]] = OrderedDict()

    def get(self, key: _K) -> _V | None:
        cached = self._entries.get(key)
        if cached is None or time.monotonic() - cached[0] >= self._ttl_seconds:
            return None
        self._entries.move_to_end(key)
        return cached[1]

    def set(self, key: _K, value: _V) -> None:
        self._entries[key] = (time.monotonic(), value)
        self._entries.move_to_end(key)
        while len(self._entries) > self._max_entries:
            self._entries.popitem(last=False)

    def clear(self) -> None:
        self._entries.clear()


_daily_precip_cache: TtlLruCache[tuple[float, float, str, str], list[dict]] = TtlLruCache(
    ttl_seconds=6 * 3600,
    max_entries=256,
)

_clients: WeakKeyDictionary[asyncio.AbstractEventLoop, dict[tuple[float, bool], httpx.AsyncClient]] = WeakKeyDictionary()


def _precip_key(latitude: float, longitude: float, start_date: str, end_date: str) -> tuple[float, float, str, str]:
    return (round(float(latitude), 3), round(float(longitude), 3), start_date, end_date)


def get_cached_daily_precipitation(latitude: float, longitude: float, start_date: str, end_date: str) -> list[dict] | None:
    return _daily_precip_cache.get(_precip_key(latitude, longitude, start_date, end_date))


def cache_daily_precipitation(latitude: float, longitude: float, start_date: str, end_date: str, days: list[dict]) -> None:
    if not days:
        return
    _daily_precip_cache.set(_precip_key(latitude, longitude, start_date, end_date), days)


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
