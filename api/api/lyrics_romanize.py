"""Fallback romanization for non-Latin lyrics when API transliterations are absent."""

from __future__ import annotations

import copy
import re
import threading
import unicodedata
from typing import Any, Iterable

from anyascii import anyascii
import pykakasi
from pypinyin import Style, lazy_pinyin

# Japanese iteration and lengthening marks that belong to Japanese runs when
# adjacent to Japanese text, and indicate non-Latin text on their own.
_JAPANESE_MARKS = frozenset(("ー", "々", "ゝ", "ゞ", "ヽ", "ヾ"))

# Closing / trailing punctuation that should stay attached to the preceding token.
_CLOSING_PUNCT = frozenset("!?,.;:)]}！？、。」』】）…~～'\"")
# Opening punctuation that should stay attached to the following token.
_OPENING_PUNCT = frozenset("([{\"「『【（'¿¡")

_CJK_PUNCT_TRANSLATION = str.maketrans(
    {
        "\u3000": " ",
        "、": ", ",
        "。": ".",
        "！": "!",
        "？": "?",
        "（": "(",
        "）": ")",
        "「": '"',
        "」": '"',
        "『": '"',
        "』": '"',
    }
)

_MORA_RE = re.compile(
    r"(?:[bcdfghjklmnpqrstvwxyz']*[aeiou]+|n(?![aeiouy])|[^aeiou]+)",
    re.IGNORECASE,
)

# Korean Hangul Jamo Revised Romanization tables.
_KO_LEADS = (
    "g",
    "kk",
    "n",
    "d",
    "tt",
    "r",
    "m",
    "b",
    "pp",
    "s",
    "ss",
    "",
    "j",
    "jj",
    "ch",
    "k",
    "t",
    "p",
    "h",
)
_KO_VOWELS = (
    "a",
    "ae",
    "ya",
    "yae",
    "eo",
    "e",
    "yeo",
    "ye",
    "o",
    "wa",
    "wae",
    "oe",
    "yo",
    "u",
    "wo",
    "we",
    "wi",
    "yu",
    "eu",
    "ui",
    "i",
)
_KO_TAILS = (
    "",
    "k",
    "k",
    "k",
    "n",
    "n",
    "n",
    "t",
    "l",
    "k",
    "m",
    "l",
    "l",
    "l",
    "p",
    "l",
    "m",
    "p",
    "p",
    "t",
    "t",
    "ng",
    "t",
    "t",
    "k",
    "t",
    "p",
    "t",
)

# Liaison lead consonant when a tail precedes initial ㅇ (lead index 11).
_KO_LIAISON_SINGLE = {
    1: "g",
    2: "kk",
    4: "n",
    7: "d",
    8: "r",
    16: "m",
    17: "b",
    19: "s",
    20: "ss",
    22: "j",
    23: "ch",
    24: "k",
    25: "t",
    26: "p",
}
# Complex coda tails split into (residual_tail, liaison_lead) before initial ㅇ.
_KO_LIAISON_DOUBLE = {
    3: ("k", "s"),
    5: ("n", "j"),
    6: ("n", "h"),
    9: ("l", "g"),
    10: ("l", "m"),
    11: ("l", "b"),
    12: ("l", "s"),
    13: ("l", "t"),
    14: ("l", "p"),
    15: ("l", "h"),
    18: ("p", "s"),
}

_KO_VELAR_TAILS = frozenset((1, 2, 3, 9, 24))
_KO_ALVEOLAR_TAILS = frozenset((4, 5, 6, 7, 19, 20, 22, 23, 25, 27))
_KO_STOP_ALVEOLAR_TAILS = frozenset((7, 19, 20, 22, 23, 25, 27))
_KO_BILABIAL_TAILS = frozenset((17, 18, 14, 26))
_KO_ASPIRABLE_LEADS = {0: "k", 3: "t", 7: "p", 12: "ch"}
_KO_ASPIRABLE_TAILS = {1: "k", 7: "t", 17: "p", 22: "ch"}

_KAKASI_LOCK = threading.Lock()
_KAKASI_INSTANCE: pykakasi.kakasi | None = None


def _get_kakasi() -> pykakasi.kakasi:
    """Lazily create and cache the shared pykakasi converter instance."""
    global _KAKASI_INSTANCE
    if _KAKASI_INSTANCE is None:
        with _KAKASI_LOCK:
            if _KAKASI_INSTANCE is None:
                _KAKASI_INSTANCE = pykakasi.kakasi()
    return _KAKASI_INSTANCE


