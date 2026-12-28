"""Open-source lyrics fallback providers (AMLL TTML DB and LRCLIB) and provider orchestration."""

from __future__ import annotations

import logging
import os
import re
from typing import Any

from .http_client import get_client
from .lyrics import (
    _LYRICS_TYPE_RANK,
    _clean_artist_name,
    _clean_query_title,
    extract_spicy_track_id,
    fetch_spicy_lyrics,
    resolve_track_lyrics,
    search_spicy_tracks_manual,
    verify_candidate_match,
)
from .lyrics_import import _ELRC_TIME_RE, parse_manual_lyrics

logger = logging.getLogger(__name__)

AMLL_API_BASE_URL = "https://api.amll.dev/v1"
LRCLIB_API_BASE_URL = "https://lrclib.net/api"
OPEN_LYRICS_USER_AGENT = "ForeverJukebox/1.0 (https://github.com/forever-jukebox)"

_AMLL_PREFIX_RE = re.compile(r"^amll:(\d+)$", re.IGNORECASE)
_LRCLIB_PREFIX_RE = re.compile(r"^lrclib:(\d+)$", re.IGNORECASE)
_SPOTIFY_ID_RE = re.compile(r"^[A-Za-z0-9]{22}$")
_APPLE_ID_RE = re.compile(r"^\d{4,20}$")
_ISRC_RE = re.compile(r"^[A-Z]{2}[A-Z0-9]{3}\d{7}$", re.IGNORECASE)
_FALSE_VALUES = {"0", "false", "no", "off"}


def is_lyrics_enabled() -> bool:
    """Return True unless ALLOW_LYRICS is explicitly disabled via environment variable."""
    raw = os.getenv("ALLOW_LYRICS")
    if raw is None or not raw.strip():
        return True
    return raw.strip().lower() not in _FALSE_VALUES


def is_open_lyrics_fallback_enabled() -> bool:
    """Return True unless LYRICS_OPEN_FALLBACK is explicitly disabled via environment variable."""
    raw = os.getenv("LYRICS_OPEN_FALLBACK")
    if raw is None or not raw.strip():
        return True
    return raw.strip().lower() not in _FALSE_VALUES


def _open_headers() -> dict[str, str]:
    """Return standard User-Agent headers for open-source lyrics APIs."""
    return {"User-Agent": OPEN_LYRICS_USER_AGENT}


def _not_found_result() -> dict[str, Any]:
    """Return an empty standardized lyrics lookup result."""
    return {
        "status": "not_found",
        "track_id": None,
        "matched_title": None,
        "matched_artist": None,
        "matched_duration": None,
        "lyrics": None,
    }


def _split_hyphen_title(cleaned_title: str) -> tuple[str, str] | None:
    """Split a YouTube-style 'Artist - Title' string into (artist, title) when present."""
    if " - " not in cleaned_title:
        return None
    left, right = [part.strip() for part in cleaned_title.split(" - ", 1)]
    if left and right:
        return left, right
    return None


def _run_amll_search(params: dict[str, Any]) -> list[dict[str, Any]]:
    """Execute GET /v1/lyrics/search on AMLL TTML API and return raw item dicts."""
    response = get_client().get(
        f"{AMLL_API_BASE_URL}/lyrics/search",
        params=params,
        headers=_open_headers(),
    )
    if response.status_code == 404:
        return []
    if response.status_code >= 400:
        raise RuntimeError(f"AMLL TTML search error ({response.status_code})")
    payload = response.json()
    data = payload.get("data") if isinstance(payload, dict) else None
    items = data.get("items") if isinstance(data, dict) else None
    return [item for item in items if isinstance(item, dict)] if isinstance(items, list) else []


def _parse_amll_get_payload(payload: Any) -> tuple[dict[str, Any], dict[str, Any]] | None:
    """Extract and parse TTML lyrics from an AMLL /v1/lyrics/get response payload."""
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, dict):
        return None
    raw_ttml = data.get("lyrics")
    if not isinstance(raw_ttml, str) or not raw_ttml.strip():
        return None
    try:
        parsed = parse_manual_lyrics(raw_ttml, fmt="ttml")
    except ValueError:
        return None

    amll_id = data.get("id")
    parsed["source"] = "amll"
    if amll_id is not None:
        parsed["id"] = f"amll:{amll_id}"
    return data, parsed


