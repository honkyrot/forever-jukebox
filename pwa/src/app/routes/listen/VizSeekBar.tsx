import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import type { QuantumBase } from "@forever-jukebox/shared";
import {
  AUTOCANONIZER_GOLD_COLOR,
  AUTOCANONIZER_OTHER_COLOR,
  AUTOCANONIZER_PINK_COLOR,
} from "@forever-jukebox/shared/autocanonizer/AutocanonizerViz";
import type { AutocanonizerSingleVoiceCount } from "@forever-jukebox/shared/autocanonizer/AutocanonizerController";
import { getSectionRuns } from "@forever-jukebox/shared/viz/extraLayouts";
import { formatTime } from "@/shared/utils/format";
import {
  isNonLinearAutocanonizerVisualization,
  isNonLinearVisualization,
} from "./labels";
import type { PlaybackCounters, PlaybackCounterValues } from "./playbackCounters";
import type { PlayMode } from "@forever-jukebox/shared/constants/playback";

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

type PwaVoicePipSpec = {
  id: string;
  color: string;
  useOtherDuration: boolean;
  readSeconds: (values: PlaybackCounterValues) => number | null;
};

export interface PwaVizSeekBarProps {
  playMode: PlayMode;
  activeVizIndex: number;
  activeAutocanonizerVizIndex?: number;
  activeMixEnabled: boolean;
  autocanonizerMixEnabled?: boolean;
  autocanonizerQuadMode?: boolean;
  autocanonizerSingleVoiceCount?: AutocanonizerSingleVoiceCount;
  autocanonizerOtherDurationSec?: number | null;
  beats: readonly QuantumBase[];
  lastBranchPoint: number;
  trackDurationSec: number;
  counters: PlaybackCounters;
  onSeekBeat: (index: number) => void;
}

/**
 * Interactive linear timeline seek bar rendered inline inside `.viz-info` for
 * non-linear Jukebox and Autocanonizer visualizations in the PWA listen view.
 * Subscribes directly to `counters` so beat-rate progress updates mutate DOM
 * nodes without re-rendering React.
 */
export function VizSeekBar({
  playMode,
  activeVizIndex,
  activeAutocanonizerVizIndex = 0,
  activeMixEnabled,
  autocanonizerMixEnabled = false,
  autocanonizerQuadMode = false,
  autocanonizerSingleVoiceCount = 2,
  autocanonizerOtherDurationSec = null,
  beats,
  lastBranchPoint,
  trackDurationSec,
  counters,
  onSeekBeat,
}: PwaVizSeekBarProps) {
  const isCanonizer = playMode === "autocanonizer";
  const visible =
    ((playMode === "jukebox" &&
      !activeMixEnabled &&
      isNonLinearVisualization(activeVizIndex)) ||
      (isCanonizer &&
        isNonLinearAutocanonizerVisualization(activeAutocanonizerVizIndex))) &&
    beats.length > 0;

  const voicePips = useMemo<PwaVoicePipSpec[]>(() => {
    if (!isCanonizer) {
      return [];
    }
    if (autocanonizerMixEnabled) {
      if (!autocanonizerQuadMode) {
        return [
          {
            id: "other",
            color: AUTOCANONIZER_OTHER_COLOR,
            useOtherDuration: true,
            readSeconds: (v) => v.autocanonizerOtherSeconds,
          },
        ];
      }
      return [
        {
          id: "other",
          color: AUTOCANONIZER_OTHER_COLOR,
          useOtherDuration: false,
          readSeconds: (v) => v.autocanonizerOtherSeconds,
        },
        {
          id: "pink",
          color: AUTOCANONIZER_PINK_COLOR,
          useOtherDuration: true,
          readSeconds: (v) => v.autocanonizerPinkSeconds,
        },
        {
          id: "gold",
          color: AUTOCANONIZER_GOLD_COLOR,
          useOtherDuration: true,
          readSeconds: (v) => v.autocanonizerGoldSeconds,
        },
      ];
    }
    const list: PwaVoicePipSpec[] = [
      {
        id: "other",
        color: AUTOCANONIZER_OTHER_COLOR,
        useOtherDuration: false,
        readSeconds: (v) => v.autocanonizerOtherSeconds,
      },
    ];
    if (autocanonizerSingleVoiceCount >= 3) {
      list.push({
        id: "gold",
        color: AUTOCANONIZER_GOLD_COLOR,
        useOtherDuration: false,
        readSeconds: (v) => v.autocanonizerGoldSeconds,
      });
    }
    if (autocanonizerSingleVoiceCount >= 4) {
      list.push({
        id: "pink",
        color: AUTOCANONIZER_PINK_COLOR,
        useOtherDuration: false,
        readSeconds: (v) => v.autocanonizerPinkSeconds,
      });
    }
    return list;
  }, [
    isCanonizer,
    autocanonizerMixEnabled,
    autocanonizerQuadMode,
    autocanonizerSingleVoiceCount,
  ]);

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
    if (Number.isFinite(trackDurationSec) && trackDurationSec > 0) {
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
        beatIndex !== null && beatIndex >= 0 && count > 0
          ? clamp(beatIndex, 0, count - 1)
          : null;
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
        currentTimeRef.current.textContent = formatTime(sec);
      }
    },
    [beats],
  );

  const applyVoicePips = useCallback(
    (values: PlaybackCounterValues) => {
      if (!isCanonizer || voicePips.length === 0) {
        return;
      }
      const hasStarted = values.autocanonizerBeatIndex >= 0;
      for (let i = 0; i < voicePips.length; i += 1) {
        const pip = voicePips[i];
        const el = voicePipRefs.current[i];
        if (!el) continue;
        const sec = pip.readSeconds(values);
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
    const sync = (values: PlaybackCounterValues) => {
      if (isCanonizer) {
        applyVisualPosition(
          values.autocanonizerBeatIndex >= 0
            ? values.autocanonizerBeatIndex
            : null,
          values.autocanonizerMainSeconds,
        );
        applyVoicePips(values);
        return;
      }
      applyVisualPosition(
        values.jukeboxBeatIndex >= 0 ? values.jukeboxBeatIndex : null,
        values.jukeboxCurrentSeconds,
      );
    };
    sync(counters.get());

    return counters.subscribe((values) => {
      if (scrubRef.current !== null) {
        return;
      }
      sync(values);
    });
  }, [visible, isCanonizer, counters, applyVisualPosition, applyVoicePips]);

  if (!visible) {
    return null;
  }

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
    tip.textContent = `${formatTime(sec)} · #${beatIndex + 1}`;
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
    onSeekBeat(targetBeat);
  };

  const handlePointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    if (scrubRef.current?.pointerId !== event.pointerId) {
      return;
    }
    scrubRef.current = null;
    updatePreviewTooltip(0, false);
    const current = counters.get();
    if (isCanonizer) {
      applyVisualPosition(
        current.autocanonizerBeatIndex >= 0
          ? current.autocanonizerBeatIndex
          : null,
        current.autocanonizerMainSeconds,
      );
      return;
    }
    applyVisualPosition(
      current.jukeboxBeatIndex >= 0 ? current.jukeboxBeatIndex : null,
      current.jukeboxCurrentSeconds,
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
    onSeekBeat(beatIndex);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const maxBeat = Math.max(0, beats.length - 1);
    const currentBeat = Math.max(
      0,
      isCanonizer
        ? counters.get().autocanonizerBeatIndex
        : counters.get().jukeboxBeatIndex,
    );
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
      onSeekBeat(nextBeat);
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
        {formatTime(totalDurationSec)}
      </span>
    </div>
  );
}
