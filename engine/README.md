# Forever Jukebox Audio Analysis Engine

This package generates analysis JSON compatible with `schema.json` and the Forever Jukebox branch logic. It is the analysis engine consumed by the API worker.

## Setup

This engine stack currently targets Python 3.11.

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

If Essentia fails to build locally, install it system-wide and use `--system-site-packages` for the venv:

```bash
python3 -m venv .venv --system-site-packages
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

On macOS you can also install Essentia via Homebrew (`brew install essentia`).

Linting (ruff):

```bash
python -m pip install -r requirements-dev.txt
ruff check app scripts test
```

## CLI Usage

```bash
python -m app.main /path/to/audio.m4a -o /path/to/output.json
```

## Notes

- `ffmpeg` must be installed and available in `PATH` for audio decoding.
- Beat/downbeat extraction defaults to **Beat This!** (ONNX Runtime, MIT License) paired with DBN tempo-consistent beat tracking and a shifting-meter Viterbi bar decoder (`3/4`, `4/4`, `5/4`, `7/4`), with automatic fallback to `madmom-beats-lite`.
- Configure the tracker via `BEAT_TRACKER=auto|beat_this|madmom`, `BEAT_THIS_MODEL=final0|small0`, `BEAT_THIS_POSTPROCESSOR=dbn|minimal`, and `BEAT_THIS_MODEL_DIR`. Pre-download models locally with:

```bash
python scripts/install_beat_this_models.py --model final0
```
