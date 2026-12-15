"""Station trajectory model (Bevis & Brown 2014): trend, annual, semiannual and steps.

Days are integer offsets from the start of the record; time in years is centred
on the record so the intercept is the mid-record position.
"""

from __future__ import annotations

import numpy as np

from app.navr import DAYS_PER_YEAR


def design_matrix(days, step_days=()):
    """Columns: intercept, trend (mm/yr), annual sin/cos, semiannual sin/cos, steps."""
    time = (np.arange(days) - (days - 1) / 2) / DAYS_PER_YEAR
    columns = [
        np.ones(days),
        time,
        np.sin(2 * np.pi * time),
        np.cos(2 * np.pi * time),
        np.sin(4 * np.pi * time),
        np.cos(4 * np.pi * time),
    ]
    for day in step_days:
        columns.append((np.arange(days) >= day).astype(float))
    return np.column_stack(columns)


def robust_fit(values, observed, design, threshold=5.0, iterations=5):
    """Least squares with iterative rejection of residuals beyond `threshold` robust sigmas.

    Returns (coefficients, kept): `kept` marks observed days not rejected as outliers.
    """
    kept = observed.copy()
    coefficients = None
    for _ in range(iterations):
        coefficients = np.linalg.lstsq(design[kept], values[kept], rcond=None)[0]
        residual = values - design @ coefficients
        spread = 1.4826 * np.median(np.abs(residual[kept] - np.median(residual[kept])))
        updated = observed & (np.abs(residual - np.median(residual[kept])) <= threshold * spread)
        if np.array_equal(updated, kept):
            break
        kept = updated
    return coefficients, kept
