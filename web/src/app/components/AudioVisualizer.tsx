import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AudioVisualizerPlacement } from "../audio-visualizer-settings";
import { getAppContext } from "../runtime";
import { useAppStore } from "../store";

const MIN_FREQ_HZ = 30;
const MAX_FREQ_HZ = 16000;
const BAR_ALPHA = 0.28;
// Fraction of the side gutter the loudest bar may fill.
const MAX_LENGTH_FRACTION = 0.95;
// Gutters narrower than this (CSS px) hand off to the inline #jukebox-viz fallback
// instead of squeezing bars into tiny slivers along the screen edges.
export const MIN_GUTTER_PX = 120;
// Max fraction of container/viewport width each stereo channel may occupy when
// rendering inline inside #jukebox-viz or in forced background mode on narrow screens.
export const FALLBACK_MAX_WIDTH_FRACTION = 0.35;

/** Resolved render target for the background audio visualizer on the current frame. */
export interface VisualizerLayout {
  mode: "gutters" | "inline";
  leftGutter: number;
  rightGutter: number;
}

/**
 * Decides whether the visualizer draws in the page background or inside
 * `#jukebox-viz`, along with the per-side CSS-pixel bar reach in background mode.
 * - `"inline"`: always draws inside `#jukebox-viz`.
 * - `"background"`: always draws in the page background; when side gutters drop
 *   below `MIN_GUTTER_PX`, uses a viewport-based reach so bars remain full-size
 *   behind the page instead of shrinking into edge slivers.
 * - `"auto"`: draws in the side gutters when at least one side meets
 *   `MIN_GUTTER_PX`, otherwise falls back inside `#jukebox-viz` (also in fullscreen).
 */
export function resolveVisualizerLayout(
  viewportWidth: number,
  appRect: { left: number; right: number } | null,
  isVizFullscreen = false,
  placement: AudioVisualizerPlacement = "auto",
): VisualizerLayout {
  if (placement === "inline") {
    return { mode: "inline", leftGutter: 0, rightGutter: 0 };
  }
  const rawLeft = appRect ? Math.max(0, appRect.left) : 0;
  const rawRight = appRect ? Math.max(0, viewportWidth - appRect.right) : 0;
  if (placement === "background") {
    const fallbackReach = Math.max(0, viewportWidth * FALLBACK_MAX_WIDTH_FRACTION);
    return {
      mode: "gutters",
      leftGutter: rawLeft >= MIN_GUTTER_PX ? rawLeft : fallbackReach,
      rightGutter: rawRight >= MIN_GUTTER_PX ? rawRight : fallbackReach,
    };
  }
  if (isVizFullscreen || !appRect) {
    return { mode: "inline", leftGutter: 0, rightGutter: 0 };
  }
  if (rawLeft >= MIN_GUTTER_PX || rawRight >= MIN_GUTTER_PX) {
    return {
      mode: "gutters",
      leftGutter: rawLeft >= MIN_GUTTER_PX ? rawLeft : 0,
      rightGutter: rawRight >= MIN_GUTTER_PX ? rawRight : 0,
    };
  }
  return { mode: "inline", leftGutter: 0, rightGutter: 0 };
}

/**
 * Builds the inclusive FFT bin range for each bar between MIN_FREQ_HZ and
 * MAX_FREQ_HZ. `freqScale` blends continuously from 0 (linear Hz spacing)
 * to 1 (logarithmic spacing, giving bass and treble comparable visual weight).
 */
export function buildBarBinRanges(
  barCount: number,
  binCount: number,
  sampleRate: number,
  freqScale = 1,
): Array<[number, number]> {
  const nyquist = sampleRate / 2;
  const maxFreq = Math.min(MAX_FREQ_HZ, nyquist);
  const ratio = maxFreq / MIN_FREQ_HZ;
  const t = Math.min(1, Math.max(0, freqScale));
  const ranges: Array<[number, number]> = [];
  let prevEnd = -1;
  for (let i = 0; i < barCount; i += 1) {
    const fraction = (i + 1) / barCount;
    const linearFreq = MIN_FREQ_HZ + (maxFreq - MIN_FREQ_HZ) * fraction;
    const logFreq = MIN_FREQ_HZ * Math.pow(ratio, fraction);
    const hiFreq = linearFreq + (logFreq - linearFreq) * t;
    const hiBin = Math.min(
      binCount - 1,
      Math.max(0, Math.round((hiFreq / nyquist) * binCount)),
    );
    // Never reuse bins from the previous bar so each bar has its own data.
    const start = Math.min(binCount - 1, prevEnd + 1);
    const end = Math.max(start, hiBin);
    ranges.push([start, end]);
    prevEnd = end;
  }
  return ranges;
}

