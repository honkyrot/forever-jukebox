from __future__ import annotations

from dataclasses import replace
from typing import Dict, Any, List, Optional, Callable, Tuple
import math

import numpy as np

from .audio import decode_audio
from .beats import extract_beats, get_last_beat_tracker
from .config import AnalysisConfig
from .features import compute_frame_features
from .segmentation import compute_novelty, segment_from_novelty

VALID_BPM_MULTIPLIERS = (0.5, 1.0, 2.0)
MIN_FORCED_BPM = 20.0
MAX_FORCED_BPM = 300.0
VALID_VISUAL_SUBDIVISIONS = (1, 2, 4, 8, 16, 32, 64, 128)
VISUAL_SUBBEATS_PER_BEAT = 4


NO_BEATS_DETECTED_MESSAGE = (
    "No beats or downbeats were detected in this audio. "
    "The track may be silent or lack a clear rhythm."
)


class AnalysisError(RuntimeError):
    """Expected analysis failure with a user-facing message."""


class NoBeatsDetectedError(AnalysisError):
    """Raised when beat extraction completed but found no usable beat grid."""


def _segment_confidence(novelty: np.ndarray, frame_times: np.ndarray, start: float) -> float:
    if novelty.size == 0:
        return 0.5
    idx = np.searchsorted(frame_times, start, side="left")
    idx = min(max(idx, 0), len(novelty) - 1)
    min_n, max_n = float(novelty.min()), float(novelty.max())
    if max_n - min_n < 1e-6:
        return 0.5
    return float((novelty[idx] - min_n) / (max_n - min_n))


def _make_quanta(starts: List[float], duration: float, confidence: Optional[List[float]] = None) -> List[Dict[str, Any]]:
    quanta = []
    for i, start in enumerate(starts):
        end = starts[i + 1] if i + 1 < len(starts) else duration
        q = {
            "start": float(start),
            "duration": float(max(0.0, end - start)),
        }
        if confidence:
            q["confidence"] = float(confidence[i])
        quanta.append(q)
    return quanta


def _zscore(matrix: np.ndarray) -> np.ndarray:
    mean = np.mean(matrix, axis=0)
    std = np.std(matrix, axis=0)
    std[std < 1e-6] = 1.0
    return (matrix - mean) / std


def _smooth(values: np.ndarray, window: int = 3) -> np.ndarray:
    if values.size == 0:
        return values
    if window <= 1:
        return values
    kernel = np.ones(window, dtype=float) / window
    pad = window // 2
    padded = np.pad(values, (pad, pad), mode="edge")
    return np.convolve(padded, kernel, mode="valid")


def _bar_feature_vectors(bars: List[Dict[str, Any]], segments: List[Dict[str, Any]]) -> np.ndarray:
    features = []
    for i, bar in enumerate(bars):
        start = bar["start"]
        end = start + bar["duration"]
        overlaps = [
            seg for seg in segments
            if seg["start"] < end and (seg["start"] + seg["duration"]) > start
        ]
        if not overlaps:
            features.append(np.zeros(25, dtype=float))
            continue
        pitches = np.mean([seg["pitches"] for seg in overlaps], axis=0)
        timbre = np.mean([seg["timbre"] for seg in overlaps], axis=0)
        loudness = np.mean(
            [(seg["loudness_start"] + seg["loudness_max"]) * 0.5 for seg in overlaps]
        )
        vec = np.concatenate([pitches, timbre, np.asarray([loudness])], axis=0)
        features.append(vec.astype(float))
    return np.vstack(features) if features else np.zeros((0, 25), dtype=float)


def _sections_from_bars(
    bars: List[Dict[str, Any]],
    segments: List[Dict[str, Any]],
    duration: float,
) -> List[Dict[str, Any]]:
    if len(bars) <= 1:
        return _make_quanta([0.0], duration, confidence=[1.0])
    bar_vecs = _bar_feature_vectors(bars, segments)
    if bar_vecs.size == 0:
        return _make_quanta([0.0], duration, confidence=[1.0])
    z = _zscore(bar_vecs)
    diffs = np.linalg.norm(np.diff(z, axis=0), axis=1)
    smooth = _smooth(diffs, window=3)

    min_gap = 8
    candidates = []
    for i in range(1, len(smooth) - 1):
        if smooth[i] > smooth[i - 1] and smooth[i] >= smooth[i + 1]:
            candidates.append(i)
    candidates.sort(key=lambda idx: smooth[idx], reverse=True)

    selected = []
    for idx in candidates:
        bar_index = idx + 1
        if all(abs(bar_index - s) >= min_gap for s in selected):
            selected.append(bar_index)
    selected.sort()

    max_sections = 12
    max_boundaries = max_sections - 1
    if len(selected) > max_boundaries:
        selected = sorted(selected, key=lambda idx: smooth[idx - 1], reverse=True)[:max_boundaries]
        selected.sort()

    section_starts = [bars[0]["start"]] + [bars[i]["start"] for i in selected]
    section_confidence = []
    bar_index = 0
    for i, start in enumerate(section_starts):
        end = section_starts[i + 1] if i + 1 < len(section_starts) else duration
        confidences = []
        while bar_index < len(bars) and bars[bar_index]["start"] < end:
            if bars[bar_index]["start"] >= start:
                confidences.append(float(bars[bar_index].get("confidence", 1.0)))
            bar_index += 1
        if confidences:
            section_confidence.append(float(np.mean(confidences)))
        else:
            section_confidence.append(1.0)
    return _make_quanta(section_starts, duration, confidence=section_confidence)


def normalize_bpm_multiplier(value: float) -> float:
    """Validate and normalize a BPM multiplier into one of the supported presets (0.5, 1.0, 2.0)."""
    try:
        numeric = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid bpm_multiplier: {value!r}") from exc
    if not math.isfinite(numeric):
        raise ValueError(f"Invalid bpm_multiplier: {value!r}")
    for preset in VALID_BPM_MULTIPLIERS:
        if math.isclose(numeric, preset, rel_tol=0.0, abs_tol=1e-6):
            return preset
    raise ValueError(f"bpm_multiplier must be one of {VALID_BPM_MULTIPLIERS}, got {value!r}")


def normalize_forced_bpm(value: Optional[float]) -> Optional[float]:
    """Validate and round an optional forced steady BPM within [MIN_FORCED_BPM, MAX_FORCED_BPM]."""
    if value is None:
        return None
    if isinstance(value, bool):
        raise ValueError(f"Invalid forced_bpm: {value!r}")
    try:
        numeric = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid forced_bpm: {value!r}") from exc
    if not math.isfinite(numeric) or numeric < MIN_FORCED_BPM or numeric > MAX_FORCED_BPM:
        raise ValueError(
            f"forced_bpm must be between {MIN_FORCED_BPM} and {MAX_FORCED_BPM}, got {value!r}"
        )
    return round(numeric, 3)


