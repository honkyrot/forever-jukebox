from __future__ import annotations

import sys
import types
import unittest
import numpy as np


def _install_optional_stubs() -> None:
    module = types.ModuleType("madmom_beats_lite")

    class ExtractionConfig:
        def __init__(self, **kwargs: object) -> None:
            self.kwargs = kwargs

    def extract_beats(*args: object, **kwargs: object) -> object:
        raise AssertionError("stub should not be called directly")

    module.ExtractionConfig = ExtractionConfig
    module.extract_beats = extract_beats
    sys.modules.setdefault("madmom_beats_lite", module)

    # Allow running visual subbeat unit tests in environments without scipy/librosa installed.
    try:
        import scipy.ndimage  # noqa: F401
    except ImportError:
        scipy_mod = types.ModuleType("scipy")
        ndimage_mod = types.ModuleType("scipy.ndimage")
        ndimage_mod.uniform_filter1d = lambda arr, *a, **kw: arr  # type: ignore[attr-defined]
        signal_mod = types.ModuleType("scipy.signal")
        signal_mod.find_peaks = lambda arr, *a, **kw: (np.array([], dtype=int), {})  # type: ignore[attr-defined]
        scipy_mod.ndimage = ndimage_mod  # type: ignore[attr-defined]
        scipy_mod.signal = signal_mod  # type: ignore[attr-defined]
        sys.modules.setdefault("scipy", scipy_mod)
        sys.modules.setdefault("scipy.ndimage", ndimage_mod)
        sys.modules.setdefault("scipy.signal", signal_mod)


_install_optional_stubs()

from app.analysis import (  # noqa: E402
    VISUAL_SUBBEATS_PER_BEAT,
    _compute_visual_subbeats,
    normalize_visual_subdivisions,
)
from app.config import FeatureConfig, SegmentationConfig  # noqa: E402