/** Converts a #rrggbb color to an rgba() string with the given alpha. */
function hexToRgba(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/**
 * Fixed full-viewport canvas rendered behind the page that draws live
 * frequency bars in the empty side gutters: the left audio channel on the
 * left side and the right channel on the right side, with bass at the bottom.
 * When the viewport is too narrow for side gutters (vertical monitors, phones,
 * narrow windows) or the viz panel is fullscreen, falls back to an inline
 * canvas behind the jukebox visualization inside `#jukebox-viz`.
 * Renders nothing unless enabled in the Visuals settings.
 */
export function AudioVisualizer() {
  const enabled = useAppStore((s) => s.audioVisualizerEnabled);
  const settings = useAppStore((s) => s.audioVisualizerSettings);
  // Bar count and frequency scale change the bin mapping, so they restart the loop.
  const { bars: barCount, freqScale } = settings;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const inlineCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [vizHost, setVizHost] = useState<HTMLElement | null>(null);
  // Live look-and-feel options read each frame so changes apply without
  // restarting the render loop.
  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  // Capture #jukebox-viz after commit so we can portal the inline fallback canvas into it.
  useEffect(() => {
    if (!enabled) {
      setVizHost(null);
      return;
    }
    setVizHost(document.getElementById("jukebox-viz"));
  }, [enabled]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!enabled || !canvas) {
      return undefined;
    }
    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) {
      return undefined;
    }
    let raf = 0;
    let analysers: { left: AnalyserNode; right: AnalyserNode } | null = null;
    let leftData: Uint8Array<ArrayBuffer> | null = null;
    let rightData: Uint8Array<ArrayBuffer> | null = null;
    let ranges: Array<[number, number]> = [];
    // Smoothed bar levels (0..1) with fast attack and slow release.
    const leftLevels = new Array<number>(barCount).fill(0);
    const rightLevels = new Array<number>(barCount).fill(0);

    /** Matches the full-viewport canvas backing store to the viewport at device pixel ratio. */
    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
      canvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
    };
    resize();
    window.addEventListener("resize", resize);

    /** Connects to the player's analysis tap the first time it is available. */
    const ensureAnalysers = () => {
      if (analysers) {
        return;
      }
      try {
        const player = getAppContext().player;
        analysers = player.getStereoAnalysers();
        if (analysers) {
          const bins = analysers.left.frequencyBinCount;
          leftData = new Uint8Array(bins);
          rightData = new Uint8Array(bins);
          ranges = buildBarBinRanges(
            barCount,
            bins,
            player.getContext().sampleRate,
            freqScale,
          );
        }
      } catch {
        analysers = null;
      }
    };

    /** Reads one channel and updates its smoothed per-bar levels. */
    const updateLevels = (
      analyser: AnalyserNode,
      data: Uint8Array<ArrayBuffer>,
      levels: number[],
    ) => {
      if (analyser.smoothingTimeConstant !== settingsRef.current.smoothing) {
        analyser.smoothingTimeConstant = settingsRef.current.smoothing;
      }
      analyser.getByteFrequencyData(data);
      for (let i = 0; i < levels.length; i += 1) {
        const [start, end] = ranges[i];
        let peak = 0;
        for (let b = start; b <= end; b += 1) {
          peak = Math.max(peak, data[b]);
        }
        const target = peak / 255;
        levels[i] =
          target > levels[i]
            ? target
            : Math.max(target, levels[i] - 0.025);
      }
    };

    /**
     * Draws one channel as horizontal bars stacked vertically (bass at the
     * bottom, treble at the top). Bars grow inward from `edgeX` up to `maxReach`.
     */
    const drawChannel = (
      ctx: CanvasRenderingContext2D,
      levels: number[],
      edgeX: number,
      maxReach: number,
      growRight: boolean,
      height: number,
    ) => {
      const slot = height / levels.length;
      const barHeight = Math.max(1, slot * 0.7);
      const { colorMode, flatColor, amplitude, amplitudeCurve } =
        settingsRef.current;
      if (colorMode === "flat") {
        ctx.fillStyle = hexToRgba(flatColor, BAR_ALPHA);
      }
      for (let i = 0; i < levels.length; i += 1) {
        // Power curve shapes dynamic range (x^y) before linear amplitude scaling.
        const len = Math.min(
          maxReach,
          Math.pow(levels[i], amplitudeCurve) *
            maxReach *
            MAX_LENGTH_FRACTION *
            amplitude,
        );
        if (len < 1) {
          continue;
        }
        const idx = levels.length - 1 - i;
        const y = idx * slot + (slot - barHeight) / 2;
        if (colorMode === "rainbow") {
          // Hue sweeps from warm (bass) to cool (treble).
          const hue = 10 + (i / Math.max(1, levels.length - 1)) * 230;
          ctx.fillStyle = `hsla(${hue}, 80%, 60%, ${BAR_ALPHA})`;
        }
        ctx.fillRect(growRight ? edgeX : edgeX - len, y, len, barHeight);
      }
    };

    // Track whether the inline fallback canvas has painted pixels so wide-screen
    // gutter mode avoids touching it on every frame.
    let inlineDirty = false;

    /** Clears the inline fallback canvas if it currently holds painted bars. */
    const clearInlineCanvas = () => {
      if (!inlineDirty) {
        return;
      }
      const inlineCanvas = inlineCanvasRef.current;
      if (!inlineCanvas) {
        inlineDirty = false;
        return;
      }
      const inlineCtx = inlineCanvas.getContext("2d");
      inlineCtx?.clearRect(0, 0, inlineCanvas.width, inlineCanvas.height);
      inlineDirty = false;
    };

    /** Per-frame render loop (the browser pauses rAF while the tab is hidden). */
    const frame = () => {
      raf = window.requestAnimationFrame(frame);
      ensureAnalysers();
      const w = canvas.width;
      const h = canvas.height;
      ctx2d.clearRect(0, 0, w, h);
      if (!analysers || !leftData || !rightData) {
        clearInlineCanvas();
        return;
      }
      updateLevels(analysers.left, leftData, leftLevels);
      updateLevels(analysers.right, rightData, rightLevels);

      const dpr = window.devicePixelRatio || 1;
      const appRect = document.getElementById("app")?.getBoundingClientRect() ?? null;
      const host = inlineCanvasRef.current?.parentElement ?? null;
      const fullscreenEl =
        document.fullscreenElement ??
        (document as Document & { webkitFullscreenElement?: Element | null })
          .webkitFullscreenElement ??
        null;
      const isVizFullscreen = Boolean(fullscreenEl && host && fullscreenEl.contains(host));
      const layout = resolveVisualizerLayout(
        window.innerWidth,
        appRect,
        isVizFullscreen,
        settingsRef.current.placement,
      );

      if (layout.mode === "gutters") {
        clearInlineCanvas();
        if (layout.leftGutter > 0) {
          drawChannel(ctx2d, leftLevels, 0, layout.leftGutter * dpr, true, h);
        }
        if (layout.rightGutter > 0) {
          drawChannel(ctx2d, rightLevels, w, layout.rightGutter * dpr, false, h);
        }
        return;
      }

      // Narrow viewport or fullscreen fallback: draw inside #jukebox-viz behind the graph.
      const inlineCanvas = inlineCanvasRef.current;
      if (!inlineCanvas || !host) {
        return;
      }
      const cssW = inlineCanvas.clientWidth;
      const cssH = inlineCanvas.clientHeight;
      if (cssW <= 0 || cssH <= 0) {
        return;
      }
      const targetW = Math.max(1, Math.round(cssW * dpr));
      const targetH = Math.max(1, Math.round(cssH * dpr));
      if (inlineCanvas.width !== targetW || inlineCanvas.height !== targetH) {
        inlineCanvas.width = targetW;
        inlineCanvas.height = targetH;
      }
      const inlineCtx = inlineCanvas.getContext("2d");
      if (!inlineCtx) {
        return;
      }
      inlineCtx.clearRect(0, 0, targetW, targetH);

      // Keep bass bars above the bottom transport bar (#viz-stats) when present.
      const vizRect = host.getBoundingClientRect();
      const statsRect = host.querySelector("#viz-stats")?.getBoundingClientRect();
      const drawHeight =
        statsRect && statsRect.height > 0 && statsRect.top > vizRect.top
          ? Math.min(targetH, Math.round((statsRect.top - vizRect.top) * dpr))
          : targetH;
      const inlineReach = targetW * FALLBACK_MAX_WIDTH_FRACTION;
      if (drawHeight <= 0 || inlineReach < 1) {
        clearInlineCanvas();
        return;
      }
      drawChannel(inlineCtx, leftLevels, 0, inlineReach, true, drawHeight);
      drawChannel(inlineCtx, rightLevels, targetW, inlineReach, false, drawHeight);
      inlineDirty = true;
    };
    raf = window.requestAnimationFrame(frame);

    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
      ctx2d.clearRect(0, 0, canvas.width, canvas.height);
      clearInlineCanvas();
    };
  }, [enabled, barCount, freqScale]);

  if (!enabled) {
    return null;
  }
  return (
    <>
      <canvas
        ref={canvasRef}
        id="audio-visualizer"
        className="audio-visualizer"
        aria-hidden="true"
      />
      {vizHost
        ? createPortal(
            <canvas
              ref={inlineCanvasRef}
              id="audio-visualizer-inline"
              className="audio-visualizer-inline"
              aria-hidden="true"
            />,
            vizHost,
          )
        : null}
    </>
  );
}
