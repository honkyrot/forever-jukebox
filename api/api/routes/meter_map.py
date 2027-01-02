"""Per-job admin-pinned meter maps and reusable custom odd-meter presets."""

from __future__ import annotations

import re
from datetime import datetime, timezone
from threading import Lock
from typing import Any

from fastapi import APIRouter, Header, HTTPException
from fastapi.responses import JSONResponse

from ..admin_auth import ADMIN_KEY_HEADER, require_admin_key
from ..db import get_job
from ..models import (
    MeterBarSpecModel,
    MeterMapPinRequest,
    MeterMapResponse,
    MeterPresetItem,
    MeterPresetsResponse,
    MeterPresetUpsertRequest,
    MeterSectionModel,
)
from ..paths import DB_PATH, STORAGE_ROOT
from ..route_responses import error_responses
from ..storage import get_store

router = APIRouter()

MAX_METER_PRESETS = 100
_presets_lock = Lock()
_SLUG_RE = re.compile(r"[^a-z0-9]+")


def _slugify_preset_id(raw: str) -> str:
    """Build a safe URL-friendly preset identifier from a name or id."""
    slug = _SLUG_RE.sub("-", raw.strip().lower()).strip("-")[:48]
    return slug or "preset"


def _subdivisions_per_bar(numerator: int, denominator: int) -> int:
    """Compute the subdivision pulse count for one bar."""
    if denominator in (8, 16):
        return max(1, min(64, numerator))
    return max(1, round((numerator * 4) / denominator))


def _sanitize_grouping(
    grouping: list[int] | str | None,
    numerator: int,
    denominator: int,
) -> list[int] | None:
    """Validate an additive accent grouping against the bar's subdivision count."""
    if grouping is None:
        return None
    expected = _subdivisions_per_bar(numerator, denominator)
    parsed: list[int] = []
    if isinstance(grouping, str):
        tokens = [tok for tok in re.split(r"[\s+,/]+", grouping.strip()) if tok]
        if not tokens:
            return None
        for tok in tokens:
            if not tok.isdigit():
                return None
            val = int(tok)
            if val < 1:
                return None
            parsed.append(val)
    elif isinstance(grouping, list):
        if not grouping:
            return None
        for item in grouping:
            if not isinstance(item, int) or isinstance(item, bool) or item < 1:
                return None
            parsed.append(item)
    else:
        return None
    return parsed if sum(parsed) == expected else None


def _serialize_bar_spec(bar: MeterBarSpecModel) -> dict[str, Any]:
    """Serialize a validated bar spec into compact camelCase JSON."""
    payload: dict[str, Any] = {
        "numerator": bar.numerator,
        "denominator": bar.denominator,
    }
    clean_grouping = _sanitize_grouping(bar.grouping, bar.numerator, bar.denominator)
    if clean_grouping:
        payload["grouping"] = clean_grouping
    return payload


def _serialize_sections(sections: list[MeterSectionModel]) -> list[dict[str, Any]]:
    """Normalize and chronologically sort meter sections before persistence."""
    serialized: list[dict[str, Any]] = []
    for section in sections:
        item: dict[str, Any] = {
            "startTimeSec": round(float(section.startTimeSec), 3),
            "numerator": section.numerator,
            "denominator": section.denominator,
        }
        if section.startBeat is not None:
            item["startBeat"] = int(section.startBeat)
        if section.startSubdivision is not None and section.startSubdivision > 0:
            item["startSubdivision"] = int(section.startSubdivision)
        if section.snapToOnset is True:
            item["snapToOnset"] = True
        clean_grouping = _sanitize_grouping(
            section.grouping, section.numerator, section.denominator
        )
        if clean_grouping:
            item["grouping"] = clean_grouping
        if section.leadIn:
            item["leadIn"] = [_serialize_bar_spec(bar) for bar in section.leadIn]
        if section.pattern:
            item["pattern"] = [_serialize_bar_spec(bar) for bar in section.pattern]
        label = (section.label or "").strip()
        if label:
            item["label"] = label[:64]
        serialized.append(item)

    serialized.sort(
        key=lambda sec: (
            sec["startTimeSec"],
            sec.get("startBeat", -1),
        )
    )
    return serialized


