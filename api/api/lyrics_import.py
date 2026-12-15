"""Manual lyrics parser supporting TTML, LRC/ELRC, Spicy JSON, and plain text."""

from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ET
from typing import Any

MAX_MANUAL_LYRICS_BYTES = 2 * 1024 * 1024  # 2 MiB

_XML_FORBIDDEN_RE = re.compile(r"<!(?:DOCTYPE|ENTITY)\b", re.IGNORECASE)
_TTML_SNIFF_RE = re.compile(r"<\s*(?:\?xml|tt\b)", re.IGNORECASE)
_LRC_LINE_SNIFF_RE = re.compile(r"\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]")
_LRC_TAG_RE = re.compile(r"^\s*\[([a-zA-Z]+)\s*:\s*([^\]]*)\]\s*$")
_LRC_TIME_RE = re.compile(r"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]")
_ELRC_TIME_RE = re.compile(r"<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>")
_TTML_CLOCK_RE = re.compile(
    r"^(?:(\d+):)?(\d{1,2}):(\d{2}(?:\.\d+)?)$"
)
_TTML_UNIT_RE = re.compile(r"^(\d+(?:\.\d+)?)\s*(ms|s|m|h)$", re.IGNORECASE)
_SPACE_RE = re.compile(r"\s+")


def _local_tag(tag: str) -> str:
    """Strip XML namespace prefix from an ElementTree tag name."""
    if "}" in tag:
        return tag.split("}", 1)[1]
    return tag


def _attr_by_local(elem: ET.Element, name: str) -> str | None:
    """Lookup an attribute by local name regardless of XML namespace prefix."""
    if name in elem.attrib:
        return elem.attrib[name]
    suffix = f"}}{name}"
    for key, val in elem.attrib.items():
        if key.endswith(suffix):
            return val
    return None


def _parse_clock_fraction(frac: str | None) -> float:
    """Convert a 1-3+ digit fractional-second string into seconds."""
    if not frac:
        return 0.0
    return float(f"0.{frac}")


def _parse_ttml_time(raw: str | None) -> float | None:
    """Parse TTML time expressions (clock time or offset with s/ms/m/h units) into seconds."""
    if not raw or not isinstance(raw, str):
        return None
    val = raw.strip()
    if not val:
        return None

    unit_match = _TTML_UNIT_RE.match(val)
    if unit_match:
        num = float(unit_match.group(1))
        unit = unit_match.group(2).lower()
        if unit == "ms":
            return round(num / 1000.0, 4)
        if unit == "s":
            return round(num, 4)
        if unit == "m":
            return round(num * 60.0, 4)
        if unit == "h":
            return round(num * 3600.0, 4)

    clock_match = _TTML_CLOCK_RE.match(val)
    if clock_match:
        hours = int(clock_match.group(1) or 0)
        minutes = int(clock_match.group(2))
        seconds = float(clock_match.group(3))
        return round(hours * 3600.0 + minutes * 60.0 + seconds, 4)

    # Plain numeric seconds without suffix.
    try:
        return round(float(val), 4)
    except ValueError:
        return None


def _parse_lrc_timestamp(minutes_str: str, seconds_str: str, frac_str: str | None) -> float:
    """Convert LRC/ELRC mm:ss.xx timestamp parts into seconds."""
    minutes = int(minutes_str)
    seconds = int(seconds_str)
    return round(minutes * 60.0 + seconds + _parse_clock_fraction(frac_str), 4)


def _detect_format(content: str) -> str:
    """Infer lyrics format from trimmed content."""
    if content.startswith("{"):
        return "json"
    if _TTML_SNIFF_RE.search(content):
        return "ttml"
    if _LRC_LINE_SNIFF_RE.search(content):
        return "lrc"
    return "text"


