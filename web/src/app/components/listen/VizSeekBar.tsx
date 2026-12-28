import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import {
  AUTOCANONIZER_AQUA_COLOR,
  AUTOCANONIZER_GOLD_COLOR,
  AUTOCANONIZER_LIME_COLOR,
  AUTOCANONIZER_OTHER_COLOR,
  AUTOCANONIZER_PINK_COLOR,
  AUTOCANONIZER_RED_COLOR,
  AUTOCANONIZER_VIOLET_COLOR,
} from "@forever-jukebox/shared/autocanonizer/AutocanonizerViz";
import { getSectionRuns } from "@forever-jukebox/shared/viz/extraLayouts";
import {
  isNonLinearAutocanonizerVisualization,
  isNonLinearVisualization,
} from "../../constants";
import { formatCursorTime } from "../../format";
import {
  handleAutocanonizerBeatSelect,
  handleBeatSelect,
} from "../../playback-ui";
import { useAppStore, type AppStoreState } from "../../store";

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

type VoicePipSpec = {
  id: string;
  color: string;
  useOtherDuration: boolean;
  readSeconds: (state: AppStoreState) => number | null;
};

/**
 * Interactive linear timeline seek bar shown inline inside `.viz-info` whenever
 * a non-linear Jukebox or Autocanonizer visualization is active. Uses transient
 * store subscriptions so beat-rate progress updates mutate the DOM without
 * re-rendering React.
 */
