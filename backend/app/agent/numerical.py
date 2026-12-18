"""独立 GNSS 数值计算；描述统计与候选事件分开，不对缺测插值。"""
from bisect import bisect_right
from collections import Counter
from statistics import median
import math

from app.business_time import TIME_FORMAT
from app.observations import finite_number, observation_time, station_reference, theil_sen_slope

METRIC_NAMES = {
    'n': '北向相对位移N',
    'e': '东向相对位移E',
    'u': '垂向相对位移U',
    'h': '水平合成偏移模长H',
    'd': '三维合成偏移模长D',
}


_FOLLOWUP_POINTS = 5


def _candidate_events(moments, mm, adjacent_sorted):
    """候选跳变只给数值事实；是否保持、回落或继续变化由模型结合上下文判断。"""
    adjacent = set(adjacent_sorted)
    steps = [mm[index + 1] - mm[index] for index in adjacent_sorted]
    center = median(steps)
    noise = 1.4826 * median(abs(step - center) for step in steps)
    threshold = max(6 * noise, 3 * median(abs(step) for step in steps), 1e-6)
    candidates = [index for index in adjacent_sorted if abs(mm[index + 1] - mm[index]) > threshold]
    candidate_indices = set(candidates)
    gaps = [index for index in range(len(mm) - 1) if index not in adjacent]
    events = []
    for index in candidates:
        before_start = index
        while before_start > 0 and before_start - 1 in adjacent and index - before_start < 5:
            before_start -= 1
        after_end = index + 1
        while after_end < len(mm) - 1 and after_end in adjacent:
            if after_end in candidate_indices:
                break
            after_end += 1
        previous_level = median(mm[before_start:index + 1])
        after = mm[index + 1:after_end + 1]
        shift = mm[index + 1] - previous_level
        tolerance = max(3 * noise, .2 * abs(shift), 1e-6)
        held_end = index + 1
        for following in range(index + 2, after_end + 1):
            if abs(mm[following] - mm[index + 1]) > tolerance:
                break
            held_end = following
        followup_end = index + 1
        while followup_end < len(mm) - 1 and followup_end in adjacent and followup_end - index < _FOLLOWUP_POINTS:
            followup_end += 1
        followup_shifts = [mm[following] - previous_level for following in range(index + 1, followup_end + 1)]
        tail_shift = median(after[-3:]) - previous_level if len(after) >= 3 else None
        first_gap = bisect_right(gaps, index)
        unknown = [
            {'from': moments[gap].strftime(TIME_FORMAT), 'to': moments[gap + 1].strftime(TIME_FORMAT)}
            for gap in gaps[first_gap:first_gap + 100]
        ]
        events.append({
            'time': moments[index + 1].strftime(TIME_FORMAT),
            'step_mm': mm[index + 1] - mm[index], 'level_shift_mm': shift,
            'followup_shifts_mm': followup_shifts, 'tail_shift_mm': tail_shift,
            'noise_mm': noise, 'candidate_threshold_mm': threshold,
            'observed_from': moments[index + 1].strftime(TIME_FORMAT),
            'observed_until': moments[after_end].strftime(TIME_FORMAT),
            'held_until': moments[held_end].strftime(TIME_FORMAT),
            'held_hours': (moments[held_end] - moments[index + 1]).total_seconds() / 3600,
            'followup_count': len(after), 'later_unknown_intervals': unknown,
        })
    return events


def _event_summary(events: list[dict], cadence_hours: float) -> dict:
    """对全部候选跳变做客观数值汇总，不作平台定性；避免截取前几条时遮蔽整体分布。"""
    def _above_noise(event: dict, field: str) -> bool:
        value = event.get(field)
        if value is None:
            return False
        noise = event.get("noise_mm") or 0.0
        return abs(value) >= max(3.0 * noise, 1.0)

    shifted_holds = [event.get("held_hours") or 0.0 for event in events if _above_noise(event, "level_shift_mm")]
    summary: dict = {
        "total": len(events),
        "zero_hold_count": sum(1 for event in events if (event.get("held_hours") or 0) == 0),
        "max_shifted_held_hours": round(max(shifted_holds, default=0.0), 3),
        "max_abs_step_mm": round(max(abs(event["step_mm"]) for event in events), 3),
        "nonzero_tail_shift_count": sum(1 for event in events if _above_noise(event, "tail_shift_mm")),
    }
    tail_shifts = [abs(event["tail_shift_mm"]) for event in events if event.get("tail_shift_mm") is not None]
    if tail_shifts:
        summary["max_abs_tail_shift_mm"] = round(max(tail_shifts), 3)
    if cadence_hours < 24 and len(events) >= 3:
        hour_counts = Counter(str(event["time"])[11:16] for event in events if len(str(event.get("time", ""))) >= 16)
        if hour_counts:
            summary["hour_counts"] = dict(hour_counts.most_common(6))
    return summary