def _build_syllables_with_spacing(
    raw_tokens: list[tuple[str, float, float, bool]],
) -> list[dict[str, Any]]:
    """Convert raw `(raw_text, start, end, trailing_space_after)` tuples into Spicy Syllable dicts."""
    # Filter empty tokens while preserving trailing-space awareness on the preceding token.
    cleaned: list[tuple[str, float, float, bool]] = []
    for raw_text, start, end, has_space_after in raw_tokens:
        stripped = raw_text.strip()
        if not stripped:
            if cleaned:
                prev_text, prev_start, prev_end, _ = cleaned[-1]
                cleaned[-1] = (prev_text, prev_start, prev_end, True)
            continue
        lead_space = raw_text[0].isspace()
        if lead_space and cleaned:
            prev_text, prev_start, prev_end, _ = cleaned[-1]
            cleaned[-1] = (prev_text, prev_start, prev_end, True)
        end_space = raw_text[-1].isspace() or has_space_after
        cleaned.append((stripped, start, max(start, end), end_space))

    syllables: list[dict[str, Any]] = []
    last_idx = len(cleaned) - 1
    for idx, (text, start, end, end_space) in enumerate(cleaned):
        is_part_of_word = (idx < last_idx) and (not end_space)
        syllables.append(
            {
                "Text": text,
                "StartTime": round(start, 4),
                "EndTime": round(max(start, end), 4),
                "IsPartOfWord": is_part_of_word,
            }
        )
    return syllables


def _collect_element_text(elem: ET.Element) -> str:
    """Collect visible text inside an element, skipping translation/romanization/bg sub-spans."""
    parts: list[str] = []
    if elem.text:
        parts.append(elem.text)
    for child in elem:
        role = (_attr_by_local(child, "role") or "").strip().lower()
        if role not in ("x-translation", "x-roman", "x-bg"):
            parts.append(_collect_element_text(child))
        if child.tail:
            parts.append(child.tail)
    return _SPACE_RE.sub(" ", "".join(parts)).strip()


def _extract_ttml_syllables(container: ET.Element) -> list[dict[str, Any]]:
    """Extract timed syllable spans from a `<p>` or `x-bg` `<span>` container."""
    raw_tokens: list[tuple[str, float, float, bool]] = []
    for child in container:
        if _local_tag(child.tag) != "span":
            continue
        role = (_attr_by_local(child, "role") or "").strip().lower()
        if role in ("x-translation", "x-roman", "x-bg"):
            continue
        begin = _parse_ttml_time(_attr_by_local(child, "begin"))
        end = _parse_ttml_time(_attr_by_local(child, "end"))
        if begin is None:
            # Handle nested syllable spans if a wrapper span exists.
            nested = _extract_ttml_syllables(child)
            if nested:
                for idx, syl in enumerate(nested):
                    is_last = idx == len(nested) - 1
                    has_space_after = (not syl["IsPartOfWord"]) or (
                        is_last and bool(child.tail and any(ch.isspace() for ch in child.tail))
                    )
                    raw_tokens.append((syl["Text"], syl["StartTime"], syl["EndTime"], has_space_after))
                continue
            continue
        raw_text = "".join(child.itertext())
        resolved_end = end if end is not None else begin
        has_tail_space = bool(child.tail and any(ch.isspace() for ch in child.tail))
        raw_tokens.append((raw_text, begin, resolved_end, has_tail_space))
    return _build_syllables_with_spacing(raw_tokens)


def _strip_wrapping_parens(text: str) -> str:
    """Remove outer parentheses often placed around TTML x-bg background vocals."""
    trimmed = text.strip()
    if len(trimmed) >= 2 and trimmed.startswith("(") and trimmed.endswith(")"):
        inner = trimmed[1:-1].strip()
        if inner:
            return inner
    return trimmed


