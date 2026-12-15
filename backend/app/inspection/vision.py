"""范围巡检的视觉初判：同图对照长期和近期，独立于数值初筛。"""

import base64
import math
from datetime import datetime, timedelta
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from statistics import median
from threading import Lock
from typing import Literal, Sequence

from langchain_core.messages import HumanMessage, SystemMessage
from pydantic import BaseModel, Field

from app.agent.models import create_chat_model
from app.beidou.schemas import GnssDataPoint
from app.business_time import TIME_FORMAT
from app.config import get_settings
from app.observations import normalize_observations, sampling_calendar

VISION_PROMPT = (Path(__file__).parents[1] / "agent" / "prompts" / "inspection_vision.md").read_text(encoding="utf-8")

_AXES = (("n", "#2563eb"), ("e", "#06846b"), ("u", "#c76117"))
_VISION_TIMEOUT_SECONDS = 90
PLOT_LOCK = Lock()


class VisionVerdict(BaseModel):
    model_config = {"extra": "ignore"}

    shape: Literal["平稳", "缓慢同向", "台阶", "加速", "往返波动", "数据异常", "难以判断"]
    summary: str = Field(max_length=120)
    data_quality: Literal["正常", "可疑"]
    confidence: Literal["低", "中", "高"]


def vision_configured() -> bool:
    settings = get_settings()
    return bool(settings.vision_base_url and settings.vision_model)


@lru_cache
def _vision_model():
    settings = get_settings()
    return create_chat_model(
        provider=settings.vision_provider,
        model=settings.vision_model,
        api_key=settings.vision_api_key,
        base_url=settings.vision_base_url,
        thinking=settings.vision_thinking,
        protocol=settings.vision_protocol,
        temperature=0,
        max_completion_tokens=2000,
        timeout=_VISION_TIMEOUT_SECONDS,
    )


def _plot_component(panel, moments, values, color, radius):
    import pandas as pd

    first = next((value for value in values if value is not None), None)
    if first is None:
        panel.text(0.5, 0.5, "no data", transform=panel.transAxes, ha="center")
        return
    raw = (pd.Series(values, dtype=float) - first) * 1000
    # 不让滤波跨过缺口，也不把离群值压到主曲线上。
    segments = raw.isna().cumsum()
    smooth = raw.groupby(segments).transform(
        lambda group: group.rolling(2 * radius + 1, center=True, min_periods=1).median()
    ).where(raw.notna())
    differences = raw.diff().dropna()
    noise = 0.0
    if not differences.empty:
        noise = 1.4826 * (differences - differences.median()).abs().median() / math.sqrt(2)
    low, high = smooth.min(), smooth.max()
    middle = (low + high) / 2
    span = max(high - low + 8 * noise, 12 * noise, 6.0)
    bottom, top = middle - span / 2, middle + span / 2
    panel.set_ylim(bottom, top)
    panel.plot(moments, raw, color=color, lw=0.7, alpha=0.5, marker=".", markersize=3)
    panel.plot(moments, smooth, color=color, lw=1.8)
    for boundary, marker, mask in ((top, "^", raw > top), (bottom, "v", raw < bottom)):
        clipped = [moments[index] for index in raw.index[mask]]
        if clipped:
            panel.scatter(clipped, [boundary] * len(clipped), marker=marker, color="#c83232", clip_on=False)


def _plot_window(axes, points, now, *, days, daily):
    from matplotlib.dates import DateFormatter
    from matplotlib.ticker import MaxNLocator

    begin = (now - timedelta(days=days)).strftime(TIME_FORMAT)
    end = now.strftime(TIME_FORMAT)
    calendar = sampling_calendar(begin, end, sample_times=["15:00"] if daily else None)
    normalized, _ = normalize_observations(points, begin, end)
    by_time = {point.data_time: point for point in normalized}
    moments = [datetime.strptime(time, TIME_FORMAT) for time in calendar]
    axes[0].set_title("90 days / daily 15:00" if daily else "7 days / hourly")
    for panel, (axis, color) in zip(axes, _AXES):
        values = [getattr(by_time.get(time), axis, None) for time in calendar]
        panel.set_ylabel(f"{axis.upper()} (mm)")
        panel.set_xlim(moments[0], moments[-1])
        panel.grid(alpha=0.22)
        _plot_component(panel, moments, values, color, radius=8 if daily else 3)
    axes[-1].xaxis.set_major_locator(MaxNLocator(nbins=6, integer=True))
    axes[-1].xaxis.set_major_formatter(DateFormatter("%m-%d"))


def render_displacement_chart(
    long_points: Sequence[GnssDataPoint], recent_points: Sequence[GnssDataPoint], now: datetime,
) -> bytes:
    from matplotlib.figure import Figure

    # Matplotlib 的字体与布局缓存由进程共享。模型请求不持有绘图锁。
    with PLOT_LOCK:
        figure = Figure(figsize=(12, 6), dpi=100, layout="constrained")
        panels = figure.subplots(3, 2, sharex="col")
        _plot_window(panels[:, 0], long_points, now, days=90, daily=True)
        _plot_window(panels[:, 1], recent_points, now, days=7, daily=False)
        buffer = BytesIO()
        figure.savefig(buffer, format="png")
        return buffer.getvalue()


async def judge_chart(png: bytes) -> VisionVerdict:
    """不提供站名和初筛标签，避免模型从文字猜测曲线形态。"""
    image_url = f"data:image/png;base64,{base64.b64encode(png).decode('ascii')}"
    return await judge_images([image_url], VISION_PROMPT, "请判读这张 GNSS 位移图。", VisionVerdict)


async def judge_images(images, prompt, question, schema):
    content = [{"type": "text", "text": question}]
    for image in images:
        content.append({"type": "image_url", "image_url": {"url": image}})
    structured = _vision_model().with_structured_output(schema, method="json_mode")
    return await structured.ainvoke(
        [SystemMessage(content=prompt), HumanMessage(content=content)], config={"callbacks": []},
    )