def _axis_features_from_valid(valid, *, duplicate_timestamps=0, base=None, cadence_hours=1.0, include_events=True):
    base = finite_number(base)
    result = {
        'count': len(valid), 'net_change_mm': None, 'robust_slope_mm_day': None,
        'max_step_mm': None, 'max_step_time': None, 'level_shift_mm': None,
        'cum_start_mm': None, 'cum_end_mm': None,
        'units': {'displacement': 'mm', 'velocity': 'mm/day'},
        'cadence_hours': cadence_hours, 'effective_span_hours': 0,
        'reference_value_m': base, 'trend_supported': False, 'events': [], 'event_count': 0,
        'residual_noise_mm': None, 'duplicate_timestamp_count': duplicate_timestamps, 'gap_crossing_count': 0,
    }
    if not valid:
        return result
    moments, numbers = zip(*valid)
    days = [(moment - moments[0]).total_seconds() / 86400 for moment in moments]
    mm = [(number - numbers[0]) * 1000 for number in numbers]
    result.update(begin_time=moments[0].strftime(TIME_FORMAT), end_time=moments[-1].strftime(TIME_FORMAT),
                  effective_span_hours=days[-1] * 24)
    if base is not None:
        result.update(cum_start_mm=(numbers[0] - base) * 1000, cum_end_mm=(numbers[-1] - base) * 1000)
    if len(valid) < 2:
        return result
    sample_count = min(len(mm), 300)
    indices = sorted({round(i * (len(mm) - 1) / (sample_count - 1)) for i in range(sample_count)})
    result.update(net_change_mm=mm[-1],
                  robust_slope_mm_day=theil_sen_slope([days[i] for i in indices], [mm[i] for i in indices]),
                  slope_sample_count=len(indices))
    residuals = [value - result['robust_slope_mm_day'] * day for day, value in zip(days, mm)]
    residual_center = median(residuals)
    result['residual_noise_mm'] = 1.4826 * median(abs(value - residual_center) for value in residuals)
    expected = max(1, round(days[-1] * 24 / cadence_hours) + 1)
    result['trend_supported'] = len(valid) >= 7 and days[-1] * 24 >= cadence_hours * 6 and len(valid) / expected >= .5
    adjacent_list = [index for index in range(len(days) - 1)
                     if 0 < (days[index + 1] - days[index]) * 24 <= cadence_hours * 1.5]
    result['gap_crossing_count'] = len(days) - 1 - len(adjacent_list)
    if not adjacent_list:
        return result
    index = max(adjacent_list, key=lambda i: abs(mm[i + 1] - mm[i]))
    result['max_step_mm'] = abs(mm[index + 1] - mm[index])
    if result['max_step_mm'] > 0:
        result['max_step_time'] = moments[index + 1].strftime(TIME_FORMAT)
    if not include_events:
        return result
    events = _candidate_events(moments, mm, adjacent_list)
    result['event_count'] = len(events)
    if events:
        result['event_summary'] = _event_summary(events, cadence_hours)
        # 先在全部跳变上汇总，明细按幅度保留，再恢复时间顺序。
        strongest = sorted(events, key=lambda event: abs(event["step_mm"]), reverse=True)[:20]
        result["events"] = sorted(strongest, key=lambda event: event["time"])
        primary = strongest[0]
        result['level_shift_mm'] = primary['level_shift_mm']
    return result


def axis_features(times, values, base=None, cadence_hours=1.0, *, include_events=True):
    counts = Counter(times)
    valid = []
    duplicate_timestamps = sum(count > 1 for count in counts.values())
    for time, value in zip(times, values):
        moment = observation_time(time)
        number = finite_number(value)
        if counts[time] == 1 and moment is not None and number is not None:
            valid.append((moment, number))
    valid.sort()
    return _axis_features_from_valid(
        valid, duplicate_timestamps=duplicate_timestamps, base=base,
        cadence_hours=cadence_hours, include_events=include_events,
    )


