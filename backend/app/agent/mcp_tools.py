"""外部只读传感器。运维显式许可的名称和远端只读声明须同时满足。"""

import asyncio
import logging
from contextlib import asynccontextmanager

from langchain_core.tools import StructuredTool

from app.agent.tool_protocol import ToolFailure, tool_result

logger = logging.getLogger(__name__)


@asynccontextmanager
async def session(url):
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client

    async with streamable_http_client(url) as (reader, writer, _):
        async with ClientSession(reader, writer) as client:
            await client.initialize()
            yield client


def sensor_tool(url, name, description, schema):
    async def read(**arguments):
        try:
            async with asyncio.timeout(20), session(url) as client:
                response = await client.call_tool(name, arguments)
        except Exception as exc:
            raise ToolFailure("外部传感器查询失败，未取得该项观测。") from exc
        if response.isError or not response.structuredContent:
            raise ToolFailure("传感器未返回可核验的结构化观测。")
        raw = response.structuredContent
        if not isinstance(raw, dict) or not isinstance(raw.get("observed_at"), str):
            raise ToolFailure("传感器的时间、读数或单位无效。")
        try:
            content, envelope = tool_result(raw, kind="sensor_reading")
            envelope["observedAt"] = envelope["data"]["observed_at"]
        except ValueError as exc:
            raise ToolFailure("传感器的时间、读数或单位无效。") from exc
        return content, envelope

    return StructuredTool.from_function(
        coroutine=read, name="sensor_" + name, description=description,
        args_schema=schema, response_format="content_and_artifact",
    )


async def _discover_one(server):
    try:
        async with asyncio.timeout(8), session(str(server.url)) as client:
            return server, (await client.list_tools()).tools
    except Exception:
        logger.warning("外部传感器发现失败，未挂载该服务")
        return server, None


async def discover_sensors(servers):
    discovered = await asyncio.gather(*(_discover_one(server) for server in servers))
    result = []
    seen = set()
    for server, tools in discovered:
        if tools is None:
            continue
        for item in tools:
            if item.name not in server.tools or not item.annotations or not item.annotations.readOnlyHint:
                continue
            if item.name in seen:
                raise ValueError("外部传感器名称重复")
            seen.add(item.name)
            result.append(sensor_tool(str(server.url), item.name, server.tools[item.name], item.inputSchema))
    return result
