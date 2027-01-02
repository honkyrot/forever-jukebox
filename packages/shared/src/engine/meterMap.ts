import {
  clampTimeSignatureDenominator,
  clampTimeSignatureNumerator,
  formatTimeSignatureGrouping,
  parseTimeSignatureGrouping,
  resolveTimeSignatureAccentTier,
  resolveTimeSignaturePulseSpec,
  type MetronomeAccentTier,
  type TimeSignaturePulseSpec,
} from "./timeSignatureBranching";
import type { BarAlignmentMode, QuantumBase, Segment } from "./types";

export const MAX_METER_SECTIONS = 128;
export const MAX_METER_PATTERN_BARS = 64;
export const METER_SECTION_TIME_TOLERANCE_SEC = 0.08;
export const METER_ONSET_SNAP_BACK_SEC = 0.6;
export const METER_ONSET_SNAP_FORWARD_SEC = 1.5;
export const METER_CHANGE_HOLD_BEATS = 4;
export const METER_CHANGE_CLEAR_TIMEOUT_MS = 2600;

export interface MeterBarSpec {
  numerator: number;
  denominator: number;
  grouping?: number[] | string | null;
}

export interface MeterSection {
  /** Section start time in seconds on the track timeline (used when startBeat is unset). */
  startTimeSec: number;
  /** Optional 0-based beat index override (takes precedence over startTimeSec when valid). */
  startBeat?: number;
  /** Optional subdivision phase offset (e.g. 1 eighth-note half-beat for odd /8 transitions). */
  startSubdivision?: number;
  /** When true (used on curated approximate timestamps), snaps anchor beat to the nearest strong acoustic drop/onset. */
  snapToOnset?: boolean;
  numerator: number;
  denominator: number;
  grouping?: number[] | string | null;
  /** Optional one-shot introductory bar sequence played once before repeating the section's main meter/pattern. */
  leadIn?: MeterBarSpec[];
  /** Optional repeating multi-bar sequence within this section (e.g. 5/8 + 7/8). */
  pattern?: MeterBarSpec[];
  /** Optional short label (e.g. "Intro", "Guitar Solo", "23/8 Climax"). */
  label?: string;
}

export interface TrackMeterMap {
  id: string;
  title: string;
  artist: string;
  titleAliases?: string[];
  artistAliases?: string[];
  /** Require an artist match to prevent false positives on common titles. */
  requireArtist?: boolean;
  recommendedAlignment?: BarAlignmentMode;
  note?: string;
  sections: MeterSection[];
}

export interface ResolvedMeterAtBeat {
  sectionIndex: number;
  section: MeterSection;
  barIndexInPattern: number;
  inLeadIn?: boolean;
  /** True on the downbeat immediately following a bar with a different meter inside leadIn/pattern. */
  isMeterSwitchDownbeat?: boolean;
  numerator: number;
  denominator: number;
  pulseSpec: TimeSignaturePulseSpec;
  positionInBar: number;
  accentTier: MetronomeAccentTier;
  meterLabel: string;
  groupingLabel: string;
  sectionLabel: string | null;
  firesTick: boolean;
  sectionSubdivisionsPerBeat: number;
}

export interface MeterShiftTrackerState {
  meterLabel: string | null;
  groupingLabel: string;
  sectionLabel: string | null;
  changed: boolean;
  beatsSinceChange: number;
}

export type MeterSegmentRef = Partial<
  Pick<
    Segment,
    | "start"
    | "loudness_start"
    | "loudness_max"
    | "loudness_max_time"
    | "pitches"
    | "timbre"
  >
>;

export type MeterBeatRef = Pick<QuantumBase, "which"> &
  Partial<Pick<QuantumBase, "start" | "duration" | "localWhich" | "trackIndex">> & {
    overlappingSegments?: readonly MeterSegmentRef[];
    oseg?: MeterSegmentRef | null;
  };

/**
 * Computes a non-negative remainder modulo `modulus`.
 */
function positiveMod(value: number, modulus: number): number {
  return ((value % modulus) + modulus) % modulus;
}

/**
 * Formats a time signature pair into its standard fraction text (e.g. "7/8").
 */
export function formatMeterLabel(
  numerator: number,
  denominator: number,
): string {
  return `${clampTimeSignatureNumerator(numerator)}/${clampTimeSignatureDenominator(denominator)}`;
}

/**
 * Formats a non-negative timestamp in seconds as `m:ss` (or `m:ss.d` when fractional).
 */
export function formatMeterTimestamp(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const roundedTenths = Math.round(safe * 10) / 10;
  const wholeSeconds = Math.floor(roundedTenths);
  const mins = Math.floor(wholeSeconds / 60);
  const secs = wholeSeconds % 60;
  const frac = Math.round((roundedTenths - wholeSeconds) * 10);
  const paddedSecs = String(secs).padStart(2, "0");
  return frac > 0 ? `${mins}:${paddedSecs}.${frac}` : `${mins}:${paddedSecs}`;
}

/**
 * Parses a user-entered timestamp ("1:07", "1:07.5", or raw seconds "67.5")
 * into non-negative seconds, returning null for invalid inputs.
 */
