import base64
import unittest
from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from app.navr.review import Decision, Review, daily_values, detect, fuse, review_series
from app.observations import Observation, comparable_points, coordinate_note


def series(length):
    generator = np.random.default_rng(56)
    points = []
    for i in range(length):
        day = date(2022, 1, 1) + timedelta(days=i)
        e, n, u = generator.normal(0, .0005, 3)
        e += min(max(i - 320, 0), 130) * .00065
        points.append(Observation(data_time=f"{day} 15:00:00", e=100 + e, n=200 + n, u=300 + u))
    return SimpleNamespace(station=SimpleNamespace(station_uuid="demo", station_name="样本"),
                           begin_time=points[0].data_time, end_time=points[-1].data_time, observations=points, quality={})


class NavrTests(unittest.IsolatedAsyncioTestCase):
    async def test_incompatible_prefix_cannot_create_a_year_or_compress_the_curve(self):
        data = series(468)
        prefix = [Observation(p.data_time, n=1_200_000, e=-880_000, u=2000) for p in data.observations[:5]]
        points = prefix + data.observations[116:]
        data.observations, excluded = comparable_points(points, {"n": 200, "e": 100, "u": 300})
        data.quality = {"coordinate_note": coordinate_note(excluded)}
        result = await review_series(data)
        self.assertEqual(result["state"], "insufficient")
        self.assertEqual(result["span"], 352)
        self.assertEqual(result["origin"], "2022-04-27")
        self.assertIn("5 条记录", " ".join(result["limitations"]))
        self.assertEqual(len(result["images"]), 1)
        self.assertEqual(result["intervals"], [])
        _, values = daily_values(data)
        self.assertLess(np.max(np.abs(values)), 100)

    async def test_unknown_reference_cannot_hide_coordinate_discontinuity(self):
        data = series(750)
        data.observations[0] = Observation(data.begin_time, n=1_200_000, e=-880_000, u=2000)
        result = await review_series(data)
        self.assertEqual(result["state"], "insufficient")
        self.assertIn("千米", " ".join(result["limitations"]))
        self.assertFalse(result["images"])

    def test_median_never_mix_samples_across_gaps(self):
        from app.navr.plots import running_median
        data = np.zeros((11, 3))
        data[5] = np.nan
        data[6:] = 20
        smooth = running_median(data)
        np.testing.assert_allclose(smooth, data, equal_nan=True)

    async def test_short_or_sparse_history_cannot_mean_quiet(self):
        short = series(90)
        sparse = series(740)
        sparse.observations = sparse.observations[::4]
        for record in (short, sparse):
            result = await review_series(record)
            self.assertEqual(result["state"], "insufficient")
            self.assertIn("不足", result["limitations"][0])

    async def test_frozen_detector_and_two_images_when_visual_fails(self):
        data = series(800)
        del data.observations[150:160]
        _, values = daily_values(data)
        self.assertTrue(np.isnan(values[150:160]).all())
        self.assertAlmostEqual(values[-1, 0], 84.5, delta=3)
        values[100, 0] += 400
        clean, _, _, info, anchors, candidates = detect(values, [])
        self.assertTrue(np.isnan(clean[100]).all())
        self.assertTrue(info["seasonal_removed"])
        self.assertEqual(anchors[380], 1)
        self.assertTrue(any(a < 380 < b for a, b in candidates))
        with patch("app.navr.review.vision_configured", return_value=True), patch(
            "app.navr.review.judge_images", side_effect=ValueError("invalid JSON")
        ) as vision:
            result = await review_series(data)
        vision.assert_awaited_once()
        self.assertEqual(result["state"], "partial")
        self.assertTrue(result["anchors"])
        self.assertIn("三向有效 790 天，缺失或分量不全 10 天", result["limitations"][0])
        self.assertLess(result["supported_days"], 790)
        self.assertIn(f"共 {result['supported_days']} 天", result["limitations"][1])
        self.assertEqual(result["anchors"], result["intervals"])
        self.assertEqual(len(result["images"]), 2)
        for image in result["images"]:
            self.assertTrue(base64.b64decode(image.split(",")[1]).startswith(b"\x89PNG"))

    def test_visual_cannot_create_motion_or_erase_unrelated_anchors(self):
        supported = np.ones(200, dtype=bool)
        anchors = np.zeros(200)
        anchors[30:55] = 1
        answers = Review(decisions=[
            Decision(candidate=1, decision="keep", start=1, end=150, reason="越界"),
            Decision(candidate=2, decision="keep", start=90, end=120, reason="无锚点"),
        ])
        labels, invalid = fuse(answers, [(20, 60), (80, 130)], anchors, supported, supported)
        self.assertEqual(invalid, {1})
        np.testing.assert_array_equal(labels, anchors)
        answers.decisions[0] = Decision(candidate=1, decision="reject", reason="台阶")
        labels, _ = fuse(answers, [(20, 60), (80, 130)], anchors, supported, supported)
        self.assertFalse(labels.any())
