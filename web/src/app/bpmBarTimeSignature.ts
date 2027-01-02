import {
  clampTimeSignatureDenominator,
  clampTimeSignatureNumerator,
  clampTimeSignatureTrackOffset,
  DEFAULT_TIME_SIGNATURE_DENOMINATOR,
  DEFAULT_TIME_SIGNATURE_NUMERATOR,
  findCuratedMeterMap,
  formatMeterLabel,
  formatTimeSignatureGrouping,
  MAX_CUSTOM_METER_PRESETS,
  normalizeMeterSections,
  resolveMeterAtBeat,
  resolveTimeSignatureAccentTier,
  resolveTimeSignatureBeatPosition,
  resolveTimeSignatureBranchStepBeats,
  resolveTimeSignaturePulseSpec,
  sanitizeCustomMeterPreset,
  type BarAlignmentMode,
  type CustomMeterPreset,
  type MeterSection,
  type MetronomeAccentTier,
  type QuantumBase,
  type TimeSignatureBranchMode,
  type TrackMeterMap,
  type WaveformMeterGridConfig,
} from "@forever-jukebox/shared";
import type { ServerMeterMapPin } from "@forever-jukebox/shared/ui/MeterMapEditor";
import {
  DEFAULT_METRONOME_BEAT_OFFSET,
  MAX_REASONABLE_BAR_BEATS,
  isMetronomeDownbeat,
  resolveBeatsPerBar,
  type MetronomeScheduledTick,
} from "@forever-jukebox/shared/audio/MetronomeOverlayService";

const BPM_BAR_MODE_STORAGE_KEY = "fj-bpm-bar-ts-mode";
const BPM_BAR_NUM_STORAGE_KEY = "fj-bpm-bar-ts-num";
const BPM_BAR_DEN_STORAGE_KEY = "fj-bpm-bar-ts-den";
const BPM_BAR_GROUPING_STORAGE_KEY = "fj-bpm-bar-ts-grouping";
const BPM_BAR_OFFSET_STORAGE_KEY = "fj-bpm-bar-ts-offset";
const BPM_BAR_STYLE_STORAGE_KEY = "fj-bpm-bar-style";
const HERO_TITLE_BPM_SYNC_STORAGE_KEY = "fj-hero-title-bpm-sync";
const SIMILARITY_RESTRICT_STORAGE_KEY = "fj-ts-similarity-restrict";
const METER_MAP_OVERRIDES_STORAGE_KEY = "fj-meter-map-overrides";
const METER_MAP_CUSTOM_PRESETS_STORAGE_KEY = "fj-meter-map-custom-presets";

export type BpmBarTimeSignatureMode = "auto" | "off" | "custom";
export type BpmBarStyle = "pulse" | "smooth" | "smooth-pulse";
export type HeroTitlePulseKind = "light" | "strong" | null;

export const DEFAULT_BPM_BAR_TIME_SIGNATURE_MODE: BpmBarTimeSignatureMode =
  "auto";
export const DEFAULT_BPM_BAR_STYLE: BpmBarStyle = "pulse";
export const DEFAULT_BPM_BAR_SMOOTH_DURATION_MS = 500;
export const MIN_BPM_BAR_SMOOTH_DURATION_MS = 50;
export const MAX_BPM_BAR_SMOOTH_DURATION_MS = 8000;
export const MAX_BPM_BAR_SEGMENTS = 24;
export const MAX_STORED_BPM_BAR_OFFSETS = 500;
export const MAX_STORED_SIMILARITY_RESTRICT_TRACKS = 500;
export const MAX_STORED_METER_MAP_TRACKS = 200;

export interface StoredTimeSignatureSimilarityRestrict {
  numerator: number;
  denominator: number;
}

export type StoredTrackMeterMapOverride =
  | { disabled: true }
  | { useCurated: true }
  | { disabled?: false; useCurated?: false; sections: MeterSection[] };

export interface ResolvedTrackMeterMapState {
  source: "user" | "admin" | "curated" | "none";
  sections: MeterSection[];
  curatedEntry: TrackMeterMap | null;
  curatedDisabled: boolean;
  adminPin: ServerMeterMapPin | null;
  adminPinDisabled: boolean;
}

export interface HudMeterReadout {
  label: string | null;
  groupingLabel: string;
  sectionLabel: string | null;
}

export type BpmBarPulseBeat = Pick<
  QuantumBase,
  "which" | "localWhich" | "trackIndex" | "indexInParent" | "parent"
> &
  Partial<Pick<QuantumBase, "start" | "duration" | "children">>;

export interface BpmBarSmoothAnimation {
  fromFraction: number;
  toFraction: number;
  durationMs: number;
  isDownbeat: boolean;
}

export interface BpmBarTimeSignatureInput {
  bpmBarTimeSignatureMode: BpmBarTimeSignatureMode;
  bpmBarNumerator: number;
  bpmBarDenominator: number;
  bpmBarGrouping?: string;
  bpmBarBeatOffset: number;
  multiTrackEnabled: boolean;
  coverSyncEnabled: boolean;
  timeSignatureBranchingEnabled: boolean;
  timeSignatureBranchMode: TimeSignatureBranchMode;
  timeSignatureNumerator: number;
  timeSignatureDenominator: number;
  timeSignatureTrackOffsets: readonly number[];
  timeSignatureSimilarityRestrictEnabled: boolean;
  timeSignatureSimilarityNumerator: number;
  timeSignatureSimilarityDenominator: number;
  barAlignmentMode?: BarAlignmentMode;
  meterSections?: readonly MeterSection[] | null;
  metronomeEnabled: boolean;
  metronomeDetectedBeatsPerBar: number;
}

export interface BpmBarSegmentState {
  segmentCount: number | null;
  activeSegmentIndex: number | null;
}

export interface BpmBarPulseLayout extends BpmBarSegmentState {
  subdivisionsPerBeat: number;
  groups: number[] | null;
  groupStartIndices: number[];
  accentTier: MetronomeAccentTier | null;
  meterLabel: string | null;
  groupingLabel: string;
  sectionLabel: string | null;
  fromMeterMap: boolean;
  firesTick: boolean;
}

export interface BpmBarScheduledBeatTick extends MetronomeScheduledTick {
  subdivisionIndex: number;
  segmentIndex: number | null;
  segmentCount?: number | null;
  meterLabel?: string | null;
  groupingLabel?: string;
  sectionLabel?: string | null;
}

export interface EffectiveMetronomeConfig {
  beatsPerBarOverride: number | null;
  beatOffset: number;
}

/**
 * Computes a non-negative remainder modulo `modulus`.
 */
function positiveMod(value: number, modulus: number): number {
  return ((value % modulus) + modulus) % modulus;
}

/**
 * Normalizes a persisted BPM bar time-signature mode string, defaulting to "auto".
 */
export function normalizeBpmBarTimeSignatureMode(
  raw?: string | null,
): BpmBarTimeSignatureMode {
  if (raw === "off" || raw === "custom") {
    return raw;
  }
  return DEFAULT_BPM_BAR_TIME_SIGNATURE_MODE;
}

/**
 * Reads the persisted BPM bar time-signature mode from localStorage.
 */
