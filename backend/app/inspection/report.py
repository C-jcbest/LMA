"""依据批次图的终态整理报告，单站复查不会改写以前的批次。"""

import asyncio
import logging
from datetime import timedelta
from typing import Literal

from langchain_core.tools import tool

from app.agent.tool_protocol import ToolFailure, ToolInputError, tool_result
from app.business_time import TIME_FORMAT
from app.monitoring_data import match_names, monitoring, monitoring_scope, station_coordinates
from app.navr.review import review_series
from app.rainfall import daily_rainfall, heavy_rain_events

logger = logging.getLogger(__name__)


async def investigate_station(station, now, factory, storage):
    """单站独立获取历史，辅助证据失败时仍可审阅初筛。"""
    notes = []
    async with monitoring_scope(client_factory=factory) as data:
        start = now - timedelta(days=730)
        try:
            series = await data.displacement(station, start.strftime(TIME_FORMAT), now.strftime(TIME_FORMAT), "daily")
            result = await review_series(series)
        except Exception:
            logger.warning("station review unavailable", exc_info=True)
            result = None
            notes.append("长序列复核未完成。")
    if storage:
        try:
            history = await storage.station_history(station.station_uuid)
            if history["conclusions"]:
                last = history["conclusions"][0]
                notes.append(f"上次调查 {last['begin_time']} 至 {last['end_time']}：{last['status']}。")
        except Exception:
            notes.append("未取得上次调查记录。")
    latitude, longitude = station_coordinates(station)
    if latitude is not None and longitude is not None:
        from app.agent.site import _fetch_terrain

        end = now.date() - timedelta(days=1)
        rain, terrain = await asyncio.gather(
            daily_rainfall(latitude, longitude, end - timedelta(days=89), end),
            _fetch_terrain(latitude, longitude), return_exceptions=True,
        )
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


def report_from_state(key, state):
    rows = []
    summary = {}
    for item in state.get("ui", []):
        props = item["props"]
        if item["name"] == "inspection_summary":
            summary = props
            rows = []
        elif item["name"] == "station_row":
            rows.append(props)
    if summary.get("status") != "done" or len(rows) != summary.get("total"):
        raise ToolFailure("尚未取得完整的巡检结果。")
    priority = {"建议调查": 0, "数据不足": 1, "暂无法分析": 1, "未见明显变化": 2}
    rows.sort(key=lambda row: priority[row["screening"]])
    return {
        "inspection_id": key, "label": summary["label"], "cutoff": summary.get("cutoff", ""),
        "total": summary["total"], "attention": summary["attention"], "rows": rows,
    }


def inspection_tool(start):
    @tool(response_format="content_and_artifact")
    async def run_inspection(scope: Literal["all", "group", "station"], name: str = ""):
        """按用户明确要求新建一次巡检并返回报告，会更新今日页。仅明确要求全网时使用 all。
        group 和 station 需提供明确分组名或测点名。不得仅因查看已有报告、分析趋势而启动。
        """
        target = {"kind": scope}
        if scope != "all" and not name.strip():
            raise ToolInputError("请明确巡检范围")
        if scope == "all" and name:
            raise ToolInputError("指定对象时请用分组或单站范围")
        async with monitoring() as data:
            if scope == "station":
                station = await data.resolve_station(name)
                if station.station_type not in {2, 3}:
                    raise ToolInputError("仅对移动站开展巡检。")
                target["station_uuid"] = station.station_uuid
            if scope == "group":
                groups = {s.group_uuid: s.group_name for s in await data.stations() if s.station_type in {2, 3}}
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
