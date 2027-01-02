"""Beat and downbeat extraction dispatcher (Beat This! ONNX primary, madmom fallback)."""

from __future__ import annotations

import os
import sys
from typing import Any, Callable, List, Optional, Tuple

import numpy as np

from .beat_this_onnx import BeatThisUnavailableError, extract_beats_beat_this

try:
    from madmom_beats_lite import ExtractionConfig, extract_beats as extract_beats_lite

    _DEFAULT_CONFIG: Any = ExtractionConfig(fps=100, beats_per_bar=(3, 4))
except ImportError:
    ExtractionConfig = None  # type: ignore[assignment]
    extract_beats_lite = None  # type: ignore[assignment]
    _DEFAULT_CONFIG = None

VALID_BEAT_TRACKERS = ("auto", "beat_this", "madmom")
DEFAULT_BEAT_TRACKER = "auto"

_LAST_TRACKER_USED: str = "madmom"


def resolve_beat_tracker_mode(explicit_mode: Optional[str] = None) -> str:
    """Resolve and validate the active beat tracker mode (`auto`, `beat_this`, or `madmom`)."""
    raw = (explicit_mode or os.environ.get("BEAT_TRACKER") or DEFAULT_BEAT_TRACKER).strip().lower()
    if raw not in VALID_BEAT_TRACKERS:
        raise ValueError(
            f"Unsupported BEAT_TRACKER {raw!r}; expected one of {VALID_BEAT_TRACKERS}"
        )
    return raw


def get_last_beat_tracker() -> str:
    """Return the name of the beat tracker backend used by the most recent extraction."""
    return _LAST_TRACKER_USED


def _extract_beats_madmom(
    signal: np.ndarray,
    sample_rate: int,
    progress_cb: Optional[Callable[[int, str, str], None]] = None,
) -> Tuple[List[float], List[int], List[float]]:
    """Run legacy madmom-beats-lite DBN extraction."""
    if extract_beats_lite is None:
        raise RuntimeError("madmom-beats-lite is not installed")

    def on_progress(event: Any) -> None:
        if not progress_cb:
            return
        progress_cb(int(event.percent), str(event.stage), str(event.message))

    try:
        result = extract_beats_lite(
            signal,
            int(sample_rate),
            config=_DEFAULT_CONFIG,
            progress_callback=on_progress if progress_cb else None,
        )
        times = [float(x) for x in result.beat_times]
        beat_numbers = [int(x) for x in result.beat_numbers]
        confidences = [float(x) for x in result.beat_confidences]
        return times, beat_numbers, confidences
    except Exception as exc:
        raise RuntimeError(f"madmom-beats-lite extraction failed: {exc}") from exc


def extract_beats(
    audio: np.ndarray,
    sample_rate: int,
    progress_cb: Optional[Callable[[int, str, str], None]] = None,
    tracker: Optional[str] = None,
    forced_bpm: Optional[float] = None,
) -> Tuple[List[float], List[int], List[float]]:
    """Return beat times, 1-based within-bar beat numbers, and confidences.

    Uses Beat This! ONNX by default (`BEAT_TRACKER=auto`), falling back to
    `madmom-beats-lite` only when ONNX Runtime or model weights are unavailable.
    Set `BEAT_TRACKER=beat_this` to require Beat This! without fallback, or
    `BEAT_TRACKER=madmom` to force the legacy tracker.
    """
    global _LAST_TRACKER_USED
    signal = np.asarray(audio, dtype=np.float32)
    mode = resolve_beat_tracker_mode(tracker)

    if mode == "madmom":
        _LAST_TRACKER_USED = "madmom"
        return _extract_beats_madmom(signal, sample_rate, progress_cb=progress_cb)

    try:
        bt_kwargs: dict[str, Any] = {"progress_cb": progress_cb}
        if forced_bpm is not None:
            bt_kwargs["forced_bpm"] = forced_bpm
        result = extract_beats_beat_this(
            signal,
            int(sample_rate),
            **bt_kwargs,
        )
        _LAST_TRACKER_USED = "beat_this"
        return result
    except BeatThisUnavailableError as exc:
        if mode == "beat_this":
            raise RuntimeError(f"Beat This! extraction unavailable: {exc}") from exc
        if extract_beats_lite is None:
            raise RuntimeError(
                f"Beat This! unavailable ({exc}) and madmom-beats-lite is not installed"
            ) from exc
        print(
            f"WARNING: Beat This! unavailable ({exc}); falling back to madmom-beats-lite.",
            file=sys.stderr,
            flush=True,
        )
        _LAST_TRACKER_USED = "madmom"
        return _extract_beats_madmom(signal, sample_rate, progress_cb=progress_cb)
    except Exception as exc:
        raise RuntimeError(f"Beat This! extraction failed: {exc}") from exc
