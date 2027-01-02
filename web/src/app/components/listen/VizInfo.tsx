import { useLayoutEffect, useRef } from "react";
import {
  AUTOCANONIZER_AQUA_COLOR,
  AUTOCANONIZER_GOLD_COLOR,
  AUTOCANONIZER_LIME_COLOR,
  AUTOCANONIZER_MAIN_COLOR,
  AUTOCANONIZER_OTHER_COLOR,
  AUTOCANONIZER_PINK_COLOR,
  AUTOCANONIZER_RED_COLOR,
  AUTOCANONIZER_VIOLET_COLOR,
} from "@forever-jukebox/shared/autocanonizer/AutocanonizerViz";
import { isNonLinearVisualization } from "../../constants";
import { formatCursorTime, formatPlaybackTitle } from "../../format";
import { useMarquee } from "../../hooks/useMarquee";
import type { BpmTrend } from "../../liveBpm";
import { useAppStore } from "../../store";
import { VizSeekBar } from "./VizSeekBar";
import { useTranslation } from "react-i18next";

/**
 * Synchronizes the BPM readout value, directional arrow, and highlight class
 * directly onto DOM nodes without triggering a React render.
 */
function syncBpmDom(
  groupEl: HTMLSpanElement | null,
  valueEl: HTMLSpanElement | null,
  arrowEl: HTMLSpanElement | null,
  bpmText: string,
  bpmTrend: BpmTrend,
) {
  if (valueEl) {
    valueEl.textContent = bpmText;
  }
  const hasChange = bpmTrend !== null;
  if (groupEl) {
    groupEl.classList.toggle("is-bpm-changed", hasChange);
  }
  if (arrowEl) {
    arrowEl.textContent =
      bpmTrend === "up" ? "↑" : bpmTrend === "down" ? "↓" : "";
    arrowEl.classList.toggle("is-hidden", !hasChange);
  }
}

/**
 * Synchronizes the live meter badge (e.g. "7/8", "9/8") and transient shift
 * flash directly onto DOM nodes without triggering a React render.
 */
function syncMeterDom(
  dividerEl: HTMLSpanElement | null,
  groupEl: HTMLSpanElement | null,
  valueEl: HTMLSpanElement | null,
  meterText: string | null,
  groupingText: string,
  sectionLabel: string | null,
  meterChanged: boolean,
  hideMeter: boolean,
) {
  const visible = !hideMeter && Boolean(meterText);
  if (dividerEl) {
    dividerEl.classList.toggle("is-hidden", !visible);
  }
  if (groupEl) {
    groupEl.classList.toggle("is-hidden", !visible);
    groupEl.classList.toggle("is-meter-changed", visible && meterChanged);
    if (visible && meterText) {
      const details = [
        sectionLabel,
        groupingText ? `${meterText} (${groupingText})` : meterText,
      ].filter(Boolean);
      groupEl.title = details.join(" · ");
    } else if (groupEl.title) {
      groupEl.removeAttribute("title");
    }
  }
  if (valueEl) {
    valueEl.textContent = visible && meterText ? meterText : "";
  }
}

/**
 * Writes an optional Autocanonizer voice readout directly to its DOM node:
 * dimmed "×" with tooltip when the voice never appears in the active canon,
 * "—" when temporarily silent on the current beat, or the formatted timestamp.
 */
function syncOptionalVoiceDom(
  el: HTMLSpanElement | null,
  seconds: number | null,
  present: boolean,
  unavailableTitle: string,
) {
  if (!el) {
    return;
  }
  if (!present) {
    el.textContent = "×";
    el.classList.add("is-voice-unavailable");
    el.title = unavailableTitle;
    return;
  }
  el.textContent = seconds === null ? "—" : formatCursorTime(seconds);
  el.classList.remove("is-voice-unavailable");
  if (el.title) {
    el.removeAttribute("title");
  }
}

