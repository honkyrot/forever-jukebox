import type { PlayMode } from "@forever-jukebox/shared/constants/playback";
import {
  normalizeSpicyLyrics,
  type NormalizedLyrics,
} from "@forever-jukebox/shared/lyrics";
import { getAdminKey } from "./admin";
import {
  clearAdminLyrics,
  fetchJobLyrics,
  resolveManualLyrics,
  saveAdminLyrics,
  type LyricsApiResponse,
  type LyricsManualPayload,
} from "./api";
import { getCurrentTrackId, useAppStore } from "./store";

const LYRICS_KARAOKE_STORAGE_KEY = "fj-lyrics-karaoke-enabled";
const LYRICS_PANEL_STORAGE_KEY = "fj-lyrics-panel-open";
const LYRICS_ROMANIZATION_STORAGE_KEY = "fj-lyrics-romanization-enabled";
const LYRICS_OFFSETS_STORAGE_KEY = "fj-lyrics-offsets";
export const LYRICS_OVERRIDES_STORAGE_KEY = "fj-lyrics-overrides";

export const MIN_LYRICS_OFFSET_SEC = -30;
export const MAX_LYRICS_OFFSET_SEC = 30;
const OFFSET_STEP_PRECISION = 0.05;

export type LyricsStatus =
  | "idle"
  | "loading"
  | "loaded"
  | "not_found"
  | "error";

let lyricsAbortController: AbortController | null = null;
let lyricsFetchGeneration = 0;

/**
 * Clamps and snaps a lyrics sync offset in seconds to 0.05s increments within [-30, 30].
 */
export function clampLyricsOffsetSec(raw: number): number {
  if (!Number.isFinite(raw)) {
    return 0;
  }
  const clamped = Math.max(
    MIN_LYRICS_OFFSET_SEC,
    Math.min(MAX_LYRICS_OFFSET_SEC, raw),
  );
  const snapped =
    Math.round(clamped / OFFSET_STEP_PRECISION) * OFFSET_STEP_PRECISION;
  // Avoid `-0` and floating-point noise like 0.30000000000000004.
  const rounded = Math.round(snapped * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Reads the persisted karaoke lyrics bar toggle state.
 */
export function resolveStoredLyricsKaraokeEnabled(): boolean {
  if (typeof localStorage === "undefined") {
    return false;
  }
  const stored = localStorage.getItem(LYRICS_KARAOKE_STORAGE_KEY);
  return stored === "1" || stored === "true";
}

/**
 * Persists the karaoke lyrics bar toggle state.
 */
export function storeLyricsKaraokeEnabled(enabled: boolean): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  localStorage.setItem(LYRICS_KARAOKE_STORAGE_KEY, enabled ? "1" : "0");
}

/**
 * Reads the persisted left-side lyrics panel open state.
 */
export function resolveStoredLyricsPanelOpen(): boolean {
  if (typeof localStorage === "undefined") {
    return false;
  }
  const stored = localStorage.getItem(LYRICS_PANEL_STORAGE_KEY);
  return stored === "1" || stored === "true";
}

/**
 * Persists the left-side lyrics panel open state.
 */
export function storeLyricsPanelOpen(open: boolean): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  localStorage.setItem(LYRICS_PANEL_STORAGE_KEY, open ? "1" : "0");
}

/**
 * Reads the persisted romanization display toggle state.
 */
export function resolveStoredLyricsRomanizationEnabled(): boolean {
  if (typeof localStorage === "undefined") {
    return false;
  }
  const stored = localStorage.getItem(LYRICS_ROMANIZATION_STORAGE_KEY);
  return stored === "1" || stored === "true";
}

/**
 * Persists the romanization display toggle state.
 */
export function storeLyricsRomanizationEnabled(enabled: boolean): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  localStorage.setItem(LYRICS_ROMANIZATION_STORAGE_KEY, enabled ? "1" : "0");
}

function readOffsetsMap(): Record<string, number> {
  if (typeof localStorage === "undefined") {
    return {};
  }
  try {
    const raw = localStorage.getItem(LYRICS_OFFSETS_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, number> = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (typeof val === "number" && Number.isFinite(val)) {
        result[key] = clampLyricsOffsetSec(val);
      }
    }
    return result;
  } catch {
    return {};
  }
}

