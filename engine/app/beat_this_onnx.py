"""ONNX Runtime inference backend for CPJKU's Beat This! beat/downbeat tracker.

Implements the Beat This! (ISMIR 2024, MIT License) transformer pipeline
without PyTorch:
1. Resample mono audio to 22,050 Hz.
2. Extract 128-band log-mel spectrograms at 50 fps via `logmel.onnx`.
3. Run chunked transformer inference (`chunk_size=1500`, `border_size=6`,
   `overlap_mode="keep_first"`) via `beat_this_final0.onnx` or
   `beat_this_small0.onnx`.
4. Apply CPJKU's `minimal` postprocessor (7-frame max-pool peak picking,
   adjacent peak deduplication, and downbeat-to-nearest-beat snapping) to
   recover variable-length bar numbering without a rigid (3, 4) DBN.
"""

from __future__ import annotations

import hashlib
import math
import os
import threading
import urllib.request
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import numpy as np

BEAT_THIS_SAMPLE_RATE = 22050
BEAT_THIS_FPS = 50
BEAT_THIS_CHUNK_SIZE = 1500
BEAT_THIS_BORDER_SIZE = 6
BEAT_THIS_PEAK_WINDOW = 7
BEAT_THIS_MIN_BAR_BEATS = 2
BEAT_THIS_MAX_BAR_BEATS = 16
BEAT_THIS_DEFAULT_BAR_BEATS = 4

BEAT_THIS_DOWNLOAD_BASE = (
    "https://huggingface.co/nilsbc/beat-this-onnx/resolve/main"
)
BEAT_THIS_USER_AGENT = "forever-jukebox-beat-this-onnx/1.0"
BEAT_THIS_CHUNK_BYTES = 1024 * 1024

# Pinned ONNX model artifacts and SHA-256 checksums from nilsbc/beat-this-onnx.
BEAT_THIS_ASSETS: Dict[str, Dict[str, Any]] = {
    "logmel.onnx": {
        "url": f"{BEAT_THIS_DOWNLOAD_BASE}/logmel.onnx",
        "sha256": "f5afa499f5a42b05ea89a214561170cd4b76f92d67d3227f7c9833e8d79bbb43",
        "size": 4468830,
    },
    "beat_this_final0.onnx": {
        "url": f"{BEAT_THIS_DOWNLOAD_BASE}/beat_this_final0.onnx",
        "sha256": "a7e2c68b27f9db6a73416017f784ea8551a01373f4955a98db018827760c4a14",
        "size": 83162700,
    },
    "beat_this_small0.onnx": {
        "url": f"{BEAT_THIS_DOWNLOAD_BASE}/beat_this_small0.onnx",
        "sha256": "53fda6e96afae7f44d898fa5f020272eda967a92839306bf7a3d0898fb8a0d9a",
        "size": 10555642,
    },
}

VALID_MODEL_VARIANTS = ("final0", "small0")
DEFAULT_MODEL_VARIANT = "final0"
VALID_POSTPROCESSORS = ("dbn", "minimal")
DEFAULT_POSTPROCESSOR = "dbn"
DEFAULT_VITERBI_METERS = (3, 4, 5, 7)
DEFAULT_VITERBI_SWITCH_PENALTY = 24.0
DEFAULT_VITERBI_METER_PRIORS: Dict[int, float] = {
    4: 0.0,
    3: -0.01,
    5: -0.02,
    7: -0.02,
}

_SESSION_LOCK = threading.Lock()
_SESSION_CACHE: Dict[Tuple[str, str], Tuple[Any, Any]] = {}


class BeatThisUnavailableError(RuntimeError):
    """Raised when ONNX Runtime or Beat This! model assets cannot be loaded."""


def normalize_model_variant(variant: Optional[str]) -> str:
    """Validate and normalize a Beat This! checkpoint variant (`final0` or `small0`)."""
    raw = (variant or os.environ.get("BEAT_THIS_MODEL") or DEFAULT_MODEL_VARIANT).strip().lower()
    if raw not in VALID_MODEL_VARIANTS:
        raise ValueError(
            f"Unsupported BEAT_THIS_MODEL {raw!r}; expected one of {VALID_MODEL_VARIANTS}"
        )
    return raw


def model_filename_for_variant(variant: str) -> str:
    """Return the pinned ONNX filename for a validated checkpoint variant."""
    normalized = normalize_model_variant(variant)
    return f"beat_this_{normalized}.onnx"


