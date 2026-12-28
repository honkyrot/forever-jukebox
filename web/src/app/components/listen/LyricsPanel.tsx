import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type { LyricsLine } from "@forever-jukebox/shared/lyrics";
import { useLyricsSync } from "../../hooks/useLyricsSync";
import {
  adjustLyricsOffset,
  isLyricsSupportedMode,
  loadLyricsForCurrentTrack,
  resetLyricsOffset,
  setLyricsPanelOpen,
  setLyricsRomanizationEnabled,
} from "../../lyrics";
import { startAutocanonizerPlayback, syncPredictedJumps } from "../../playback";
import { getAppContext } from "../../runtime";
import { useAppStore } from "../../store";
import { LyricsAttribution } from "./LyricsAttribution";
import { getDisplayLineText, renderSyncedLyricsLine } from "./LyricsSyllables";

const MANUAL_SCROLL_PAUSE_MS = 4000;

type CanonPanelVoiceKey =
  | "main"
  | "other"
  | "gold"
  | "pink"
  | "violet"
  | "red"
  | "lime"
  | "aqua";

type CanonPanelVoiceLabelKey =
  | "lyrics.canonMain"
  | "lyrics.canonOther"
  | "lyrics.canonGold"
  | "lyrics.canonPink"
  | "lyrics.canonViolet"
  | "lyrics.canonRed"
  | "lyrics.canonLime"
  | "lyrics.canonAqua";

type CanonPanelVoiceSpec = {
  key: CanonPanelVoiceKey;
  minVoices: number;
  labelKey: CanonPanelVoiceLabelKey;
  dotClass: string;
  voiceClass: string;
  lineClass: string;
  colorVar: string;
};

const CANON_PANEL_VOICES: readonly CanonPanelVoiceSpec[] = [
  {
    key: "main",
    minVoices: 2,
    labelKey: "lyrics.canonMain",
    dotClass: "is-main",
    voiceClass: "lyrics-voice-main",
    lineClass: "is-canon-main",
    colorVar: "var(--lyrics-canon-main, #4f8fff)",
  },
  {
    key: "other",
    minVoices: 2,
    labelKey: "lyrics.canonOther",
    dotClass: "is-other",
    voiceClass: "lyrics-voice-other",
    lineClass: "is-canon-other",
    colorVar: "var(--lyrics-canon-other, #10df00)",
  },
  {
    key: "gold",
    minVoices: 3,
    labelKey: "lyrics.canonGold",
    dotClass: "is-gold",
    voiceClass: "lyrics-voice-gold",
    lineClass: "is-canon-gold",
    colorVar: "var(--lyrics-canon-gold, #ffbf4f)",
  },
  {
    key: "pink",
    minVoices: 4,
    labelKey: "lyrics.canonPink",
    dotClass: "is-pink",
    voiceClass: "lyrics-voice-pink",
    lineClass: "is-canon-pink",
    colorVar: "var(--lyrics-canon-pink, #ff4fe7)",
  },
  {
    key: "violet",
    minVoices: 5,
    labelKey: "lyrics.canonViolet",
    dotClass: "is-violet",
    voiceClass: "lyrics-voice-violet",
    lineClass: "is-canon-violet",
    colorVar: "var(--lyrics-canon-violet, #934fff)",
  },
  {
    key: "red",
    minVoices: 6,
    labelKey: "lyrics.canonRed",
    dotClass: "is-red",
    voiceClass: "lyrics-voice-red",
    lineClass: "is-canon-red",
    colorVar: "var(--lyrics-canon-red, #ff4f63)",
  },
  {
    key: "lime",
    minVoices: 7,
    labelKey: "lyrics.canonLime",
    dotClass: "is-lime",
    voiceClass: "lyrics-voice-lime",
    lineClass: "is-canon-lime",
    colorVar: "var(--lyrics-canon-lime, #bbff4f)",
  },
  {
    key: "aqua",
    minVoices: 8,
    labelKey: "lyrics.canonAqua",
    dotClass: "is-aqua",
    voiceClass: "lyrics-voice-aqua",
    lineClass: "is-canon-aqua",
    colorVar: "var(--lyrics-canon-aqua, #4fffeb)",
  },
];

const LEGACY_TWO_VOICE_CLASSES: Record<string, string> = {
  "main+other": "is-canon-both lyrics-voice-main",
  "main+gold": "is-canon-main-gold lyrics-voice-main",
  "main+pink": "is-canon-main-pink lyrics-voice-main",
  "other+gold": "is-canon-other-gold lyrics-voice-other",
  "other+pink": "is-canon-other-pink lyrics-voice-other",
  "gold+pink": "is-canon-gold-pink lyrics-voice-gold",
};

