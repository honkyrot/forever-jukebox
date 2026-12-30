import type { AppContext } from "../context";
import {
  PENDING_STEP,
  setAnalysisStatus,
  setLoadingStep,
  setTrackStepProgress,
  showToast,
} from "../ui";
import {
  fetchAnalysis,
  fetchAudio,
  fetchJobBySource,
  recordPlay,
  retryJob,
  startYoutubeAnalysis,
  type AnalysisComplete,
  type AnalysisResponse,
} from "../api";
import {
  isAnalysisComplete,
  isAnalysisFailed,
  isAnalysisInProgress,
} from "../analysisStatus";
import {
  moveCachedTrack,
  readCachedTrack,
  touchCachedTrack,
  updateCachedTrack,
} from "../cache";
import { ANALYSIS_POLL_INTERVAL_MS } from "../constants";
import { getDeleteToken } from "../delete-tokens";
import { formatErrorForDisplay } from "../errorDisplay";
import i18n from "../i18n";
import { isLikelyJobId } from "../identity";
import { TRACK_STEP, analysisStep, jobLoadingStep } from "../job-progress";
import {
  activatePlaylistTrack,
  emptyPlaylist,
  isPlaylistActive,
  normalizePlaylistSourceType,
  PLAYLIST_MAX_TRACKS,
  playlistTrackKey,
  replaceActivePlaylistTrack,
  replacedPlaylistTrackTitle,
  savePlaylist,
  type PlaylistSourceType,
  type PlaylistTrack,
} from "../playlist";
import {
  resolveStoredBpmBarBeatOffsetForTrack,
  resolveStoredBpmBarDenominator,
  resolveStoredBpmBarNumerator,
  resolveStoredTimeSignatureSimilarityRestrictForTrack,
} from "../bpmBarTimeSignature";
import { resolveTrackBaseTempoBpm } from "../liveBpm";
import { getCurrentTrackId, useAppStore } from "../store";
import {
  bumpLoadGeneration,
  getLoadGeneration,
  isStaleLoad,
} from "./load-generation";
import {
  applyTuningParams,
  resetAudioModeToOff,
  syncTuningParamsState,
  writeTuningParamsToUrl,
} from "../tuning";
import {
  closeInfo,
  closeTuning,
  resetLiveBpm,
  syncVolumeUI,
  updateListenTimeDisplay,
  updateTrackInfo,
  updateVizVisibility,
} from "./status-ui";
import { maybePrepareInstrumentalMode } from "./instrumental";
import {
  DEFAULT_TIME_SIGNATURE_BRANCH_MODE,
  DEFAULT_TIME_SIGNATURE_DENOMINATOR,
  DEFAULT_TIME_SIGNATURE_NUMERATOR,
  type JukeboxConfig,
} from "@forever-jukebox/shared";
import {
  DEFAULT_BEATS_PER_BAR,
  DEFAULT_METRONOME_BEAT_OFFSET,
  detectTrackBeatsPerBar,
} from "@forever-jukebox/shared/audio/MetronomeOverlayService";
import { cancelInstrumentalRender } from "@forever-jukebox/shared/audio/instrumentalRenderer";
import { maybePrepareSwingMode } from "./swing";
import {
  maybePrepareWubMachine,
  resetWubMachine,
  setWubMachineAnalysis,
} from "./wubmachine";
import { stopPlayback } from "./transport";
import { discardCustomAnchorEdit } from "./custom-anchor";
import {
  clearTrackLyrics,
  loadLyricsForCurrentTrack,
  resolveStoredLyricsOffsetForTrack,
} from "../lyrics";
import {
  clearCachedMultiTrackSources,
  syncMetronomeOverlayFromStore,
} from "./multi-track-mix";
import { clearCachedSongSyncSources } from "./song-sync";
import { syncPredictedJumps } from "./branch-lookahead";
import {
  applyAnchorBranch,
  applyDeletedEdges,
  syncDeletedEdgeState,
} from "./tuning-forms";

const GENERIC_LOAD_ERROR_MESSAGE = () => i18n.t("errors.generic");
// Cap retries once server analysis is complete so undecodable or persistently
// missing audio cannot trap the UI in an infinite 100% polling loop.
const MAX_COMPLETE_AUDIO_LOAD_RETRIES = 3;
const MAX_COMPLETE_APPLY_RETRIES = 3;
let pollController: AbortController | null = null;

type AudioLoadResult =
  | { ok: true }
  | { ok: false; fatal: boolean; error: unknown; stale?: boolean };

export type PlaybackDeps = {
  onTrackChange?: (trackId: string | null) => void;
  onAnalysisLoaded?: (response: AnalysisComplete) => void;
  onPlaylistChange?: () => void;
};

export type TrackLoadOptions = {
  preserveUrlTuning?: boolean;
  playlistLoad?: boolean;
  preservePlaylist?: boolean;
  selectedTrack?: PlaylistTrack | null;
  // Called when a job-id load finds the API has no such job.
  onJobMissing?: () => void;
};

function maybeUpdateDeleteEligibility(
  response: AnalysisResponse | null,
  jobIdOverride?: string | null,
) {
  if (!response) {
    return;
  }
  const jobId = jobIdOverride ?? ("id" in response ? response.id : undefined);
  if (!jobId || useAppStore.getState().deleteEligibilityJobId === jobId) {
    return;
  }
  let eligible = false;
  const createdAt = "created_at" in response ? response.created_at : undefined;
  if (typeof createdAt === "string") {
    const createdMs = Date.parse(createdAt);
    if (!Number.isNaN(createdMs)) {
      const ageMs = Date.now() - createdMs;
      eligible = ageMs <= 30 * 60 * 1000 && getDeleteToken(jobId) !== null;
    }
  } else {
    useAppStore.setState({ deleteEligible: false });
    useAppStore.setState({ deleteEligibilityJobId: null });
    return;
  }
  useAppStore.setState({ deleteEligibilityJobId: jobId });
  useAppStore.setState({ deleteEligible: eligible });
}