def _is_kana(ch: str) -> bool:
    """Return True for Hiragana, Katakana, and halfwidth Katakana characters."""
    code = ord(ch)
    return (
        0x3040 <= code <= 0x309F
        or 0x30A0 <= code <= 0x30FF
        or 0x31F0 <= code <= 0x31FF
        or 0xFF65 <= code <= 0xFF9F
    )


def _is_han(ch: str) -> bool:
    """Return True for CJK Unified Ideographs and compatibility Han characters."""
    code = ord(ch)
    return (
        0x4E00 <= code <= 0x9FFF
        or 0x3400 <= code <= 0x4DBF
        or 0xF900 <= code <= 0xFAFF
        or 0x20000 <= code <= 0x2A6DF
    )


def _is_hangul_syllable(ch: str) -> bool:
    """Return True for precomposed Korean Hangul syllables (U+AC00..U+D7A3)."""
    code = ord(ch)
    return 0xAC00 <= code <= 0xD7A3


def _is_hangul_jamo(ch: str) -> bool:
    """Return True for standalone Korean Hangul Jamo and compatibility Jamo."""
    code = ord(ch)
    return 0x1100 <= code <= 0x11FF or 0x3130 <= code <= 0x318F


def is_non_latin_letter(ch: str) -> bool:
    """Return True when `ch` is a letter in a non-Latin script (or Japanese kana mark)."""
    if ord(ch) < 0x0250:
        return False
    if ch in _JAPANESE_MARKS:
        return True
    cat = unicodedata.category(ch)
    if cat not in ("Lu", "Ll", "Lt", "Lo"):
        return False
    return "LATIN" not in unicodedata.name(ch, "")


def contains_non_latin_script(text: str) -> bool:
    """Return True when `text` contains at least one non-Latin script letter."""
    return any(is_non_latin_letter(ch) for ch in text)


def _detect_prefer_japanese(texts: Iterable[str]) -> bool:
    """Return True when any text contains Japanese kana, indicating Japanese Han readings."""
    for text in texts:
        if any(_is_kana(ch) for ch in text):
            return True
    return False


def _decompose_hangul(ch: str) -> tuple[int, int, int]:
    """Decompose a precomposed Hangul syllable into (lead, vowel, tail) indices."""
    offset = ord(ch) - 0xAC00
    lead = offset // 588
    vowel = (offset % 588) // 28
    tail = offset % 28
    return lead, vowel, tail


