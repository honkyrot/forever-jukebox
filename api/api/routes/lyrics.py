"""Lyrics lookup, open-source fallback, manual import, and admin override routes."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Header, HTTPException, Query
from fastapi.responses import JSONResponse

from ..admin_auth import ADMIN_KEY_HEADER, require_admin_key
from ..db import get_job
from ..lyrics import (
    LYRICS_MATCH_VERSION,
    get_spicy_lyrics_api_key,
    verify_cached_lyrics_match,
)
from ..lyrics_import import MAX_MANUAL_LYRICS_BYTES, parse_manual_lyrics
from ..lyrics_open import (
    fetch_manual_track_lyrics,
    is_lyrics_enabled,
    is_open_lyrics_fallback_enabled,
    resolve_track_lyrics_with_fallback,
    search_tracks_manual_with_fallback,
)
from ..lyrics_romanize import ensure_lyrics_transliterations
from ..models import LyricsManualRequest, LyricsResponse, LyricsSearchResponse
from ..paths import DB_PATH, STORAGE_ROOT
from ..route_responses import error_responses
from ..storage import get_store

router = APIRouter()

NOT_FOUND_CACHE_TTL_S = 24 * 3600


def _is_fresh_not_found(cached: dict[str, Any]) -> bool:
    """Return True when a cached negative hit is still within its TTL window."""
    if cached.get("status") != "not_found":
        return False
    raw_ts = cached.get("cached_at")
    if not isinstance(raw_ts, str):
        return False
    try:
        cached_at = datetime.fromisoformat(raw_ts)
    except ValueError:
        return False
    if cached_at.tzinfo is None:
        cached_at = cached_at.replace(tzinfo=timezone.utc)
    age_s = (datetime.now(timezone.utc) - cached_at).total_seconds()
    return age_s < NOT_FOUND_CACHE_TTL_S


def _response_from_payload(payload: dict[str, Any]) -> LyricsResponse:
    """Serialize a stored or freshly resolved lyrics dict into a LyricsResponse."""
    status = "found" if payload.get("status") == "found" and payload.get("lyrics") else "not_found"
    raw_lyrics = payload.get("lyrics")
    lyrics = ensure_lyrics_transliterations(raw_lyrics) if isinstance(raw_lyrics, dict) else None
    return LyricsResponse(
        status=status,
        track_id=payload.get("track_id") if isinstance(payload.get("track_id"), str) else None,
        matched_title=payload.get("matched_title") if isinstance(payload.get("matched_title"), str) else None,
        matched_artist=payload.get("matched_artist") if isinstance(payload.get("matched_artist"), str) else None,
        matched_duration=float(payload["matched_duration"])
        if isinstance(payload.get("matched_duration"), (int, float))
        else None,
        pinned=bool(payload.get("pinned")) and status == "found",
        lyrics=lyrics,
    )


def _resolve_job_duration(store: Any, job_id: str, duration: float | None) -> float | None:
    """Return explicit query duration or fall back to the job's analyzed track duration."""
    if duration is not None:
        return duration
    analysis = store.read_analysis(job_id)
    if isinstance(analysis, dict):
        track_meta = analysis.get("track")
        if isinstance(track_meta, dict) and isinstance(track_meta.get("duration"), (int, float)):
            return float(track_meta["duration"])
    return None


def _cache_matches_job_metadata(cached: dict[str, Any], job: Any) -> bool:
    """Return True for legacy entries without query metadata or when title/artist still match."""
    if "query_title" not in cached and "query_artist" not in cached:
        return True
    cached_title = (cached.get("query_title") or "").strip() if isinstance(cached.get("query_title"), str) else ""
    cached_artist = (cached.get("query_artist") or "").strip() if isinstance(cached.get("query_artist"), str) else ""
    job_title = (getattr(job, "track_title", None) or "").strip()
    job_artist = (getattr(job, "track_artist", None) or "").strip()
    return cached_title == job_title and cached_artist == job_artist