def _is_interval_consistent_with_period(dt: float, period: float, tol: float = 0.08) -> bool:
    """Check whether an inter-beat interval matches 1x, 2x, or 0.5x the target beat period."""
    if dt <= 0.0 or period <= 0.0:
        return False
    return any(abs(dt - target) / target <= tol for target in (period, 2.0 * period, 0.5 * period))


def _resolve_beats_per_bar(beat_numbers: List[int], default: int = 4) -> int:
    """Infer the dominant bar length (beats per bar) from extracted 1-based beat numbers."""
    bar_lengths: List[int] = []
    current_bar_max = 0
    for raw_num in beat_numbers:
        num = int(raw_num)
        if num <= 1 and current_bar_max > 0:
            bar_lengths.append(current_bar_max)
            current_bar_max = num
        else:
            current_bar_max = max(current_bar_max, num)
    if current_bar_max > 0:
        bar_lengths.append(current_bar_max)

    valid_lengths = [length for length in bar_lengths if 2 <= length <= 16]
    if not valid_lengths:
        return default
    counts: Dict[int, int] = {}
    for length in valid_lengths:
        counts[length] = counts.get(length, 0) + 1
    # Prefer the most frequent bar length; break ties toward default meter, then larger meters.
    return max(counts.items(), key=lambda item: (item[1], item[0] == default, item[0]))[0]


def _resolve_steady_beats_per_bar(
    beat_numbers: List[int],
    in_tempo_mask: List[bool],
    default: int = 4,
) -> int:
    """Infer bar length preferentially from complete bars whose beats match the forced tempo."""
    bars: List[Tuple[int, bool]] = []
    current_bar_max = 0
    current_bar_in_tempo = True
    for i, raw_num in enumerate(beat_numbers):
        num = int(raw_num)
        in_tempo = in_tempo_mask[i] if i < len(in_tempo_mask) else False
        if num <= 1 and current_bar_max > 0:
            bars.append((current_bar_max, current_bar_in_tempo))
            current_bar_max = num
            current_bar_in_tempo = in_tempo
        else:
            current_bar_max = max(current_bar_max, num)
            current_bar_in_tempo = current_bar_in_tempo and in_tempo
    if current_bar_max > 0:
        bars.append((current_bar_max, current_bar_in_tempo))

    steady_lengths = [
        length for length, all_in_tempo in bars if all_in_tempo and 2 <= length <= 16
    ]
    if len(steady_lengths) >= 2:
        counts: Dict[int, int] = {}
        for length in steady_lengths:
            counts[length] = counts.get(length, 0) + 1
        return max(counts.items(), key=lambda item: (item[1], item[0]))[0]

    return _resolve_beats_per_bar(beat_numbers, default=default)


def _normalize_beats_to_target_harmonic(
    beat_times: List[float],
    beat_numbers: List[int],
    beat_confidences: List[float],
    duration: float,
    target_period: float,
    default_beats_per_bar: int = 4,
    tol: float = 0.08,
) -> Tuple[List[float], List[int], List[float]]:
    """Rescale beat extraction to 1x when madmom tracked predominantly at 0.5x or 2x the target period."""
    if len(beat_times) < 2 or target_period <= 0.0:
        return list(beat_times), list(beat_numbers), list(beat_confidences)

    count_1x = 0
    count_half = 0
    count_double = 0
    for i in range(len(beat_times) - 1):
        dt = beat_times[i + 1] - beat_times[i]
        if dt <= 0.0:
            continue
        if abs(dt - target_period) / target_period <= tol:
            count_1x += 1
        elif abs(dt - 2.0 * target_period) / (2.0 * target_period) <= tol:
            count_half += 1
        elif abs(dt - 0.5 * target_period) / (0.5 * target_period) <= tol:
            count_double += 1

    if count_half > count_1x and count_half >= 3:
        return scale_beat_grid(
            beat_times,
            beat_numbers,
            beat_confidences,
            duration,
            2.0,
            default_beats_per_bar=default_beats_per_bar,
        )
    if count_double > count_1x and count_double >= 3:
        return scale_beat_grid(
            beat_times,
            beat_numbers,
            beat_confidences,
            duration,
            0.5,
            default_beats_per_bar=default_beats_per_bar,
        )
    return list(beat_times), list(beat_numbers), list(beat_confidences)


def _expand_local_halftime_runs(
    beat_times: List[float],
    beat_numbers: List[int],
    beat_confidences: List[float],
    target_period: float,
    default_beats_per_bar: int = 4,
    tol: float = 0.08,
    min_run_intervals: int = 4,
) -> Tuple[List[float], List[int], List[float]]:
    """Subdivide local half-time (2x period) sections in place so real beats remain anchors."""
    n = len(beat_times)
    if n < min_run_intervals + 1 or target_period <= 0.0:
        return list(beat_times), list(beat_numbers), list(beat_confidences)

    half_period = 2.0 * target_period
    half_runs: List[Tuple[int, int]] = []
    run_start: Optional[int] = None
    for i in range(n - 1):
        dt = beat_times[i + 1] - beat_times[i]
        if dt > 0.0 and abs(dt - half_period) / half_period <= tol:
            if run_start is None:
                run_start = i
        elif run_start is not None:
            if (i - run_start) >= min_run_intervals:
                half_runs.append((run_start, i))
            run_start = None
    if run_start is not None and ((n - 1) - run_start) >= min_run_intervals:
        half_runs.append((run_start, n - 1))

    if not half_runs:
        return list(beat_times), list(beat_numbers), list(beat_confidences)

    subdivide_indices = set()
    for start_idx, end_idx in half_runs:
        for idx in range(start_idx, end_idx):
            subdivide_indices.add(idx)

    bar_len = _resolve_beats_per_bar(beat_numbers, default=default_beats_per_bar)
    out_times: List[float] = []
    out_numbers: List[int] = []
    out_confidences: List[float] = []
    for i in range(n):
        t = float(beat_times[i])
        num = int(beat_numbers[i]) if i < len(beat_numbers) else ((i % bar_len) + 1)
        conf = float(beat_confidences[i]) if i < len(beat_confidences) else 1.0
        out_times.append(t)
        out_numbers.append(num)
        out_confidences.append(conf)
        if i in subdivide_indices and i + 1 < n:
            mid = 0.5 * (t + float(beat_times[i + 1]))
            out_times.append(mid)
            # Mark inserted subdivision midpoint as a non-downbeat beat to preserve bar anchors.
            out_numbers.append(2 if num == 1 else ((num % bar_len) + 1))
            out_confidences.append(conf * 0.8)

    return out_times, out_numbers, out_confidences