export function resetForNewTrack(
  context: AppContext,
  options?: { clearTuning?: boolean },
) {
  bumpLoadGeneration();
  clearCachedMultiTrackSources();
  clearCachedSongSyncSources();
  clearTrackLyrics();
  discardCustomAnchorEdit(context);
  const {
    autocanonizer,
    cowbellOverlay,
    engine,
    jukebox,
    metronomeOverlay,
    player,
    songsync,
    defaultConfig,
  } = context;
  const shouldClearTuning = options?.clearTuning ?? false;
  const shouldPreserveTuning = options?.clearTuning === false;
  const preservedTuningParams = shouldPreserveTuning
    ? useAppStore.getState().tuningParams
    : null;
  const hadTrackLoaded =
    useAppStore.getState().audioLoaded ||
    useAppStore.getState().analysisLoaded ||
    useAppStore.getState().lastJobId !== null ||
    useAppStore.getState().lastTrackId !== null ||
    useAppStore.getState().trackTitle !== null;
  if (hadTrackLoaded) {
    resetAudioModeToOff(player);
  }
  cowbellOverlay.disable();
  cowbellOverlay.setSectionStartBeatIndices([]);
  metronomeOverlay.disable();
  metronomeOverlay.setBeatsPerBar(undefined);
  metronomeOverlay.setBeatsPerBarOverride(null);
  metronomeOverlay.setBeatOffset(DEFAULT_METRONOME_BEAT_OFFSET);
  useAppStore.setState({
    metronomeEnabled: false,
    metronomeDetectedBeatsPerBar: DEFAULT_BEATS_PER_BAR,
  });
  cancelInstrumentalRender();
  useAppStore.setState({
    audioModeRenderToken: useAppStore.getState().audioModeRenderToken + (1),
  });
  useAppStore.setState({ audioModePreparing: false });
  cancelPoll();
  useAppStore.setState({ shiftBranching: false });
  engine.setForceBranch(false);
  engine.setFreezeCurrentBeat(false);
  engine.setPlayVelocity(1);
  useAppStore.setState({ bringItHomeMode: false });
  engine.setBringItHomeMode(false);
  useAppStore.setState({ selectedEdge: null });
  jukebox?.setSelectedEdge(null);
  useAppStore.setState({ branchStats: null });
  engine.clearDeletedEdges();
  useAppStore.setState({ deletedEdgeIds: [] });
  useAppStore.setState({ audioLoaded: false });
  useAppStore.setState({ analysisLoaded: false });
  useAppStore.setState({ audioLoadInFlight: false });
  useAppStore.setState({ multiTrackEnabled: false });
  useAppStore.setState({
    songSyncEnabled: false,
    songSyncTracks: [],
    songSyncTrackSeconds: [],
    songSyncMasterTrackIndex: 0,
  });
  useAppStore.setState({
    autocanonizerMixEnabled: false,
    autocanonizerQuadMode: false,
    autocanonizerDualVoiceCount: 2,
    autocanonizerMixTrackTitles: null,
    autocanonizerOtherDurationSec: null,
    autocanonizerMainGainPct: 100,
    autocanonizerOtherGainPct: 100,
    autocanonizerPinkGainPct: 100,
    autocanonizerGoldGainPct: 100,
    autocanonizerVioletGainPct: 100,
    autocanonizerAquaGainPct: 100,
    autocanonizerRedGainPct: 100,
    autocanonizerLimeGainPct: 100,
  });
  autocanonizer?.setDualVoiceCount?.(2);
  autocanonizer?.setStreamGains?.(1, 1);
  autocanonizer?.setQuadStreamGains?.(1, 1);
  autocanonizer?.setOctupleStreamGains?.(1, 1, 1, 1);
  player.clearPostMixTrackGains?.();
  player.setPostMixNormalization?.(
    Boolean(useAppStore.getState().audioNormalizationEnabled),
  );
  useAppStore.setState({ lastJobId: null });
  useAppStore.setState({ lastTrackId: null });
  useAppStore.setState({ lastSourceId: null });
  useAppStore.setState({ lastSourceProvider: null });
  useAppStore.setState({ lastPlayCountedJobId: null });
  updateVizVisibility();
  useAppStore.setState({ playTimerMs: 0 });
  useAppStore.setState({ lastPlayStamp: null });
  useAppStore.setState({
    lastBeatIndex: null,
    autocanonizerMainSeconds: 0,
    autocanonizerOtherSeconds: 0,
    autocanonizerPinkSeconds: 0,
    autocanonizerGoldSeconds: 0,
    autocanonizerVioletSeconds: 0,
    autocanonizerAquaSeconds: 0,
    autocanonizerRedSeconds: 0,
    autocanonizerLimeSeconds: 0,
  });
  updateListenTimeDisplay();
  useAppStore.setState({ beatsPlayedText: "0" });
  closeTuning();
  closeInfo();
  if (useAppStore.getState().isRunning || useAppStore.getState().isPaused) {
    stopPlayback(context);
  }
  autocanonizer?.reset();
  songsync?.reset();
  resetWubMachine(context);
  if (shouldClearTuning) {
    useAppStore.setState({ tuningParams: null });
  }
  engine.updateConfig({
    ...defaultConfig,
    crossTrackOnly: false,
    crossTrackThreshold: 0,
    coverSync: false,
    timeSignatureBranching: false,
    timeSignatureBranchMode: DEFAULT_TIME_SIGNATURE_BRANCH_MODE,
    timeSignatureNumerator: DEFAULT_TIME_SIGNATURE_NUMERATOR,
    timeSignatureDenominator: DEFAULT_TIME_SIGNATURE_DENOMINATOR,
    timeSignatureTrackOffsets: [],
    timeSignatureSimilarityRestrict: false,
    timeSignatureSimilarityNumerator: DEFAULT_TIME_SIGNATURE_NUMERATOR,
    timeSignatureSimilarityDenominator: DEFAULT_TIME_SIGNATURE_DENOMINATOR,
  });
  useAppStore.setState({
    timeSignatureSimilarityRestrictEnabled: false,
    timeSignatureSimilarityNumerator: DEFAULT_TIME_SIGNATURE_NUMERATOR,
    timeSignatureSimilarityDenominator: DEFAULT_TIME_SIGNATURE_DENOMINATOR,
    timeSignatureTrackOffsets: [],
    bpmBarBeatOffset: 0,
    vizStatsPulseId: 0,
    vizStatsPulseBeatIndex: null,
    vizStatsPulseBeat: null,
  });
  syncVolumeUI(context);
  useAppStore.setState({
    analysisStatusText: () => i18n.t("status.noTrack"),
    loadingStep: null,
  });
  useAppStore.setState({ trackDurationSec: null });
  useAppStore.setState({ trackTitle: null });
  useAppStore.setState({ trackArtist: null });
  useAppStore.setState({
    trackBpmMultiplier: 1,
    trackBpmLocked: false,
    trackForcedBpm: null,
    trackVisualSubdivisions: 1,
    reanalyzeModalOpen: false,
  });
  useAppStore.setState({ deleteEligible: false });
  useAppStore.setState({ deleteEligibilityJobId: null });
  useAppStore.setState({ vizData: null });
  resetLiveBpm(null);
  if (shouldPreserveTuning) {
    useAppStore.setState({ tuningParams: preservedTuningParams });
  } else {
    syncTuningParamsState(context);
  }
  updateTrackInfo(context);
  const emptyVizData = {
    beats: [],
    beatVisits: [],
    beatColors: [],
    edges: [],
    lastBranchPoint: -1,
    anchorEdgeId: null,
    userAnchorEdgeId: null,
    putBackAnchorEdgeId: null,
  };
  jukebox?.setData(emptyVizData);
  jukebox?.reset();
  syncPredictedJumps(context);
}