def fetch_amll_lyrics_by_id(amll_id: str | int) -> dict[str, Any] | None:
    """Fetch and parse a single AMLL TTML DB entry by its numeric ID."""
    response = get_client().get(
        f"{AMLL_API_BASE_URL}/lyrics/get",
        params={"id": str(amll_id)},
        headers=_open_headers(),
    )
    if response.status_code == 404:
        return None
    if response.status_code >= 400:
        raise RuntimeError(f"AMLL TTML fetch error ({response.status_code})")
    parsed_pair = _parse_amll_get_payload(response.json())
    return parsed_pair[1] if parsed_pair else None


def fetch_amll_lyrics_by_platform_id(platform_id: str) -> dict[str, Any] | None:
    """Fetch AMLL TTML lyrics by Spotify ID, Apple Music ID, or ISRC."""
    cleaned = platform_id.strip()
    params: dict[str, str] | None = None
    if _SPOTIFY_ID_RE.match(cleaned):
        params = {"spotifyId": cleaned}
    elif _APPLE_ID_RE.match(cleaned):
        params = {"appleMusicId": cleaned}
    elif _ISRC_RE.match(cleaned):
        params = {"isrc": cleaned.upper()}
    if not params:
        return None

    response = get_client().get(
        f"{AMLL_API_BASE_URL}/lyrics/get",
        params=params,
        headers=_open_headers(),
    )
    if response.status_code == 404:
        return None
    if response.status_code >= 400:
        raise RuntimeError(f"AMLL TTML platform fetch error ({response.status_code})")
    parsed_pair = _parse_amll_get_payload(response.json())
    return parsed_pair[1] if parsed_pair else None


def _verify_amll_item(
    item: dict[str, Any],
    *,
    query_title: str | None,
    query_artist: str | None,
) -> tuple[bool, str | None, str | None]:
    """Verify whether any alias in an AMLL item matches the requested track title and artist."""
    music_names = [
        str(name).strip()
        for name in (item.get("musicNames") or [])
        if isinstance(name, str) and name.strip()
    ]
    artist_names = [
        str(name).strip()
        for name in (item.get("artistNames") or [])
        if isinstance(name, str) and name.strip()
    ]
    if not music_names:
        return False, None, None

    matched_title: str | None = None
    for candidate_title in music_names:
        if verify_candidate_match(
            query_title=query_title,
            query_artist=query_artist,
            query_duration=None,
            candidate_title=candidate_title,
            candidate_artists=artist_names,
            candidate_duration=None,
            tier_score=0,
            youtube_id_matched=False,
        ):
            matched_title = candidate_title
            break

    if not matched_title:
        return False, None, None
    matched_artist = ", ".join(artist_names[:3]) if artist_names else None
    return True, matched_title, matched_artist


def resolve_amll_lyrics(
    *,
    title: str | None,
    artist: str | None,
    duration: float | None = None,
) -> dict[str, Any]:
    """Resolve syllable-synced TTML lyrics from the open-source AMLL TTML DB."""
    raw_title = (title or "").strip()
    raw_artist = (artist or "").strip()
    if not raw_title and not raw_artist:
        return _not_found_result()

    cleaned_title = _clean_query_title(raw_title) if raw_title else ""
    cleaned_artist = _clean_artist_name(raw_artist) if raw_artist else ""

    raw_items: list[dict[str, Any]] = []
    if cleaned_title and cleaned_artist:
        raw_items = _run_amll_search(
            {"musicName": cleaned_title, "artistName": cleaned_artist, "pageSize": 10}
        )
    if not raw_items and cleaned_title:
        raw_items = _run_amll_search({"musicName": cleaned_title, "pageSize": 10})
    if not raw_items:
        combined_q = " ".join(part for part in (cleaned_title, cleaned_artist) if part).strip()
        if combined_q:
            raw_items = _run_amll_search({"q": combined_q, "pageSize": 10})
    if not raw_items:
        split_pair = _split_hyphen_title(cleaned_title)
        if split_pair:
            split_artist, split_title = split_pair
            raw_items = _run_amll_search(
                {"musicName": split_title, "artistName": split_artist, "pageSize": 10}
            )

    verified: list[tuple[dict[str, Any], str | None, str | None]] = []
    for item in raw_items:
        ok, m_title, m_artist = _verify_amll_item(
            item,
            query_title=raw_title,
            query_artist=raw_artist,
        )
        if ok:
            verified.append((item, m_title, m_artist))

    best: tuple[tuple[int, float], dict[str, Any]] | None = None
    for item, m_title, m_artist in verified[:5]:
        amll_id = item.get("id")
        if amll_id is None:
            continue
        body = fetch_amll_lyrics_by_id(amll_id)
        if not isinstance(body, dict):
            continue

        end_time = body.get("EndTime")
        dur_penalty = 0.0
        if duration is not None and isinstance(end_time, (int, float)):
            # Reject entries whose lyrics extend far beyond the analyzed audio length (e.g. full vs TV edit).
            if end_time > duration + max(30.0, duration * 0.25):
                continue
            dur_penalty = abs(float(end_time) - duration)

        type_rank = _LYRICS_TYPE_RANK.get(str(body.get("Type") or ""), 3)
        score = (type_rank, dur_penalty)
        candidate_result = {
            "status": "found",
            "track_id": f"amll:{amll_id}",
            "matched_title": m_title,
            "matched_artist": m_artist,
            "matched_duration": None,
            "lyrics": body,
        }
        if best is None or score < best[0]:
            best = (score, candidate_result)
        if type_rank == 0 and (duration is None or dur_penalty <= 30.0):
            break

    return best[1] if best is not None else _not_found_result()


