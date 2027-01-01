import {
  safeLocalStorageGet,
  safeLocalStorageSet,
} from "@/shared/utils/safeStorage";
import {
  VOLUME_STORAGE_KEY,
  parseStoredVolumePct,
} from "@forever-jukebox/shared/audio/volume";
import {
  AUTOCANONIZER_VISUALIZATION_LABELS,
  DEFAULT_AUTOCANONIZER_VISUALIZATION_INDEX,
  DEFAULT_MULTI_TRACK_VISUALIZATION_INDEX,
  DEFAULT_SONG_SYNC_VISUALIZATION_INDEX,
  DEFAULT_VISUALIZATION_INDEX,
  MULTI_TRACK_VISUALIZATION_LABELS,
  SONG_SYNC_VISUALIZATION_LABELS,
  VISUALIZATION_LABELS,
} from "@forever-jukebox/shared/constants/visualization";

const CANONIZER_FINISH_STORAGE_KEY = "fj-canonizer-finish";
const WUB_MACHINE_LOOP_STORAGE_KEY = "fj-wub-machine-loop";
const VISUALIZATION_STORAGE_KEY = "fj-viz";
const MULTI_VISUALIZATION_STORAGE_KEY = "fj-multi-viz";
const SONG_SYNC_VISUALIZATION_STORAGE_KEY = "fj-songsync-viz";
const AUTOCANONIZER_VISUALIZATION_STORAGE_KEY = "fj-autocanonizer-viz";
const ANCHOR_HIGHLIGHT_STORAGE_KEY = "fj-highlight-anchor-branch";
const BRANCH_STATS_STORAGE_KEY = "fj-branch-stats-enabled";
const CUSTOM_ANCHOR_STORAGE_KEY = "fj-custom-anchor-enabled";
const SPECTRUM_STORAGE_KEY = "fj-audio-visualizer-enabled";
const TUNING_MODAL_OVERLAY_STORAGE_KEY = "fj-tuning-modal-overlay";

function coerceVisualizationIndex(index: number) {
  if (
    Number.isFinite(index) &&
    index >= 0 &&
    index < VISUALIZATION_LABELS.length
  ) {
    return index;
  }
  return DEFAULT_VISUALIZATION_INDEX;
}

export function resolveStoredVisualizationIndex() {
  const raw = safeLocalStorageGet(VISUALIZATION_STORAGE_KEY);
  if (raw !== null) {
    const parsed = Number.parseInt(raw, 10);
    return coerceVisualizationIndex(parsed);
  }
  return DEFAULT_VISUALIZATION_INDEX;
}

export function storeVisualizationIndex(index: number) {
  safeLocalStorageSet(VISUALIZATION_STORAGE_KEY, String(index));
}

export function resolveStoredMultiTrackVisualizationIndex() {
  const raw = safeLocalStorageGet(MULTI_VISUALIZATION_STORAGE_KEY);
  if (raw !== null) {
    const parsed = Number.parseInt(raw, 10);
    if (
      Number.isFinite(parsed) &&
      parsed >= 0 &&
      parsed < MULTI_TRACK_VISUALIZATION_LABELS.length
    ) {
      return parsed;
    }
  }
  return DEFAULT_MULTI_TRACK_VISUALIZATION_INDEX;
}

export function storeMultiTrackVisualizationIndex(index: number) {
  safeLocalStorageSet(MULTI_VISUALIZATION_STORAGE_KEY, String(index));
}

export function resolveStoredSongSyncVisualizationIndex() {
  const raw = safeLocalStorageGet(SONG_SYNC_VISUALIZATION_STORAGE_KEY);
  if (raw !== null) {
    const parsed = Number.parseInt(raw, 10);
    if (
      Number.isFinite(parsed) &&
      parsed >= 0 &&
      parsed < SONG_SYNC_VISUALIZATION_LABELS.length
    ) {
      return parsed;
    }
  }
  return DEFAULT_SONG_SYNC_VISUALIZATION_INDEX;
}

export function storeSongSyncVisualizationIndex(index: number) {
  safeLocalStorageSet(SONG_SYNC_VISUALIZATION_STORAGE_KEY, String(index));
}