export function resolveStoredBpmBarTimeSignatureMode(): BpmBarTimeSignatureMode {
  if (typeof localStorage === "undefined") {
    return DEFAULT_BPM_BAR_TIME_SIGNATURE_MODE;
  }
  return normalizeBpmBarTimeSignatureMode(
    localStorage.getItem(BPM_BAR_MODE_STORAGE_KEY),
  );
}

/**
 * Persists the BPM bar time-signature mode to localStorage.
 */
export function storeBpmBarTimeSignatureMode(
  mode: BpmBarTimeSignatureMode,
): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  localStorage.setItem(
    BPM_BAR_MODE_STORAGE_KEY,
    normalizeBpmBarTimeSignatureMode(mode),
  );
}

/**
 * Normalizes a persisted BPM bar style string, defaulting to "pulse".
 */
export function normalizeBpmBarStyle(raw?: string | null): BpmBarStyle {
  if (raw === "smooth" || raw === "smooth-pulse") {
    return raw;
  }
  return DEFAULT_BPM_BAR_STYLE;
}

/**
 * Returns true when the given BPM bar style renders a continuous smooth fill.
 */
export function isSmoothBpmBarStyle(style: BpmBarStyle): boolean {
  return style === "smooth" || style === "smooth-pulse";
}

/**
 * Returns true when the given BPM bar style triggers beat pulse flashes.
 */
export function isPulseBpmBarStyle(style: BpmBarStyle): boolean {
  return style === "pulse" || style === "smooth-pulse";
}

/**
 * Reads the persisted BPM bar style from localStorage.
 */
export function resolveStoredBpmBarStyle(): BpmBarStyle {
  if (typeof localStorage === "undefined") {
    return DEFAULT_BPM_BAR_STYLE;
  }
  return normalizeBpmBarStyle(localStorage.getItem(BPM_BAR_STYLE_STORAGE_KEY));
}

/**
 * Persists the BPM bar style to localStorage.
 */
export function storeBpmBarStyle(style: BpmBarStyle): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  localStorage.setItem(BPM_BAR_STYLE_STORAGE_KEY, normalizeBpmBarStyle(style));
}

/**
 * Reads the persisted hero-title BPM sync toggle from localStorage, defaulting
 * to true when unset or inaccessible.
 */
export function resolveStoredHeroTitleBpmSyncEnabled(): boolean {
  if (typeof localStorage === "undefined") {
    return true;
  }
  try {
    return localStorage.getItem(HERO_TITLE_BPM_SYNC_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

/**
 * Persists the hero-title BPM sync toggle to localStorage.
 */
export function storeHeroTitleBpmSyncEnabled(enabled: boolean): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  try {
    localStorage.setItem(HERO_TITLE_BPM_SYNC_STORAGE_KEY, String(enabled));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

/**
 * Reads and clamps the persisted custom BPM bar numerator from localStorage.
 */
export function resolveStoredBpmBarNumerator(): number {
  if (typeof localStorage === "undefined") {
    return DEFAULT_TIME_SIGNATURE_NUMERATOR;
  }
  const raw = localStorage.getItem(BPM_BAR_NUM_STORAGE_KEY);
  if (!raw) {
    return DEFAULT_TIME_SIGNATURE_NUMERATOR;
  }
  return clampTimeSignatureNumerator(Number.parseInt(raw, 10));
}

/**
 * Persists the clamped custom BPM bar numerator to localStorage.
 */
export function storeBpmBarNumerator(numerator: number): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  localStorage.setItem(
    BPM_BAR_NUM_STORAGE_KEY,
    String(clampTimeSignatureNumerator(numerator)),
  );
}

/**
 * Reads and clamps the persisted custom BPM bar denominator from localStorage.
 */
export function resolveStoredBpmBarDenominator(): number {
  if (typeof localStorage === "undefined") {
    return DEFAULT_TIME_SIGNATURE_DENOMINATOR;
  }
  const raw = localStorage.getItem(BPM_BAR_DEN_STORAGE_KEY);
  if (!raw) {
    return DEFAULT_TIME_SIGNATURE_DENOMINATOR;
  }
  return clampTimeSignatureDenominator(Number.parseInt(raw, 10));
}

/**
 * Persists the clamped custom BPM bar denominator to localStorage.
 */
export function storeBpmBarDenominator(denominator: number): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  localStorage.setItem(
    BPM_BAR_DEN_STORAGE_KEY,
    String(clampTimeSignatureDenominator(denominator)),
  );
}

/**
 * Reads the persisted additive accent-grouping string (e.g. "2+2+3") from localStorage.
 */
export function resolveStoredBpmBarGrouping(): string {
  if (typeof localStorage === "undefined") {
    return "";
  }
  try {
    return (localStorage.getItem(BPM_BAR_GROUPING_STORAGE_KEY) ?? "").trim();
  } catch {
    return "";
  }
}

/**
 * Persists or clears the additive accent-grouping override in localStorage.
 */
export function storeBpmBarGrouping(grouping: string): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  const trimmed = grouping.trim();
  try {
    if (!trimmed) {
      localStorage.removeItem(BPM_BAR_GROUPING_STORAGE_KEY);
      return;
    }
    localStorage.setItem(BPM_BAR_GROUPING_STORAGE_KEY, trimmed);
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

/**
 * Parses the per-song beat-offset map from localStorage, ignoring legacy
 * scalar values or malformed entries.
 */
export function readStoredBpmBarOffsetMap(): Record<string, number> {
  if (typeof localStorage === "undefined") {
    return {};
  }
  const raw = localStorage.getItem(BPM_BAR_OFFSET_STORAGE_KEY);
  if (!raw) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const trimmedKey = key.trim();
      if (
        !trimmedKey ||
        typeof value !== "number" ||
        !Number.isFinite(value)
      ) {
        continue;
      }
      const clamped = clampTimeSignatureTrackOffset(value);
      if (clamped !== 0) {
        result[trimmedKey] = clamped;
      }
    }
    return result;
  } catch {
    return {};
  }
}

/**
 * Resolves the persisted beat offset for a specific track ID, defaulting to 0.
 */
export function resolveStoredBpmBarBeatOffsetForTrack(
  trackId?: string | null,
): number {
  const id = typeof trackId === "string" ? trackId.trim() : "";
  if (!id) {
    return DEFAULT_METRONOME_BEAT_OFFSET;
  }
  const map = readStoredBpmBarOffsetMap();
  return map[id] ?? DEFAULT_METRONOME_BEAT_OFFSET;
}

/**
 * Persists a clamped per-song beat offset under `fj-bpm-bar-ts-offset` (evicting
 * oldest entries past `MAX_STORED_BPM_BAR_OFFSETS` and removing zero entries).
 */
export function storeBpmBarBeatOffsetForTrack(
  trackId: string | null | undefined,
  offset: number,
): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  const id = typeof trackId === "string" ? trackId.trim() : "";
  if (!id) {
    return;
  }
  const map = readStoredBpmBarOffsetMap();
  delete map[id];
  const clamped = clampTimeSignatureTrackOffset(offset);
  if (clamped !== 0) {
    map[id] = clamped;
  }
  const keys = Object.keys(map);
  if (keys.length > MAX_STORED_BPM_BAR_OFFSETS) {
    for (let i = 0; i < keys.length - MAX_STORED_BPM_BAR_OFFSETS; i += 1) {
      delete map[keys[i]];
    }
  }
  if (Object.keys(map).length === 0) {
    localStorage.removeItem(BPM_BAR_OFFSET_STORAGE_KEY);
    return;
  }
  localStorage.setItem(BPM_BAR_OFFSET_STORAGE_KEY, JSON.stringify(map));
}