export function parseMeterTimestamp(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.includes(":")) {
    const parts = trimmed.split(":");
    if (parts.length !== 2 && parts.length !== 3) {
      return null;
    }
    const nums = parts.map((part) => Number(part.trim()));
    if (nums.some((n) => !Number.isFinite(n) || n < 0)) {
      return null;
    }
    if (parts.length === 2) {
      const [mins, secs] = nums;
      return Math.round((mins * 60 + secs) * 100) / 100;
    }
    const [hours, mins, secs] = nums;
    return Math.round((hours * 3600 + mins * 60 + secs) * 100) / 100;
  }
  const numeric = Number(trimmed);
  if (!Number.isFinite(numeric) || numeric < 0) {
    return null;
  }
  return Math.round(numeric * 100) / 100;
}

/**
 * Normalizes a single bar meter specification, clamping numerator/denominator
 * and preserving valid additive groupings as an integer array.
 */
function sanitizeMeterBarSpec(raw: unknown): MeterBarSpec | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const candidate = raw as Record<string, unknown>;
  if (
    typeof candidate.numerator !== "number" ||
    !Number.isFinite(candidate.numerator) ||
    typeof candidate.denominator !== "number" ||
    !Number.isFinite(candidate.denominator)
  ) {
    return null;
  }
  const numerator = clampTimeSignatureNumerator(candidate.numerator);
  const denominator = clampTimeSignatureDenominator(candidate.denominator);
  const spec = resolveTimeSignaturePulseSpec(numerator, denominator);
  const rawGrouping = candidate.grouping;
  const parsedGrouping =
    typeof rawGrouping === "string" || Array.isArray(rawGrouping)
      ? parseTimeSignatureGrouping(
          rawGrouping as string | readonly number[],
          spec.subdivisionsPerBar,
        )
      : null;
  return {
    numerator,
    denominator,
    ...(parsedGrouping ? { grouping: parsedGrouping } : {}),
  };
}

/**
 * Validates, clamps, and sorts a list of meter sections chronologically.
 */
export function normalizeMeterSections(
  sections?: readonly MeterSection[] | null,
): MeterSection[] {
  if (!Array.isArray(sections) || sections.length === 0) {
    return [];
  }
  const normalized: MeterSection[] = [];
  for (const raw of sections) {
    if (normalized.length >= MAX_METER_SECTIONS) {
      break;
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      continue;
    }
    const base = sanitizeMeterBarSpec(raw);
    if (!base) {
      continue;
    }
    const startTimeSec =
      typeof raw.startTimeSec === "number" &&
      Number.isFinite(raw.startTimeSec) &&
      raw.startTimeSec >= 0
        ? Math.round(raw.startTimeSec * 1000) / 1000
        : 0;
    const hasStartBeat =
      typeof raw.startBeat === "number" &&
      Number.isInteger(raw.startBeat) &&
      raw.startBeat >= 0;
    const startSubdivision =
      typeof raw.startSubdivision === "number" &&
      Number.isInteger(raw.startSubdivision) &&
      raw.startSubdivision > 0
        ? Math.min(3, raw.startSubdivision)
        : undefined;
    const snapToOnset = raw.snapToOnset === true ? true : undefined;
    const leadIn: MeterBarSpec[] = [];
    if (Array.isArray(raw.leadIn)) {
      for (const bar of raw.leadIn) {
        if (leadIn.length >= MAX_METER_PATTERN_BARS) {
          break;
        }
        const cleanBar = sanitizeMeterBarSpec(bar);
        if (cleanBar) {
          leadIn.push(cleanBar);
        }
      }
    }
    const pattern: MeterBarSpec[] = [];
    if (Array.isArray(raw.pattern)) {
      for (const bar of raw.pattern) {
        if (pattern.length >= MAX_METER_PATTERN_BARS) {
          break;
        }
        const cleanBar = sanitizeMeterBarSpec(bar);
        if (cleanBar) {
          pattern.push(cleanBar);
        }
      }
    }
    const label =
      typeof raw.label === "string" && raw.label.trim().length > 0
        ? raw.label.trim().slice(0, 64)
        : undefined;
    normalized.push({
      startTimeSec,
      ...(hasStartBeat ? { startBeat: raw.startBeat } : {}),
      ...(startSubdivision !== undefined ? { startSubdivision } : {}),
      ...(snapToOnset ? { snapToOnset } : {}),
      numerator: base.numerator,
      denominator: base.denominator,
      ...(base.grouping ? { grouping: base.grouping } : {}),
      ...(leadIn.length > 0 ? { leadIn } : {}),
      ...(pattern.length > 0 ? { pattern } : {}),
      ...(label ? { label } : {}),
    });
  }

  normalized.sort((a, b) => {
    if (a.startBeat !== undefined && b.startBeat !== undefined) {
      return a.startBeat - b.startBeat;
    }
    if (a.startTimeSec !== b.startTimeSec) {
      return a.startTimeSec - b.startTimeSec;
    }
    return (a.startBeat ?? -1) - (b.startBeat ?? -1);
  });
  return normalized;
}

/**
 * Parses a JSON meter-map payload (either a raw `MeterSection[]` array or an
 * object containing `{ sections: MeterSection[] }`).
 */
export function parseMeterSectionsJson(
  rawText: string,
): { ok: true; sections: MeterSection[] } | { ok: false; error: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: "Meter map JSON is empty." };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "Invalid JSON syntax." };
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed &&
        typeof parsed === "object" &&
        Array.isArray((parsed as { sections?: unknown }).sections)
      ? (parsed as { sections: unknown[] }).sections
      : null;
  if (!list) {
    return {
      ok: false,
      error: "Expected a JSON array of sections or an object with a sections array.",
    };
  }
  const sections = normalizeMeterSections(list as MeterSection[]);
  if (sections.length === 0) {
    return {
      ok: false,
      error: "No valid meter sections found (each entry needs numerator and denominator).",
    };
  }
  return { ok: true, sections };
}