class VisualSubbeatsTests(unittest.TestCase):
    """Tests for quarter-beat acoustic feature sampling used by high-detail visualizers."""

    def test_samples_distinct_quarter_beat_features(self) -> None:
        """Distinct frames within one beat produce distinct quarter-beat pitches, timbre, and loudness."""
        beats = [
            {"start": 0.0, "duration": 1.0},
            {"start": 1.0, "duration": 1.0},
        ]
        # 8 frames centered at each quarter-beat midpoint across 2 seconds.
        frame_times = np.array([0.1, 0.35, 0.6, 0.85, 1.1, 1.35, 1.6, 1.85], dtype=float)
        mfcc = np.zeros((8, 13), dtype=float)
        hpcp = np.zeros((8, 12), dtype=float)
        rms_db = np.array([-30.0, -20.0, -10.0, -5.0, -25.0, -15.0, -8.0, -2.0], dtype=float)

        for idx in range(8):
            mfcc[idx, 1:5] = [idx * 10.0, idx * 2.0, idx * -1.0, idx * 0.5]
            hpcp[idx, idx % 12] = 1.0

        result = _compute_visual_subbeats(
            beats,
            {
                "frame_times": frame_times,
                "mfcc": mfcc,
                "hpcp": hpcp,
                "rms_db": rms_db,
            },
        )

        self.assertEqual(result["subdivisions"], VISUAL_SUBBEATS_PER_BEAT)
        self.assertEqual(len(result["items"]), len(beats) * VISUAL_SUBBEATS_PER_BEAT)

        # Verify each quarter-beat captured its own dominant pitch class and loudness.
        for idx, item in enumerate(result["items"]):
            self.assertEqual(len(item["pitches"]), 12)
            self.assertEqual(len(item["timbre"]), 4)
            self.assertAlmostEqual(item["pitches"][idx % 12], 1.0, places=3)
            self.assertAlmostEqual(item["loudness_max"], float(rms_db[idx]), places=2)
            self.assertAlmostEqual(item["timbre"][0], idx * 10.0, places=2)

    def test_falls_back_to_nearest_frame_when_window_is_empty(self) -> None:
        """Sub-beat windows narrower than a frame hop fall back to the nearest frame."""
        beats = [{"start": 0.0, "duration": 0.08}]
        frame_times = np.array([0.0, 0.1], dtype=float)
        mfcc = np.array([[0.0, 1.0, 2.0, 3.0, 4.0], [0.0, 5.0, 6.0, 7.0, 8.0]], dtype=float)
        hpcp = np.zeros((2, 12), dtype=float)
        hpcp[0, 0] = 1.0
        hpcp[1, 7] = 1.0
        rms_db = np.array([-18.0, -6.0], dtype=float)

        result = _compute_visual_subbeats(
            beats,
            {
                "frame_times": frame_times,
                "mfcc": mfcc,
                "hpcp": hpcp,
                "rms_db": rms_db,
            },
        )

        self.assertEqual(len(result["items"]), 4)
        self.assertAlmostEqual(result["items"][0]["pitches"][0], 1.0, places=3)
        self.assertAlmostEqual(result["items"][3]["pitches"][7], 1.0, places=3)

    def test_handles_empty_frame_features(self) -> None:
        """Empty frame arrays still emit well-formed zeroed sub-beat feature vectors."""
        beats = [{"start": 0.0, "duration": 0.5}]
        result = _compute_visual_subbeats(
            beats,
            {
                "frame_times": np.zeros((0,), dtype=float),
                "mfcc": np.zeros((0, 13), dtype=float),
                "hpcp": np.zeros((0, 12), dtype=float),
                "rms_db": np.zeros((0,), dtype=float),
            },
        )
        self.assertEqual(len(result["items"]), 4)
        self.assertEqual(result["items"][0]["pitches"], [0.0] * 12)
        self.assertEqual(result["items"][0]["timbre"], [0.0, 0.0, 0.0, 0.0])

    def test_samples_high_density_and_interpolates_sub_hop_subdivisions(self) -> None:
        """High-density 8x, 16x, 32x, and 64x subdivisions emit smooth interpolated features."""
        beats = [{"start": 0.0, "duration": 0.5}]
        frame_times = np.linspace(0.0, 0.5, 22, dtype=float)
        mfcc = np.zeros((22, 13), dtype=float)
        hpcp = np.zeros((22, 12), dtype=float)
        rms_db = np.linspace(-24.0, -4.0, 22, dtype=float)
        for idx in range(22):
            mfcc[idx, 1:5] = [float(idx), -float(idx) * 0.5, 1.0, 2.0]
            hpcp[idx, idx % 12] = 1.0

        for subdivisions in (8, 16, 32, 64, 128):
            result = _compute_visual_subbeats(
                beats,
                {
                    "frame_times": frame_times,
                    "mfcc": mfcc,
                    "hpcp": hpcp,
                    "rms_db": rms_db,
                },
                subdivisions=subdivisions,
            )
            self.assertEqual(result["subdivisions"], subdivisions)
            self.assertEqual(len(result["items"]), subdivisions)
            self.assertLess(
                result["items"][0]["loudness_max"],
                result["items"][-1]["loudness_max"],
            )
        # Verify 128x sub-hop linear interpolation produces strictly increasing timbre between hops.
        result_128 = _compute_visual_subbeats(
            beats,
            {
                "frame_times": frame_times,
                "mfcc": mfcc,
                "hpcp": hpcp,
                "rms_db": rms_db,
            },
            subdivisions=128,
        )
        distinct_timbre0 = {item["timbre"][0] for item in result_128["items"]}
        self.assertGreater(len(distinct_timbre0), 80)

    def test_normalize_visual_subdivisions_validates_presets(self) -> None:
        """Only 1, 2, 4, 8, 16, 32, 64, and 128 are accepted; None defaults to 1 and invalid values raise."""
        self.assertEqual(normalize_visual_subdivisions(None), 1)
        for preset in (1, 2, 4, 8, 16, 32, 64, 128):
            self.assertEqual(normalize_visual_subdivisions(preset), preset)
        with self.assertRaises(ValueError):
            normalize_visual_subdivisions(3)
        with self.assertRaises(ValueError):
            normalize_visual_subdivisions(256)
        with self.assertRaises(ValueError):
            normalize_visual_subdivisions(True)

    def test_feature_config_defaults_to_full_44100_hz_and_scaled_smoothing(self) -> None:
        """Feature extraction defaults to 44.1 kHz / 256 hop (~5.8 ms) with 32-frame novelty smoothing."""
        feat_cfg = FeatureConfig()
        seg_cfg = SegmentationConfig()
        self.assertEqual(feat_cfg.sample_rate, 44100)
        self.assertEqual(feat_cfg.frame_size, 2048)
        self.assertEqual(feat_cfg.hop_size, 256)
        self.assertEqual(seg_cfg.novelty_smoothing, 32)


if __name__ == "__main__":
    unittest.main()