def resolve_model_dir(explicit_dir: Optional[Path | str] = None) -> Path:
    """Resolve the directory storing Beat This! ONNX model files."""
    if explicit_dir:
        return Path(explicit_dir).expanduser().resolve()

    env_dir = os.environ.get("BEAT_THIS_MODEL_DIR", "").strip()
    if env_dir:
        return Path(env_dir).expanduser().resolve()

    docker_dir = Path("/opt/beat-this-models")
    if docker_dir.is_dir():
        return docker_dir

    repo_local_dir = Path(__file__).resolve().parents[1] / "models" / "beat_this"
    if repo_local_dir.is_dir():
        return repo_local_dir

    return Path.home() / ".cache" / "forever-jukebox" / "beat-this"


def _compute_sha256(path: Path) -> str:
    """Compute the lowercase hex SHA-256 digest of a file on disk."""
    hasher = hashlib.sha256()
    with path.open("rb") as handle:
        while True:
            chunk = handle.read(BEAT_THIS_CHUNK_BYTES)
            if not chunk:
                break
            hasher.update(chunk)
    return hasher.hexdigest()


def _download_verified_asset(filename: str, destination: Path) -> None:
    """Download a pinned ONNX asset to a sibling temp file, verify SHA-256, and rename."""
    spec = BEAT_THIS_ASSETS[filename]
    destination.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = destination.with_name(f".{destination.name}.{os.getpid()}.tmp")
    request = urllib.request.Request(
        str(spec["url"]),
        headers={"User-Agent": BEAT_THIS_USER_AGENT},
    )
    try:
        with urllib.request.urlopen(request, timeout=180) as response, tmp_path.open("wb") as out:
            hasher = hashlib.sha256()
            while True:
                chunk = response.read(BEAT_THIS_CHUNK_BYTES)
                if not chunk:
                    break
                out.write(chunk)
                hasher.update(chunk)
        actual_sha = hasher.hexdigest()
        expected_sha = str(spec["sha256"]).lower()
        if actual_sha.lower() != expected_sha:
            raise RuntimeError(
                f"SHA-256 mismatch for {filename}: expected {expected_sha}, got {actual_sha}"
            )
        tmp_path.replace(destination)
    except Exception:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
        raise


def ensure_model_files(
    variant: Optional[str] = None,
    model_dir: Optional[Path | str] = None,
    allow_download: Optional[bool] = None,
    verify_existing: bool = False,
) -> Tuple[Path, Path]:
    """Ensure `logmel.onnx` and the chosen Beat This! ONNX model exist locally."""
    normalized_variant = normalize_model_variant(variant)
    target_dir = resolve_model_dir(model_dir)
    if allow_download is None:
        allow_download = os.environ.get("BEAT_THIS_OFFLINE", "").strip().lower() not in (
            "1",
            "true",
            "yes",
        )

    required_files = ("logmel.onnx", model_filename_for_variant(normalized_variant))
    resolved_paths: List[Path] = []

    for filename in required_files:
        path = target_dir / filename
        expected_size = int(BEAT_THIS_ASSETS[filename]["size"])
        expected_sha = str(BEAT_THIS_ASSETS[filename]["sha256"]).lower()

        needs_download = not path.is_file() or path.stat().st_size != expected_size
        if not needs_download and verify_existing:
            needs_download = _compute_sha256(path).lower() != expected_sha

        if needs_download:
            if not allow_download:
                raise BeatThisUnavailableError(
                    f"Missing or invalid Beat This! model asset {path} (offline mode enabled)."
                )
            try:
                _download_verified_asset(filename, path)
            except Exception as exc:
                raise BeatThisUnavailableError(
                    f"Failed to download Beat This! model asset {filename}: {exc}"
                ) from exc

        resolved_paths.append(path)

    return resolved_paths[0], resolved_paths[1]


