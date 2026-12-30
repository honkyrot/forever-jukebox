import { deleteRenderedTracks } from "@forever-jukebox/shared/audio/renderedTrackCache";
import type { VisualDensity } from "@forever-jukebox/shared/viz/JukeboxViz";
import { getAdminKey } from "./admin";
import { isAnalysisComplete, isAnalysisInProgress } from "./analysisStatus";
import { reanalyzeJob } from "./api";
import type { AppContext } from "./context";
import i18n from "./i18n";
import { jobLoadingStep } from "./job-progress";
import { discardCustomAnchorEdit } from "./playback/custom-anchor";
import { clearCachedMultiTrackSources } from "./playback/multi-track-mix";
import { clearCachedSongSyncSources } from "./playback/song-sync";
import { updateVizVisibility } from "./playback/status-ui";
import { applyAnalysisResult, pollAnalysis } from "./playback/track-load";
import { stopPlayback } from "./playback/transport";
import { getPlaybackDeps } from "./runtime";
import { useAppStore } from "./store";
import { setLoadingStep, showToast } from "./ui";

export type BpmMultiplier = 0.5 | 1 | 2;

export const BPM_MULTIPLIER_OPTIONS: readonly BpmMultiplier[] = [0.5, 1, 2];
export const MIN_FORCED_BPM = 20;
export const MAX_FORCED_BPM = 300;

export type PendingReanalyze = {
  jobId: string;
  trackId: string | null;
  currentTempoBpm: number | null;
  currentMultiplier: BpmMultiplier;
  currentForcedBpm: number | null;
  currentVisualSubdivisions?: VisualDensity;
  bpmLocked: boolean;
  adminKey: string | null;
};

/**
 * Normalizes a numeric BPM multiplier to one of the supported presets (0.5, 1, 2).
 */
export function normalizeBpmMultiplier(value: unknown): BpmMultiplier {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (Math.abs(value - 0.5) < 1e-6) {
      return 0.5;
    }
    if (Math.abs(value - 2) < 1e-6) {
      return 2;
    }
  }
  return 1;
}

/**
 * Validates and rounds a forced steady BPM value within [MIN_FORCED_BPM, MAX_FORCED_BPM].
 */
export function normalizeForcedBpm(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  if (value < MIN_FORCED_BPM || value > MAX_FORCED_BPM) {
    return null;
  }
  return Math.round(value * 1000) / 1000;
}

/**
 * Formats a forced steady BPM number without trailing fractional zeros.
 */
export function formatForcedBpm(bpm: number): string {
  return String(Number(bpm.toFixed(3)));
}

/**
 * Estimates the resulting BPM when switching from `currentMultiplier` to `targetMultiplier`.
 */
export function estimateReanalyzedBpm(
  currentBpm: number | null,
  currentMultiplier: BpmMultiplier,
  targetMultiplier: BpmMultiplier,
): number | null {
  if (
    typeof currentBpm !== "number" ||
    !Number.isFinite(currentBpm) ||
    currentBpm <= 0
  ) {
    return null;
  }
  const baseBpm = currentBpm / currentMultiplier;
  return Math.round(baseBpm * targetMultiplier);
}

/**
 * Captures the active track's job identity, BPM state, and admin key before opening the modal.
 */
export function getPendingReanalyze(): PendingReanalyze | null {
  const state = useAppStore.getState();
  const jobId = state.lastJobId;
  if (!jobId) {
    return null;
  }
  return {
    jobId,
    trackId: state.lastTrackId,
    currentTempoBpm: state.trackTempoBpm,
    currentMultiplier: normalizeBpmMultiplier(state.trackBpmMultiplier),
    currentForcedBpm: normalizeForcedBpm(state.trackForcedBpm),
    currentVisualSubdivisions: state.trackVisualSubdivisions,
    bpmLocked: Boolean(state.trackBpmLocked),
    adminKey: getAdminKey(),
  };
}

/**
 * Submits a server-side BPM or visual-detail reanalysis (or admin lock change)
 * and refreshes active playback state.
 */