def _parse_ttml(content: str) -> dict[str, Any]:
    """Parse Apple Music / Spicy Lyrics TTML into a Spicy Lyrics Body payload."""
    if _XML_FORBIDDEN_RE.search(content):
        raise ValueError("TTML content contains disallowed DOCTYPE or ENTITY declarations")
    try:
        root = ET.fromstring(content)
    except ET.ParseError as exc:
        raise ValueError(f"Invalid TTML XML: {exc}") from exc

    if _local_tag(root.tag).lower() != "tt":
        raise ValueError("TTML root element must be <tt>")

    songwriters: list[str] = []
    agents: list[str] = []
    agent_types: dict[str, str] = {}
    for elem in root.iter():
        tag = _local_tag(elem.tag).lower()
        if tag == "songwriter":
            name = (elem.text or "").strip()
            if name and name not in songwriters:
                songwriters.append(name)
        elif tag == "agent":
            agent_id = _attr_by_local(elem, "id")
            if agent_id:
                agent_id = agent_id.strip()
                if agent_id not in agents:
                    agents.append(agent_id)
                agent_types[agent_id] = (_attr_by_local(elem, "type") or "person").strip().lower()

    lead_agent = next((aid for aid in agents if agent_types.get(aid) != "other"), agents[0] if agents else None)

    body = next((elem for elem in root.iter() if _local_tag(elem.tag).lower() == "body"), None)
    if body is None:
        raise ValueError("TTML document is missing a <body> element")

    parsed_lines: list[dict[str, Any]] = []
    has_any_syllables = False
    has_any_timed = False

    for elem in body.iter():
        if _local_tag(elem.tag).lower() != "p":
            continue

        p_begin = _parse_ttml_time(_attr_by_local(elem, "begin"))
        p_end = _parse_ttml_time(_attr_by_local(elem, "end"))
        p_agent = (_attr_by_local(elem, "agent") or "").strip()
        opposite_aligned = bool(
            p_agent
            and lead_agent
            and p_agent != lead_agent
            and agent_types.get(p_agent, "person") == "person"
        )

        # Collect optional line-level romanization & background vocal groups.
        roman_parts: list[str] = []
        bg_groups: list[dict[str, Any]] = []
        for child in elem:
            if _local_tag(child.tag).lower() != "span":
                continue
            role = (_attr_by_local(child, "role") or "").strip().lower()
            if role == "x-roman":
                r_text = _SPACE_RE.sub(" ", "".join(child.itertext())).strip()
                if r_text:
                    roman_parts.append(r_text)
            elif role == "x-bg":
                bg_syllables = _extract_ttml_syllables(child)
                bg_begin = _parse_ttml_time(_attr_by_local(child, "begin"))
                bg_end = _parse_ttml_time(_attr_by_local(child, "end"))
                if not bg_syllables:
                    bg_text = _strip_wrapping_parens("".join(child.itertext()))
                    if bg_text and bg_begin is not None:
                        resolved_bg_end = bg_end if bg_end is not None else bg_begin + 1.0
                        bg_syllables = [
                            {
                                "Text": bg_text,
                                "StartTime": bg_begin,
                                "EndTime": max(bg_begin, resolved_bg_end),
                                "IsPartOfWord": False,
                            }
                        ]
                if bg_syllables:
                    # Clean outer parentheses from first/last background syllables if present.
                    if bg_syllables[0]["Text"].startswith("(") and bg_syllables[-1]["Text"].endswith(")"):
                        first_t = bg_syllables[0]["Text"][1:].strip()
                        last_t = bg_syllables[-1]["Text"][:-1].strip()
                        if len(bg_syllables) == 1:
                            inner = bg_syllables[0]["Text"][1:-1].strip()
                            if inner:
                                bg_syllables[0]["Text"] = inner
                        else:
                            if first_t:
                                bg_syllables[0]["Text"] = first_t
                            if last_t:
                                bg_syllables[-1]["Text"] = last_t
                    g_start = bg_begin if bg_begin is not None else bg_syllables[0]["StartTime"]
                    g_end = bg_end if bg_end is not None else bg_syllables[-1]["EndTime"]
                    bg_groups.append(
                        {
                            "StartTime": g_start,
                            "EndTime": max(g_start, g_end),
                            "Syllables": bg_syllables,
                        }
                    )

        lead_syllables = _extract_ttml_syllables(elem)
        lead_text = _collect_element_text(elem)

        if lead_syllables:
            has_any_syllables = True
            has_any_timed = True
            l_start = p_begin if p_begin is not None else lead_syllables[0]["StartTime"]
            l_end = p_end if p_end is not None else lead_syllables[-1]["EndTime"]
            parsed_lines.append(
                {
                    "kind": "syllable",
                    "text": lead_text,
                    "start": l_start,
                    "end": max(l_start, l_end),
                    "syllables": lead_syllables,
                    "bg": bg_groups,
                    "roman": " ".join(roman_parts).strip() or None,
                    "opposite": opposite_aligned,
                }
            )
        elif lead_text:
            if p_begin is not None:
                has_any_timed = True
            parsed_lines.append(
                {
                    "kind": "line" if p_begin is not None else "static",
                    "text": lead_text,
                    "start": p_begin,
                    "end": max(p_begin, p_end) if (p_begin is not None and p_end is not None) else None,
                    "syllables": None,
                    "bg": bg_groups,
                    "roman": " ".join(roman_parts).strip() or None,
                    "opposite": opposite_aligned,
                }
            )

    if not parsed_lines:
        raise ValueError("No lyric lines found in TTML")

    if has_any_syllables:
        timed_lines = [entry for entry in parsed_lines if entry["start"] is not None]
        timed_lines.sort(key=lambda item: item["start"])
        content_items: list[dict[str, Any]] = []
        for idx, entry in enumerate(timed_lines):
            start = entry["start"]
            end = entry["end"]
            if end is None:
                next_start = timed_lines[idx + 1]["start"] if idx + 1 < len(timed_lines) else None
                end = next_start if (next_start is not None and next_start > start) else start + 4.0
            syllables = entry["syllables"] or [
                {
                    "Text": entry["text"],
                    "StartTime": start,
                    "EndTime": max(start, end),
                    "IsPartOfWord": False,
                }
            ]
            lead_group: dict[str, Any] = {
                "StartTime": start,
                "EndTime": max(start, end),
                "Syllables": syllables,
            }
            if entry["roman"]:
                lead_group["TransliteratedText"] = entry["roman"]
            vocal: dict[str, Any] = {
                "Type": "Vocal",
                "OppositeAligned": entry["opposite"],
                "Lead": lead_group,
            }
            if entry["bg"]:
                vocal["Background"] = entry["bg"]
            content_items.append(vocal)

        result: dict[str, Any] = {
            "Type": "Syllable",
            "StartTime": timed_lines[0]["start"],
            "EndTime": max(
                (
                    entry["end"]
                    if entry["end"] is not None
                    else entry["start"] + 4.0
                )
                for entry in timed_lines
            ),
            "Content": content_items,
            "source": "manual",
        }
        if songwriters:
            result["SongWriters"] = songwriters
        if any(entry["roman"] for entry in timed_lines):
            result["HasTransliterations"] = True
        return result

    if has_any_timed:
        timed_lines = [entry for entry in parsed_lines if entry["start"] is not None]
        timed_lines.sort(key=lambda item: item["start"])
        content_items = []
        for idx, entry in enumerate(timed_lines):
            start = entry["start"]
            end = entry["end"]
            if end is None:
                next_start = timed_lines[idx + 1]["start"] if idx + 1 < len(timed_lines) else None
                end = next_start if (next_start is not None and next_start > start) else start + 4.0
            vocal = {
                "Type": "Vocal",
                "OppositeAligned": entry["opposite"],
                "Text": entry["text"],
                "StartTime": start,
                "EndTime": max(start, end),
            }
            if entry["roman"]:
                vocal["TransliteratedText"] = entry["roman"]
            content_items.append(vocal)
        result = {
            "Type": "Line",
            "StartTime": content_items[0]["StartTime"],
            "EndTime": max(item["EndTime"] for item in content_items),
            "Content": content_items,
            "source": "manual",
        }
        if songwriters:
            result["SongWriters"] = songwriters
        if any(entry["roman"] for entry in timed_lines):
            result["HasTransliterations"] = True
        return result

    static_lines: list[dict[str, Any]] = []
    for entry in parsed_lines:
        line_obj: dict[str, Any] = {"Text": entry["text"]}
        if entry["roman"]:
            line_obj["TransliteratedText"] = entry["roman"]
        static_lines.append(line_obj)
    result = {
        "Type": "Static",
        "Lines": static_lines,
        "source": "manual",
    }
    if songwriters:
        result["SongWriters"] = songwriters
    if any(entry["roman"] for entry in parsed_lines):
        result["HasTransliterations"] = True
    return result