def romanize_korean_syllables(word: str) -> list[str]:
    """Romanize a string of Hangul syllables using Revised Romanization, 1 output per syllable."""
    if not word:
        return []
    parts: list[tuple[int, int, int]] = [_decompose_hangul(ch) for ch in word]
    leads = [_KO_LEADS[l] for l, _, _ in parts]
    vowels = [_KO_VOWELS[v] for _, v, _ in parts]
    tails = [_KO_TAILS[t] for _, _, t in parts]

    for idx in range(len(parts) - 1):
        _, _, cur_tail = parts[idx]
        next_lead, next_vowel, _ = parts[idx + 1]

        # Liaison / palatalization when the next syllable starts with silent ㅇ (lead 11).
        if next_lead == 11 and cur_tail != 0:
            if cur_tail == 21:
                # Final ㅇ (ng) stays in coda position.
                pass
            elif cur_tail == 27:
                # Final ㅎ drops silently before a vowel.
                tails[idx] = ""
            elif cur_tail in (7, 25) and next_vowel == 20:
                # ㄷ/ㅌ before vowel 이 palatalize to j/ch.
                tails[idx] = ""
                leads[idx + 1] = "j" if cur_tail == 7 else "ch"
            elif cur_tail in _KO_LIAISON_DOUBLE:
                res_tail, liaised_lead = _KO_LIAISON_DOUBLE[cur_tail]
                tails[idx] = res_tail
                leads[idx + 1] = liaised_lead
            elif cur_tail in _KO_LIAISON_SINGLE:
                tails[idx] = ""
                leads[idx + 1] = _KO_LIAISON_SINGLE[cur_tail]
            continue

        # Aspiration when ㅎ combines with ㄱ/ㄷ/ㅂ/ㅈ across a syllable boundary.
        if cur_tail == 27 and next_lead in _KO_ASPIRABLE_LEADS:
            tails[idx] = ""
            leads[idx + 1] = _KO_ASPIRABLE_LEADS[next_lead]
            continue
        if cur_tail in _KO_ASPIRABLE_TAILS and next_lead == 18:
            tails[idx] = ""
            leads[idx + 1] = _KO_ASPIRABLE_TAILS[cur_tail]
            continue

        # Liquid assimilation: ㄴ+ㄹ, ㄹ+ㄴ, and ㄹ+ㄹ become l + l.
        if (cur_tail == 4 and next_lead == 5) or (cur_tail == 8 and next_lead in (2, 5)):
            tails[idx] = "l"
            leads[idx + 1] = "l"
            continue

        # Nasalization before ㄴ (lead 2) or ㅁ (lead 6).
        if next_lead in (2, 6):
            if cur_tail in _KO_VELAR_TAILS:
                tails[idx] = "ng"
            elif cur_tail in _KO_STOP_ALVEOLAR_TAILS:
                tails[idx] = "n"
            elif cur_tail in _KO_BILABIAL_TAILS:
                tails[idx] = "m"
            continue

        # Nasal assimilation of ㄹ (lead 5) after non-liquid, non-alveolar codas.
        if next_lead == 5 and cur_tail != 0:
            if cur_tail in _KO_VELAR_TAILS:
                tails[idx] = "ng"
                leads[idx + 1] = "n"
            elif cur_tail in _KO_BILABIAL_TAILS:
                tails[idx] = "m"
                leads[idx + 1] = "n"
            elif cur_tail in _KO_ALVEOLAR_TAILS and cur_tail != 4:
                tails[idx] = "n"
                leads[idx + 1] = "n"

    return [f"{leads[i]}{vowels[i]}{tails[i]}" for i in range(len(parts))]


def _classify_char_script(ch: str, *, prefer_japanese: bool) -> str:
    """Classify a single base character into 'ja', 'zh', 'ko', 'other', or 'passthrough'."""
    if _is_kana(ch):
        return "ja"
    if _is_han(ch):
        return "ja" if prefer_japanese else "zh"
    if ch in _JAPANESE_MARKS:
        return "ja"
    if _is_hangul_syllable(ch):
        return "ko"
    if _is_hangul_jamo(ch) or is_non_latin_letter(ch):
        return "other"
    return "passthrough"


def _segment_script_runs(text: str, *, prefer_japanese: bool) -> list[tuple[str, str]]:
    """Split `text` into contiguous `(script_kind, substring)` runs, keeping combining marks with their base."""
    runs: list[tuple[str, str]] = []
    cur_kind: str | None = None
    buf: list[str] = []

    for ch in text:
        cat = unicodedata.category(ch)
        # Keep non-spacing/spacing combining marks (Mn/Mc) attached to the current non-Latin run
        # so Indic matras, Arabic harakat, Thai tone marks, and Hebrew niqqud stay with their base letter.
        if cat in ("Mn", "Mc") and cur_kind is not None:
            buf.append(ch)
            continue

        kind = _classify_char_script(ch, prefer_japanese=prefer_japanese)
        if kind == cur_kind:
            buf.append(ch)
        else:
            if cur_kind is not None and buf:
                runs.append((cur_kind, "".join(buf)))
            cur_kind = kind
            buf = [ch]

    if cur_kind is not None and buf:
        runs.append((cur_kind, "".join(buf)))
    return runs


def _romanize_ja_tokens(run: str) -> list[tuple[str, str]]:
    """Convert a Japanese text run into `(orig, hepburn)` token pairs."""
    tokens: list[tuple[str, str]] = []
    for entry in _get_kakasi().convert(run):
        orig = str(entry.get("orig") or "")
        hepburn = str(entry.get("hepburn") or "").strip()
        if not hepburn and orig:
            hepburn = anyascii(orig).strip() or orig
        tokens.append((orig, hepburn))
    return tokens


def _romanize_zh_chars(run: str) -> list[str]:
    """Convert a Chinese Han run into tone-free Pinyin syllables (1 item per Han char)."""
    return lazy_pinyin(
        run,
        style=Style.NORMAL,
        errors=lambda segment: [anyascii(ch) or ch for ch in segment],
    )