def search_amll_tracks_manual(
    *,
    q: str | None = None,
    title: str | None = None,
    artist: str | None = None,
    limit: int = 5,
) -> list[dict[str, Any]]:
    """Search AMLL TTML DB for manual lyrics selection."""
    clean_q = (q or "").strip()
    clean_title = (title or "").strip()
    clean_artist = (artist or "").strip()
    if not clean_q and not clean_title and not clean_artist:
        return []

    page_size = max(1, min(20, int(limit)))
    params: dict[str, Any] = {"pageSize": page_size}
    if clean_title or clean_artist:
        if clean_title:
            params["musicName"] = clean_title
        if clean_artist:
            params["artistName"] = clean_artist
    else:
        params["q"] = clean_q

    items = _run_amll_search(params)
    if not items and (clean_title or clean_artist):
        fallback_q = clean_q or " ".join(part for part in (clean_title, clean_artist) if part).strip()
        if fallback_q:
            items = _run_amll_search({"q": fallback_q, "pageSize": page_size})

    results: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in items:
        amll_id = item.get("id")
        if amll_id is None:
            continue
        cid = f"amll:{amll_id}"
        if cid in seen:
            continue
        seen.add(cid)
        music_names = [
            str(n).strip() for n in (item.get("musicNames") or []) if isinstance(n, str) and n.strip()
        ]
        artist_names = [
            str(n).strip() for n in (item.get("artistNames") or []) if isinstance(n, str) and n.strip()
        ]
        album_names = [
            str(n).strip() for n in (item.get("albumNames") or []) if isinstance(n, str) and n.strip()
        ]
        results.append(
            {
                "id": cid,
                "title": music_names[0] if music_names else cid,
                "artist": ", ".join(artist_names[:3]) if artist_names else None,
                "album": album_names[0] if album_names else None,
                "duration": None,
                "tier": "amll",
                "is_variant": False,
                "lyrics_type": "Syllable",
                "lyrics_source": "amll",
            }
        )
    return results


def _lrclib_record_lyrics_type(record: dict[str, Any]) -> str | None:
    """Inspect a raw LRCLIB record and classify its best available lyrics sync type."""
    synced = record.get("syncedLyrics")
    if isinstance(synced, str) and synced.strip():
        return "Syllable" if _ELRC_TIME_RE.search(synced) else "Line"
    plain = record.get("plainLyrics")
    if isinstance(plain, str) and plain.strip():
        return "Static"
    return None


def _parse_lrclib_record(record: dict[str, Any]) -> dict[str, Any] | None:
    """Parse an LRCLIB record's synced or plain lyrics into Spicy Lyrics Body format."""
    if not isinstance(record, dict):
        return None
    synced = record.get("syncedLyrics")
    plain = record.get("plainLyrics")

    parsed: dict[str, Any] | None = None
    if isinstance(synced, str) and synced.strip():
        try:
            parsed = parse_manual_lyrics(synced, fmt="lrc")
        except ValueError:
            parsed = None

    if parsed is None and isinstance(plain, str) and plain.strip():
        try:
            parsed = parse_manual_lyrics(plain, fmt="text")
        except ValueError:
            parsed = None

    if parsed is None:
        return None

    parsed["source"] = "lrclib"
    rec_id = record.get("id")
    if rec_id is not None:
        parsed["id"] = f"lrclib:{rec_id}"
    return parsed


