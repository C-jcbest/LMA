"""依据批次图的终态整理报告，单站复查不会改写以前的批次。"""

import asyncio
import logging
import re
from datetime import timedelta
from typing import Literal

from langchain.tools import ToolRuntime, tool
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from app.agent.tool_protocol import ToolFailure, ToolInputError, tool_result
from app.business_time import TIME_FORMAT
from app.monitoring_data import DISPLACEMENT_STATION_TYPES, match_names, monitoring, monitoring_scope, name_key, station_coordinates
from app.navr.review import review_series
from app.rainfall import daily_rainfall, heavy_rain_events

logger = logging.getLogger(__name__)


async def investigate_station(station, now, factory, storage):
    """单站独立获取历史，三路无依赖取数并发执行，辅助证据失败时仍可审阅初筛。"""
    notes = []

    async def _run_review():
        async with monitoring_scope(session_id="inspection-review", client_factory=factory) as data:
            start = now - timedelta(days=730)
            series = await data.displacement(station, start.strftime(TIME_FORMAT), now.strftime(TIME_FORMAT), "daily")
            return await review_series(series)

    async def _load_history():
        return await storage.station_history(station.station_uuid) if storage else None

    latitude, longitude = station_coordinates(station)
    has_coords = latitude is not None and longitude is not None
    if has_coords:
        from app.agent.site import _fetch_terrain
        end = now.date() - timedelta(days=1)
        review_out, history_out, rain, terrain = await asyncio.gather(
            _run_review(),
            _load_history(),
            daily_rainfall(latitude, longitude, end - timedelta(days=89), end),
            _fetch_terrain(latitude, longitude),
            return_exceptions=True,
        )
    else:
        review_out, history_out = await asyncio.gather(_run_review(), _load_history(), return_exceptions=True)
        rain = terrain = None
    for outcome in (review_out, history_out, rain, terrain):
        if isinstance(outcome, BaseException) and not isinstance(outcome, Exception):
            raise outcome

    if isinstance(review_out, Exception):
        logger.warning("station review unavailable", exc_info=review_out)
        result = None
        notes.append("长序列复核未完成。")
    else:
        result = review_out

    if storage:
        if isinstance(history_out, Exception):
            notes.append("未取得上次调查记录。")
        elif history_out and history_out["conclusions"]:
            last = history_out["conclusions"][0]
            notes.append(f"上次调查 {last['begin_time']} 至 {last['end_time']}：{last['status']}。")

    if has_coords:
        if isinstance(rain, Exception) or not any(day["value"] is not None for day in rain):
            notes.append("历史降雨资料不可用。")
        else:
            events = heavy_rain_events(rain)
            if events:
                peak = max(events, key=lambda item: item.total_mm)
                notes.append(f"近 90 天记录中累计雨量最大的大雨过程为 {peak.start} 至 {peak.end}，共 {peak.total_mm:.1f} mm。")
            if any(day["value"] is None for day in rain):
                notes.append("部分日期无降雨记录。")
        if isinstance(terrain, Exception) or not terrain[0]:
            notes.append("未取得坡向。")
        else:
            notes.append(f"区域 DEM 下坡方位角 {terrain[0]['aspect_degrees']}°（约 90 m 分辨率）。")
    else:
        notes.append("无有效坐标，未核对降雨与地形。")
    return {"navr": result, "context_notes": notes}


def report_from_state(key, state, *, include_images=True):
    rows = []
    summary = {}
    for item in state.get("ui", []):
        props = item["props"]
        if item["name"] == "inspection_summary":
            summary = props
            rows = []
        elif item["name"] == "station_row":
            row = dict(props)
            if not include_images:
                if row.get("vision"):
                    row["vision"] = {name: value for name, value in row["vision"].items() if name != "image"}
                if row.get("navr"):
                    row["navr"] = {**row["navr"], "images": []}
            rows.append(row)
    if summary.get("status") != "done" or len(rows) != summary.get("total"):
        raise ToolFailure("尚未取得完整的巡检结果。")
    priority = {"建议调查": 0, "数据不足": 1, "暂无法分析": 1, "未见明显变化": 2}
    rows.sort(key=lambda row: priority[row["screening"]])
    return {
        "inspection_id": key, "label": summary["label"], "cutoff": summary.get("cutoff", ""),
        "total": summary["total"], "attention": summary["attention"], "rows": rows,
    }