def _romanize_run(kind: str, run: str) -> str:
    """Romanize a single homogeneous script run."""
    if kind == "ja":
        parts = [hepburn for _, hepburn in _romanize_ja_tokens(run) if hepburn]
        return " ".join(parts)
    if kind == "zh":
        parts = [p.strip() for p in _romanize_zh_chars(run) if p and p.strip()]
        return " ".join(parts)
    if kind == "ko":
        return "".join(romanize_korean_syllables(run))
    if kind == "other":
        converted = anyascii(run).strip()
        return converted if converted else run
    # Passthrough: normalize fullwidth CJK punctuation/spaces inside romanized lines.
    return run.translate(_CJK_PUNCT_TRANSLATION)


def _needs_join_space(left: str, right: str) -> bool:
    """Return True when concatenating two adjacent romanized runs requires a separating space."""
    if not left or not right:
        return False
    last_ch = left[-1]
    first_ch = right[0]
    if last_ch.isspace() or first_ch.isspace():
        return False
    if first_ch in _CLOSING_PUNCT or last_ch in _OPENING_PUNCT:
        return False
    return last_ch.isalnum() and first_ch.isalnum()


def _join_romanized_pieces(pieces: list[str]) -> str:
    """Join converted run pieces with clean spacing at alphanumeric/script boundaries."""
    out = ""
    for piece in pieces:
        if not piece:
            continue
        if out and _needs_join_space(out, piece):
            out += " "
        out += piece
    # Collapse runs of spaces without altering intentional punctuation attachment.
    return re.sub(r" {2,}", " ", out).strip()


def romanize_text(text: str, *, prefer_japanese: bool = False) -> str:
    """Romanize non-Latin script runs in `text` while preserving Latin text and punctuation."""
    if not text or not contains_non_latin_script(text):
        return text
    runs = _segment_script_runs(text, prefer_japanese=prefer_japanese)
    pieces = [_romanize_run(kind, run) for kind, run in runs]
    return _join_romanized_pieces(pieces)


def _split_hepburn_across_syllables(hepburn: str, count: int) -> list[str]:
    """Split a single Japanese romaji token across `count` source syllables using mora boundaries."""
    if count <= 1:
        return [hepburn]
    if not hepburn:
        return [""] * count

    moras = [m.group(0) for m in _MORA_RE.finditer(hepburn) if m.group(0)]
    if len(moras) >= count:
        groups: list[str] = []
        total = len(moras)
        start = 0
        for idx in range(count):
            end = round(((idx + 1) * total) / count)
            if end <= start:
                end = start + 1
            remaining_groups = count - idx - 1
            if total - end < remaining_groups:
                end = total - remaining_groups
            groups.append("".join(moras[start:end]))
            start = end
        return groups

    if len(hepburn) >= count:
        groups = []
        total = len(hepburn)
        start = 0
        for idx in range(count):
            end = round(((idx + 1) * total) / count)
            if end <= start:
                end = start + 1
            remaining_groups = count - idx - 1
            if total - end < remaining_groups:
                end = total - remaining_groups
            groups.append(hepburn[start:end])
            start = end
        return groups

    # Ultra-short token fallback: distribute characters as far as available, repeat last/empty safely.
    return [hepburn[i] if i < len(hepburn) else "" for i in range(count)]


def _starts_with_closing_punct(text: str) -> bool:
    """Return True when the first non-space character is closing/trailing punctuation."""
    stripped = text.lstrip()
    return bool(stripped) and stripped[0] in _CLOSING_PUNCT


def _ends_with_alnum(text: str) -> bool:
    """Return True when the last non-space character is alphanumeric."""
    stripped = text.rstrip()
    return bool(stripped) and stripped[-1].isalnum()


def _starts_with_alnum(text: str) -> bool:
    """Return True when the first non-space character is alphanumeric."""
    stripped = text.lstrip()
    return bool(stripped) and stripped[0].isalnum()