def _extract_in_tempo_runs(
    beat_times: List[float],
    period: float,
    max_abs_err: float,
) -> List[Tuple[int, int]]:
    """Group contiguous beat intervals matching `period` within `max_abs_err` into inclusive index runs."""
    runs: List[Tuple[int, int]] = []
    run_start: Optional[int] = None
    for i in range(len(beat_times) - 1):
        dt = beat_times[i + 1] - beat_times[i]
        if dt > 0.0 and abs(dt - period) <= max_abs_err:
            if run_start is None:
                run_start = i
        elif run_start is not None:
            runs.append((run_start, i))
            run_start = None
    if run_start is not None:
        runs.append((run_start, len(beat_times) - 1))
    return runs


def _choose_gap_beat_count(
    gap: float,
    period: float,
    bar_len: int,
    left_num: Optional[int],
    right_num: Optional[int],
) -> int:
    """Choose the integer beat count spanning a breakdown gap, breaking near-ties using bar phase."""
    raw_m = gap / period
    nearest = max(1, int(round(raw_m)))
    if bar_len >= 2 and left_num is not None and right_num is not None:
        expected_mod = (right_num - left_num) % bar_len
        if nearest % bar_len != expected_mod:
            floor_m = max(1, int(math.floor(raw_m)))
            ceil_m = max(1, int(math.ceil(raw_m)))
            candidates = sorted(
                {floor_m, ceil_m},
                key=lambda cand: abs(raw_m - cand),
            )
            for cand in candidates:
                if (
                    cand % bar_len == expected_mod
                    and abs(raw_m - cand) <= 0.65
                    and abs((gap / cand) - period) / period <= 0.12
                ):
                    return cand
    return nearest


def _build_rigid_phase_locked_grid(
    beat_times: List[float],
    beat_numbers: List[int],
    beat_confidences: List[float],
    duration: float,
    period: float,
    default_beats_per_bar: int = 4,
) -> Tuple[List[float], List[int], List[float]]:
    """Fallback rigid constant-period grid aligned via circular KDE when no in-tempo runs exist."""
    n_beats = len(beat_times)
    in_tempo_mask: List[bool] = []
    for i in range(n_beats):
        prev_ok = i > 0 and _is_interval_consistent_with_period(
            beat_times[i] - beat_times[i - 1], period
        )
        next_ok = i + 1 < n_beats and _is_interval_consistent_with_period(
            beat_times[i + 1] - beat_times[i], period
        )
        in_tempo_mask.append(prev_ok or next_ok)

    in_tempo_indices = [i for i, ok in enumerate(in_tempo_mask) if ok]
    voting_indices = in_tempo_indices if len(in_tempo_indices) >= 3 else list(range(n_beats))

    # Weight votes by beat confidence with a gentle boost for downbeats to resolve double-time ties.
    sample_times = np.array([float(beat_times[i]) for i in voting_indices], dtype=float)
    sample_weights = np.array(
        [
            max(float(beat_confidences[i]) if i < len(beat_confidences) else 1.0, 0.05)
            * (1.5 if (i < len(beat_numbers) and int(beat_numbers[i]) == 1) else 1.0)
            for i in voting_indices
        ],
        dtype=float,
    )

    phases = np.mod(sample_times, period)
    candidates = np.linspace(0.0, period, 200, endpoint=False)
    sigma = 0.05 * period
    raw_diff = np.abs(phases[:, None] - candidates[None, :])
    circ_diff = np.minimum(raw_diff, period - raw_diff)
    kernel_scores = (sample_weights[:, None] * np.exp(-0.5 * (circ_diff / sigma) ** 2)).sum(axis=0)
    coarse_phi = float(candidates[int(np.argmax(kernel_scores))])

    # Refine coarse phase using a weighted circular mean of nearby beats.
    deltas = ((phases - coarse_phi + 0.5 * period) % period) - 0.5 * period
    near_mask = np.abs(deltas) <= 0.15 * period
    if np.any(near_mask):
        near_weights = sample_weights[near_mask]
        weight_sum = float(near_weights.sum())
        if weight_sum > 0.0:
            phi = float((coarse_phi + float((near_weights * deltas[near_mask]).sum()) / weight_sum) % period)
        else:
            phi = coarse_phi
    else:
        phi = coarse_phi

    if phi < 1e-6 or (period - phi) < 1e-6:
        phi = 0.0

    grid_times: List[float] = []
    k = 0
    while phi + k * period < duration - 1e-4:
        grid_times.append(float(phi + k * period))
        k += 1
    if not grid_times:
        grid_times = [0.0]

    bar_len = _resolve_steady_beats_per_bar(beat_numbers, in_tempo_mask, default=default_beats_per_bar)

    # Vote on the bar downbeat slot modulo bar_len using in-tempo downbeats.
    slot_scores = np.zeros(bar_len, dtype=float)
    downbeat_sigma = 0.08 * period
    for i in voting_indices:
        num = int(beat_numbers[i]) if i < len(beat_numbers) else 0
        if num != 1:
            continue
        t = float(beat_times[i])
        nearest_k = int(round((t - phi) / period))
        err = abs(t - (phi + nearest_k * period))
        if err <= 0.25 * period:
            conf = max(float(beat_confidences[i]) if i < len(beat_confidences) else 1.0, 0.05)
            slot_scores[nearest_k % bar_len] += conf * math.exp(-0.5 * (err / downbeat_sigma) ** 2)

    if float(slot_scores.max()) > 0.0:
        downbeat_slot = int(np.argmax(slot_scores))
    else:
        fallback_idx = next(
            (idx for idx, num in enumerate(beat_numbers) if int(num) == 1),
            0,
        )
        downbeat_slot = int(round((float(beat_times[fallback_idx]) - phi) / period)) % bar_len

    grid_numbers = [((idx - downbeat_slot) % bar_len) + 1 for idx in range(len(grid_times))]

    # Map extracted beat confidences to matching grid positions; default unaligned beats to 0.5.
    sorted_pairs = sorted(
        zip(
            beat_times,
            (
                float(beat_confidences[i]) if i < len(beat_confidences) else 1.0
                for i in range(n_beats)
            ),
        ),
        key=lambda pair: pair[0],
    )
    ext_times = np.array([float(pair[0]) for pair in sorted_pairs], dtype=float)
    ext_confs = [float(pair[1]) for pair in sorted_pairs]

    grid_confidences: List[float] = []
    for t_grid in grid_times:
        pos = int(np.searchsorted(ext_times, t_grid, side="left"))
        best_err = float("inf")
        best_conf = 0.5
        for cand in (pos - 1, pos):
            if 0 <= cand < len(ext_times):
                err = abs(float(ext_times[cand]) - t_grid)
                if err < best_err:
                    best_err = err
                    best_conf = ext_confs[cand]
        grid_confidences.append(best_conf if best_err <= 0.25 * period else 0.5)

    return grid_times, grid_numbers, grid_confidences