/**
 * Fetch and decode audio for a job, distinguishing fatal decode errors
 * (such as unsupported codecs) from retryable fetch failures.
 */
async function loadAudioFromJobDetailed(
  context: AppContext,
  jobId: string,
): Promise<AudioLoadResult> {
  const { autocanonizer, player } = context;
  const generation = getLoadGeneration();
  let buffer: ArrayBuffer;
  try {
    buffer = await fetchAudio(jobId, undefined, (fraction) => {
      if (!isStaleLoad(generation)) {
        setTrackStepProgress(fraction);
      }
    });
  } catch (err) {
    const stale = isStaleLoad(generation);
    if (!stale) {
      console.warn(`Audio load failed: ${String(err)}`);
      useAppStore.setState({ audioLoadInFlight: false });
    }
    return { ok: false, fatal: false, error: err, stale };
  }
  // A newer load started while this download was in flight: its audio
  // must not reach the player, the store, or the cache (where it would
  // persist under the newer track's id).
  if (isStaleLoad(generation)) {
    return { ok: false, fatal: false, error: null, stale: true };
  }
  try {
    await player.decode(buffer);
  } catch (err) {
    const stale = isStaleLoad(generation);
    if (!stale) {
      console.warn(`Audio decode failed: ${String(err)}`);
      useAppStore.setState({ audioLoadInFlight: false });
    }
    // Decode errors mean the downloaded bytes cannot be played by this browser;
    // retrying the same file will never succeed.
    return { ok: false, fatal: true, error: err, stale };
  }
  if (isStaleLoad(generation)) {
    return { ok: false, fatal: false, error: null, stale: true };
  }
  autocanonizer?.setAudio(player.getBuffer(), player.getContext());
  useAppStore.setState({ audioLoaded: true });
  useAppStore.setState({ audioLoadInFlight: false });
  updateVizVisibility();
  updateTrackInfo(context);
  maybePrepareSwingMode(context);
  maybePrepareInstrumentalMode(context);
  maybePrepareWubMachine(context);
  const cacheId = useAppStore.getState().lastTrackId ?? useAppStore.getState().lastJobId;
  if (cacheId) {
    updateCachedTrack(cacheId, { audio: buffer, jobId }).catch((err) => {
      console.warn(`Cache save failed: ${String(err)}`);
    });
  }
  return { ok: true };
}

/**
 * Fetch and decode audio for a job, returning true when audio is ready for playback.
 */
export async function loadAudioFromJob(context: AppContext, jobId: string) {
  const result = await loadAudioFromJobDetailed(context, jobId);
  return result.ok;
}

