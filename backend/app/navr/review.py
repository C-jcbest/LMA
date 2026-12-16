"""共用日历上的数值锚点与受限双视图复核。"""

import asyncio
import base64
import json
import logging
from datetime import date, timedelta
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from typing import Literal

import numpy as np
from pydantic import BaseModel, Field

from app.inspection.vision import PLOT_LOCK, judge_images, vision_configured
from app.monitoring_data import DisplacementSeries
from app.observations import COORDINATE_BREAK_METERS
from app.navr.decoding import candidate_intervals, decode_activity, postprocess, runs
from app.navr.features import COVERAGE, feature_matrix
from app.navr.preprocess import clean

logger = logging.getLogger(__name__)
MODELS = Path(__file__).with_name("models")
PROMPT = (MODELS.parents[1] / "agent/prompts/navr.md").read_text(encoding="utf-8")
MIN_SPAN = 365
LIMIT = "有效日序列不足，无法识别长期活动区间。"


class Decision(BaseModel):
    candidate: int = Field(ge=1, le=8, strict=True)
    decision: Literal["keep", "reject"]
    start: int | None = Field(default=None, strict=True)
    end: int | None = Field(default=None, strict=True)
    reason: str = Field(min_length=1, max_length=120)


class Review(BaseModel):
    decisions: list[Decision] = Field(max_length=8)


@lru_cache
def detector():
    from xgboost import Booster

    model = Booster(params={"nthread": 1})
    model.load_model(MODELS / "detector.json")
    selection = json.loads((MODELS / "selection.json").read_text())
    screen = json.loads((MODELS / "screen.json").read_text())
    return model, selection["detector"], selection["postprocessed"], screen["screen_threshold"]


def daily_values(series: DisplacementSeries):
    points = [p for p in series.observations if None not in (p.e, p.n, p.u)]
    if not points:
        return None
    origin = date.fromisoformat(points[0].data_time[:10])
    days = (date.fromisoformat(points[-1].data_time[:10]) - origin).days + 1
    # 以首个三分量有效日为绘图原点，不产生固定参考累计偏移。
    values = np.full((days, 3), np.nan)
    for point in points:
        day = (date.fromisoformat(point.data_time[:10]) - origin).days
        values[day] = [point.e, point.n, point.u]
    return origin, (values - values[0]) * 1000


def detect(values, offsets):
    cleaned, usable, info = clean(values, offsets)
    if usable.sum() < len(values) * COVERAGE:
        return None
    model, settings, post, threshold = detector()
    scales = settings["scales"]
    matrix, names = feature_matrix(cleaned, usable, scales)
    supported = usable & np.isfinite(matrix[:, names.index(f"speed_{min(scales)}")])
    if supported.sum() < settings["minimum"]:
        return None
    probability = np.zeros(len(matrix))
    probability[supported] = model.inplace_predict(matrix[supported])
    observed = np.isfinite(values).all(axis=1)
    anchors = postprocess(probability, settings, post["hysteresis_ratio"], post["merge_gap"], supported, observed)
    candidates = candidate_intervals(probability, threshold, supported, observed)
    return cleaned, supported, observed, info, anchors, candidates


def fuse(review, candidates, anchors, supported, observed):
    decisions = {d.candidate: d for d in review.decisions}
    if len(decisions) != len(review.decisions) or set(decisions) != set(range(1, len(candidates) + 1)):
        raise ValueError("候选编号缺失或重复")
    invalid = set()
    mask = anchors == 1
    for number, (first, last) in enumerate(candidates, 1):
        item = decisions[number]
        if not (anchors[first:last + 1] == 1).any():
            continue
        if item.decision == "reject":
            mask[first:last + 1] = False
        else:
            if item.start is None or item.end is None or not first <= item.start <= item.end <= last:
                invalid.add(number)
                continue
            if not (anchors[item.start:item.end + 1] == 1).any():
                invalid.add(number)
                continue
            mask[first:last + 1] = False
            mask[item.start:item.end + 1] = True
    return decode_activity(mask, supported, observed, detector()[1]["minimum"]), invalid


def render_views(cleaned, candidates, offsets, origin):
    from app.navr.plots import render_overview, render_zoom

    overview = BytesIO()
    buffers = [overview]
    with PLOT_LOCK:
        render_overview(cleaned, candidates, offsets, overview, origin)
        if candidates:
            zoom = BytesIO()
            render_zoom(cleaned, candidates, zoom)
            buffers.append(zoom)
    return ["data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii") for buf in buffers]


