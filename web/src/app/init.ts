import { JukeboxEngine } from "@forever-jukebox/shared";
import { BufferedAudioPlayer } from "@forever-jukebox/shared/audio/BufferedAudioPlayer";
import { CowbellOverlayService } from "@forever-jukebox/shared/audio/CowbellOverlayService";
import { MetronomeOverlayService } from "@forever-jukebox/shared/audio/MetronomeOverlayService";
import { AutocanonizerController } from "@forever-jukebox/shared/autocanonizer/AutocanonizerController";
import { SongSyncController } from "@forever-jukebox/shared/songsync/SongSyncController";
import { WubMachineController } from "@forever-jukebox/shared/wubmachine/WubMachineController";
import { JukeboxController } from "@forever-jukebox/shared/viz/JukeboxController";
import { applyThemeVariables, resolveStoredTheme } from "./theme";
import { resolveStoredAnchorHighlight } from "./anchorHighlight";
import {
  resolveStoredBranchLookaheadCount,
  resolveStoredBranchLookaheadEnabled,
} from "./branchLookahead";
import {
  resolveStoredBranchStatsEnabled,
  resolveStoredCustomAnchorEnabled,
} from "./extrasMode";
import {
  resolveStoredLyricsKaraokeEnabled,
  resolveStoredLyricsPanelOpen,
  resolveStoredLyricsRomanizationEnabled,
} from "./lyrics";
import {
  handleAnchorEditChange,
  handleAnchorEditCommit,
} from "./playback/custom-anchor";
import { resolveStoredVolumePct } from "./volume";
import {
  resolveStoredAudioBalance,
  resolveStoredOctupleAudioBalance,
} from "./audioBalance";
import {
  setAnalysisStatus,
  setLoadingStep,
  showToast,
} from "./ui";
import { handleRouteChange } from "./routing";
import { initBackgroundTimer } from "@forever-jukebox/shared/background";
import { fetchAppConfig } from "./api";
import { loadAppConfig, saveAppConfig } from "./cache";
import {
  applyAnalysisResult,
  loadAudioFromJob,
  loadStoredAutocanonizerAlignmentTuning,
  pollAnalysis,
  resetForNewTrack,
  updateVizVisibility,
} from "./playback";
import { setSearchRuntime, type SearchDeps } from "./search";
import { setUploadRuntime, type UploadDeps } from "./upload";
import { DEFAULT_VISUALIZATION_INDEX } from "./constants";
import {
  setAppRuntime,
  setAttachViz,
  setAdvancePlaylistOnAutocanonizerEnded,
  setPlaybackDeps,
  setRouteHandler,
  type AttachVizNodes,
} from "./runtime";
import type { AppContext, TabId } from "./context";
import {
  maybeAutoFavoriteUserSupplied,
} from "./favorites-actions";
import {
  handleFullscreenChange,
  handleVisibilityChange,
  updateFullscreenButton,
} from "./fullscreen";
import {
  applyModeFromUrl,
  handleBeatSelect,
  handleEdgeSelect,
  initializePlayback,
} from "./playback-ui";
import {
  advanceAutocanonizerOnEnded,
  handleNormalTrackSelected,
} from "./playlist-actions";
import { bootstrapAppConfig } from "./app-config";
import { useAppStore, type LoadingState, type LocalizedText } from "./store";
import {
  loadFavorites,
  loadFavoritesSyncCode,
} from "./favorites";
import { loadPlaylist } from "./playlist";
import i18n from "./i18n";

type PlaybackDeps = Parameters<typeof pollAnalysis>[1];

