from __future__ import annotations

import json
import sys
import types
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import numpy as np


def _install_madmom_stub() -> None:
    module = types.ModuleType("madmom_beats_lite")

    class ExtractionConfig:
        def __init__(self, **kwargs: object) -> None:
            self.kwargs = kwargs

    def extract_beats(*args: object, **kwargs: object) -> object:
        raise AssertionError("test should patch extract_beats")

    module.ExtractionConfig = ExtractionConfig
    module.extract_beats = extract_beats
    sys.modules.setdefault("madmom_beats_lite", module)


_install_madmom_stub()

from app.analysis import (  # noqa: E402
    analyze_audio,
    force_steady_beat_grid,
    normalize_bpm_multiplier,
    normalize_forced_bpm,
    scale_beat_grid,
)
from app.main import main  # noqa: E402


class BpmMultiplierTests(unittest.TestCase):
    """Tests for 0.5x / 1x / 2x beat-grid scaling and engine CLI wiring."""

    def test_normalize_bpm_multiplier_validates_presets(self) -> None:
        self.assertEqual(normalize_bpm_multiplier(0.5), 0.5)
        self.assertEqual(normalize_bpm_multiplier(1), 1.0)
        self.assertEqual(normalize_bpm_multiplier(2), 2.0)
        for invalid in (0, -1, 1.5, 3.0, float("nan"), float("inf"), "bad"):
            with self.assertRaises(ValueError):
                normalize_bpm_multiplier(invalid)  # type: ignore[arg-type]

    def test_scale_beat_grid_noop_for_1x(self) -> None:
        times = [0.0, 0.5, 1.0, 1.5]
        numbers = [1, 2, 3, 4]
        confs = [0.9, 0.8, 0.7, 0.6]
        out_t, out_n, out_c = scale_beat_grid(times, numbers, confs, 2.0, 1.0)
        self.assertEqual(out_t, times)
        self.assertEqual(out_n, numbers)
        self.assertEqual(out_c, confs)

    def test_scale_beat_grid_doubles_4_4_and_preserves_bar_alignment(self) -> None:
        # 4 beats at 120 BPM (0.5s apart) -> 8 beats at 240 BPM (0.25s apart), 2 bars of 4 beats.
        times = [0.0, 0.5, 1.0, 1.5]
        numbers = [1, 2, 3, 4]
        confs = [0.9, 0.8, 0.7, 0.6]

        out_t, out_n, out_c = scale_beat_grid(times, numbers, confs, 2.0, 2.0)
        self.assertEqual(out_t, [0.0, 0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75])
        self.assertEqual(out_n, [1, 2, 3, 4, 1, 2, 3, 4])
        self.assertEqual(out_c, [0.9, 0.9, 0.8, 0.8, 0.7, 0.7, 0.6, 0.6])

    def test_scale_beat_grid_doubles_3_4_and_clips_last_midpoint_past_duration(self) -> None:
        times = [0.0, 0.6, 1.2]
        numbers = [1, 2, 3]
        confs = [0.9, 0.8, 0.7]

        # duration=1.4 means midpoint 1.2 + 0.3 = 1.5 is past track end and omitted.
        out_t, out_n, _ = scale_beat_grid(times, numbers, confs, 1.4, 2.0)
        expected_t = [0.0, 0.3, 0.6, 0.9, 1.2]
        self.assertEqual(len(out_t), len(expected_t))
        for actual, expected in zip(out_t, expected_t):
            self.assertAlmostEqual(actual, expected, places=6)
        self.assertEqual(out_n, [1, 2, 3, 1, 2])

    def test_scale_beat_grid_halves_and_anchors_on_first_downbeat(self) -> None:
        # Pickup beat at index 0 (beat 4), then downbeat at index 1 (beat 1).
        times = [0.25, 0.5, 0.75, 1.0, 1.25, 1.5]
        numbers = [4, 1, 2, 3, 4, 1]
        confs = [0.5, 0.9, 0.8, 0.7, 0.6, 0.95]

        out_t, out_n, out_c = scale_beat_grid(times, numbers, confs, 2.0, 0.5)
        self.assertEqual(out_t, [0.5, 1.0, 1.5])
        self.assertEqual(out_n, [1, 2, 3])
        self.assertEqual(out_c, [0.9, 0.7, 0.95])

    def test_scale_beat_grid_half_single_beat_returns_unchanged(self) -> None:
        out_t, out_n, out_c = scale_beat_grid([0.5], [1], [0.9], 1.0, 0.5)
        self.assertEqual(out_t, [0.5])
        self.assertEqual(out_n, [1])
        self.assertEqual(out_c, [0.9])

    def test_analyze_audio_doubles_tempo_and_scales_segmentation_config(self) -> None:
        sr = 100
        audio = np.zeros(400, dtype=np.float32)  # 4.0s
        frame_times = np.linspace(0.0, 4.0, 41)
        frame_features = {
            "frame_times": frame_times,
            "mfcc": np.zeros((41, 13), dtype=float),
            "hpcp": np.ones((41, 12), dtype=float),
            "rms_db": np.full(41, -12.0, dtype=float),
        }
        seen_seg_configs = []

        def fake_segment(ft, nov, beats, seg_cfg, dur):
            seen_seg_configs.append(seg_cfg)
            return [0.0, 1.0, 2.0, 3.0, 4.0]

        with (
            patch("app.analysis.decode_audio", return_value=(audio, sr)),
            patch(
                "app.analysis.extract_beats",
                return_value=([0.0, 0.64, 1.28, 1.92, 2.56, 3.20], [1, 2, 3, 4, 1, 2], [0.9] * 6),
            ),
            patch("app.analysis.compute_frame_features", return_value=frame_features),
            patch("app.analysis.compute_novelty", return_value=np.zeros(41, dtype=float)),
            patch("app.analysis.segment_from_novelty", side_effect=fake_segment),
        ):
            result = analyze_audio("dummy.wav", bpm_multiplier=2.0)

        self.assertEqual(result["track"]["bpm_multiplier"], 2.0)
        self.assertAlmostEqual(result["track"]["tempo"], 187.5, places=2)
        self.assertEqual(len(result["beats"]), 12)
        self.assertEqual(len(result["bars"]), 3)
        self.assertEqual(len(seen_seg_configs), 1)
        self.assertAlmostEqual(seen_seg_configs[0].min_segment_duration, 0.125, places=4)
        self.assertAlmostEqual(seen_seg_configs[0].max_segments_per_second, 5.0, places=4)
        self.assertAlmostEqual(seen_seg_configs[0].beat_snap_tolerance, 0.06, places=4)

    def test_cli_forwards_bpm_multiplier(self) -> None:
        sample = {"engine_version": 3, "track": {"duration": 2.0, "bpm_multiplier": 2.0}, "beats": []}
        with TemporaryDirectory() as tmp:
            out = Path(tmp) / "out.json"
            with (
                patch(
                    "sys.argv",
                    ["python -m app.main", "song.wav", "-o", str(out), "--bpm-multiplier", "2"],
                ),
                patch("app.analysis.analyze_audio", return_value=sample) as mock_analyze,
            ):
                main()
            mock_analyze.assert_called_once_with("song.wav", progress_cb=None, bpm_multiplier=2.0)
            written = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(written["track"]["bpm_multiplier"], 2.0)

    def test_normalize_forced_bpm_validates_range(self) -> None:
        self.assertIsNone(normalize_forced_bpm(None))
        self.assertEqual(normalize_forced_bpm(140), 140.0)
        self.assertEqual(normalize_forced_bpm(140.1234), 140.123)
        self.assertEqual(normalize_forced_bpm(20), 20.0)
        self.assertEqual(normalize_forced_bpm(300), 300.0)
        for invalid in (0, -1, 19.9, 300.1, True, float("nan"), float("inf"), "bad"):
            with self.assertRaises(ValueError):
                normalize_forced_bpm(invalid)  # type: ignore[arg-type]

    def test_force_steady_beat_grid_locks_phase_and_bar_across_tempo_dip(self) -> None:
        bpm = 140.0
        period = 60.0 / bpm
        phase = 0.12

        # 8 bars (32 beats) at 140 BPM -> 4 bars drifting to ~90 BPM -> 8 bars at 140 BPM.
        times: list[float] = []
        numbers: list[int] = []
        confs: list[float] = []

        t = phase
        for i in range(32):
            times.append(t)
            numbers.append((i % 4) + 1)
            confs.append(0.92)
            t += period

        dip_period = 60.0 / 90.0
        for i in range(10):
            times.append(t)
            numbers.append((i % 3) + 1)  # Drifted meter during sparse section.
            confs.append(0.35)
            t += dip_period

        # Rejoin the exact original 140 BPM phase grid after the breakdown.
        rejoin_k = round((t - phase) / period)
        rejoin_bar_offset = rejoin_k % 4
        t_rejoin = phase + rejoin_k * period
        for i in range(32):
            times.append(t_rejoin + i * period)
            numbers.append(((rejoin_bar_offset + i) % 4) + 1)
            confs.append(0.95)

        duration = times[-1] + period
        out_t, out_n, out_c = force_steady_beat_grid(
            times, numbers, confs, duration, bpm, default_beats_per_bar=4
        )

        self.assertEqual(len(out_t), len(out_n))
        self.assertEqual(len(out_t), len(out_c))
        self.assertAlmostEqual(out_t[0], phase, places=4)
        for i in range(len(out_t) - 1):
            self.assertAlmostEqual(out_t[i + 1] - out_t[i], period, places=5)
        self.assertEqual(out_n[:8], [1, 2, 3, 4, 1, 2, 3, 4])

    def test_force_steady_beat_grid_handles_halftime_doubletime_3_4_and_empty(self) -> None:
        bpm = 140.0
        period = 60.0 / bpm

        # Half-time extracted beats (70 BPM, every 2 beats).
        half_times = [0.1 + i * (2.0 * period) for i in range(12)]
        half_nums = [(i % 4) + 1 for i in range(12)]
        half_confs = [0.9] * 12
        out_t, _, _ = force_steady_beat_grid(half_times, half_nums, half_confs, 12.0, bpm)
        self.assertAlmostEqual(out_t[0], 0.1, places=4)
        self.assertAlmostEqual(out_t[1] - out_t[0], period, places=5)

        # Double-time extracted beats (280 BPM, 2x density); downbeats anchor phase cleanly.
        double_times = [0.05 + i * (0.5 * period) for i in range(24)]
        double_nums = [(i % 4) + 1 for i in range(24)]
        double_confs = [0.85] * 24
        out_dt, out_dn, _ = force_steady_beat_grid(double_times, double_nums, double_confs, 6.0, bpm)
        self.assertAlmostEqual(out_dt[0], 0.05, places=4)
        self.assertEqual(out_dn[0], 1)

        # 3/4 meter preservation.
        waltz_period = 60.0 / 120.0
        waltz_times = [i * waltz_period for i in range(15)]
        waltz_nums = [(i % 3) + 1 for i in range(15)]
        waltz_confs = [0.9] * 15
        _, out_wn, _ = force_steady_beat_grid(waltz_times, waltz_nums, waltz_confs, 7.6, 120.0)
        self.assertEqual(out_wn[:6], [1, 2, 3, 1, 2, 3])

        # Empty extracted beats fallback.
        empty_t, empty_n, empty_c = force_steady_beat_grid([], [], [], 2.0, 120.0)
        self.assertEqual(empty_t, [0.0, 0.5, 1.0, 1.5])
        self.assertEqual(empty_n, [1, 2, 3, 4])
        self.assertEqual(empty_c, [0.5, 0.5, 0.5, 0.5])

    def test_analyze_audio_forced_bpm_and_cli_forwarding(self) -> None:
        sr = 100
        audio = np.zeros(400, dtype=np.float32)
        frame_times = np.linspace(0.0, 4.0, 41)
        frame_features = {
            "frame_times": frame_times,
            "mfcc": np.zeros((41, 13), dtype=float),
            "hpcp": np.ones((41, 12), dtype=float),
            "rms_db": np.full(41, -12.0, dtype=float),
        }
        seen_seg_configs = []

        def fake_segment(ft, nov, beats, seg_cfg, dur):
            seen_seg_configs.append(seg_cfg)
            return [0.0, 1.0, 2.0, 3.0, 4.0]

        with (
            patch("app.analysis.decode_audio", return_value=(audio, sr)),
            patch(
                "app.analysis.extract_beats",
                return_value=([], [], []),
            ),
            patch("app.analysis.compute_frame_features", return_value=frame_features),
            patch("app.analysis.compute_novelty", return_value=np.zeros(41, dtype=float)),
            patch("app.analysis.segment_from_novelty", side_effect=fake_segment),
        ):
            result = analyze_audio("dummy.wav", forced_bpm=180.0)

        self.assertAlmostEqual(result["track"]["tempo"], 180.0, places=2)
        self.assertEqual(result["track"]["forced_bpm"], 180.0)
        self.assertEqual(result["track"]["bpm_multiplier"], 1.0)
        self.assertEqual(len(result["beats"]), 12)
        self.assertEqual(len(seen_seg_configs), 1)
        self.assertAlmostEqual(seen_seg_configs[0].max_segments_per_second, 3.75, places=4)

        with self.assertRaises(ValueError):
            analyze_audio("dummy.wav", bpm_multiplier=2.0, forced_bpm=140.0)

        sample = {"engine_version": 3, "track": {"duration": 2.0, "forced_bpm": 140.0}, "beats": []}
        with TemporaryDirectory() as tmp:
            out = Path(tmp) / "out.json"
            with (
                patch(
                    "sys.argv",
                    ["python -m app.main", "song.wav", "-o", str(out), "--forced-bpm", "140"],
                ),
                patch("app.analysis.analyze_audio", return_value=sample) as mock_analyze,
            ):
                main()
            mock_analyze.assert_called_once_with("song.wav", progress_cb=None, forced_bpm=140.0)

    def test_force_steady_beat_grid_prevents_drift_when_actual_bpm_differs_slightly(self) -> None:
        # Track actually runs at 139.65 BPM over ~4 minutes while user forces 140.0 BPM.
        actual_bpm = 139.65
        actual_period = 60.0 / actual_bpm
        forced_bpm = 140.0
        phase = 0.14

        times: list[float] = []
        numbers: list[int] = []
        confs: list[float] = []

        # 40 bars (160 beats) at 139.65 BPM.
        t = phase
        section1: list[tuple[float, int]] = []
        for i in range(160):
            num = (i % 4) + 1
            times.append(t)
            numbers.append(num)
            confs.append(0.92)
            section1.append((t, num))
            t += actual_period

        # Breakdown dipping to ~90 BPM with broken 3/4 numbering for 24 slow beats (~16s).
        dip_period = 60.0 / 90.0
        t_dip = t + 0.1
        for i in range(24):
            times.append(t_dip)
            numbers.append((i % 3) + 1)
            confs.append(0.35)
            t_dip += dip_period

        # Rejoin on-phase at 139.65 BPM for 60 bars (240 beats).
        rejoin_k = round((t_dip - phase) / actual_period)
        t_rejoin = phase + rejoin_k * actual_period
        rejoin_bar_offset = rejoin_k % 4
        section2: list[tuple[float, int]] = []
        for i in range(240):
            t_beat = t_rejoin + i * actual_period
            num = ((rejoin_bar_offset + i) % 4) + 1
            times.append(t_beat)
            numbers.append(num)
            confs.append(0.94)
            section2.append((t_beat, num))

        duration = times[-1] + actual_period
        out_t, out_n, _ = force_steady_beat_grid(
            times, numbers, confs, duration, forced_bpm, default_beats_per_bar=4
        )

        # Every beat interval across the entire track stays within 3% of actual_period (no slowdown).
        for i in range(len(out_t) - 1):
            dt = out_t[i + 1] - out_t[i]
            self.assertLess(abs(dt - actual_period) / actual_period, 0.03)

        # Every bar cycles cleanly 1-2-3-4.
        first_downbeat_idx = out_n.index(1)
        for idx, num in enumerate(out_n):
            self.assertEqual(num, ((idx - first_downbeat_idx) % 4) + 1)

        # Both sections stay locked within 5ms to the true audio beats and Beat 1 downbeats.
        out_arr = out_t
        for expected_t, expected_num in section1 + section2:
            nearest_idx = min(range(len(out_arr)), key=lambda idx: abs(out_arr[idx] - expected_t))
            self.assertLess(abs(out_arr[nearest_idx] - expected_t), 0.005)
            self.assertEqual(out_n[nearest_idx], expected_num)

    def test_force_steady_beat_grid_tracks_breathing_tempo_across_sections(self) -> None:
        forced_bpm = 140.0
        p1 = 60.0 / 139.5
        p2 = 60.0 / 140.5
        phase = 0.08

        times: list[float] = []
        numbers: list[int] = []
        confs: list[float] = []

        # Verse 1: 20 bars (80 beats) at 139.5 BPM.
        verse1: list[tuple[float, int]] = []
        for i in range(80):
            t_beat = phase + i * p1
            num = (i % 4) + 1
            times.append(t_beat)
            numbers.append(num)
            confs.append(0.91)
            verse1.append((t_beat, num))

        # Slow breakdown at 92 BPM.
        t_dip = times[-1] + p1 + 0.2
        dip_p = 60.0 / 92.0
        for i in range(10):
            times.append(t_dip)
            numbers.append((i % 4) + 1)
            confs.append(0.3)
            t_dip += dip_p

        # Verse 2: 20 bars (80 beats) at 140.5 BPM starting on a clean Beat 1.
        t_v2_start = t_dip + 0.3
        verse2: list[tuple[float, int]] = []
        for i in range(80):
            t_beat = t_v2_start + i * p2
            num = (i % 4) + 1
            times.append(t_beat)
            numbers.append(num)
            confs.append(0.93)
            verse2.append((t_beat, num))

        duration = times[-1] + p2
        out_t, out_n, _ = force_steady_beat_grid(
            times, numbers, confs, duration, forced_bpm, default_beats_per_bar=4
        )

        # Neither verse drifts off the real audio beats, and breakdown keeps steady tempo.
        for i in range(len(out_t) - 1):
            dt = out_t[i + 1] - out_t[i]
            self.assertGreater(dt, 0.38)
            self.assertLess(dt, 0.48)

        for expected_t, expected_num in verse1 + verse2:
            nearest_idx = min(range(len(out_t)), key=lambda idx: abs(out_t[idx] - expected_t))
            self.assertLess(abs(out_t[nearest_idx] - expected_t), 0.005)
            self.assertEqual(out_n[nearest_idx], expected_num)

    def test_force_steady_beat_grid_breaks_ambiguous_breakdown_tie_for_4_4_sync(self) -> None:
        bpm = 140.0
        period = 60.0 / bpm
        times: list[float] = []
        numbers: list[int] = []
        confs: list[float] = []

        # Verse 1: 10 bars (40 beats), ending on Beat 4.
        for i in range(40):
            times.append(i * period)
            numbers.append((i % 4) + 1)
            confs.append(0.95)

        # Breakdown gap of 32.45 * period (rounds to 32, but Beat 4 -> Beat 1 requires m % 4 == 1 => 33).
        v2_start = times[-1] + 32.45 * period
        for i in range(40):
            times.append(v2_start + i * period)
            numbers.append((i % 4) + 1)
            confs.append(0.95)

        duration = times[-1] + period
        out_t, out_n, _ = force_steady_beat_grid(
            times, numbers, confs, duration, bpm, default_beats_per_bar=4
        )

        v2_idx = min(range(len(out_t)), key=lambda idx: abs(out_t[idx] - v2_start))
        self.assertAlmostEqual(out_t[v2_idx], v2_start, places=5)
        self.assertEqual(out_n[v2_idx], 1)
        self.assertEqual(v2_idx - 39, 33)

    def test_force_steady_beat_grid_promotes_halftime_first_half_and_avoids_50fps_quantization_drift(self) -> None:
        # True track runs at 160.0 BPM (0.375s = 18.75 frames at 50 fps), quantized to 20 ms frames.
        # First 80s tracked at half-time (80 BPM); remaining 120s tracked at 1x (160 BPM).
        true_period = 60.0 / 160.0  # 0.375s
        phase = 0.12
        times: list[float] = []
        numbers: list[int] = []
        confs: list[float] = []

        # Half-time first half (every 2 beats from 0 to 80s, quantized to 50 fps).
        for k in range(0, 214, 2):
            t_q = round((phase + k * true_period) * 50.0) / 50.0
            times.append(t_q)
            numbers.append(((k // 2) % 4) + 1)
            confs.append(0.95)

        # Full-time second half (every beat from 80s to 200s, quantized to 50 fps).
        for k in range(214, 534):
            t_q = round((phase + k * true_period) * 50.0) / 50.0
            times.append(t_q)
            numbers.append((k % 4) + 1)
            confs.append(0.95)

        duration = phase + 534 * true_period
        # User passes forced_bpm=158.0 (from quantized readout) while actual audio is 160.0 BPM.
        out_t, out_n, _ = force_steady_beat_grid(
            times, numbers, confs, duration, forced_bpm=158.0, default_beats_per_bar=4
        )

        self.assertEqual(len(out_t), len(out_n))
        # Every true beat across BOTH the half-time first half and 1x second half stays locked within 15 ms.
        for k in range(0, 534, 4):
            expected_t = phase + k * true_period
            nearest_err = min(abs(t - expected_t) for t in out_t)
            self.assertLess(nearest_err, 0.015, f"Drifted at beat {k} ({expected_t:.2f}s)")

        # Overall span tempo recovers ~160.0 BPM instead of frame-quantized 157.895 BPM.
        avg_period = (out_t[-1] - out_t[0]) / (len(out_t) - 1)
        self.assertAlmostEqual(60.0 / avg_period, 160.0, delta=0.15)

    def test_analyze_audio_forwards_forced_bpm_and_recovers_unquantized_50fps_tempo(self) -> None:
        sr = 100
        audio = np.zeros(2000, dtype=np.float32)  # 20.0s
        frame_times = np.linspace(0.0, 20.0, 201)
        frame_features = {
            "frame_times": frame_times,
            "mfcc": np.zeros((201, 13), dtype=float),
            "hpcp": np.ones((201, 12), dtype=float),
            "rms_db": np.full(201, -12.0, dtype=float),
        }
        # 50 fps quantized 160.0 BPM beats: 3 intervals of 0.38s + 1 interval of 0.36s per bar.
        beat_times = [round((0.1 + i * 0.375) * 50.0) / 50.0 for i in range(52)]
        beat_numbers = [(i % 4) + 1 for i in range(52)]
        beat_confs = [0.95] * 52

        with (
            patch("app.analysis.decode_audio", return_value=(audio, sr)),
            patch(
                "app.analysis.extract_beats",
                return_value=(beat_times, beat_numbers, beat_confs),
            ) as mock_extract,
            patch("app.analysis.compute_frame_features", return_value=frame_features),
            patch("app.analysis.compute_novelty", return_value=np.zeros(201, dtype=float)),
            patch("app.analysis.segment_from_novelty", return_value=[0.0, 10.0, 20.0]),
        ):
            result = analyze_audio("kotori.wav", forced_bpm=158.0)

        self.assertEqual(mock_extract.call_args.kwargs.get("forced_bpm"), 158.0)
        self.assertAlmostEqual(result["track"]["tempo"], 160.0, delta=0.2)

    def test_scale_beat_grid_2x_preserves_mixed_meters_and_skips_already_doubled_outro(self) -> None:
        # Mixed-meter track: 4 bars of 3/4 at 100 BPM (dt=0.6s), 6 bars of 4/4 at 100 BPM (dt=0.6s),
        # then 4 bars of 3/4 where Beat This! already jumped to 200 BPM (dt=0.3s).
        times: list[float] = []
        numbers: list[int] = []
        confs: list[float] = []
        t = 0.0
        for _ in range(4):
            for n in (1, 2, 3):
                times.append(round(t, 4))
                numbers.append(n)
                confs.append(0.9)
                t += 0.6
        for _ in range(6):
            for n in (1, 2, 3, 4):
                times.append(round(t, 4))
                numbers.append(n)
                confs.append(0.95)
                t += 0.6
        for _ in range(4):
            for n in (1, 2, 3):
                times.append(round(t, 4))
                numbers.append(n)
                confs.append(0.92)
                t += 0.3

        out_t, out_n, _ = scale_beat_grid(times, numbers, confs, t + 0.3, 2.0)

        # Every beat interval across the entire track should sit cleanly at ~0.3s (200 BPM), never 0.15s (400 BPM).
        dts = [out_t[i + 1] - out_t[i] for i in range(len(out_t) - 1)]
        self.assertGreaterEqual(min(dts), 0.25)
        self.assertLessEqual(max(dts), 0.35)

        # Measure bar lengths: should ONLY be 3/4 and 4/4 — zero spurious 2/4 bars!
        bars: list[int] = []
        cur = 0
        for n in out_n:
            if n == 1 and cur > 0:
                bars.append(cur)
                cur = 1
            else:
                cur += 1
        if cur > 0:
            bars.append(cur)
        self.assertNotIn(2, bars)
        self.assertEqual(bars[:8], [3] * 8)
        self.assertEqual(bars[8:20], [4] * 12)
        self.assertEqual(bars[20:], [3] * 4)

    def test_force_steady_beat_grid_preserves_mixed_meters_on_trusted_runs(self) -> None:
        # 200 BPM track with genuine shifting meters: 6x 3/4 -> 8x 4/4 -> 4x 7/4 -> 6x 3/4.
        period = 60.0 / 200.0
        pattern = [3] * 6 + [4] * 8 + [7] * 4 + [3] * 6
        times: list[float] = []
        numbers: list[int] = []
        confs: list[float] = []
        t = 0.3
        for bar_len in pattern:
            for n in range(1, bar_len + 1):
                times.append(round(t, 4))
                numbers.append(n)
                confs.append(0.95)
                t += period

        out_t, out_n, _ = force_steady_beat_grid(times, numbers, confs, t + period, forced_bpm=200.0)
        self.assertEqual(len(out_t), len(out_n))

        # Verify all 3 meters (3/4, 4/4, 7/4) survived force_steady_beat_grid intact.
        bars: list[int] = []
        cur = 0
        for n in out_n:
            if n == 1 and cur > 0:
                bars.append(cur)
                cur = 1
            else:
                cur += 1
        if cur > 0:
            bars.append(cur)
        self.assertIn(3, bars)
        self.assertIn(4, bars)
        self.assertIn(7, bars)
        self.assertEqual(bars.count(7), 4)


if __name__ == "__main__":
    unittest.main()
