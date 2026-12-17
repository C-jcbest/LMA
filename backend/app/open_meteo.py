"""Open-Meteo 与外部公开数据接口：共用地址、超时与按事件循环复用的连接池。"""

import asyncio
from weakref import WeakKeyDictionary

import httpx

FORECAST_ENDPOINT = "https://api.open-meteo.com/v1/forecast"
ARCHIVE_ENDPOINT = "https://archive-api.open-meteo.com/v1/archive"
HTTP_TIMEOUT_SECONDS = 30

_clients: WeakKeyDictionary[asyncio.AbstractEventLoop, dict[tuple[float, bool], httpx.AsyncClient]] = WeakKeyDictionary()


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