/**
 * Parses the per-song similarity-restriction map from localStorage, ignoring
 * malformed JSON or invalid entries.
 */
export function readStoredTimeSignatureSimilarityRestrictMap(): Record<
  string,
  StoredTimeSignatureSimilarityRestrict
> {
  if (typeof localStorage === "undefined") {
    return {};
  }
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(SIMILARITY_RESTRICT_STORAGE_KEY);
  } catch {
    return {};
  }
  if (!raw) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, StoredTimeSignatureSimilarityRestrict> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const trimmedKey = key.trim();
      if (
        !trimmedKey ||
        !value ||
        typeof value !== "object" ||
        Array.isArray(value)
      ) {
        continue;
      }
      const entry = value as Record<string, unknown>;
      if (
        typeof entry.numerator !== "number" ||
        !Number.isFinite(entry.numerator) ||
        typeof entry.denominator !== "number" ||
        !Number.isFinite(entry.denominator)
      ) {
        continue;
      }
      result[trimmedKey] = {
        numerator: clampTimeSignatureNumerator(entry.numerator),
        denominator: clampTimeSignatureDenominator(entry.denominator),
      };
    }
    return result;
  } catch {
    return {};
  }
}

/**
 * Resolves the persisted similarity-restriction time signature for a specific
 * track ID, returning null when disabled or unset.
 */
export function resolveStoredTimeSignatureSimilarityRestrictForTrack(
  trackId?: string | null,
): StoredTimeSignatureSimilarityRestrict | null {
  const id = typeof trackId === "string" ? trackId.trim() : "";
  if (!id) {
    return null;
  }
  const map = readStoredTimeSignatureSimilarityRestrictMap();
  return map[id] ?? null;
}

/**
 * Persists or clears the per-song similarity-restriction setting under
 * `fj-ts-similarity-restrict` (evicting oldest entries past
 * `MAX_STORED_SIMILARITY_RESTRICT_TRACKS`).
 */
export function storeTimeSignatureSimilarityRestrictForTrack(
  trackId: string | null | undefined,
  setting: StoredTimeSignatureSimilarityRestrict | null,
): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  const id = typeof trackId === "string" ? trackId.trim() : "";
  if (!id) {
    return;
  }
  const map = readStoredTimeSignatureSimilarityRestrictMap();
  // Delete before re-inserting so updated tracks move to the tail for LRU eviction.
  delete map[id];
  if (setting !== null) {
    map[id] = {
      numerator: clampTimeSignatureNumerator(setting.numerator),
      denominator: clampTimeSignatureDenominator(setting.denominator),
    };
  }
  const keys = Object.keys(map);
  if (keys.length > MAX_STORED_SIMILARITY_RESTRICT_TRACKS) {
    for (
      let i = 0;
      i < keys.length - MAX_STORED_SIMILARITY_RESTRICT_TRACKS;
      i += 1
    ) {
      delete map[keys[i]];
    }
  }
  try {
    if (Object.keys(map).length === 0) {
      localStorage.removeItem(SIMILARITY_RESTRICT_STORAGE_KEY);
      return;
    }
    localStorage.setItem(SIMILARITY_RESTRICT_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

/**
 * Parses per-track custom meter-map overrides from localStorage, ignoring
 * malformed JSON or invalid entries.
 */
export function readStoredTrackMeterMapOverrides(): Record<
  string,
  StoredTrackMeterMapOverride
> {
  if (typeof localStorage === "undefined") {
    return {};
  }
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(METER_MAP_OVERRIDES_STORAGE_KEY);
  } catch {
    return {};
  }
  if (!raw) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, StoredTrackMeterMapOverride> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const trimmedKey = key.trim();
      if (
        !trimmedKey ||
        !value ||
        typeof value !== "object" ||
        Array.isArray(value)
      ) {
        continue;
      }
      const entry = value as Record<string, unknown>;
      if (entry.disabled === true) {
        result[trimmedKey] = { disabled: true };
        continue;
      }
      if (entry.useCurated === true) {
        result[trimmedKey] = { useCurated: true };
        continue;
      }
      if (Array.isArray(entry.sections)) {
        const clean = normalizeMeterSections(entry.sections as MeterSection[]);
        if (clean.length > 0) {
          result[trimmedKey] = { sections: clean };
        }
      }
    }
    return result;
  } catch {
    return {};
  }
}

/**
 * Resolves the stored meter-map override for a track ID, returning null if unset.
 */
export function resolveStoredTrackMeterMapOverride(
  trackId?: string | null,
): StoredTrackMeterMapOverride | null {
  const id = typeof trackId === "string" ? trackId.trim() : "";
  if (!id) {
    return null;
  }
  const map = readStoredTrackMeterMapOverrides();
  return map[id] ?? null;
}

/**
 * Persists, disables, or clears a per-track meter-map override under
 * `fj-meter-map-overrides` with LRU eviction past `MAX_STORED_METER_MAP_TRACKS`.
 */
export function storeTrackMeterMapOverride(
  trackId: string | null | undefined,
  override: StoredTrackMeterMapOverride | null,
): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  const id = typeof trackId === "string" ? trackId.trim() : "";
  if (!id) {
    return;
  }
  const map = readStoredTrackMeterMapOverrides();
  delete map[id];
  if (override !== null) {
    if ("disabled" in override && override.disabled === true) {
      map[id] = { disabled: true };
    } else if ("useCurated" in override && override.useCurated === true) {
      map[id] = { useCurated: true };
    } else if ("sections" in override) {
      const clean = normalizeMeterSections(override.sections);
      if (clean.length > 0) {
        map[id] = { sections: clean };
      }
    }
  }
  const keys = Object.keys(map);
  if (keys.length > MAX_STORED_METER_MAP_TRACKS) {
    for (let i = 0; i < keys.length - MAX_STORED_METER_MAP_TRACKS; i += 1) {
      delete map[keys[i]];
    }
  }
  try {
    if (Object.keys(map).length === 0) {
      localStorage.removeItem(METER_MAP_OVERRIDES_STORAGE_KEY);
      return;
    }
    localStorage.setItem(METER_MAP_OVERRIDES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

/**
 * Reads saved reusable custom odd-meter presets from localStorage.
 */
export function readStoredCustomMeterPresets(): CustomMeterPreset[] {
  if (typeof localStorage === "undefined") {
    return [];
  }
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(METER_MAP_CUSTOM_PRESETS_STORAGE_KEY);
  } catch {
    return [];
  }
  if (!raw) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const clean: CustomMeterPreset[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      const sanitized = sanitizeCustomMeterPreset(item);
      if (sanitized && !seen.has(sanitized.id)) {
        seen.add(sanitized.id);
        clean.push(sanitized);
      }
      if (clean.length >= MAX_CUSTOM_METER_PRESETS) {
        break;
      }
    }
    return clean;
  } catch {
    return [];
  }
}

/**
 * Persists reusable custom odd-meter presets into localStorage.
 */