def _load_onnx_sessions(
    variant: Optional[str] = None,
    model_dir: Optional[Path | str] = None,
) -> Tuple[Any, Any]:
    """Load and cache ONNX Runtime sessions for the log-mel frontend and Beat This! model."""
    try:
        import onnxruntime as ort
    except ImportError as exc:
        raise BeatThisUnavailableError(
            "onnxruntime is not installed; Beat This! tracker is unavailable."
        ) from exc

    logmel_path, model_path = ensure_model_files(variant=variant, model_dir=model_dir)
    cache_key = (str(logmel_path), str(model_path))

    with _SESSION_LOCK:
        cached = _SESSION_CACHE.get(cache_key)
        if cached is not None:
            return cached

        opts = ort.SessionOptions()
        # Keep per-session CPU thread count bounded so parallel API workers do not oversubscribe cores.
        env_threads = os.environ.get("BEAT_THIS_THREADS", "").strip()
        if env_threads.isdigit() and int(env_threads) > 0:
            opts.intra_op_num_threads = int(env_threads)
        else:
            opts.intra_op_num_threads = min(4, max(1, os.cpu_count() or 1))
        opts.inter_op_num_threads = 1
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

        providers = ["CPUExecutionProvider"]
        logmel_session = ort.InferenceSession(
            str(logmel_path), sess_options=opts, providers=providers
        )
        model_session = ort.InferenceSession(
            str(model_path), sess_options=opts, providers=providers
        )
        _SESSION_CACHE[cache_key] = (logmel_session, model_session)
        return logmel_session, model_session


def resample_to_22050(audio: np.ndarray, sample_rate: int) -> np.ndarray:
    """Convert mono or multi-channel audio to contiguous float32 mono at 22,050 Hz."""
    signal = np.asarray(audio, dtype=np.float32)
    if signal.ndim == 2:
        # Handle both (samples, channels) and (channels, samples) defensively.
        if signal.shape[0] <= 8 and signal.shape[1] > signal.shape[0]:
            signal = np.mean(signal, axis=0, dtype=np.float32)
        else:
            signal = np.mean(signal, axis=1, dtype=np.float32)
    elif signal.ndim != 1:
        raise ValueError(f"Expected 1D or 2D audio array, got shape {signal.shape}")

    if signal.size == 0:
        return np.zeros((0,), dtype=np.float32)

    sr = int(sample_rate)
    if sr <= 0:
        raise ValueError(f"Invalid sample_rate: {sample_rate}")
    if sr == BEAT_THIS_SAMPLE_RATE:
        return np.ascontiguousarray(signal, dtype=np.float32)

    from scipy.signal import resample_poly

    divisor = math.gcd(BEAT_THIS_SAMPLE_RATE, sr)
    up = BEAT_THIS_SAMPLE_RATE // divisor
    down = sr // divisor
    resampled = resample_poly(signal, up, down)
    return np.ascontiguousarray(resampled, dtype=np.float32)


def compute_logmel_onnx(logmel_session: Any, audio_22050: np.ndarray) -> np.ndarray:
    """Run `logmel.onnx` on 22,050 Hz mono audio and return a 2D `(frames, 128)` float32 array."""
    if audio_22050.size == 0:
        return np.zeros((0, 128), dtype=np.float32)

    input_meta = logmel_session.get_inputs()[0]
    input_rank = len(input_meta.shape) if input_meta.shape is not None else 1
    feed_audio = (
        audio_22050.reshape(1, -1)
        if input_rank == 2
        else audio_22050.reshape(-1)
    )
    outputs = logmel_session.run(None, {input_meta.name: feed_audio})
    mel = np.asarray(outputs[0], dtype=np.float32)

    # Normalize output to unbatched (frames, 128) layout.
    if mel.ndim == 3 and mel.shape[0] == 1:
        mel = mel[0]
    if mel.ndim != 2:
        raise RuntimeError(f"Unexpected logmel output shape: {mel.shape}")
    if mel.shape[1] != 128 and mel.shape[0] == 128:
        mel = mel.T
    return np.ascontiguousarray(mel, dtype=np.float32)


