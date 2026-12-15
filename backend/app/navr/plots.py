"""日序列概览和候选窗口使用同一时间原点。"""

import warnings

import numpy as np
from matplotlib.figure import Figure

COLORS = ("#1f5fa8", "#c0501f", "#2f8a4c")
NAMES = ("E", "N", "U")
MEDIAN_WINDOW = 16


def running_median(values, window=MEDIAN_WINDOW):
    half = window // 2
    smooth = np.full_like(values, np.nan)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        for day in range(len(values)):
            smooth[day] = np.nanmedian(values[max(0, day - half) : day + half + 1], axis=0)
    smooth[~np.isfinite(values).all(axis=1)] = np.nan
    return smooth


def daily_noise(values):
    """Robust sigma per component from daily differences."""
    noise = []
    for axis in range(3):
        series = values[:, axis][np.isfinite(values[:, axis])]
        differences = np.diff(series)
        noise.append(1.4826 * np.median(np.abs(differences - np.median(differences))) / np.sqrt(2))
    return np.maximum(np.array(noise), 0.1)


def axis_limits(smooth, noise):
    """Y range from the running median plus a noise margin, so spikes cannot flatten motion."""
    finite = smooth[np.isfinite(smooth)]
    if len(finite) == 0:
        return -10.0, 10.0
    low, high = finite.min(), finite.max()
    span = max(high - low + 8 * noise, 12 * noise, 6.0)
    middle = (low + high) / 2
    return middle - span / 2, middle + span / 2


def render_overview(values, candidates, known_offsets, path):
    days = np.arange(len(values))
    smooth = running_median(values)
    noise = daily_noise(values)
    figure = Figure(figsize=(13, 6), dpi=100)
    panels = figure.subplots(3, 1, sharex=True)
    for axis, panel in enumerate(panels):
        limits = axis_limits(smooth[:, axis], noise[axis])
        panel.plot(days, values[:, axis], color=COLORS[axis], lw=0.6, alpha=0.45)
        panel.plot(days, smooth[:, axis], color=COLORS[axis], lw=1.8)
        panel.set_ylim(*limits)
        panel.set_ylabel(f"{NAMES[axis]} (mm)")
        panel.grid(color="#dddddd", lw=0.6)
        for day in known_offsets:
            panel.axvline(day, color="#555555", lw=0.8, ls="--")
        for number, (start, end) in enumerate(candidates, 1):
            panel.axvspan(start, end + 1, color="#f0b429", alpha=0.25, lw=0)
            if axis == 0:
                panel.text(
                    (start + end) / 2,
                    limits[1] - 0.05 * (limits[1] - limits[0]),
                    f"C{number}",
                    ha="center",
                    va="top",
                    fontsize=12,
                    fontweight="bold",
                )
    panels[-1].set_xticks(np.arange(0, len(values), 100))
    panels[-1].set_xlim(0, len(values) - 1)
    panels[-1].set_xlabel("day index")
    figure.suptitle("Daily displacement relative to first observation (mm)")
    figure.tight_layout()
    figure.savefig(path, format="png")
    figure.clear()


def zoom_window(start, end, days):
    margin = max(60, end - start + 1)
    return max(0, start - margin), min(days - 1, end + margin)


def render_zoom(values, candidates, path):
    smooth = running_median(values)
    noise = daily_noise(values)
    rows = len(candidates)
    figure = Figure(figsize=(13, 2.35 * rows + 0.8), dpi=95)
    panels = figure.subplots(rows, 3, squeeze=False)
    for row, (start, end) in enumerate(candidates):
        first, last = zoom_window(start, end, len(values))
        days = np.arange(first, last + 1)
        for axis in range(3):
            panel = panels[row, axis]
            window = smooth[first : last + 1, axis]
            panel.plot(days, values[first : last + 1, axis], color=COLORS[axis], lw=0.6, alpha=0.45)
            panel.plot(days, window, color=COLORS[axis], lw=1.8)
            panel.set_ylim(*axis_limits(window, noise[axis]))
            panel.axvspan(start, end + 1, color="#f0b429", alpha=0.25, lw=0)
            panel.set_xlim(first, last)
            panel.set_title(f"C{row + 1} {NAMES[axis]} (days {start}-{end})", fontsize=10)
            panel.grid(color="#dddddd", lw=0.6)
    figure.suptitle("Candidates with surroundings: thin = daily values, bold = 16-day median")
    # Leave room at the top so the title does not cover the first row of panel titles.
    figure.tight_layout(rect=(0, 0, 1, 1 - 0.5 / (2.6 * rows + 0.8)))
    figure.savefig(path, format="png")
    figure.clear()