export function applyAnalysisResult(
  context: AppContext,
  response: AnalysisComplete,
  onAnalysisLoaded?: (response: AnalysisComplete) => void,
): boolean {
  if (response?.status !== "complete" || !response.result) {
    return false;
  }
  maybeUpdateDeleteEligibility(response, response.id);
  const { autocanonizer, cowbellOverlay, engine, jukebox, metronomeOverlay } =
    context;
  if (!autocanonizer || !jukebox) {
    return false;
  }
  const songId = response.id || getCurrentTrackId();
  const previousRestrictEnabled =
    useAppStore.getState().timeSignatureSimilarityRestrictEnabled;
  const savedOffset = resolveStoredBpmBarBeatOffsetForTrack(songId);
  const restoredTrackOffsets = savedOffset !== 0 ? [savedOffset] : [];
  const savedRestrict =
    resolveStoredTimeSignatureSimilarityRestrictForTrack(songId);
  const restoredRestrictEnabled = savedRestrict !== null;
  const restoredRestrictNumerator =
    savedRestrict?.numerator ?? DEFAULT_TIME_SIGNATURE_NUMERATOR;
  const restoredRestrictDenominator =
    savedRestrict?.denominator ?? DEFAULT_TIME_SIGNATURE_DENOMINATOR;
  useAppStore.setState({
    bpmBarBeatOffset: savedOffset,
    timeSignatureTrackOffsets: restoredTrackOffsets,
    timeSignatureSimilarityRestrictEnabled: restoredRestrictEnabled,
    timeSignatureSimilarityNumerator: restoredRestrictNumerator,
    timeSignatureSimilarityDenominator: restoredRestrictDenominator,
    ...(restoredRestrictEnabled
      ? {
          bpmBarNumerator: restoredRestrictNumerator,
          bpmBarDenominator: restoredRestrictDenominator,
        }
      : previousRestrictEnabled
        ? {
            bpmBarNumerator: resolveStoredBpmBarNumerator(),
            bpmBarDenominator: resolveStoredBpmBarDenominator(),
          }
        : {}),
  });
  // The store holds the loading track's tuning; the URL may belong to another tab.
  const tuning = new URLSearchParams(useAppStore.getState().tuningParams ?? "");
  applyTuningParams(context, tuning);
  const restoredConfigPatch: Partial<JukeboxConfig> = {};
  if (savedOffset !== 0) {
    restoredConfigPatch.timeSignatureTrackOffsets = restoredTrackOffsets;
  }
  if (restoredRestrictEnabled) {
    restoredConfigPatch.timeSignatureSimilarityRestrict = true;
    restoredConfigPatch.timeSignatureSimilarityNumerator =
      restoredRestrictNumerator;
    restoredConfigPatch.timeSignatureSimilarityDenominator =
      restoredRestrictDenominator;
  } else if (previousRestrictEnabled) {
    restoredConfigPatch.timeSignatureSimilarityRestrict = false;
    restoredConfigPatch.timeSignatureSimilarityNumerator =
      DEFAULT_TIME_SIGNATURE_NUMERATOR;
    restoredConfigPatch.timeSignatureSimilarityDenominator =
      DEFAULT_TIME_SIGNATURE_DENOMINATOR;
  }
  if (Object.keys(restoredConfigPatch).length > 0) {
    engine.updateConfig(restoredConfigPatch);
  }
  engine.loadAnalysis(response.result);
  cowbellOverlay.setSectionStartBeatIndices(engine.getSectionStartBeatIndices());
  const detectedBeatsPerBar = detectTrackBeatsPerBar(
    engine.getVisualizationData()?.beats,
    response.result.track?.time_signature,
  );
  metronomeOverlay.setBeatsPerBar(detectedBeatsPerBar);
  useAppStore.setState({ metronomeDetectedBeatsPerBar: detectedBeatsPerBar });
  syncMetronomeOverlayFromStore(context);
  applyDeletedEdges(context, tuning);
  applyAnchorBranch(context, tuning);
  autocanonizer.setAnalysis(response.result, response.result.track?.duration);
  setWubMachineAnalysis(response.result);
  useAppStore.setState({ vizData: engine.getVisualizationData() });
  const data = useAppStore.getState().vizData;
  if (data) {
    jukebox.setData(data);
  }
  const baseTempo = resolveTrackBaseTempoBpm(
    response.result.track?.tempo,
    data?.beats,
  );
  resetLiveBpm(baseTempo);
  useAppStore.setState({ selectedEdge: null });
  jukebox.setSelectedEdge(null);
  useAppStore.setState({ branchStats: null });
  syncDeletedEdgeState(context);
  syncPredictedJumps(context);
  useAppStore.setState({ analysisLoaded: true });
  updateVizVisibility();
  maybePrepareSwingMode(context);
  maybePrepareInstrumentalMode(context);
  maybePrepareWubMachine(context);
  const resultTrack = response.result.track ?? null;
  const track = resultTrack ?? response.track;
  const title = track?.title;
  const artist = track?.artist;
  useAppStore.setState({ trackTitle: typeof title === "string" ? title : null });
  useAppStore.setState({ trackArtist: typeof artist === "string" ? artist : null });
  const resultVisualSubbeats = (
    response.result as {
      visual_subbeats?: { subdivisions?: unknown; items?: unknown };
    }
  )?.visual_subbeats;
  const parsedResultSubdivisions: 1 | 2 | 4 | 8 | 16 | 32 | 64 | 128 =
    resultVisualSubbeats &&
    (resultVisualSubbeats.subdivisions === 2 ||
      resultVisualSubbeats.subdivisions === 4 ||
      resultVisualSubbeats.subdivisions === 8 ||
      resultVisualSubbeats.subdivisions === 16 ||
      resultVisualSubbeats.subdivisions === 32 ||
      resultVisualSubbeats.subdivisions === 64 ||
      resultVisualSubbeats.subdivisions === 128) &&
    Array.isArray(resultVisualSubbeats.items) &&
    resultVisualSubbeats.items.length > 0
      ? resultVisualSubbeats.subdivisions
      : 1;
  useAppStore.setState({
    trackDurationSec:
      typeof track?.duration === "number" && Number.isFinite(track.duration)
        ? track.duration
        : null,
    trackBpmMultiplier:
      response.bpm_multiplier ??
      (typeof resultTrack?.bpm_multiplier === "number" &&
      Number.isFinite(resultTrack.bpm_multiplier)
        ? resultTrack.bpm_multiplier
        : 1),
    trackBpmLocked: Boolean(response.bpm_locked),
    trackForcedBpm:
      typeof response.forced_bpm === "number" && Number.isFinite(response.forced_bpm)
        ? response.forced_bpm
        : response.forced_bpm === null
          ? null
          : typeof resultTrack?.forced_bpm === "number" &&
              Number.isFinite(resultTrack.forced_bpm)
            ? resultTrack.forced_bpm
            : null,
    trackVisualSubdivisions: parsedResultSubdivisions,
  });
  updateTrackInfo(context);
  const lyricsTrackKey =
    useAppStore.getState().lastTrackId ??
    useAppStore.getState().lastJobId ??
    response.id;
  useAppStore.setState({
    lyricsOffsetSec: resolveStoredLyricsOffsetForTrack(lyricsTrackKey),
  });
  void loadLyricsForCurrentTrack();
  syncActivePlaylistTrackFromLoaded();
  savePlaylist(useAppStore.getState().playlist);
  onAnalysisLoaded?.(response);
  if (useAppStore.getState().playMode === "jukebox") {
    writeTuningParamsToUrl(useAppStore.getState().tuningParams, true);
  }
  const jobId = response.id || useAppStore.getState().lastJobId;
  if (jobId) {
    recordPlayOnce(jobId).catch((err) => {
      console.warn(`Failed to record play: ${String(err)}`);
    });
  }
  return true;
}