def split_spectrogram_chunks(
    spect: np.ndarray,
    chunk_size: int = BEAT_THIS_CHUNK_SIZE,
    border_size: int = BEAT_THIS_BORDER_SIZE,
    avoid_short_end: bool = True,
) -> Tuple[List[np.ndarray], List[int]]:
    """Split a `(time, bins)` spectrogram into overlapping chunks matching CPJKU `split_piece`."""
    total_frames = int(spect.shape[0])
    if total_frames == 0:
        return [], []

    step = chunk_size - 2 * border_size
    if step <= 0:
        raise ValueError("chunk_size must be strictly greater than 2 * border_size")

    starts = list(range(-border_size, total_frames - border_size, step))
    if not starts:
        starts = [-border_size]
    if avoid_short_end and total_frames > step:
        # Shift the final window backward so the tail receives full context.
        starts[-1] = total_frames - (chunk_size - border_size)

    chunks: List[np.ndarray] = []
    for start in starts:
        slice_start = max(start, 0)
        slice_end = min(start + chunk_size, total_frames)
        segment = spect[slice_start:slice_end]
        pad_left = max(0, -start)
        pad_right = max(0, min(border_size, start + chunk_size - total_frames))
        if pad_left > 0 or pad_right > 0:
            segment = np.pad(
                segment,
                ((pad_left, pad_right), (0, 0)),
                mode="constant",
                constant_values=0.0,
            )
        chunks.append(np.ascontiguousarray(segment, dtype=np.float32))

    return chunks, starts


def aggregate_chunk_predictions(
    pred_chunks: List[Tuple[np.ndarray, np.ndarray]],
    starts: List[int],
    full_size: int,
    border_size: int = BEAT_THIS_BORDER_SIZE,
    overlap_mode: str = "keep_first",
) -> Tuple[np.ndarray, np.ndarray]:
    """Stitch trimmed chunk logit predictions back into full-track arrays."""
    piece_beat = np.full((full_size,), -1000.0, dtype=np.float32)
    piece_downbeat = np.full((full_size,), -1000.0, dtype=np.float32)
    if full_size == 0 or not pred_chunks:
        return piece_beat, piece_downbeat

    trimmed_chunks: List[Tuple[np.ndarray, np.ndarray]] = []
    for beat_chunk, downbeat_chunk in pred_chunks:
        if border_size > 0:
            trimmed_chunks.append(
                (beat_chunk[border_size:-border_size], downbeat_chunk[border_size:-border_size])
            )
        else:
            trimmed_chunks.append((beat_chunk, downbeat_chunk))

    pairs = list(zip(starts, trimmed_chunks))
    if overlap_mode == "keep_first":
        # Write later chunks first so earlier chunk predictions win in overlap zones.
        pairs.reverse()

    for start, (beat_trimmed, downbeat_trimmed) in pairs:
        dest_start = start + border_size
        length = min(len(beat_trimmed), full_size - dest_start)
        if dest_start < 0 or length <= 0:
            continue
        piece_beat[dest_start : dest_start + length] = beat_trimmed[:length]
        piece_downbeat[dest_start : dest_start + length] = downbeat_trimmed[:length]

    return piece_beat, piece_downbeat


def _resolve_model_output_indices(model_session: Any) -> Tuple[int, int]:
    """Map model output tensor names to `(beat_index, downbeat_index)`."""
    outputs = model_session.get_outputs()
    beat_idx: Optional[int] = None
    downbeat_idx: Optional[int] = None
    for idx, meta in enumerate(outputs):
        name = meta.name.lower()
        if "downbeat" in name:
            downbeat_idx = idx
        elif "beat" in name:
            beat_idx = idx
    if beat_idx is not None and downbeat_idx is not None:
        return beat_idx, downbeat_idx
    if len(outputs) >= 2:
        return 0, 1
    raise RuntimeError(f"Expected 2 Beat This! outputs, found {len(outputs)}")


def predict_frame_logits(
    model_session: Any,
    spect: np.ndarray,
    chunk_size: int = BEAT_THIS_CHUNK_SIZE,
    border_size: int = BEAT_THIS_BORDER_SIZE,
    progress_cb: Optional[Callable[[int, str, str], None]] = None,
) -> Tuple[np.ndarray, np.ndarray]:
    """Run chunked Beat This! ONNX inference over a `(frames, 128)` log-mel spectrogram."""
    total_frames = int(spect.shape[0])
    if total_frames == 0:
        return np.zeros((0,), dtype=np.float32), np.zeros((0,), dtype=np.float32)

    chunks, starts = split_spectrogram_chunks(
        spect,
        chunk_size=chunk_size,
        border_size=border_size,
        avoid_short_end=True,
    )
    input_meta = model_session.get_inputs()[0]
    input_rank = len(input_meta.shape) if input_meta.shape is not None else 3
    beat_out_idx, downbeat_out_idx = _resolve_model_output_indices(model_session)

    pred_chunks: List[Tuple[np.ndarray, np.ndarray]] = []
    total_chunks = max(len(chunks), 1)
    for idx, chunk in enumerate(chunks):
        feed = chunk[None, :, :] if input_rank == 3 else chunk
        raw_outputs = model_session.run(None, {input_meta.name: feed})
        beat_arr = np.asarray(raw_outputs[beat_out_idx], dtype=np.float32).reshape(-1)
        downbeat_arr = np.asarray(raw_outputs[downbeat_out_idx], dtype=np.float32).reshape(-1)
        pred_chunks.append((beat_arr, downbeat_arr))

        if progress_cb:
            pct = 15 + int(((idx + 1) / total_chunks) * 77.0)
            progress_cb(pct, "inference", f"Beat This! chunk {idx + 1}/{total_chunks}")

    return aggregate_chunk_predictions(
        pred_chunks,
        starts,
        full_size=total_frames,
        border_size=border_size,
        overlap_mode="keep_first",
    )