def _run_lrclib_search(params: dict[str, Any]) -> list[dict[str, Any]]:
    """Execute GET /api/search on LRCLIB and return raw candidate records."""
    response = get_client().get(
        f"{LRCLIB_API_BASE_URL}/search",
        params=params,
        headers=_open_headers(),
    )
    if response.status_code == 404:
        return []
    if response.status_code >= 400:
        raise RuntimeError(f"LRCLIB search error ({response.status_code})")
    payload = response.json()
    return [item for item in payload if isinstance(item, dict)] if isinstance(payload, list) else []


def fetch_lrclib_lyrics_by_id(lrclib_id: str | int) -> dict[str, Any] | None:
    """Fetch and parse a single LRCLIB record by integer ID."""
    response = get_client().get(
        f"{LRCLIB_API_BASE_URL}/get/{lrclib_id}",
        headers=_open_headers(),
    )
    if response.status_code == 404:
        return None
    if response.status_code >= 400:
        raise RuntimeError(f"LRCLIB fetch error ({response.status_code})")
    return _parse_lrclib_record(response.json())


def resolve_lrclib_lyrics(
    *,
    title: str | None,
    artist: str | None,
    duration: float | None = None,
) -> dict[str, Any]:
    """Resolve synced LRC or plain lyrics from the open-source LRCLIB API."""
    raw_title = (title or "").strip()
    raw_artist = (artist or "").strip()
    if not raw_title and not raw_artist:
        return _not_found_result()

    cleaned_title = _clean_query_title(raw_title) if raw_title else ""
    cleaned_artist = _clean_artist_name(raw_artist) if raw_artist else ""

    # Try exact /api/get first when title and artist are both known.
    if cleaned_title and cleaned_artist:
        get_params: dict[str, Any] = {
            "track_name": cleaned_title,
            "artist_name": cleaned_artist,
        }
        if duration is not None and duration > 0:
            get_params["duration"] = int(round(duration))
        resp = get_client().get(
            f"{LRCLIB_API_BASE_URL}/get",
            params=get_params,
            headers=_open_headers(),
        )
        if resp.status_code == 200:
            rec = resp.json()
            if isinstance(rec, dict):
                body = _parse_lrclib_record(rec)
                if body is not None:
                    rec_dur = rec.get("duration")
                    return {
                        "status": "found",
                        "track_id": f"lrclib:{rec['id']}" if rec.get("id") is not None else None,
                        "matched_title": rec.get("trackName") or rec.get("name"),
                        "matched_artist": rec.get("artistName"),
                        "matched_duration": float(rec_dur) if isinstance(rec_dur, (int, float)) else None,
                        "lyrics": body,
                    }
        elif resp.status_code >= 400 and resp.status_code != 404:
            raise RuntimeError(f"LRCLIB get error ({resp.status_code})")

    # Fall back to /api/search with strict metadata verification.
    records: list[dict[str, Any]] = []
    if cleaned_title and cleaned_artist:
        records = _run_lrclib_search({"track_name": cleaned_title, "artist_name": cleaned_artist})
    if not records:
        combined_q = " ".join(part for part in (cleaned_title, cleaned_artist) if part).strip()
        if combined_q:
            records = _run_lrclib_search({"q": combined_q})
    if not records:
        split_pair = _split_hyphen_title(cleaned_title)
        if split_pair:
            split_artist, split_title = split_pair
            records = _run_lrclib_search({"track_name": split_title, "artist_name": split_artist})

    best: tuple[tuple[int, float], dict[str, Any]] | None = None
    for rec in records:
        rec_title = rec.get("trackName") or rec.get("name")
        rec_artist = rec.get("artistName")
        rec_dur_raw = rec.get("duration")
        rec_dur = float(rec_dur_raw) if isinstance(rec_dur_raw, (int, float)) else None
        candidate_artists = [rec_artist.strip()] if isinstance(rec_artist, str) and rec_artist.strip() else []

        if not verify_candidate_match(
            query_title=raw_title,
            query_artist=raw_artist,
            query_duration=duration,
            candidate_title=rec_title if isinstance(rec_title, str) else None,
            candidate_artists=candidate_artists,
            candidate_duration=rec_dur,
            tier_score=0,
            youtube_id_matched=False,
        ):
            continue

        body = _parse_lrclib_record(rec)
        if body is None:
            continue

        type_rank = _LYRICS_TYPE_RANK.get(str(body.get("Type") or ""), 3)
        dur_diff = abs(rec_dur - duration) if (duration is not None and rec_dur is not None) else 0.0
        score = (type_rank, dur_diff)
        result = {
            "status": "found",
            "track_id": f"lrclib:{rec['id']}" if rec.get("id") is not None else None,
            "matched_title": rec_title if isinstance(rec_title, str) else None,
            "matched_artist": rec_artist if isinstance(rec_artist, str) else None,
            "matched_duration": rec_dur,
            "lyrics": body,
        }
        if best is None or score < best[0]:
            best = (score, result)

    return best[1] if best is not None else _not_found_result()