export function storeCustomMeterPresets(
  presets: readonly CustomMeterPreset[],
): CustomMeterPreset[] {
  const clean: CustomMeterPreset[] = [];
  const seen = new Set<string>();
  for (const item of presets) {
    const sanitized = sanitizeCustomMeterPreset(item);
    if (sanitized && !seen.has(sanitized.id)) {
      seen.add(sanitized.id);
      clean.push(sanitized);
    }
    if (clean.length >= MAX_CUSTOM_METER_PRESETS) {
      break;
    }
  }
  if (typeof localStorage !== "undefined") {
    try {
      if (clean.length === 0) {
        localStorage.removeItem(METER_MAP_CUSTOM_PRESETS_STORAGE_KEY);
      } else {
        localStorage.setItem(
          METER_MAP_CUSTOM_PRESETS_STORAGE_KEY,
          JSON.stringify(clean),
        );
      }
    } catch {
      // Ignore storage quota or privacy-mode errors.
    }
  }
  return clean;
}

/**
 * Upserts a custom odd-meter preset in localStorage and returns the updated list.
 */
export function upsertStoredCustomMeterPreset(preset: {
  id?: string;
  name: string;
  dsl?: string;
  sections: MeterSection[];
}): CustomMeterPreset[] {
  const sanitized = sanitizeCustomMeterPreset({
    ...preset,
    createdAt: new Date().toISOString(),
  });
  if (!sanitized) {
    return readStoredCustomMeterPresets();
  }
  const existing = readStoredCustomMeterPresets();
  const next = existing.filter((item) => item.id !== sanitized.id);
  next.push(sanitized);
  return storeCustomMeterPresets(next);
}

/**
 * Removes a custom odd-meter preset by id from localStorage.
 */
export function deleteStoredCustomMeterPreset(
  presetId: string,
): CustomMeterPreset[] {
  const existing = readStoredCustomMeterPresets();
  const next = existing.filter((item) => item.id !== presetId);
  return storeCustomMeterPresets(next);
}

/**
 * Resolves the effective meter-map state for a loaded track.
 * Priority:
 * 1. Local user custom sections (`source: "user"`).
 * 2. Explicit local bypass (`disabled: true`) -> audio-detected Beat This! bars.
 * 3. Explicit opt-in built-in curated preset (`useCurated: true`).
 * 4. Server admin-pinned map (`adminPin`) -> auto-activates for all listeners.
 * 5. Audio-detected Beat This! bars (`source: "none"`).
 */
export function resolveTrackMeterMapState(params: {
  trackId?: string | null;
  title?: string | null;
  artist?: string | null;
  filename?: string | null;
  adminPin?: ServerMeterMapPin | null;
}): ResolvedTrackMeterMapState {
  const curatedEntry = findCuratedMeterMap({
    title: params.title,
    artist: params.artist,
    filename: params.filename,
  });
  const normalizedAdminSections =
    params.adminPin && params.adminPin.sections.length > 0
      ? normalizeMeterSections(params.adminPin.sections)
      : [];
  const validAdminPin: ServerMeterMapPin | null =
    params.adminPin && normalizedAdminSections.length > 0
      ? {
          ...params.adminPin,
          sections: normalizedAdminSections,
        }
      : null;

  const stored = resolveStoredTrackMeterMapOverride(params.trackId);
  if (stored && "sections" in stored && stored.sections.length > 0) {
    return {
      source: "user",
      sections: stored.sections,
      curatedEntry,
      curatedDisabled: false,
      adminPin: validAdminPin,
      adminPinDisabled: false,
    };
  }
  if (stored && "disabled" in stored && stored.disabled) {
    return {
      source: "none",
      sections: [],
      curatedEntry,
      curatedDisabled: Boolean(curatedEntry),
      adminPin: validAdminPin,
      adminPinDisabled: Boolean(validAdminPin),
    };
  }
  if (stored && "useCurated" in stored && stored.useCurated && curatedEntry) {
    return {
      source: "curated",
      sections: normalizeMeterSections(curatedEntry.sections),
      curatedEntry,
      curatedDisabled: false,
      adminPin: validAdminPin,
      adminPinDisabled: Boolean(validAdminPin),
    };
  }
  if (validAdminPin) {
    return {
      source: "admin",
      sections: validAdminPin.sections,
      curatedEntry,
      curatedDisabled: false,
      adminPin: validAdminPin,
      adminPinDisabled: false,
    };
  }
  return {
    source: "none",
    sections: [],
    curatedEntry,
    curatedDisabled: Boolean(curatedEntry),
    adminPin: null,
    adminPinDisabled: false,
  };
}

/**
 * Resolves the active time signature when auto mode tracks similarity
 * restriction or multi-track time-signature branching.
 */
function resolveAutoTimeSignature(input: BpmBarTimeSignatureInput): {
  numerator: number;
  denominator: number;
} | null {
  const usesCustomSimilarityGrid =
    input.timeSignatureSimilarityRestrictEnabled ||
    input.barAlignmentMode === "custom";
  if (!input.multiTrackEnabled) {
    if (!usesCustomSimilarityGrid) {
      return null;
    }
    return {
      numerator: input.timeSignatureSimilarityNumerator,
      denominator: input.timeSignatureSimilarityDenominator,
    };
  }
  if (!input.timeSignatureBranchingEnabled && !usesCustomSimilarityGrid) {
    return null;
  }
  if (
    input.timeSignatureBranchingEnabled &&
    input.timeSignatureBranchMode === "overwrite"
  ) {
    return {
      numerator: input.timeSignatureNumerator,
      denominator: input.timeSignatureDenominator,
    };
  }
  if (usesCustomSimilarityGrid) {
    return {
      numerator: input.timeSignatureSimilarityNumerator,
      denominator: input.timeSignatureSimilarityDenominator,
    };
  }
  return {
    numerator: input.timeSignatureNumerator,
    denominator: input.timeSignatureDenominator,
  };
}

/**
 * Resolves the beat offset for the given beat's track in BPM-bar-driven modes
 * ("custom" or "auto" metronome), using `bpmBarBeatOffset` for track 0 and
 * `timeSignatureTrackOffsets` for secondary tracks.
 */
function resolveBpmBarBeatTrackOffset(
  input: BpmBarTimeSignatureInput,
  beat: BpmBarPulseBeat | null,
): number {
  if (beat?.trackIndex !== undefined && beat.trackIndex > 0) {
    return clampTimeSignatureTrackOffset(
      input.timeSignatureTrackOffsets[beat.trackIndex] ?? 0,
    );
  }
  return clampTimeSignatureTrackOffset(input.bpmBarBeatOffset);
}

/**
 * Resolves the beat offset for an active branching/restriction time signature,
 * falling back to the track-0 BPM bar offset when per-track offsets are unset.
 */
function resolveBeatTrackOffset(
  input: BpmBarTimeSignatureInput,
  beat: BpmBarPulseBeat | null,
): number {
  if (beat?.trackIndex !== undefined && beat.trackIndex > 0) {
    return clampTimeSignatureTrackOffset(
      input.timeSignatureTrackOffsets[beat.trackIndex] ?? 0,
    );
  }
  return clampTimeSignatureTrackOffset(
    input.timeSignatureTrackOffsets.length > 0
      ? (input.timeSignatureTrackOffsets[0] ?? input.bpmBarBeatOffset)
      : input.bpmBarBeatOffset,
  );
}