def _assign_japanese_syllable_span(
    syllables: list[dict[str, Any]],
    span_indices: list[int],
) -> None:
    """Assign contextual pykakasi romaji across a contiguous span of Japanese syllables."""
    joined = "".join(str(syllables[i]["Text"]) for i in span_indices)
    tokens = _romanize_ja_tokens(joined)

    # Track character span [start, end) of each source syllable inside `joined`.
    syl_ranges: list[tuple[int, int, int]] = []
    cursor = 0
    for idx in span_indices:
        txt = str(syllables[idx]["Text"])
        syl_ranges.append((idx, cursor, cursor + len(txt)))
        cursor += len(txt)

    # Track character span [start, end) of each pykakasi token inside `joined`.
    tok_ranges: list[tuple[int, int, str]] = []
    tok_cursor = 0
    for orig, hepburn in tokens:
        if not orig:
            continue
        tok_ranges.append((tok_cursor, tok_cursor + len(orig), hepburn))
        tok_cursor += len(orig)

    # Map each token to the syllable range(s) it covers.
    per_syl_parts: dict[int, list[str]] = {idx: [] for idx in span_indices}
    part_of_word_override: dict[int, bool] = {}

    for tok_start, tok_end, hepburn in tok_ranges:
        covering = [
            idx
            for idx, s_start, s_end in syl_ranges
            if s_end > tok_start and s_start < tok_end
        ]
        if not covering:
            continue
        if len(covering) == 1:
            per_syl_parts[covering[0]].append(hepburn)
        else:
            split_chunks = _split_hepburn_across_syllables(hepburn, len(covering))
            for pos, syl_idx in enumerate(covering):
                chunk = split_chunks[pos]
                if chunk:
                    per_syl_parts[syl_idx].append(chunk)
                # Keep split compound syllables joined until the final syllable of the token.
                if pos < len(covering) - 1:
                    part_of_word_override[syl_idx] = True
                else:
                    part_of_word_override[syl_idx] = False

    for pos, syl_idx in enumerate(span_indices):
        syl = syllables[syl_idx]
        parts = [p for p in per_syl_parts[syl_idx] if p]
        rom = " ".join(parts).strip()
        if not rom:
            rom = romanize_text(str(syl["Text"]), prefer_japanese=True)
        syl["TransliteratedText"] = rom
        if syl_idx in part_of_word_override:
            syl["TransliteratedIsPartOfWord"] = part_of_word_override[syl_idx]
        else:
            # Separate adjacent Japanese word tokens unless followed by closing punctuation.
            next_syl_idx = span_indices[pos + 1] if pos + 1 < len(span_indices) else None
            if next_syl_idx is not None and _starts_with_closing_punct(str(syllables[next_syl_idx]["Text"])):
                syl["TransliteratedIsPartOfWord"] = True
            else:
                syl["TransliteratedIsPartOfWord"] = False


def _assign_chinese_syllable_span(
    syllables: list[dict[str, Any]],
    span_indices: list[int],
) -> None:
    """Assign phrase-aware pypinyin readings across a contiguous span of Han syllables."""
    joined = "".join(str(syllables[i]["Text"]) for i in span_indices)
    pinyins = _romanize_zh_chars(joined)

    cursor = 0
    for pos, syl_idx in enumerate(span_indices):
        syl = syllables[syl_idx]
        txt = str(syl["Text"])
        char_count = len(txt)
        char_pinyins = [
            p.strip()
            for p in pinyins[cursor : cursor + char_count]
            if p and p.strip()
        ]
        cursor += char_count
        rom = " ".join(char_pinyins).strip()
        if not rom:
            rom = romanize_text(txt, prefer_japanese=False)
        syl["TransliteratedText"] = rom
        next_syl_idx = span_indices[pos + 1] if pos + 1 < len(span_indices) else None
        if next_syl_idx is not None and _starts_with_closing_punct(str(syllables[next_syl_idx]["Text"])):
            syl["TransliteratedIsPartOfWord"] = True
        else:
            syl["TransliteratedIsPartOfWord"] = False


def _assign_korean_syllable_span(
    syllables: list[dict[str, Any]],
    span_indices: list[int],
) -> None:
    """Assign Revised Romanization across a contiguous span of Hangul syllables."""
    joined = "".join(str(syllables[i]["Text"]) for i in span_indices)
    rom_chars = romanize_korean_syllables(joined)
    cursor = 0
    for syl_idx in span_indices:
        syl = syllables[syl_idx]
        txt = str(syl["Text"])
        count = len(txt)
        syl["TransliteratedText"] = "".join(rom_chars[cursor : cursor + count])
        syl["TransliteratedIsPartOfWord"] = bool(syl.get("IsPartOfWord"))
        cursor += count