def horizontal_direction(north_mm, east_mm):
    """水平位移矢量的方位角（从正北顺时针，度）；分量缺失或长度为零时为 None。"""
    if north_mm is None or east_mm is None:
        return None
    magnitude = math.hypot(north_mm, east_mm)
    if magnitude == 0:
        return None
    return {'azimuth_deg': round(math.degrees(math.atan2(east_mm, north_mm)) % 360, 1), 'magnitude_mm': round(magnitude, 3)}


def compare_windows(first, second):
    """两段速率差与倍率；两段是否都足以支持趋势由 comparison_supported 给出。"""
    left = first.get('robust_slope_mm_day')
    right = second.get('robust_slope_mm_day')
    return {
        'first': first, 'second': second,
        'velocity_difference_mm_day': None if left is None or right is None else right - left,
        'speed_ratio': None if left in (None, 0) or right is None else abs(right / left),
        'comparison_supported': first.get('trend_supported', False) and second.get('trend_supported', False),
    }


def common_period_features(stations, axis, cadence_hours=1.0):
    """各方向独立取精确有效时刻交集，不插值或错位匹配。"""
    aligned = {}
    parsed_times = {}
    for station, points in stations.items():
        counts = Counter(point.data_time for point in points)
        station_values = {}
        for point in points:
            if counts[point.data_time] != 1:
                continue
            number = finite_number(getattr(point, axis))
            if number is None:
                continue
            moment = parsed_times.get(point.data_time)
            if moment is None:
                moment = observation_time(point.data_time)
                if moment is None:
                    continue
                parsed_times[point.data_time] = moment
            station_values[point.data_time] = number
        aligned[station] = station_values
    common = sorted(set.intersection(*(set(values) for values in aligned.values()))) if aligned else []
    common_moments = [parsed_times[time] for time in common]
    result = {}
    for station, values in aligned.items():
        valid = sorted(zip(common_moments, (values[time] for time in common)))
        feature = _axis_features_from_valid(valid, cadence_hours=cadence_hours)
        feature['metric_name'] = METRIC_NAMES[axis]
        feature['sample_set'] = {'scope': 'common_period', 'station_uuid': station, 'axis': axis,
                                 'station_uuids': list(stations)}
        result[station] = feature
    return result


def window_features(
    points, station, begin_time, end_time, cadence_hours=1.0, scope='window',
    *, axes=('n', 'e', 'u', 'h', 'd'), include_events=True,
):
    """顶层 features 始终为该站全查询窗，分窗和共同样本有独立范围；时间戳只解析一次。"""
    reference = station_reference(station)
    counts = Counter(point.data_time for point in points)
    duplicate_timestamps = sum(count > 1 for count in counts.values())
    parsed: list[tuple] = []
    for point in points:
        if counts[point.data_time] != 1:
            continue
        moment = observation_time(point.data_time)
        if moment is not None:
            parsed.append((moment, point))
    parsed.sort(key=lambda item: item[0])
    features = {}
    for axis in axes:
        valid = []
        if axis in reference:
            base = reference[axis]
            for moment, point in parsed:
                number = finite_number(getattr(point, axis))
                if number is not None:
                    valid.append((moment, number))
        else:
            components = ('n', 'e') if axis == 'h' else ('n', 'e', 'u')
            has_all_refs = all(reference[key] is not None for key in components)
            base = 0 if has_all_refs else None
            if has_all_refs:
                for moment, point in parsed:
                    coords = [finite_number(getattr(point, key)) for key in components]
                    if all(c is not None for c in coords):
                        valid.append((moment, math.sqrt(sum((c - reference[key]) ** 2 for c, key in zip(coords, components)))))
        feature = _axis_features_from_valid(
            valid, duplicate_timestamps=duplicate_timestamps, base=base,
            cadence_hours=cadence_hours, include_events=include_events,
        )
        feature['metric_name'] = METRIC_NAMES[axis]
        feature['sample_set'] = {'scope': scope, 'station_uuid': station.station_uuid, 'axis': axis,
                                 'requested_begin': begin_time, 'requested_end': end_time}
        features[axis] = feature
    return features