def _resolve_local_bar_lengths(
    beat_numbers: List[int],
    default_bar_len: int,
) -> List[int]:
    """Compute each beat's owning bar length (2..16), preserving truncated edges."""
    n = len(beat_numbers)
    if n == 0:
        return []

    bar_spans: List[Tuple[int, int]] = []
    start = 0
    for i in range(1, n):
        if int(beat_numbers[i]) <= 1:
            bar_spans.append((start, i))
            start = i
    bar_spans.append((start, n))

    resolved_span_lens: List[int] = []
    for idx, (b_start, b_end) in enumerate(bar_spans):
        length = b_end - b_start
        # Pickup bar at track start (does not start on beat 1).
        if idx == 0 and int(beat_numbers[b_start]) > 1:
            resolved_span_lens.append(default_bar_len)
            continue
        # Truncated trailing bar at track end shorter than the preceding bar.
        if (
            idx == len(bar_spans) - 1
            and idx > 0
            and length < resolved_span_lens[-1]
        ):
            resolved_span_lens.append(resolved_span_lens[-1])
            continue
        if 2 <= length <= 16:
            resolved_span_lens.append(length)
        else:
            resolved_span_lens.append(default_bar_len)

    # Backfill leading pickup bar from the first complete bar when available.
    if len(bar_spans) >= 2 and int(beat_numbers[0]) > 1:
        resolved_span_lens[0] = resolved_span_lens[1]

    out = [default_bar_len] * n
    for (b_start, b_end), span_len in zip(bar_spans, resolved_span_lens):
        for j in range(b_start, b_end):
            out[j] = span_len
    return out


def _detect_already_scaled_run_indices(
    beat_times: List[float],
    median_dt: float,
    target_ratio: float,
    tol: float = 0.15,
    min_run_intervals: int = 4,
) -> set[int]:
    """Identify beat indices inside contiguous runs already running at `target_ratio * median_dt`."""
    n = len(beat_times)
    if n < min_run_intervals + 2 or median_dt <= 0.0:
        return set()

    # Require a substantial baseline at the primary median tempo so steady tracks are never skipped.
    baseline_count = sum(
        1
        for i in range(n - 1)
        if beat_times[i + 1] > beat_times[i]
        and abs((beat_times[i + 1] - beat_times[i]) - median_dt) / median_dt <= tol
    )
    if baseline_count < min_run_intervals:
        return set()

    target_dt = median_dt * target_ratio
    matched_runs: List[Tuple[int, int]] = []
    run_start: Optional[int] = None
    for i in range(n - 1):
        dt = beat_times[i + 1] - beat_times[i]
        if dt > 0.0 and abs(dt - target_dt) / target_dt <= tol:
            if run_start is None:
                run_start = i
        elif run_start is not None:
            if (i - run_start) >= min_run_intervals:
                matched_runs.append((run_start, i))
            run_start = None
    if run_start is not None and ((n - 1) - run_start) >= min_run_intervals:
        matched_runs.append((run_start, n - 1))

    skip_indices: set[int] = set()
    for start_idx, end_idx in matched_runs:
        for idx in range(start_idx, end_idx):
            skip_indices.add(idx)
        # Include the final beat of the track when the already-scaled run reaches track end.
        if end_idx == n - 1:
            skip_indices.add(end_idx)
    return skip_indices


def _preserve_mixed_meter_numbers(
    stitched_source_nums: List[Optional[int]],
    default_bar_len: int,
) -> Optional[List[int]]:
    """Preserve genuine multi-meter beat numbering on trusted anchor runs when >=2 meters recur."""
    n = len(stitched_source_nums)
    if n == 0:
        return None

    # Count complete bars inside contiguous trusted anchor segments (no interpolated None gaps).
    bar_counts: Dict[int, int] = {}
    bar_start_idx: Optional[int] = None
    bar_len_by_pos: Dict[int, int] = {}
    for i, num in enumerate(stitched_source_nums):
        if num is None:
            bar_start_idx = None
            continue
        if num <= 1:
            if bar_start_idx is not None:
                length = i - bar_start_idx
                if 2 <= length <= 16:
                    bar_counts[length] = bar_counts.get(length, 0) + 1
                    for j in range(bar_start_idx, i):
                        bar_len_by_pos[j] = length
            bar_start_idx = i

    recurring_meters = [length for length, cnt in bar_counts.items() if cnt >= 2]
    if len(recurring_meters) < 2:
        return None

    # Find first and last trusted anchor positions and their surrounding bar lengths.
    first_anchor = next((i for i, num in enumerate(stitched_source_nums) if num is not None), None)
    last_anchor = next(
        (i for i in range(n - 1, -1, -1) if stitched_source_nums[i] is not None),
        None,
    )
    if first_anchor is None or last_anchor is None:
        return None

    out: List[int] = [1] * n
    for i, num in enumerate(stitched_source_nums):
        if num is not None:
            out[i] = max(1, int(num))

    # Extrapolate intro beats backward using the first complete trusted bar's length.
    first_bar_len = next(
        (bar_len_by_pos[k] for k in range(first_anchor, n) if k in bar_len_by_pos),
        default_bar_len,
    )
    if first_anchor > 0:
        anchor_num = out[first_anchor]
        for i in range(first_anchor - 1, -1, -1):
            dist = first_anchor - i
            out[i] = (((anchor_num - 1) - dist) % first_bar_len) + 1

    # Fill interior interpolated gaps and outro beats forward using local bar length.
    current_bar_len = first_bar_len
    for i in range(first_anchor, n):
        if i in bar_len_by_pos:
            current_bar_len = bar_len_by_pos[i]
        if stitched_source_nums[i] is None:
            prev_num = out[i - 1] if i > 0 else 0
            out[i] = (prev_num % current_bar_len) + 1

    return out