def search_lrclib_tracks_manual(
    *,
    q: str | None = None,
    title: str | None = None,
    artist: str | None = None,
    duration: float | None = None,
    limit: int = 10,
) -> list[dict[str, Any]]:
    """Search LRCLIB for manual lyrics selection."""
    clean_q = (q or "").strip()
    clean_title = (title or "").strip()
    clean_artist = (artist or "").strip()
    if not clean_q and not clean_title and not clean_artist:
        return []

    params: dict[str, Any] = {}
    if clean_title or clean_artist:
        if clean_title:
            params["track_name"] = clean_title
        if clean_artist:
            params["artist_name"] = clean_artist
    else:
        params["q"] = clean_q

    records = _run_lrclib_search(params)
    if not records and (clean_title or clean_artist):
        fallback_q = clean_q or " ".join(part for part in (clean_title, clean_artist) if part).strip()
        if fallback_q:
            records = _run_lrclib_search({"q": fallback_q})

    scored: list[tuple[tuple[int, float, int], dict[str, Any]]] = []
    seen: set[str] = set()
    for idx, rec in enumerate(records):
        rec_id = rec.get("id")
        if rec_id is None:
            continue
        cid = f"lrclib:{rec_id}"
        if cid in seen:
            continue
        seen.add(cid)
        lyrics_type = _lrclib_record_lyrics_type(rec)
        rec_dur_raw = rec.get("duration")
        rec_dur = float(rec_dur_raw) if isinstance(rec_dur_raw, (int, float)) else None
        dur_diff = abs(rec_dur - duration) if (duration is not None and rec_dur is not None) else 0.0
        type_rank = _LYRICS_TYPE_RANK.get(lyrics_type or "", 4)
        scored.append(
            (
                (type_rank, dur_diff, idx),
                {
                    "id": cid,
                    "title": rec.get("trackName") or rec.get("name"),
                    "artist": rec.get("artistName"),
                    "album": rec.get("albumName"),
                    "duration": rec_dur,
                    "tier": "lrclib",
                    "is_variant": False,
                    "lyrics_type": lyrics_type,
                    "lyrics_source": "lrclib",
                },
            )
        )

    scored.sort(key=lambda pair: pair[0])
    return [item for _, item in scored[: max(1, min(20, int(limit)))]]


def resolve_track_lyrics_with_fallback(
    api_key: str | None,
    *,
    title: str | None,
    artist: str | None,
    duration: float | None = None,
    youtube_id: str | None = None,
) -> dict[str, Any]:
    """Resolve lyrics via Spicy Lyrics (if configured), falling back to AMLL TTML DB and LRCLIB."""
    if not (title or "").strip() and not (artist or "").strip():
        return _not_found_result()

    attempted = 0
    succeeded = 0
    last_error: Exception | None = None

    if api_key:
        attempted += 1
        try:
            spicy_result = resolve_track_lyrics(
                api_key,
                title=title,
                artist=artist,
                duration=duration,
                youtube_id=youtube_id,
            )
            succeeded += 1
            if spicy_result.get("status") == "found" and isinstance(spicy_result.get("lyrics"), dict):
                return spicy_result
        except Exception as exc:
            last_error = exc
            logger.warning("Spicy Lyrics lookup failed; trying open-source fallbacks: %s", exc)

    if is_open_lyrics_fallback_enabled():
        attempted += 1
        try:
            amll_result = resolve_amll_lyrics(title=title, artist=artist, duration=duration)
            succeeded += 1
            if amll_result.get("status") == "found" and isinstance(amll_result.get("lyrics"), dict):
                return amll_result
        except Exception as exc:
            last_error = exc
            logger.warning("AMLL TTML DB lookup failed; falling back to LRCLIB: %s", exc)

        attempted += 1
        try:
            lrclib_result = resolve_lrclib_lyrics(title=title, artist=artist, duration=duration)
            succeeded += 1
            if lrclib_result.get("status") == "found" and isinstance(lrclib_result.get("lyrics"), dict):
                return lrclib_result
        except Exception as exc:
            last_error = exc
            logger.warning("LRCLIB lookup failed: %s", exc)

    # Surface an upstream error only when every attempted provider failed.
    if attempted > 0 and succeeded == 0 and last_error is not None:
        raise last_error

    return _not_found_result()