async def review_series(series, known_offsets=()):
    result = {
        "station_uuid": series.station.station_uuid, "station_name": series.station.station_name,
        "begin_time": series.begin_time, "end_time": series.end_time,
        "state": "insufficient", "anchors": [], "intervals": [], "candidates": [], "images": [],
        "limitations": [],
    }
    limits = result["limitations"]
    if series.quality.get("coordinate_note"):
        limits.append(series.quality["coordinate_note"])
    record = daily_values(series)
    if record is None:
        limits.insert(0, LIMIT)
        return result
    origin, values = record
    if np.nanmax(np.abs(values)) >= COORDINATE_BREAK_METERS * 1000:
        limits.append("同站坐标跨越千米，无法确认可比时段。请核对坐标基准。")
        return result

    def window(first, last):
        begin = origin + timedelta(days=first)
        end = origin + timedelta(days=last)
        return f"{begin} 至 {end}"

    days = len(values)
    count = int(np.isfinite(values).all(axis=1).sum())
    result.update(origin=str(origin), span=days)
    limits.append(
        f"首末三向有效观测为 {window(0, days - 1)}，共 {days} 天，"
        f"其中三向有效 {count} 天，缺失或分量不全 {days - count} 天。"
    )
    offsets = sorted({(day - origin).days for day in known_offsets if 0 < (day - origin).days < days})
    detected = None
    if days >= MIN_SPAN and count >= days * COVERAGE:
        detected = await asyncio.to_thread(detect, values, offsets)
    if detected is None:
        reason = f"可比记录跨度不足 {MIN_SPAN} 天" if days < MIN_SPAN else "有效覆盖或双侧观测支持不足"
        limits.insert(0, reason + "，未判读长期活动区间。")
        if count >= 2:
            try:
                result["images"] = await asyncio.to_thread(render_views, values, [], [], origin)
            except Exception:
                logger.warning("NAVR overview unavailable", exc_info=True)
                limits.append("日位移图未能生成。")
        return result
    cleaned, supported, observed, info, anchors, candidates = detected

    def periods(labels):
        return [window(first, stop - 1) for first, stop in runs(labels == 1)]

    supported_days = np.flatnonzero(supported)
    first, last = int(supported_days[0]), int(supported_days[-1])
    limits.append(
        f"可评估日期分布在 {window(first, last)}，共 {len(supported_days)} 天。"
        "可评估天数另受双侧窗口与去噪影响，两端及缺测时段不能据此判稳。"
    )
    if not info["seasonal_removed"]:
        limits.append("可用于拟合的日数不足，未扣除季节项。")
    result.update(
        state="numeric", anchors=periods(anchors), intervals=periods(anchors),
        supported_days=len(supported_days),
        spike_days=int(observed.sum() - np.isfinite(cleaned).all(axis=1).sum()),
        seasonal_removed=bool(info["seasonal_removed"]), offset_dates=[str(origin + timedelta(days=i)) for i in offsets],
        candidates=[{"period": window(start, end)} for start, end in candidates],
    )
    review_candidates = candidates if result["anchors"] else []
    try:
        images = await asyncio.to_thread(render_views, cleaned, review_candidates, offsets, origin)
        result["images"] = images
        if not review_candidates:
            return result
        if not vision_configured():
            result["state"] = "partial"
            limits.append("未配置视觉服务，仅显示数值锚点。")
            return result
        review = await judge_images(images, PROMPT, f"候选日序号（含首尾，从 C1 开始）：{candidates}", Review)
        labels, invalid = fuse(review, candidates, anchors, supported, observed)
        for decision in review.decisions:
            item = result["candidates"][decision.candidate - 1]
            first, last = candidates[decision.candidate - 1]
            if not (anchors[first:last + 1] == 1).any():
                item.update(reason="与数值锚点无交集，未纳入结果")
                continue
            if decision.candidate in invalid:
                item.update(reason="修正边界无效，保留数值锚点")
                continue
            item.update(decision=decision.decision, reason=decision.reason)
        result.update(state="reviewed", intervals=periods(labels))
        if invalid:
            result["state"] = "partial"
            limits.append("部分候选修正越界，相应区间保留数值锚点。")
    except Exception:
        logger.warning("NAVR visual review unavailable", exc_info=True)
        result["state"] = "partial"
        limits.append("图形复核未完成或边界不合法，保留数值锚点。")
    return result