def _max_pool1d_same(values: np.ndarray, kernel_size: int = BEAT_THIS_PEAK_WINDOW) -> np.ndarray:
    """Apply centered 1D max-pooling with `-inf` padding matching PyTorch `F.max_pool1d`."""
    if values.size == 0:
        return values.copy()
    pad = kernel_size // 2
    padded = np.pad(values, (pad, pad), mode="constant", constant_values=-np.inf)
    windows = np.lib.stride_tricks.sliding_window_view(padded, kernel_size)
    return np.max(windows, axis=-1)


def deduplicate_peaks(peaks: np.ndarray, width: int = 1) -> np.ndarray:
    """Replace runs of adjacent peak indices within `width` frames by their mean index."""
    result: List[float] = []
    iterator = (int(p) for p in peaks)
    try:
        current = float(next(iterator))
    except StopIteration:
        return np.zeros((0,), dtype=np.float64)

    count = 1
    for next_peak in iterator:
        if next_peak - current <= width:
            count += 1
            current += (next_peak - current) / count
        else:
            result.append(current)
            current = float(next_peak)
            count = 1
    result.append(current)
    return np.asarray(result, dtype=np.float64)


def _sigmoid(logit: float) -> float:
    """Convert a frame logit into a bounded `[0, 1]` confidence probability."""
    clipped = max(-50.0, min(50.0, float(logit)))
    return float(1.0 / (1.0 + math.exp(-clipped)))


def _infer_dominant_bar_length(downbeat_indices: List[int]) -> int:
    """Infer the most frequent inter-downbeat bar length within `[2, 16]` beats."""
    if len(downbeat_indices) < 2:
        return BEAT_THIS_DEFAULT_BAR_BEATS
    lengths = [
        downbeat_indices[i + 1] - downbeat_indices[i]
        for i in range(len(downbeat_indices) - 1)
    ]
    valid = [
        length
        for length in lengths
        if BEAT_THIS_MIN_BAR_BEATS <= length <= BEAT_THIS_MAX_BAR_BEATS
    ]
    if not valid:
        return BEAT_THIS_DEFAULT_BAR_BEATS
    counts: Dict[int, int] = {}
    for length in valid:
        counts[length] = counts.get(length, 0) + 1
    # Prefer highest frequency; break exact ties toward 4/4, then larger bar lengths.
    return max(
        counts.items(),
        key=lambda item: (item[1], item[0] == BEAT_THIS_DEFAULT_BAR_BEATS, item[0]),
    )[0]


