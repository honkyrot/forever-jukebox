from __future__ import annotations

import sys
import types
import unittest
from unittest.mock import patch

import numpy as np


def _install_madmom_stub() -> None:
    module = types.ModuleType("madmom_beats_lite")

    class ExtractionConfig:
        def __init__(self, **kwargs: object) -> None:
            self.kwargs = kwargs

    def extract_beats(*args: object, **kwargs: object) -> object:
        raise AssertionError("test should patch extract_beats_lite")

    module.ExtractionConfig = ExtractionConfig
    module.extract_beats = extract_beats
    sys.modules.setdefault("madmom_beats_lite", module)


_install_madmom_stub()

from app import beats as beats_module  # noqa: E402
from app.analysis import analyze_audio  # noqa: E402
from app.beat_this_onnx import (  # noqa: E402
    BEAT_THIS_BORDER_SIZE,
    BEAT_THIS_CHUNK_SIZE,
    BeatThisUnavailableError,
    aggregate_chunk_predictions,
    deduplicate_peaks,
    postprocess_minimal,
    split_spectrogram_chunks,
    viterbi_decode_meters,
)


class _StubMadmomResult:
    def __init__(
        self,
        beat_times: list[float],
        beat_numbers: list[int],
        beat_confidences: list[float],
    ) -> None:
        self.beat_times = beat_times
        self.beat_numbers = beat_numbers
        self.beat_confidences = beat_confidences