export async function performReanalyze(
  context: AppContext,
  pending: PendingReanalyze,
  next: {
    bpmMultiplier?: BpmMultiplier;
    forcedBpm?: number | null;
    bpmLocked?: boolean;
    visualSubdivisions?: VisualDensity;
  },
): Promise<boolean> {
  const hasBpmChange = next.bpmMultiplier !== undefined || next.forcedBpm !== undefined;
  const hasVisualChange = next.visualSubdivisions !== undefined;
  const hasReanalyzeChange = hasBpmChange || hasVisualChange;
  if (!hasReanalyzeChange && next.bpmLocked === undefined) {
    return false;
  }

  const requestPayload: {
    bpm_multiplier?: BpmMultiplier;
    forced_bpm?: number | null;
    bpm_locked?: boolean;
    visual_subdivisions?: VisualDensity;
  } = {};
  if (next.forcedBpm !== undefined) {
    requestPayload.forced_bpm = next.forcedBpm;
    if (next.forcedBpm !== null) {
      requestPayload.bpm_multiplier = next.bpmMultiplier ?? 1;
    } else if (next.bpmMultiplier !== undefined) {
      requestPayload.bpm_multiplier = next.bpmMultiplier;
    }
  } else if (next.bpmMultiplier !== undefined) {
    requestPayload.bpm_multiplier = next.bpmMultiplier;
  }
  if (next.visualSubdivisions !== undefined) {
    requestPayload.visual_subdivisions = next.visualSubdivisions;
  }
  if (next.bpmLocked !== undefined) {
    requestPayload.bpm_locked = next.bpmLocked;
  }

  try {
    const response = await reanalyzeJob(
      pending.jobId,
      requestPayload,
      pending.adminKey,
    );
    const liveState = useAppStore.getState();
    const stillViewingJob = liveState.lastJobId === pending.jobId;

    // Lock-only update: update the store flag without interrupting playback or re-polling.
    if (!hasReanalyzeChange) {
      const nextLocked = Boolean(response?.bpm_locked ?? next.bpmLocked);
      if (stillViewingJob) {
        useAppStore.setState({ trackBpmLocked: nextLocked });
      }
      showToast(
        nextLocked ? i18n.t("reanalyze.lockedToast") : i18n.t("reanalyze.unlockedToast"),
        { icon: "lock" },
      );
      return true;
    }

    if (!stillViewingJob) {
      return true;
    }

    // Invalidate derived client caches so swing/wubmachine/mixes rebuild cleanly.
    stopPlayback(context);
    clearCachedMultiTrackSources();
    clearCachedSongSyncSources();
    await deleteRenderedTracks(pending.jobId).catch((err: unknown) => {
      console.warn(`Rendered track delete failed: ${String(err)}`);
    });
    if (pending.trackId && pending.trackId !== pending.jobId) {
      await deleteRenderedTracks(pending.trackId).catch((err: unknown) => {
        console.warn(`Rendered track delete failed: ${String(err)}`);
      });
    }

    discardCustomAnchorEdit(context);
    context.engine.clearDeletedEdges();
    context.jukebox?.setSelectedEdge(null);
    const nextMultiplier: BpmMultiplier = hasBpmChange
      ? next.forcedBpm != null
        ? 1
        : (next.bpmMultiplier ?? 1)
      : pending.currentMultiplier;
    const nextForcedBpm = hasBpmChange
      ? (next.forcedBpm ?? null)
      : pending.currentForcedBpm;
    const nextVisualSubdivisions: VisualDensity =
      next.visualSubdivisions ?? pending.currentVisualSubdivisions ?? 1;
    useAppStore.setState({
      analysisLoaded: false,
      vizData: null,
      selectedEdge: null,
      branchStats: null,
      deletedEdgeIds: [],
      trackBpmMultiplier: nextMultiplier,
      trackForcedBpm: nextForcedBpm,
      trackVisualSubdivisions: nextVisualSubdivisions,
      trackBpmLocked: Boolean(response?.bpm_locked ?? next.bpmLocked ?? pending.bpmLocked),
    });

    const playbackDeps = getPlaybackDeps() ?? {};

    if (response && isAnalysisComplete(response)) {
      applyAnalysisResult(context, response, playbackDeps.onAnalysisLoaded);
      showToast(i18n.t("reanalyze.completed"), { icon: "speed" });
      return true;
    }

    if (response && isAnalysisInProgress(response)) {
      const progress =
        typeof response.progress === "number" ? response.progress : null;
      setLoadingStep(
        context,
        jobLoadingStep(response.status, progress, response.message),
      );
      updateVizVisibility();
      showToast(i18n.t("reanalyze.started"), { icon: "speed" });
      void pollAnalysis(context, playbackDeps, pending.jobId);
      return true;
    }

    updateVizVisibility();
    showToast(i18n.t("reanalyze.started"), { icon: "speed" });
    void pollAnalysis(context, playbackDeps, pending.jobId);
    return true;
  } catch (err) {
    const status = (err as { status?: number } | null)?.status;
    if (status === 403) {
      showToast(i18n.t("reanalyze.lockedError"), { tone: "error" });
    } else if (status === 409) {
      showToast(i18n.t("reanalyze.inProgressError"), { tone: "error" });
    } else {
      showToast(i18n.t("reanalyze.failed"), { tone: "error" });
    }
    return false;
  }
}