/**
 * Resolves the 0-based beat index within an active signature cycle, handling
 * multi-track Cover Sync alignment when enabled.
 */
function resolveActiveSignatureBeatPosition(
  input: BpmBarTimeSignatureInput,
  beatIndex: number,
  localIndex: number,
  beat: BpmBarPulseBeat | null,
  activeSig: { numerator: number; denominator: number },
  vizBeats?: readonly QuantumBase[] | null,
): number {
  if (
    input.multiTrackEnabled &&
    input.coverSyncEnabled &&
    beat?.trackIndex !== undefined &&
    beat.trackIndex > 0 &&
    vizBeats &&
    vizBeats.length > 0
  ) {
    const trackOffsets =
      input.timeSignatureTrackOffsets.length > 0
        ? input.timeSignatureTrackOffsets
        : [input.bpmBarBeatOffset];
    return resolveTimeSignatureBeatPosition(
      vizBeats,
      {
        which: beat.which ?? beatIndex,
        localWhich: beat.localWhich,
        trackIndex: beat.trackIndex,
      },
      {
        numerator: activeSig.numerator,
        denominator: activeSig.denominator,
        trackOffsets,
        useCoverSync: true,
      },
    );
  }
  const step = resolveTimeSignatureBranchStepBeats(
    activeSig.numerator,
    activeSig.denominator,
  );
  return positiveMod(localIndex - resolveBeatTrackOffset(input, beat), step);
}

/**
 * Resolves the effective metronome time-signature override and beat offset
 * driven by the BPM bar configuration.
 */
export function resolveEffectiveMetronomeConfig(
  input: BpmBarTimeSignatureInput,
): EffectiveMetronomeConfig {
  const beatOffset = clampTimeSignatureTrackOffset(input.bpmBarBeatOffset);
  if (input.bpmBarTimeSignatureMode === "custom") {
    const spec = resolveTimeSignaturePulseSpec(
      input.bpmBarNumerator,
      input.bpmBarDenominator,
      input.bpmBarGrouping,
    );
    return {
      beatsPerBarOverride: spec.subdivisionsPerBar,
      beatOffset,
    };
  }
  const activeSig = resolveAutoTimeSignature(input);
  if (activeSig) {
    const spec = resolveTimeSignaturePulseSpec(
      activeSig.numerator,
      activeSig.denominator,
      input.bpmBarGrouping,
    );
    return {
      beatsPerBarOverride: spec.subdivisionsPerBar,
      beatOffset,
    };
  }
  if (input.meterSections && input.meterSections.length > 0) {
    const opening = resolveMeterAtBeat(input.meterSections, null, null, null, 0, 0);
    if (opening) {
      return {
        beatsPerBarOverride: opening.pulseSpec.subdivisionsPerBar,
        beatOffset,
      };
    }
  }
  return {
    beatsPerBarOverride: null,
    beatOffset,
  };
}

/**
 * Resolves how many horizontal bar segments the BPM bar should split into,
 * or null when the BPM bar should flash as a single solid bar.
 * In "auto" mode without an explicit branching/restriction override, follows
 * any active track meter map before defaulting to the detected bar length.
 */
export function resolveBpmBarSegmentCount(
  input: BpmBarTimeSignatureInput,
): number | null {
  if (input.bpmBarTimeSignatureMode === "off") {
    return null;
  }
  if (input.bpmBarTimeSignatureMode === "custom") {
    const spec = resolveTimeSignaturePulseSpec(
      input.bpmBarNumerator,
      input.bpmBarDenominator,
      input.bpmBarGrouping,
    );
    return spec.subdivisionsPerBar >= 2
      ? Math.min(MAX_BPM_BAR_SEGMENTS, spec.subdivisionsPerBar)
      : null;
  }
  const activeSig = resolveAutoTimeSignature(input);
  if (activeSig) {
    const spec = resolveTimeSignaturePulseSpec(
      activeSig.numerator,
      activeSig.denominator,
      input.bpmBarGrouping,
    );
    return spec.subdivisionsPerBar >= 2
      ? Math.min(MAX_BPM_BAR_SEGMENTS, spec.subdivisionsPerBar)
      : null;
  }
  if (input.meterSections && input.meterSections.length > 0) {
    const opening = resolveMeterAtBeat(input.meterSections, null, null, null, 0, 0);
    if (opening) {
      return opening.pulseSpec.subdivisionsPerBar >= 2
        ? Math.min(MAX_BPM_BAR_SEGMENTS, opening.pulseSpec.subdivisionsPerBar)
        : null;
    }
  }
  // Fall back to the track's detected bar length (defaulting to 4/4) so "auto"
  // renders the segmented pulse style out of the box.
  const beatsPerBar = resolveBeatsPerBar(input.metronomeDetectedBeatsPerBar);
  return beatsPerBar >= 2 ? Math.min(MAX_BPM_BAR_SEGMENTS, beatsPerBar) : null;
}

/**
 * Resolves the full BPM bar pulse layout including subdivision density (/8, /16),
 * additive accent groups (e.g. [2, 2, 3]), group boundary indices, dynamic
 * meter-map sections, and 3-tier accent level for the active beat and subdivision.
 */
