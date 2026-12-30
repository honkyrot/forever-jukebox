import {
  clampFollow2DZoom,
  clampThreeDCameraZoom,
  normalizeVisualDensity,
  readStoredVisualPreferences,
  type VisualPreferences,
} from "@forever-jukebox/shared/viz/JukeboxViz";
import {
  safeLocalStorageGet,
  safeLocalStorageSet,
} from "@/shared/utils/safeStorage";

const BPM_BAR_ENABLED_KEY = "bpmBarEnabled";
const AUDIO_NORMALIZATION_ENABLED_KEY = "audioNormalizationEnabled";
const VISUAL_EFFECT_MODE_KEY = "visualEffectMode";
const USE_SQUARE_BEATS_KEY = "useSquareBeats";
const USE_ALT_SEEK_SHAPE_KEY = "useAltSeekShape";
const VISUAL_DENSITY_KEY = "visualDensity";
const SUB_BEAT_SNAP_KEY = "subBeatSnap";
const LOCK_2D_VIEWPORT_KEY = "lock2DViewport";
const FOLLOW_PLAYHEAD_2D_KEY = "followPlayhead2D";
const FOLLOW_PLAYHEAD_2D_ZOOM_KEY = "followPlayhead2DZoom";
const FOLLOW_PLAYHEAD_2D_ORIENT_KEY = "followPlayhead2DOrient";
const THREE_D_CAMERA_MODE_KEY = "threeDCameraMode";
const THREE_D_CAMERA_ZOOM_KEY = "threeDCameraZoom";

/**
 * Reads persisted Jukebox visualization preferences from localStorage.
 */
export function resolveStoredVisualPreferences(): VisualPreferences {
  return readStoredVisualPreferences();
}

/**
 * Persists a partial patch of Jukebox visualization preferences to localStorage.
 */
export function storeVisualPreferences(patch: Partial<VisualPreferences>): void {
  if (patch.visualEffectMode !== undefined) {
    safeLocalStorageSet(VISUAL_EFFECT_MODE_KEY, patch.visualEffectMode);
  }
  if (patch.useSquareBeats !== undefined) {
    safeLocalStorageSet(USE_SQUARE_BEATS_KEY, String(patch.useSquareBeats));
  }
  if (patch.useAltSeekShape !== undefined) {
    safeLocalStorageSet(USE_ALT_SEEK_SHAPE_KEY, String(patch.useAltSeekShape));
  }
  if (patch.visualDensity !== undefined) {
    safeLocalStorageSet(
      VISUAL_DENSITY_KEY,
      String(normalizeVisualDensity(patch.visualDensity)),
    );
  }
  if (patch.subBeatSnap !== undefined) {
    safeLocalStorageSet(SUB_BEAT_SNAP_KEY, String(patch.subBeatSnap));
  }
  if (patch.lock2DViewport !== undefined) {
    safeLocalStorageSet(LOCK_2D_VIEWPORT_KEY, String(patch.lock2DViewport));
  }
  if (patch.followPlayhead2D !== undefined) {
    safeLocalStorageSet(FOLLOW_PLAYHEAD_2D_KEY, String(patch.followPlayhead2D));
  }
  if (patch.followPlayhead2DZoom !== undefined) {
    safeLocalStorageSet(
      FOLLOW_PLAYHEAD_2D_ZOOM_KEY,
      String(clampFollow2DZoom(patch.followPlayhead2DZoom)),
    );
  }
  if (patch.followPlayhead2DOrient !== undefined) {
    safeLocalStorageSet(
      FOLLOW_PLAYHEAD_2D_ORIENT_KEY,
      String(patch.followPlayhead2DOrient),
    );
  }
  if (patch.threeDCameraMode !== undefined) {
    safeLocalStorageSet(THREE_D_CAMERA_MODE_KEY, patch.threeDCameraMode);
  }
  if (patch.threeDCameraZoom !== undefined) {
    safeLocalStorageSet(
      THREE_D_CAMERA_ZOOM_KEY,
      String(clampThreeDCameraZoom(patch.threeDCameraZoom)),
    );
  }
}

/**
 * Reads whether the BPM beat-pulse bar is enabled (defaults to true).
 */
export function resolveStoredBpmBarEnabled(): boolean {
  const stored = safeLocalStorageGet(BPM_BAR_ENABLED_KEY);
  return stored !== "false";
}

/**
 * Persists whether the BPM beat-pulse bar is enabled.
 */
export function storeBpmBarEnabled(enabled: boolean): void {
  safeLocalStorageSet(BPM_BAR_ENABLED_KEY, String(enabled));
}

/**
 * Reads whether live audio normalization is enabled across Jukebox and Autocanonizer.
 */
export function resolveStoredAudioNormalizationEnabled(): boolean {
  return safeLocalStorageGet(AUDIO_NORMALIZATION_ENABLED_KEY) === "true";
}

/**
 * Persists whether live audio normalization is enabled across Jukebox and Autocanonizer.
 */
export function storeAudioNormalizationEnabled(enabled: boolean): void {
  safeLocalStorageSet(AUDIO_NORMALIZATION_ENABLED_KEY, String(enabled));
}