def postprocess_minimal(
    beat_logits: np.ndarray,
    downbeat_logits: np.ndarray,
    fps: int = BEAT_THIS_FPS,
    peak_window: int = BEAT_THIS_PEAK_WINDOW,
) -> Tuple[List[float], List[int], List[float]]:
    """Convert framewise beat/downbeat logits into `(beat_times, beat_numbers, confidences)`.

    Follows CPJKU's `minimal` postprocessor: local maxima over a 7-frame window
    (`+/- 70 ms` at 50 fps) with `logit > 0` (`p > 0.5`), adjacent peak averaging,
    and snapping each downbeat to the nearest predicted beat without enforcing
    fixed 3/4 or 4/4 bar lengths.
    """
    beats_arr = np.asarray(beat_logits, dtype=np.float32).reshape(-1)
    downbeats_arr = np.asarray(downbeat_logits, dtype=np.float32).reshape(-1)
    if beats_arr.size == 0:
        return [], [], []

    beat_pooled = _max_pool1d_same(beats_arr, kernel_size=peak_window)
    downbeat_pooled = _max_pool1d_same(downbeats_arr, kernel_size=peak_window)

    raw_beat_peaks = np.flatnonzero((beats_arr == beat_pooled) & (beats_arr > 0.0))
    raw_downbeat_peaks = np.flatnonzero(
        (downbeats_arr == downbeat_pooled) & (downbeats_arr > 0.0)
    )

    beat_frames = deduplicate_peaks(raw_beat_peaks, width=1)
    if beat_frames.size == 0:
        return [], [], []
    downbeat_frames = deduplicate_peaks(raw_downbeat_peaks, width=1)

    beat_times_arr = beat_frames / float(fps)
    downbeat_times_arr = downbeat_frames / float(fps)

    # Sample peak logit confidence at each beat frame (taking the max across bracketing frames for tie averages).
    confidences: List[float] = []
    max_frame_idx = int(beats_arr.size - 1)
    for frame_pos in beat_frames:
        lo_idx = max(0, min(max_frame_idx, int(math.floor(frame_pos))))
        hi_idx = max(0, min(max_frame_idx, int(math.ceil(frame_pos))))
        peak_logit = float(max(beats_arr[lo_idx], beats_arr[hi_idx]))
        confidences.append(_sigmoid(peak_logit))

    # Snap every predicted downbeat to the closest predicted beat and deduplicate.
    downbeat_index_set = set()
    for d_time in downbeat_times_arr:
        nearest_idx = int(np.argmin(np.abs(beat_times_arr - d_time)))
        downbeat_index_set.add(nearest_idx)
    downbeat_indices = sorted(downbeat_index_set)

    beat_times = [float(t) for t in beat_times_arr]
    n_beats = len(beat_times)

    # If the model produced beats with zero downbeat peaks, fall back to steady 4/4 numbering.
    if not downbeat_indices:
        beat_numbers = [(idx % BEAT_THIS_DEFAULT_BAR_BEATS) + 1 for idx in range(n_beats)]
        return beat_times, beat_numbers, confidences

    dominant_bar_len = _infer_dominant_bar_length(downbeat_indices)
    first_db = downbeat_indices[0]
    beat_numbers: List[int] = [1] * n_beats

    # Number any pickup beats or ambient intro beats backward from the first detected downbeat.
    for idx in range(first_db):
        beat_numbers[idx] = ((idx - first_db) % dominant_bar_len) + 1

    # From the first downbeat onward, reset strictly to 1 on every predicted downbeat
    # so odd and shifting meters (5/4, 7/4, 11/8, 7/4 -> 4/4) preserve true bar boundaries.
    counter = 0
    for idx in range(first_db, n_beats):
        if idx in downbeat_index_set:
            counter = 1
        else:
            counter += 1
        beat_numbers[idx] = counter

    return beat_times, beat_numbers, confidences


def normalize_postprocessor(mode: Optional[str] = None) -> str:
    """Validate and normalize the Beat This! postprocessor mode (`dbn` or `minimal`)."""
    raw = (
        mode or os.environ.get("BEAT_THIS_POSTPROCESSOR") or DEFAULT_POSTPROCESSOR
    ).strip().lower()
    if raw not in VALID_POSTPROCESSORS:
        raise ValueError(
            f"Unsupported BEAT_THIS_POSTPROCESSOR {raw!r}; expected one of {VALID_POSTPROCESSORS}"
        )
    return raw


