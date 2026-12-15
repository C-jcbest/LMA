"""Shared preprocessing: remove seasonal terms and known offsets, flag spikes.

The trajectory model (Bevis & Brown 2014) is fitted robustly per component with
the known equipment-change days as steps. Its seasonal terms and steps are
subtracted; intercept and trend are kept, because landslide motion lives in the
trend part. Series are assumed relative to a stable local reference (tectonic
velocity removed), as in landslide monitoring networks.

Spikes are flagged locally, against the three observed days on each side; a
global residual rule would also remove days of fast motion. A one-pass seasonal
fit absorbs part of any motion in the record (annual amplitude 4.3 mm instead
of 3.0 for one 200-day episode), so the fit is repeated with motion-like spans
excluded (docs/design.md section 3).
"""

from __future__ import annotations

import numpy as np

from app.navr.decoding import runs
from app.navr.features import haar_velocity, robust_spread
from app.navr.trajectory import design_matrix, robust_fit

SPIKE_SIGMAS = 5.0
NEIGHBOURS = 3
STEP_WINDOW = 30
PROXY_SCALE = 64
PROXY_SIGMAS = 3.0
# The second seasonal fit needs at least one annual cycle of usable days outside
# the motion-like spans. With fewer (short records that move throughout) neither
# fit can be trusted: on such training and validation records the second fit gave
# annual amplitudes of 13-339 mm and the first fit absorbed the motion (up to 24 mm
# horizontal), against calibrated amplitudes of at most 4/6/10 mm (E/N/U). Leaving
# the seasonal terms in bounds the error by the real seasonal amplitude instead.
MIN_FIT_DAYS = 365


def spike_days(series, observed):
    """Single-day outliers: departing from the median of the 3 observed days before AND
    of the 3 after, in the same direction, by more than SPIKE_SIGMAS robust sigmas.

    Requiring both sides keeps the days next to an offset, which agree with one
    side, from being flagged.
    """
    flagged = np.zeros(len(series), dtype=bool)
    days = np.flatnonzero(observed)
    values = series[days]
    differences = np.diff(values)
    spread = 1.4826 * np.median(np.abs(differences - np.median(differences))) / np.sqrt(2)
    limit = SPIKE_SIGMAS * spread
    for position in range(NEIGHBOURS, len(days) - NEIGHBOURS):
        before = values[position - NEIGHBOURS : position]
        after = values[position + 1 : position + NEIGHBOURS + 1]
        up = values[position] - max(np.median(before), np.median(after))
        down = min(np.median(before), np.median(after)) - values[position]
        if up > limit or down > limit:
            flagged[days[position]] = True
    return flagged


def local_step(series, usable, day, half_window=STEP_WINDOW):
    """Size of a known step at `day` from a robust local fit (level, local trend, step).

    Fitting only +-half_window days keeps distant motion out of the estimate;
    the local trend absorbs steady motion that runs through the step.
    """
    days = np.arange(max(day - half_window, 0), min(day + half_window, len(series)))
    inside = usable[days]
    if inside[days < day].sum() < 5 or inside[days >= day].sum() < 5:
        return 0.0
    design = np.column_stack([np.ones(len(days)), days - day, (days >= day).astype(float)])
    coefficients, _ = robust_fit(series[days], inside, design)
    return float(coefficients[2])


def motion_blocks(series, usable):
    """Spans that look like motion in a first cleaning pass, widened by the proxy scale.

    Proxy: any component's 64-day Haar velocity beyond PROXY_SIGMAS times that
    component's robust spread over the record. It uses no labels.
    """
    flagged = np.zeros(len(series), dtype=bool)
    for axis in range(3):
        velocity = haar_velocity(series[:, axis], usable, PROXY_SCALE)
        spread = robust_spread(velocity)
        if np.isfinite(spread):
            flagged |= np.abs(np.nan_to_num(velocity)) > PROXY_SIGMAS * spread
    widened = np.convolve(flagged, np.ones(2 * PROXY_SCALE + 1), mode="same") > 0
    return widened


def seasonal_fit(series, usable, exclude, level_shifts):
    """Robust trajectory fit (trend + annual + semiannual + level shifts) on usable days not
    excluded; returns the fitted seasonal part and the annual amplitude."""
    design = design_matrix(len(series), level_shifts)
    coefficients, _ = robust_fit(series, usable & ~exclude, design)
    return design[:, 2:6] @ coefficients[2:6], float(np.hypot(coefficients[2], coefficients[3]))


def clean(values, known_offsets):
    """(cleaned (days, 3) mm with NaN on missing and spike days, usable-day mask, fit info).

    1. flag spikes; 2. estimate known steps locally and remove them; 3. fit the
    seasonal terms once, find spans that look like motion, and refit with those
    spans excluded and a level shift at the end of each, so motion is not
    absorbed into the seasonal terms (when fewer than MIN_FIT_DAYS usable days
    remain outside them, no seasonal terms are removed); 4. subtract the seasonal terms, keeping
    intercept and trend.
    """
    days = len(values)
    observed = np.isfinite(values).all(axis=1)
    usable = observed.copy()
    for axis in range(3):
        usable &= ~spike_days(values[:, axis], observed)
    stepped = values.copy()
    steps = []
    for axis in range(3):
        for day in known_offsets:
            size = local_step(stepped[:, axis], usable, day)
            stepped[day:, axis] -= size
            steps.append(size)

    nothing = np.zeros(days, dtype=bool)
    first = np.empty_like(values)
    for axis in range(3):
        seasonal, _ = seasonal_fit(stepped[:, axis], usable, nothing, [])
        first[:, axis] = stepped[:, axis] - seasonal
    excluded = motion_blocks(first, usable)
    shifts = [stop for _, stop in runs(excluded) if stop < days]
    seasonal_removed = np.count_nonzero(usable & ~excluded) >= MIN_FIT_DAYS

    cleaned = np.full_like(values, np.nan)
    amplitudes = []
    for axis in range(3):
        if seasonal_removed:
            seasonal, amplitude = seasonal_fit(stepped[:, axis], usable, excluded, shifts)
        else:
            seasonal, amplitude = 0.0, float("nan")
        cleaned[:, axis] = np.where(usable, stepped[:, axis] - seasonal, np.nan)
        amplitudes.append(amplitude)
    return (
        cleaned,
        usable,
        dict(
            annual_amplitudes=amplitudes,
            step_sizes=steps,
            excluded_days=int(excluded.sum()),
            seasonal_removed=seasonal_removed,
        ),
    )