def _parse_enhanced_lrc_tokens(
    body_text: str,
    line_start: float,
    offset_sec: float,
) -> list[dict[str, Any]]:
    """Split an Enhanced LRC line containing `<mm:ss.xx>` markers into timed syllable entries."""
    matches = list(_ELRC_TIME_RE.finditer(body_text))
    if not matches:
        return []

    raw_segments: list[tuple[str, float]] = []
    leading = body_text[: matches[0].start()]
    if leading.strip():
        raw_segments.append((leading, line_start))

    for idx, match in enumerate(matches):
        ts = max(0.0, _parse_lrc_timestamp(match.group(1), match.group(2), match.group(3)) - offset_sec)
        seg_start = match.end()
        seg_end = matches[idx + 1].start() if idx + 1 < len(matches) else len(body_text)
        seg_text = body_text[seg_start:seg_end]
        if seg_text:
            raw_segments.append((seg_text, ts))
        elif raw_segments and idx == len(matches) - 1:
            # Trailing `<mm:ss.xx>` marks the explicit end time of the last syllable.
            trailing_end = ts
            tokens: list[tuple[str, float, float, bool]] = []
            for s_idx, (txt, s_start) in enumerate(raw_segments):
                if s_idx + 1 < len(raw_segments):
                    s_end = max(s_start, raw_segments[s_idx + 1][1])
                else:
                    s_end = max(s_start, trailing_end)
                tokens.append((txt, s_start, s_end, False))
            return _build_syllables_with_spacing(tokens)

    tokens = []
    for s_idx, (txt, s_start) in enumerate(raw_segments):
        if s_idx + 1 < len(raw_segments):
            s_end = max(s_start, raw_segments[s_idx + 1][1])
        else:
            s_end = s_start + 1.5
        tokens.append((txt, s_start, s_end, False))
    return _build_syllables_with_spacing(tokens)


