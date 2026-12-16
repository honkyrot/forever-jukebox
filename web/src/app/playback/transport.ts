import type { AppContext } from "../context";
import { trackPlay } from "../analytics";
import { LISTEN_TIMER_INTERVAL_MS } from "../constants";
import { getCurrentTrackId, useAppStore } from "../store";
import { showToast } from "../ui";
import {
  pulseVizStats,
  resetLiveBpm,
  updateListenTimeDisplay,
  updatePlayButton,
} from "./status-ui";
import { requestWakeLock } from "./wake-lock";
import { maybePrepareWubMachine } from "./wubmachine";
import { syncPredictedJumps } from "./branch-lookahead";
import i18n from "../i18n";

let listenTimerId: number | null = null;

// Swing, Instrumental and the Wub Machine pre-render their buffers; playback
// waits for that.
export function isPlaybackBlockedForAudioMode() {
  const { playMode, jukeboxAudioMode, audioModePreparing } =
    useAppStore.getState();
  if (!audioModePreparing) {
    return false;
  }
  return (
    playMode === "wubmachine" ||
    (playMode === "jukebox" &&
      (jukeboxAudioMode === "swing" || jukeboxAudioMode === "instrumental"))
  );
}

function showPreparingToast() {
  const { playMode, jukeboxAudioMode } = useAppStore.getState();
  const key = () => {
    if (playMode === "wubmachine") {
      return "playback.preparingWubMachineEllipsis" as const;
    }
    return jukeboxAudioMode === "instrumental"
      ? ("playback.preparingInstrumental" as const)
      : ("playback.preparingSwingEllipsis" as const);
  };
  showToast(i18n.t(key()), { icon: "hourglass_top" });
  updatePlayButton();
}

export function startListenTimer() {
  if (listenTimerId !== null) {
    return;
  }
  listenTimerId = window.setInterval(() => {
    updateListenTimeDisplay();
  }, LISTEN_TIMER_INTERVAL_MS);
}

export function stopListenTimer() {
  if (listenTimerId === null) {
    return;
  }
  window.clearInterval(listenTimerId);
  listenTimerId = null;
}

export function stopPlayback(context: AppContext) {
  const {
    autocanonizer,
    cowbellOverlay,
    engine,
    jukebox,
    metronomeOverlay,
    player,
    songsync,
    wubmachine,
  } = context;
  cowbellOverlay.cancelScheduledHits();
  metronomeOverlay.cancelScheduledHits();
  if (useAppStore.getState().playMode === "autocanonizer") {
    autocanonizer?.stop();
    player.stop();
    autocanonizer?.resetVisualization();
  } else if (useAppStore.getState().playMode === "songsync") {
    songsync?.stop();
    player.stop();
    songsync?.resetVisualization();
  }
  wubmachine?.stop();
  engine.stopJukebox();
  engine.resetStats();
  useAppStore.setState({ playTimerMs: 0 });
  useAppStore.setState({ lastPlayStamp: null });
  useAppStore.setState({
    lastBeatIndex: null,
    beatsPlayedText: "0",
    vizStatsPulseId: 0,
    vizStatsPulseBeatIndex: null,
    vizStatsPulseBeat: null,
    autocanonizerMainSeconds: 0,
    autocanonizerOtherSeconds: 0,
    autocanonizerPinkSeconds: 0,
    autocanonizerGoldSeconds: 0,
    autocanonizerVioletSeconds: 0,
    autocanonizerAquaSeconds: 0,
    autocanonizerRedSeconds: 0,
    autocanonizerLimeSeconds: 0,
    songSyncTrackSeconds: [],
    wubMachineSeconds: 0,
  });
  jukebox?.reset();
  useAppStore.setState({ isRunning: false });
  useAppStore.setState({ isPaused: false });
  useAppStore.setState({ shiftBranching: false });
  engine.setForceBranch(false);
  if (useAppStore.getState().bringItHomeMode) {
    useAppStore.setState({ bringItHomeMode: false });
    engine.setBringItHomeMode(false);
  }
  syncPredictedJumps(context);
  stopListenTimer();
  resetLiveBpm();
  updateListenTimeDisplay();
  updatePlayButton();
}

