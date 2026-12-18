"""手动触发的批量巡检：逐测点读取上游数据、初筛并保存结果。"""

import asyncio
import logging
from collections import defaultdict
from datetime import datetime, timedelta
from typing import Callable

import httpx

from app.beidou.client import BeidouApiError, BeidouClient
from app.beidou.schemas import GnssDataPoint, Station
from app.monitoring_data import DAILY_SAMPLE_TIMES, DISPLACEMENT_STATION_TYPES
from app.observations import comparable_points, coordinate_note, station_reference
from app.business_time import TIME_FORMAT, business_now
from app.inspection.screening import (
    Finding,
    LONG_WINDOW_DAYS,
    RECENT_WINDOW_DAYS,
    ScreeningResult,
    apply_group_checks,
    screen_station,
)
from app.server.storage import SessionStorage

logger = logging.getLogger(__name__)

_DISPLACEMENT_STATION_TYPES = DISPLACEMENT_STATION_TYPES
_LONG_WINDOW_SAMPLE_TIMES = list(DAILY_SAMPLE_TIMES)
_UPSTREAM_CONCURRENCY = 4


async def screen_with_points(
    client: BeidouClient, station: Station, limiter: asyncio.Semaphore, now: datetime,
) -> tuple[ScreeningResult, list[GnssDataPoint], list[GnssDataPoint]]:
    """两个窗口共用巡检截止时间，数值和视觉判读使用同一批观测。"""
    end_time = now.strftime(TIME_FORMAT)

    async def fetch(days, sample_times=None):
        begin = (now - timedelta(days=days)).strftime(TIME_FORMAT)
        async with limiter:
            try:
                return await client.get_daily_data(station.station_uuid, begin, end_time, sample_times=sample_times)
            except (BeidouApiError, httpx.HTTPError):
                logger.warning("inspection request failed: %s days=%s", station.station_uuid, days)
            except Exception:
                logger.exception("inspection station failed: %s days=%s", station.station_uuid, days)
            return None

    long_points, recent_points = await asyncio.gather(
        fetch(LONG_WINDOW_DAYS, _LONG_WINDOW_SAMPLE_TIMES), fetch(RECENT_WINDOW_DAYS),
    )
    if long_points is None and recent_points is None:
        return ScreeningResult("暂无法分析", ["监测平台数据暂不可用"]), [], []
    try:
        reference = station_reference(station)
        daily, daily_excluded = comparable_points(long_points or [], reference)
        hourly, hourly_excluded = comparable_points(recent_points or [], reference)
        result = screen_station(daily, hourly, reference, now)
        for window, excluded in (("long", daily_excluded), ("recent", hourly_excluded)):
            note = coordinate_note(excluded)
            if note:
                result.findings.append(Finding("data", "quality", note, window=window))
                result.reasons.append(note)
        if long_points is None or recent_points is None:
            missing = "长期" if long_points is None else "近期"
            note = f"{missing}窗口取数失败"
            # 没有拿到这个窗口，不应把它表述成设备离线或实际缺测。
            missing_window = "long" if long_points is None else "recent"
            result.findings = [item for item in result.findings if item.window != missing_window]
            result.findings.insert(0, Finding("data", "quality", note, window=missing_window))
            result.reasons = [item.text for item in result.findings]
        return result, daily, hourly
    except Exception:
        logger.exception("inspection screening failed: %s", station.station_uuid)
        return ScreeningResult("暂无法分析", ["该测点初筛计算失败"]), [], []


async def run_inspection(
    storage: SessionStorage,
    inspection_id: str,
    build_client: Callable[[], BeidouClient],
) -> None:
    status = "error"
    try:
        async with build_client() as client:
            stations = [
                station for station in await client.get_stations()
                if station.station_type in _DISPLACEMENT_STATION_TYPES
            ]
            await storage.set_inspection_total(inspection_id, len(stations))
            limiter = asyncio.Semaphore(_UPSTREAM_CONCURRENCY)

            now = business_now().replace(tzinfo=None)

            async def screen_and_count(station: Station) -> ScreeningResult:
                result, _, _ = await screen_with_points(client, station, limiter, now)
                await storage.increment_inspection_progress(inspection_id)
                return result

            results = await asyncio.gather(*(screen_and_count(station) for station in stations))

        by_group: dict[str, list[ScreeningResult]] = defaultdict(list)
        for station, result in zip(stations, results):
            by_group[station.group_uuid].append(result)
        for group_results in by_group.values():
            apply_group_checks(group_results)

        await storage.save_inspection_stations(inspection_id, list(zip(stations, results)))
        status = "success"
    except asyncio.CancelledError:
        status = "interrupted"
        raise
    except Exception:
        logger.exception("inspection failed: %s", inspection_id)
    finally:
        await asyncio.shield(storage.finish_inspection(inspection_id, status))