export function resolveBpmBarPulseLayout(
  input: BpmBarTimeSignatureInput,
  beatIndex: number | null,
  beat: BpmBarPulseBeat | null,
  vizBeats?: readonly QuantumBase[] | null,
  subdivisionIndex = 0,
): BpmBarPulseLayout {
  if (input.bpmBarTimeSignatureMode === "off") {
    return {
      segmentCount: null,
      activeSegmentIndex: null,
      subdivisionsPerBeat: 1,
      groups: null,
      groupStartIndices: [],
      accentTier: null,
      meterLabel: null,
      groupingLabel: "",
      sectionLabel: null,
      fromMeterMap: false,
      firesTick: true,
    };
  }

  const hasValidBeat =
    beatIndex !== null && Number.isInteger(beatIndex) && beatIndex >= 0;
  const localIndex = hasValidBeat
    ? typeof beat?.localWhich === "number" && Number.isInteger(beat.localWhich)
      ? beat.localWhich
      : beatIndex
    : 0;
  const subIdx =
    Number.isInteger(subdivisionIndex) && subdivisionIndex > 0
      ? subdivisionIndex
      : 0;

  if (input.bpmBarTimeSignatureMode === "custom") {
    const spec = resolveTimeSignaturePulseSpec(
      input.bpmBarNumerator,
      input.bpmBarDenominator,
      input.bpmBarGrouping,
    );
    const segmentCount =
      spec.subdivisionsPerBar >= 2
        ? Math.min(MAX_BPM_BAR_SEGMENTS, spec.subdivisionsPerBar)
        : null;
    const fitsGroups =
      spec.groups !== null &&
      segmentCount !== null &&
      spec.subdivisionsPerBar <= MAX_BPM_BAR_SEGMENTS;
    const groups = fitsGroups ? spec.groups : null;
    const groupStartIndices = fitsGroups ? [...spec.groupStartIndices] : [];
    const meterLabel = formatMeterLabel(
      input.bpmBarNumerator,
      input.bpmBarDenominator,
    );
    const groupingLabel = formatTimeSignatureGrouping(spec.groups);
    if (segmentCount === null || !hasValidBeat) {
      return {
        segmentCount,
        activeSegmentIndex: null,
        subdivisionsPerBeat: spec.subdivisionsPerBeat,
        groups,
        groupStartIndices,
        accentTier: null,
        meterLabel,
        groupingLabel,
        sectionLabel: null,
        fromMeterMap: false,
        firesTick: true,
      };
    }
    const offset = resolveBpmBarBeatTrackOffset(input, beat);
    const pos = positiveMod(
      (localIndex - offset) * spec.subdivisionsPerBeat + subIdx,
      spec.subdivisionsPerBar,
    );
    return {
      segmentCount,
      activeSegmentIndex: pos % segmentCount,
      subdivisionsPerBeat: spec.subdivisionsPerBeat,
      groups,
      groupStartIndices,
      accentTier: resolveTimeSignatureAccentTier(pos, spec.groupStartIndices),
      meterLabel,
      groupingLabel,
      sectionLabel: null,
      fromMeterMap: false,
      firesTick: true,
    };
  }

  const activeSig = resolveAutoTimeSignature(input);
  if (activeSig) {
    const spec = resolveTimeSignaturePulseSpec(
      activeSig.numerator,
      activeSig.denominator,
      input.bpmBarGrouping,
    );
    const segmentCount =
      spec.subdivisionsPerBar >= 2
        ? Math.min(MAX_BPM_BAR_SEGMENTS, spec.subdivisionsPerBar)
        : null;
    const fitsGroups =
      spec.groups !== null &&
      segmentCount !== null &&
      spec.subdivisionsPerBar <= MAX_BPM_BAR_SEGMENTS;
    const groups = fitsGroups ? spec.groups : null;
    const groupStartIndices = fitsGroups ? [...spec.groupStartIndices] : [];
    const meterLabel = formatMeterLabel(
      activeSig.numerator,
      activeSig.denominator,
    );
    const groupingLabel = formatTimeSignatureGrouping(spec.groups);
    if (segmentCount === null || !hasValidBeat) {
      return {
        segmentCount,
        activeSegmentIndex: null,
        subdivisionsPerBeat: spec.subdivisionsPerBeat,
        groups,
        groupStartIndices,
        accentTier: null,
        meterLabel,
        groupingLabel,
        sectionLabel: null,
        fromMeterMap: false,
        firesTick: true,
      };
    }
    let pos: number;
    if (spec.subdivisionsPerBeat > 1) {
      if (
        input.multiTrackEnabled &&
        input.coverSyncEnabled &&
        beat?.trackIndex !== undefined &&
        beat.trackIndex > 0 &&
        vizBeats &&
        vizBeats.length > 0
      ) {
        const beatPos = resolveActiveSignatureBeatPosition(
          input,
          beatIndex,
          localIndex,
          beat,
          activeSig,
          vizBeats,
        );
        pos = positiveMod(
          beatPos * spec.subdivisionsPerBeat + subIdx,
          spec.subdivisionsPerBar,
        );
      } else {
        const offset = resolveBeatTrackOffset(input, beat);
        pos = positiveMod(
          (localIndex - offset) * spec.subdivisionsPerBeat + subIdx,
          spec.subdivisionsPerBar,
        );
      }
    } else {
      pos = resolveActiveSignatureBeatPosition(
        input,
        beatIndex,
        localIndex,
        beat,
        activeSig,
        vizBeats,
      );
    }
    return {
      segmentCount,
      activeSegmentIndex: pos % segmentCount,
      subdivisionsPerBeat: spec.subdivisionsPerBeat,
      groups,
      groupStartIndices,
      accentTier: resolveTimeSignatureAccentTier(pos, spec.groupStartIndices),
      meterLabel,
      groupingLabel,
      sectionLabel: null,
      fromMeterMap: false,
      firesTick: true,
    };
  }

  // Follow dynamic track meter sections (curated easter-egg or user-pinned
  // timeline) in Auto mode when no explicit branching override is active.
  if (input.meterSections && input.meterSections.length > 0) {
    const offset = resolveBpmBarBeatTrackOffset(input, beat);
    const resolved = resolveMeterAtBeat(
      input.meterSections,
      hasValidBeat ? beatIndex : null,
      beat,
      vizBeats,
      offset,
      subIdx,
    );
    if (resolved) {
      const spec = resolved.pulseSpec;
      const segmentCount =
        spec.subdivisionsPerBar >= 2
          ? Math.min(MAX_BPM_BAR_SEGMENTS, spec.subdivisionsPerBar)
          : null;
      const fitsGroups =
        spec.groups !== null &&
        segmentCount !== null &&
        spec.subdivisionsPerBar <= MAX_BPM_BAR_SEGMENTS;
      const groups = fitsGroups ? spec.groups : null;
      const groupStartIndices = fitsGroups ? [...spec.groupStartIndices] : [];
      return {
        segmentCount,
        activeSegmentIndex:
          hasValidBeat && segmentCount !== null
            ? resolved.positionInBar % segmentCount
            : null,
        subdivisionsPerBeat: resolved.sectionSubdivisionsPerBeat,
        groups,
        groupStartIndices,
        accentTier: hasValidBeat ? resolved.accentTier : null,
        meterLabel: resolved.meterLabel,
        groupingLabel: resolved.groupingLabel,
        sectionLabel: resolved.sectionLabel,
        fromMeterMap: true,
        firesTick: resolved.firesTick,
      };
    }
  }

  // Align default auto segments to the active analyzed bar length (supporting
  // variable-length bars detected by Beat This!) with fallback to the track's
  // dominant bar length (4/4 on standard tracks) and per-song beat offset.
  const trackBeatsPerBar = resolveBeatsPerBar(input.metronomeDetectedBeatsPerBar);
  const rawBarBeatCount = beat?.parent?.children?.length;
  const isTrailingPartialBar =
    beat?.parent?.prev !== null &&
    beat?.parent?.next === null &&
    typeof rawBarBeatCount === "number" &&
    rawBarBeatCount < trackBeatsPerBar;
  const activeBarBeats =
    typeof rawBarBeatCount === "number" &&
    Number.isInteger(rawBarBeatCount) &&
    rawBarBeatCount >= 2 &&
    rawBarBeatCount <= MAX_BPM_BAR_SEGMENTS &&
    !isTrailingPartialBar
      ? rawBarBeatCount
      : trackBeatsPerBar;
  const segmentCount =
    activeBarBeats >= 2
      ? Math.min(MAX_BPM_BAR_SEGMENTS, activeBarBeats)
      : null;
  const spec = resolveTimeSignaturePulseSpec(
    activeBarBeats,
    4,
    input.bpmBarGrouping,
  );
  const fitsGroups =
    spec.groups !== null &&
    segmentCount !== null &&
    activeBarBeats <= MAX_BPM_BAR_SEGMENTS;
  const groups = fitsGroups ? spec.groups : null;
  const groupStartIndices = fitsGroups ? [...spec.groupStartIndices] : [];
  const meterLabel = formatMeterLabel(activeBarBeats, 4);
  const groupingLabel = formatTimeSignatureGrouping(spec.groups);
  if (segmentCount === null || !hasValidBeat) {
    return {
      segmentCount,
      activeSegmentIndex: null,
      subdivisionsPerBeat: 1,
      groups,
      groupStartIndices,
      accentTier: null,
      meterLabel,
      groupingLabel,
      sectionLabel: null,
      fromMeterMap: false,
      firesTick: true,
    };
  }

  const offset = resolveBpmBarBeatTrackOffset(input, beat);
  const hasValidBarIndex =
    typeof beat?.indexInParent === "number" &&
    Number.isInteger(beat.indexInParent) &&
    beat.indexInParent >= 0 &&
    (rawBarBeatCount === undefined ||
      (rawBarBeatCount >= 1 && rawBarBeatCount <= MAX_REASONABLE_BAR_BEATS));
  const pos = hasValidBarIndex
    ? positiveMod((beat?.indexInParent as number) - offset, activeBarBeats)
    : positiveMod(localIndex - offset, segmentCount);
  const activeSegmentIndex = pos % segmentCount;
  return {
    segmentCount,
    activeSegmentIndex,
    subdivisionsPerBeat: 1,
    groups,
    groupStartIndices,
    accentTier: resolveTimeSignatureAccentTier(
      activeSegmentIndex,
      spec.groupStartIndices,
    ),
    meterLabel,
    groupingLabel,
    sectionLabel: null,
    fromMeterMap: false,
    firesTick: true,
  };
}