def _response_from_meter_map(payload: dict[str, Any] | None) -> MeterMapResponse:
    """Convert a stored meter-map dict (or None) into a MeterMapResponse."""
    if not isinstance(payload, dict) or not isinstance(payload.get("sections"), list) or not payload["sections"]:
        return MeterMapResponse(status="not_found", pinned=False, sections=[])
    recommended = payload.get("recommendedAlignment")
    valid_alignment = recommended if recommended in ("strict", "custom", "context") else None
    return MeterMapResponse(
        status="found",
        pinned=bool(payload.get("pinned", True)),
        name=payload.get("name") if isinstance(payload.get("name"), str) else None,
        note=payload.get("note") if isinstance(payload.get("note"), str) else None,
        recommendedAlignment=valid_alignment,
        sections=payload["sections"],
        updated_at=payload.get("updated_at") if isinstance(payload.get("updated_at"), str) else None,
    )


def _sanitize_stored_presets(raw_items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Filter stored custom preset records to valid normalized entries."""
    clean: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in raw_items:
        if not isinstance(item, dict):
            continue
        preset_id = item.get("id")
        name = item.get("name")
        sections = item.get("sections")
        if (
            not isinstance(preset_id, str)
            or not preset_id.strip()
            or not isinstance(name, str)
            or not name.strip()
            or not isinstance(sections, list)
            or not sections
        ):
            continue
        key = preset_id.strip()
        if key in seen:
            continue
        seen.add(key)
        entry: dict[str, Any] = {
            "id": key,
            "name": name.strip()[:64],
            "sections": sections,
        }
        if isinstance(item.get("dsl"), str) and item["dsl"].strip():
            entry["dsl"] = item["dsl"].strip()[:240]
        if isinstance(item.get("createdAt"), str) and item["createdAt"].strip():
            entry["createdAt"] = item["createdAt"].strip()
        clean.append(entry)
    return clean[:MAX_METER_PRESETS]


@router.get("/api/meter-map/{job_id}", responses=error_responses(404))
def get_job_meter_map(job_id: str) -> JSONResponse:
    """Return any admin-pinned meter map stored for a job."""
    job = get_job(DB_PATH, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    store = get_store(STORAGE_ROOT)
    stored = store.read_meter_map(job_id)
    return JSONResponse(_response_from_meter_map(stored).model_dump(), status_code=200)


@router.put("/api/admin/meter-map/{job_id}", responses=error_responses(400, 403, 404))
def pin_admin_job_meter_map(
    job_id: str,
    payload: MeterMapPinRequest,
    admin_key: str | None = Header(None, alias=ADMIN_KEY_HEADER),
) -> JSONResponse:
    """Allow an admin to pin a canonical per-job meter map that auto-activates for all listeners."""
    require_admin_key(admin_key)
    job = get_job(DB_PATH, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")

    sections = _serialize_sections(payload.sections)
    if not sections:
        raise HTTPException(status_code=400, detail="At least one valid meter section is required")

    now_iso = datetime.now(timezone.utc).isoformat()
    clean_name = (payload.name or "").strip() or None
    clean_note = (payload.note or "").strip() or None
    entry: dict[str, Any] = {
        "pinned": True,
        "name": clean_name,
        "note": clean_note,
        "recommendedAlignment": payload.recommendedAlignment,
        "sections": sections,
        "updated_at": now_iso,
    }
    store = get_store(STORAGE_ROOT)
    store.save_meter_map(job_id, entry)
    return JSONResponse(_response_from_meter_map(entry).model_dump(), status_code=200)


@router.delete("/api/admin/meter-map/{job_id}", responses=error_responses(403, 404))
def clear_admin_job_meter_map(
    job_id: str,
    admin_key: str | None = Header(None, alias=ADMIN_KEY_HEADER),
) -> JSONResponse:
    """Remove an admin-pinned meter map so the job reverts to automatic beat-bar detection."""
    require_admin_key(admin_key)
    job = get_job(DB_PATH, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")

    store = get_store(STORAGE_ROOT)
    store.delete_meter_map(job_id)
    return JSONResponse({"status": "cleared", "job_id": job_id}, status_code=200)


@router.get("/api/meter-presets")
def list_meter_presets() -> JSONResponse:
    """List saved reusable custom odd-meter presets."""
    store = get_store(STORAGE_ROOT)
    items = _sanitize_stored_presets(store.read_meter_presets())
    response = MeterPresetsResponse(
        items=[MeterPresetItem(**item) for item in items]
    )
    return JSONResponse(response.model_dump(), status_code=200)


@router.post("/api/admin/meter-presets", responses=error_responses(400, 403))
def upsert_admin_meter_preset(
    payload: MeterPresetUpsertRequest,
    admin_key: str | None = Header(None, alias=ADMIN_KEY_HEADER),
) -> JSONResponse:
    """Create or update a reusable custom odd-meter preset in server storage."""
    require_admin_key(admin_key)
    clean_name = payload.name.strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Preset name is required")

    sections = _serialize_sections(payload.sections)
    if not sections:
        raise HTTPException(status_code=400, detail="At least one valid meter section is required")

    preset_id = _slugify_preset_id(payload.id or clean_name)
    now_iso = datetime.now(timezone.utc).isoformat()
    clean_dsl = (payload.dsl or "").strip()[:240] or None

    with _presets_lock:
        store = get_store(STORAGE_ROOT)
        existing = _sanitize_stored_presets(store.read_meter_presets())
        updated_item: dict[str, Any] = {
            "id": preset_id,
            "name": clean_name[:64],
            "sections": sections,
            "createdAt": now_iso,
        }
        if clean_dsl:
            updated_item["dsl"] = clean_dsl

        replaced = False
        next_items: list[dict[str, Any]] = []
        for item in existing:
            if item["id"] == preset_id:
                updated_item["createdAt"] = item.get("createdAt") or now_iso
                next_items.append(updated_item)
                replaced = True
            else:
                next_items.append(item)
        if not replaced:
            if len(next_items) >= MAX_METER_PRESETS:
                raise HTTPException(
                    status_code=400,
                    detail=f"Custom preset limit ({MAX_METER_PRESETS}) reached",
                )
            next_items.append(updated_item)
        store.save_meter_presets(next_items)

    return JSONResponse(
        {
            "item": MeterPresetItem(**updated_item).model_dump(),
            "items": [MeterPresetItem(**item).model_dump() for item in next_items],
        },
        status_code=200,
    )


@router.delete("/api/admin/meter-presets/{preset_id}", responses=error_responses(403, 404))
def delete_admin_meter_preset(
    preset_id: str,
    admin_key: str | None = Header(None, alias=ADMIN_KEY_HEADER),
) -> JSONResponse:
    """Delete a saved reusable custom odd-meter preset."""
    require_admin_key(admin_key)
    target = preset_id.strip()

    with _presets_lock:
        store = get_store(STORAGE_ROOT)
        existing = _sanitize_stored_presets(store.read_meter_presets())
        remaining = [item for item in existing if item["id"] != target]
        if len(remaining) == len(existing):
            raise HTTPException(status_code=404, detail="Meter preset not found")
        store.save_meter_presets(remaining)

    return JSONResponse(
        {
            "status": "deleted",
            "id": target,
            "items": [MeterPresetItem(**item).model_dump() for item in remaining],
        },
        status_code=200,
    )