async function recordPlayOnce(jobId: string) {
  if (useAppStore.getState().lastPlayCountedJobId === jobId) {
    return;
  }
  useAppStore.setState({ lastPlayCountedJobId: jobId });
  try {
    await recordPlay(jobId);
  } catch (err) {
    // Only clear our own guard; a newer track may own the field by now.
    if (useAppStore.getState().lastPlayCountedJobId === jobId) {
      useAppStore.setState({ lastPlayCountedJobId: null });
    }
    throw err;
  }
}

export async function pollAnalysis(
  context: AppContext,
  deps: PlaybackDeps,
  jobId: string,
) {
  const controller = new AbortController();
  const generation = getLoadGeneration();
  pollController?.abort();
  pollController = controller;
  useAppStore.setState({ analysisPollInFlight: true });
  let completeAudioFailures = 0;
  let completeApplyFailures = 0;
  try {
    while (true) {
      if (controller.signal.aborted || isStaleLoad(generation)) {
        return;
      }
      let response: Awaited<ReturnType<typeof fetchAnalysis>>;
      try {
        response = await fetchAnalysis(jobId, controller.signal);
      } catch (err) {
        // A newer load cancelled this poll while the request was in flight;
        // exit silently instead of surfacing the abort as a load error.
        if (controller.signal.aborted) {
          return;
        }
        throw err;
      }
      if (!response) {
        setAnalysisStatus(context, GENERIC_LOAD_ERROR_MESSAGE);
        return;
      }
      const previousTrackId = normalizeTrackIdentityFromResponse(deps, response);
      await migrateCachedAudioForResponse(context, response, previousTrackId);
      if (isStaleLoad(generation)) {
        return;
      }
      maybeUpdateDeleteEligibility(response, jobId);
      if (isAnalysisInProgress(response)) {
        const progress =
          typeof response.progress === "number" ? response.progress : null;
        setLoadingStep(context, jobLoadingStep(response.status, progress, response.message));
        if (
          response.status !== "downloading" &&
          !useAppStore.getState().audioLoaded &&
          !useAppStore.getState().audioLoadInFlight
        ) {
          useAppStore.setState({ audioLoadInFlight: true });
          await loadAudioFromJob(context, jobId);
          if (isStaleLoad(generation)) {
            return;
          }
        }
      } else if (isAnalysisFailed(response)) {
        setAnalysisStatus(
          context,
          () =>
            formatErrorForDisplay(response.error, {
              sourceProvider: response.source_provider,
              errorCode: response.error_code,
              fallback: i18n.t("status.loadingFailed"),
            }),
        );
        return;
      } else if (isAnalysisComplete(response)) {
        if (useAppStore.getState().loadingStep?.task === "serverAnalysis") {
          setLoadingStep(context, analysisStep("track"));
        }
        if (!useAppStore.getState().audioLoaded) {
          const audioResult = await loadAudioFromJobDetailed(context, jobId);
          if (isStaleLoad(generation)) {
            return;
          }
          if (!audioResult.ok) {
            completeAudioFailures += 1;
            // Bail out immediately on fatal decode errors or after bounded transient retries.
            if (
              audioResult.fatal ||
              completeAudioFailures >= MAX_COMPLETE_AUDIO_LOAD_RETRIES
            ) {
              setAnalysisStatus(
                context,
                () =>
                  i18n.t("status.loadFailed", {
                    error: formatErrorForDisplay(audioResult.error),
                  }),
              );
              return;
            }
            await delay(ANALYSIS_POLL_INTERVAL_MS, controller.signal);
            continue;
          }
        }
        if (applyAnalysisResult(context, response, deps.onAnalysisLoaded)) {
          return;
        }
        completeApplyFailures += 1;
        if (completeApplyFailures >= MAX_COMPLETE_APPLY_RETRIES) {
          setAnalysisStatus(context, GENERIC_LOAD_ERROR_MESSAGE);
          return;
        }
      }
      await delay(ANALYSIS_POLL_INTERVAL_MS, controller.signal);
      if (controller.signal.aborted || isStaleLoad(generation)) {
        return;
      }
    }
  } finally {
    if (pollController === controller) {
      pollController = null;
      useAppStore.setState({ analysisPollInFlight: false });
    }
  }
}

// The active entry for this source when it was queued from search and so may have no job yet.
function queuedPlaylistTrack(source: { provider: string; id: string }): PlaylistTrack | null {
  const playlist = useAppStore.getState().playlist;
  const active = isPlaylistActive(playlist) ? playlist.tracks[playlist.currentIndex] : null;
  return active?.queued && active.id === source.id && source.provider === "youtube"
    ? active
    : null;
}

