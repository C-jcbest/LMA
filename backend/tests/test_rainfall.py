import unittest
from datetime import date, timedelta

from app.rainfall import heavy_rain_events, with_displacement_rates


def _days(values: list[float | None], start: date = date(2026, 10, 1)) -> list[dict]:
    return [{"date": (start + timedelta(days=index)).isoformat(), "value": value} for index, value in enumerate(values)]


def _daily_points(north_mm: list[float], start: date = date(2026, 10, 1)) -> list[dict]:
    """每天 15:00 一个观测，北向按给定毫秒值变化，其余方向不动。"""
    return [
        {"time": f"{(start + timedelta(days=index)).isoformat()} 15:00:00", "n": value / 1000, "e": 0.0, "u": 0.0}
        for index, value in enumerate(north_mm)
    ]


class HeavyRainEventsTest(unittest.TestCase):
    def test_consecutive_heavy_days_merge_into_one_event_with_antecedent_total(self):
        days = _days([1, 2, 0, 3, 0, 4, 5, 30, 40, 2, 26])

        events = heavy_rain_events(days)

        self.assertEqual([(event.start, event.end) for event in events], [("2026-10-08", "2026-10-09"), ("2026-10-11", "2026-10-11")])
        self.assertEqual(events[0].total_mm, 70)
        self.assertEqual(events[0].peak_mm, 40)
        self.assertEqual(events[0].antecedent_7d_mm, 15)

    def test_antecedent_total_is_unknown_when_window_is_short_or_missing(self):
        events = heavy_rain_events(_days([None, 0, 30]))

        self.assertEqual(len(events), 1)
        self.assertIsNone(events[0].antecedent_7d_mm)

    def test_days_below_heavy_rain_do_not_form_events(self):
        self.assertEqual(heavy_rain_events(_days([10, 24.9, None, 0])), [])


class DisplacementRatesTest(unittest.TestCase):
    def test_rates_before_and_after_event_use_main_axis(self):
        north = [index * 0.1 for index in range(10)] + [0.9 + index * 0.5 for index in range(1, 12)]
        events = heavy_rain_events(_days([0] * 9 + [0, 40, 30] + [0] * 9))

        rated = with_displacement_rates(events, _daily_points(north))

        self.assertEqual(rated[0].axis, "n")
        self.assertAlmostEqual(rated[0].rate_before_mm_day, 0.1, places=3)
        self.assertAlmostEqual(rated[0].rate_after_mm_day, 0.5, places=3)

    def test_rate_is_unknown_without_enough_observations_after_event(self):
        events = heavy_rain_events(_days([0] * 8 + [50]))

        rated = with_displacement_rates(events, _daily_points([index * 0.2 for index in range(9)]))

        self.assertIsNotNone(rated[0].rate_before_mm_day)
        self.assertIsNone(rated[0].rate_after_mm_day)

    def test_main_axis_ignores_padded_buffer_points_outside_window(self):
        # 14 天分析窗（10-08..10-21）内仅北向每天增加 1 mm，窗后缓冲（10-22..10-28）东向突变 500 mm。
        start = date(2026, 10, 1)
        points = []
        for index in range(28):
            day = start + timedelta(days=index)
            in_window = date(2026, 10, 8) <= day <= date(2026, 10, 21)
            north_mm = (day - date(2026, 10, 8)).days * 1.0 if in_window else (13.0 if day > date(2026, 10, 21) else 0.0)
            east_mm = 500.0 if day > date(2026, 10, 21) else 0.0
            points.append({"time": f"{day.isoformat()} 15:00:00", "n": north_mm / 1000, "e": east_mm / 1000, "u": 0.0})
        days = _days([0] * 5 + [40] + [0] * 8, start=date(2026, 10, 8))
        events = heavy_rain_events(days)

        rated = with_displacement_rates(
            events, points, window_start=date(2026, 10, 8), window_end=date(2026, 10, 21),
        )

        self.assertEqual(rated[0].axis, "n")
        self.assertEqual(rated[0].axis_name, "北向")


class WeatherForecastAndPeerComparisonTest(unittest.TestCase):
    def test_select_daily_excludes_past_days_from_forecast_summary(self):
        from app.agent.weather import FORECAST_DAILY_FIELDS, _max, _max_daily_item, _select_daily, _sum

        raw_forecast = {
            "daily": {
                "time": ["2026-10-09", "2026-10-10", "2026-10-11"],
                "precipitation_sum": [80.0, 2.0, 3.0],
                "precipitation_hours": [10, 1, 2],
                "precipitation_probability_max": [100, 30, 40],
                "wind_speed_10m_max": [60.0, 12.0, 15.0],
                "wind_gusts_10m_max": [90.0, 20.0, 25.0],
            }
        }
        filtered = {"daily": _select_daily(raw_forecast, FORECAST_DAILY_FIELDS, from_date="2026-10-10")}
        self.assertEqual(filtered["daily"]["time"], ["2026-10-10", "2026-10-11"])
        self.assertEqual(_sum(filtered["daily"]["precipitation_sum"]), 5.0)
        self.assertEqual(_max_daily_item(filtered, "precipitation_sum"), {"date": "2026-10-11", "value": 3.0})
        self.assertEqual(_max(filtered["daily"]["wind_speed_10m_max"]), 15.0)

    def test_failed_peer_does_not_wipe_common_period_for_healthy_peers(self):
        from app.agent.tools import _station_comparison
        from app.beidou.schemas import Station
        from app.monitoring_data import DisplacementSeries
        from app.observations import Observation

        def make_station(uid: str, name: str) -> Station:
            return Station(
                StationUUID=uid, StationName=name, StationGroupUUID="g1", StationGroupName="K1",
                StationType=1, StationStatus=1,
            )

        def make_obs(vals: list[float]) -> list[Observation]:
            return [
                Observation(data_time=f"2026-10-0{i + 1} 15:00:00", n=v, e=0.0, u=0.0)
                for i, v in enumerate(vals)
            ]

        main = make_station("s1", "K1-01")
        healthy_peer = make_station("s2", "K1-02")
        failed_peer = make_station("s3", "K1-03")
        main_series = DisplacementSeries(
            station=main, begin_time="2026-10-01 00:00:00", end_time="2026-10-03 23:59:59",
            sampling="daily", sample_times=["15:00"], observations=make_obs([0.0, 0.002, 0.004]),
            quality={}, acquired_at="2026-10-04T00:00:00+08:00",
        )
        peer_series = DisplacementSeries(
            station=healthy_peer, begin_time="2026-10-01 00:00:00", end_time="2026-10-03 23:59:59",
            sampling="daily", sample_times=["15:00"], observations=make_obs([0.0, 0.001, 0.001]),
            quality={}, acquired_at="2026-10-04T00:00:00+08:00",
        )

        comp = _station_comparison(main_series, [healthy_peer, failed_peer], [peer_series, RuntimeError("upstream down")])
        self.assertIn("s3", comp["failures"])
        self.assertEqual(comp["common_period"]["n"]["s1"]["count"], 3)
        self.assertEqual(comp["common_period"]["n"]["s2"]["count"], 3)
        self.assertAlmostEqual(comp["common_period"]["n"]["s1"]["net_change_mm"], 4.0)
        self.assertNotIn("s3", comp["common_period"]["n"])


if __name__ == "__main__":
    unittest.main()