export function pausePlayback(context: AppContext) {
  const {
    autocanonizer,
    cowbellOverlay,
    engine,
    metronomeOverlay,
    player,
    songsync,
    wubmachine,
  } = context;
  if (!useAppStore.getState().isRunning) {
    return;
  }
  cowbellOverlay.cancelScheduledHits();
  metronomeOverlay.cancelScheduledHits();
  if (useAppStore.getState().playMode === "autocanonizer") {
    autocanonizer?.stop();
    player.stop();
  } else if (useAppStore.getState().playMode === "songsync") {
    songsync?.stop();
    player.stop();
  } else if (useAppStore.getState().playMode === "wubmachine") {
    wubmachine?.pause();
  } else {
    engine.pauseJukebox();
    engine.syncToPlaybackPosition();
    context.jukebox?.setPlaybackMotion?.({
      playing: false,
      currentTime: player.getCurrentTime?.() ?? undefined,
      playbackRate: player.getPlaybackRate?.() ?? 1,
    });
  }
  const { lastPlayStamp, playTimerMs } = useAppStore.getState();
  if (lastPlayStamp !== null) {
    useAppStore.setState({
      playTimerMs: playTimerMs + (performance.now() - lastPlayStamp),
      lastPlayStamp: null,
    });
  }
  useAppStore.setState({ isRunning: false });
  useAppStore.setState({ isPaused: true });
  useAppStore.setState({ shiftBranching: false });
  engine.setForceBranch(false);
  stopListenTimer();
  updateListenTimeDisplay();
  updatePlayButton();
}

export function startJukeboxPlayback(context: AppContext, resetSession: boolean) {
  const { cowbellOverlay, engine, jukebox, metronomeOverlay, player } = context;
  if (!jukebox) {
    return;
  }
  if (isPlaybackBlockedForAudioMode()) {
    showPreparingToast();
    return;
  }
  if (player.getDuration() === null) {
    console.warn("Audio not loaded");
    if (!resetSession) {
      stopPlayback(context);
    }
    return;
  }
  if (resetSession) {
    cowbellOverlay.cancelScheduledHits();
    metronomeOverlay.cancelScheduledHits();
    engine.stopJukebox();
    engine.resetStats();
    useAppStore.setState({ playTimerMs: 0 });
    useAppStore.setState({ lastPlayStamp: null });
    updateListenTimeDisplay();
    useAppStore.setState({ beatsPlayedText: "0" });
    useAppStore.setState({ lastBeatIndex: null });
    useAppStore.setState({
      autocanonizerMainSeconds: 0,
      autocanonizerOtherSeconds: 0,
      autocanonizerPinkSeconds: 0,
      autocanonizerGoldSeconds: 0,
      autocanonizerVioletSeconds: 0,
      autocanonizerAquaSeconds: 0,
      autocanonizerRedSeconds: 0,
      autocanonizerLimeSeconds: 0,
    });
    jukebox.reset();
    resetLiveBpm();
    pulseVizStats();
  } else {
    engine.syncToPlaybackPosition();
  }
  engine.play();
  engine.startJukebox(resetSession);
  syncPredictedJumps(context);
  trackPlay("jukebox", getCurrentTrackId(), useAppStore.getState().trackTitle);
  useAppStore.setState({ lastPlayStamp: performance.now() });
  useAppStore.setState({ isRunning: true });
  useAppStore.setState({ isPaused: false });
  startListenTimer();
  updatePlayButton();
  if (document.fullscreenElement) {
    requestWakeLock();
  }
}

export function togglePlayback(context: AppContext) {
  if (useAppStore.getState().isRunning) {
    pausePlayback(context);
    return;
  }
  try {
    if (useAppStore.getState().playMode === "autocanonizer") {
      const startIndex = useAppStore.getState().isPaused ? (useAppStore.getState().lastBeatIndex ?? 0) : 0;
      startAutocanonizerPlayback(context, startIndex, {
        resetSession: !useAppStore.getState().isPaused,
      });
      return;
    }
    if (useAppStore.getState().playMode === "songsync") {
      const startIndex = useAppStore.getState().isPaused
        ? (useAppStore.getState().lastBeatIndex ?? 0)
        : 0;
      startSongSyncPlayback(context, startIndex, {
        resetSession: !useAppStore.getState().isPaused,
      });
      return;
    }
    if (useAppStore.getState().playMode === "wubmachine") {
      startWubMachinePlayback(context, null, {
        resetSession: !useAppStore.getState().isPaused,
      });
      return;
    }
    if (useAppStore.getState().isPaused) {
      startJukeboxPlayback(context, false);
      return;
    }
    startJukeboxPlayback(context, true);
  } catch (err) {
    console.warn(`Play error: ${String(err)}`);
  }
}

export function startJukeboxFromBeat(context: AppContext, index: number) {
  const { cowbellOverlay, engine, metronomeOverlay, player } = context;
  if (useAppStore.getState().playMode !== "jukebox") {
    return;
  }
  if (isPlaybackBlockedForAudioMode()) {
    showPreparingToast();
    return;
  }
  if (player.getDuration() === null) {
    console.warn("Audio not loaded");
    return;
  }
  const beat = useAppStore.getState().vizData?.beats[index];
  if (!beat) {
    return;
  }

  cowbellOverlay.cancelScheduledHits();
  metronomeOverlay.cancelScheduledHits();
  player.seek(beat.start);
  engine.seekToBeat(index);
  useAppStore.setState({ lastBeatIndex: index });
  if (!useAppStore.getState().isRunning) {
    engine.play();
    engine.startJukebox(false);
    syncPredictedJumps(context);
    useAppStore.setState({ lastPlayStamp: performance.now() });
    useAppStore.setState({ isRunning: true });
    useAppStore.setState({ isPaused: false });
    startListenTimer();
    updatePlayButton();
    if (document.fullscreenElement) {
      requestWakeLock();
    }
    return;
  }
  if (!player.isPlaying()) {
    engine.play();
  }
  syncPredictedJumps(context);
}