def _resolve_manual_request_body(
    payload: LyricsManualRequest,
    *,
    api_key: str | None,
) -> tuple[str | None, dict[str, Any]]:
    """Validate and resolve a manual lyrics request (either track_id lookup or imported content)."""
    raw_track_id = (payload.track_id or "").strip()
    raw_content = payload.content if payload.content is not None else ""
    has_track_id = bool(raw_track_id)
    has_content = bool(raw_content.strip())

    if has_track_id == has_content:
        raise HTTPException(
            status_code=400,
            detail="Provide either track_id or content (not both)",
        )

    if has_track_id:
        if not api_key and not is_open_lyrics_fallback_enabled():
            raise HTTPException(status_code=503, detail="Lyrics lookup service is not configured")
        try:
            resolved_pair = fetch_manual_track_lyrics(api_key, raw_track_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        if resolved_pair is None:
            raise HTTPException(
                status_code=404,
                detail="No lyrics found for that track ID",
            )
        resolved_id, body = resolved_pair
        return resolved_id, ensure_lyrics_transliterations(body)

    if len(raw_content.encode("utf-8")) > MAX_MANUAL_LYRICS_BYTES:
        raise HTTPException(status_code=413, detail="Lyrics payload exceeds 2 MB limit")

    try:
        parsed_body = ensure_lyrics_transliterations(
            parse_manual_lyrics(raw_content, fmt=payload.format)
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return None, parsed_body


# Register /api/lyrics/search and /api/lyrics/manual before /api/lyrics/{job_id}
# so static segments are never parsed as a job_id.
@router.get("/api/lyrics/search", responses=error_responses(400, 502, 503))
def search_lyrics_candidates(
    q: str | None = Query(None),
    title: str | None = Query(None),
    artist: str | None = Query(None),
    duration: float | None = Query(None, ge=0),
    limit: int = Query(10, ge=1, le=20),
    probe: bool = Query(True),
) -> JSONResponse:
    """Search Spicy Lyrics and/or open-source lyrics providers for manual track selection."""
    if not is_lyrics_enabled():
        raise HTTPException(status_code=503, detail="Lyrics service is disabled")

    api_key = get_spicy_lyrics_api_key()
    if not api_key and not is_open_lyrics_fallback_enabled():
        raise HTTPException(status_code=503, detail="Lyrics search service is not configured")

    if not any((val or "").strip() for val in (q, title, artist)):
        raise HTTPException(status_code=400, detail="Provide q, title, or artist to search")

    try:
        items = search_tracks_manual_with_fallback(
            api_key,
            q=q,
            title=title,
            artist=artist,
            duration=duration,
            limit=limit,
            probe=probe,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return JSONResponse(LyricsSearchResponse(items=items).model_dump(), status_code=200)


@router.post("/api/lyrics/manual", responses=error_responses(400, 404, 413, 502, 503))
def resolve_manual_lyrics(payload: LyricsManualRequest) -> JSONResponse:
    """Statelessly resolve a manual track ID or parse imported TTML/LRC/JSON/text lyrics."""
    if not is_lyrics_enabled():
        raise HTTPException(status_code=503, detail="Lyrics service is disabled")

    api_key = get_spicy_lyrics_api_key()
    resolved_id, body = _resolve_manual_request_body(payload, api_key=api_key)
    matched_title = (payload.matched_title or "").strip() or None
    matched_artist = (payload.matched_artist or "").strip() or None

    response = LyricsResponse(
        status="found",
        track_id=resolved_id,
        matched_title=matched_title,
        matched_artist=matched_artist,
        matched_duration=payload.matched_duration,
        pinned=False,
        lyrics=body,
    )
    return JSONResponse(response.model_dump(), status_code=200)


@router.put("/api/admin/lyrics/{job_id}", responses=error_responses(400, 403, 404, 413, 502, 503))
def pin_admin_job_lyrics(
    job_id: str,
    payload: LyricsManualRequest,
    admin_key: str | None = Header(None, alias=ADMIN_KEY_HEADER),
) -> JSONResponse:
    """Allow an admin to persist canonical server-side lyrics (TTML/LRC/JSON/text or track ID) for a job."""
    require_admin_key(admin_key)
    if not is_lyrics_enabled():
        raise HTTPException(status_code=503, detail="Lyrics service is disabled")

    job = get_job(DB_PATH, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")

    api_key = get_spicy_lyrics_api_key()
    resolved_id, body = _resolve_manual_request_body(payload, api_key=api_key)

    # Preserve provider attribution for ID lookups, and label imported content clearly as admin-provided.
    if not (payload.track_id or "").strip() and body.get("source") == "manual":
        body = {**body, "source": "admin"}

    matched_title = (payload.matched_title or "").strip() or job.track_title
    matched_artist = (payload.matched_artist or "").strip() or job.track_artist
    store = get_store(STORAGE_ROOT)
    matched_duration = (
        payload.matched_duration
        if payload.matched_duration is not None
        else _resolve_job_duration(store, job_id, None)
    )

    now_iso = datetime.now(timezone.utc).isoformat()
    cache_entry = {
        "status": "found",
        "track_id": resolved_id,
        "matched_title": matched_title,
        "matched_artist": matched_artist,
        "matched_duration": matched_duration,
        "lyrics": body,
        "pinned": True,
        "pinned_at": now_iso,
        "match_version": LYRICS_MATCH_VERSION,
        "query_title": job.track_title,
        "query_artist": job.track_artist,
        "cached_at": now_iso,
    }
    store.save_lyrics(job_id, cache_entry)
    return JSONResponse(_response_from_payload(cache_entry).model_dump(), status_code=200)


@router.delete("/api/admin/lyrics/{job_id}", responses=error_responses(403, 404))
def clear_admin_job_lyrics(
    job_id: str,
    admin_key: str | None = Header(None, alias=ADMIN_KEY_HEADER),
) -> JSONResponse:
    """Remove any admin-pinned or cached server-side lyrics for a job so it reverts to auto-matching."""
    require_admin_key(admin_key)
    job = get_job(DB_PATH, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")

    store = get_store(STORAGE_ROOT)
    store.delete_lyrics(job_id)
    return JSONResponse({"status": "cleared", "job_id": job_id}, status_code=200)


@router.get("/api/lyrics/{job_id}", responses=error_responses(404, 502, 503))
def get_job_lyrics(
    job_id: str,
    refresh: bool = Query(False),
    duration: float | None = Query(None, ge=0),
) -> JSONResponse:
    """Return pinned, cached, or freshly resolved lyrics for a job."""
    if not is_lyrics_enabled():
        raise HTTPException(status_code=503, detail="Lyrics service is disabled")

    job = get_job(DB_PATH, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")

    store = get_store(STORAGE_ROOT)
    resolved_duration: float | None = duration
    cached = store.read_lyrics(job_id)

    # Admin-pinned canonical lyrics always take precedence on the server (even across refresh or rename).
    if (
        isinstance(cached, dict)
        and cached.get("pinned") is True
        and cached.get("status") == "found"
        and isinstance(cached.get("lyrics"), dict)
    ):
        return JSONResponse(_response_from_payload(cached).model_dump(), status_code=200)

    if not refresh and isinstance(cached, dict) and _cache_matches_job_metadata(cached, job):
        if cached.get("status") == "found" and isinstance(cached.get("lyrics"), dict):
            if cached.get("match_version") == LYRICS_MATCH_VERSION:
                return JSONResponse(_response_from_payload(cached).model_dump(), status_code=200)
            resolved_duration = _resolve_job_duration(store, job_id, resolved_duration)
            if verify_cached_lyrics_match(
                cached,
                title=job.track_title,
                artist=job.track_artist,
                duration=resolved_duration,
            ):
                return JSONResponse(_response_from_payload(cached).model_dump(), status_code=200)
        elif _is_fresh_not_found(cached):
            return JSONResponse(_response_from_payload(cached).model_dump(), status_code=200)

    api_key = get_spicy_lyrics_api_key()
    if not api_key and not is_open_lyrics_fallback_enabled():
        return JSONResponse(
            LyricsResponse(status="not_found").model_dump(),
            status_code=200,
        )

    resolved_duration = _resolve_job_duration(store, job_id, resolved_duration)

    try:
        youtube_id = (
            getattr(job, "source_id", None)
            if getattr(job, "source_provider", None) == "youtube"
            else None
        )
        resolved = resolve_track_lyrics_with_fallback(
            api_key,
            title=job.track_title,
            artist=job.track_artist,
            duration=resolved_duration,
            youtube_id=youtube_id,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    if isinstance(resolved.get("lyrics"), dict):
        resolved = {
            **resolved,
            "lyrics": ensure_lyrics_transliterations(resolved["lyrics"]),
        }

    cache_entry = {
        **resolved,
        "pinned": False,
        "match_version": LYRICS_MATCH_VERSION,
        "query_title": job.track_title,
        "query_artist": job.track_artist,
        "cached_at": datetime.now(timezone.utc).isoformat(),
    }
    store.save_lyrics(job_id, cache_entry)
    return JSONResponse(_response_from_payload(cache_entry).model_dump(), status_code=200)
