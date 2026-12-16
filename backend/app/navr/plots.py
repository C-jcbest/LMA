"""日序列分量图。缺测断线，单点仍可见，中位线不跨缺口。"""

from datetime import timedelta

import numpy as np
import pandas as pd
from matplotlib.figure import Figure
from matplotlib.ticker import MaxNLocator

COLORS = ("#1864bd", "#ad5520", "#087968")
NAMES = ("E", "N", "U")
MEDIAN_WINDOW = 17


def running_median(values, window=MEDIAN_WINDOW):
    data = pd.DataFrame(values)
    gaps = data.isna().any(axis=1)
    # 使用相同的分段规则处理三分量，避免将间断两侧平滑成趋势。
    return data.groupby(gaps.cumsum()).transform(
        lambda group: group.rolling(window, center=True, min_periods=1).median()
    ).where(data.notna()).to_numpy()


def plot_component(panel, days, raw, smooth, axis):
    color = COLORS[axis]
    panel.spines[:].set_visible(False)
    panel.grid(axis="y", color="#e0e5eb", linewidth=0.7)
    panel.tick_params(length=0, pad=7, colors="#526073", labelsize=10)
    panel.yaxis.set_major_locator(MaxNLocator(nbins=4))
    panel.ticklabel_format(useOffset=False, style="plain", axis="y")
    panel.set_ylabel(NAMES[axis] + " (mm)", color=color, fontsize=11)
    panel.set_xlim(days[0], days[-1])
    valid = np.isfinite(raw)
    if not valid.any():
        panel.set_yticks([])
        panel.text(.5, .5, "—", transform=panel.transAxes, ha="center", color="#526073")
        return
    values = raw[valid]
    low, high = np.percentile(values, [1, 99])
    span = max(high - low, 1.0)
    bottom, top = low - .18 * span, high + .18 * span
    panel.set_ylim(bottom, top)
    panel.plot(days, raw, color=color, lw=.9, marker=".", markersize=3, alpha=.45)
    panel.plot(days, smooth, color=color, lw=2)
    for level, marker, clipped in ((top, "^", raw > top), (bottom, "v", raw < bottom)):
        if clipped.any():
            panel.scatter(days[clipped], [level] * clipped.sum(), marker=marker, s=23,
                          color="#c53b31", clip_on=False, zorder=4)


def render_overview(values, candidates, known_offsets, path, origin):
    days = np.arange(len(values))
    smooth = running_median(values)
    figure = Figure(figsize=(11, 5.6), dpi=125, layout="constrained")
    panels = figure.subplots(3, 1, sharex=True)
    for axis, panel in enumerate(panels):
        plot_component(panel, days, values[:, axis], smooth[:, axis], axis)
        for day in known_offsets:
            panel.axvline(day, color="#657487", lw=.9, ls="--")
        for number, (start, end) in enumerate(candidates, 1):
            panel.axvspan(start, end + 1, color="#f0b429", alpha=.20, lw=0)
            if axis == 0:
                panel.text((start + end) / 2, 1.025, f"C{number}", transform=panel.get_xaxis_transform(),
                           ha="center", va="bottom", fontsize=10, color="#864709", weight="bold")
    ticks = np.linspace(0, len(values) - 1, min(7, len(values)), dtype=int)
    labels = [(origin + timedelta(days=int(i))).isoformat() for i in ticks]
    panels[-1].set_xticks(ticks, labels)
    figure.savefig(path, format="png")
    figure.clear()


def zoom_window(start, end, days):
    # 将两侧背景限制在两个月内，长候选不会重复整幅总览。
    margin = min(60, max(14, (end - start + 1) // 2))
    return max(0, start - margin), min(days - 1, end + margin)


def render_zoom(values, candidates, path):
    smooth = running_median(values)
    rows = len(candidates)
    figure = Figure(figsize=(12, 2.35 * rows), dpi=110, layout="constrained")
    panels = figure.subplots(rows, 3, squeeze=False)
    for row, (start, end) in enumerate(candidates):
        first, last = zoom_window(start, end, len(values))
        days = np.arange(first, last + 1)
        for axis, panel in enumerate(panels[row]):
            plot_component(panel, days, values[days, axis], smooth[days, axis], axis)
            panel.axvspan(start, end + 1, color="#f0b429", alpha=.20, lw=0)
            panel.set_title(f"C{row + 1}   /   {start}–{end}", fontsize=11, color="#253447", loc="left")
            panel.xaxis.set_major_locator(MaxNLocator(nbins=5, integer=True))
    figure.savefig(path, format="png")
    figure.clear()