export function startAutocanonizerPlayback(
  context: AppContext,
  index: number,
  options?: { resetSession?: boolean },
) {
  const { autocanonizer, cowbellOverlay, engine, metronomeOverlay, player } = context;
  if (!autocanonizer) {
    return false;
  }
  if (!autocanonizer.isReady()) {
    console.warn("Autocanonizer not ready");
    return false;
  }
  const resetSession = options?.resetSession ?? true;
  player.stop();
  cowbellOverlay.cancelScheduledHits();
  metronomeOverlay.cancelScheduledHits();
  engine.stopJukebox();
  if (resetSession) {
    useAppStore.setState({ playTimerMs: 0 });
    useAppStore.setState({ lastPlayStamp: null });
    updateListenTimeDisplay();
    useAppStore.setState({ beatsPlayedText: "0" });
    useAppStore.setState({ lastBeatIndex: null });
    resetLiveBpm();
    pulseVizStats();
    autocanonizer.resetVisualization();
  }
  autocanonizer.startAtIndex(index);
  trackPlay("autocanonizer", getCurrentTrackId(), useAppStore.getState().trackTitle);
  if (resetSession || !useAppStore.getState().isRunning) {
    useAppStore.setState({ lastPlayStamp: performance.now() });
  }
  useAppStore.setState({ isRunning: true });
  useAppStore.setState({ isPaused: false });
  startListenTimer();
  updatePlayButton();
  if (document.fullscreenElement) {
    requestWakeLock();
  }
  return true;
}

// Plays the rendered remix from `seconds`, or from the paused position (the
// start after a stop) when `seconds` is null.
export function startWubMachinePlayback(
  context: AppContext,
  seconds: number | null,
  options?: { resetSession?: boolean },
) {
  const { cowbellOverlay, engine, metronomeOverlay, player, wubmachine } = context;
  if (!wubmachine) {
    return false;
  }
  if (isPlaybackBlockedForAudioMode()) {
    showPreparingToast();
    return false;
  }
  if (!wubmachine.isReady()) {
    maybePrepareWubMachine(context);
    return false;
  }
  const resetSession = options?.resetSession ?? true;
  player.stop();
  cowbellOverlay.cancelScheduledHits();
  metronomeOverlay.cancelScheduledHits();
  engine.stopJukebox();
  if (resetSession) {
    useAppStore.setState({ playTimerMs: 0 });
    useAppStore.setState({ lastPlayStamp: null });
    updateListenTimeDisplay();
    pulseVizStats();
  }
  wubmachine.play(seconds ?? undefined);
  trackPlay("wubmachine", getCurrentTrackId(), useAppStore.getState().trackTitle);
  if (resetSession || !useAppStore.getState().isRunning) {
    useAppStore.setState({ lastPlayStamp: performance.now() });
  }
  useAppStore.setState({ isRunning: true });
  useAppStore.setState({ isPaused: false });
  startListenTimer();
  updatePlayButton();
  if (document.fullscreenElement) {
    requestWakeLock();
  }
  return true;
}

/**
 * Starts or resumes synchronized multi-track Song Sync playback at `index`.
 */
export function startSongSyncPlayback(
  context: AppContext,
  index: number,
  options?: { resetSession?: boolean },
): boolean {
  const { cowbellOverlay, engine, metronomeOverlay, player, songsync } =
    context;
  if (!songsync || !songsync.isReady()) {
    console.warn("Song Sync not ready");
    return false;
  }
  const resetSession = options?.resetSession ?? true;
  player.stop();
  cowbellOverlay.cancelScheduledHits();
  metronomeOverlay.cancelScheduledHits();
  engine.stopJukebox();
  if (resetSession) {
    useAppStore.setState({
      playTimerMs: 0,
      lastPlayStamp: null,
      beatsPlayedText: "0",
      lastBeatIndex: null,
      songSyncTrackSeconds: [],
    });
    updateListenTimeDisplay();
    resetLiveBpm();
    pulseVizStats();
    songsync.resetVisualization();
  }
  songsync.startAtIndex(index);
  trackPlay("songsync", getCurrentTrackId(), useAppStore.getState().trackTitle);
  if (resetSession || !useAppStore.getState().isRunning) {
    useAppStore.setState({ lastPlayStamp: performance.now() });
  }
  useAppStore.setState({ isRunning: true, isPaused: false });
  startListenTimer();
  updatePlayButton();
  if (document.fullscreenElement) {
    requestWakeLock();
  }
  return true;
}

// The React transport buttons derive icon/label/disabled from the store;
// only the play-tab pulse needs an explicit write here.