/**
 * Resolves the HUD meter badge text (e.g. "7/8", "5/4") when a track has an
 * active meter map, a custom/branching meter, or a non-4/4 analyzed bar length.
 * Returns null label for standard 4/4 Auto tracks to keep the HUD uncluttered.
 */
export function resolveHudMeterReadout(
  input: BpmBarTimeSignatureInput,
  beatIndex: number | null,
  beat: BpmBarPulseBeat | null,
  vizBeats?: readonly QuantumBase[] | null,
  subdivisionIndex = 0,
): HudMeterReadout {
  if (input.bpmBarTimeSignatureMode === "off") {
    return { label: null, groupingLabel: "", sectionLabel: null };
  }
  const layout = resolveBpmBarPulseLayout(
    input,
    beatIndex,
    beat,
    vizBeats,
    subdivisionIndex,
  );
  const hasMeterMap = Boolean(input.meterSections && input.meterSections.length > 0);
  const hasExplicitMeter =
    input.bpmBarTimeSignatureMode === "custom" ||
    resolveAutoTimeSignature(input) !== null ||
    hasMeterMap ||
    resolveBeatsPerBar(input.metronomeDetectedBeatsPerBar) !== 4 ||
    (layout.segmentCount !== null && layout.segmentCount !== 4);
  if (!hasExplicitMeter || !layout.meterLabel) {
    return { label: null, groupingLabel: "", sectionLabel: null };
  }
  return {
    label: layout.meterLabel,
    groupingLabel: layout.groupingLabel,
    sectionLabel: layout.sectionLabel,
  };
}

/**
 * Builds the Waveform Live Deck beatgrid configuration matching the active
 * BPM bar time signature, additive grouping, beat offset, and meter timeline.
 */
export function resolveWaveformMeterGridConfig(
  input: BpmBarTimeSignatureInput,
): WaveformMeterGridConfig {
  if (input.bpmBarTimeSignatureMode === "off") {
    return {
      mode: "off",
      numerator: DEFAULT_TIME_SIGNATURE_NUMERATOR,
      denominator: DEFAULT_TIME_SIGNATURE_DENOMINATOR,
      beatOffset: 0,
    };
  }
  if (input.bpmBarTimeSignatureMode === "custom") {
    return {
      mode: "custom",
      numerator: input.bpmBarNumerator,
      denominator: input.bpmBarDenominator,
      grouping: input.bpmBarGrouping,
      beatOffset: input.bpmBarBeatOffset,
      trackOffsets: input.timeSignatureTrackOffsets,
    };
  }
  const activeSig = resolveAutoTimeSignature(input);
  if (activeSig) {
    return {
      mode: "custom",
      numerator: activeSig.numerator,
      denominator: activeSig.denominator,
      grouping: input.bpmBarGrouping,
      beatOffset:
        input.timeSignatureTrackOffsets.length > 0
          ? (input.timeSignatureTrackOffsets[0] ?? input.bpmBarBeatOffset)
          : input.bpmBarBeatOffset,
      trackOffsets: input.timeSignatureTrackOffsets,
    };
  }
  return {
    mode: "auto",
    numerator: input.bpmBarNumerator,
    denominator: input.bpmBarDenominator,
    grouping: input.bpmBarGrouping,
    beatOffset: input.bpmBarBeatOffset,
    meterSections: input.meterSections ?? null,
    trackOffsets: input.timeSignatureTrackOffsets,
  };
}

/**
 * Resolves the BPM bar segment count and the 0-based segment index for the
 * currently pulsing beat (or subdivision for /8 and /16 meters).
 */
export function resolveBpmBarActiveSegment(
  input: BpmBarTimeSignatureInput,
  beatIndex: number | null,
  beat: BpmBarPulseBeat | null,
  vizBeats?: readonly QuantumBase[] | null,
  subdivisionIndex = 0,
): BpmBarSegmentState {
  const { segmentCount, activeSegmentIndex } = resolveBpmBarPulseLayout(
    input,
    beatIndex,
    beat,
    vizBeats,
    subdivisionIndex,
  );
  return { segmentCount, activeSegmentIndex };
}

/**
 * Plans all scheduled metronome and BPM-bar ticks occurring within a single
 * analyzed beat (1 tick for /4 meters, 2 eighth-note ticks for /8, 4 for /16),
 * preferring analyzed tatum offsets when available.
 */
export function resolveBpmBarBeatTicks(
  input: BpmBarTimeSignatureInput,
  beatIndex: number | null,
  beat: BpmBarPulseBeat | null,
  vizBeats?: readonly QuantumBase[] | null,
  playbackRate = 1,
): BpmBarScheduledBeatTick[] {
  if (beatIndex === null || !Number.isInteger(beatIndex) || beatIndex < 0) {
    return [];
  }
  if (input.bpmBarTimeSignatureMode === "off") {
    const downbeat = isMetronomeDownbeat(beatIndex, beat ?? undefined, {
      beatsPerBar: input.metronomeDetectedBeatsPerBar,
      beatsPerBarOverride: null,
      beatOffset: resolveBpmBarBeatTrackOffset(input, beat),
    });
    return [
      {
        offsetSeconds: 0,
        accent: downbeat ? "downbeat" : "beat",
        subdivisionIndex: 0,
        segmentIndex: null,
      },
    ];
  }

  const first = resolveBpmBarPulseLayout(input, beatIndex, beat, vizBeats, 0);
  const subs = first.subdivisionsPerBeat;
  if (subs <= 1) {
    const accent: MetronomeAccentTier =
      first.accentTier ??
      (isBpmBarDownbeat(input, beatIndex, beat, vizBeats, 0)
        ? "downbeat"
        : "beat");
    return [
      {
        offsetSeconds: 0,
        accent,
        subdivisionIndex: 0,
        segmentIndex: first.activeSegmentIndex,
      },
    ];
  }

  const safeRate =
    typeof playbackRate === "number" &&
    Number.isFinite(playbackRate) &&
    playbackRate > 0
      ? playbackRate
      : 1;
  const beatDur =
    typeof beat?.duration === "number" &&
    Number.isFinite(beat.duration) &&
    beat.duration > 0
      ? beat.duration
      : 0.5;
  const tatumChildren =
    beat?.children && beat.children.length === subs ? beat.children : null;
  const ticks: BpmBarScheduledBeatTick[] = [];

  for (let sub = 0; sub < subs; sub += 1) {
    const layout =
      sub === 0
        ? first
        : resolveBpmBarPulseLayout(input, beatIndex, beat, vizBeats, sub);
    if (!layout.firesTick) {
      continue;
    }
    let offsetSeconds = (beatDur * sub) / (subs * safeRate);
    if (
      sub > 0 &&
      tatumChildren &&
      typeof beat?.start === "number" &&
      Number.isFinite(beat.start)
    ) {
      const rawDelta = tatumChildren[sub].start - beat.start;
      if (rawDelta > 0 && rawDelta < beatDur) {
        offsetSeconds = rawDelta / safeRate;
      }
    }
    ticks.push({
      offsetSeconds,
      accent: layout.accentTier ?? "beat",
      subdivisionIndex: sub,
      segmentIndex: layout.activeSegmentIndex,
      segmentCount: layout.segmentCount,
      meterLabel: layout.meterLabel,
      groupingLabel: layout.groupingLabel,
      sectionLabel: layout.sectionLabel,
    });
  }
  return ticks;
}