/**
 * Serializes normalized meter sections into formatted JSON for copy/share workflows.
 */
export function serializeMeterSectionsJson(
  sections: readonly MeterSection[],
): string {
  return JSON.stringify(normalizeMeterSections(sections), null, 2);
}

// WeakMap cache for onset-snapped section anchor beat indices so 60fps
// Waveform rendering stays O(1) after the first lookup per (beats, section).
const snappedAnchorCache = new WeakMap<
  readonly MeterBeatRef[],
  WeakMap<MeterSection, Map<number, number>>
>();

/**
 * Summarizes a beat's peak loudness and mean timbre/chroma vectors from its
 * attack-portion overlapping segments (ignoring late-tail segments belonging
 * to the next beat's onset so silence-to-drop boundaries stay sharp).
 */
function summarizeBeatAcoustics(beat: MeterBeatRef | undefined): {
  hasData: boolean;
  loudness: number;
  timbre: number[] | null;
  pitches: number[] | null;
} {
  if (!beat) {
    return { hasData: false, loudness: -60, timbre: null, pitches: null };
  }
  const allSegs =
    beat.overlappingSegments && beat.overlappingSegments.length > 0
      ? beat.overlappingSegments
      : beat.oseg
        ? [beat.oseg]
        : [];
  if (allSegs.length === 0) {
    return { hasData: false, loudness: -60, timbre: null, pitches: null };
  }

  // Filter out trailing-edge segments starting in the final 35% of the beat
  // so an early attack on the next downbeat does not bleed backward into silence.
  const cutoffSec =
    typeof beat.start === "number" &&
    typeof beat.duration === "number" &&
    beat.duration > 0
      ? beat.start + beat.duration * 0.65
      : null;
  const filteredSegs =
    cutoffSec !== null
      ? allSegs.filter(
          (seg) =>
            typeof seg.start !== "number" ||
            !Number.isFinite(seg.start) ||
            seg.start < cutoffSec,
        )
      : allSegs;
  const segs = filteredSegs.length > 0 ? filteredSegs : [allSegs[0]];

  let maxLoud = -60;
  let hasLoud = false;
  const timbreSum = new Array<number>(6).fill(0);
  let timbreCount = 0;
  const pitchSum = new Array<number>(12).fill(0);
  let pitchCount = 0;

  for (const seg of segs) {
    // When a beat-aligned segment starts silent and only peaks inside the
    // trailing 35% of the beat, that peak belongs to the next beat's attack.
    const maxPeakBelongsToNextBeat =
      cutoffSec !== null &&
      typeof seg.start === "number" &&
      Number.isFinite(seg.start) &&
      typeof seg.loudness_max_time === "number" &&
      Number.isFinite(seg.loudness_max_time) &&
      seg.start + seg.loudness_max_time >= cutoffSec;
    const l =
      maxPeakBelongsToNextBeat &&
      typeof seg.loudness_start === "number" &&
      Number.isFinite(seg.loudness_start)
        ? seg.loudness_start
        : typeof seg.loudness_max === "number" &&
            Number.isFinite(seg.loudness_max)
          ? seg.loudness_max
          : typeof seg.loudness_start === "number" &&
              Number.isFinite(seg.loudness_start)
            ? seg.loudness_start
            : null;
    if (l !== null) {
      if (!hasLoud || l > maxLoud) {
        maxLoud = l;
      }
      hasLoud = true;
    }
    if (Array.isArray(seg.timbre) && seg.timbre.length >= 6) {
      for (let d = 0; d < 6; d += 1) {
        timbreSum[d] += seg.timbre[d] ?? 0;
      }
      timbreCount += 1;
    }
    if (Array.isArray(seg.pitches) && seg.pitches.length >= 12) {
      for (let d = 0; d < 12; d += 1) {
        pitchSum[d] += seg.pitches[d] ?? 0;
      }
      pitchCount += 1;
    }
  }
  return {
    hasData: hasLoud || timbreCount > 0 || pitchCount > 0,
    loudness: hasLoud ? maxLoud : -60,
    timbre: timbreCount > 0 ? timbreSum.map((v) => v / timbreCount) : null,
    pitches: pitchCount > 0 ? pitchSum.map((v) => v / pitchCount) : null,
  };
}

/**
 * Computes acoustic novelty between two consecutive beats (loudness attack and
 * audible timbre/chroma shift), rejecting silent or near-silent beats so tempo
 * jitter or room-noise MFCCs in silence never steal a section anchor.
 */
