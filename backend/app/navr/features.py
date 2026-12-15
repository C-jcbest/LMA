"""Multi-scale local velocity features for the supervised detector.

At scale s, the Haar velocity of day t is (mean of observed days in [t, t+s) -
mean of observed days in [t-s, t)) / s, in mm/yr. For steady motion it equals
the velocity; under noise its spread is what the calibration predicts (docs/
design.md section 3). Scales are dyadic, 8-128 days: on the calibrated noise
the 3-sigma detectable horizontal velocity runs from about 140 mm/yr (s = 8,
fast motion) down to about 7 mm/yr (s = 128), around the 16 mm/yr threshold.

Each record's own noise level per scale is estimated robustly (median absolute
deviation of its Haar velocities; activity is a minority of days), so speeds
can be expressed relative to the record's noise as well as in mm/yr.
"""

from __future__ import annotations

import numpy as np

from app.navr import DAYS_PER_YEAR

COVERAGE = 0.6


def haar_velocity(series, usable, scale):
    """(days,) mm/yr; NaN where either half has fewer than COVERAGE * scale usable days."""
    values = np.where(usable, series, 0.0)
    total = np.r_[0.0, np.cumsum(values)]
    count = np.r_[0, np.cumsum(usable)]
    days = len(series)
    velocity = np.full(days, np.nan)
    centre = np.arange(scale, days - scale + 1)
    later_count = count[centre + scale] - count[centre]
    earlier_count = count[centre] - count[centre - scale]
    good = (later_count >= COVERAGE * scale) & (earlier_count >= COVERAGE * scale)
    centre, later_count, earlier_count = centre[good], later_count[good], earlier_count[good]
    later = (total[centre + scale] - total[centre]) / later_count
    earlier = (total[centre] - total[centre - scale]) / earlier_count
    # Day `centre` is the first day of the later half; index the estimate there.
    velocity[np.minimum(centre, days - 1)] = (later - earlier) / scale * DAYS_PER_YEAR
    return velocity


def robust_spread(values):
    finite = values[np.isfinite(values)]
    if len(finite) < 10:
        return np.nan
    return 1.4826 * np.median(np.abs(finite - np.median(finite)))


def scale_features(cleaned, usable, scale):
    """Per-day features at one scale and the record's noise spread per component."""
    velocities = np.column_stack([haar_velocity(cleaned[:, a], usable, scale) for a in range(3)])
    spread = np.array([robust_spread(velocities[:, a]) for a in range(3)])
    horizontal = np.hypot(velocities[:, 0], velocities[:, 1])
    speed = np.linalg.norm(velocities, axis=1)
    spread_safe = np.where(spread > 0, spread, np.nan)
    noise_units = np.sqrt(np.sum((velocities / spread_safe) ** 2, axis=1))
    columns = {
        f"speed_{scale}": speed,
        f"horizontal_{scale}": horizontal,
        f"up_{scale}": velocities[:, 2],
        f"noise_units_{scale}": noise_units,
        f"spread_{scale}": np.full(len(speed), np.linalg.norm(spread)),
    }
    return columns, velocities


def feature_matrix(cleaned, usable, scales):
    """(days, features) matrix and the column names; NaN where a scale is undefined."""
    columns = {}
    velocities = {}
    for scale in scales:
        scale_columns, velocities[scale] = scale_features(cleaned, usable, scale)
        columns.update(scale_columns)
    # Direction agreement between neighbouring scales separates steady motion from noise.
    for small, large in zip(scales, scales[1:], strict=False):
        a, b = velocities[small], velocities[large]
        norms = np.linalg.norm(a, axis=1) * np.linalg.norm(b, axis=1)
        columns[f"agreement_{small}_{large}"] = np.sum(a * b, axis=1) / np.where(
            norms > 0, norms, np.nan
        )
    names = list(columns)
    return np.column_stack([columns[name] for name in names]), names
