import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { useTranslation } from "react-i18next";
import type {
  LyricsBackgroundSyncState,
  LyricsLine,
  LyricsVoiceCursor,
} from "@forever-jukebox/shared/lyrics";
import { useLyricsSync } from "../../hooks/useLyricsSync";
import {
  adjustLyricsOffset,
  isLyricsSupportedMode,
  resetLyricsOffset,
} from "../../lyrics";
import { useAppStore } from "../../store";
import { getDisplayLineText, renderSyncedLyricsLine } from "./LyricsSyllables";

const EXIT_ANIMATION_FALLBACK_MS = 360;

type ExitingLineState = {
  text: string;
  key: number;
};

type ActiveLineSnapshot = {
  index: number;
  text: string;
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

type CanonVoiceKey =
  | "other"
  | "gold"
  | "pink"
  | "violet"
  | "red"
  | "lime"
  | "aqua";

type LaneExitController = {
  exitingLine: ExitingLineState | null;
  clearExitingLine: (key: number) => void;
};

/**
 * Manages exit tween state and fallback timeout cleanup for one canonizer
 * voice lane when its active line ends or mutes.
 */
function useLaneExitTransition(
  enabled: boolean,
  resetTrigger: unknown,
  activeLine: LyricsLine | null,
  activeIndex: number,
  useRomanized: boolean,
  transitionIdRef: MutableRefObject<number>,
): LaneExitController {
  const [exitingLine, setExitingLine] = useState<ExitingLineState | null>(null);
  const prevActiveRef = useRef<ActiveLineSnapshot | null>(null);
  const exitTimerRef = useRef<number | null>(null);

  useEffect(() => {
    prevActiveRef.current = null;
    setExitingLine(null);
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
  }, [enabled, resetTrigger]);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const nextIndex = activeLine ? activeIndex : -1;
    const prev = prevActiveRef.current;

    if (prev && prev.index !== nextIndex) {
      const exitKey = ++transitionIdRef.current;
      setExitingLine({ text: prev.text, key: exitKey });
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current);
      }
      exitTimerRef.current = window.setTimeout(() => {
        setExitingLine((current) =>
          current?.key === exitKey ? null : current,
        );
        exitTimerRef.current = null;
      }, EXIT_ANIMATION_FALLBACK_MS);
    }

    prevActiveRef.current = activeLine
      ? {
          index: activeIndex,
          text: getDisplayLineText(activeLine, useRomanized),
        }
      : null;
  }, [enabled, activeLine, activeIndex, useRomanized, transitionIdRef]);

  useEffect(() => {
    return () => {
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current);
        exitTimerRef.current = null;
      }
    };
  }, []);

  const clearExitingLine = (key: number) => {
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    setExitingLine((current) => (current?.key === key ? null : current));
  };

  return { exitingLine, clearExitingLine };
}

/**
 * Multi-lane karaoke bar mounted below the visualizer canvas.
 * In Jukebox mode, Row 1 displays the active lyric and Row 2 previews the
 * upcoming or branch-predicted line. In single-song Autocanonizer mode,
 * voices 1–4 stack on the left and optional voices 5–8 stack on the right,
 * each previewing upcoming lines in-place before scaling up when active.
 */