def _dominant_syllable_script(text: str, *, prefer_japanese: bool) -> str | None:
    """Identify the homogeneous non-Latin script for a syllable when all letters match one span type."""
    stripped = text.strip()
    if not stripped or not contains_non_latin_script(stripped):
        return None
    if all(_is_kana(ch) or _is_han(ch) or ch in _JAPANESE_MARKS for ch in stripped):
        return "ja" if prefer_japanese or any(_is_kana(ch) or ch in _JAPANESE_MARKS for ch in stripped) else "zh"
    if all(_is_hangul_syllable(ch) for ch in stripped):
        return "ko"
    return "other"


def _has_existing_group_transliteration(group: dict[str, Any]) -> bool:
    """Return True when a VocalGroup already carries API or manual transliterations."""
    group_trans = group.get("TransliteratedText")
    if isinstance(group_trans, str) and group_trans.strip():
        return True
    syllables = group.get("Syllables")
    if isinstance(syllables, list):
        for syl in syllables:
            if isinstance(syl, dict):
                syl_trans = syl.get("TransliteratedText")
                if isinstance(syl_trans, str) and syl_trans.strip():
                    return True
    return False


def _romanize_syllable_group(group: Any, *, prefer_japanese: bool) -> bool:
    """Populate fallback per-syllable romanization on a VocalGroup; returns True if modified."""
    if not isinstance(group, dict) or _has_existing_group_transliteration(group):
        return False
    raw_syllables = group.get("Syllables")
    if not isinstance(raw_syllables, list) or not raw_syllables:
        return False

    syllables = [s for s in raw_syllables if isinstance(s, dict) and isinstance(s.get("Text"), str) and s["Text"]]
    if not syllables:
        return False
    if not any(contains_non_latin_script(str(s["Text"])) for s in syllables):
        return False

    # Group contiguous syllables of the same CJK/Hangul script so multi-syllable
    # words receive contextual readings across syllable boundaries.
    idx = 0
    while idx < len(syllables):
        syl = syllables[idx]
        txt = str(syl["Text"])
        script = _dominant_syllable_script(txt, prefer_japanese=prefer_japanese)

        if script in ("ja", "zh", "ko"):
            span = [idx]
            while idx + 1 < len(syllables):
                # Keep Hangul assimilation strictly within IsPartOfWord chains;
                # CJK word tokenization handles both spaced and unspaced chains.
                if script == "ko" and not bool(syllables[idx].get("IsPartOfWord")):
                    break
                next_txt = str(syllables[idx + 1]["Text"])
                next_script = _dominant_syllable_script(next_txt, prefer_japanese=prefer_japanese)
                if next_script != script:
                    break
                idx += 1
                span.append(idx)

            if script == "ja":
                _assign_japanese_syllable_span(syllables, span)
            elif script == "zh":
                _assign_chinese_syllable_span(syllables, span)
            else:
                _assign_korean_syllable_span(syllables, span)
            idx += 1
            continue

        if contains_non_latin_script(txt):
            syl["TransliteratedText"] = romanize_text(txt, prefer_japanese=prefer_japanese)
            syl["TransliteratedIsPartOfWord"] = bool(syl.get("IsPartOfWord"))
        idx += 1

    # Ensure clean spacing at boundaries between Latin and non-Latin syllables
    # (e.g. "AI" with IsPartOfWord=True followed by "時代").
    for i in range(len(syllables) - 1):
        cur = syllables[i]
        nxt = syllables[i + 1]
        cur_txt = str(cur["Text"])
        nxt_txt = str(nxt["Text"])
        cur_non_latin = contains_non_latin_script(cur_txt)
        nxt_non_latin = contains_non_latin_script(nxt_txt)
        if cur_non_latin != nxt_non_latin and bool(cur.get("IsPartOfWord")):
            cur_display = str(cur.get("TransliteratedText") or cur_txt)
            nxt_display = str(nxt.get("TransliteratedText") or nxt_txt)
            if _ends_with_alnum(cur_display) and _starts_with_alnum(nxt_display):
                if "TransliteratedText" not in cur:
                    cur["TransliteratedText"] = cur_txt
                cur["TransliteratedIsPartOfWord"] = False

    return any(
        isinstance(s.get("TransliteratedText"), str) and bool(s["TransliteratedText"].strip())
        for s in syllables
    )