def force_steady_beat_grid(
    beat_times: List[float],
    beat_numbers: List[int],
    beat_confidences: List[float],
    duration: float,
    forced_bpm: float,
    default_beats_per_bar: int = 4,
) -> Tuple[List[float], List[int], List[float]]:
    """Anchor a steady-tempo beat grid to in-tempo extracted runs and bridge breakdowns cleanly."""
    bpm = normalize_forced_bpm(forced_bpm)
    if bpm is None:
        raise ValueError("forced_bpm cannot be None")
    target_period = 60.0 / bpm

    if duration <= 0.0:
        return [], [], []

    # Synthesize a plain grid from t=0 when beat extraction returned no beats.
    if not beat_times:
        grid_times: List[float] = []
        k = 0
        while k * target_period < duration - 1e-4:
            grid_times.append(float(k * target_period))
            k += 1
        if not grid_times:
            grid_times = [0.0]
        grid_numbers = [(idx % default_beats_per_bar) + 1 for idx in range(len(grid_times))]
        grid_confidences = [0.5] * len(grid_times)
        return grid_times, grid_numbers, grid_confidences

    # Normalize half-time or double-time extractions to 1x relative to target_period,
    # then subdivide any remaining local half-time sections so they stay anchored.
    work_times, work_numbers, work_confidences = _normalize_beats_to_target_harmonic(
        beat_times,
        beat_numbers,
        beat_confidences,
        duration,
        target_period,
        default_beats_per_bar=default_beats_per_bar,
    )
    work_times, work_numbers, work_confidences = _expand_local_halftime_runs(
        work_times,
        work_numbers,
        work_confidences,
        target_period,
        default_beats_per_bar=default_beats_per_bar,
    )
    if not work_times:
        return _build_rigid_phase_locked_grid(
            beat_times,
            beat_numbers,
            beat_confidences,
            duration,
            target_period,
            default_beats_per_bar=default_beats_per_bar,
        )

    # Pass 1: fit the audio's actual period near target_period using mean of inlier
    # intervals to avoid discrete 50 fps (20 ms) frame-quantization bias.
    coarse_dts = [
        work_times[i + 1] - work_times[i]
        for i in range(len(work_times) - 1)
        if work_times[i + 1] > work_times[i]
        and abs((work_times[i + 1] - work_times[i]) - target_period) / target_period <= 0.08
    ]
    if len(coarse_dts) < 3:
        return _build_rigid_phase_locked_grid(
            work_times,
            work_numbers,
            work_confidences,
            duration,
            target_period,
            default_beats_per_bar=default_beats_per_bar,
        )
    fitted_period = float(np.mean(coarse_dts))

    # Pass 2: isolate contiguous trusted anchor runs around fitted_period.
    tol_sec = min(0.10 * fitted_period, max(0.06 * fitted_period, 0.025))
    all_runs = _extract_in_tempo_runs(work_times, fitted_period, tol_sec)
    runs: List[Tuple[int, int]] = []
    for min_run_len in (8, 4, 2):
        candidate_runs = [run for run in all_runs if (run[1] - run[0] + 1) >= min_run_len]
        if candidate_runs:
            runs = candidate_runs
            break

    if not runs:
        return _build_rigid_phase_locked_grid(
            work_times,
            work_numbers,
            work_confidences,
            duration,
            target_period,
            default_beats_per_bar=default_beats_per_bar,
        )

    # Refine fitted_period from exact total run spans (sub-millisecond accurate even at 50 fps).
    total_span = sum(
        float(work_times[end_idx]) - float(work_times[start_idx])
        for start_idx, end_idx in runs
    )
    total_steps = sum(end_idx - start_idx for start_idx, end_idx in runs)
    if total_steps > 0 and total_span > 0.0:
        fitted_period = total_span / total_steps

    anchor_mask = [False] * len(work_times)
    for start_idx, end_idx in runs:
        for idx in range(start_idx, end_idx + 1):
            anchor_mask[idx] = True

    bar_len = _resolve_steady_beats_per_bar(work_numbers, anchor_mask, default=default_beats_per_bar)

    stitched_times: List[float] = []
    stitched_confs: List[float] = []
    stitched_source_nums: List[Optional[int]] = []
    anchor_downbeat_votes: List[Tuple[int, float]] = []

    # Extrapolate intro beats backward before the first trusted anchor beat.
    first_anchor_t = float(work_times[runs[0][0]])
    intro_times: List[float] = []
    step = 1
    while True:
        t_intro = first_anchor_t - step * fitted_period
        if t_intro < -1e-6:
            break
        intro_times.append(max(0.0, float(t_intro)))
        step += 1
    for t_intro in reversed(intro_times):
        if t_intro < duration - 1e-4:
            stitched_times.append(t_intro)
            stitched_confs.append(0.5)
            stitched_source_nums.append(None)

    prev_anchor_num: Optional[int] = None
    has_appended_anchor = False
    for start_idx, end_idx in runs:
        if has_appended_anchor:
            while start_idx <= end_idx and (work_times[start_idx] - stitched_times[-1]) < 0.65 * fitted_period:
                start_idx += 1
            if start_idx > end_idx:
                continue

            t_left = stitched_times[-1]
            t_right = float(work_times[start_idx])
            gap = t_right - t_left
            right_num = int(work_numbers[start_idx]) if start_idx < len(work_numbers) else None
            m = _choose_gap_beat_count(gap, fitted_period, bar_len, prev_anchor_num, right_num)
            for sub in range(1, m):
                t_interp = t_left + (gap * sub / m)
                if t_interp < duration - 1e-4:
                    stitched_times.append(float(t_interp))
                    stitched_confs.append(0.5)
                    stitched_source_nums.append(None)

        for idx in range(start_idx, end_idx + 1):
            t_beat = float(work_times[idx])
            if t_beat >= duration - 1e-4:
                break
            conf = max(float(work_confidences[idx]) if idx < len(work_confidences) else 1.0, 0.05)
            grid_idx = len(stitched_times)
            stitched_times.append(t_beat)
            stitched_confs.append(float(work_confidences[idx]) if idx < len(work_confidences) else 1.0)
            src_num = int(work_numbers[idx]) if idx < len(work_numbers) else None
            stitched_source_nums.append(src_num)
            if src_num == 1:
                anchor_downbeat_votes.append((grid_idx, conf))
            prev_anchor_num = src_num
            has_appended_anchor = True

    if not stitched_times:
        return _build_rigid_phase_locked_grid(
            work_times,
            work_numbers,
            work_confidences,
            duration,
            fitted_period,
            default_beats_per_bar=default_beats_per_bar,
        )

    # Extrapolate outro beats forward after the final trusted anchor beat.
    last_anchor_t = stitched_times[-1]
    step = 1
    while True:
        t_outro = last_anchor_t + step * fitted_period
        if t_outro >= duration - 1e-4:
            break
        stitched_times.append(float(t_outro))
        stitched_confs.append(0.5)
        stitched_source_nums.append(None)
        step += 1

    # Preserve genuine multi-meter section changes (e.g. 3/4 + 4/4 + 7/4) when detected
    # consistently across trusted anchor runs; otherwise lock globally to the dominant meter.
    mixed_numbers = _preserve_mixed_meter_numbers(stitched_source_nums, bar_len)
    if mixed_numbers is not None:
        return stitched_times, mixed_numbers, stitched_confs

    # Lock bar downbeat slot globally from trusted anchor downbeats.
    slot_scores = np.zeros(bar_len, dtype=float)
    for grid_idx, weight in anchor_downbeat_votes:
        slot_scores[grid_idx % bar_len] += weight
    downbeat_slot = int(np.argmax(slot_scores)) if float(slot_scores.max()) > 0.0 else 0
    grid_numbers = [((idx - downbeat_slot) % bar_len) + 1 for idx in range(len(stitched_times))]

    return stitched_times, grid_numbers, stitched_confs