export function LyricsKaraokeBar() {
  const { t } = useTranslation();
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
  const lyricsKaraokeEnabled = useAppStore((s) => s.lyricsKaraokeEnabled);
  const lyricsRomanizationEnabled = useAppStore(
    (s) => s.lyricsRomanizationEnabled,
  );
  const lyricsStatus = useAppStore((s) => s.lyricsStatus);
  const lyricsData = useAppStore((s) => s.lyricsData);
  const lyricsOffsetSec = useAppStore((s) => s.lyricsOffsetSec);

  const sync = useLyricsSync();
  const isCanonizer = sync.mode === "autocanonizer";
  const isMultiCanonizer = isCanonizer && singleVoiceCount >= 3;
  const isQuadCanonizer = isCanonizer && singleVoiceCount >= 4;
  const isExtendedCanonizer = isCanonizer && singleVoiceCount >= 5;
  const hasRedVoice = isCanonizer && singleVoiceCount >= 6;
  const hasLimeVoice = isCanonizer && singleVoiceCount >= 7;
  const hasAquaVoice = isCanonizer && singleVoiceCount >= 8;
  const useRomanized = Boolean(
    lyricsRomanizationEnabled && lyricsData?.hasTransliterations,
  );

  const visible = Boolean(
    appConfig?.allow_lyrics &&
      isLyricsSupportedMode({
        playMode,
        multiTrackEnabled,
        autocanonizerMixEnabled,
      }) &&
      lyricsKaraokeEnabled,
  );

  const row1Line = isCanonizer
    ? sync.canonizer.main.activeLine
    : sync.karaoke.activeLine;
  const row1Index = isCanonizer
    ? sync.canonizer.main.activeLineIndex
    : sync.karaoke.activeLineIndex;
  const row1SylIndex = isCanonizer
    ? sync.canonizer.main.activeSyllableIndex
    : sync.karaoke.activeSyllableIndex;
  const row1SylProgress = isCanonizer
    ? sync.canonizer.main.activeSyllableProgress
    : sync.karaoke.activeSyllableProgress;

  const row2CanonLine =
    isCanonizer && !sync.canonizer.inUnison
      ? sync.canonizer.other.activeLine
      : null;
  const row2CanonIndex = row2CanonLine
    ? sync.canonizer.other.activeLineIndex
    : -1;

  const [exitingLine, setExitingLine] = useState<ExitingLineState | null>(null);
  const prevActiveRef = useRef<ActiveLineSnapshot | null>(null);
  const transitionIdRef = useRef(0);
  const exitTimerRef = useRef<number | null>(null);
  const laneResetKey = `${visible ? 1 : 0}:${sync.mode}:${singleVoiceCount}:${lyricsData ? (lyricsData.trackId ?? lyricsData.title ?? lyricsData.lines.length) : "none"}`;

  const otherExit = useLaneExitTransition(
    visible && isCanonizer,
    laneResetKey,
    row2CanonLine,
    row2CanonIndex,
    useRomanized,
    transitionIdRef,
  );
  const goldExit = useLaneExitTransition(
    visible && isMultiCanonizer,
    laneResetKey,
    sync.canonizer.gold.activeLine,
    sync.canonizer.gold.activeLineIndex,
    useRomanized,
    transitionIdRef,
  );
  const pinkExit = useLaneExitTransition(
    visible && isQuadCanonizer,
    laneResetKey,
    sync.canonizer.pink.activeLine,
    sync.canonizer.pink.activeLineIndex,
    useRomanized,
    transitionIdRef,
  );
  const violetExit = useLaneExitTransition(
    visible && isExtendedCanonizer,
    laneResetKey,
    sync.canonizer.violet.activeLine,
    sync.canonizer.violet.activeLineIndex,
    useRomanized,
    transitionIdRef,
  );
  const redExit = useLaneExitTransition(
    visible && hasRedVoice,
    laneResetKey,
    sync.canonizer.red.activeLine,
    sync.canonizer.red.activeLineIndex,
    useRomanized,
    transitionIdRef,
  );
  const limeExit = useLaneExitTransition(
    visible && hasLimeVoice,
    laneResetKey,
    sync.canonizer.lime.activeLine,
    sync.canonizer.lime.activeLineIndex,
    useRomanized,
    transitionIdRef,
  );
  const aquaExit = useLaneExitTransition(
    visible && hasAquaVoice,
    laneResetKey,
    sync.canonizer.aqua.activeLine,
    sync.canonizer.aqua.activeLineIndex,
    useRomanized,
    transitionIdRef,
  );

  // Clear pending Row 1 exit tweens immediately when karaoke hides or track/mode changes.
  useEffect(() => {
    prevActiveRef.current = null;
    setExitingLine(null);
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
  }, [visible, lyricsData, sync.mode, singleVoiceCount]);

  // Capture finished Row 1 lines so they tween smoothly upward out past the top border.
  useEffect(() => {
    if (!visible) {
      return;
    }
    const nextIndex = row1Line ? row1Index : -1;
    const prev = prevActiveRef.current;

    if (prev && prev.index !== nextIndex) {
      const exitKey = ++transitionIdRef.current;
      setExitingLine({ text: prev.text, key: exitKey });
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current);
      }
      exitTimerRef.current = window.setTimeout(() => {
        setExitingLine((current) => (current?.key === exitKey ? null : current));
        exitTimerRef.current = null;
      }, EXIT_ANIMATION_FALLBACK_MS);
    }

    prevActiveRef.current = row1Line
      ? {
          index: row1Index,
          text: getDisplayLineText(row1Line, useRomanized),
        }
      : null;
  }, [visible, row1Line, row1Index, useRomanized]);

  useEffect(() => {
    return () => {
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current);
        exitTimerRef.current = null;
      }
    };
  }, []);

  if (!visible) {
    return null;
  }

  const renderBackgroundVocals = (
    line: LyricsLine,
    bgStates: readonly LyricsBackgroundSyncState[],
    variant: "jukebox" | "canon",
  ) => {
    const bgList = line.backgroundVocals;
    if (!bgList || bgList.length === 0) {
      return null;
    }
    if (variant === "canon") {
      return (
        <span className="lyrics-karaoke-lane-bg">
          {"("}
          {bgList.map((bg, idx) => {
            const bgState = bgStates[idx];
            return (
              <span
                key={idx}
                className={`lyrics-karaoke-bg-phrase${bgState?.isActive ? " is-bg-active" : ""}`}
              >
                {idx > 0 ? " " : null}
                {renderSyncedLyricsLine(
                  bg,
                  bgState?.activeSyllableIndex ?? -1,
                  bgState?.activeSyllableProgress ?? 0,
                  useRomanized,
                )}
              </span>
            );
          })}
          {")"}
        </span>
      );
    }
    return (
      <div className="lyrics-karaoke-bg">
        {bgList.map((bg, idx) => {
          const bgState = bgStates[idx];
          return (
            <span
              key={idx}
              className={`lyrics-karaoke-bg-phrase${bgState?.isActive ? " is-bg-active" : ""}`}
            >
              {renderSyncedLyricsLine(
                bg,
                bgState?.activeSyllableIndex ?? -1,
                bgState?.activeSyllableProgress ?? 0,
                useRomanized,
              )}
            </span>
          );
        })}
      </div>
    );
  };

  const renderPrimaryLine = () => {
    if (lyricsStatus === "loading") {
      return <span className="lyrics-karaoke-status">{t("lyrics.loading")}</span>;
    }
    if (lyricsStatus === "not_found") {
      return <span className="lyrics-karaoke-status">{t("lyrics.notFound")}</span>;
    }
    if (lyricsStatus === "error") {
      return <span className="lyrics-karaoke-status">{t("lyrics.error")}</span>;
    }
    if (lyricsData?.type === "static") {
      return (
        <span className="lyrics-karaoke-status">{t("lyrics.unsyncedHint")}</span>
      );
    }

    if (isCanonizer) {
      if (row1Line) {
        return (
          <div
            key={`canon-main-${row1Index}`}
            className="lyrics-karaoke-line lyrics-karaoke-lane-line is-lane-active lyrics-voice-main"
          >
            <span className="lyrics-voice-dots" aria-hidden="true">
              <span
                className="lyrics-voice-dot is-main"
                title={t("lyrics.canonMain")}
              />
              {sync.canonizer.inUnison ? (
                <span
                  className="lyrics-voice-dot is-other"
                  title={t("lyrics.canonOther")}
                />
              ) : null}
            </span>
            <span className="lyrics-karaoke-lane-text">
              {renderSyncedLyricsLine(
                row1Line,
                row1SylIndex,
                row1SylProgress,
                useRomanized,
              )}
              {renderBackgroundVocals(
                row1Line,
                sync.canonizer.main.backgroundStates,
                "canon",
              )}
            </span>
          </div>
        );
      }
      if (
        sync.canonizer.main.upcomingLine &&
        sync.canonizer.main.upcomingLineVisible
      ) {
        return (
          <div
            key={`canon-main-${sync.canonizer.main.upcomingLineIndex}`}
            className="lyrics-karaoke-line lyrics-karaoke-lane-line is-lane-preview"
          >
            <span className="lyrics-karaoke-lane-text">
              {getDisplayLineText(
                sync.canonizer.main.upcomingLine,
                useRomanized,
              )}
            </span>
          </div>
        );
      }
      return <div className="lyrics-karaoke-line lyrics-karaoke-idle">&nbsp;</div>;
    }

    if (row1Line) {
      return (
        <div key={`jukebox-${row1Index}`} className="lyrics-karaoke-active-group">
          <div className="lyrics-karaoke-line lyrics-karaoke-active">
            {renderSyncedLyricsLine(
              row1Line,
              row1SylIndex,
              row1SylProgress,
              useRomanized,
            )}
          </div>
          {renderBackgroundVocals(
            row1Line,
            sync.karaoke.backgroundStates,
            "jukebox",
          )}
        </div>
      );
    }
    return <div className="lyrics-karaoke-line lyrics-karaoke-idle">&nbsp;</div>;
  };

  const renderCanonLane = (
    voice: CanonVoiceKey,
    cursor: LyricsVoiceCursor,
    exitCtrl: LaneExitController,
    label: string,
    suppressActive = false,
  ) => {
    const activeLine = suppressActive ? null : cursor.activeLine;
    const hasActive = Boolean(activeLine);
    const hasPreview = Boolean(
      !suppressActive &&
        !activeLine &&
        cursor.upcomingLine &&
        cursor.upcomingLineVisible,
    );

    return (
      <div className={`lyrics-karaoke-next is-visible is-canon-${voice}-lane`}>
        {exitCtrl.exitingLine ? (
          <div
            key={`${voice}-exit-${exitCtrl.exitingLine.key}`}
            className={`lyrics-karaoke-line lyrics-karaoke-exiting is-canonizer-${voice}-exit`}
            aria-hidden="true"
            onAnimationEnd={() =>
              exitCtrl.clearExitingLine(exitCtrl.exitingLine!.key)
            }
          >
            {exitCtrl.exitingLine.text}
          </div>
        ) : null}
        {hasActive && activeLine ? (
          <div
            key={`canon-${voice}-${cursor.activeLineIndex}`}
            className={`lyrics-karaoke-line lyrics-karaoke-lane-line is-lane-active lyrics-karaoke-canon-${voice} lyrics-voice-${voice}`}
          >
            <span className="lyrics-voice-dots" aria-hidden="true">
              <span className={`lyrics-voice-dot is-${voice}`} title={label} />
            </span>
            <span className="lyrics-karaoke-lane-text">
              {renderSyncedLyricsLine(
                activeLine,
                cursor.activeSyllableIndex,
                cursor.activeSyllableProgress,
                useRomanized,
              )}
              {renderBackgroundVocals(
                activeLine,
                cursor.backgroundStates,
                "canon",
              )}
            </span>
          </div>
        ) : hasPreview && cursor.upcomingLine ? (
          <div
            key={`canon-${voice}-${cursor.upcomingLineIndex}`}
            className="lyrics-karaoke-line lyrics-karaoke-lane-line is-lane-preview"
          >
            <span className="lyrics-karaoke-lane-text">
              {getDisplayLineText(cursor.upcomingLine, useRomanized)}
            </span>
          </div>
        ) : (
          "\u00A0"
        )}
      </div>
    );
  };

  const renderSecondaryRow = () => {
    if (isCanonizer) {
      return renderCanonLane(
        "other",
        sync.canonizer.other,
        otherExit,
        t("lyrics.canonOther"),
        sync.canonizer.inUnison,
      );
    }

    const showNextLine = Boolean(
      sync.karaoke.nextLine && sync.karaoke.nextLineVisible,
    );
    const nextLineKey = `${sync.karaoke.nextLineIndex}-${sync.karaoke.isBranchPreview ? "branch" : "linear"}`;
    return (
      <div
        className={`lyrics-karaoke-next${showNextLine ? " is-visible" : ""}${sync.karaoke.isBranchPreview ? " is-branch-preview" : ""}`}
      >
        {showNextLine && sync.karaoke.nextLine ? (
          <div key={nextLineKey} className="lyrics-karaoke-next-line">
            {sync.karaoke.isBranchPreview ? (
              <span
                className="lyrics-branch-badge"
                title={t("lyrics.branchNext")}
                aria-label={t("lyrics.branchNext")}
              >
                ↳
              </span>
            ) : null}
            <span>
              {getDisplayLineText(sync.karaoke.nextLine, useRomanized)}
            </span>
          </div>
        ) : (
          "\u00A0"
        )}
      </div>
    );
  };

  const primaryRowEl = (
    <div className="lyrics-karaoke-current">
      {exitingLine ? (
        <div
          key={`exit-${exitingLine.key}`}
          className={`lyrics-karaoke-line lyrics-karaoke-exiting${isCanonizer ? " is-canonizer-exit" : ""}`}
          aria-hidden="true"
          onAnimationEnd={() => {
            if (exitTimerRef.current !== null) {
              window.clearTimeout(exitTimerRef.current);
              exitTimerRef.current = null;
            }
            setExitingLine((current) =>
              current?.key === exitingLine.key ? null : current,
            );
          }}
        >
          {exitingLine.text}
        </div>
      ) : null}
      {renderPrimaryLine()}
    </div>
  );

  const goldRowEl = isMultiCanonizer
    ? renderCanonLane(
        "gold",
        sync.canonizer.gold,
        goldExit,
        t("lyrics.canonGold"),
      )
    : null;
  const pinkRowEl = isQuadCanonizer
    ? renderCanonLane(
        "pink",
        sync.canonizer.pink,
        pinkExit,
        t("lyrics.canonPink"),
      )
    : null;

  return (
    <div
      id="lyrics-karaoke-bar"
      className={`lyrics-karaoke-bar${isCanonizer ? " is-canonizer-lyrics" : ""}${singleVoiceCount === 3 && isCanonizer ? " is-trio-lyrics" : ""}${isQuadCanonizer ? " is-quad-lyrics" : ""}${isExtendedCanonizer ? " is-octuple-lyrics" : ""}`}
      aria-live="polite"
      onClick={(event) => event.stopPropagation()}
    >
      <div className="lyrics-karaoke-lines">
        {isExtendedCanonizer ? (
          <>
            <div className="lyrics-karaoke-col is-left">
              {primaryRowEl}
              {renderSecondaryRow()}
              {goldRowEl}
              {pinkRowEl}
            </div>
            <div className="lyrics-karaoke-col is-right">
              {renderCanonLane(
                "violet",
                sync.canonizer.violet,
                violetExit,
                t("lyrics.canonViolet"),
              )}
              {hasRedVoice
                ? renderCanonLane(
                    "red",
                    sync.canonizer.red,
                    redExit,
                    t("lyrics.canonRed"),
                  )
                : null}
              {hasLimeVoice
                ? renderCanonLane(
                    "lime",
                    sync.canonizer.lime,
                    limeExit,
                    t("lyrics.canonLime"),
                  )
                : null}
              {hasAquaVoice
                ? renderCanonLane(
                    "aqua",
                    sync.canonizer.aqua,
                    aquaExit,
                    t("lyrics.canonAqua"),
                  )
                : null}
            </div>
          </>
        ) : (
          <>
            {primaryRowEl}
            {renderSecondaryRow()}
            {goldRowEl}
            {pinkRowEl}
          </>
        )}
      </div>
      {lyricsData && lyricsData.type !== "static" ? (
        <div
          className="lyrics-karaoke-offset"
          role="group"
          aria-label={t("lyrics.offset")}
        >
          <button
            type="button"
            className="lyrics-offset-btn"
            aria-label={t("lyrics.offsetDecrease")}
            title={t("lyrics.offsetDecrease")}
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
            title={t("lyrics.offsetIncrease")}
            onClick={() => adjustLyricsOffset(0.1)}
          >
            +0.1s
          </button>
        </div>
      ) : null}
    </div>
  );
}