function beatOnsetNovelty(
  prev: MeterBeatRef | undefined,
  curr: MeterBeatRef | undefined,
): number {
  if (!prev || !curr) {
    return 0;
  }
  const a = summarizeBeatAcoustics(prev);
  const b = summarizeBeatAcoustics(curr);
  if (!a.hasData || !b.hasData) {
    return 0;
  }
  // Never snap a musical section entrance onto a silent/near-silent beat.
  if (b.loudness < -28) {
    return 0;
  }
  let score = 0;
  const loudJump = Math.max(0, Math.min(45, b.loudness - a.loudness));
  score += loudJump / 10;

  // Only add timbre/chroma novelty when both beats carry real audio energy
  // (room noise in silence produces arbitrary MFCC/chroma swings).
  if (a.loudness > -32) {
    if (a.timbre && b.timbre) {
      let sumSq = 0;
      for (let d = 0; d < 6; d += 1) {
        const diff = b.timbre[d] - a.timbre[d];
        sumSq += diff * diff;
      }
      score += Math.min(2.0, Math.sqrt(sumSq) / 42) * 0.55;
    }
    if (a.pitches && b.pitches) {
      let sumSq = 0;
      for (let d = 0; d < 12; d += 1) {
        const diff = b.pitches[d] - a.pitches[d];
        sumSq += diff * diff;
      }
      score += Math.min(1.5, Math.sqrt(sumSq)) * 0.45;
    }
  }
  if (
    b.loudness >= -22 &&
    typeof prev.duration === "number" &&
    typeof curr.duration === "number" &&
    prev.duration > 0.05 &&
    curr.duration > 0.05
  ) {
    const tempoRatio = Math.abs(Math.log2(curr.duration / prev.duration));
    if (tempoRatio >= 0.35) {
      score += Math.min(1.2, tempoRatio);
    }
  }
  return score;
}

/**
 * Resolves the raw nearest beat index at or after `section.startTimeSec`.
 */
function findNearestSectionStartBeat(
  section: MeterSection,
  beats: readonly MeterBeatRef[],
  trackIndex?: number,
): number {
  const targetTime = section.startTimeSec - METER_SECTION_TIME_TOLERANCE_SEC;
  if (trackIndex === undefined) {
    let lo = 0;
    let hi = beats.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const start = beats[mid]?.start;
      if (typeof start === "number" && Number.isFinite(start)) {
        if (start >= targetTime) {
          found = mid;
          hi = mid - 1;
        } else {
          lo = mid + 1;
        }
      } else {
        break;
      }
    }
    if (found >= 0) {
      return found;
    }
  }
  for (let i = 0; i < beats.length; i += 1) {
    const candidate = beats[i];
    if (
      trackIndex !== undefined &&
      candidate.trackIndex !== undefined &&
      candidate.trackIndex !== trackIndex
    ) {
      continue;
    }
    if (
      typeof candidate.start === "number" &&
      Number.isFinite(candidate.start) &&
      candidate.start >= targetTime
    ) {
      return i;
    }
  }
  return -1;
}

/**
 * Snaps an approximate curated section timestamp to the strongest acoustic
 * entrance beat within `[-0.85s, +1.65s]` so silent intro padding or rounded
 * timestamps lock onto the real downbeat attack.
 */
function snapSectionAnchorIndex(
  section: MeterSection,
  beats: readonly MeterBeatRef[],
  baseArrayIdx: number,
  trackIndex?: number,
): number {
  const winStart = Math.max(0, section.startTimeSec - METER_ONSET_SNAP_BACK_SEC);
  const winEnd = section.startTimeSec + METER_ONSET_SNAP_FORWARD_SEC;
  const baseNovelty =
    baseArrayIdx > 0 ? beatOnsetNovelty(beats[baseArrayIdx - 1], beats[baseArrayIdx]) : 0;

  let bestIdx = baseArrayIdx;
  let bestScore = baseNovelty;

  for (let i = 1; i < beats.length; i += 1) {
    const beat = beats[i];
    if (
      trackIndex !== undefined &&
      beat.trackIndex !== undefined &&
      beat.trackIndex !== trackIndex
    ) {
      continue;
    }
    const start = beat.start;
    if (typeof start !== "number" || !Number.isFinite(start)) {
      continue;
    }
    if (start < winStart) {
      continue;
    }
    if (start > winEnd) {
      break;
    }
    const prev = beats[i - 1];
    if (
      trackIndex !== undefined &&
      prev.trackIndex !== undefined &&
      prev.trackIndex !== trackIndex
    ) {
      continue;
    }
    const novelty = beatOnsetNovelty(prev, beat);
    const dt = start - section.startTimeSec;
    const proximity = Math.exp(-0.5 * (dt / 0.85) * (dt / 0.85));
    const weighted = novelty * (0.35 + 0.65 * proximity);
    if (weighted > bestScore) {
      bestScore = weighted;
      bestIdx = i;
    }
  }

  // Only override the baseline beat when a clearly stronger musical attack exists nearby.
  if (bestIdx !== baseArrayIdx && bestScore >= 1.1 && bestScore > baseNovelty * 1.35) {
    return bestIdx;
  }
  return baseArrayIdx;
}

/**
 * Resolves the 0-based beat index anchoring the start of `section` within a
 * track's beat array, preferring `section.startBeat` when specified and
 * optionally snapping curated approximate timestamps to the nearest strong onset.
 */