function formatSignedOffset(offsetSec: number): string {
  const formatted = Math.abs(offsetSec).toFixed(1);
  if (offsetSec > 0) {
    return `+${formatted}s`;
  }
  if (offsetSec < 0) {
    return `-${formatted}s`;
  }
  return "0.0s";
}

/**
 * Collapsible left-side scrollable lyrics panel for Jukebox and single-song
 * Autocanonizer modes. Supports color-coded dual-voice highlighting, click-to-seek,
 * and per-track offset nudging.
 */
export function LyricsPanel() {
  const { t } = useTranslation();
  const activeTabId = useAppStore((s) => s.activeTabId);
  const appConfig = useAppStore((s) => s.appConfig);
  const playMode = useAppStore((s) => s.playMode);
  const multiTrackEnabled = useAppStore((s) => s.multiTrackEnabled);
  const autocanonizerMixEnabled = useAppStore((s) => s.autocanonizerMixEnabled);
  const autocanonizerTrioMode = useAppStore((s) => s.autocanonizerTrioMode);
  const autocanonizerSingleVoiceCount = useAppStore(
    (s) => s.autocanonizerSingleVoiceCount,
  );
  const singleVoiceCount =
    autocanonizerSingleVoiceCount > 2
      ? autocanonizerSingleVoiceCount
      : autocanonizerTrioMode
        ? 3
        : 2;
  const audioLoaded = useAppStore((s) => s.audioLoaded);
  const analysisLoaded = useAppStore((s) => s.analysisLoaded);
  const lyricsPanelOpen = useAppStore((s) => s.lyricsPanelOpen);
  const lyricsRomanizationEnabled = useAppStore(
    (s) => s.lyricsRomanizationEnabled,
  );
  const lyricsStatus = useAppStore((s) => s.lyricsStatus);
  const lyricsData = useAppStore((s) => s.lyricsData);
  const lyricsOffsetSec = useAppStore((s) => s.lyricsOffsetSec);
  const lyricsManualOverride = useAppStore((s) => s.lyricsManualOverride);
  const lyricsPinned = useAppStore((s) => s.lyricsPinned);
  const trackTitle = useAppStore((s) => s.trackTitle);
  const trackArtist = useAppStore((s) => s.trackArtist);

  const sync = useLyricsSync();
  const isCanonizer = sync.mode === "autocanonizer";
  const enabledVoices = isCanonizer
    ? CANON_PANEL_VOICES.filter((voice) => singleVoiceCount >= voice.minVoices)
    : [];
  const [collapsed, setCollapsed] = useState(false);
  const activeLineRef = useRef<HTMLButtonElement | null>(null);
  const manualScrollUntilRef = useRef<number>(0);

  const mounted = Boolean(
    activeTabId === "play" &&
      appConfig?.allow_lyrics &&
      isLyricsSupportedMode({
        playMode,
        multiTrackEnabled,
        autocanonizerMixEnabled,
      }) &&
      audioLoaded &&
      analysisLoaded &&
      lyricsPanelOpen,
  );

  // Re-opening the panel from the toolbar always reveals its contents.
  useEffect(() => {
    if (lyricsPanelOpen) {
      setCollapsed(false);
    }
  }, [lyricsPanelOpen]);

  const scrollTargetIndex = isCanonizer
    ? enabledVoices.reduce((found, voice) => {
        if (found >= 0) {
          return found;
        }
        const idx = sync.canonizer[voice.key].activeLineIndex;
        return idx >= 0 ? idx : -1;
      }, -1)
    : sync.karaoke.activeLineIndex;

  // Auto-scroll active lyric line into view unless the user scrolled recently.
  useEffect(() => {
    if (!mounted || collapsed || scrollTargetIndex < 0) {
      return;
    }
    if (Date.now() < manualScrollUntilRef.current) {
      return;
    }
    activeLineRef.current?.scrollIntoView?.({
      block: "center",
      behavior: "smooth",
    });
  }, [mounted, collapsed, scrollTargetIndex]);

  if (!mounted) {
    return null;
  }

  const pauseAutoScroll = () => {
    manualScrollUntilRef.current = Date.now() + MANUAL_SCROLL_PAUSE_MS;
  };

  const handleSeekLine = (line: LyricsLine) => {
    if (line.startTime === null) {
      return;
    }
    const targetSec = Math.max(0, line.startTime - lyricsOffsetSec);
    const ctx = getAppContext();
    if (isCanonizer) {
      const beatIdx = ctx.autocanonizer?.findBeatIndexByTime?.(targetSec) ?? -1;
      if (beatIdx >= 0) {
        startAutocanonizerPlayback(ctx, beatIdx, { resetSession: false });
      }
      return;
    }
    if (!ctx.player || !ctx.engine) {
      return;
    }
    ctx.player.seek(targetSec);
    ctx.engine.syncToPlaybackPosition();
    const beat = ctx.engine.getBeatAtTime(targetSec);
    if (beat) {
      ctx.jukebox?.update(beat.which, true, null);
      useAppStore.setState({ lastBeatIndex: beat.which });
    }
    useAppStore.setState({
      jukeboxCurrentSeconds: Math.floor(targetSec),
    });
    syncPredictedJumps(ctx);
  };

  const hasTransliterations = Boolean(lyricsData?.hasTransliterations);
  const useRomanized = Boolean(
    lyricsRomanizationEnabled && hasTransliterations,
  );

  const syncBadgeLabel =
    lyricsData?.type === "syllable"
      ? t("lyrics.syllableBadge")
      : lyricsData?.type === "line"
        ? t("lyrics.lineBadge")
        : lyricsData?.type === "static"
          ? t("lyrics.unsyncedBadge")
          : null;

  return (
    <aside
      id="lyrics-side-panel"
      className={`lyrics-side-panel${collapsed ? " is-collapsed" : ""}`}
      aria-label={t("lyrics.title")}
    >
      <button
        type="button"
        id="lyrics-panel-collapse-tab"
        className="lyrics-side-panel-tab"
        aria-label={collapsed ? t("lyrics.expand") : t("lyrics.collapse")}
        title={collapsed ? t("lyrics.expand") : t("lyrics.collapse")}
        aria-expanded={!collapsed}
        onClick={() => setCollapsed((prev) => !prev)}
      >
        <span className="material-symbols-outlined" aria-hidden="true">
          {collapsed ? "chevron_right" : "chevron_left"}
        </span>
      </button>

      <div className="lyrics-panel-header">
        <div className="lyrics-panel-header-top">
          <div className="lyrics-panel-heading">
            <span className="material-symbols-outlined lyrics-panel-icon" aria-hidden="true">
              lyrics
            </span>
            <h2 className="lyrics-panel-title">{t("lyrics.title")}</h2>
          </div>
          <div className="lyrics-panel-header-actions">
            <button
              type="button"
              id="lyrics-panel-manual"
              className="lyrics-panel-icon-btn"
              aria-label={t("lyrics.manualButton")}
              title={t("lyrics.manualButton")}
              onClick={() => useAppStore.setState({ lyricsManualModalOpen: true })}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                search
              </span>
            </button>
            <button
              type="button"
              id="lyrics-panel-refresh"
              className="lyrics-panel-icon-btn"
              aria-label={t("lyrics.refresh")}
              title={t("lyrics.refresh")}
              onClick={() => void loadLyricsForCurrentTrack({ refresh: true })}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                refresh
              </span>
            </button>
            <button
              type="button"
              id="lyrics-panel-close"
              className="lyrics-panel-icon-btn"
              aria-label={t("lyrics.close")}
              title={t("lyrics.close")}
              onClick={() => setLyricsPanelOpen(false)}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                close
              </span>
            </button>
          </div>
        </div>
        {trackTitle ? (
          <div
            className="lyrics-panel-subtitle"
            title={`${trackTitle}${trackArtist ? ` — ${trackArtist}` : ""}`}
          >
            {trackTitle}
            {trackArtist ? ` — ${trackArtist}` : ""}
          </div>
        ) : null}
        {syncBadgeLabel || lyricsManualOverride || lyricsPinned ? (
          <div className="lyrics-panel-badges">
            {syncBadgeLabel ? (
              <span className="lyrics-sync-badge">{syncBadgeLabel}</span>
            ) : null}
            {lyricsManualOverride ? (
              <span className="lyrics-manual-badge">{t("lyrics.manualBadge")}</span>
            ) : lyricsPinned ? (
              <span className="lyrics-pinned-badge">{t("lyrics.adminPinnedBadge")}</span>
            ) : null}
          </div>
        ) : null}
      </div>

      {lyricsData && lyricsData.type !== "static" ? (
        <div className="lyrics-panel-offset-bar" role="group" aria-label={t("lyrics.offset")}>
          <span className="lyrics-panel-offset-label">{t("lyrics.offset")}</span>
          <div className="lyrics-panel-offset-controls">
            <button
              type="button"
              className="lyrics-offset-btn"
              aria-label={t("lyrics.offsetDecrease")}
              onClick={() => adjustLyricsOffset(-0.5)}
            >
              -0.5s
            </button>
            <button
              type="button"
              className="lyrics-offset-btn"
              aria-label={t("lyrics.offsetDecrease")}
              onClick={() => adjustLyricsOffset(-0.1)}
            >
              -0.1s
            </button>
            <button
              type="button"
              className="lyrics-offset-value"
              aria-label={t("lyrics.offsetReset")}
              title={t("lyrics.offsetReset")}
              onClick={() => resetLyricsOffset()}
            >
              {formatSignedOffset(lyricsOffsetSec)}
            </button>
            <button
              type="button"
              className="lyrics-offset-btn"
              aria-label={t("lyrics.offsetIncrease")}
              onClick={() => adjustLyricsOffset(0.1)}
            >
              +0.1s
            </button>
            <button
              type="button"
              className="lyrics-offset-btn"
              aria-label={t("lyrics.offsetIncrease")}
              onClick={() => adjustLyricsOffset(0.5)}
            >
              +0.5s
            </button>
          </div>
        </div>
      ) : null}

      {lyricsData && lyricsData.lines.length > 0 ? (
        <div className="lyrics-panel-options-bar">
          <button
            type="button"
            id="lyrics-romanization-toggle"
            className={`lyrics-romanize-toggle${useRomanized ? " is-active" : ""}`}
            aria-pressed={useRomanized}
            disabled={!hasTransliterations}
            title={
              hasTransliterations
                ? t("lyrics.romanizeToggle")
                : t("lyrics.romanizeUnavailable")
            }
            onClick={() =>
              setLyricsRomanizationEnabled(!lyricsRomanizationEnabled)
            }
          >
            <span className="lyrics-romanize-label">{t("lyrics.romanize")}</span>
            <span className="lyrics-romanize-switch" aria-hidden="true">
              <span className="lyrics-romanize-thumb" />
            </span>
          </button>
        </div>
      ) : null}

      {isCanonizer && lyricsData && lyricsData.type !== "static" ? (
        <div className="lyrics-panel-legend">
          {enabledVoices.map((voice) => (
            <span key={voice.key} className="lyrics-legend-item">
              <span
                className={`lyrics-voice-dot ${voice.dotClass}`}
                aria-hidden="true"
              />
              <span>{t(voice.labelKey)}</span>
            </span>
          ))}
        </div>
      ) : null}

      <div
        className="lyrics-panel-body"
        onWheel={pauseAutoScroll}
        onTouchMove={pauseAutoScroll}
        onPointerDown={pauseAutoScroll}
      >
        {lyricsStatus === "loading" ? (
          <div className="lyrics-panel-empty">{t("lyrics.loading")}</div>
        ) : lyricsStatus === "not_found" ? (
          <div className="lyrics-panel-empty">
            <div>{t("lyrics.notFound")}</div>
            <button
              type="button"
              id="lyrics-panel-empty-manual"
              className="btn lyrics-panel-empty-action"
              onClick={() => useAppStore.setState({ lyricsManualModalOpen: true })}
            >
              {t("lyrics.manualButton")}
            </button>
          </div>
        ) : lyricsStatus === "error" ? (
          <div className="lyrics-panel-empty">
            <div>{t("lyrics.error")}</div>
            <button
              type="button"
              id="lyrics-panel-empty-manual"
              className="btn lyrics-panel-empty-action"
              onClick={() => useAppStore.setState({ lyricsManualModalOpen: true })}
            >
              {t("lyrics.manualButton")}
            </button>
          </div>
        ) : !lyricsData || lyricsData.lines.length === 0 ? (
          <div className="lyrics-panel-empty">{t("lyrics.noTrack")}</div>
        ) : (
          <div className="lyrics-panel-lines">
            {lyricsData.lines.map((line) => {
              const isTimed = line.startTime !== null;
              const activeVoices =
                isTimed && isCanonizer
                  ? enabledVoices.filter(
                      (voice) =>
                        sync.canonizer[voice.key].activeLineIndex ===
                        line.index,
                    )
                  : [];
              const activeVoiceCount = activeVoices.length;
              const leadVoice = activeVoices[0] ?? null;
              const isActive = isCanonizer
                ? activeVoiceCount > 0
                : isTimed && sync.karaoke.activeLineIndex === line.index;
              const isPast =
                isTimed &&
                !isActive &&
                scrollTargetIndex >= 0 &&
                line.index < scrollTargetIndex;
              const isBranchTarget =
                isTimed &&
                !isCanonizer &&
                sync.karaoke.isBranchPreview &&
                sync.karaoke.nextLineIndex === line.index;

              let voiceClass = "";
              let multiVoiceStyle: CSSProperties | undefined;
              if (activeVoiceCount >= 3 && leadVoice) {
                voiceClass = `is-canon-all ${leadVoice.voiceClass}`;
              } else if (activeVoiceCount === 2) {
                const pairKey = `${activeVoices[0].key}+${activeVoices[1].key}`;
                const legacyPair = LEGACY_TWO_VOICE_CLASSES[pairKey];
                if (legacyPair) {
                  voiceClass = legacyPair;
                } else {
                  voiceClass = `is-canon-multi ${activeVoices[0].voiceClass}`;
                  multiVoiceStyle = {
                    "--lyrics-multi-a": activeVoices[0].colorVar,
                    "--lyrics-multi-b": activeVoices[1].colorVar,
                  } as CSSProperties;
                }
              } else if (activeVoiceCount === 1 && leadVoice) {
                voiceClass = `${leadVoice.lineClass} ${leadVoice.voiceClass}`;
              }

              const className = [
                "lyrics-panel-line",
                isTimed ? "is-timed" : "is-static",
                isActive ? "is-active" : "",
                voiceClass,
                isPast ? "is-past" : "",
                isBranchTarget ? "is-branch-target" : "",
                line.oppositeAligned ? "is-opposite" : "",
              ]
                .filter(Boolean)
                .join(" ");

              if (!isTimed) {
                return (
                  <div key={line.index} className={className}>
                    {getDisplayLineText(line, useRomanized)}
                  </div>
                );
              }

              const leadCursor = leadVoice
                ? sync.canonizer[leadVoice.key]
                : null;
              const activeSylIndex = leadCursor
                ? leadCursor.activeSyllableIndex
                : sync.karaoke.activeSyllableIndex;
              const activeSylProgress = leadCursor
                ? leadCursor.activeSyllableProgress
                : sync.karaoke.activeSyllableProgress;
              const activeBgStates = isActive
                ? leadCursor
                  ? leadCursor.backgroundStates
                  : sync.karaoke.backgroundStates
                : [];

              return (
                <button
                  key={line.index}
                  ref={scrollTargetIndex === line.index ? activeLineRef : undefined}
                  type="button"
                  className={className}
                  style={multiVoiceStyle}
                  title={t("lyrics.seekToLine")}
                  onClick={() => handleSeekLine(line)}
                >
                  {isBranchTarget ? (
                    <span
                      className="lyrics-branch-badge"
                      title={t("lyrics.branchNext")}
                      aria-label={t("lyrics.branchNext")}
                    >
                      ↳
                    </span>
                  ) : null}
                  {activeVoiceCount > 0 ? (
                    <span className="lyrics-voice-dots" aria-hidden="true">
                      {activeVoices.map((voice) => (
                        <span
                          key={voice.key}
                          className={`lyrics-voice-dot ${voice.dotClass}`}
                        />
                      ))}
                    </span>
                  ) : null}
                  <span className="lyrics-panel-line-content">
                    <span className="lyrics-panel-lead">
                      {isActive
                        ? renderSyncedLyricsLine(
                            line,
                            activeSylIndex,
                            activeSylProgress,
                            useRomanized,
                          )
                        : getDisplayLineText(line, useRomanized)}
                    </span>
                    {line.backgroundVocals && line.backgroundVocals.length > 0 ? (
                      <span className="lyrics-panel-bg-group">
                        {line.backgroundVocals.map((bg, bgIdx) => {
                          const bgState = activeBgStates[bgIdx];
                          return (
                            <span
                              key={bgIdx}
                              className={`lyrics-panel-bg${bgState?.isActive ? " is-bg-active" : ""}`}
                            >
                              {isActive
                                ? renderSyncedLyricsLine(
                                    bg,
                                    bgState?.activeSyllableIndex ?? -1,
                                    bgState?.activeSyllableProgress ?? 0,
                                    useRomanized,
                                  )
                                : getDisplayLineText(bg, useRomanized)}
                            </span>
                          );
                        })}
                      </span>
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {(lyricsData?.songWriters && lyricsData.songWriters.length > 0) ||
      lyricsData?.source ? (
        <div className="lyrics-panel-footer">
          {lyricsData.songWriters && lyricsData.songWriters.length > 0 ? (
            <div className="lyrics-panel-writers">
              {t("lyrics.attribution", {
                writers: lyricsData.songWriters.join(", "),
              })}
            </div>
          ) : null}
          <LyricsAttribution
            lyrics={lyricsData}
            className="lyrics-panel-source"
          />
        </div>
      ) : null}
    </aside>
  );
}