// Viz-bottom track info: marquee title, listen time and beat counters.
// Rendered into the .viz-info container.
export function VizInfo() {
  const { t } = useTranslation();
  const trackTitle = useAppStore((s) => s.trackTitle);
  const trackArtist = useAppStore((s) => s.trackArtist);
  const playMode = useAppStore((s) => s.playMode);
  const audioMode = useAppStore((s) => s.jukeboxAudioMode);
  const bringItHomeMode = useAppStore((s) => s.bringItHomeMode);
  const shiftBranching = useAppStore((s) => s.shiftBranching);
  const trackDurationSec = useAppStore((s) => s.trackDurationSec);
  const autocanonizerMixEnabled = useAppStore(
    (s) => s.autocanonizerMixEnabled,
  );
  const autocanonizerQuadMode = useAppStore((s) => s.autocanonizerQuadMode);
  const autocanonizerDualVoiceCount = useAppStore(
    (s) => s.autocanonizerDualVoiceCount,
  );
  const autocanonizerTrioMode = useAppStore((s) => s.autocanonizerTrioMode);
  const autocanonizerSingleVoiceCount = useAppStore(
    (s) => s.autocanonizerSingleVoiceCount,
  );
  const autocanonizerOtherDurationSec = useAppStore(
    (s) => s.autocanonizerOtherDurationSec,
  );
  const dualVoiceCount =
    autocanonizerDualVoiceCount > 2
      ? autocanonizerDualVoiceCount
      : autocanonizerQuadMode
        ? 4
        : 2;
  const singleVoiceCount =
    autocanonizerSingleVoiceCount > 2
      ? autocanonizerSingleVoiceCount
      : autocanonizerTrioMode
        ? 3
        : 2;
  const isQuadMix = autocanonizerMixEnabled && dualVoiceCount >= 4;
  const isOctupleMix = autocanonizerMixEnabled && dualVoiceCount === 8;
  const isSingleMulti = !autocanonizerMixEnabled && singleVoiceCount >= 3;
  const isSingleQuad = !autocanonizerMixEnabled && singleVoiceCount >= 4;
  const wubMachineDurationSec = useAppStore((s) => s.wubMachineDurationSec);
  const songSyncTracks = useAppStore((s) => s.songSyncTracks);
  const activeVizIndex = useAppStore((s) => s.activeVizIndex);
  const multiTrackEnabled = useAppStore((s) => s.multiTrackEnabled);
  const vizBeats = useAppStore((s) => s.vizData?.beats);
  const titleRef = useRef<HTMLDivElement | null>(null);
  const listenTimeRef = useRef<HTMLSpanElement | null>(null);
  const beatsPlayedRef = useRef<HTMLSpanElement | null>(null);
  const branchChanceRef = useRef<HTMLSpanElement | null>(null);
  const bpmGroupRef = useRef<HTMLSpanElement | null>(null);
  const bpmValueRef = useRef<HTMLSpanElement | null>(null);
  const bpmArrowRef = useRef<HTMLSpanElement | null>(null);
  const meterDividerRef = useRef<HTMLSpanElement | null>(null);
  const meterGroupRef = useRef<HTMLSpanElement | null>(null);
  const meterValueRef = useRef<HTMLSpanElement | null>(null);
  const jukeboxCursorTimeRef = useRef<HTMLSpanElement | null>(null);
  const mainCursorTimeRef = useRef<HTMLSpanElement | null>(null);
  const otherCursorTimeRef = useRef<HTMLSpanElement | null>(null);
  const pinkCursorTimeRef = useRef<HTMLSpanElement | null>(null);
  const goldCursorTimeRef = useRef<HTMLSpanElement | null>(null);
  const violetCursorTimeRef = useRef<HTMLSpanElement | null>(null);
  const aquaCursorTimeRef = useRef<HTMLSpanElement | null>(null);
  const redCursorTimeRef = useRef<HTMLSpanElement | null>(null);
  const limeCursorTimeRef = useRef<HTMLSpanElement | null>(null);
  const wubCursorTimeRef = useRef<HTMLSpanElement | null>(null);
  const songSyncTimeRefs = useRef<Array<HTMLSpanElement | null>>([]);

  const isJukebox = playMode === "jukebox";
  const showSeekBar =
    isJukebox &&
    !multiTrackEnabled &&
    isNonLinearVisualization(activeVizIndex) &&
    (vizBeats?.length ?? 0) > 0;
  const isCanonizer = playMode === "autocanonizer";
  const isSongSync = playMode === "songsync";
  const isWubMachine = playMode === "wubmachine";
  const hideBeats = playMode !== "jukebox";
  const hideBpm = playMode === "wubmachine";
  const bringHomeVisible = playMode === "jukebox" && bringItHomeMode;
  const voiceUnavailableTitle = t("playback.voiceUnavailableTitle");

  // listenTimeText (~5Hz) and beatsPlayedText (engine-rate) change far too
  // often to drive React renders — each would re-run the title/marquee work
  // several times a second during playback. Write them straight to their DOM
  // nodes through a transient store subscription instead, so VizInfo only
  // re-renders when the track metadata around them actually changes.
  useLayoutEffect(() => {
    const seed = useAppStore.getState();
    if (listenTimeRef.current) {
      listenTimeRef.current.textContent = seed.listenTimeText;
    }
    if (beatsPlayedRef.current) {
      beatsPlayedRef.current.textContent = seed.beatsPlayedText;
    }
    if (branchChanceRef.current) {
      branchChanceRef.current.textContent = seed.shiftBranching
        ? "100%"
        : seed.branchChanceText;
    }
    syncBpmDom(
      bpmGroupRef.current,
      bpmValueRef.current,
      bpmArrowRef.current,
      seed.bpmText,
      seed.bpmTrend,
    );
    syncMeterDom(
      meterDividerRef.current,
      meterGroupRef.current,
      meterValueRef.current,
      seed.liveMeterText,
      seed.liveMeterGroupingText,
      seed.liveMeterSectionLabel,
      seed.liveMeterChanged,
      hideBpm,
    );
    if (jukeboxCursorTimeRef.current) {
      jukeboxCursorTimeRef.current.textContent = formatCursorTime(
        seed.jukeboxCurrentSeconds,
      );
    }
    if (mainCursorTimeRef.current) {
      mainCursorTimeRef.current.textContent = formatCursorTime(
        seed.autocanonizerMainSeconds,
      );
    }
    if (otherCursorTimeRef.current) {
      otherCursorTimeRef.current.textContent = formatCursorTime(
        seed.autocanonizerOtherSeconds,
      );
    }
    syncOptionalVoiceDom(
      pinkCursorTimeRef.current,
      seed.autocanonizerPinkSeconds,
      seed.autocanonizerVoicePresence.pink,
      voiceUnavailableTitle,
    );
    syncOptionalVoiceDom(
      goldCursorTimeRef.current,
      seed.autocanonizerGoldSeconds,
      seed.autocanonizerVoicePresence.gold,
      voiceUnavailableTitle,
    );
    syncOptionalVoiceDom(
      violetCursorTimeRef.current,
      seed.autocanonizerVioletSeconds,
      seed.autocanonizerVoicePresence.violet,
      voiceUnavailableTitle,
    );
    syncOptionalVoiceDom(
      aquaCursorTimeRef.current,
      seed.autocanonizerAquaSeconds,
      seed.autocanonizerVoicePresence.aqua,
      voiceUnavailableTitle,
    );
    syncOptionalVoiceDom(
      redCursorTimeRef.current,
      seed.autocanonizerRedSeconds,
      seed.autocanonizerVoicePresence.red,
      voiceUnavailableTitle,
    );
    syncOptionalVoiceDom(
      limeCursorTimeRef.current,
      seed.autocanonizerLimeSeconds,
      seed.autocanonizerVoicePresence.lime,
      voiceUnavailableTitle,
    );
    if (wubCursorTimeRef.current) {
      wubCursorTimeRef.current.textContent = formatCursorTime(
        seed.wubMachineSeconds,
      );
    }
    seed.songSyncTracks.forEach((_, idx) => {
      const el = songSyncTimeRefs.current[idx];
      if (el) {
        const sec = seed.songSyncTrackSeconds[idx];
        el.textContent =
          sec !== null && sec !== undefined ? formatCursorTime(sec) : "—";
      }
    });
    return useAppStore.subscribe((state, prev) => {
      if (
        state.listenTimeText !== prev.listenTimeText &&
        listenTimeRef.current
      ) {
        listenTimeRef.current.textContent = state.listenTimeText;
      }
      if (
        state.beatsPlayedText !== prev.beatsPlayedText &&
        beatsPlayedRef.current
      ) {
        beatsPlayedRef.current.textContent = state.beatsPlayedText;
      }
      if (
        (state.branchChanceText !== prev.branchChanceText ||
          state.shiftBranching !== prev.shiftBranching) &&
        branchChanceRef.current
      ) {
        branchChanceRef.current.textContent = state.shiftBranching
          ? "100%"
          : state.branchChanceText;
      }
      if (state.bpmText !== prev.bpmText || state.bpmTrend !== prev.bpmTrend) {
        syncBpmDom(
          bpmGroupRef.current,
          bpmValueRef.current,
          bpmArrowRef.current,
          state.bpmText,
          state.bpmTrend,
        );
      }
      if (
        state.liveMeterText !== prev.liveMeterText ||
        state.liveMeterGroupingText !== prev.liveMeterGroupingText ||
        state.liveMeterSectionLabel !== prev.liveMeterSectionLabel ||
        state.liveMeterChanged !== prev.liveMeterChanged
      ) {
        syncMeterDom(
          meterDividerRef.current,
          meterGroupRef.current,
          meterValueRef.current,
          state.liveMeterText,
          state.liveMeterGroupingText,
          state.liveMeterSectionLabel,
          state.liveMeterChanged,
          hideBpm,
        );
      }
      if (
        state.jukeboxCurrentSeconds !== prev.jukeboxCurrentSeconds &&
        jukeboxCursorTimeRef.current
      ) {
        jukeboxCursorTimeRef.current.textContent = formatCursorTime(
          state.jukeboxCurrentSeconds,
        );
      }
      if (
        state.autocanonizerMainSeconds !== prev.autocanonizerMainSeconds &&
        mainCursorTimeRef.current
      ) {
        mainCursorTimeRef.current.textContent = formatCursorTime(
          state.autocanonizerMainSeconds,
        );
      }
      if (
        state.autocanonizerOtherSeconds !== prev.autocanonizerOtherSeconds &&
        otherCursorTimeRef.current
      ) {
        otherCursorTimeRef.current.textContent = formatCursorTime(
          state.autocanonizerOtherSeconds,
        );
      }
      const presenceChanged =
        state.autocanonizerVoicePresence !== prev.autocanonizerVoicePresence;
      if (
        state.autocanonizerPinkSeconds !== prev.autocanonizerPinkSeconds ||
        presenceChanged
      ) {
        syncOptionalVoiceDom(
          pinkCursorTimeRef.current,
          state.autocanonizerPinkSeconds,
          state.autocanonizerVoicePresence.pink,
          voiceUnavailableTitle,
        );
      }
      if (
        state.autocanonizerGoldSeconds !== prev.autocanonizerGoldSeconds ||
        presenceChanged
      ) {
        syncOptionalVoiceDom(
          goldCursorTimeRef.current,
          state.autocanonizerGoldSeconds,
          state.autocanonizerVoicePresence.gold,
          voiceUnavailableTitle,
        );
      }
      if (
        state.autocanonizerVioletSeconds !== prev.autocanonizerVioletSeconds ||
        presenceChanged
      ) {
        syncOptionalVoiceDom(
          violetCursorTimeRef.current,
          state.autocanonizerVioletSeconds,
          state.autocanonizerVoicePresence.violet,
          voiceUnavailableTitle,
        );
      }
      if (
        state.autocanonizerAquaSeconds !== prev.autocanonizerAquaSeconds ||
        presenceChanged
      ) {
        syncOptionalVoiceDom(
          aquaCursorTimeRef.current,
          state.autocanonizerAquaSeconds,
          state.autocanonizerVoicePresence.aqua,
          voiceUnavailableTitle,
        );
      }
      if (
        state.autocanonizerRedSeconds !== prev.autocanonizerRedSeconds ||
        presenceChanged
      ) {
        syncOptionalVoiceDom(
          redCursorTimeRef.current,
          state.autocanonizerRedSeconds,
          state.autocanonizerVoicePresence.red,
          voiceUnavailableTitle,
        );
      }
      if (
        state.autocanonizerLimeSeconds !== prev.autocanonizerLimeSeconds ||
        presenceChanged
      ) {
        syncOptionalVoiceDom(
          limeCursorTimeRef.current,
          state.autocanonizerLimeSeconds,
          state.autocanonizerVoicePresence.lime,
          voiceUnavailableTitle,
        );
      }
      if (
        state.wubMachineSeconds !== prev.wubMachineSeconds &&
        wubCursorTimeRef.current
      ) {
        wubCursorTimeRef.current.textContent = formatCursorTime(
          state.wubMachineSeconds,
        );
      }
      if (state.songSyncTrackSeconds !== prev.songSyncTrackSeconds) {
        state.songSyncTracks.forEach((_, idx) => {
          const el = songSyncTimeRefs.current[idx];
          if (el) {
            const sec = state.songSyncTrackSeconds[idx];
            el.textContent =
              sec !== null && sec !== undefined ? formatCursorTime(sec) : "—";
          }
        });
      }
    });
  }, [
    isQuadMix,
    isOctupleMix,
    isSingleMulti,
    isSingleQuad,
    singleVoiceCount,
    hideBpm,
    songSyncTracks.length,
    voiceUnavailableTitle,
  ]);

  const displayTitle =
    trackTitle || trackArtist
      ? (() => {
          const withSuffix = formatPlaybackTitle(
            trackTitle ?? t("common.unknown"),
            playMode,
            audioMode,
          );
          return trackArtist ? `${withSuffix} — ${trackArtist}` : withSuffix;
        })()
      : t("common.appName");
  useMarquee(titleRef, displayTitle);

  const beatsLabel =
    audioMode === "cowbell"
      ? t("playback.totalCowbells")
      : t("playback.totalBeats");

  return (
    <>
      <div className="viz-title" id="viz-now-playing" ref={titleRef}></div>
      <VizSeekBar />
      <div className="viz-meta">
        <span
          id="jukebox-times"
          className={
            isJukebox && !showSeekBar
              ? "autocanonizer-times"
              : "autocanonizer-times is-hidden"
          }
        >
          <span id="jukebox-current-time" ref={jukeboxCursorTimeRef}></span>
          <span aria-hidden="true">/</span>
          <span id="jukebox-total-time">
            {formatCursorTime(trackDurationSec ?? 0)}
          </span>
        </span>
        <span
          id="autocanonizer-times"
          className={
            isCanonizer ? "autocanonizer-times" : "autocanonizer-times is-hidden"
          }
        >
          <span
            id="autocanonizer-main-time"
            ref={mainCursorTimeRef}
            style={{ color: AUTOCANONIZER_MAIN_COLOR }}
          ></span>
          <span aria-hidden="true">–</span>
          <span
            id="autocanonizer-other-time"
            ref={otherCursorTimeRef}
            style={{ color: AUTOCANONIZER_OTHER_COLOR }}
          ></span>
          {isOctupleMix ? (
            <>
              <span aria-hidden="true">–</span>
              <span
                id="autocanonizer-violet-time"
                ref={violetCursorTimeRef}
                style={{ color: AUTOCANONIZER_VIOLET_COLOR }}
              ></span>
              <span aria-hidden="true">–</span>
              <span
                id="autocanonizer-aqua-time"
                ref={aquaCursorTimeRef}
                style={{ color: AUTOCANONIZER_AQUA_COLOR }}
              ></span>
            </>
          ) : null}
          {isSingleMulti ? (
            <>
              <span aria-hidden="true">–</span>
              <span
                id="autocanonizer-gold-time"
                ref={goldCursorTimeRef}
                style={{ color: AUTOCANONIZER_GOLD_COLOR }}
              ></span>
              {isSingleQuad ? (
                <>
                  <span aria-hidden="true">–</span>
                  <span
                    id="autocanonizer-pink-time"
                    ref={pinkCursorTimeRef}
                    style={{ color: AUTOCANONIZER_PINK_COLOR }}
                  ></span>
                </>
              ) : null}
              {singleVoiceCount >= 5 ? (
                <>
                  <span aria-hidden="true">–</span>
                  <span
                    id="autocanonizer-violet-time"
                    ref={violetCursorTimeRef}
                    style={{ color: AUTOCANONIZER_VIOLET_COLOR }}
                  ></span>
                </>
              ) : null}
              {singleVoiceCount >= 6 ? (
                <>
                  <span aria-hidden="true">–</span>
                  <span
                    id="autocanonizer-red-time"
                    ref={redCursorTimeRef}
                    style={{ color: AUTOCANONIZER_RED_COLOR }}
                  ></span>
                </>
              ) : null}
              {singleVoiceCount >= 7 ? (
                <>
                  <span aria-hidden="true">–</span>
                  <span
                    id="autocanonizer-lime-time"
                    ref={limeCursorTimeRef}
                    style={{ color: AUTOCANONIZER_LIME_COLOR }}
                  ></span>
                </>
              ) : null}
              {singleVoiceCount >= 8 ? (
                <>
                  <span aria-hidden="true">–</span>
                  <span
                    id="autocanonizer-aqua-time"
                    ref={aquaCursorTimeRef}
                    style={{ color: AUTOCANONIZER_AQUA_COLOR }}
                  ></span>
                </>
              ) : null}
            </>
          ) : null}
          <span aria-hidden="true">/</span>
          <span id="autocanonizer-total-time">
            {formatCursorTime(trackDurationSec ?? 0)}
          </span>
          {isQuadMix ? (
            <>
              <span className="viz-divider" aria-hidden="true">
                ·
              </span>
              <span
                id="autocanonizer-pink-time"
                ref={pinkCursorTimeRef}
                style={{ color: AUTOCANONIZER_PINK_COLOR }}
              ></span>
              <span aria-hidden="true">–</span>
              <span
                id="autocanonizer-gold-time"
                ref={goldCursorTimeRef}
                style={{ color: AUTOCANONIZER_GOLD_COLOR }}
              ></span>
              {isOctupleMix ? (
                <>
                  <span aria-hidden="true">–</span>
                  <span
                    id="autocanonizer-red-time"
                    ref={redCursorTimeRef}
                    style={{ color: AUTOCANONIZER_RED_COLOR }}
                  ></span>
                  <span aria-hidden="true">–</span>
                  <span
                    id="autocanonizer-lime-time"
                    ref={limeCursorTimeRef}
                    style={{ color: AUTOCANONIZER_LIME_COLOR }}
                  ></span>
                </>
              ) : null}
              <span aria-hidden="true">/</span>
              <span id="autocanonizer-other-total-time">
                {formatCursorTime(
                  autocanonizerOtherDurationSec ?? trackDurationSec ?? 0,
                )}
              </span>
            </>
          ) : null}
        </span>
        <span
          id="wubmachine-times"
          className={
            isWubMachine
              ? "autocanonizer-times"
              : "autocanonizer-times is-hidden"
          }
        >
          <span id="wubmachine-time" ref={wubCursorTimeRef}></span>
          <span aria-hidden="true">/</span>
          <span id="wubmachine-total-time">
            {formatCursorTime(wubMachineDurationSec)}
          </span>
        </span>
        <span
          id="songsync-times"
          className={
            isSongSync ? "autocanonizer-times" : "autocanonizer-times is-hidden"
          }
        >
          {songSyncTracks.map((track, idx) => (
            <span key={idx} className="songsync-track-time">
              {idx > 0 ? (
                <span className="viz-divider" aria-hidden="true">
                  ·
                </span>
              ) : null}
              <span
                id={`songsync-track-time-${idx}`}
                ref={(el) => {
                  songSyncTimeRefs.current[idx] = el;
                }}
                style={{ color: track.color }}
              >
                —
              </span>
              <span aria-hidden="true">/</span>
              <span>{formatCursorTime(track.duration)}</span>
            </span>
          ))}
        </span>
        {/* Group each stat label/value pair so narrow screens wrap between stats rather than splitting a label from its number. */}
        <span className="viz-meta-stats">
          <span className="viz-meta-stat">
            <span>{t("playback.listenTime")}</span>
            <span id="listen-time" ref={listenTimeRef}></span>
          </span>
          <span
            id="viz-beats-divider"
            className={hideBeats ? "viz-divider is-hidden" : "viz-divider"}
          >
            ·
          </span>
          <span
            className={hideBeats ? "viz-meta-stat is-hidden" : "viz-meta-stat"}
          >
            <span
              id="viz-beats-label"
              className={hideBeats ? "is-hidden" : undefined}
            >
              {beatsLabel}
            </span>
            <span
              id="beats-played"
              className={hideBeats ? "is-hidden" : undefined}
              ref={beatsPlayedRef}
            ></span>
          </span>
          <span
            id="viz-branch-chance-divider"
            className={hideBeats ? "viz-divider is-hidden" : "viz-divider"}
          >
            ·
          </span>
          <span
            className={hideBeats ? "viz-meta-stat is-hidden" : "viz-meta-stat"}
          >
            <span
              id="viz-branch-chance-label"
              className={hideBeats ? "is-hidden" : undefined}
            >
              Branch Chance:
            </span>
            <span
              id="branch-chance"
              className={
                hideBeats
                  ? "is-hidden"
                  : bringItHomeMode && !shiftBranching
                    ? "is-crossed"
                    : undefined
              }
              ref={branchChanceRef}
            ></span>
          </span>
          <span
            id="viz-bpm-divider"
            className={hideBpm ? "viz-divider is-hidden" : "viz-divider"}
          >
            ·
          </span>
          <span
            id="viz-bpm"
            className={hideBpm ? "viz-bpm is-hidden" : "viz-bpm"}
            ref={bpmGroupRef}
          >
            <span id="viz-bpm-label">{t("playback.bpm")}</span>
            <span id="viz-bpm-value" ref={bpmValueRef}></span>
            <span
              id="viz-bpm-arrow"
              className="viz-bpm-arrow is-hidden"
              ref={bpmArrowRef}
              aria-hidden="true"
            ></span>
          </span>
          <span
            id="viz-meter-divider"
            className="viz-divider is-hidden"
            ref={meterDividerRef}
          >
            ·
          </span>
          <span
            id="viz-meter"
            className="viz-meter is-hidden"
            ref={meterGroupRef}
          >
            <span id="viz-meter-value" ref={meterValueRef}></span>
          </span>
        </span>
        <span
          id="bring-home-fullscreen-label"
          className={
            bringHomeVisible
              ? "bring-home-fullscreen-note"
              : "bring-home-fullscreen-note is-hidden"
          }
        >
          · {t("playback.bringingHome")}
        </span>
      </div>
    </>
  );
}