export function resolveSectionAnchorBeatIndex(
  section: MeterSection,
  beats?: readonly MeterBeatRef[] | null,
  trackIndex?: number,
): number {
  if (
    typeof section.startBeat === "number" &&
    Number.isInteger(section.startBeat) &&
    section.startBeat >= 0
  ) {
    return section.startBeat;
  }
  if (section.startTimeSec <= METER_SECTION_TIME_TOLERANCE_SEC) {
    return 0;
  }
  if (!beats || beats.length === 0) {
    return 0;
  }

  const cacheKey = trackIndex ?? -1;
  if (section.snapToOnset) {
    const bySection = snappedAnchorCache.get(beats);
    const cached = bySection?.get(section)?.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
  }

  const baseIdx = findNearestSectionStartBeat(section, beats, trackIndex);
  if (baseIdx < 0) {
    // Section starts past the end of this track's beat array; never match earlier beats.
    return beats.length;
  }

  const chosenIdx =
    section.snapToOnset && section.startTimeSec > 0.5
      ? snapSectionAnchorIndex(section, beats, baseIdx, trackIndex)
      : baseIdx;
  const chosenBeat = beats[chosenIdx];
  const resolved =
    typeof chosenBeat?.localWhich === "number" &&
    Number.isInteger(chosenBeat.localWhich)
      ? chosenBeat.localWhich
      : (chosenBeat?.which ?? chosenIdx);

  if (section.snapToOnset) {
    let bySection = snappedAnchorCache.get(beats);
    if (!bySection) {
      bySection = new WeakMap();
      snappedAnchorCache.set(beats, bySection);
    }
    let byTrack = bySection.get(section);
    if (!byTrack) {
      byTrack = new Map();
      bySection.set(section, byTrack);
    }
    byTrack.set(cacheKey, resolved);
  }
  return resolved;
}

/**
 * Finds the active `MeterSection` index for a given beat index and timestamp,
 * returning -1 when playback precedes the first defined section.
 */
export function resolveMeterSectionIndexForBeat(
  sections: readonly MeterSection[],
  beatIndex: number,
  beatTimeSec: number | null,
  beats?: readonly MeterBeatRef[] | null,
  trackIndex?: number,
  beatOffset = 0,
): number {
  let matched = -1;
  for (let i = 0; i < sections.length; i += 1) {
    const section = sections[i];
    if (
      typeof section.startBeat === "number" &&
      Number.isInteger(section.startBeat) &&
      section.startBeat >= 0
    ) {
      if (beatIndex >= section.startBeat + beatOffset) {
        matched = i;
      }
      continue;
    }
    if (section.snapToOnset && section.startTimeSec > 0.5 && beats && beats.length > 0) {
      const snappedAnchor =
        resolveSectionAnchorBeatIndex(section, beats, trackIndex) + beatOffset;
      if (beatIndex >= snappedAnchor) {
        matched = i;
      }
      continue;
    }
    if (beatTimeSec !== null && Number.isFinite(beatTimeSec)) {
      if (beatTimeSec >= section.startTimeSec - METER_SECTION_TIME_TOLERANCE_SEC) {
        matched = i;
      }
    } else if (section.startTimeSec <= METER_SECTION_TIME_TOLERANCE_SEC) {
      matched = i;
    }
  }
  return matched;
}

/**
 * Resolves the active meter, bar pattern step, subdivision position, and 3-tier
 * accent level at the given beat and subdivision within a `MeterSection[]` map.
 * Returns null when no section covers the beat (allowing fallback to default bars).
 */