class BeatThisOnnxTests(unittest.TestCase):
    """Tests for Beat This! ONNX chunk stitching, minimal postprocessing, and fallback routing."""

    def test_split_and_aggregate_preserves_short_and_long_tracks(self) -> None:
        # Short track (< 1 chunk): padded by border_size on both sides and trimmed back cleanly.
        short_spect = np.arange(200 * 128, dtype=np.float32).reshape(200, 128)
        chunks, starts = split_spectrogram_chunks(
            short_spect,
            chunk_size=BEAT_THIS_CHUNK_SIZE,
            border_size=BEAT_THIS_BORDER_SIZE,
        )
        self.assertEqual(len(chunks), 1)
        self.assertEqual(starts, [-BEAT_THIS_BORDER_SIZE])
        self.assertEqual(chunks[0].shape, (200 + 2 * BEAT_THIS_BORDER_SIZE, 128))

        pred_short = [
            (
                np.arange(chunks[0].shape[0], dtype=np.float32),
                np.arange(chunks[0].shape[0], dtype=np.float32) * 0.5,
            )
        ]
        agg_b, agg_d = aggregate_chunk_predictions(
            pred_short, starts, full_size=200, border_size=BEAT_THIS_BORDER_SIZE
        )
        self.assertEqual(agg_b.shape, (200,))
        self.assertAlmostEqual(float(agg_b[0]), float(BEAT_THIS_BORDER_SIZE), places=5)
        self.assertAlmostEqual(float(agg_b[-1]), float(199 + BEAT_THIS_BORDER_SIZE), places=5)
        self.assertAlmostEqual(float(agg_d[0]), float(BEAT_THIS_BORDER_SIZE) * 0.5, places=5)

        # Long track (> 2 chunks): keep_first ensures earlier chunks own overlap zones.
        long_frames = 3400
        long_spect = np.zeros((long_frames, 128), dtype=np.float32)
        long_chunks, long_starts = split_spectrogram_chunks(
            long_spect,
            chunk_size=BEAT_THIS_CHUNK_SIZE,
            border_size=BEAT_THIS_BORDER_SIZE,
        )
        self.assertGreaterEqual(len(long_chunks), 3)
        for chunk in long_chunks:
            self.assertEqual(chunk.shape, (BEAT_THIS_CHUNK_SIZE, 128))

        # Encode chunk index + 1 as beat logit so we can verify keep_first precedence.
        preds = [
            (
                np.full((chunk.shape[0],), float(idx + 1), dtype=np.float32),
                np.full((chunk.shape[0],), float(idx + 10), dtype=np.float32),
            )
            for idx, chunk in enumerate(long_chunks)
        ]
        out_b, out_d = aggregate_chunk_predictions(
            preds,
            long_starts,
            full_size=long_frames,
            border_size=BEAT_THIS_BORDER_SIZE,
            overlap_mode="keep_first",
        )
        self.assertEqual(out_b.shape, (long_frames,))
        self.assertEqual(float(out_b[0]), 1.0)
        self.assertEqual(float(out_b[1487]), 1.0)
        self.assertEqual(float(out_b[1488]), 2.0)
        self.assertEqual(float(out_b[-1]), float(len(long_chunks)))
        self.assertTrue(np.all(out_d > 0.0))

    def test_deduplicate_peaks_averages_adjacent_plateaus(self) -> None:
        peaks = np.array([10, 11, 30, 50, 51, 52], dtype=int)
        # Matches CPJKU deduplicate_peaks: width=1 merges against the running mean.
        dedup_w1 = deduplicate_peaks(peaks, width=1)
        self.assertEqual(len(dedup_w1), 4)
        self.assertAlmostEqual(float(dedup_w1[0]), 10.5, places=6)
        self.assertAlmostEqual(float(dedup_w1[1]), 30.0, places=6)
        self.assertAlmostEqual(float(dedup_w1[2]), 50.5, places=6)
        self.assertAlmostEqual(float(dedup_w1[3]), 52.0, places=6)

        dedup_w2 = deduplicate_peaks(np.array([50, 51, 52], dtype=int), width=2)
        self.assertEqual(len(dedup_w2), 1)
        self.assertAlmostEqual(float(dedup_w2[0]), 51.0, places=6)

    def test_postprocess_minimal_supports_odd_and_shifting_meters(self) -> None:
        # 50 fps: place beats every 25 frames (0.5s = 120 BPM) across 21 beats.
        # Downbeats at beats 0, 7, 11, 16 -> bars of 7/4, 4/4, 5/4, 5/4.
        n_frames = 600
        beat_logits = np.full((n_frames,), -5.0, dtype=np.float32)
        downbeat_logits = np.full((n_frames,), -5.0, dtype=np.float32)

        beat_frames = [25 + i * 25 for i in range(21)]
        for frame in beat_frames:
            beat_logits[frame] = 3.0
            beat_logits[frame - 1] = 1.0
            beat_logits[frame + 1] = 1.0

        # Slightly offset one downbeat by 1 frame to verify nearest-beat snapping.
        downbeat_targets = [beat_frames[0], beat_frames[7] + 1, beat_frames[11], beat_frames[16]]
        for frame in downbeat_targets:
            downbeat_logits[frame] = 4.0

        times, numbers, confidences = postprocess_minimal(beat_logits, downbeat_logits, fps=50)

        self.assertEqual(len(times), 21)
        self.assertAlmostEqual(times[0], 0.5, places=5)
        self.assertAlmostEqual(times[7], 4.0, places=5)
        self.assertEqual(
            numbers,
            [
                1, 2, 3, 4, 5, 6, 7,  # 7/4
                1, 2, 3, 4,           # 4/4
                1, 2, 3, 4, 5,        # 5/4
                1, 2, 3, 4, 5,        # 5/4
            ],
        )
        # Logit 3.0 -> sigmoid ~0.9526.
        self.assertGreater(confidences[0], 0.95)
        self.assertLess(confidences[0], 0.96)

    def test_postprocess_minimal_handles_pickup_beats_and_no_downbeats(self) -> None:
        n_frames = 400
        beat_logits = np.full((n_frames,), -5.0, dtype=np.float32)
        downbeat_logits = np.full((n_frames,), -5.0, dtype=np.float32)

        # 12 beats spaced 25 frames apart; first downbeat at beat index 1, then every 5 beats (5/4).
        beat_frames = [20 + i * 25 for i in range(12)]
        for frame in beat_frames:
            beat_logits[frame] = 2.0
        for db_idx in (1, 6, 11):
            downbeat_logits[beat_frames[db_idx]] = 3.0

        _, numbers, _ = postprocess_minimal(beat_logits, downbeat_logits, fps=50)
        # Beat 0 is a pickup (beat 5 of the 5/4 cycle), followed by clean 1..5 bars.
        self.assertEqual(numbers, [5, 1, 2, 3, 4, 5, 1, 2, 3, 4, 5, 1])

        # Zero downbeat peaks falls back to steady 4/4 numbering without collapsing into 1 bar.
        empty_db = np.full((n_frames,), -5.0, dtype=np.float32)
        _, fallback_numbers, _ = postprocess_minimal(beat_logits, empty_db, fps=50)
        self.assertEqual(fallback_numbers[:8], [1, 2, 3, 4, 1, 2, 3, 4])

        # Empty logits returns empty lists.
        self.assertEqual(
            postprocess_minimal(np.zeros((0,), dtype=np.float32), np.zeros((0,), dtype=np.float32)),
            ([], [], []),
        )

    def test_beats_dispatcher_uses_beat_this_and_falls_back_to_madmom_when_unavailable(self) -> None:
        audio = np.zeros(1000, dtype=np.float32)

        with patch.object(
            beats_module,
            "extract_beats_beat_this",
            return_value=([0.5, 1.0, 1.5, 2.0, 2.5], [1, 2, 3, 4, 5], [0.95] * 5),
        ):
            times, numbers, confs = beats_module.extract_beats(audio, 44100, tracker="auto")
            self.assertEqual(numbers, [1, 2, 3, 4, 5])
            self.assertEqual(len(times), 5)
            self.assertEqual(len(confs), 5)
            self.assertEqual(beats_module.get_last_beat_tracker(), "beat_this")

        # Graceful fallback in auto mode when ONNX Runtime or weights are missing.
        with (
            patch.object(
                beats_module,
                "extract_beats_beat_this",
                side_effect=BeatThisUnavailableError("onnxruntime missing"),
            ),
            patch.object(
                beats_module,
                "extract_beats_lite",
                return_value=_StubMadmomResult([0.5, 1.0, 1.5, 2.0], [1, 2, 3, 4], [0.8] * 4),
            ),
        ):
            times, numbers, _ = beats_module.extract_beats(audio, 44100, tracker="auto")
            self.assertEqual(times, [0.5, 1.0, 1.5, 2.0])
            self.assertEqual(numbers, [1, 2, 3, 4])
            self.assertEqual(beats_module.get_last_beat_tracker(), "madmom")

        # Explicit beat_this mode fails loudly rather than silently falling back.
        with patch.object(
            beats_module,
            "extract_beats_beat_this",
            side_effect=BeatThisUnavailableError("onnxruntime missing"),
        ):
            with self.assertRaises(RuntimeError):
                beats_module.extract_beats(audio, 44100, tracker="beat_this")

    def test_viterbi_decode_meters_recovers_odd_and_shifting_bars_and_ignores_chatter(self) -> None:
        # 50 fps, 120 BPM (0.5s/beat): 6 bars of 7/4 (42 beats) followed by 6 bars of 4/4 (24 beats).
        # Inject mild phantom downbeat logits (db=1.0) on beat 5 of each 7/4 bar to mimic 4/4 prior chatter.
        n_beats = 66
        beat_times = [0.5 * (i + 1) for i in range(n_beats)]
        n_frames = int((beat_times[-1] + 1.0) * 50)
        b_log = np.full((n_frames,), -5.0, dtype=np.float32)
        db_log = np.full((n_frames,), -5.0, dtype=np.float32)

        for i, t in enumerate(beat_times):
            fi = int(round(t * 50))
            b_log[fi] = 7.0
            if i < 42:
                pos = i % 7
                if pos == 0:
                    db_log[fi] = 6.5
                elif pos == 4:
                    # Mild phantom 4/4 prior activation that would fragment minimal peak picking.
                    db_log[fi] = 0.8
            else:
                pos = (i - 42) % 4
                if pos == 0:
                    db_log[fi] = 6.5

        nums = viterbi_decode_meters(beat_times, b_log, db_log, fps=50)
        expected = [((i % 7) + 1) for i in range(42)] + [(((i - 42) % 4) + 1) for i in range(42, 66)]
        self.assertEqual(nums, expected)

    def test_analyze_audio_records_detected_odd_time_signature_and_variable_bars(self) -> None:
        sr = 100
        audio = np.zeros(800, dtype=np.float32)  # 8.0s
        frame_times = np.linspace(0.0, 8.0, 81)
        frame_features = {
            "frame_times": frame_times,
            "mfcc": np.zeros((81, 13), dtype=float),
            "hpcp": np.ones((81, 12), dtype=float),
            "rms_db": np.full(81, -12.0, dtype=float),
        }
        # Two 5/4 bars followed by one 4/4 bar (dominant meter = 5/4).
        beat_times = [0.5 * i for i in range(14)]
        beat_numbers = [1, 2, 3, 4, 5, 1, 2, 3, 4, 5, 1, 2, 3, 4]
        beat_confs = [0.95] * 14

        with (
            patch("app.analysis.decode_audio", return_value=(audio, sr)),
            patch(
                "app.analysis.extract_beats",
                return_value=(beat_times, beat_numbers, beat_confs),
            ),
            patch("app.analysis.get_last_beat_tracker", return_value="beat_this"),
            patch("app.analysis.compute_frame_features", return_value=frame_features),
            patch("app.analysis.compute_novelty", return_value=np.zeros(81, dtype=float)),
            patch("app.analysis.segment_from_novelty", return_value=[0.0, 4.0, 8.0]),
        ):
            result = analyze_audio("odd_meter.wav")

        self.assertEqual(result["track"]["time_signature"], 5.0)
        self.assertEqual(result["track"]["beat_tracker"], "beat_this")
        self.assertEqual(len(result["bars"]), 3)
        self.assertAlmostEqual(result["bars"][0]["duration"], 2.5, places=4)
        self.assertAlmostEqual(result["bars"][1]["duration"], 2.5, places=4)
        self.assertAlmostEqual(result["bars"][2]["duration"], 3.0, places=4)


if __name__ == "__main__":
    unittest.main()