/**
 * Reads the persisted sync offset (in seconds) for a given track or job ID.
 */
export function resolveStoredLyricsOffsetForTrack(
  trackId: string | null | undefined,
): number {
  if (!trackId) {
    return 0;
  }
  const map = readOffsetsMap();
  return map[trackId] ?? 0;
}

/**
 * Persists (or clears when zero) the sync offset for a given track or job ID.
 */
export function storeLyricsOffsetForTrack(
  trackId: string | null | undefined,
  offsetSec: number,
): void {
  if (typeof localStorage === "undefined" || !trackId) {
    return;
  }
  const map = readOffsetsMap();
  const clamped = clampLyricsOffsetSec(offsetSec);
  if (clamped === 0) {
    delete map[trackId];
  } else {
    map[trackId] = clamped;
  }
  try {
    localStorage.setItem(LYRICS_OFFSETS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors.
  }
}

export type StoredLyricsOverride = {
  mode: "spicy_manual" | "import";
  trackId: string | null;
  matchedTitle?: string | null;
  matchedArtist?: string | null;
  matchedDuration?: number | null;
  lyrics: unknown;
  updatedAt: number;
};

function isValidStoredOverride(value: unknown): value is StoredLyricsOverride {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (record.mode !== "spicy_manual" && record.mode !== "import") {
    return false;
  }
  if (typeof record.lyrics !== "object" || record.lyrics === null) {
    return false;
  }
  return typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt);
}

function readOverridesMap(): Record<string, StoredLyricsOverride> {
  if (typeof localStorage === "undefined") {
    return {};
  }
  try {
    const raw = localStorage.getItem(LYRICS_OVERRIDES_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, StoredLyricsOverride> = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (isValidStoredOverride(val)) {
        result[key] = val;
      }
    }
    return result;
  } catch {
    return {};
  }
}