export function resolveMeterAtBeat(
  sections: readonly MeterSection[] | null | undefined,
  beatIndex: number | null,
  beat: MeterBeatRef | null | undefined,
  beats?: readonly MeterBeatRef[] | null,
  beatOffset = 0,
  subdivisionIndex = 0,
): ResolvedMeterAtBeat | null {
  if (!sections || sections.length === 0) {
    return null;
  }

  const hasValidBeat =
    beatIndex !== null && Number.isInteger(beatIndex) && beatIndex >= 0;

  let sectionIndex: number;
  if (!hasValidBeat) {
    const first = sections[0];
    const startsAtBeginning =
      (first.startBeat === undefined || first.startBeat === 0) &&
      first.startTimeSec <= 0.5;
    if (!startsAtBeginning) {
      return null;
    }
    sectionIndex = 0;
  } else {
    const localIndex =
      typeof beat?.localWhich === "number" && Number.isInteger(beat.localWhich)
        ? beat.localWhich
        : beatIndex;
    const beatTimeSec =
      typeof beat?.start === "number" && Number.isFinite(beat.start)
        ? beat.start
        : null;
    sectionIndex = resolveMeterSectionIndexForBeat(
      sections,
      localIndex,
      beatTimeSec,
      beats,
      beat?.trackIndex,
      beatOffset,
    );
    if (sectionIndex < 0) {
      return null;
    }
  }

  const section = sections[sectionIndex];
  const leadInBars: MeterBarSpec[] =
    section.leadIn && section.leadIn.length > 0 ? section.leadIn : [];
  const mainBars: MeterBarSpec[] =
    section.pattern && section.pattern.length > 0
      ? section.pattern
      : [
          {
            numerator: section.numerator,
            denominator: section.denominator,
            grouping: section.grouping,
          },
        ];

  const leadInSpecs = leadInBars.map((bar) =>
    resolveTimeSignaturePulseSpec(bar.numerator, bar.denominator, bar.grouping),
  );
  const mainSpecs = mainBars.map((bar) =>
    resolveTimeSignaturePulseSpec(bar.numerator, bar.denominator, bar.grouping),
  );
  let sectionSubdivisionsPerBeat = 1;
  for (const spec of [...leadInSpecs, ...mainSpecs]) {
    if (spec.subdivisionsPerBeat > sectionSubdivisionsPerBeat) {
      sectionSubdivisionsPerBeat = spec.subdivisionsPerBeat;
    }
  }

  if (!hasValidBeat) {
    const firstBar = leadInBars[0] ?? mainBars[0];
    const firstSpec = leadInSpecs[0] ?? mainSpecs[0];
    return {
      sectionIndex,
      section,
      barIndexInPattern: 0,
      inLeadIn: leadInBars.length > 0,
      isMeterSwitchDownbeat: false,
      numerator: clampTimeSignatureNumerator(firstBar.numerator),
      denominator: clampTimeSignatureDenominator(firstBar.denominator),
      pulseSpec: firstSpec,
      positionInBar: 0,
      accentTier: "downbeat",
      meterLabel: formatMeterLabel(firstBar.numerator, firstBar.denominator),
      groupingLabel: formatTimeSignatureGrouping(firstSpec.groups),
      sectionLabel: section.label ?? null,
      firesTick: true,
      sectionSubdivisionsPerBeat,
    };
  }

  const localIndex =
    typeof beat?.localWhich === "number" && Number.isInteger(beat.localWhich)
      ? beat.localWhich
      : beatIndex;
  const anchorBeat = resolveSectionAnchorBeatIndex(
    section,
    beats,
    beat?.trackIndex,
  );
  const subIdx =
    Number.isInteger(subdivisionIndex) && subdivisionIndex > 0
      ? subdivisionIndex
      : 0;

  const toBarUnits = (spec: TimeSignaturePulseSpec) =>
    Math.max(
      1,
      Math.round(
        (spec.subdivisionsPerBar * sectionSubdivisionsPerBeat) /
          spec.subdivisionsPerBeat,
      ),
    );
  const leadInUnits = leadInSpecs.map(toBarUnits);
  const mainUnits = mainSpecs.map(toBarUnits);
  let totalLeadInUnits = 0;
  for (const units of leadInUnits) {
    totalLeadInUnits += units;
  }
  let cycleUnits = 0;
  for (const units of mainUnits) {
    cycleUnits += units;
  }

  const subOffset =
    typeof section.startSubdivision === "number" &&
    Number.isInteger(section.startSubdivision) &&
    section.startSubdivision > 0
      ? section.startSubdivision
      : 0;
  const elapsedUnits =
    (localIndex - anchorBeat - beatOffset) * sectionSubdivisionsPerBeat +
    subIdx -
    subOffset;

  let activeBar: MeterBarSpec;
  let activeSpec: TimeSignaturePulseSpec;
  let barIndexInPattern = 0;
  let remaining = 0;
  let inLeadIn = false;
  let prevMeterLabel: string | null = null;

  if (totalLeadInUnits > 0 && elapsedUnits >= 0 && elapsedUnits < totalLeadInUnits) {
    inLeadIn = true;
    remaining = elapsedUnits;
    for (let i = 0; i < leadInUnits.length; i += 1) {
      if (remaining < leadInUnits[i]) {
        barIndexInPattern = i;
        break;
      }
      remaining -= leadInUnits[i];
    }
    activeBar = leadInBars[barIndexInPattern];
    activeSpec = leadInSpecs[barIndexInPattern];
    if (barIndexInPattern > 0) {
      const prevBar = leadInBars[barIndexInPattern - 1];
      prevMeterLabel = formatMeterLabel(prevBar.numerator, prevBar.denominator);
    }
  } else {
    const mainElapsed = elapsedUnits - totalLeadInUnits;
    remaining = positiveMod(mainElapsed, Math.max(1, cycleUnits));
    for (let i = 0; i < mainUnits.length; i += 1) {
      if (remaining < mainUnits[i]) {
        barIndexInPattern = i;
        break;
      }
      remaining -= mainUnits[i];
    }
    activeBar = mainBars[barIndexInPattern];
    activeSpec = mainSpecs[barIndexInPattern];
    if (totalLeadInUnits > 0 && mainElapsed === 0) {
      const lastLeadIn = leadInBars[leadInBars.length - 1];
      prevMeterLabel = formatMeterLabel(
        lastLeadIn.numerator,
        lastLeadIn.denominator,
      );
    } else if (mainBars.length >= 2) {
      const prevBar =
        mainBars[positiveMod(barIndexInPattern - 1, mainBars.length)];
      prevMeterLabel = formatMeterLabel(prevBar.numerator, prevBar.denominator);
    }
  }

  const unitRatio = Math.max(
    1,
    Math.round(sectionSubdivisionsPerBeat / activeSpec.subdivisionsPerBeat),
  );
  const firesTick = remaining % unitRatio === 0;
  const positionInBar = Math.min(
    activeSpec.subdivisionsPerBar - 1,
    Math.floor(remaining / unitRatio),
  );
  const meterLabel = formatMeterLabel(activeBar.numerator, activeBar.denominator);
  const isMeterSwitchDownbeat =
    firesTick &&
    positionInBar === 0 &&
    prevMeterLabel !== null &&
    prevMeterLabel !== meterLabel;

  return {
    sectionIndex,
    section,
    barIndexInPattern,
    inLeadIn,
    isMeterSwitchDownbeat,
    numerator: clampTimeSignatureNumerator(activeBar.numerator),
    denominator: clampTimeSignatureDenominator(activeBar.denominator),
    pulseSpec: activeSpec,
    positionInBar,
    accentTier: resolveTimeSignatureAccentTier(
      positionInBar,
      activeSpec.groupStartIndices,
    ),
    meterLabel,
    groupingLabel: formatTimeSignatureGrouping(activeSpec.groups),
    sectionLabel: section.label ?? null,
    firesTick,
    sectionSubdivisionsPerBeat,
  };
}

