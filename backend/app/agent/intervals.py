from datetime import date

from langchain_core.tools import tool
from pydantic import Field

from app.agent.tool_inputs import TimeWindowInput
from app.agent.tool_protocol import tool_result
from app.monitoring_data import monitoring, non_displacement_note
from app.navr.review import review_series


class IntervalInput(TimeWindowInput):
    known_offset_dates: list[date] = Field(default_factory=list, max_length=24)


@tool(response_format="content_and_artifact", args_schema=IntervalInput)
async def review_deformation_intervals(station_name_or_uuid, begin_time, end_time, known_offset_dates=()):
    """回溯移动站至少一年（优先两年）的形变活动区间，按日分析并尝试图形复核。
    北京时间 YYYY-MM-DD HH:mm:ss。仅在用户明确提供设备变更日期时填 known_offset_dates。
    不能用于近期动态判稳或灾害预测。登记调查状态仍需相应窗口的位移观测。
    """
    async with monitoring() as data:
        station = await data.resolve_station(station_name_or_uuid)
        note = non_displacement_note(station.station_type)
        if note:
            return note, None
        series = await data.displacement(station, begin_time, end_time, sampling="daily")
    result = await review_series(series, known_offset_dates)
    facts = {key: value for key, value in result.items() if key != "images"}
    return tool_result(
        facts, display=result, kind="navr_review", observed_at=series.acquired_at,
        status="partial" if result["state"] in {"partial", "insufficient"} else "success",
        limitations=result["limitations"],
    )