export function VizSeekBar() {
  const playMode = useAppStore((s) => s.playMode);
  const activeVizIndex = useAppStore((s) => s.activeVizIndex);
  const activeAutocanonizerVizIndex = useAppStore(
    (s) => s.activeAutocanonizerVizIndex,
  );
  const multiTrackEnabled = useAppStore((s) => s.multiTrackEnabled);
  const autocanonizerMixEnabled = useAppStore((s) => s.autocanonizerMixEnabled);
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
  const vizData = useAppStore((s) => s.vizData);
  const trackDurationSec = useAppStore((s) => s.trackDurationSec);

  const beats = useMemo(() => vizData?.beats ?? [], [vizData]);
  const lastBranchPoint = vizData?.lastBranchPoint ?? -1;
  const isCanonizer = playMode === "autocanonizer";
  const visible =
    ((playMode === "jukebox" &&
      !multiTrackEnabled &&
      isNonLinearVisualization(activeVizIndex)) ||
      (isCanonizer &&
        isNonLinearAutocanonizerVisualization(activeAutocanonizerVizIndex))) &&
    beats.length > 0;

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

  const voicePips = useMemo<VoicePipSpec[]>(() => {
    if (!isCanonizer) {
      return [];
    }
    if (autocanonizerMixEnabled) {
      if (dualVoiceCount === 2) {
        return [
          {
            id: "other",
            color: AUTOCANONIZER_OTHER_COLOR,
            useOtherDuration: true,
            readSeconds: (s) => s.autocanonizerOtherSeconds,
          },
        ];
      }
      const list: VoicePipSpec[] = [
        {
          id: "other",
          color: AUTOCANONIZER_OTHER_COLOR,
          useOtherDuration: false,
          readSeconds: (s) => s.autocanonizerOtherSeconds,
        },
        {
          id: "pink",
          color: AUTOCANONIZER_PINK_COLOR,
          useOtherDuration: true,
          readSeconds: (s) => s.autocanonizerPinkSeconds,
        },
        {
          id: "gold",
          color: AUTOCANONIZER_GOLD_COLOR,
          useOtherDuration: true,
          readSeconds: (s) => s.autocanonizerGoldSeconds,
        },
      ];
      if (dualVoiceCount === 8) {
        list.push(
          {
            id: "violet",
            color: AUTOCANONIZER_VIOLET_COLOR,
            useOtherDuration: false,
            readSeconds: (s) => s.autocanonizerVioletSeconds,
          },
          {
            id: "aqua",
            color: AUTOCANONIZER_AQUA_COLOR,
            useOtherDuration: false,
            readSeconds: (s) => s.autocanonizerAquaSeconds,
          },
          {
            id: "red",
            color: AUTOCANONIZER_RED_COLOR,
            useOtherDuration: true,
            readSeconds: (s) => s.autocanonizerRedSeconds,
          },
          {
            id: "lime",
            color: AUTOCANONIZER_LIME_COLOR,
            useOtherDuration: true,
            readSeconds: (s) => s.autocanonizerLimeSeconds,
          },
        );
      }
      return list;
    }

    const list: VoicePipSpec[] = [
      {
        id: "other",
        color: AUTOCANONIZER_OTHER_COLOR,
        useOtherDuration: false,
        readSeconds: (s) => s.autocanonizerOtherSeconds,
      },
    ];
    if (singleVoiceCount >= 3) {
      list.push({
        id: "gold",
        color: AUTOCANONIZER_GOLD_COLOR,
        useOtherDuration: false,
        readSeconds: (s) => s.autocanonizerGoldSeconds,
      });
    }
    if (singleVoiceCount >= 4) {
      list.push({
        id: "pink",
        color: AUTOCANONIZER_PINK_COLOR,
        useOtherDuration: false,
        readSeconds: (s) => s.autocanonizerPinkSeconds,
      });
    }
    if (singleVoiceCount >= 5) {
      list.push({
        id: "violet",
        color: AUTOCANONIZER_VIOLET_COLOR,
        useOtherDuration: false,
        readSeconds: (s) => s.autocanonizerVioletSeconds,
      });
    }
    if (singleVoiceCount >= 6) {
      list.push({
        id: "red",
        color: AUTOCANONIZER_RED_COLOR,
        useOtherDuration: false,
        readSeconds: (s) => s.autocanonizerRedSeconds,
      });
    }
    if (singleVoiceCount >= 7) {
      list.push({
        id: "lime",
        color: AUTOCANONIZER_LIME_COLOR,
        useOtherDuration: false,
        readSeconds: (s) => s.autocanonizerLimeSeconds,
      });
    }
    if (singleVoiceCount >= 8) {
      list.push({
        id: "aqua",
        color: AUTOCANONIZER_AQUA_COLOR,
        useOtherDuration: false,
        readSeconds: (s) => s.autocanonizerAquaSeconds,
      });
    }
    return list;
  }, [isCanonizer, autocanonizerMixEnabled, dualVoiceCount, singleVoiceCount]);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const sliderRef = useRef<HTMLDivElement | null>(null);
  const fillRef = useRef<HTMLSpanElement | null>(null);
  const thumbRef = useRef<HTMLSpanElement | null>(null);
  const currentTimeRef = useRef<HTMLSpanElement | null>(null);
  const tooltipRef = useRef<HTMLSpanElement | null>(null);
  const voicePipRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const scrubRef = useRef<{ pointerId: number; beatIndex: number } | null>(null);
  const suppressClickRef = useRef(false);

  const totalDurationSec = useMemo(() => {
    if (typeof trackDurationSec === "number" && trackDurationSec > 0) {
      return trackDurationSec;
    }
    const lastBeat = beats[beats.length - 1];
    return lastBeat ? lastBeat.start + lastBeat.duration : 0;
  }, [trackDurationSec, beats]);

  const otherDurationSec =
    typeof autocanonizerOtherDurationSec === "number" &&
    autocanonizerOtherDurationSec > 0
      ? autocanonizerOtherDurationSec
      : totalDurationSec;

  const sectionSegments = useMemo(() => {
    if (beats.length === 0) {
      return [];
    }
    const runs = getSectionRuns(beats);
    if (runs.length <= 1) {
      return [];
    }
    return runs.map((run, idx) => ({
      key: idx,
      leftPct: (run.start / beats.length) * 100,
      widthPct: ((run.end - run.start + 1) / beats.length) * 100,
      isAlt: idx % 2 === 1,
    }));
  }, [beats]);

  const branchPointPct = useMemo(() => {
    if (
      isCanonizer ||
      beats.length <= 1 ||
      lastBranchPoint < 0 ||
      lastBranchPoint >= beats.length
    ) {
      return null;
    }
    return (lastBranchPoint / (beats.length - 1)) * 100;
  }, [isCanonizer, beats.length, lastBranchPoint]);

  const applyVisualPosition = useCallback(
    (beatIndex: number | null, fallbackSeconds: number) => {
      const count = beats.length;
      const clampedBeat =
        beatIndex !== null && count > 0 ? clamp(beatIndex, 0, count - 1) : null;
      const pct =
        clampedBeat !== null && count > 1
          ? (clampedBeat / (count - 1)) * 100
          : clampedBeat === 0 && count === 1
            ? 100
            : 0;

      if (fillRef.current) {
        fillRef.current.style.width = `${pct.toFixed(3)}%`;
      }
      if (thumbRef.current) {
        thumbRef.current.style.left = `${pct.toFixed(3)}%`;
      }
      if (sliderRef.current) {
        sliderRef.current.setAttribute(
          "aria-valuenow",
          String(clampedBeat !== null ? clampedBeat + 1 : 0),
        );
      }
      if (currentTimeRef.current) {
        const sec =
          clampedBeat !== null && beats[clampedBeat]
            ? beats[clampedBeat].start
            : fallbackSeconds;
        currentTimeRef.current.textContent = formatCursorTime(sec);
      }
    },
    [beats],
  );

  const applyVoicePips = useCallback(
    (state: AppStoreState) => {
      if (!isCanonizer || voicePips.length === 0) {
        return;
      }
      const hasStarted = state.lastBeatIndex !== null;
      for (let i = 0; i < voicePips.length; i += 1) {
        const pip = voicePips[i];
        const el = voicePipRefs.current[i];
        if (!el) continue;
        const sec = pip.readSeconds(state);
        const dur = pip.useOtherDuration ? otherDurationSec : totalDurationSec;
        if (!hasStarted || sec === null || dur <= 0) {
          el.style.opacity = "0";
          continue;
        }
        const pct = clamp((sec / dur) * 100, 0, 100);
        el.style.left = `${pct.toFixed(3)}%`;
        el.style.opacity = "1";
      }
    },
    [isCanonizer, voicePips, totalDurationSec, otherDurationSec],
  );

  useLayoutEffect(() => {
    if (!visible) {
      return;
    }
    const seed = useAppStore.getState();
    applyVisualPosition(
      seed.lastBeatIndex,
      isCanonizer ? seed.autocanonizerMainSeconds : seed.jukeboxCurrentSeconds,
    );
    applyVoicePips(seed);

    return useAppStore.subscribe((state, prev) => {
      if (scrubRef.current !== null) {
        return;
      }
      if (isCanonizer) {
        if (
          state.lastBeatIndex !== prev.lastBeatIndex ||
          state.autocanonizerMainSeconds !== prev.autocanonizerMainSeconds
        ) {
          applyVisualPosition(state.lastBeatIndex, state.autocanonizerMainSeconds);
        }
        if (
          state.lastBeatIndex !== prev.lastBeatIndex ||
          state.autocanonizerOtherSeconds !== prev.autocanonizerOtherSeconds ||
          state.autocanonizerGoldSeconds !== prev.autocanonizerGoldSeconds ||
          state.autocanonizerPinkSeconds !== prev.autocanonizerPinkSeconds ||
          state.autocanonizerVioletSeconds !== prev.autocanonizerVioletSeconds ||
          state.autocanonizerRedSeconds !== prev.autocanonizerRedSeconds ||
          state.autocanonizerLimeSeconds !== prev.autocanonizerLimeSeconds ||
          state.autocanonizerAquaSeconds !== prev.autocanonizerAquaSeconds
        ) {
          applyVoicePips(state);
        }
        return;
      }
      if (
        state.lastBeatIndex !== prev.lastBeatIndex ||
        state.jukeboxCurrentSeconds !== prev.jukeboxCurrentSeconds
      ) {
        applyVisualPosition(state.lastBeatIndex, state.jukeboxCurrentSeconds);
      }
    });
  }, [visible, isCanonizer, applyVisualPosition, applyVoicePips]);

  if (!visible) {
    return null;
  }

  const commitBeatSeek = (beatIndex: number) => {
    if (isCanonizer) {
      handleAutocanonizerBeatSelect(beatIndex);
    } else {
      handleBeatSelect(beatIndex);
    }
  };

  const resolveBeatFromClientX = (clientX: number): number => {
    const track = trackRef.current;
    if (!track || beats.length <= 1 || !Number.isFinite(clientX)) {
      return 0;
    }
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) {
      return 0;
    }
    const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
    return Math.round(ratio * (beats.length - 1));
  };

  const updatePreviewTooltip = (beatIndex: number, show: boolean) => {
    const tip = tooltipRef.current;
    if (!tip) {
      return;
    }
    if (!show) {
      tip.classList.remove("is-visible");
      return;
    }
    const pct =
      beats.length > 1 ? (beatIndex / (beats.length - 1)) * 100 : 0;
    const sec = beats[beatIndex]?.start ?? 0;
    tip.textContent = `${formatCursorTime(sec)} · #${beatIndex + 1}`;
    tip.style.left = `${clamp(pct, 4, 96).toFixed(2)}%`;
    tip.classList.add("is-visible");
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === "mouse") {
      return;
    }
    const beatIndex = resolveBeatFromClientX(event.clientX);
    scrubRef.current = { pointerId: event.pointerId, beatIndex };
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignore synthetic pointer events without active pointer ids.
    }
    applyVisualPosition(beatIndex, beats[beatIndex]?.start ?? 0);
    updatePreviewTooltip(beatIndex, true);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const beatIndex = resolveBeatFromClientX(event.clientX);
    if (scrubRef.current?.pointerId === event.pointerId) {
      scrubRef.current.beatIndex = beatIndex;
      applyVisualPosition(beatIndex, beats[beatIndex]?.start ?? 0);
      updatePreviewTooltip(beatIndex, true);
      return;
    }
    updatePreviewTooltip(beatIndex, true);
  };

  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (scrubRef.current?.pointerId !== event.pointerId) {
      return;
    }
    const targetBeat = resolveBeatFromClientX(event.clientX);
    scrubRef.current = null;
    suppressClickRef.current = true;
    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    } catch {
      // Ignore synthetic pointer events.
    }
    updatePreviewTooltip(targetBeat, false);
    applyVisualPosition(targetBeat, beats[targetBeat]?.start ?? 0);
    commitBeatSeek(targetBeat);
  };

  const handlePointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    if (scrubRef.current?.pointerId !== event.pointerId) {
      return;
    }
    scrubRef.current = null;
    updatePreviewTooltip(0, false);
    const current = useAppStore.getState();
    applyVisualPosition(
      current.lastBeatIndex,
      isCanonizer
        ? current.autocanonizerMainSeconds
        : current.jukeboxCurrentSeconds,
    );
  };

  const handlePointerLeave = () => {
    if (scrubRef.current === null) {
      updatePreviewTooltip(0, false);
    }
  };

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    const beatIndex = resolveBeatFromClientX(event.clientX);
    applyVisualPosition(beatIndex, beats[beatIndex]?.start ?? 0);
    commitBeatSeek(beatIndex);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const maxBeat = Math.max(0, beats.length - 1);
    const currentBeat = useAppStore.getState().lastBeatIndex ?? 0;
    const step = event.shiftKey ? 8 : 1;
    let nextBeat: number | null = null;

    if (event.key === "ArrowRight") {
      nextBeat = clamp(currentBeat + step, 0, maxBeat);
    } else if (event.key === "ArrowLeft") {
      nextBeat = clamp(currentBeat - step, 0, maxBeat);
    } else if (event.key === "PageUp") {
      nextBeat = clamp(currentBeat + 16, 0, maxBeat);
    } else if (event.key === "PageDown") {
      nextBeat = clamp(currentBeat - 16, 0, maxBeat);
    } else if (event.key === "Home") {
      nextBeat = 0;
    } else if (event.key === "End") {
      nextBeat = maxBeat;
    }

    if (nextBeat !== null) {
      event.preventDefault();
      event.stopPropagation();
      applyVisualPosition(nextBeat, beats[nextBeat]?.start ?? 0);
      commitBeatSeek(nextBeat);
    }
  };

  return (
    <div id="viz-seek-bar" className="viz-seek-bar">
      <span id="viz-seek-current" className="viz-seek-time" ref={currentTimeRef}>
        0:00
      </span>
      <div
        id="viz-seek-slider"
        ref={(node) => {
          sliderRef.current = node;
          trackRef.current = node;
        }}
        className="viz-seek-track"
        role="slider"
        tabIndex={0}
        aria-label="Timeline seek"
        aria-valuemin={1}
        aria-valuemax={Math.max(1, beats.length)}
        aria-valuenow={1}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onPointerLeave={handlePointerLeave}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
      >
        <div className="viz-seek-rail" aria-hidden="true">
          {sectionSegments.map((seg) => (
            <span
              key={seg.key}
              className={
                seg.isAlt ? "viz-seek-section is-alt" : "viz-seek-section"
              }
              style={{
                left: `${seg.leftPct.toFixed(3)}%`,
                width: `${seg.widthPct.toFixed(3)}%`,
              }}
            />
          ))}
          <span
            id="viz-seek-fill"
            ref={fillRef}
            className="viz-seek-fill"
          />
          {voicePips.map((pip, idx) => (
            <span
              key={pip.id}
              ref={(node) => {
                voicePipRefs.current[idx] = node;
              }}
              className="viz-seek-voice-pip"
              data-voice={pip.id}
              style={{ backgroundColor: pip.color, opacity: 0 }}
            />
          ))}
          {branchPointPct !== null ? (
            <span
              id="viz-seek-branch-point"
              className="viz-seek-branch-point"
              title="Last branch point"
              style={{ left: `${branchPointPct.toFixed(3)}%` }}
            />
          ) : null}
        </div>
        <span
          id="viz-seek-thumb"
          ref={thumbRef}
          className="viz-seek-thumb"
          aria-hidden="true"
        />
        <span
          id="viz-seek-tooltip"
          ref={tooltipRef}
          className="viz-seek-tooltip"
          aria-hidden="true"
        />
      </div>
      <span id="viz-seek-total" className="viz-seek-time">
        {formatCursorTime(totalDurationSec)}
      </span>
    </div>
  );
}