// Stores the job id in the queued entry that is still active.
function adoptQueuedPlaylistJob(
  deps: PlaybackDeps,
  track: PlaylistTrack,
  response: AnalysisResponse | null,
) {
  const jobId = response?.id;
  const playlist = useAppStore.getState().playlist;
  const active = isPlaylistActive(playlist) ? playlist.tracks[playlist.currentIndex] : null;
  if (!jobId || !active || playlistTrackKey(active) !== playlistTrackKey(track)) {
    return;
  }
  const adopted = {
    ...withoutQueued(active),
    id: jobId,
    sourceType: normalizePlaylistSourceType(response.source_provider),
  };
  // An entry for the same job is merged into this one: keep its stored tuning and mode.
  const existing = playlist.tracks.find(
    (candidate) => playlistTrackKey(candidate) === playlistTrackKey(adopted),
  );
  useAppStore.setState({
    playlist: replaceActivePlaylistTrack(
      playlist,
      existing
        ? { ...adopted, tuningParams: existing.tuningParams, playMode: existing.playMode }
        : adopted,
    ),
  });
  // The analysis applies the stored tuning, and the loaded track's tuning is synced back into the entry.
  if (
    existing &&
    (existing.playMode ?? "jukebox") === "jukebox" &&
    useAppStore.getState().playMode === "jukebox"
  ) {
    useAppStore.setState({ tuningParams: existing.tuningParams ?? null });
    writeTuningParamsToUrl(existing.tuningParams ?? null, true);
  }
  savePlaylist(useAppStore.getState().playlist);
  deps.onPlaylistChange?.();
}

function withoutQueued(track: PlaylistTrack): PlaylistTrack {
  const { queued: _queued, ...rest } = track;
  return rest;
}

async function continueTrackLoadWithResponse(
  context: AppContext,
  deps: PlaybackDeps,
  response: AnalysisResponse | null,
): Promise<boolean> {
  const generation = getLoadGeneration();
  if (!response?.id) {
    setAnalysisStatus(context, GENERIC_LOAD_ERROR_MESSAGE);
    return false;
  }
  const previousTrackId = normalizeTrackIdentityFromResponse(deps, response);
  await migrateCachedAudioForResponse(context, response, previousTrackId);
  if (isStaleLoad(generation)) {
    return false;
  }
  maybeUpdateDeleteEligibility(response, response.id);
  if (isAnalysisInProgress(response)) {
    await pollAnalysis(context, deps, response.id);
    return !isStaleLoad(generation);
  }
  if (isAnalysisFailed(response)) {
    setAnalysisStatus(
      context,
      () =>
        formatErrorForDisplay(response.error, {
          sourceProvider: response.source_provider,
          errorCode: response.error_code,
          fallback: i18n.t("status.loadingFailed"),
        }),
    );
    return false;
  }
  if (isAnalysisComplete(response)) {
    if (!useAppStore.getState().audioLoaded) {
      const audioResult = await loadAudioFromJobDetailed(context, response.id);
      if (isStaleLoad(generation)) {
        return false;
      }
      if (!audioResult.ok) {
        if (audioResult.fatal) {
          setAnalysisStatus(
            context,
            () =>
              i18n.t("status.loadFailed", {
                error: formatErrorForDisplay(audioResult.error),
              }),
          );
          return false;
        }
        await pollAnalysis(context, deps, response.id);
        return !isStaleLoad(generation);
      }
    }
    if (!applyAnalysisResult(context, response, deps.onAnalysisLoaded)) {
      return false;
    }
    return true;
  }
  return false;
}

function normalizeTrackIdentityFromResponse(
  deps: PlaybackDeps,
  response: AnalysisResponse,
) {
  if (!response.id) {
    return null;
  }
  const previousTrackId = useAppStore.getState().lastTrackId;
  useAppStore.setState({ lastJobId: response.id });
  useAppStore.setState({ lastTrackId: response.id });
  useAppStore.setState({
    lastSourceId:
      typeof response.source_id === "string" ? response.source_id : null,
  });
  if (typeof response.source_provider === "string") {
    useAppStore.setState({ lastSourceProvider: response.source_provider });
  }
  if (typeof response.bpm_multiplier === "number" && Number.isFinite(response.bpm_multiplier)) {
    useAppStore.setState({ trackBpmMultiplier: response.bpm_multiplier });
  }
  if (typeof response.bpm_locked === "boolean") {
    useAppStore.setState({ trackBpmLocked: response.bpm_locked });
  }
  if (response.forced_bpm !== undefined) {
    useAppStore.setState({
      trackForcedBpm:
        typeof response.forced_bpm === "number" && Number.isFinite(response.forced_bpm)
          ? response.forced_bpm
          : null,
    });
  }
  if (
    response.visual_subdivisions === 1 ||
    response.visual_subdivisions === 2 ||
    response.visual_subdivisions === 4 ||
    response.visual_subdivisions === 8 ||
    response.visual_subdivisions === 16 ||
    response.visual_subdivisions === 32 ||
    response.visual_subdivisions === 64 ||
    response.visual_subdivisions === 128
  ) {
    useAppStore.setState({
      trackVisualSubdivisions: response.visual_subdivisions,
    });
  }
  if (previousTrackId !== response.id) {
    deps.onTrackChange?.(response.id);
    const { navigateToTrackWithState, tuningParams, playMode } = useAppStore.getState();
    // A user who left Listen stays where they are; returning to Listen shows the job URL.
    if (useAppStore.getState().activeTabId === "play") {
      navigateToTrackWithState(response.id, { replace: true, tuningParams, playMode });
    }
  }
  return previousTrackId;
}

async function migrateCachedAudioForResponse(
  context: AppContext,
  response: AnalysisResponse,
  previousTrackId: string | null,
) {
  if (!response.id || useAppStore.getState().audioLoaded) {
    return;
  }
  if (await tryLoadCachedAudio(context, response.id)) {
    return;
  }
  const previousKeys = new Set<string>();
  if (previousTrackId && previousTrackId !== response.id) {
    previousKeys.add(previousTrackId);
  }
  if (
    (response.source_provider === "youtube" || !response.source_provider) &&
    typeof response.source_id === "string" &&
    response.source_id !== response.id
  ) {
    previousKeys.add(response.source_id);
  }
  for (const previousKey of previousKeys) {
    try {
      if (!(await moveCachedTrack(previousKey, response.id))) {
        continue;
      }
      await tryLoadCachedAudio(context, response.id);
      return;
    } catch (err) {
      console.warn(`Cache migration failed: ${String(err)}`);
    }
  }
}