def _parse_lrc(content: str) -> dict[str, Any]:
    """Parse standard LRC or Enhanced LRC (ELRC) into Spicy Lyrics Syllable or Line format."""
    offset_sec = 0.0
    songwriters: list[str] = []
    entries: list[tuple[float, str]] = []

    for raw_line in content.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        time_matches = list(_LRC_TIME_RE.finditer(line))
        if not time_matches:
            tag_match = _LRC_TAG_RE.match(line)
            if tag_match:
                tag_name = tag_match.group(1).lower()
                tag_val = tag_match.group(2).strip()
                if tag_name == "offset":
                    try:
                        offset_sec = float(tag_val) / 1000.0
                    except ValueError:
                        pass
                elif tag_name in ("au", "by") and tag_val and tag_val not in songwriters:
                    songwriters.append(tag_val)
            continue

        lyric_text = line[time_matches[-1].end() :].strip()
        if not lyric_text:
            continue
        for tm in time_matches:
            ts = _parse_lrc_timestamp(tm.group(1), tm.group(2), tm.group(3))
            entries.append((ts, lyric_text))

    if not entries:
        raise ValueError("No timed lyric lines found in LRC")

    shifted_entries = [(max(0.0, round(ts - offset_sec, 4)), text) for ts, text in entries]
    shifted_entries.sort(key=lambda item: item[0])

    has_enhanced = any(_ELRC_TIME_RE.search(text) for _, text in shifted_entries)
    if has_enhanced:
        content_items: list[dict[str, Any]] = []
        for idx, (start, body_text) in enumerate(shifted_entries):
            next_start = shifted_entries[idx + 1][0] if idx + 1 < len(shifted_entries) else None
            syllables = _parse_enhanced_lrc_tokens(body_text, start, offset_sec)
            if syllables:
                # Clamp the final syllable's fallback end time to the next line's start when known.
                last_syl = syllables[-1]
                if not _ELRC_TIME_RE.findall(body_text[body_text.rfind(">") + 1 :] if ">" in body_text else "") and next_start is not None:
                    pass
                line_end = max(start, last_syl["EndTime"])
                if next_start is not None and next_start > start and not body_text.rstrip().endswith(">"):
                    last_syl["EndTime"] = round(max(last_syl["StartTime"], next_start), 4)
                    line_end = max(start, last_syl["EndTime"])
            else:
                clean_text = _ELRC_TIME_RE.sub("", body_text).strip()
                if not clean_text:
                    continue
                line_end = next_start if (next_start is not None and next_start > start) else start + 4.0
                syllables = [
                    {
                        "Text": clean_text,
                        "StartTime": start,
                        "EndTime": round(max(start, line_end), 4),
                        "IsPartOfWord": False,
                    }
                ]
            content_items.append(
                {
                    "Type": "Vocal",
                    "OppositeAligned": False,
                    "Lead": {
                        "StartTime": start,
                        "EndTime": round(max(start, line_end), 4),
                        "Syllables": syllables,
                    },
                }
            )
        if not content_items:
            raise ValueError("No timed lyric lines found in Enhanced LRC")
        result: dict[str, Any] = {
            "Type": "Syllable",
            "StartTime": content_items[0]["Lead"]["StartTime"],
            "EndTime": max(item["Lead"]["EndTime"] for item in content_items),
            "Content": content_items,
            "source": "manual",
        }
        if songwriters:
            result["SongWriters"] = songwriters
        return result

    line_items: list[dict[str, Any]] = []
    for idx, (start, text) in enumerate(shifted_entries):
        next_start = shifted_entries[idx + 1][0] if idx + 1 < len(shifted_entries) else None
        end = next_start if (next_start is not None and next_start > start) else start + 4.0
        line_items.append(
            {
                "Type": "Vocal",
                "OppositeAligned": False,
                "Text": text,
                "StartTime": start,
                "EndTime": round(max(start, end), 4),
            }
        )
    result = {
        "Type": "Line",
        "StartTime": line_items[0]["StartTime"],
        "EndTime": max(item["EndTime"] for item in line_items),
        "Content": line_items,
        "source": "manual",
    }
    if songwriters:
        result["SongWriters"] = songwriters
    return result


