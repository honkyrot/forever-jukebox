import type { JukeboxAudioMode } from "../audio/audioModes";
import { DEFAULT_BAR_ALIGNMENT_MODE, normalizeBarAlignmentMode } from "./graph";
import { DEFAULT_JUKEBOX_CONFIG, type JukeboxEngine } from "./JukeboxEngine";
import type { JukeboxConfig } from "./types";

// minLongBranchPercent only matters once justLongBranches is on, which is itself non-default.
export function hasNonDefaultTuningConfig(
  config: JukeboxConfig,
  defaults: JukeboxConfig = DEFAULT_JUKEBOX_CONFIG,
): boolean {
  return (
    config.maxBranches !== defaults.maxBranches ||
    config.currentThreshold !== defaults.currentThreshold ||
    (config.crossTrackThreshold ?? 0) !== (defaults.crossTrackThreshold ?? 0) ||
    config.justBackwards !== defaults.justBackwards ||
    config.justLongBranches !== defaults.justLongBranches ||
    config.removeSequentialBranches !== defaults.removeSequentialBranches ||
    (config.maxLongBranchPercent ?? 0) !== (defaults.maxLongBranchPercent ?? 0) ||
    normalizeBarAlignmentMode(config.barAlignmentMode) !==
      normalizeBarAlignmentMode(
        defaults.barAlignmentMode ?? DEFAULT_BAR_ALIGNMENT_MODE,
      ) ||
    config.minRandomBranchChance !== defaults.minRandomBranchChance ||
    config.maxRandomBranchChance !== defaults.maxRandomBranchChance ||
    config.randomBranchChanceDelta !== defaults.randomBranchChanceDelta
  );
}

// True when a tuning reset would change something: config, deleted branches,
// or a user anchor other than the track's default anchor.
export function hasNonDefaultTuning(
  engine: Pick<JukeboxEngine, "getConfig" | "getGraphState" | "getVisualizationData">,
  defaults: JukeboxConfig = DEFAULT_JUKEBOX_CONFIG,
): boolean {
  return (
    hasNonDefaultTuningConfig(engine.getConfig(), defaults) ||
    (engine.getGraphState()?.allEdges.some((edge) => edge.deleted) ?? false) ||
    (engine.getVisualizationData()?.userAnchorEdgeId ?? null) !== null
  );
}

// Branch stats is a sticky preference, so it never counts as a change to reset.
export function hasNonDefaultExtras(extras: {
  audioMode: JukeboxAudioMode;
  bringItHomeMode: boolean;
}): boolean {
  return extras.audioMode !== "off" || extras.bringItHomeMode;
}