/**
 * Creates an initial live meter-shift tracker state.
 */
export function createMeterShiftTrackerState(
  initialMeterLabel: string | null = null,
  initialGroupingLabel = "",
  initialSectionLabel: string | null = null,
): MeterShiftTrackerState {
  return {
    meterLabel: initialMeterLabel,
    groupingLabel: initialGroupingLabel,
    sectionLabel: initialSectionLabel,
    changed: false,
    beatsSinceChange: 0,
  };
}

/**
 * Advances the live meter-shift tracker on a beat boundary, highlighting when
 * the active meter or accent grouping changes and clearing after
 * `METER_CHANGE_HOLD_BEATS` stable beats.
 */
export function stepMeterShiftTracker(
  state: MeterShiftTrackerState,
  nextMeterLabel: string | null,
  nextGroupingLabel = "",
  nextSectionLabel: string | null = null,
): MeterShiftTrackerState {
  if (!nextMeterLabel) {
    return {
      meterLabel: null,
      groupingLabel: "",
      sectionLabel: null,
      changed: false,
      beatsSinceChange: 0,
    };
  }
  // Seed without flashing on the first reading after load/reset.
  if (state.meterLabel === null) {
    return {
      meterLabel: nextMeterLabel,
      groupingLabel: nextGroupingLabel,
      sectionLabel: nextSectionLabel,
      changed: false,
      beatsSinceChange: 0,
    };
  }
  const shifted =
    state.meterLabel !== nextMeterLabel ||
    state.groupingLabel !== nextGroupingLabel;
  if (shifted) {
    return {
      meterLabel: nextMeterLabel,
      groupingLabel: nextGroupingLabel,
      sectionLabel: nextSectionLabel,
      changed: true,
      beatsSinceChange: 0,
    };
  }
  const beatsSinceChange = state.changed ? state.beatsSinceChange + 1 : 0;
  const stillHighlighted =
    state.changed && beatsSinceChange < METER_CHANGE_HOLD_BEATS;
  return {
    meterLabel: nextMeterLabel,
    groupingLabel: nextGroupingLabel,
    sectionLabel: nextSectionLabel,
    changed: stillHighlighted,
    beatsSinceChange: stillHighlighted ? beatsSinceChange : 0,
  };
}

/**
 * Clears the transient meter-shift highlight flag while keeping the current label.
 */
export function clearMeterShiftFlag(
  state: MeterShiftTrackerState,
): MeterShiftTrackerState {
  if (!state.changed && state.beatsSinceChange === 0) {
    return state;
  }
  return {
    ...state,
    changed: false,
    beatsSinceChange: 0,
  };
}

export interface WaveformMeterGridConfig {
  mode: "auto" | "custom" | "off";
  numerator: number;
  denominator: number;
  grouping?: string | readonly number[] | null;
  beatOffset: number;
  meterSections?: readonly MeterSection[] | null;
  trackOffsets?: readonly number[];
}

export interface WaveformBeatGridLine {
  timeSec: number;
  accentTier: MetronomeAccentTier;
  isSubdivision: boolean;
  /** Short meter label (e.g. "12/8", "5/8") when this barline opens a shifting section. */
  meterTransitionLabel?: string | null;
}

export type WaveformGridBeatRef = Pick<QuantumBase, "which" | "start" | "duration"> & {
  localWhich?: number;
  trackIndex?: number;
  indexInParent?: number;
  parent?: {
    children?: readonly unknown[];
    prev?: { children?: readonly unknown[] } | null;
    next?: { children?: readonly unknown[] } | null;
  } | null;
  children?: readonly { start: number }[] | null;
  overlappingSegments?: readonly MeterSegmentRef[];
  oseg?: MeterSegmentRef | null;
};

/**
 * Resolves the timestamp for subdivision `sub` inside `beat`, preferring
 * analyzed tatum child timestamps when aligned to the subdivision count.
 */
function resolveGridSubdivisionTime(
  beat: WaveformGridBeatRef,
  sub: number,
  subdivisionsPerBeat: number,
): number {
  if (sub <= 0 || subdivisionsPerBeat <= 1) {
    return beat.start;
  }
  if (beat.children && beat.children.length === subdivisionsPerBeat) {
    const childStart = beat.children[sub]?.start;
    if (
      typeof childStart === "number" &&
      Number.isFinite(childStart) &&
      childStart > beat.start &&
      childStart < beat.start + beat.duration
    ) {
      return childStart;
    }
  }
  return beat.start + (beat.duration * sub) / subdivisionsPerBeat;
}

/**
 * Resolves the 3-tier vertical beatgrid lines (downbeat, additive group accent,
 * beat/subdivision) for one analyzed beat in Waveform Live Deck views so the
 * scrolling deck replicates the active BPM bar and shifting meter timelines.
 */