def viterbi_decode_meters(
    beat_times: np.ndarray | List[float],
    beat_logits: np.ndarray,
    downbeat_logits: np.ndarray,
    fps: int = BEAT_THIS_FPS,
    meters: Tuple[int, ...] = DEFAULT_VITERBI_METERS,
    switch_penalty: float = DEFAULT_VITERBI_SWITCH_PENALTY,
    meter_priors: Optional[Dict[int, float]] = None,
) -> List[int]:
    """Decode 1-based within-bar beat numbers across steady or shifting meters via Viterbi HMM.

    Scores each beat using Beat This!'s normalized downbeat vs. non-downbeat beat
    probabilities inside a +/- 2-frame (+/- 40 ms) window, allowing bar lengths
    to transition cleanly at bar boundaries when musical evidence overcomes
    `switch_penalty` while eliminating 1-beat/2-beat raw peak chatter.
    """
    n_beats = len(beat_times)
    if n_beats == 0:
        return []

    b_arr = np.asarray(beat_logits, dtype=np.float32).reshape(-1)
    db_arr = np.asarray(downbeat_logits, dtype=np.float32).reshape(-1)
    n_frames = min(int(b_arr.size), int(db_arr.size))
    eps = 1e-4

    log_db = np.zeros(n_beats, dtype=np.float64)
    log_non_db = np.zeros(n_beats, dtype=np.float64)
    for idx, t_sec in enumerate(beat_times):
        fi = int(round(float(t_sec) * fps))
        lo = max(0, fi - 2)
        hi = min(n_frames, fi + 3)
        bl = float(np.max(b_arr[lo:hi])) if hi > lo else -10.0
        dl = float(np.max(db_arr[lo:hi])) if hi > lo else -10.0
        bp = _sigmoid(max(-15.0, min(15.0, bl)))
        dp_val = _sigmoid(max(-15.0, min(15.0, dl)))
        p_db = max(eps, min(1.0 - eps, dp_val))
        p_non = max(eps, min(1.0 - eps, max(bp - dp_val, eps)))
        norm = p_db + p_non
        log_db[idx] = math.log(p_db / norm)
        log_non_db[idx] = math.log(p_non / norm)

    valid_meters = tuple(m for m in meters if m >= 2) or (4,)
    priors = meter_priors if meter_priors is not None else DEFAULT_VITERBI_METER_PRIORS
    states: List[Tuple[int, int]] = []
    state_idx: Dict[Tuple[int, int], int] = {}
    for meter in valid_meters:
        for pos in range(meter):
            state_idx[(meter, pos)] = len(states)
            states.append((meter, pos))
    n_states = len(states)

    dp = np.full((n_beats, n_states), -1e18, dtype=np.float64)
    back = np.zeros((n_beats, n_states), dtype=np.int32)

    # Allow starting on any within-bar position so pickup / anacrusis beats align naturally.
    for s_i, (meter, pos) in enumerate(states):
        emission = log_db[0] if pos == 0 else log_non_db[0]
        dp[0, s_i] = emission + priors.get(meter, -0.02)

    bar_end_states = [(meter, state_idx[(meter, meter - 1)]) for meter in valid_meters]

    for b in range(1, n_beats):
        prev_row = dp[b - 1]
        ldb = float(log_db[b])
        lndb = float(log_non_db[b])
        for s_i, (meter, pos) in enumerate(states):
            prior = priors.get(meter, -0.02)
            if pos > 0:
                prev_s = state_idx[(meter, pos - 1)]
                dp[b, s_i] = prev_row[prev_s] + lndb + prior
                back[b, s_i] = prev_s
            else:
                best_val = -1e18
                best_prev = 0
                for prev_meter, prev_s in bar_end_states:
                    penalty = 0.0 if prev_meter == meter else switch_penalty
                    candidate = float(prev_row[prev_s]) - penalty
                    if candidate > best_val:
                        best_val = candidate
                        best_prev = prev_s
                dp[b, s_i] = best_val + ldb + prior
                back[b, s_i] = best_prev

    cur = int(np.argmax(dp[n_beats - 1]))
    beat_numbers = [1] * n_beats
    for b in range(n_beats - 1, -1, -1):
        _, pos = states[cur]
        beat_numbers[b] = pos + 1
        cur = int(back[b, cur])
    return beat_numbers