async function loadTrack(
  context: AppContext,
  deps: PlaybackDeps,
  source:
    | { type: "source"; id: string; provider: string; trackId: string }
    | { type: "job"; id: string },
  options?: TrackLoadOptions,
): Promise<boolean> {
  const shouldClear = !options?.preserveUrlTuning;
  handlePlaylistForNormalTrackLoad(deps, source, options);
  resetForNewTrack(context, { clearTuning: shouldClear });
  useAppStore.getState().setActiveTab("play");
  // With a job id the track is assumed analyzed until the server says otherwise; without one, the load is pending.
  if (source.type === "job") {
    setLoadingStep(context, TRACK_STEP);
  } else {
    setLoadingStep(context, PENDING_STEP);
  }
  if (source.type === "source") {
    useAppStore.setState({ lastSourceProvider: source.provider });
    useAppStore.setState({ lastSourceId: source.id });
    useAppStore.setState({ lastTrackId: source.trackId });
    deps.onTrackChange?.(source.trackId);
  } else {
    useAppStore.setState({ lastJobId: source.id });
    useAppStore.setState({ lastTrackId: source.id });
    useAppStore.setState({ lastSourceId: null });
    useAppStore.setState({ lastSourceProvider: options?.selectedTrack?.sourceType ?? null });
    deps.onTrackChange?.(source.id);
  }
  const generation = getLoadGeneration();
  const cacheKey =
    source.type === "source" && source.provider !== "youtube"
      ? `${source.provider}:${source.id}`
      : source.id;
  await tryLoadCachedAudio(context, cacheKey);
  if (isStaleLoad(generation)) {
    return false;
  }
  try {
    let response =
      source.type === "source"
        ? await fetchJobBySource(source.provider, source.id)
        : await fetchAnalysis(source.id);
    // A newer load superseded this one while its initial request was in
    // flight; its response must not rewrite identity, URL, or status.
    if (isStaleLoad(generation)) {
      return false;
    }
    if (source.type === "job" && response === null) {
      options?.onJobMissing?.();
    }
    const queuedTrack = source.type === "source" ? queuedPlaylistTrack(source) : null;
    if (queuedTrack) {
      // A queued entry has no job until it is played: create it with the entry's Spotify title/artist.
      response ??= await startYoutubeAnalysis({
        youtube_id: source.id,
        title: queuedTrack.title,
        artist: queuedTrack.artist,
      });
      if (isStaleLoad(generation)) {
        return false;
      }
      // A failed job keeps the entry queued, so the playlist rolls back to the previous entry.
      if (!isAnalysisFailed(response)) {
        adoptQueuedPlaylistJob(deps, queuedTrack, response);
      }
    }
    if (source.type === "job" && isAnalysisFailed(response)) {
      response = await retryJob(source.id);
      if (isStaleLoad(generation)) {
        return false;
      }
    }
    if (source.type === "source" && isAnalysisComplete(response)) {
      setLoadingStep(context, TRACK_STEP);
    }
    return await continueTrackLoadWithResponse(context, deps, response);
  } catch (err) {
    if (!isStaleLoad(generation)) {
      setAnalysisStatus(
        context,
        () => i18n.t("status.loadFailed", { error: formatErrorForDisplay(err) }),
      );
    }
    return false;
  }
}

export async function loadTrackById(
  context: AppContext,
  deps: PlaybackDeps,
  trackId: string,
  options?: TrackLoadOptions,
) {
  const parsed = parseTrackId(trackId);
  if (parsed.type === "job") {
    return await loadTrack(context, deps, { type: "job", id: parsed.jobId }, options);
  }
  return await loadTrack(
    context,
    deps,
    {
      type: "source",
      id: parsed.sourceId,
      provider: parsed.provider,
      trackId: parsed.trackId,
    },
    options,
  );
}

export async function loadTrackByJobId(
  context: AppContext,
  deps: PlaybackDeps,
  jobId: string,
  options?: TrackLoadOptions,
) {
  return await loadTrack(context, deps, { type: "job", id: jobId }, options);
}

function parseTrackId(trackId: string):
  | { type: "job"; jobId: string }
  | { type: "source"; provider: string; sourceId: string; trackId: string } {
  if (isLikelyJobId(trackId)) {
    return { type: "job", jobId: trackId };
  }
  const prefixed = /^([a-z]+):(.+)$/.exec(trackId);
  if (
    prefixed &&
    (prefixed[1] === "youtube" ||
      prefixed[1] === "soundcloud" ||
      prefixed[1] === "bandcamp")
  ) {
    return {
      type: "source",
      provider: prefixed[1],
      sourceId: prefixed[2],
      trackId,
    };
  }
  return {
    type: "source",
    provider: "youtube",
    sourceId: trackId,
    trackId,
  };
}

function handlePlaylistForNormalTrackLoad(
  deps: PlaybackDeps,
  source:
    | { type: "source"; id: string; provider: string; trackId: string }
    | { type: "job"; id: string },
  options?: TrackLoadOptions,
) {
  if (options?.playlistLoad) {
    return;
  }
  if (options?.preservePlaylist) {
    reconcilePreservedPlaylistTrack(deps, source);
    return;
  }
  const playlist = useAppStore.getState().playlist ?? emptyPlaylist();
  useAppStore.setState({ playlist: playlist });
  const track =
    options?.selectedTrack ?? playlistTrackFromLoadSource(source, useAppStore.getState().tuningParams);
  if (isPlaylistActive(playlist)) {
    // A source id of the playing song (a favorite) is not a replacement.
    if (track.id !== useAppStore.getState().lastSourceId) {
      showReplacedToast(replacedPlaylistTrackTitle(playlist, track));
    }
    useAppStore.setState({ playlist: replaceActivePlaylistTrack(playlist, track) });
    savePlaylist(useAppStore.getState().playlist);
    deps.onPlaylistChange?.();
    return;
  }
  setSingleTrackPlaylist(deps, track);
}

export function showReplacedToast(title: string | null) {
  if (title !== null) {
    showToast(i18n.t("playlist.replaced", { title }), { icon: "swap_horiz" });
  }
}