def scale_beat_grid(
    beat_times: List[float],
    beat_numbers: List[int],
    beat_confidences: List[float],
    duration: float,
    bpm_multiplier: float,
    default_beats_per_bar: int = 4,
) -> Tuple[List[float], List[int], List[float]]:
    """Transform an extracted beat grid by doubling (2.0) or halving (0.5) its beat tempo."""
    multiplier = normalize_bpm_multiplier(bpm_multiplier)
    if multiplier == 1.0 or not beat_times:
        return list(beat_times), list(beat_numbers), list(beat_confidences)

    bar_len = _resolve_beats_per_bar(beat_numbers, default=default_beats_per_bar)

    if multiplier == 2.0:
        # Estimate a fallback interval for the final beat from the median beat spacing.
        positive_dts = [
            beat_times[i + 1] - beat_times[i]
            for i in range(len(beat_times) - 1)
            if beat_times[i + 1] > beat_times[i]
        ]
        if positive_dts:
            median_dt = float(np.median(positive_dts))
        elif duration > beat_times[-1]:
            median_dt = float(duration - beat_times[-1])
        else:
            median_dt = 0.5

        # Preserve per-bar local lengths when doubling mixed-meter tracks (avoiding
        # 3/4 -> 4/4+2/4 modulo corruption) and avoid double-subdividing sections
        # where the beat tracker already jumped to 2x tempo.
        local_bar_lens = _resolve_local_bar_lengths(beat_numbers, bar_len)
        already_doubled = _detect_already_scaled_run_indices(
            beat_times, median_dt, target_ratio=0.5
        )

        scaled_times: List[float] = []
        scaled_numbers: List[int] = []
        scaled_confidences: List[float] = []

        for i, t in enumerate(beat_times):
            local_len = local_bar_lens[i] if i < len(local_bar_lens) else bar_len
            num = beat_numbers[i] if i < len(beat_numbers) else ((i % local_len) + 1)
            conf = beat_confidences[i] if i < len(beat_confidences) else 1.0
            num_idx = max(0, int(num) - 1)

            if i in already_doubled:
                scaled_times.append(float(t))
                scaled_numbers.append((num_idx % local_len) + 1)
                scaled_confidences.append(float(conf))
                continue

            # Original beat maps to an even slot within its owning bar's doubled grid.
            scaled_times.append(float(t))
            scaled_numbers.append(((num_idx * 2) % local_len) + 1)
            scaled_confidences.append(float(conf))

            dt = (beat_times[i + 1] - t) if i + 1 < len(beat_times) else median_dt
            mid = t + 0.5 * dt
            # Insert the midpoint subdivision when it fits strictly before track end.
            if dt > 1e-4 and mid < duration:
                scaled_times.append(float(mid))
                scaled_numbers.append(((num_idx * 2 + 1) % local_len) + 1)
                scaled_confidences.append(float(conf))

        return scaled_times, scaled_numbers, scaled_confidences

    # Half-time (0.5x): drop alternating beats anchored on the first extracted downbeat.
    if len(beat_times) < 2:
        return list(beat_times), list(beat_numbers), list(beat_confidences)

    anchor_idx = 0
    for idx, num in enumerate(beat_numbers):
        if int(num) == 1:
            anchor_idx = idx
            break

    halved_times: List[float] = []
    halved_numbers: List[int] = []
    halved_confidences: List[float] = []
    for i, t in enumerate(beat_times):
        if (i - anchor_idx) % 2 != 0:
            continue
        kept_pos = (i - anchor_idx) // 2
        new_num = (kept_pos % bar_len) + 1
        conf = beat_confidences[i] if i < len(beat_confidences) else 1.0
        halved_times.append(float(t))
        halved_numbers.append(new_num)
        halved_confidences.append(float(conf))

    return halved_times, halved_numbers, halved_confidences


def _compute_visual_subbeats(
    beats: List[Dict[str, Any]],
    frame_features: Dict[str, np.ndarray],
    subdivisions: int = VISUAL_SUBBEATS_PER_BEAT,
) -> Dict[str, Any]:
    """Sample compact quarter-beat acoustic features from frame-level features for visualizers."""
    times = np.asarray(frame_features["frame_times"], dtype=float)
    mfcc = np.asarray(frame_features["mfcc"], dtype=float)
    hpcp_all = np.asarray(frame_features["hpcp"], dtype=float)
    rms_all = np.asarray(frame_features["rms_db"], dtype=float)
    n_frames = int(times.size)

    # Ensure MFCC has at least 5 columns so timbre indices 0..3 (mfcc cols 1..4) always exist.
    if mfcc.ndim == 2 and mfcc.shape[1] < 5:
        mfcc = np.pad(mfcc, ((0, 0), (0, 5 - mfcc.shape[1])), mode="constant")

    items: List[Dict[str, Any]] = []
    for beat in beats:
        beat_start = float(beat["start"])
        beat_duration = max(0.0, float(beat["duration"]))
        for s in range(subdivisions):
            sub_start = beat_start + (beat_duration * s) / subdivisions
            sub_end = beat_start + (beat_duration * (s + 1)) / subdivisions

            if n_frames == 0:
                items.append(
                    {
                        "loudness_start": 0.0,
                        "loudness_max": 0.0,
                        "pitches": [0.0] * 12,
                        "timbre": [0.0, 0.0, 0.0, 0.0],
                    }
                )
                continue

            left = int(np.searchsorted(times, sub_start, side="left"))
            right = int(np.searchsorted(times, sub_end, side="left"))
            if right <= left:
                # Linearly interpolate between the two bracketing analysis frames when the
                # sub-beat window is narrower than a hop (common at 32x/64x) so trajectories stay smooth.
                mid = 0.5 * (sub_start + sub_end)
                pos = int(np.searchsorted(times, mid, side="left"))
                if pos <= 0:
                    idx0 = idx1 = 0
                    alpha = 0.0
                elif pos >= n_frames:
                    idx0 = idx1 = n_frames - 1
                    alpha = 0.0
                else:
                    idx0 = pos - 1
                    idx1 = pos
                    span = float(times[idx1] - times[idx0])
                    alpha = max(0.0, min(1.0, (mid - float(times[idx0])) / span)) if span > 1e-9 else 0.0

                timbre_vec = (1.0 - alpha) * mfcc[idx0, 1:5] + alpha * mfcc[idx1, 1:5]
                hpcp_interp = (1.0 - alpha) * hpcp_all[idx0] + alpha * hpcp_all[idx1]
                if hpcp_interp.size < 12:
                    hpcp_interp = np.pad(hpcp_interp, (0, 12 - hpcp_interp.size), mode="constant")
                else:
                    hpcp_interp = hpcp_interp[:12]
                max_hpcp = float(np.max(hpcp_interp))
                pitches_vec = (hpcp_interp / max_hpcp) if max_hpcp > 0.0 else np.zeros(12, dtype=float)
                loud_val = float((1.0 - alpha) * rms_all[idx0] + alpha * rms_all[idx1])
                items.append(
                    {
                        "loudness_start": _round_value(loud_val, 2),
                        "loudness_max": _round_value(loud_val, 2),
                        "pitches": [_round_value(float(v), 3) for v in pitches_vec],
                        "timbre": [_round_value(float(v), 2) for v in timbre_vec],
                    }
                )
                continue

            mfcc_frames = mfcc[left:right]
            hpcp_frames = hpcp_all[left:right]
            rms_seq = rms_all[left:right]
            if mfcc_frames.ndim == 1:
                mfcc_frames = mfcc_frames[None, :]
            if hpcp_frames.ndim == 1:
                hpcp_frames = hpcp_frames[None, :]

            # Energy-weight MFCC frames to mirror segment timbre extraction while keeping 4 coefficients.
            weights = np.power(10.0, rms_seq / 20.0)
            if weights.size > 0:
                p10 = np.percentile(weights, 10)
                p90 = np.percentile(weights, 90)
                weights = np.clip(weights, p10, p90)
                wsum = float(weights.sum())
            else:
                wsum = 0.0
            if wsum > 0.0:
                timbre_vec = (weights[:, None] * mfcc_frames[:, 1:5]).sum(axis=0) / wsum
            else:
                timbre_vec = np.mean(mfcc_frames[:, 1:5], axis=0)

            hpcp_mean = np.mean(hpcp_frames, axis=0)
            if hpcp_mean.size < 12:
                hpcp_mean = np.pad(hpcp_mean, (0, 12 - hpcp_mean.size), mode="constant")
            else:
                hpcp_mean = hpcp_mean[:12]
            max_hpcp = float(np.max(hpcp_mean))
            pitches_vec = (hpcp_mean / max_hpcp) if max_hpcp > 0.0 else np.zeros(12, dtype=float)

            loud_start = float(rms_seq[0]) if rms_seq.size > 0 else 0.0
            loud_max = float(rms_seq.max()) if rms_seq.size > 0 else 0.0

            items.append(
                {
                    "loudness_start": _round_value(loud_start, 2),
                    "loudness_max": _round_value(loud_max, 2),
                    "pitches": [_round_value(float(v), 3) for v in pitches_vec],
                    "timbre": [_round_value(float(v), 2) for v in timbre_vec],
                }
            )

    return {
        "subdivisions": int(subdivisions),
        "items": items,
    }