function writeOverridesMap(map: Record<string, StoredLyricsOverride>): boolean {
  if (typeof localStorage === "undefined") {
    return true;
  }
  try {
    localStorage.setItem(LYRICS_OVERRIDES_STORAGE_KEY, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

function resolveOverrideKeys(
  trackId: string | null | undefined,
  fallbackId?: string | null,
): string[] {
  const keys: string[] = [];
  if (trackId) {
    keys.push(trackId);
  }
  if (fallbackId && fallbackId !== trackId) {
    keys.push(fallbackId);
  }
  return keys;
}

/**
 * Reads a locally persisted manual lyrics override for the given track or job ID.
 */
export function resolveStoredLyricsOverrideForTrack(
  trackId: string | null | undefined,
  fallbackId?: string | null,
): StoredLyricsOverride | null {
  const keys = resolveOverrideKeys(trackId, fallbackId);
  if (keys.length === 0) {
    return null;
  }
  const map = readOverridesMap();
  for (const key of keys) {
    if (map[key]) {
      return map[key];
    }
  }
  return null;
}

/**
 * Persists a manual lyrics override locally in browser storage, evicting older entries if quota is tight.
 */
export function storeLyricsOverrideForTrack(
  trackId: string | null | undefined,
  override: StoredLyricsOverride,
): void {
  if (typeof localStorage === "undefined" || !trackId) {
    return;
  }
  const map = readOverridesMap();
  map[trackId] = override;
  if (writeOverridesMap(map)) {
    return;
  }
  // Evict oldest overrides on quota pressure while keeping the newly applied entry.
  const otherEntries = Object.entries(map)
    .filter(([key]) => key !== trackId)
    .sort((a, b) => a[1].updatedAt - b[1].updatedAt);
  for (const [oldKey] of otherEntries) {
    delete map[oldKey];
    if (writeOverridesMap(map)) {
      return;
    }
  }
  throw new Error("Unable to save lyrics override in browser storage");
}

/**
 * Removes locally stored manual lyrics overrides for the given track or job ID.
 */
export function clearStoredLyricsOverrideForTrack(
  trackId: string | null | undefined,
  fallbackId?: string | null,
): void {
  const keys = resolveOverrideKeys(trackId, fallbackId);
  if (typeof localStorage === "undefined" || keys.length === 0) {
    return;
  }
  const map = readOverridesMap();
  let changed = false;
  for (const key of keys) {
    if (key in map) {
      delete map[key];
      changed = true;
    }
  }
  if (changed) {
    writeOverridesMap(map);
  }
}

/**
 * Aborts any in-flight lyrics lookup and clears track lyrics state.
 */
export function clearTrackLyrics(): void {
  lyricsFetchGeneration += 1;
  lyricsAbortController?.abort();
  lyricsAbortController = null;
  useAppStore.setState({
    lyricsStatus: "idle",
    lyricsData: null,
    lyricsJobId: null,
    lyricsManualOverride: false,
    lyricsPinned: false,
    lyricsManualModalOpen: false,
  });
}

/**
 * Returns true when lyrics are supported for the active play mode (single-track
 * Jukebox or single-song Autocanonizer).
 */
export function isLyricsSupportedMode(state: {
  playMode: PlayMode;
  multiTrackEnabled: boolean;
  autocanonizerMixEnabled: boolean;
}): boolean {
  if (state.playMode === "jukebox") {
    return !state.multiTrackEnabled;
  }
  if (state.playMode === "autocanonizer") {
    return !state.autocanonizerMixEnabled;
  }
  return false;
}

function canFetchLyricsNow(state = useAppStore.getState()): boolean {
  return Boolean(
    state.appConfig?.allow_lyrics &&
      isLyricsSupportedMode(state) &&
      state.lastJobId &&
      (state.lyricsKaraokeEnabled || state.lyricsPanelOpen),
  );
}

/**
 * Applies a backend lyrics API response to store state and returns the normalized payload.
 */
function applyLyricsResponse(
  jobId: string,
  response: LyricsApiResponse,
  manualOverride = false,
): NormalizedLyrics | null {
  if (response.status !== "found" || !response.lyrics) {
    useAppStore.setState({
      lyricsStatus: "not_found",
      lyricsData: null,
      lyricsJobId: jobId,
      lyricsManualOverride: false,
      lyricsPinned: false,
    });
    return null;
  }
  const normalized = normalizeSpicyLyrics(response.lyrics);
  if (!normalized || normalized.lines.length === 0) {
    useAppStore.setState({
      lyricsStatus: "not_found",
      lyricsData: null,
      lyricsJobId: jobId,
      lyricsManualOverride: false,
      lyricsPinned: false,
    });
    return null;
  }
  const enriched: NormalizedLyrics = {
    ...normalized,
    ...(response.matched_title ? { title: response.matched_title } : {}),
    ...(response.matched_artist ? { artist: response.matched_artist } : {}),
  };
  useAppStore.setState({
    lyricsStatus: "loaded",
    lyricsData: enriched,
    lyricsJobId: jobId,
    lyricsManualOverride: manualOverride,
    lyricsPinned: !manualOverride && Boolean(response.pinned),
  });
  return enriched;
}

/**
 * Fetches and normalizes lyrics for the active single-track Jukebox job,
 * preferring any browser-local manual override before querying the server cache.
 */
export async function loadLyricsForCurrentTrack(options?: {
  refresh?: boolean;
}): Promise<NormalizedLyrics | null> {
  const state = useAppStore.getState();
  if (!canFetchLyricsNow(state)) {
    return state.lyricsData;
  }
  const jobId = state.lastJobId;
  if (!jobId) {
    return null;
  }
  const refresh = Boolean(options?.refresh);
  const trackKey = getCurrentTrackId() || jobId;
  const localOverride = resolveStoredLyricsOverrideForTrack(trackKey, jobId);

  if (
    !refresh &&
    state.lyricsJobId === jobId &&
    (state.lyricsStatus === "loaded" || state.lyricsStatus === "not_found")
  ) {
    return state.lyricsData;
  }

  // Apply browser-local manual overrides immediately unless refreshing a pinned Spicy ID.
  if (localOverride && (!refresh || localOverride.mode === "import")) {
    lyricsAbortController?.abort();
    lyricsAbortController = null;
    lyricsFetchGeneration += 1;
    const applied = applyLyricsResponse(
      jobId,
      {
        status: "found",
        track_id: localOverride.trackId,
        matched_title: localOverride.matchedTitle,
        matched_artist: localOverride.matchedArtist,
        matched_duration: localOverride.matchedDuration,
        lyrics: localOverride.lyrics,
      },
      true,
    );
    if (applied) {
      return applied;
    }
    clearStoredLyricsOverrideForTrack(trackKey, jobId);
  }

  lyricsAbortController?.abort();
  const controller = new AbortController();
  lyricsAbortController = controller;
  const generation = ++lyricsFetchGeneration;

  useAppStore.setState({
    lyricsStatus: "loading",
    lyricsJobId: jobId,
    ...(refresh ? {} : { lyricsData: null }),
  });

  try {
    if (refresh && localOverride?.mode === "spicy_manual" && localOverride.trackId) {
      const refreshed = await resolveManualLyrics({
        track_id: localOverride.trackId,
        matched_title: localOverride.matchedTitle,
        matched_artist: localOverride.matchedArtist,
        matched_duration: localOverride.matchedDuration,
      });
      if (controller.signal.aborted || generation !== lyricsFetchGeneration) {
        return null;
      }
      const normalized = applyLyricsResponse(jobId, refreshed, true);
      if (normalized && refreshed.lyrics) {
        storeLyricsOverrideForTrack(trackKey, {
          ...localOverride,
          trackId: refreshed.track_id ?? localOverride.trackId,
          lyrics: refreshed.lyrics,
          updatedAt: Date.now(),
        });
      }
      return normalized;
    }

    const response = await fetchJobLyrics(jobId, {
      signal: controller.signal,
      refresh,
      duration: state.trackDurationSec,
    });
    if (controller.signal.aborted || generation !== lyricsFetchGeneration) {
      return null;
    }
    return applyLyricsResponse(jobId, response, false);
  } catch (err) {
    if (controller.signal.aborted || generation !== lyricsFetchGeneration) {
      return null;
    }
    console.warn(`Lyrics fetch failed: ${String(err)}`);
    useAppStore.setState({
      lyricsStatus: "error",
      lyricsData: null,
      lyricsJobId: jobId,
    });
    return null;
  } finally {
    if (lyricsAbortController === controller) {
      lyricsAbortController = null;
    }
  }
}

/**
 * Resolves a manual Spicy Lyrics ID or imported payload via the stateless API
 * and persists the resulting lyrics locally in browser storage for this track.
 */
export async function applyManualLyricsOverride(
  payload: LyricsManualPayload,
): Promise<NormalizedLyrics | null> {
  const state = useAppStore.getState();
  const jobId = state.lastJobId;
  const trackKey = getCurrentTrackId() || jobId;
  if (!jobId || !trackKey) {
    throw new Error("No active track loaded");
  }
  lyricsFetchGeneration += 1;
  lyricsAbortController?.abort();
  lyricsAbortController = null;

  const response = await resolveManualLyrics(payload);
  if (useAppStore.getState().lastJobId !== jobId) {
    return null;
  }
  const normalizedCheck = response.lyrics
    ? normalizeSpicyLyrics(response.lyrics)
    : null;
  if (
    response.status !== "found" ||
    !response.lyrics ||
    !normalizedCheck ||
    normalizedCheck.lines.length === 0
  ) {
    throw new Error("No usable lyrics lines found in payload");
  }

  storeLyricsOverrideForTrack(trackKey, {
    mode: payload.track_id ? "spicy_manual" : "import",
    trackId: response.track_id ?? null,
    matchedTitle: response.matched_title ?? state.trackTitle ?? null,
    matchedArtist: response.matched_artist ?? state.trackArtist ?? null,
    matchedDuration: response.matched_duration ?? state.trackDurationSec ?? null,
    lyrics: response.lyrics,
    updatedAt: Date.now(),
  });

  return applyLyricsResponse(jobId, response, true);
}

/**
 * Persists admin-pinned canonical server-side lyrics for the active track
 * (removing any local override in this browser so the pinned version is shown immediately).
 */
export async function saveAdminLyricsOverride(
  payload: LyricsManualPayload,
): Promise<NormalizedLyrics | null> {
  const adminKey = getAdminKey();
  if (!adminKey) {
    throw new Error("Admin key is required");
  }
  const state = useAppStore.getState();
  const jobId = state.lastJobId;
  const trackKey = getCurrentTrackId() || jobId;
  if (!jobId || !trackKey) {
    throw new Error("No active track loaded");
  }
  lyricsFetchGeneration += 1;
  lyricsAbortController?.abort();
  lyricsAbortController = null;

  const response = await saveAdminLyrics(jobId, payload, adminKey);
  if (useAppStore.getState().lastJobId !== jobId) {
    return null;
  }
  const normalizedCheck = response.lyrics
    ? normalizeSpicyLyrics(response.lyrics)
    : null;
  if (
    response.status !== "found" ||
    !response.lyrics ||
    !normalizedCheck ||
    normalizedCheck.lines.length === 0
  ) {
    throw new Error("No usable lyrics lines found in payload");
  }

  // Clear local override in the admin's browser so the newly pinned server lyrics take effect.
  clearStoredLyricsOverrideForTrack(trackKey, jobId);
  return applyLyricsResponse(jobId, { ...response, pinned: true }, false);
}

/**
 * Clears any admin-pinned server-side lyrics for the active track and reloads lyrics.
 */
export async function clearAdminLyricsOverride(): Promise<NormalizedLyrics | null> {
  const adminKey = getAdminKey();
  if (!adminKey) {
    throw new Error("Admin key is required");
  }
  const state = useAppStore.getState();
  const jobId = state.lastJobId;
  if (!jobId) {
    throw new Error("No active track loaded");
  }
  await clearAdminLyrics(jobId, adminKey);
  useAppStore.setState({
    lyricsPinned: false,
    lyricsJobId: null,
  });
  return loadLyricsForCurrentTrack({ refresh: false });
}

/**
 * Clears the active track's browser-local lyrics override and restores server lyrics.
 */
export async function resetLyricsOverrideForCurrentTrack(): Promise<NormalizedLyrics | null> {
  const state = useAppStore.getState();
  const jobId = state.lastJobId;
  const trackKey = getCurrentTrackId() || jobId;
  if (!jobId) {
    throw new Error("No active track loaded");
  }
  clearStoredLyricsOverrideForTrack(trackKey, jobId);
  useAppStore.setState({
    lyricsManualOverride: false,
    lyricsJobId: null,
  });
  return loadLyricsForCurrentTrack({ refresh: false });
}

/**
 * Enables or disables the two-line karaoke lyrics bar and triggers a fetch if needed.
 */
export function setLyricsKaraokeEnabled(enabled: boolean): void {
  storeLyricsKaraokeEnabled(enabled);
  useAppStore.setState({ lyricsKaraokeEnabled: enabled });
  if (enabled) {
    void loadLyricsForCurrentTrack();
  }
}

/**
 * Opens or closes the left-side scrollable lyrics panel and triggers a fetch if needed.
 */
export function setLyricsPanelOpen(open: boolean): void {
  storeLyricsPanelOpen(open);
  useAppStore.setState({ lyricsPanelOpen: open });
  if (open) {
    void loadLyricsForCurrentTrack();
  }
}

/**
 * Enables or disables romanized/transliterated lyrics rendering and persists the preference.
 */
export function setLyricsRomanizationEnabled(enabled: boolean): void {
  storeLyricsRomanizationEnabled(enabled);
  useAppStore.setState({ lyricsRomanizationEnabled: enabled });
}

/**
 * Adjusts the current track's lyrics timing offset by `deltaSec` and persists it.
 */
export function adjustLyricsOffset(deltaSec: number): number {
  const next = clampLyricsOffsetSec(useAppStore.getState().lyricsOffsetSec + deltaSec);
  useAppStore.setState({ lyricsOffsetSec: next });
  storeLyricsOffsetForTrack(getCurrentTrackId(), next);
  return next;
}

/**
 * Resets the current track's lyrics timing offset back to 0s.
 */
export function resetLyricsOffset(): void {
  useAppStore.setState({ lyricsOffsetSec: 0 });
  storeLyricsOffsetForTrack(getCurrentTrackId(), 0);
}