/**
 * Determines whether the given beat (or subdivision) is a bar downbeat
 * (accented high tick) under the active BPM bar time signature, per-track
 * offset, or analyzed bars.
 */
export function isBpmBarDownbeat(
  input: BpmBarTimeSignatureInput,
  beatIndex: number | null,
  beat: BpmBarPulseBeat | null,
  vizBeats?: readonly QuantumBase[] | null,
  subdivisionIndex = 0,
): boolean {
  if (beatIndex === null || !Number.isInteger(beatIndex) || beatIndex < 0) {
    return false;
  }
  if (input.bpmBarTimeSignatureMode === "off") {
    return isMetronomeDownbeat(beatIndex, beat ?? undefined, {
      beatsPerBar: input.metronomeDetectedBeatsPerBar,
      beatsPerBarOverride: null,
      beatOffset: resolveBpmBarBeatTrackOffset(input, beat),
    });
  }
  const layout = resolveBpmBarPulseLayout(
    input,
    beatIndex,
    beat,
    vizBeats,
    subdivisionIndex,
  );
  if (layout.accentTier !== null) {
    return layout.accentTier === "downbeat";
  }
  return isMetronomeDownbeat(beatIndex, beat ?? undefined, {
    beatsPerBar: input.metronomeDetectedBeatsPerBar,
    beatsPerBarOverride: null,
    beatOffset: resolveBpmBarBeatTrackOffset(input, beat),
  });
}

/**
 * Resolves the fill start/end fractions and duration for the smooth BPM
 * progress bar across either a full measure or a single beat/subdivision.
 */
export function resolveBpmBarSmoothAnimation(params: {
  segmentCount: number | null;
  activeSegmentIndex: number | null;
  beatIndex: number | null;
  beat: BpmBarPulseBeat | null;
  playbackRate?: number;
  currentTimeSec?: number | null;
  subdivisionsPerBeat?: number;
  subdivisionIndex?: number;
}): BpmBarSmoothAnimation | null {
  const {
    segmentCount,
    activeSegmentIndex,
    beatIndex,
    beat,
    playbackRate,
    currentTimeSec,
    subdivisionsPerBeat,
    subdivisionIndex,
  } = params;

  let startFraction: number;
  let endFraction: number;
  let isDownbeat: boolean;

  if (segmentCount !== null) {
    if (
      activeSegmentIndex === null ||
      activeSegmentIndex < 0 ||
      activeSegmentIndex >= segmentCount
    ) {
      return null;
    }
    startFraction = activeSegmentIndex / segmentCount;
    endFraction = (activeSegmentIndex + 1) / segmentCount;
    isDownbeat = activeSegmentIndex === 0;
  } else {
    // Skip bare session-reset pulse calls that carry neither a beat index nor beat data.
    if (beatIndex === null && beat === null) {
      return null;
    }
    startFraction = 0;
    endFraction = 1;
    isDownbeat = false;
  }

  const safeRate =
    typeof playbackRate === "number" &&
    Number.isFinite(playbackRate) &&
    playbackRate > 0
      ? playbackRate
      : 1;
  const subs =
    typeof subdivisionsPerBeat === "number" &&
    Number.isInteger(subdivisionsPerBeat) &&
    subdivisionsPerBeat > 1
      ? subdivisionsPerBeat
      : 1;
  const subIdx =
    typeof subdivisionIndex === "number" &&
    Number.isInteger(subdivisionIndex) &&
    subdivisionIndex >= 0 &&
    subdivisionIndex < subs
      ? subdivisionIndex
      : 0;

  let fromFraction = startFraction;
  let durationMs = DEFAULT_BPM_BAR_SMOOTH_DURATION_MS;

  const beatDuration = beat?.duration;
  if (
    typeof beatDuration === "number" &&
    Number.isFinite(beatDuration) &&
    beatDuration > 0
  ) {
    const subDuration = beatDuration / subs;
    let remainingSec = subDuration;
    // Compensate for engine polling delay so the visual sweep lands on the next subdivision boundary.
    if (
      typeof currentTimeSec === "number" &&
      Number.isFinite(currentTimeSec) &&
      typeof beat?.start === "number" &&
      Number.isFinite(beat.start)
    ) {
      const subStartSec = beat.start + subDuration * subIdx;
      const elapsedSec = currentTimeSec - subStartSec;
      if (elapsedSec > 0 && elapsedSec < subDuration * 0.85) {
        const subProgress = elapsedSec / subDuration;
        fromFraction =
          startFraction + (endFraction - startFraction) * subProgress;
        remainingSec = subDuration - elapsedSec;
      }
    }
    durationMs = Math.round(
      Math.min(
        MAX_BPM_BAR_SMOOTH_DURATION_MS,
        Math.max(
          MIN_BPM_BAR_SMOOTH_DURATION_MS,
          (remainingSec / safeRate) * 1000,
        ),
      ),
    );
  }

  return {
    fromFraction,
    toFraction: endFraction,
    durationMs,
    isDownbeat,
  };
}

/**
 * Resolves whether a beat should trigger a light beat pulse or a stronger
 * downbeat pulse on the hero title, aligned with the BPM bar's downbeat logic.
 */
export function resolveHeroTitleBeatPulse(
  input: BpmBarTimeSignatureInput,
  beatIndex: number | null,
  beat: BpmBarPulseBeat | null,
  vizBeats?: readonly QuantumBase[] | null,
): HeroTitlePulseKind {
  const hasValidBeatIndex =
    typeof beatIndex === "number" &&
    Number.isInteger(beatIndex) &&
    beatIndex >= 0;
  // Skip bare session-reset pulse calls that carry neither a beat index nor beat data.
  if (!hasValidBeatIndex && beat === null) {
    return null;
  }

  const resolvedBeatIndex = hasValidBeatIndex
    ? beatIndex
    : typeof beat?.which === "number" &&
        Number.isInteger(beat.which) &&
        beat.which >= 0
      ? beat.which
      : null;

  if (resolvedBeatIndex === null) {
    return "light";
  }

  return isBpmBarDownbeat(input, resolvedBeatIndex, beat, vizBeats)
    ? "strong"
    : "light";
}
