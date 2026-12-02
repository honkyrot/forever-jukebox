import { useEffect, useRef } from "react";
import { getAppContext } from "../runtime";
import { useAppStore } from "../store";

const MIN_FREQ_HZ = 30;
const MAX_FREQ_HZ = 16000;
const BAR_ALPHA = 0.28;
// Fraction of the side gutter the loudest bar may fill.
const MAX_LENGTH_FRACTION = 0.95;
// Gutters narrower than this (CSS px) are skipped.
const MIN_GUTTER_PX = 24;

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
 * Renders nothing unless enabled in the Visuals settings.
 */
export function AudioVisualizer() {
  const enabled = useAppStore((s) => s.audioVisualizerEnabled);
  const settings = useAppStore((s) => s.audioVisualizerSettings);
  // Bar count and frequency scale change the bin mapping, so they restart the loop.
  const { bars: barCount, freqScale } = settings;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // Live look-and-feel options read each frame so changes apply without
  // restarting the render loop.
  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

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

    /** Matches the canvas backing store to the viewport at device pixel ratio. */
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
     * bottom, treble at the top). Bars grow inward from the screen edge and
     * are limited to the empty gutter beside the page content.
     */
    const drawChannel = (
      levels: number[],
      edgeX: number,
      gutter: number,
      growRight: boolean,
      height: number,
    ) => {
      const slot = height / levels.length;
      const barHeight = Math.max(1, slot * 0.7);
      const { colorMode, flatColor, amplitude, amplitudeCurve } =
        settingsRef.current;
      if (colorMode === "flat") {
        ctx2d.fillStyle = hexToRgba(flatColor, BAR_ALPHA);
      }
      for (let i = 0; i < levels.length; i += 1) {
        // Power curve shapes dynamic range (x^y) before linear amplitude scaling.
        const len = Math.min(
          gutter,
          Math.pow(levels[i], amplitudeCurve) *
            gutter *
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
          ctx2d.fillStyle = `hsla(${hue}, 80%, 60%, ${BAR_ALPHA})`;
        }
        ctx2d.fillRect(growRight ? edgeX : edgeX - len, y, len, barHeight);
      }
    };

    /** Per-frame render loop (the browser pauses rAF while the tab is hidden). */
    const frame = () => {
      raf = window.requestAnimationFrame(frame);
      ensureAnalysers();
      const w = canvas.width;
      const h = canvas.height;
      ctx2d.clearRect(0, 0, w, h);
      if (!analysers || !leftData || !rightData) {
        return;
      }
      updateLevels(analysers.left, leftData, leftLevels);
      updateLevels(analysers.right, rightData, rightLevels);
      // Measure the empty space on each side of the page content.
      const dpr = window.devicePixelRatio || 1;
      const app = document.getElementById("app")?.getBoundingClientRect();
      const leftGutter = (app ? app.left : 0) * dpr;
      const rightGutter = (app ? window.innerWidth - app.right : 0) * dpr;
      if (leftGutter >= MIN_GUTTER_PX * dpr) {
        drawChannel(leftLevels, 0, leftGutter, true, h);
      }
      if (rightGutter >= MIN_GUTTER_PX * dpr) {
        drawChannel(rightLevels, w, rightGutter, false, h);
      }
    };
    raf = window.requestAnimationFrame(frame);

    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
      ctx2d.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [enabled, barCount, freqScale]);

  if (!enabled) {
    return null;
  }
  return (
    <canvas
      ref={canvasRef}
      id="audio-visualizer"
      className="audio-visualizer"
      aria-hidden="true"
    />
  );
}