/**
 * Resolves the persisted Autocanonizer visualization style index from localStorage,
 * falling back to Classic (index 0) when missing or out of range.
 */
export function resolveStoredAutocanonizerVisualizationIndex() {
  const raw = safeLocalStorageGet(AUTOCANONIZER_VISUALIZATION_STORAGE_KEY);
  if (raw !== null) {
    const parsed = Number.parseInt(raw, 10);
    if (
      Number.isFinite(parsed) &&
      parsed >= 0 &&
      parsed < AUTOCANONIZER_VISUALIZATION_LABELS.length
    ) {
      return parsed;
    }
  }
  return DEFAULT_AUTOCANONIZER_VISUALIZATION_INDEX;
}

/**
 * Persists the selected Autocanonizer visualization style index to localStorage.
 */
export function storeAutocanonizerVisualizationIndex(index: number) {
  safeLocalStorageSet(AUTOCANONIZER_VISUALIZATION_STORAGE_KEY, String(index));
}

export function resolveStoredFinishOutSong(): boolean {
  return safeLocalStorageGet(CANONIZER_FINISH_STORAGE_KEY) === "true";
}

export function storeFinishOutSong(enabled: boolean) {
  safeLocalStorageSet(CANONIZER_FINISH_STORAGE_KEY, String(enabled));
}

export function resolveStoredWubMachineLoop(): boolean {
  return safeLocalStorageGet(WUB_MACHINE_LOOP_STORAGE_KEY) === "true";
}

export function storeWubMachineLoop(enabled: boolean) {
  safeLocalStorageSet(WUB_MACHINE_LOOP_STORAGE_KEY, String(enabled));
}

export function resolveStoredAnchorHighlight(): boolean {
  const stored = safeLocalStorageGet(ANCHOR_HIGHLIGHT_STORAGE_KEY);
  return stored === "1" || stored === "true";
}

export function resolveStoredBranchStatsEnabled(): boolean {
  const stored = safeLocalStorageGet(BRANCH_STATS_STORAGE_KEY);
  return stored === "1" || stored === "true";
}

export function storeAnchorHighlight(enabled: boolean) {
  safeLocalStorageSet(ANCHOR_HIGHLIGHT_STORAGE_KEY, enabled ? "1" : "0");
}

export function storeBranchStatsEnabled(enabled: boolean) {
  safeLocalStorageSet(BRANCH_STATS_STORAGE_KEY, enabled ? "1" : "0");
}

export function resolveStoredCustomAnchorEnabled(): boolean {
  return safeLocalStorageGet(CUSTOM_ANCHOR_STORAGE_KEY) === "1";
}

export function storeCustomAnchorEnabled(enabled: boolean) {
  safeLocalStorageSet(CUSTOM_ANCHOR_STORAGE_KEY, enabled ? "1" : "0");
}

export function resolveStoredSpectrumEnabled(): boolean {
  return safeLocalStorageGet(SPECTRUM_STORAGE_KEY) === "1";
}

export function storeSpectrumEnabled(enabled: boolean) {
  safeLocalStorageSet(SPECTRUM_STORAGE_KEY, enabled ? "1" : "0");
}

export function resolveStoredVolume(): number {
  return parseStoredVolumePct(safeLocalStorageGet(VOLUME_STORAGE_KEY));
}

export function storeVolume(volume: number) {
  safeLocalStorageSet(VOLUME_STORAGE_KEY, String(volume));
}

/**
 * Reads the persisted tuning modal overlay preference from localStorage,
 * defaulting to false (inline panel) when unset or inaccessible.
 */
export function resolveStoredTuningModalOverlay(): boolean {
  const stored = safeLocalStorageGet(TUNING_MODAL_OVERLAY_STORAGE_KEY);
  return stored === "true" || stored === "1";
}

/**
 * Persists whether the tuning panel should render as an overlay modal dialog.
 */
export function storeTuningModalOverlay(enabled: boolean): void {
  safeLocalStorageSet(TUNING_MODAL_OVERLAY_STORAGE_KEY, String(enabled));
}
