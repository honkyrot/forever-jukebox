#!/usr/bin/env python3
"""Download and SHA-256 verify pinned Beat This! ONNX models for local/Docker builds."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import urllib.request
from pathlib import Path
from typing import Any, Dict, List

DOWNLOAD_BASE = "https://huggingface.co/nilsbc/beat-this-onnx/resolve/main"
USER_AGENT = "forever-jukebox-beat-this-installer/1.0"
CHUNK_SIZE = 1024 * 1024

ASSETS: Dict[str, Dict[str, Any]] = {
    "logmel.onnx": {
        "url": f"{DOWNLOAD_BASE}/logmel.onnx",
        "sha256": "f5afa499f5a42b05ea89a214561170cd4b76f92d67d3227f7c9833e8d79bbb43",
        "size": 4468830,
    },
    "beat_this_final0.onnx": {
        "url": f"{DOWNLOAD_BASE}/beat_this_final0.onnx",
        "sha256": "a7e2c68b27f9db6a73416017f784ea8551a01373f4955a98db018827760c4a14",
        "size": 83162700,
    },
    "beat_this_small0.onnx": {
        "url": f"{DOWNLOAD_BASE}/beat_this_small0.onnx",
        "sha256": "53fda6e96afae7f44d898fa5f020272eda967a92839306bf7a3d0898fb8a0d9a",
        "size": 10555642,
    },
}


def _sha256_file(path: Path) -> str:
    """Compute the SHA-256 hex digest of an existing file."""
    hasher = hashlib.sha256()
    with path.open("rb") as handle:
        while True:
            chunk = handle.read(CHUNK_SIZE)
            if not chunk:
                break
            hasher.update(chunk)
    return hasher.hexdigest()


def _download_asset(name: str, destination: Path) -> str:
    """Download a pinned asset if missing or mismatched, verifying its SHA-256 digest."""
    spec = ASSETS[name]
    expected_sha = str(spec["sha256"]).lower()
    expected_size = int(spec["size"])

    if destination.is_file() and destination.stat().st_size == expected_size:
        if _sha256_file(destination).lower() == expected_sha:
            return "up-to-date"

    destination.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = destination.with_name(f".{destination.name}.{os.getpid()}.tmp")
    request = urllib.request.Request(str(spec["url"]), headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=180) as response, tmp_path.open("wb") as out:
            hasher = hashlib.sha256()
            while True:
                chunk = response.read(CHUNK_SIZE)
                if not chunk:
                    break
                out.write(chunk)
                hasher.update(chunk)
        actual_sha = hasher.hexdigest()
        if actual_sha.lower() != expected_sha:
            raise RuntimeError(
                f"ChecksumMismatch for {name}: expected={expected_sha} actual={actual_sha}"
            )
        tmp_path.replace(destination)
        return "installed"
    except Exception:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
        raise


def parse_args() -> argparse.Namespace:
    """Parse CLI arguments for Beat This! ONNX model installation."""
    default_dir = Path(__file__).resolve().parents[1] / "models" / "beat_this"
    parser = argparse.ArgumentParser(
        description="Download and verify pinned Beat This! ONNX model files."
    )
    parser.add_argument(
        "--model",
        choices=("final0", "small0", "all"),
        default="final0",
        help="Which Beat This! checkpoint variant to install alongside logmel.onnx.",
    )
    parser.add_argument(
        "--model-dir",
        default=str(default_dir),
        help="Target directory for downloaded ONNX files.",
    )
    return parser.parse_args()


def main() -> int:
    """Install requested Beat This! ONNX models and emit a JSON summary."""
    args = parse_args()
    model_dir = Path(args.model_dir).expanduser().resolve()
    files: List[str] = ["logmel.onnx"]
    if args.model == "all":
        files.extend(["beat_this_final0.onnx", "beat_this_small0.onnx"])
    else:
        files.append(f"beat_this_{args.model}.onnx")

    results: Dict[str, str] = {}
    try:
        for name in files:
            results[name] = _download_asset(name, model_dir / name)
        print(
            json.dumps(
                {"ok": True, "model_dir": str(model_dir), "files": results},
                separators=(",", ":"),
            ),
            flush=True,
        )
        return 0
    except Exception as exc:
        print(
            json.dumps(
                {
                    "ok": False,
                    "model_dir": str(model_dir),
                    "files": results,
                    "error": {"type": exc.__class__.__name__, "message": str(exc)},
                },
                separators=(",", ":"),
            ),
            file=sys.stderr,
            flush=True,
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