export function initRuntime(): void {
  initBackgroundTimer();
  // Theme must apply before first paint; the React theme effect re-applies
  // idempotently (and persists + refreshes the viz) once mounted.
  const initialTheme = resolveStoredTheme();
  applyThemeVariables(initialTheme);
  document.body.classList.toggle("theme-light", initialTheme === "light");
  const player = new BufferedAudioPlayer();
  const volumePct = resolveStoredVolumePct();
  player.setVolume(volumePct / 100);
  const cowbellOverlay = new CowbellOverlayService(player.getContext(), {
    getPlaybackRate: () => player.getPlaybackRate(),
  });
  cowbellOverlay.setVolume(player.getVolume());
  const metronomeOverlay = new MetronomeOverlayService(player.getContext());
  metronomeOverlay.setVolume(player.getVolume());
  const engine = new JukeboxEngine(player, { randomMode: "random" });
  const highlightAnchorBranch = resolveStoredAnchorHighlight();
  const branchLookaheadEnabled = resolveStoredBranchLookaheadEnabled();
  const branchLookaheadCount = resolveStoredBranchLookaheadCount();
  const branchStatsEnabled = resolveStoredBranchStatsEnabled();
  const {
    mainPan: autocanonizerMainPan,
    otherPan: autocanonizerOtherPan,
    pinkPan: autocanonizerPinkPan,
    goldPan: autocanonizerGoldPan,
  } = resolveStoredAudioBalance();
  const {
    violetPan: autocanonizerVioletPan,
    aquaPan: autocanonizerAquaPan,
    redPan: autocanonizerRedPan,
    limePan: autocanonizerLimePan,
  } = resolveStoredOctupleAudioBalance();
  const defaultConfig = engine.getConfig();
  // The store holds all app state (defaults live in store.ts); hydrate the
  // persisted bits here, pre-render.
  useAppStore.setState({
    theme: initialTheme,
    favorites: loadFavorites(),
    playlist: loadPlaylist(),
    favoritesSyncCode: loadFavoritesSyncCode(),
    branchStatsEnabled,
    highlightAnchorBranch,
    branchLookaheadEnabled,
    branchLookaheadCount,
    customAnchorEnabled: resolveStoredCustomAnchorEnabled(),
    lyricsKaraokeEnabled: resolveStoredLyricsKaraokeEnabled(),
    lyricsPanelOpen: resolveStoredLyricsPanelOpen(),
    lyricsRomanizationEnabled: resolveStoredLyricsRomanizationEnabled(),
    volumePct,
    autocanonizerMainPan,
    autocanonizerOtherPan,
    autocanonizerPinkPan,
    autocanonizerGoldPan,
    autocanonizerVioletPan,
    autocanonizerAquaPan,
    autocanonizerRedPan,
    autocanonizerLimePan,
  });
  // Controllers need their DOM nodes, which exist only after <VizContainer>
  // renders; attachViz (below) constructs them and fills these slots before
  // any effect (route handling, theme) can touch them — main.ts mounts the
  // tree synchronously via flushSync.
  const context: AppContext = {
    engine,
    player,
    autocanonizer: null,
    songsync: null,
    wubmachine: null,
    jukebox: null,
    cowbellOverlay,
    metronomeOverlay,
    defaultConfig,
  };
  // Expose the runtime singletons via the module-singleton keystone so flows
  // and components can reach them without the bridge prop. attachViz (below)
  // mutates this same `context`, so the viz controllers become visible through
  // getAppContext() once they're attached.
  setAppRuntime(context);
  // Navigation lives in the store; the search flow takes it as a dep (so it
  // stays unit-testable), resolved at call time via these thin wrappers.
  const navigateToTabWithState = (
    tabId: TabId,
    options?: { replace?: boolean; trackId?: string | null },
  ) => useAppStore.getState().navigateToTabWithState(tabId, options);
  const setActiveTabWithRefresh = (tabId: TabId) =>
    useAppStore.getState().setActiveTab(tabId);
  // Navigation + status closures for the search flow.
  const searchFlowDeps = {
    setActiveTab: setActiveTabWithRefresh,
    navigateToTab: navigateToTabWithState,
    updateTrackUrl: (trackId: string, replace?: boolean) =>
      useAppStore.getState().navigateToTrackWithState(trackId, {
        replace,
        tuningParams: useAppStore.getState().tuningParams,
        playMode: useAppStore.getState().playMode,
      }),
    setAnalysisStatus: (message: LocalizedText) => setAnalysisStatus(context, message),
    setLoadingStep: (step: LoadingState) => setLoadingStep(context, step),
  };
  const playbackDeps: PlaybackDeps = {};
  setPlaybackDeps(playbackDeps);
  setAdvancePlaylistOnAutocanonizerEnded(advanceAutocanonizerOnEnded);
  playbackDeps.onAnalysisLoaded = (response) => {
    maybeAutoFavoriteUserSupplied(response);
  };
  const searchDeps: SearchDeps = {
    ...searchFlowDeps,
    showToast: (message, options) => showToast(message, options),
    pollAnalysis: (jobId: string) => pollAnalysis(context, playbackDeps, jobId),
    applyAnalysisResult: (response) =>
      applyAnalysisResult(
        context,
        response,
        (analysis) => {
          maybeAutoFavoriteUserSupplied(analysis);
        },
      ),
    loadAudioFromJob: (jobId: string) => loadAudioFromJob(context, jobId),
    resetForNewTrack: (options) => resetForNewTrack(context, options),
    updateVizVisibility: () => updateVizVisibility(),

    onNormalTrackSelected: handleNormalTrackSelected,
  };
  const uploadDeps: UploadDeps = {
    context,
    pollAnalysisJob: (jobId: string) =>
      pollAnalysis(context, playbackDeps, jobId),
    onNormalTrackSelected: handleNormalTrackSelected,
  };
  // Construct the viz controllers once <VizContainer> hands over its nodes
  // (ref phase — before any React effect runs). StrictMode re-attaches the
  // same nodes; the guard makes that a no-op.
  let vizAttached = false;
  const attachViz = (nodes: AttachVizNodes) => {
    if (vizAttached) {
      return;
    }
    vizAttached = true;
    const autocanonizer = new AutocanonizerController(nodes.canonizerLayer);
    const storedAlignment = loadStoredAutocanonizerAlignmentTuning();
    useAppStore.setState({
      autocanonizerBarLockEnabled: storedAlignment.barLockEnabled,
      autocanonizerPhraseMatchEnabled: storedAlignment.phraseMatchEnabled,
      autocanonizerBarLockBeatsPerBar: storedAlignment.beatsPerBar,
      autocanonizerPhraseBars: storedAlignment.phraseBars,
      autocanonizerLocalQualityGateEnabled:
        storedAlignment.localQualityGateEnabled,
      autocanonizerTempoSpreadEnabled: storedAlignment.tempoSpreadEnabled,
      autocanonizerStaggeredRoundEnabled: storedAlignment.staggeredRoundEnabled,
      autocanonizerRoundStepBars: storedAlignment.roundStepBars,
    });
    autocanonizer.setAlignmentTuning(storedAlignment);
    const songsync = nodes.songSyncLayer
      ? new SongSyncController(nodes.songSyncLayer)
      : null;
    const jukebox = new JukeboxController(nodes.vizLayer);
    context.autocanonizer = autocanonizer;
    context.songsync = songsync;
    context.wubmachine = new WubMachineController(nodes.wubMachineLayer);
    context.jukebox = jukebox;
    autocanonizer.setVolume(player.getVolume());
    songsync?.setVolume(player.getVolume());
    context.wubmachine.setVolume(player.getVolume());
    const {
      autocanonizerMainPan,
      autocanonizerOtherPan,
      autocanonizerPinkPan,
      autocanonizerGoldPan,
      autocanonizerVioletPan,
      autocanonizerAquaPan,
      autocanonizerRedPan,
      autocanonizerLimePan,
    } = useAppStore.getState();
    autocanonizer.setStreamPans(
      autocanonizerMainPan / 100,
      autocanonizerOtherPan / 100,
    );
    autocanonizer.setQuadStreamPans(
      autocanonizerPinkPan / 100,
      autocanonizerGoldPan / 100,
    );
    autocanonizer.setOctupleStreamPans(
      autocanonizerVioletPan / 100,
      autocanonizerAquaPan / 100,
      autocanonizerRedPan / 100,
      autocanonizerLimePan / 100,
    );
    jukebox.setAnchorHighlightEnabled(useAppStore.getState().highlightAnchorBranch);
    jukebox.setVisualPreferences(useAppStore.getState().visualPreferences);
    jukebox.setOnViewportChange((dirty) => {
      if (useAppStore.getState().playMode === "jukebox") {
        useAppStore.setState({ vizViewportDirty: dirty });
      }
    });
    jukebox.setActiveIndex(DEFAULT_VISUALIZATION_INDEX);
    jukebox.setActiveMultiTrackIndex?.(useAppStore.getState().activeMultiTrackVizIndex);
    songsync?.setLock2DViewport?.(
      Boolean(useAppStore.getState().visualPreferences.lock2DViewport),
    );
    songsync?.setOnViewportChange?.((dirty) => {
      if (useAppStore.getState().playMode === "songsync") {
        useAppStore.setState({ vizViewportDirty: dirty });
      }
    });
    songsync?.setActiveVizIndex?.(useAppStore.getState().activeSongSyncVizIndex);
    autocanonizer.setVisualPreferences?.(useAppStore.getState().visualPreferences);
    autocanonizer.setLock2DViewport?.(
      Boolean(useAppStore.getState().visualPreferences.lock2DViewport),
    );
    autocanonizer.setAudioNormalization?.(
      useAppStore.getState().audioNormalizationEnabled,
    );
    player.setPostMixNormalization?.(
      useAppStore.getState().audioNormalizationEnabled,
    );
    autocanonizer.setOnViewportChange?.((dirty) => {
      if (useAppStore.getState().playMode === "autocanonizer") {
        useAppStore.setState({ vizViewportDirty: dirty });
      }
    });
    autocanonizer.setActiveVizIndex?.(
      useAppStore.getState().activeAutocanonizerVizIndex,
    );
    initializePlayback();
    resetForNewTrack(context);
    document.addEventListener(
      "fullscreenchange",
      handleFullscreenChange,
    );
    document.addEventListener(
      "visibilitychange",
      handleVisibilityChange,
    );
    updateFullscreenButton(Boolean(document.fullscreenElement));
    jukebox.setOnSelect(handleBeatSelect);
    jukebox.setOnEdgeSelect(handleEdgeSelect);
    jukebox.setOnAnchorEditChange((state) => handleAnchorEditChange(context, state));
    jukebox.setOnAnchorEditCommit((state) => handleAnchorEditCommit(context, state));
  };
  setAttachViz(attachViz);

  setAnalysisStatus(context, () => i18n.t("status.noTrack"));
  void bootstrapAppConfig(loadAppConfig, fetchAppConfig, saveAppConfig);

  // Runs on initial load and browser back/forward, driven by the React
  // shell's route-sync effect (replaces the popstate listener and the
  // init-time handleRouteChange call).
  setRouteHandler((pathname) => {
    // Only Listen URLs carry the mode.
    if (pathname.startsWith("/listen")) {
      applyModeFromUrl();
    }
    handleRouteChange(context, playbackDeps, pathname).catch((err) => {
      console.warn(`Route load failed: ${String(err)}`);
    });
  });

  setSearchRuntime(context, searchDeps);
  setUploadRuntime(uploadDeps);
}