def check_inspection_request(messages, scope: str, name: str) -> None:
    """巡检会写入今日页。按本轮原始问题核对范围，工具返回和历史摘要不能授权新批次。"""
    for message in reversed(messages):
        if isinstance(message, ToolMessage) and message.name == "run_inspection" and message.status == "success":
            raise ToolInputError("本轮已有巡检结果，请直接使用。")
        if isinstance(message, AIMessage):
            calls = [call for call in message.tool_calls if call["name"] == "run_inspection"]
            if len(calls) > 1:
                raise ToolInputError("一次只能巡检一个范围。")
        if isinstance(message, HumanMessage) and message.additional_kwargs.get("lc_source") != "summarization":
            question = message.text
            break
    else:
        raise ToolInputError("请先明确要发起巡检的范围。")

    if not re.search(r"巡检|排查", question) or re.search(
        r"(?:不必|不用|无需|不要|禁止|别|取消|怎么|如何|是否|有没有|上次|历史|已完成|查看|查阅|看看|导出).{0,16}(?:巡检|排查)"
        r"|巡检(?:过|了吗|记录|结果|报告|进度|状态|方法|流程|是什么)", question,
    ):
        raise ToolInputError("未确认需要新建巡检，请勿启动。")
    if scope == "all":
        if not re.search(r"全网|全站点|全量|(?:所有|全部)(?:的)?(?:测点|站点|移动站|分组)", question):
            raise ToolInputError("未明确要求全网巡检，请核对范围。")
        if re.search(r"(?:组|分组)(?:内|中|下|的)", question):
            raise ToolInputError("范围涉及具体分组，请明确分组名。")
        return
    key = name_key(name)
    if not key or not re.search(r"(?<![a-z0-9])" + re.escape(key) + r"(?![a-z0-9])", name_key(question)):
        raise ToolInputError("巡检范围需与本轮问题中的分组名或测点名一致。")


def inspection_tool(start):
    @tool(response_format="content_and_artifact")
    async def run_inspection(scope: Literal["all", "group", "station"], runtime: ToolRuntime, name: str = ""):
        """按用户明确要求新建一次巡检并返回报告，会更新今日页。仅明确要求全网时使用 all。
        group 和 station 需提供明确分组名或测点名。不得仅因查看已有报告、分析趋势而启动。
        """
        check_inspection_request(runtime.state["messages"], scope, name)
        target = {"kind": scope}
        if scope == "all" and name:
            raise ToolInputError("指定对象时请用分组或单站范围")
        async with monitoring() as data:
            if scope == "station":
                station = await data.resolve_station(name)
                if station.station_type not in DISPLACEMENT_STATION_TYPES:
                    raise ToolInputError("仅对移动站开展巡检。")
                target["station_uuid"] = station.station_uuid
            if scope == "group":
                groups = {s.group_uuid: s.group_name for s in await data.stations() if s.station_type in DISPLACEMENT_STATION_TYPES}
                matches = match_names(list(groups), name, groups.get)
                if len(matches) != 1:
                    options = "、".join(groups[key] for key in matches[:10])
                    raise ToolInputError(f"请确认唯一分组。匹配分组：{options or '无'}")
                target["group_uuid"] = matches[0]
        report = await start(target)
        brief = []
        for row in report["rows"]:
            item = {k: row[k] for k in ("station_name", "group_name", "screening", "change", "triggers", "quality", "context_notes") if k in row}
            vision = row.get("vision", {})
            item["vision"] = {k: v for k, v in vision.items() if k != "image"}
            navr = row.get("navr")
            if navr:
                item["review"] = {k: navr[k] for k in ("state", "intervals", "limitations")}
            brief.append(item)
        report["rows"] = brief
        return tool_result(report, kind="inspection_brief")

    return run_inspection
