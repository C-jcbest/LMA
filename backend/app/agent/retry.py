"""官方重试 middleware 的异常分类：只重试明确的瞬时失败。"""

import asyncio
from collections.abc import Callable
from contextlib import contextmanager
from contextvars import ContextVar

import httpx
from langchain.agents.middleware import ModelRetryMiddleware
from openai import APIConnectionError, APIStatusError


def is_transient_error(exc: BaseException) -> bool:
    if isinstance(exc, BaseExceptionGroup):
        return bool(exc.exceptions) and all(is_transient_error(item) for item in exc.exceptions)
    if isinstance(exc, (TimeoutError, ConnectionError, httpx.TimeoutException, httpx.NetworkError, httpx.RemoteProtocolError)):
        return True
    if isinstance(exc, APIConnectionError):
        return not isinstance(exc.__cause__, (httpx.InvalidURL, httpx.UnsupportedProtocol, httpx.LocalProtocolError))
    if isinstance(exc, APIStatusError):
        return exc.status_code in {408, 429, 500, 502, 503, 504}
    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code
        return status in {408, 429, 500, 502, 503, 504}
    return False


class ModelStream:
    """一次调查同时只有一个主模型请求，区分首包等待与流中片段停顿。"""

    def __init__(self, idle_seconds: float = 15, *, first_chunk_seconds: float | None = None):
        self.idle_seconds = idle_seconds
        self.first_chunk_seconds = idle_seconds if first_chunk_seconds is None else first_chunk_seconds
        self.stopped = False
        self.retries = 0
        self._deadline: asyncio.Timeout | None = None
        self._task: asyncio.Task | None = None
        self._visible_output = False
        self._on_retry: Callable[[], None] | None = None

    @contextmanager
    def bind(self, on_retry: Callable[[], None]):
        token = _current_stream.set(self)
        self._on_retry = on_retry
        try:
            yield
        finally:
            self.stop()
            self._on_retry = None
            _current_stream.reset(token)

    def stop(self):
        self.stopped = True
        if self._task is not None and not self._task.done():
            self._task.cancel()

    def received(self, *, visible: bool):
        if self._deadline is None or self._deadline.expired():
            return
        self._visible_output |= visible
        self._deadline.reschedule(asyncio.get_running_loop().time() + self.idle_seconds)

    async def attempt(self, request, handler, *, retry: bool):
        if self.stopped:
            raise asyncio.CancelledError
        if retry:
            self.retries += 1
            if self._on_retry is not None:
                self._on_retry()
        self._task = asyncio.current_task()
        self._visible_output = False
        try:
            async with asyncio.timeout(self.first_chunk_seconds) as deadline:
                self._deadline = deadline
                return await handler(request)
        except Exception as error:
            if self.stopped:
                raise asyncio.CancelledError from error
            # 已发出的正文或工具参数不能在同一条流里重放。
            if self._visible_output and is_transient_error(error):
                raise RuntimeError("模型输出中断，已保留已完成步骤") from error
            raise
        finally:
            self._deadline = None
            self._task = None


_current_stream: ContextVar[ModelStream | None] = ContextVar("model_stream", default=None)


class StreamingModelRetryMiddleware(ModelRetryMiddleware):
    """沿用官方退避和重试预算，为每次独立的流式尝试设置空闲时限。"""

    async def awrap_model_call(self, request, handler):
        stream = _current_stream.get()
        if stream is None:
            return await super().awrap_model_call(request, handler)

        first = True

        async def attempt(current):
            nonlocal first
            retry = not first
            first = False
            return await stream.attempt(current, handler, retry=retry)

        return await super().awrap_model_call(request, attempt)
