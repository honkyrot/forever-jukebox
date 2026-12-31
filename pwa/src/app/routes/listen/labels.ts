import type { TFunction } from "i18next";
import type { JukeboxAudioMode } from "@forever-jukebox/shared/audio/BufferedAudioPlayer";
import {
  AUTOCANONIZER_NON_LINEAR_VISUALIZATIONS,
  AUTOCANONIZER_THREE_D_VISUALIZATIONS,
  AUTOCANONIZER_VISUALIZATION_LABELS,
  MULTI_TRACK_VISUALIZATION_DESCRIPTION,
  MULTI_TRACK_VISUALIZATION_LABELS,
  NON_LINEAR_VISUALIZATIONS,
  SONG_SYNC_VISUALIZATION_LABELS,
  VISUALIZATION_LABELS,
  getAutocanonizerVisualizationDescription,
  getAutocanonizerVisualizationDimension,
  getMultiTrackVisualizationDescription,
  getMultiTrackVisualizationDimension,
  getSongSyncVisualizationDescription,
  getVisualizationDescription,
  getVisualizationDimension,
  isNonLinearAutocanonizerVisualization,
  isNonLinearVisualization,
  isThreeDAutocanonizerVisualization,
  isThreeDMultiTrackVisualization,
  isThreeDVisualization,
  type VisualizationDimension,
} from "@forever-jukebox/shared/constants/visualization";
import { formatAudioModeTitleLabel } from "./audioMode";
import type { PlayMode } from "@forever-jukebox/shared/constants/playback";

export {
  AUTOCANONIZER_NON_LINEAR_VISUALIZATIONS,
  AUTOCANONIZER_THREE_D_VISUALIZATIONS,
  AUTOCANONIZER_VISUALIZATION_LABELS,
  MULTI_TRACK_VISUALIZATION_DESCRIPTION,
  MULTI_TRACK_VISUALIZATION_LABELS,
  NON_LINEAR_VISUALIZATIONS,
  SONG_SYNC_VISUALIZATION_LABELS,
  getAutocanonizerVisualizationDescription,
  getAutocanonizerVisualizationDimension,
  getMultiTrackVisualizationDescription,
  getMultiTrackVisualizationDimension,
  getSongSyncVisualizationDescription,
  getVisualizationDescription,
  getVisualizationDimension,
  isNonLinearAutocanonizerVisualization,
  isNonLinearVisualization,
  isThreeDAutocanonizerVisualization,
  isThreeDMultiTrackVisualization,
  isThreeDVisualization,
  type VisualizationDimension,
};

export function getVisualizationLabel(index: number, t: TFunction) {
  return VISUALIZATION_LABELS[index] ??
    t("listen.visualizationNumber", { number: index + 1 });
}

// Alphabetical by label; each entry keeps its visualization index.
export function getVisualizationSelectEntries(count: number, t: TFunction) {
  return Array.from({ length: count }, (_, index) => ({
    index,
    label: getVisualizationLabel(index, t),
  })).sort((a, b) =>
    a.label.localeCompare(b.label, undefined, { sensitivity: "base" }),
  );
}

export function getMultiTrackVisualizationSelectEntries(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    index,
    label:
      MULTI_TRACK_VISUALIZATION_LABELS[index] ?? `Multi-Song ${index + 1}`,
  })).sort((a, b) =>
    a.label.localeCompare(b.label, undefined, { sensitivity: "base" }),
  );
}

/**
 * Returns alphabetically sorted dropdown entries for Song Sync visualizers,
 * preserving each entry's canonical index.
 */
export function getSongSyncVisualizationSelectEntries(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    index,
    label:
      SONG_SYNC_VISUALIZATION_LABELS[index] ?? `Song Sync ${index + 1}`,
  })).sort((a, b) =>
    a.label.localeCompare(b.label, undefined, { sensitivity: "base" }),
  );
}

/**
 * Returns alphabetically sorted dropdown entries for Autocanonizer visualizers,
 * preserving each style's canonical index.
 */
export function getAutocanonizerVisualizationSelectEntries(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    index,
    label:
      AUTOCANONIZER_VISUALIZATION_LABELS[index] ??
      `Autocanonizer ${index + 1}`,
  })).sort((a, b) =>
    a.label.localeCompare(b.label, undefined, { sensitivity: "base" }),
  );
}

export function formatTrackTitle(
  baseTitle: string,
  playMode: PlayMode,
  audioMode: JukeboxAudioMode,
  t: TFunction,
) {
  if (playMode === "autocanonizer") {
    return `${baseTitle} (${t("listen.autocanonized")})`;
  }
  if (playMode === "songsync") {
    return `${baseTitle} (${t("listen.songSynced")})`;
  }
  if (playMode === "wubmachine") {
    return `${baseTitle} (${t("listen.wubMachineRemix")})`;
  }
  if (audioMode !== "off") {
    return `${baseTitle} (${formatAudioModeTitleLabel(audioMode, t)})`;
  }
  return baseTitle;
}

export type PreparingAudioMode = "swing" | "instrumental" | "wubmachine" | null;

export function playControlText({
  preparingMode,
  isRunning,
  isPaused,
  t,
}: {
  preparingMode: PreparingAudioMode;
  isRunning: boolean;
  isPaused: boolean;
  t: TFunction;
}) {
  if (preparingMode === "instrumental") {
    return t("listen.preparingInstrumental");
  }
  if (preparingMode === "swing") {
    return t("listen.preparingSwing");
  }
  if (preparingMode === "wubmachine") {
    return t("listen.preparingWubMachine");
  }
  if (isRunning) {
    return t("listen.pause");
  }
  return isPaused ? t("listen.resume") : t("listen.play");
}

export function playControlIcon(preparing: boolean, isRunning: boolean) {
  if (preparing) {
    return "hourglass_top";
  }
  return isRunning ? "pause" : "play_arrow";
}

export function formatPlayVelocity(velocity: number) {
  return velocity > 0 ? `+${velocity}` : `${velocity}`;
}