def _parse_spicy_json(content: str) -> dict[str, Any]:
    """Validate and unwrap a Spicy Lyrics JSON payload."""
    try:
        raw = json.loads(content)
    except json.JSONDecodeError as exc:
        raise ValueError(f"Invalid JSON lyrics payload: {exc}") from exc
    if not isinstance(raw, dict):
        raise ValueError("JSON lyrics payload must be an object")
    body = raw.get("Body") if isinstance(raw.get("Body"), dict) else raw
    raw_type = body.get("Type")
    if raw_type not in ("Syllable", "Line", "Static"):
        raise ValueError("JSON lyrics payload must have Type 'Syllable', 'Line', or 'Static'")

    if raw_type in ("Syllable", "Line"):
        items = body.get("Content")
        if not isinstance(items, list) or len(items) == 0:
            raise ValueError(f"JSON {raw_type} lyrics payload must contain a non-empty Content list")
    else:
        lines = body.get("Lines")
        if not isinstance(lines, list) or len(lines) == 0:
            raise ValueError("JSON Static lyrics payload must contain a non-empty Lines list")

    normalized = dict(body)
    normalized["source"] = "manual"
    return normalized


def _parse_plain_text(content: str) -> dict[str, Any]:
    """Convert plain-text lyrics lines into Spicy Lyrics Static format."""
    lines = [{"Text": line.strip()} for line in content.splitlines() if line.strip()]
    if not lines:
        raise ValueError("Lyrics text cannot be empty")
    return {
        "Type": "Static",
        "Lines": lines,
        "source": "manual",
    }


def parse_manual_lyrics(content: str, fmt: str = "auto") -> dict[str, Any]:
    """Parse TTML, LRC/ELRC, Spicy JSON, or plain-text lyrics into Spicy Lyrics Body format."""
    if not isinstance(content, str):
        raise ValueError("Lyrics content must be text")
    trimmed = content.lstrip("\ufeff").strip()
    if not trimmed:
        raise ValueError("Lyrics content cannot be empty")

    chosen = (fmt or "auto").strip().lower()
    if chosen == "auto":
        chosen = _detect_format(trimmed)

    if chosen == "json":
        return _parse_spicy_json(trimmed)
    if chosen == "ttml":
        return _parse_ttml(trimmed)
    if chosen == "lrc":
        return _parse_lrc(trimmed)
    if chosen == "text":
        return _parse_plain_text(trimmed)
    raise ValueError(f"Unsupported lyrics format: {fmt}")