def _iter_lyrics_texts(body: dict[str, Any]) -> Iterable[str]:
    """Yield all raw lyric text fragments from a Spicy Lyrics Body payload."""
    raw_type = body.get("Type")
    if raw_type == "Syllable":
        for item in body.get("Content") or []:
            if not isinstance(item, dict) or item.get("Type") != "Vocal":
                continue
            groups: list[Any] = [item.get("Lead")]
            bg = item.get("Background")
            if isinstance(bg, list):
                groups.extend(bg)
            for grp in groups:
                if isinstance(grp, dict) and isinstance(grp.get("Syllables"), list):
                    for syl in grp["Syllables"]:
                        if isinstance(syl, dict) and isinstance(syl.get("Text"), str):
                            yield syl["Text"]
    elif raw_type == "Line":
        for item in body.get("Content") or []:
            if isinstance(item, dict) and item.get("Type") == "Vocal" and isinstance(item.get("Text"), str):
                yield item["Text"]
    elif raw_type == "Static":
        for item in body.get("Lines") or []:
            if isinstance(item, dict) and isinstance(item.get("Text"), str):
                yield item["Text"]


def _needs_fallback_romanization(body: dict[str, Any]) -> bool:
    """Return True when at least one non-Latin item lacks transliteration."""
    raw_type = body.get("Type")
    if raw_type == "Syllable":
        for item in body.get("Content") or []:
            if not isinstance(item, dict) or item.get("Type") != "Vocal":
                continue
            groups: list[Any] = [item.get("Lead")]
            bg = item.get("Background")
            if isinstance(bg, list):
                groups.extend(bg)
            for grp in groups:
                if not isinstance(grp, dict) or _has_existing_group_transliteration(grp):
                    continue
                for syl in grp.get("Syllables") or []:
                    if isinstance(syl, dict) and isinstance(syl.get("Text"), str) and contains_non_latin_script(syl["Text"]):
                        return True
        return False

    if raw_type == "Line":
        for item in body.get("Content") or []:
            if not isinstance(item, dict) or item.get("Type") != "Vocal":
                continue
            existing = item.get("TransliteratedText")
            if isinstance(existing, str) and existing.strip():
                continue
            txt = item.get("Text")
            if isinstance(txt, str) and contains_non_latin_script(txt):
                return True
        return False

    if raw_type == "Static":
        for item in body.get("Lines") or []:
            if not isinstance(item, dict):
                continue
            existing = item.get("TransliteratedText")
            if isinstance(existing, str) and existing.strip():
                continue
            txt = item.get("Text")
            if isinstance(txt, str) and contains_non_latin_script(txt):
                return True
        return False

    return False


def ensure_lyrics_transliterations(body: dict[str, Any]) -> dict[str, Any]:
    """Populate fallback romanization for non-Latin lyrics when API transliterations are absent."""
    if not isinstance(body, dict):
        return body
    raw_type = body.get("Type")
    if raw_type not in ("Syllable", "Line", "Static"):
        return body
    if not _needs_fallback_romanization(body):
        return body

    prefer_japanese = _detect_prefer_japanese(_iter_lyrics_texts(body))
    enriched = copy.deepcopy(body)
    added = False

    if raw_type == "Syllable":
        for item in enriched.get("Content") or []:
            if not isinstance(item, dict) or item.get("Type") != "Vocal":
                continue
            if _romanize_syllable_group(item.get("Lead"), prefer_japanese=prefer_japanese):
                added = True
            bg = item.get("Background")
            if isinstance(bg, list):
                for bg_group in bg:
                    if _romanize_syllable_group(bg_group, prefer_japanese=prefer_japanese):
                        added = True
    elif raw_type == "Line":
        for item in enriched.get("Content") or []:
            if not isinstance(item, dict) or item.get("Type") != "Vocal":
                continue
            existing = item.get("TransliteratedText")
            if isinstance(existing, str) and existing.strip():
                continue
            txt = item.get("Text")
            if isinstance(txt, str) and contains_non_latin_script(txt):
                item["TransliteratedText"] = romanize_text(txt, prefer_japanese=prefer_japanese)
                added = True
    elif raw_type == "Static":
        for item in enriched.get("Lines") or []:
            if not isinstance(item, dict):
                continue
            existing = item.get("TransliteratedText")
            if isinstance(existing, str) and existing.strip():
                continue
            txt = item.get("Text")
            if isinstance(txt, str) and contains_non_latin_script(txt):
                item["TransliteratedText"] = romanize_text(txt, prefer_japanese=prefer_japanese)
                added = True

    if added:
        enriched["HasTransliterations"] = True
    return enriched