export function resolveWaveformBeatGridLines(
  beat: WaveformGridBeatRef,
  rawBeatIndex: number,
  rawBeats: readonly WaveformGridBeatRef[] | null | undefined,
  config?: WaveformMeterGridConfig | null,
): WaveformBeatGridLine[] {
  if (!config || config.mode === "off") {
    return [
      {
        timeSec: beat.start,
        accentTier: beat.indexInParent === 0 ? "downbeat" : "beat",
        isSubdivision: false,
      },
    ];
  }

  const offset =
    beat.trackIndex !== undefined &&
    beat.trackIndex > 0 &&
    config.trackOffsets &&
    Number.isFinite(config.trackOffsets[beat.trackIndex])
      ? Math.round(config.trackOffsets[beat.trackIndex])
      : Number.isFinite(config.beatOffset)
        ? Math.round(config.beatOffset)
        : 0;
  const localIndex =
    typeof beat.localWhich === "number" && Number.isInteger(beat.localWhich)
      ? beat.localWhich
      : rawBeatIndex;

  if (config.mode === "custom") {
    const spec = resolveTimeSignaturePulseSpec(
      config.numerator,
      config.denominator,
      config.grouping,
    );
    const lines: WaveformBeatGridLine[] = [];
    for (let sub = 0; sub < spec.subdivisionsPerBeat; sub += 1) {
      const pos = positiveMod(
        (localIndex - offset) * spec.subdivisionsPerBeat + sub,
        spec.subdivisionsPerBar,
      );
      lines.push({
        timeSec: resolveGridSubdivisionTime(beat, sub, spec.subdivisionsPerBeat),
        accentTier: resolveTimeSignatureAccentTier(pos, spec.groupStartIndices),
        isSubdivision: sub > 0,
      });
    }
    return lines;
  }

  // Auto mode with an active single-track meter map (curated or user-pinned).
  if (
    config.meterSections &&
    config.meterSections.length > 0 &&
    (beat.trackIndex === undefined || beat.trackIndex === 0)
  ) {
    const first = resolveMeterAtBeat(
      config.meterSections,
      rawBeatIndex,
      beat,
      rawBeats,
      offset,
      0,
    );
    if (first) {
      const subs = first.sectionSubdivisionsPerBeat;
      const hasMultiBarCycle =
        (first.section.pattern?.length ?? 0) >= 2 ||
        (first.section.leadIn?.length ?? 0) >= 1;
      const showTransitionLabels =
        config.meterSections.length >= 2 || hasMultiBarCycle;
      const effectiveAnchor = showTransitionLabels
        ? resolveSectionAnchorBeatIndex(first.section, rawBeats, beat.trackIndex) +
          offset
        : -1;
      const anchorSub =
        typeof first.section.startSubdivision === "number" &&
        Number.isInteger(first.section.startSubdivision) &&
        first.section.startSubdivision > 0
          ? first.section.startSubdivision % subs
          : 0;
      const lines: WaveformBeatGridLine[] = [];
      for (let sub = 0; sub < subs; sub += 1) {
        const resolved =
          sub === 0
            ? first
            : resolveMeterAtBeat(
                config.meterSections,
                rawBeatIndex,
                beat,
                rawBeats,
                offset,
                sub,
              );
        if (!resolved || !resolved.firesTick) {
          continue;
        }
        const isSectionStart =
          showTransitionLabels &&
          sub === anchorSub &&
          localIndex === effectiveAnchor;
        lines.push({
          timeSec: resolveGridSubdivisionTime(beat, sub, subs),
          accentTier: resolved.accentTier,
          isSubdivision: sub > 0,
          ...(isSectionStart || resolved.isMeterSwitchDownbeat
            ? { meterTransitionLabel: resolved.meterLabel }
            : {}),
        });
      }
      if (lines.length > 0) {
        return lines;
      }
    }
  }

  // Auto mode fallback: follow analyzed per-bar downbeats, default additive
  // group accents for odd/compound bars, and emit barline meter labels when
  // Beat This! detects a shift in bar length between consecutive full bars.
  const rawBarLen = beat.parent?.children?.length;
  const hasValidBarLen =
    typeof rawBarLen === "number" &&
    Number.isInteger(rawBarLen) &&
    rawBarLen >= 2 &&
    rawBarLen <= 16;
  const barLen = hasValidBarLen ? rawBarLen : 4;
  const hasValidBarIdx =
    typeof beat.indexInParent === "number" &&
    Number.isInteger(beat.indexInParent) &&
    beat.indexInParent >= 0;
  const pos = hasValidBarIdx
    ? positiveMod(beat.indexInParent! - offset, barLen)
    : positiveMod(localIndex - offset, barLen);
  const spec = resolveTimeSignaturePulseSpec(barLen, 4, config.grouping);
  const accentTier = resolveTimeSignatureAccentTier(pos, spec.groupStartIndices);

  let meterTransitionLabel: string | null = null;
  if (hasValidBarLen && pos === 0 && offset === 0) {
    const prevLen = beat.parent?.prev?.children?.length;
    const hasValidPrevLen =
      typeof prevLen === "number" &&
      Number.isInteger(prevLen) &&
      prevLen >= 2 &&
      prevLen <= 16;
    const isTrailingPartialBar =
      beat.parent?.prev !== null &&
      beat.parent?.next === null &&
      hasValidPrevLen &&
      rawBarLen < prevLen;
    if (hasValidPrevLen && !isTrailingPartialBar && prevLen !== rawBarLen) {
      meterTransitionLabel = formatMeterLabel(rawBarLen, 4);
    }
  }

  return [
    {
      timeSec: beat.start,
      accentTier,
      isSubdivision: false,
      ...(meterTransitionLabel ? { meterTransitionLabel } : {}),
    },
  ];
}