def normalize_visual_subdivisions(value: Any) -> int:
    """Validate and normalize requested visual sub-beat density into 1, 2, 4, 8, 16, 32, 64, or 128."""
    if value is None:
        return 1
    if isinstance(value, bool):
        raise ValueError(f"Invalid visual_subdivisions: {value!r}")
    try:
        numeric = int(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid visual_subdivisions: {value!r}") from exc
    if numeric not in VALID_VISUAL_SUBDIVISIONS:
        raise ValueError(
            f"visual_subdivisions must be one of {VALID_VISUAL_SUBDIVISIONS}, got {value!r}"
        )
    return numeric


def analyze_audio(
    audio_path: str,
    progress_cb: Optional[Callable[[int, str], None]] = None,
    bpm_multiplier: float = 1.0,
    forced_bpm: Optional[float] = None,
    visual_subdivisions: int = 1,
) -> Dict[str, Any]:
    """Decode audio, extract beats/features/segments, and return Spotify-style analysis JSON."""
    multiplier = normalize_bpm_multiplier(bpm_multiplier)
    steady_bpm = normalize_forced_bpm(forced_bpm)
    subdivisions = normalize_visual_subdivisions(visual_subdivisions)
    if steady_bpm is not None and multiplier != 1.0:
        raise ValueError("Cannot combine non-1x bpm_multiplier with forced_bpm")
    last_reported = -1

    def report(percent: float, stage: str) -> None:
        nonlocal last_reported
        if not progress_cb:
            return
        pct = int(round(percent))
        pct = max(0, min(100, pct))
        if pct <= last_reported:
            return
        last_reported = pct
        progress_cb(pct, stage)

    config = AnalysisConfig()

    report(0, "decode")
    audio, sample_rate = decode_audio(audio_path, sample_rate=config.features.sample_rate)
    duration = len(audio) / sample_rate if sample_rate else 0.0

    report(10, "beats")
    def beat_progress(percent: int, stage: str, _message: str) -> None:
        clamped = max(0, min(100, int(percent)))
        mapped = 10 + int((clamped / 100.0) * 75.0)
        stage_name = f"beats.{stage}" if stage else "beats"
        report(mapped, stage_name)

    extract_kwargs: Dict[str, Any] = {
        "progress_cb": beat_progress if progress_cb else None,
    }
    if steady_bpm is not None:
        extract_kwargs["forced_bpm"] = steady_bpm
    beat_times, beat_numbers, beat_confidences = extract_beats(
        audio,
        sample_rate,
        **extract_kwargs,
    )
    report(85, "beats")
    if not beat_times and steady_bpm is None:
        raise NoBeatsDetectedError(NO_BEATS_DETECTED_MESSAGE)

    if steady_bpm is not None:
        beat_times, beat_numbers, beat_confidences = force_steady_beat_grid(
            beat_times,
            beat_numbers,
            beat_confidences,
            duration,
            steady_bpm,
            default_beats_per_bar=config.time_signature,
        )
    elif multiplier != 1.0:
        beat_times, beat_numbers, beat_confidences = scale_beat_grid(
            beat_times,
            beat_numbers,
            beat_confidences,
            duration,
            multiplier,
            default_beats_per_bar=config.time_signature,
        )

    frame_features = compute_frame_features(
        audio,
        config.features,
        progress_cb=(lambda fraction: report(85 + 9 * fraction, "features")) if progress_cb else None,
    )
    novelty = compute_novelty(
        frame_features["mfcc"],
        frame_features["hpcp"],
        frame_features["rms_db"],
    )

    seg_config = config.segmentation
    seg_scale = min(3.0, max(1.0, steady_bpm / 120.0)) if steady_bpm is not None else multiplier
    if seg_scale > 1.0:
        # Loosen duration/count caps and tighten snap tolerance so novelty peaks align to dense beats.
        seg_config = replace(
            seg_config,
            min_segment_duration=max(0.12, seg_config.min_segment_duration / seg_scale),
            max_segments_per_second=seg_config.max_segments_per_second * seg_scale,
            beat_snap_tolerance=seg_config.beat_snap_tolerance / seg_scale,
        )

    boundaries = segment_from_novelty(
        frame_features["frame_times"],
        novelty,
        beat_times,
        seg_config,
        duration,
    )
    if len(boundaries) < 2:
        boundaries = [0.0, float(duration)]

    report(95, "building")
    segments = []
    total_segments = max(len(boundaries) - 1, 1)
    for i in range(total_segments):
        start = boundaries[i]
        end = boundaries[i + 1]
        times = frame_features["frame_times"]
        idx = np.nonzero((times >= start) & (times < end))[0]
        if len(idx) == 0:
            if times.size == 0:
                hpcp_dim = frame_features["hpcp"].shape[1] if frame_features["hpcp"].ndim == 2 else 12
                hpcp = np.zeros(hpcp_dim, dtype=float)
                rms_seq = np.asarray([0.0], dtype=float)
                seg_times = np.asarray([start], dtype=float)
            else:
                candidate = np.searchsorted(times, start, side="left")
                candidate = min(max(int(candidate), 0), len(times) - 1)
                idx = np.array([candidate])
        if len(idx) > 0:
            mfcc_frames = frame_features["mfcc"][idx]
            hpcp_frames = frame_features["hpcp"][idx]
            rms_seq = np.asarray(frame_features["rms_db"][idx], dtype=float)
            seg_times = times[idx]
            if mfcc_frames.ndim == 1:
                mfcc_frames = mfcc_frames[None, :]
            if hpcp_frames.ndim == 1:
                hpcp_frames = hpcp_frames[None, :]
            mfcc_dim = mfcc_frames.shape[1]
            if mfcc_dim < 13:
                mfcc_frames = np.pad(mfcc_frames, ((0, 0), (0, 13 - mfcc_dim)), mode="constant")
            weights = np.power(10.0, rms_seq / 20.0)
            if weights.size > 0:
                p10 = np.percentile(weights, 10)
                p90 = np.percentile(weights, 90)
                weights = np.clip(weights, p10, p90)
                wsum = float(weights.sum())
            else:
                wsum = 0.0
            if wsum > 0.0:
                # Energy-weighted MFCC mean to reduce low-energy frame bias
                timbre = (weights[:, None] * mfcc_frames[:, 1:13]).sum(axis=0) / wsum
            else:
                mfcc_mean = np.mean(mfcc_frames, axis=0)
                timbre = mfcc_mean[1:13]
            hpcp = np.mean(hpcp_frames, axis=0)
        if len(idx) == 0 and times.size == 0:
            timbre = np.zeros(12, dtype=float)
        if hpcp.size == 0:
            pitches = np.zeros(12, dtype=float)
        else:
            max_val = float(np.max(hpcp)) if np.max(hpcp) > 0 else 1.0
            pitches = hpcp / max_val
        rms_seq = np.asarray(rms_seq, dtype=float)
        loudness_start = float(rms_seq[0]) if rms_seq.size > 0 else 0.0
        loudness_max = float(rms_seq.max()) if rms_seq.size > 0 else 0.0
        if rms_seq.size > 0:
            max_idx = int(rms_seq.argmax())
            loudness_max_time = float(seg_times[max_idx] - start)
        else:
            loudness_max_time = 0.0
        confidence = _segment_confidence(novelty, frame_features["frame_times"], start)

        segment = {
            "start": float(start),
            "duration": float(max(0.0, end - start)),
            "confidence": float(confidence),
            "loudness_start": loudness_start,
            "loudness_max": loudness_max,
            "loudness_max_time": loudness_max_time,
            "pitches": pitches.tolist(),
            "timbre": timbre.astype(float).tolist(),
        }
        segments.append(segment)

    beats = _make_quanta(beat_times, duration, confidence=beat_confidences)

    # Bars based on downbeat indices (1-based within bar).
    bar_starts = []
    bar_confidences = []
    for t, num, conf in zip(beat_times, beat_numbers, beat_confidences):
        if num == 1:
            bar_starts.append(t)
            bar_confidences.append(conf)
    if not bar_starts:
        bar_starts = [beat_times[0]]
        bar_confidences = [beat_confidences[0] if beat_confidences else 1.0]
    bars = _make_quanta(bar_starts, duration, confidence=bar_confidences)

    # Tatums derived from beats.
    tatum_starts = []
    tatum_confidences = []
    for i, beat in enumerate(beat_times):
        next_beat = beat_times[i + 1] if i + 1 < len(beat_times) else duration
        beat_duration = max(0.0, next_beat - beat)
        for t in range(config.tatums_per_beat):
            tatum_starts.append(beat + (beat_duration * t / config.tatums_per_beat))
            tatum_confidences.append(beat_confidences[i] if i < len(beat_confidences) else 1.0)
    tatums = _make_quanta(tatum_starts, duration, confidence=tatum_confidences)
    for tatum in tatums:
        tatum["start"] = _round_value(tatum["start"], 3)

    sections = _sections_from_bars(bars, segments, duration)

    positive_dts = [
        beat_times[i + 1] - beat_times[i]
        for i in range(len(beat_times) - 1)
        if beat_times[i + 1] > beat_times[i]
    ]
    if positive_dts:
        median_dt = float(np.median(positive_dts))
        # Average inlier intervals around the median to eliminate 50 fps (20 ms) frame-quantization bias.
        inlier_dts = [
            dt for dt in positive_dts if abs(dt - median_dt) <= 0.15 * median_dt
        ]
        effective_dt = float(np.mean(inlier_dts)) if inlier_dts else median_dt
        tempo = 60.0 / effective_dt if effective_dt > 0.0 else 0.0
    elif steady_bpm is not None:
        tempo = float(steady_bpm)
    else:
        tempo = 0.0

    detected_time_signature = _resolve_beats_per_bar(
        beat_numbers,
        default=config.time_signature,
    )
    track_meta: Dict[str, Any] = {
        "duration": float(duration),
        "tempo": float(tempo),
        "time_signature": float(detected_time_signature),
        "bpm_multiplier": float(multiplier),
        "beat_tracker": get_last_beat_tracker(),
    }
    if steady_bpm is not None:
        track_meta["forced_bpm"] = float(steady_bpm)

    analysis: Dict[str, Any] = {
        "engine_version": 3,
        "engine_origin": "forever-jukebox",
        "sections": sections,
        "bars": bars,
        "beats": beats,
        "tatums": tatums,
        "segments": segments,
        "track": track_meta,
    }
    if subdivisions > 1:
        analysis["visual_subbeats"] = _compute_visual_subbeats(
            beats,
            frame_features,
            subdivisions=subdivisions,
        )

    report(100, "building")
    return analysis


def _round_value(value: float, decimals: int) -> float:
    return float(np.round(value, decimals=decimals))