def postprocess_dbn_viterbi(
    beat_logits: np.ndarray,
    downbeat_logits: np.ndarray,
    fps: int = BEAT_THIS_FPS,
    min_bpm: float = 55.0,
    max_bpm: float = 215.0,
    transition_lambda: float = 100.0,
    meters: Tuple[int, ...] = DEFAULT_VITERBI_METERS,
    switch_penalty: float = DEFAULT_VITERBI_SWITCH_PENALTY,
    forced_bpm: Optional[float] = None,
) -> Tuple[List[float], List[int], List[float]]:
    """Decode tempo-consistent beats via madmom's DBN and shifting meters via Viterbi HMM.

    When `forced_bpm` is provided, constrains the DBN search band to +/-12% around
    the requested BPM so tracks with half-time intros or breakdowns stay locked
    to the true tempo instead of dropping to 0.5x or 2x.
    """
    b_arr = np.asarray(beat_logits, dtype=np.float32).reshape(-1)
    db_arr = np.asarray(downbeat_logits, dtype=np.float32).reshape(-1)
    if b_arr.size == 0:
        return [], [], []

    # Require at least one positive beat activation so silent tracks return empty beats.
    if not np.any(b_arr > 0.0):
        return [], [], []

    from madmom_beats_lite._shared import ensure_madmom_importable

    ensure_madmom_importable()
    from madmom.features.beats import DBNBeatTrackingProcessor

    if forced_bpm is not None and math.isfinite(forced_bpm) and forced_bpm > 0.0:
        eff_min_bpm = max(20.0, float(forced_bpm) * 0.88)
        eff_max_bpm = min(300.0, float(forced_bpm) * 1.12)
        if eff_max_bpm <= eff_min_bpm + 1.0:
            eff_max_bpm = min(300.0, eff_min_bpm + 4.0)
    else:
        eff_min_bpm = min_bpm
        eff_max_bpm = max_bpm

    b_prob = 1.0 / (1.0 + np.exp(-np.clip(b_arr.astype(np.float64), -50.0, 50.0)))
    eps = 1e-5
    b_prob = b_prob * (1.0 - eps) + eps * 0.5

    beat_proc = DBNBeatTrackingProcessor(
        min_bpm=eff_min_bpm,
        max_bpm=eff_max_bpm,
        fps=fps,
        transition_lambda=transition_lambda,
    )
    beat_times_arr = np.asarray(beat_proc(b_prob), dtype=np.float64).reshape(-1)
    if beat_times_arr.size == 0:
        return [], [], []

    beat_numbers = viterbi_decode_meters(
        beat_times_arr,
        b_arr,
        db_arr,
        fps=fps,
        meters=meters,
        switch_penalty=switch_penalty,
    )

    n_frames = int(b_arr.size)
    confidences: List[float] = []
    for t_sec in beat_times_arr:
        fi = int(round(float(t_sec) * fps))
        lo = max(0, fi - 2)
        hi = min(n_frames, fi + 3)
        peak_logit = float(np.max(b_arr[lo:hi])) if hi > lo else -10.0
        confidences.append(_sigmoid(peak_logit))

    return [float(t) for t in beat_times_arr], beat_numbers, confidences


def extract_beats_beat_this(
    audio: np.ndarray,
    sample_rate: int,
    progress_cb: Optional[Callable[[int, str, str], None]] = None,
    variant: Optional[str] = None,
    model_dir: Optional[Path | str] = None,
    postprocessor: Optional[str] = None,
    forced_bpm: Optional[float] = None,
) -> Tuple[List[float], List[int], List[float]]:
    """Run full Beat This! ONNX beat and downbeat extraction on an audio signal."""
    if progress_cb:
        progress_cb(0, "features", "Loading Beat This! ONNX models")

    logmel_session, model_session = _load_onnx_sessions(
        variant=variant,
        model_dir=model_dir,
    )

    if progress_cb:
        progress_cb(5, "features", "Resampling audio to 22,050 Hz")
    audio_22050 = resample_to_22050(audio, sample_rate)
    if audio_22050.size == 0:
        return [], [], []

    if progress_cb:
        progress_cb(10, "features", "Computing 128-band log-mel spectrogram")
    spect = compute_logmel_onnx(logmel_session, audio_22050)
    if spect.shape[0] == 0:
        return [], [], []

    beat_logits, downbeat_logits = predict_frame_logits(
        model_session,
        spect,
        progress_cb=progress_cb,
    )

    if progress_cb:
        progress_cb(94, "postprocess", "Decoding beats and time signatures")
    post_mode = normalize_postprocessor(postprocessor)
    if post_mode == "dbn":
        try:
            beat_times, beat_numbers, confidences = postprocess_dbn_viterbi(
                beat_logits,
                downbeat_logits,
                fps=BEAT_THIS_FPS,
                forced_bpm=forced_bpm,
            )
        except ImportError:
            beat_times, beat_numbers, confidences = postprocess_minimal(
                beat_logits,
                downbeat_logits,
                fps=BEAT_THIS_FPS,
            )
    else:
        beat_times, beat_numbers, confidences = postprocess_minimal(
            beat_logits,
            downbeat_logits,
            fps=BEAT_THIS_FPS,
        )

    if progress_cb:
        progress_cb(100, "done", "Beat This! extraction complete")
    return beat_times, beat_numbers, confidences