def search_tracks_manual_with_fallback(
    api_key: str | None,
    *,
    q: str | None = None,
    title: str | None = None,
    artist: str | None = None,
    duration: float | None = None,
    limit: int = 10,
    probe: bool = True,
) -> list[dict[str, Any]]:
    """Search Spicy Lyrics when configured, falling back to AMLL TTML DB and LRCLIB."""
    capped_limit = max(1, min(20, int(limit)))
    attempted = 0
    succeeded = 0
    last_error: Exception | None = None

    if api_key:
        attempted += 1
        try:
            spicy_items = search_spicy_tracks_manual(
                api_key,
                q=q,
                title=title,
                artist=artist,
                duration=duration,
                limit=capped_limit,
                probe=probe,
            )
            succeeded += 1
            if spicy_items:
                return spicy_items
        except Exception as exc:
            last_error = exc
            logger.warning("Spicy Lyrics manual search failed; trying open-source fallbacks: %s", exc)

    if is_open_lyrics_fallback_enabled():
        combined: list[dict[str, Any]] = []
        amll_limit = min(capped_limit, max(3, capped_limit // 2))
        attempted += 1
        try:
            combined.extend(
                search_amll_tracks_manual(q=q, title=title, artist=artist, limit=amll_limit)
            )
            succeeded += 1
        except Exception as exc:
            last_error = exc
            logger.warning("AMLL manual search failed: %s", exc)

        remaining = max(1, capped_limit - len(combined))
        attempted += 1
        try:
            combined.extend(
                search_lrclib_tracks_manual(
                    q=q,
                    title=title,
                    artist=artist,
                    duration=duration,
                    limit=remaining,
                )
            )
            succeeded += 1
        except Exception as exc:
            last_error = exc
            logger.warning("LRCLIB manual search failed: %s", exc)

        if combined:
            return combined[:capped_limit]

    if attempted > 0 and succeeded == 0 and last_error is not None:
        raise last_error

    return []


def fetch_manual_track_lyrics(
    api_key: str | None,
    raw_track_id: str,
) -> tuple[str, dict[str, Any]] | None:
    """Resolve a manual track identifier across AMLL, LRCLIB, Spicy Lyrics, or platform IDs.

    Raises ValueError for malformed track identifiers and upstream RuntimeError if all
    applicable providers fail.
    """
    trimmed = raw_track_id.strip()
    amll_match = _AMLL_PREFIX_RE.match(trimmed)
    if amll_match:
        amll_id = amll_match.group(1)
        body = fetch_amll_lyrics_by_id(amll_id)
        return (f"amll:{amll_id}", body) if isinstance(body, dict) else None

    lrclib_match = _LRCLIB_PREFIX_RE.match(trimmed)
    if lrclib_match:
        lrclib_id = lrclib_match.group(1)
        body = fetch_lrclib_lyrics_by_id(lrclib_id)
        return (f"lrclib:{lrclib_id}", body) if isinstance(body, dict) else None

    extracted_id = extract_spicy_track_id(trimmed)
    if not extracted_id:
        raise ValueError("Invalid Spotify, Apple Music, ISRC, AMLL, or LRCLIB track identifier")

    last_error: Exception | None = None
    succeeded = 0

    if api_key:
        try:
            body = fetch_spicy_lyrics(api_key, extracted_id)
            succeeded += 1
            if isinstance(body, dict):
                resolved_id = (
                    body.get("id").strip()
                    if isinstance(body.get("id"), str) and body.get("id").strip()
                    else extracted_id
                )
                return resolved_id, body
        except Exception as exc:
            last_error = exc
            logger.warning("Spicy Lyrics direct ID fetch failed; trying AMLL fallback: %s", exc)

    if is_open_lyrics_fallback_enabled():
        try:
            amll_body = fetch_amll_lyrics_by_platform_id(extracted_id)
            succeeded += 1
            if isinstance(amll_body, dict):
                resolved_id = (
                    amll_body.get("id").strip()
                    if isinstance(amll_body.get("id"), str) and amll_body.get("id").strip()
                    else extracted_id
                )
                return resolved_id, amll_body
        except Exception as exc:
            last_error = exc
            logger.warning("AMLL platform ID fetch failed: %s", exc)

    if succeeded == 0 and last_error is not None:
        raise last_error

    return None
