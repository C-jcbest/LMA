"""From per-day scores to activity intervals: decoding and interval post-processing.

These are method choices (selected on validation, docs/design.md section 3),
kept apart from the metric definitions in evaluation.py.
"""

from __future__ import annotations

import numpy as np

def runs(mask):
    """Half-open runs of True."""
    edges = np.diff(np.r_[False, mask, False].astype(int))
    return list(zip(np.flatnonzero(edges == 1).tolist(), np.flatnonzero(edges == -1).tolist()))

MISSING_GAP = 7  # missing days bridged between positives, as in the event metric


def decode_activity(mask, supported, observed, minimum):
    """Positive days -> activity labels (1 active, 0 not, -1 unsupported or missing).

    Positive evidence is joined across missing gaps of at most MISSING_GAP days;
    an observed negative or unsupported day separates intervals. Intervals with
    fewer than `minimum` supported positive days are dropped.
    """
    mask = np.asarray(mask, dtype=bool)
    supported = np.asarray(supported, dtype=bool)
    observed = np.asarray(observed, dtype=bool)
    if np.any(supported & ~observed):
        raise ValueError("Missing days cannot have feature support")
    positive = mask & supported
    linked = positive.copy()
    for start, stop in runs(~observed):
        if start > 0 and stop < len(linked) and stop - start <= MISSING_GAP:
            if positive[start - 1] and positive[stop]:
                linked[start:stop] = True
    activity = np.where(supported, 0, -1)
    for start, stop in runs(linked):
        if positive[start:stop].sum() >= minimum:
            activity[np.flatnonzero(positive[start:stop]) + start] = 1
    return activity


def decode(scores, threshold, supported, observed, minimum):
    return decode_activity(scores >= threshold, supported, observed, minimum)


def merge_gaps(activity, gap, supported, observed, minimum):
    """Join decoded intervals whose separation is at most `gap` days."""
    if gap == 0:
        return activity
    mask = activity == 1
    intervals = runs(mask)
    for (_, first_stop), (second_start, _) in zip(intervals, intervals[1:], strict=False):
        if second_start - first_stop <= gap:
            mask[first_stop:second_start] = True
    return decode_activity(mask, supported, observed, minimum)


def postprocess(probability, setting, ratio, gap, supported, observed):
    """Detector decoding, then hysteresis (keep low-threshold intervals that touch a
    detection; ratio = low threshold / detector threshold, None = off), then gap merging."""
    minimum = setting["minimum"]
    activity = decode(probability, setting["threshold"], supported, observed, minimum)
    if ratio is not None:
        low = decode(probability, setting["threshold"] * ratio, supported, observed, 1) == 1
        detected = activity == 1
        mask = detected.copy()
        for start, stop in runs(low):
            if detected[start:stop].any():
                mask[start:stop] = True
        activity = decode_activity(mask, supported, observed, minimum)
    return merge_gaps(activity, gap, supported, observed, minimum)


CANDIDATE_GAP = 10
MAX_CANDIDATES = 8


def candidate_intervals(probability, threshold, supported, observed):
    """Inclusive (start, end) intervals at the screening threshold, pieces up to
    CANDIDATE_GAP days apart merged; at most MAX_CANDIDATES, by mean probability."""
    activity = decode(probability, threshold, supported, observed, 5)
    intervals = []
    for start, stop in runs(activity == 1):
        if intervals and start - intervals[-1][1] - 1 <= CANDIDATE_GAP:
            intervals[-1] = (intervals[-1][0], stop - 1)
        else:
            intervals.append((start, stop - 1))
    if len(intervals) > MAX_CANDIDATES:
        ranked = sorted(intervals, key=lambda iv: -probability[iv[0] : iv[1] + 1].mean())
        intervals = sorted(ranked[:MAX_CANDIDATES])
    return intervals