// A normal load outside an active playlist makes the loaded track the sole
// playlist entry, replacing any inactive saved playlist.
function setSingleTrackPlaylist(deps: PlaybackDeps, track: PlaylistTrack) {
  useAppStore.setState({ playlist: { tracks: [track], currentIndex: 0 } });
  savePlaylist(useAppStore.getState().playlist);
  deps.onPlaylistChange?.();
}

function reconcilePreservedPlaylistTrack(
  deps: PlaybackDeps,
  source:
    | { type: "source"; id: string; provider: string; trackId: string }
    | { type: "job"; id: string },
) {
  const playlist = useAppStore.getState().playlist ?? emptyPlaylist();
  useAppStore.setState({ playlist: playlist });
  if (playlist.tracks.length < 2) {
    setSingleTrackPlaylist(
      deps,
      playlistTrackFromLoadSource(source, useAppStore.getState().tuningParams),
    );
    return;
  }
  // Deep links carry job ids, which are unique; their source type is unknown here.
  const matchingIndex = playlist.tracks.findIndex((track) => track.id === source.id);
  if (matchingIndex >= 0) {
    if (playlist.currentIndex === matchingIndex) {
      return;
    }
    useAppStore.setState({ playlist: activatePlaylistTrack(playlist, matchingIndex) });
    deps.onPlaylistChange?.();
    return;
  }

  const nextTracks = playlist.tracks.slice(0, PLAYLIST_MAX_TRACKS);
  const nextTrack = playlistTrackFromLoadSource(source, useAppStore.getState().tuningParams);
  let nextCurrentIndex = nextTracks.length;
  if (nextTracks.length >= PLAYLIST_MAX_TRACKS) {
    nextCurrentIndex = PLAYLIST_MAX_TRACKS - 1;
    nextTracks[nextCurrentIndex] = nextTrack;
  } else {
    nextTracks.push(nextTrack);
  }
  useAppStore.setState({
    playlist: {
    tracks: nextTracks,
    currentIndex: nextCurrentIndex,
  }
  });
  savePlaylist(useAppStore.getState().playlist);
  deps.onPlaylistChange?.();
}

function playlistTrackFromLoadSource(
  source:
    | { type: "source"; id: string; provider: string; trackId: string }
    | { type: "job"; id: string },
  tuningParams: string | null,
): PlaylistTrack {
  const identity = playlistTrackIdentityFromLoadSource(source);
  return {
    ...identity,
    title: i18n.t("common.untitled"),
    artist: "",
    duration: null,
    tuningParams,
  };
}

function playlistTrackIdentityFromLoadSource(
  source:
    | { type: "source"; id: string; provider: string; trackId: string }
    | { type: "job"; id: string },
): Pick<PlaylistTrack, "id" | "sourceType"> {
  if (source.type === "job") {
    return { id: source.id, sourceType: "upload" };
  }
  return {
    id: source.id,
    sourceType: playlistSourceTypeFromProvider(source.provider),
  };
}

function playlistSourceTypeFromProvider(provider: string): PlaylistSourceType {
  if (provider === "soundcloud" || provider === "bandcamp") {
    return provider;
  }
  if (provider === "upload") {
    return "upload";
  }
  return "youtube";
}

function syncActivePlaylistTrackFromLoaded() {
  const playlist = useAppStore.getState().playlist ?? emptyPlaylist();
  useAppStore.setState({ playlist: playlist });
  if (!isPlaylistActive(playlist)) {
    return;
  }
  const track = playlist.tracks[playlist.currentIndex];
  if (!track) {
    return;
  }
  const {
    lastTrackId,
    lastSourceProvider,
    trackTitle,
    trackArtist,
    trackDurationSec,
    playMode,
    tuningParams,
  } = useAppStore.getState();
  useAppStore.setState({
    playlist: replaceActivePlaylistTrack(useAppStore.getState().playlist, {
      ...track,
      id: lastTrackId ?? track.id,
      sourceType: playlistSourceTypeFromProvider(
        lastSourceProvider ?? track.sourceType,
      ),
      title: trackTitle || track.title || i18n.t("common.untitled"),
      artist: trackArtist || track.artist || "",
      duration: trackDurationSec,
      tuningParams: playMode === "jukebox" ? tuningParams : null,
    }),
  });
}

export function cancelPoll() {
  if (!pollController) {
    return;
  }
  pollController.abort();
  pollController = null;
  useAppStore.setState({ analysisPollInFlight: false });
}

export function delay(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = window.setTimeout(resolve, ms);
    if (!signal) {
      return;
    }
    signal.addEventListener(
      "abort",
      () => {
        window.clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

export async function tryLoadCachedAudio(
  context: AppContext,
  trackId: string,
) {
  const { autocanonizer, player } = context;
  const generation = getLoadGeneration();
  try {
    const cached = await readCachedTrack(trackId);
    if (!cached?.audio || isStaleLoad(generation)) {
      return false;
    }
    await player.decode(cached.audio);
    // Publish identity only after the decode survives supersession checks,
    // so a stale cached load can't overwrite a newer track's job id.
    if (isStaleLoad(generation)) {
      return false;
    }
    useAppStore.setState({ lastJobId: cached.jobId ?? null });
    touchCachedTrack(trackId, cached.audio.byteLength).catch((err) => {
      console.warn(`Cache touch failed: ${String(err)}`);
    });
    autocanonizer?.setAudio(player.getBuffer(), player.getContext());
    useAppStore.setState({ audioLoaded: true });
    useAppStore.setState({ audioLoadInFlight: false });
    updateVizVisibility();
    updateTrackInfo(context);
    maybePrepareSwingMode(context);
    maybePrepareInstrumentalMode(context);
    maybePrepareWubMachine(context);
    return true;
  } catch (err) {
    console.warn(`Cache lookup failed: ${String(err)}`);
    return false;
  }
}
