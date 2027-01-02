import { computePitchBeatColors } from "../engine/beatColors";
import {
  computeSoundscapeProjection,
  getSoundscapeBounds,
} from "../viz/dataDrivenLayouts";
import {
  drawSmoothSoundscapeHeatmap,
  type CustomVizRenderHelpers,
  type VizThemeColors,
} from "../viz/dataDrivenRenderers";
import {
  resolveVisualTrailLength,
  type VisualDensity,
} from "../viz/visualDensity";
import type { VisualEffectMode } from "../viz/JukeboxViz";
import {
  computeViz3DGeometry,
  getDefaultCamera3D,
  projectPoint3D,
  type Camera3D,
} from "../viz/viz3dLayouts";
import type { WebGL3DLayer } from "../viz/viz3dWebGL";
import {
  resolveWaveformBeatGridLines,
  type WaveformMeterGridConfig,
} from "../engine/meterMap";
import {
  resolveTimeLockedBinsPerBucket,
  resolveWaveformPeaks,
  sampleTimeLockedWaveformWindow,
  sampleWaveformWindow,
} from "../viz/waveformPeaks";
import type { CanonizerBeat } from "./AutocanonizerViz";

export type CanonizerSection = { start: number; duration: number };

export type AutocanonizerVoiceKey =
  | "main"
  | "other"
  | "gold"
  | "pink"
  | "violet"
  | "aqua"
  | "red"
  | "lime";

export interface AutocanonizerVoiceDescriptor {
  key: AutocanonizerVoiceKey;
  label: string;
  shortLabel: string;
  color: string;
  sourceIndex: 0 | 1;
  sourceBeats: readonly CanonizerBeat[];
  sourceDuration: number;
  sourceSections: readonly CanonizerSection[];
  isMain: boolean;
  /**
   * Returns the target beat played by this voice at main beat `mainIndex`,
   * or `null` when muted/inactive at that beat.
   */
  targetAt: (mainIndex: number) => CanonizerBeat | null;
  /**
   * Current active beat index in `sourceBeats`, or `null` when silent or not started.
   */
  activeBeatIndex: number | null;
  /**
   * Stereo pan trim (-1 left to +1 right) for spatial visualizations.
   */
  pan?: number;
  /**
   * Linear stream gain trim (0..2) for spatial visualizations.
   */
  gain?: number;
}

export interface AutocanonizerRenderState {
  beats: readonly CanonizerBeat[];
  sections: readonly CanonizerSection[];
  trackDuration: number;
  otherBeats: readonly CanonizerBeat[];
  otherSections: readonly CanonizerSection[];
  otherDuration: number;
  isDual: boolean;
  quadMode: boolean;
  dualVoiceCount: 2 | 4 | 8;
  singleVoiceCount: 2 | 3 | 4 | 5 | 6 | 7 | 8;
  voices: readonly AutocanonizerVoiceDescriptor[];
  currentIndex: number;
  inFinishOut: boolean;
  width: number;
  height: number;
  visualDensity?: VisualDensity;
  visualEffectMode?: VisualEffectMode;
  useSquareBeats?: boolean;
  camera3D?: Camera3D;
  webgl3D?: WebGL3DLayer | null;
  mainAudioBuffer?: AudioBuffer | null;
  otherAudioBuffer?: AudioBuffer | null;
  rawMainBeats?: readonly CanonizerBeat[] | null;
  meterGrid?: WaveformMeterGridConfig | null;
  liveVoiceTimes?: Partial<Record<AutocanonizerVoiceKey, number | null>> | null;
}

interface VoiceLaneGeometry {
  voiceIndex: number;
  x: number;
  spanWidth: number;
  topY: number;
  baselineY: number;
  waveHeight: number;
  arcDepth: number;
  bottomY: number;
}

interface CanonRingGeometry {
  voiceIndex: number;
  cx: number;
  cy: number;
  radius: number;
  thickness: number;
}

interface PlotBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface OffsetPlotBounds extends PlotBounds {
  midY: number;
  halfH: number;
  maxAbsOffsetSec: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function formatTimeLabel(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function formatSignedTimeDelta(seconds: number): string {
  if (Math.abs(seconds) < 0.75) {
    return "0s";
  }
  const sign = seconds > 0 ? "+" : "-";
  const abs = Math.abs(seconds);
  if (abs < 60) {
    return `${sign}${Math.round(abs)}s`;
  }
  return `${sign}${formatTimeLabel(abs)}`;
}

/**
 * Converts `#RGB` or `#RRGGBB` hex colors into `rgba(r, g, b, alpha)`,
 * or adjusts `rgb(...)` strings, falling back cleanly for other CSS colors.
 */
function colorWithAlpha(color: string, alpha: number): string {
  const a = clamp(alpha, 0, 1).toFixed(3);
  if (color.startsWith("#")) {
    const hex = color.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return `rgba(${r}, ${g}, ${b}, ${a})`;
      }
    } else if (hex.length === 6) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return `rgba(${r}, ${g}, ${b}, ${a})`;
      }
    }
  }
  if (color.startsWith("rgb(")) {
    return color.replace("rgb(", "rgba(").replace(")", `, ${a})`);
  }
  return color;
}

function sectionHueColor(index: number, alpha = 0.7): string {
  const hue = (index * 47) % 360;
  return `hsla(${hue}, 78%, 55%, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

/**
 * Finds the main beat index whose target beat for `voice` is closest to `targetBeatIdx`,
 * falling back to proportional time mapping when the voice is silent.
 */
function findMainBeatForVoiceTarget(
  voice: AutocanonizerVoiceDescriptor,
  targetBeatIdx: number,
  mainCount: number,
): number {
  if (mainCount <= 0) {
    return 0;
  }
  if (voice.isMain) {
    return clamp(Math.round(targetBeatIdx), 0, mainCount - 1);
  }
  let bestMain = -1;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < mainCount; i += 1) {
    const target = voice.targetAt(i);
    if (!target) continue;
    const dist = Math.abs(target.which - targetBeatIdx);
    if (dist < bestDist) {
      bestDist = dist;
      bestMain = i;
      if (dist === 0) break;
    }
  }
  if (bestMain >= 0) {
    return bestMain;
  }
  const sourceLen = Math.max(1, voice.sourceBeats.length);
  return clamp(
    Math.round((targetBeatIdx / sourceLen) * (mainCount - 1)),
    0,
    mainCount - 1,
  );
}

/**
 * Finds the beat index in `beats` closest to `targetTimeSec`.
 */
function findBeatIndexByTime(
  beats: readonly CanonizerBeat[],
  targetTimeSec: number,
): number {
  if (beats.length === 0) {
    return 0;
  }
  let bestIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < beats.length; i += 1) {
    const center = beats[i].start + beats[i].duration * 0.5;
    const dist = Math.abs(center - targetTimeSec);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Draws a compact horizontal or wrapping voice legend in the upper-left corner.
 */
function drawVoiceLegend(
  ctx: CanvasRenderingContext2D,
  voices: readonly AutocanonizerVoiceDescriptor[],
  x: number,
  y: number,
  maxWidth: number,
): void {
  if (typeof ctx.fillText !== "function" || voices.length === 0) {
    return;
  }
  ctx.save();
  ctx.font = "600 11px system-ui, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  let curX = x;
  let curY = y;
  const rowStep = 16;
  const itemGap = 14;
  for (let i = 0; i < voices.length; i += 1) {
    const voice = voices[i];
    const label = voice.label;
    const measured =
      typeof ctx.measureText === "function"
        ? ctx.measureText(label).width
        : label.length * 6.5;
    const itemW = 14 + measured + itemGap;
    if (curX > x && curX + itemW > x + maxWidth) {
      curX = x;
      curY += rowStep;
    }
    ctx.fillStyle = voice.color;
    ctx.beginPath();
    ctx.arc(curX + 4, curY, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(235, 242, 255, 0.88)";
    ctx.fillText(label, curX + 12, curY);
    curX += itemW;
  }
  ctx.restore();
}

// ============================================================================
// 1. Voice Lanes (Stacked horizontal waveform + jump arcs per voice)
// ============================================================================

function computeVoiceLaneGeometries(
  state: AutocanonizerRenderState,
): VoiceLaneGeometry[] {
  const n = state.voices.length;
  if (n === 0 || state.width <= 0 || state.height <= 0) {
    return [];
  }
  const padX = 20;
  const padTop = 14;
  const padBottom = 14;
  const labelGutter = clamp(state.width * 0.11, 68, 102);
  const laneX = padX + labelGutter;
  const spanWidth = Math.max(40, state.width - laneX - padX);
  const gap = n >= 7 ? 5 : n >= 5 ? 6 : 8;
  const hasDualSplit =
    state.isDual && state.voices.some((v) => v.sourceIndex === 1);
  const splitExtraGap = hasDualSplit ? 10 : 0;
  const availH = Math.max(
    n * 24,
    state.height - padTop - padBottom - gap * Math.max(0, n - 1) - splitExtraGap,
  );
  const laneH = availH / n;
  const waveRatio = n >= 7 ? 0.56 : 0.58;
  const results: VoiceLaneGeometry[] = [];
  let cursorY = padTop;
  let splitApplied = false;

  for (let i = 0; i < n; i += 1) {
    const voice = state.voices[i];
    if (hasDualSplit && !splitApplied && voice.sourceIndex === 1) {
      cursorY += splitExtraGap;
      splitApplied = true;
    }
    const topY = cursorY;
    const bottomY = topY + laneH;
    const waveHeight = Math.max(8, laneH * waveRatio);
    const baselineY = topY + waveHeight;
    const arcDepth = Math.max(6, bottomY - baselineY - 3);
    results.push({
      voiceIndex: i,
      x: laneX,
      spanWidth,
      topY,
      baselineY,
      waveHeight,
      arcDepth,
      bottomY,
    });
    cursorY = bottomY + gap;
  }
  return results;
}

function drawVoiceLanesBase(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  const lanes = computeVoiceLaneGeometries(state);
  if (lanes.length === 0 || state.beats.length === 0) {
    return;
  }
  const sharedDuration = state.isDual
    ? Math.max(0.001, state.trackDuration, state.otherDuration)
    : Math.max(0.001, state.trackDuration);

  ctx.save();

  for (let vIdx = 0; vIdx < lanes.length; vIdx += 1) {
    const lane = lanes[vIdx];
    const voice = state.voices[vIdx];
    if (!voice) continue;

    // Alternating subtle lane backdrop card.
    ctx.fillStyle =
      vIdx % 2 === 0
        ? "rgba(255, 255, 255, 0.025)"
        : "rgba(255, 255, 255, 0.045)";
    ctx.fillRect(
      14,
      lane.topY,
      Math.max(0, state.width - 28),
      lane.bottomY - lane.topY,
    );

    // Subtle song group divider between Song 1 and Song 2 in dual-song mode.
    if (
      state.isDual &&
      vIdx > 0 &&
      voice.sourceIndex === 1 &&
      state.voices[vIdx - 1]?.sourceIndex === 0
    ) {
      const dividerY = (lanes[vIdx - 1].bottomY + lane.topY) * 0.5;
      ctx.save();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
      ctx.lineWidth = 1;
      if (typeof ctx.setLineDash === "function") {
        ctx.setLineDash([5, 5]);
      }
      ctx.beginPath();
      ctx.moveTo(18, dividerY);
      ctx.lineTo(state.width - 18, dividerY);
      ctx.stroke();
      ctx.restore();
    }

    // Left voice color pill + label.
    const pillCenterY = lane.topY + (lane.bottomY - lane.topY) * 0.5;
    ctx.fillStyle = voice.color;
    ctx.beginPath();
    ctx.arc(26, pillCenterY, 4.5, 0, Math.PI * 2);
    ctx.fill();
    if (typeof ctx.fillText === "function") {
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.font =
        lanes.length >= 7
          ? "600 10px system-ui, sans-serif"
          : "600 11px system-ui, sans-serif";
      ctx.fillStyle = colorWithAlpha(voice.color, 0.95);
      ctx.fillText(voice.label, 35, pillCenterY, Math.max(30, lane.x - 42));
    }

    // Miniature loudness waveform for this voice's source track.
    const sourceBeats = voice.sourceBeats;
    const waveMaxH = Math.max(6, lane.waveHeight - 4);
    for (let i = 0; i < sourceBeats.length; i += 1) {
      const beat = sourceBeats[i];
      const bx = lane.x + (lane.spanWidth * beat.start) / sharedDuration;
      const bw = Math.max(1, (lane.spanWidth * beat.duration) / sharedDuration);
      const bh = Math.max(
        1.5,
        waveMaxH * Math.pow(clamp(beat.median_volume, 0, 1), 3) * 0.92,
      );
      ctx.fillStyle = colorWithAlpha(voice.color, 0.24);
      ctx.fillRect(bx, lane.baselineY - bh, bw, bh);
    }

    // Thin section strip along the lane baseline.
    const sectionBarH = lanes.length >= 7 ? 2.5 : 3.5;
    for (let s = 0; s < voice.sourceSections.length; s += 1) {
      const sec = voice.sourceSections[s];
      const sx = lane.x + (lane.spanWidth * sec.start) / sharedDuration;
      const sw = Math.max(1, (lane.spanWidth * sec.duration) / sharedDuration);
      ctx.fillStyle = sectionHueColor(s, 0.65);
      ctx.fillRect(sx, lane.baselineY, sw, sectionBarH);
    }

    // Per-voice jump arcs tucked cleanly inside this lane's lower arc channel.
    if (!voice.isMain && state.beats.length > 1) {
      let maxDelta = 1;
      for (let i = 0; i < state.beats.length - 1; i += 1) {
        const cur = voice.targetAt(i);
        const next = voice.targetAt(i + 1);
        if (!cur || !next) continue;
        const delta = Math.abs(next.which - cur.which);
        if (delta > maxDelta) maxDelta = delta;
      }

      const arcStartY = lane.baselineY + sectionBarH + 1;
      const maxDrop = Math.max(5, lane.bottomY - arcStartY - 2);
      ctx.strokeStyle = colorWithAlpha(voice.color, 0.55);
      ctx.lineWidth = lanes.length >= 6 ? 1.4 : 1.9;

      for (let i = 1; i < state.beats.length - 1; i += 1) {
        const cur = voice.targetAt(i);
        const next = voice.targetAt(i + 1);
        if (!cur || !next) continue;
        const delta = next.which - cur.which;
        if (delta === 1) continue;
        const fromX = lane.x + (lane.spanWidth * cur.start) / sharedDuration;
        const toX = lane.x + (lane.spanWidth * next.start) / sharedDuration;
        const cx = (fromX + toX) * 0.5;
        const apexDrop = Math.max(
          Math.min(6, maxDrop),
          (Math.abs(delta) / maxDelta) * maxDrop,
        );
        const cy = arcStartY + apexDrop * 2;
        ctx.beginPath();
        ctx.moveTo(fromX, arcStartY);
        ctx.quadraticCurveTo(cx, cy, toX, arcStartY);
        ctx.stroke();
      }
    }
  }

  ctx.restore();
}

function drawVoiceLanesOverlay(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  const lanes = computeVoiceLaneGeometries(state);
  if (lanes.length === 0 || state.currentIndex < 0) {
    return;
  }
  const sharedDuration = state.isDual
    ? Math.max(0.001, state.trackDuration, state.otherDuration)
    : Math.max(0.001, state.trackDuration);
  const mainBeat = state.beats[state.currentIndex];
  const mainTime = mainBeat?.start ?? 0;

  ctx.save();

  const activePoints: Array<{
    x: number;
    y: number;
    color: string;
    voice: AutocanonizerVoiceDescriptor;
    beat: CanonizerBeat;
    lane: VoiceLaneGeometry;
  }> = [];

  for (let vIdx = 0; vIdx < lanes.length; vIdx += 1) {
    const lane = lanes[vIdx];
    const voice = state.voices[vIdx];
    if (!voice || voice.activeBeatIndex === null) continue;
    const activeBeat = voice.sourceBeats[voice.activeBeatIndex];
    if (!activeBeat) continue;

    const bx = lane.x + (lane.spanWidth * activeBeat.start) / sharedDuration;
    const bw = Math.max(
      2.5,
      (lane.spanWidth * activeBeat.duration) / sharedDuration,
    );
    const waveMaxH = Math.max(6, lane.waveHeight - 4);
    const bh = Math.max(
      6,
      waveMaxH * Math.pow(clamp(activeBeat.median_volume, 0, 1), 3) * 0.96,
    );

    // Bright played beat column highlight.
    ctx.fillStyle = colorWithAlpha(voice.color, 0.78);
    ctx.fillRect(bx, lane.baselineY - bh, bw, bh);

    // Subtle vertical scan hairline through this lane.
    ctx.strokeStyle = colorWithAlpha(voice.color, 0.35);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(bx, lane.topY + 2);
    ctx.lineTo(bx, lane.bottomY - 2);
    ctx.stroke();

    activePoints.push({
      x: bx,
      y: lane.baselineY,
      color: voice.color,
      voice,
      beat: activeBeat,
      lane,
    });
  }

  // Luminous cross-lane chord beam connecting all simultaneously sounding voices.
  if (activePoints.length >= 2) {
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(activePoints[0].x, activePoints[0].y);
    for (let i = 1; i < activePoints.length; i += 1) {
      ctx.lineTo(activePoints[i].x, activePoints[i].y);
    }
    ctx.stroke();
    ctx.restore();
  }

  // Glowing playhead markers + compact time/offset readout.
  const dotR = lanes.length >= 7 ? 4.2 : 5.2;
  for (const pt of activePoints) {
    ctx.fillStyle = colorWithAlpha(pt.color, 0.3);
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, dotR * 2.1, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = pt.color;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, dotR, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, dotR * 0.42, 0, Math.PI * 2);
    ctx.fill();

    if (
      typeof ctx.fillText === "function" &&
      pt.lane.bottomY - pt.lane.topY >= 30
    ) {
      const tag = pt.voice.isMain
        ? formatTimeLabel(pt.beat.start)
        : state.isDual && pt.voice.sourceIndex === 1
          ? formatTimeLabel(pt.beat.start)
          : formatSignedTimeDelta(pt.beat.start - mainTime);
      const drawLeft = pt.x > pt.lane.x + pt.lane.spanWidth - 68;
      ctx.font = "600 10px system-ui, sans-serif";
      ctx.textAlign = drawLeft ? "right" : "left";
      ctx.textBaseline = "bottom";
      ctx.fillStyle = "rgba(240, 246, 255, 0.85)";
      ctx.fillText(
        tag,
        drawLeft ? pt.x - 8 : pt.x + 8,
        Math.max(pt.lane.topY + 12, pt.lane.baselineY - 4),
      );
    }
  }

  ctx.restore();
}

function hitTestVoiceLanes(
  wx: number,
  wy: number,
  state: AutocanonizerRenderState,
): number | null {
  const lanes = computeVoiceLaneGeometries(state);
  if (lanes.length === 0 || state.beats.length === 0) {
    return null;
  }
  const sharedDuration = state.isDual
    ? Math.max(0.001, state.trackDuration, state.otherDuration)
    : Math.max(0.001, state.trackDuration);

  let bestLane = lanes[0];
  let bestDist = Number.POSITIVE_INFINITY;
  for (const lane of lanes) {
    const centerY = (lane.topY + lane.bottomY) * 0.5;
    const dist = Math.abs(wy - centerY);
    if (dist < bestDist) {
      bestDist = dist;
      bestLane = lane;
    }
  }
  const voice = state.voices[bestLane.voiceIndex];
  if (!voice || wx < bestLane.x - 16) {
    return null;
  }
  const frac = clamp((wx - bestLane.x) / Math.max(1, bestLane.spanWidth), 0, 1);
  const targetTime = frac * sharedDuration;
  const localIdx = findBeatIndexByTime(voice.sourceBeats, targetTime);
  return findMainBeatForVoiceTarget(voice, localIdx, state.beats.length);
}

// ============================================================================
// 2. Canon Rings (Concentric voice rings with radial harmony polygon)
// ============================================================================

function computeCanonRingGeometries(
  state: AutocanonizerRenderState,
): CanonRingGeometry[] {
  const n = state.voices.length;
  if (n === 0 || state.width <= 0 || state.height <= 0) {
    return [];
  }
  const cx = state.width * 0.5;
  const cy = state.height * 0.52;
  const maxR = Math.max(42, Math.min(state.width * 0.38, state.height * 0.41));
  const minR = Math.max(22, maxR * (n >= 6 ? 0.24 : 0.34));
  const step = n <= 1 ? 0 : (maxR - minR) / (n - 1);
  const thickness = clamp(step * 0.32, 3, 7);

  return state.voices.map((_, idx) => ({
    voiceIndex: idx,
    cx,
    cy,
    radius: n <= 1 ? maxR * 0.72 : maxR - idx * step,
    thickness,
  }));
}

function getCanonRingPoint(
  ring: CanonRingGeometry,
  beatStartSec: number,
  durationSec: number,
): { x: number; y: number; angle: number } {
  const angle =
    -Math.PI / 2 + (beatStartSec / Math.max(0.001, durationSec)) * Math.PI * 2;
  return {
    x: ring.cx + Math.cos(angle) * ring.radius,
    y: ring.cy + Math.sin(angle) * ring.radius,
    angle,
  };
}

function drawCanonRingsBase(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  const rings = computeCanonRingGeometries(state);
  if (rings.length === 0 || state.beats.length === 0) {
    return;
  }
  const sharedDuration = state.isDual
    ? Math.max(0.001, state.trackDuration, state.otherDuration)
    : Math.max(0.001, state.trackDuration);
  const { cx, cy } = rings[0];
  const outerR = rings[0].radius;

  ctx.save();

  // Outer 12-tick clock perimeter marks.
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1;
  for (let tick = 0; tick < 12; tick += 1) {
    const a = -Math.PI / 2 + (tick / 12) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(
      cx + Math.cos(a) * (outerR + 6),
      cy + Math.sin(a) * (outerR + 6),
    );
    ctx.lineTo(
      cx + Math.cos(a) * (outerR + 12),
      cy + Math.sin(a) * (outerR + 12),
    );
    ctx.stroke();
  }

  for (let vIdx = 0; vIdx < rings.length; vIdx += 1) {
    const ring = rings[vIdx];
    const voice = state.voices[vIdx];
    if (!voice) continue;

    // Subtle dashed separator ring between Song 1 outer rings and Song 2 inner rings.
    if (
      state.isDual &&
      vIdx > 0 &&
      voice.sourceIndex === 1 &&
      state.voices[vIdx - 1]?.sourceIndex === 0
    ) {
      const midR = (rings[vIdx - 1].radius + ring.radius) * 0.5;
      ctx.save();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
      ctx.lineWidth = 1;
      if (typeof ctx.setLineDash === "function") {
        ctx.setLineDash([4, 4]);
      }
      ctx.beginPath();
      ctx.arc(cx, cy, midR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Base ring rail.
    ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
    ctx.lineWidth = ring.thickness;
    ctx.beginPath();
    ctx.arc(cx, cy, ring.radius, 0, Math.PI * 2);
    ctx.stroke();

    // Colored section arcs around the ring.
    for (let s = 0; s < voice.sourceSections.length; s += 1) {
      const sec = voice.sourceSections[s];
      const a1 = -Math.PI / 2 + (sec.start / sharedDuration) * Math.PI * 2;
      const a2 =
        -Math.PI / 2 +
        ((sec.start + sec.duration) / sharedDuration) * Math.PI * 2;
      ctx.strokeStyle = colorWithAlpha(voice.color, s % 2 === 0 ? 0.34 : 0.22);
      ctx.lineWidth = ring.thickness;
      ctx.beginPath();
      ctx.arc(cx, cy, ring.radius, a1, Math.max(a1 + 0.004, a2 - 0.004));
      ctx.stroke();
    }

    // Subtle per-voice jump chords curving gently inward inside the ring.
    if (!voice.isMain && state.beats.length > 1) {
      ctx.strokeStyle = colorWithAlpha(voice.color, 0.26);
      ctx.lineWidth = 1.25;
      for (let i = 1; i < state.beats.length - 1; i += 1) {
        const cur = voice.targetAt(i);
        const next = voice.targetAt(i + 1);
        if (!cur || !next || next.which - cur.which === 1) continue;
        const p1 = getCanonRingPoint(ring, cur.start, sharedDuration);
        const p2 = getCanonRingPoint(ring, next.start, sharedDuration);
        const pull = 0.45;
        const qx = cx + ((p1.x + p2.x) * 0.5 - cx) * pull;
        const qy = cy + ((p1.y + p2.y) * 0.5 - cy) * pull;
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.quadraticCurveTo(qx, qy, p2.x, p2.y);
        ctx.stroke();
      }
    }
  }

  drawVoiceLegend(ctx, state.voices, 18, 20, Math.max(120, state.width * 0.32));
  ctx.restore();
}

function drawCanonRingsOverlay(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  const rings = computeCanonRingGeometries(state);
  if (rings.length === 0 || state.currentIndex < 0) {
    return;
  }
  const sharedDuration = state.isDual
    ? Math.max(0.001, state.trackDuration, state.otherDuration)
    : Math.max(0.001, state.trackDuration);
  const { cx, cy } = rings[0];

  ctx.save();

  const activePts: Array<{
    x: number;
    y: number;
    angle: number;
    color: string;
    ring: CanonRingGeometry;
    voice: AutocanonizerVoiceDescriptor;
  }> = [];

  for (let vIdx = 0; vIdx < rings.length; vIdx += 1) {
    const ring = rings[vIdx];
    const voice = state.voices[vIdx];
    if (!voice || voice.activeBeatIndex === null) continue;
    const beat = voice.sourceBeats[voice.activeBeatIndex];
    if (!beat) continue;

    const pt = getCanonRingPoint(ring, beat.start, sharedDuration);
    activePts.push({
      x: pt.x,
      y: pt.y,
      angle: pt.angle,
      color: voice.color,
      ring,
      voice,
    });

    // Glowing swept trail arc behind the active playhead.
    const trailArc = Math.min(
      0.45,
      (Math.max(beat.duration * 6, 2) / sharedDuration) * Math.PI * 2,
    );
    ctx.strokeStyle = colorWithAlpha(voice.color, 0.72);
    ctx.lineWidth = ring.thickness + 1;
    ctx.beginPath();
    ctx.arc(cx, cy, ring.radius, pt.angle - trailArc, pt.angle);
    ctx.stroke();
  }

  // Translucent filled harmony polygon when 3+ voices are active simultaneously.
  if (activePts.length >= 3) {
    ctx.fillStyle = "rgba(180, 210, 255, 0.08)";
    ctx.beginPath();
    ctx.moveTo(activePts[0].x, activePts[0].y);
    for (let i = 1; i < activePts.length; i += 1) {
      ctx.lineTo(activePts[i].x, activePts[i].y);
    }
    if (typeof ctx.closePath === "function") {
      ctx.closePath();
    }
    ctx.fill();
  }

  // Radial harmony tethers linking the first active voice (Blue) to all others.
  if (activePts.length >= 2) {
    const anchor = activePts[0];
    for (let i = 1; i < activePts.length; i += 1) {
      const other = activePts[i];
      const midX = (anchor.x + other.x) * 0.5;
      const midY = (anchor.y + other.y) * 0.5;
      const ctrlX = midX + (cx - midX) * 0.28;
      const ctrlY = midY + (cy - midY) * 0.28;
      ctx.strokeStyle = colorWithAlpha(other.color, 0.62);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(anchor.x, anchor.y);
      ctx.quadraticCurveTo(ctrlX, ctrlY, other.x, other.y);
      ctx.stroke();
    }
  }

  // Glowing playhead orbs on every active voice ring.
  const dotR = rings.length >= 7 ? 4.8 : 6;
  for (const pt of activePts) {
    ctx.fillStyle = colorWithAlpha(pt.color, 0.28);
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, dotR * 2.1, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = pt.color;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, dotR, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, dotR * 0.42, 0, Math.PI * 2);
    ctx.fill();
  }

  // Center hub voice count & main timestamp readout.
  if (
    typeof ctx.fillText === "function" &&
    rings[rings.length - 1].radius >= 26
  ) {
    const mainBeat = state.beats[state.currentIndex];
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "rgba(235, 244, 255, 0.9)";
    ctx.font = "700 13px system-ui, sans-serif";
    ctx.fillText(
      mainBeat ? formatTimeLabel(mainBeat.start) : "0:00",
      cx,
      cy - 6,
    );
    ctx.fillStyle = "rgba(180, 200, 230, 0.72)";
    ctx.font = "600 10px system-ui, sans-serif";
    ctx.fillText(
      `${activePts.length} / ${state.voices.length} VOICES`,
      cx,
      cy + 9,
    );
  }

  ctx.restore();
}

/**
 * Resolves any click on Canon Rings directly by clock angle to the main (Blue)
 * beat at that song timestamp, avoiding jumps to unrelated beats when an inner
 * canon voice skips parts of the song.
 */
function hitTestCanonRings(
  wx: number,
  wy: number,
  state: AutocanonizerRenderState,
): number | null {
  const rings = computeCanonRingGeometries(state);
  if (rings.length === 0 || state.beats.length === 0) {
    return null;
  }
  const sharedDuration = state.isDual
    ? Math.max(0.001, state.trackDuration, state.otherDuration)
    : Math.max(0.001, state.trackDuration);
  const { cx, cy } = rings[0];
  const dist = Math.hypot(wx - cx, wy - cy);
  if (dist < 10 || dist > rings[0].radius + 32) {
    return null;
  }

  let angle = Math.atan2(wy - cy, wx - cx) + Math.PI / 2;
  if (angle < 0) angle += Math.PI * 2;
  const targetTime = clamp(
    (angle / (Math.PI * 2)) * sharedDuration,
    0,
    state.trackDuration,
  );
  return findBeatIndexByTime(state.beats, targetTime);
}

// ============================================================================
// 3. Canon Offset (Flat Blue 0s baseline with +s above / -s below canon lines)
// ============================================================================

function computeOffsetPlotBounds(
  state: AutocanonizerRenderState,
): OffsetPlotBounds {
  const left = 58;
  const right = Math.max(left + 60, state.width - 24);
  const top = 42;
  const bottom = Math.max(top + 64, state.height - 28);
  const height = bottom - top;
  const midY = top + height * 0.5;
  const halfH = Math.max(20, height * 0.44);

  // Measure maximum absolute time offset across all active secondary voices.
  let maxAbs = 5;
  for (let vIdx = 0; vIdx < state.voices.length; vIdx += 1) {
    const voice = state.voices[vIdx];
    if (voice.isMain) continue;
    for (let i = 0; i < state.beats.length; i += 1) {
      const mainBeat = state.beats[i];
      const target = voice.targetAt(i);
      if (!mainBeat || !target) continue;
      const absDelta = Math.abs(target.start - mainBeat.start);
      if (absDelta > maxAbs) {
        maxAbs = absDelta;
      }
    }
  }
  // Round ceiling up to a clean readable interval so axis labels look crisp.
  const maxAbsOffsetSec =
    maxAbs <= 10
      ? Math.ceil(maxAbs / 5) * 5
      : maxAbs <= 60
        ? Math.ceil(maxAbs / 10) * 10
        : Math.ceil(maxAbs / 30) * 30;

  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height,
    midY,
    halfH,
    maxAbsOffsetSec,
  };
}

function getOffsetX(
  bounds: OffsetPlotBounds,
  mainIdx: number,
  totalBeats: number,
): number {
  const denom = Math.max(1, totalBeats - 1);
  return bounds.left + (clamp(mainIdx, 0, denom) / denom) * bounds.width;
}

function getOffsetY(bounds: OffsetPlotBounds, offsetSec: number): number {
  const norm = clamp(
    offsetSec / Math.max(0.001, bounds.maxAbsOffsetSec),
    -1,
    1,
  );
  return bounds.midY - norm * bounds.halfH;
}

function drawCanonOffsetBase(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  if (state.beats.length === 0 || state.width <= 0 || state.height <= 0) {
    return;
  }
  const bounds = computeOffsetPlotBounds(state);
  const totalBeats = state.beats.length;
  const mainDur = Math.max(0.001, state.trackDuration);
  const mainVoice = state.voices.find((v) => v.isMain);
  const mainColor = mainVoice?.color ?? "#4F8FFF";

  ctx.save();

  // Subtle vertical section bands across playback time.
  for (let s = 0; s < state.sections.length; s += 1) {
    const sec = state.sections[s];
    const x1 = bounds.left + (sec.start / mainDur) * bounds.width;
    const x2 =
      bounds.left + ((sec.start + sec.duration) / mainDur) * bounds.width;
    ctx.fillStyle =
      s % 2 === 0
        ? "rgba(255, 255, 255, 0.02)"
        : "rgba(255, 255, 255, 0.045)";
    ctx.fillRect(x1, bounds.top, Math.max(1, x2 - x1), bounds.height);
  }

  // Subtle horizontal offset gridlines and symmetric +s / 0s / -s axis labels.
  const tickFractions = [1, 0.5, 0, -0.5, -1];
  for (const frac of tickFractions) {
    const y = bounds.midY - frac * bounds.halfH;
    const secVal = frac * bounds.maxAbsOffsetSec;
    if (frac !== 0) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.07)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(bounds.left, y);
      ctx.lineTo(bounds.right, y);
      ctx.stroke();
    }
    if (typeof ctx.fillText === "function") {
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.font =
        frac === 0
          ? "700 11px system-ui, sans-serif"
          : "500 10px system-ui, sans-serif";
      ctx.fillStyle =
        frac === 0
          ? colorWithAlpha(mainColor, 0.95)
          : "rgba(200, 214, 235, 0.68)";
      const label =
        frac === 0 ? "0s" : formatSignedTimeDelta(secVal);
      ctx.fillText(label, bounds.left - 8, y);
    }
  }

  // Prominent flat horizontal Blue centerline representing the Main voice (0s).
  ctx.strokeStyle = colorWithAlpha(mainColor, 0.85);
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(bounds.left, bounds.midY);
  ctx.lineTo(bounds.right, bounds.midY);
  ctx.stroke();

  // Plot each secondary canon voice's relative offset (+s above / -s below).
  const strandWidth = state.voices.length >= 6 ? 2.2 : 3;
  for (let vIdx = state.voices.length - 1; vIdx >= 0; vIdx -= 1) {
    const voice = state.voices[vIdx];
    if (voice.isMain) continue;

    let prevX: number | null = null;
    let prevY: number | null = null;
    let prevWhich: number | null = null;

    for (let i = 0; i < totalBeats; i += 1) {
      const mainBeat = state.beats[i];
      const target = voice.targetAt(i);
      if (!mainBeat || !target) {
        prevX = null;
        prevY = null;
        prevWhich = null;
        continue;
      }
      const x = getOffsetX(bounds, i, totalBeats);
      const y = getOffsetY(bounds, target.start - mainBeat.start);

      if (prevX !== null && prevY !== null && prevWhich !== null) {
        const isJump = target.which !== prevWhich + 1;
        if (isJump) {
          // Subtle dashed vertical transition when the voice jumps to a new offset shelf.
          ctx.save();
          ctx.strokeStyle = colorWithAlpha(voice.color, 0.28);
          ctx.lineWidth = 1.1;
          if (typeof ctx.setLineDash === "function") {
            ctx.setLineDash([3, 3]);
          }
          ctx.beginPath();
          ctx.moveTo(prevX, prevY);
          ctx.lineTo(x, y);
          ctx.stroke();
          ctx.restore();
        } else {
          ctx.strokeStyle = colorWithAlpha(voice.color, 0.84);
          ctx.lineWidth = strandWidth;
          ctx.beginPath();
          ctx.moveTo(prevX, prevY);
          ctx.lineTo(x, y);
          ctx.stroke();
        }
      }
      prevX = x;
      prevY = y;
      prevWhich = target.which;
    }
  }

  // Plot border, +s / -s indicator hints, and legend.
  ctx.strokeStyle = "rgba(255, 255, 255, 0.1)";
  ctx.lineWidth = 1;
  ctx.strokeRect(bounds.left, bounds.top, bounds.width, bounds.height);

  if (typeof ctx.fillText === "function") {
    ctx.font = "600 10px system-ui, sans-serif";
    ctx.fillStyle = "rgba(200, 214, 235, 0.55)";
    ctx.textAlign = "right";
    ctx.textBaseline = "top";
    ctx.fillText("+s ahead ↑", bounds.right - 6, bounds.top + 6);
    ctx.textBaseline = "bottom";
    ctx.fillText("-s behind ↓", bounds.right - 6, bounds.bottom - 6);
    ctx.textBaseline = "top";
    ctx.fillText("Playback Timeline →", bounds.right, bounds.bottom + 8);
  }
  drawVoiceLegend(ctx, state.voices, bounds.left, 18, bounds.width);

  ctx.restore();
}

function drawCanonOffsetOverlay(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  if (state.beats.length === 0 || state.currentIndex < 0) {
    return;
  }
  const bounds = computeOffsetPlotBounds(state);
  const totalBeats = state.beats.length;
  const scanX = getOffsetX(bounds, state.currentIndex, totalBeats);
  const mainBeat = state.beats[state.currentIndex];
  const mainTime = mainBeat?.start ?? 0;
  const mainVoice = state.voices.find((v) => v.isMain);
  const mainColor = mainVoice?.color ?? "#4F8FFF";

  ctx.save();

  // Vertical live playhead scanner.
  ctx.strokeStyle = "rgba(255, 255, 255, 0.34)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(scanX, bounds.top);
  ctx.lineTo(scanX, bounds.bottom);
  ctx.stroke();

  // Bright played highlight along the flat Blue centerline up to the scanner.
  ctx.strokeStyle = mainColor;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(bounds.left, bounds.midY);
  ctx.lineTo(scanX, bounds.midY);
  ctx.stroke();

  const activePts: Array<{
    x: number;
    y: number;
    color: string;
    label: string;
    isMain: boolean;
  }> = [];
  const trailLen = 18;

  for (const voice of state.voices) {
    if (!voice.isMain && !state.inFinishOut) {
      const startTrail = Math.max(0, state.currentIndex - trailLen);
      let prevX: number | null = null;
      let prevY: number | null = null;
      let prevWhich: number | null = null;
      for (let i = startTrail; i <= state.currentIndex; i += 1) {
        const mb = state.beats[i];
        const target = voice.targetAt(i);
        if (!mb || !target) {
          prevX = null;
          prevY = null;
          prevWhich = null;
          continue;
        }
        const x = getOffsetX(bounds, i, totalBeats);
        const y = getOffsetY(bounds, target.start - mb.start);
        if (
          prevX !== null &&
          prevY !== null &&
          prevWhich !== null &&
          target.which === prevWhich + 1
        ) {
          const frac =
            (i - startTrail) / Math.max(1, state.currentIndex - startTrail);
          ctx.strokeStyle = colorWithAlpha(voice.color, 0.25 + frac * 0.75);
          ctx.lineWidth = 4.2;
          ctx.beginPath();
          ctx.moveTo(prevX, prevY);
          ctx.lineTo(x, y);
          ctx.stroke();
        }
        prevX = x;
        prevY = y;
        prevWhich = target.which;
      }
    }

    if (voice.activeBeatIndex !== null) {
      const activeBeat = voice.sourceBeats[voice.activeBeatIndex];
      if (activeBeat) {
        const deltaSec = voice.isMain ? 0 : activeBeat.start - mainTime;
        activePts.push({
          x: scanX,
          y: voice.isMain ? bounds.midY : getOffsetY(bounds, deltaSec),
          color: voice.color,
          label: voice.isMain
            ? formatTimeLabel(activeBeat.start)
            : formatSignedTimeDelta(deltaSec),
          isMain: voice.isMain,
        });
      }
    }
  }

  // Vertical chord bar showing the instantaneous +s / -s spread of active voices.
  if (activePts.length >= 2) {
    const minY = Math.min(...activePts.map((p) => p.y));
    const maxY = Math.max(...activePts.map((p) => p.y));
    ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(scanX, minY);
    ctx.lineTo(scanX, maxY);
    ctx.stroke();
  }

  // Glowing playhead orbs + signed offset readouts.
  const drawLeft = scanX > bounds.right - 72;
  for (const pt of activePts) {
    ctx.fillStyle = colorWithAlpha(pt.color, 0.3);
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, pt.isMain ? 11 : 9.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = pt.color;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, pt.isMain ? 6 : 5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 2.2, 0, Math.PI * 2);
    ctx.fill();

    if (typeof ctx.fillText === "function") {
      ctx.font = "600 10px system-ui, sans-serif";
      ctx.textAlign = drawLeft ? "right" : "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = colorWithAlpha(pt.color, 0.95);
      ctx.fillText(pt.label, drawLeft ? pt.x - 10 : pt.x + 10, pt.y);
    }
  }

  ctx.restore();
}

function hitTestCanonOffset(
  wx: number,
  _wy: number,
  state: AutocanonizerRenderState,
): number | null {
  if (state.beats.length === 0) {
    return null;
  }
  const bounds = computeOffsetPlotBounds(state);
  if (wx < bounds.left - 16 || wx > bounds.right + 16) {
    return null;
  }
  const frac = clamp((wx - bounds.left) / Math.max(1, bounds.width), 0, 1);
  return Math.round(frac * (state.beats.length - 1));
}

// ============================================================================
// 4. Tape Loop (Minimal magnetic tape bar with 2–8 glowing playheads)
// ============================================================================

interface TapeBarGeometry {
  sourceIndex: 0 | 1;
  bandTop: number;
  bandBottom: number;
  tapeLeft: number;
  tapeRight: number;
  tapeSpan: number;
  tapeY: number;
  tapeH: number;
  sourceBeats: readonly CanonizerBeat[];
  sourceDuration: number;
  sourceSections: readonly CanonizerSection[];
  label: string | null;
}

/**
 * Computes geometry for one single-song magnetic tape bar or two stacked
 * dual-song tape bars.
 */
function computeTapeBarGeometries(
  state: AutocanonizerRenderState,
): TapeBarGeometry[] {
  if (state.beats.length === 0 || state.width <= 0 || state.height <= 0) {
    return [];
  }
  const hasSecondBar =
    state.isDual && state.otherBeats.length > 0 && state.otherDuration > 0;
  const padX = clamp(state.width * 0.045, 18, 36);
  const padTop = 36;
  const padBottom = 18;
  const tapeLeft = padX;
  const tapeRight = Math.max(tapeLeft + 80, state.width - padX);
  const tapeSpan = Math.max(24, tapeRight - tapeLeft);
  const availH = Math.max(80, state.height - padTop - padBottom);

  const specs: Array<{
    sourceIndex: 0 | 1;
    sourceBeats: readonly CanonizerBeat[];
    sourceDuration: number;
    sourceSections: readonly CanonizerSection[];
    label: string | null;
  }> = [
    {
      sourceIndex: 0,
      sourceBeats: state.beats,
      sourceDuration: Math.max(0.001, state.trackDuration),
      sourceSections: state.sections,
      label: hasSecondBar ? "SONG 1" : null,
    },
  ];
  if (hasSecondBar) {
    specs.push({
      sourceIndex: 1,
      sourceBeats: state.otherBeats,
      sourceDuration: Math.max(0.001, state.otherDuration),
      sourceSections: state.otherSections,
      label: "SONG 2",
    });
  }

  const bandH = availH / specs.length;
  return specs.map((spec, idx) => {
    const bandTop = padTop + idx * bandH;
    const bandBottom = bandTop + bandH;
    const tapeH = clamp(bandH * 0.16, 16, hasSecondBar ? 26 : 34);
    const tapeY = bandTop + bandH * 0.46;
    return {
      sourceIndex: spec.sourceIndex,
      bandTop,
      bandBottom,
      tapeLeft,
      tapeRight,
      tapeSpan,
      tapeY,
      tapeH,
      sourceBeats: spec.sourceBeats,
      sourceDuration: spec.sourceDuration,
      sourceSections: spec.sourceSections,
      label: spec.label,
    };
  });
}

/**
 * Renders the minimal horizontal magnetic tape bar(s), mirrored oxide
 * waveform, section edge trim, and subtle canon jump routing arcs.
 */
function drawTapeLoopBase(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  const bars = computeTapeBarGeometries(state);
  if (bars.length === 0) {
    return;
  }

  ctx.save();

  for (const bar of bars) {
    const barVoices = state.voices.filter(
      (v) => v.sourceIndex === bar.sourceIndex,
    );
    const tapeTop = bar.tapeY - bar.tapeH * 0.5;
    const tapeBottom = bar.tapeY + bar.tapeH * 0.5;

    if (bar.label && typeof ctx.fillText === "function") {
      ctx.font = "700 10px system-ui, sans-serif";
      ctx.fillStyle = "rgba(196, 214, 238, 0.58)";
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      ctx.fillText(bar.label, bar.tapeLeft, tapeTop - 22);
    }

    // Horizontal magnetic oxide tape bar body.
    ctx.fillStyle = "rgba(28, 22, 24, 0.9)";
    ctx.fillRect(bar.tapeLeft, tapeTop, bar.tapeSpan, bar.tapeH);

    // Subtle colored section strips along the top and bottom edges of the bar.
    for (let s = 0; s < bar.sourceSections.length; s += 1) {
      const sec = bar.sourceSections[s];
      const sx = bar.tapeLeft + (bar.tapeSpan * sec.start) / bar.sourceDuration;
      const sw = Math.max(
        1,
        (bar.tapeSpan * sec.duration) / bar.sourceDuration,
      );
      ctx.fillStyle = sectionHueColor(s, 0.5);
      ctx.fillRect(sx, tapeTop, sw, 2.5);
      ctx.fillRect(sx, tapeBottom - 2.5, sw, 2.5);
    }

    // Mirrored magnetic flux waveform centered inside the tape bar.
    const maxWaveHalf = Math.max(4, bar.tapeH * 0.4);
    for (let i = 0; i < bar.sourceBeats.length; i += 1) {
      const beat = bar.sourceBeats[i];
      const bx = bar.tapeLeft + (bar.tapeSpan * beat.start) / bar.sourceDuration;
      const bw = Math.max(
        1,
        (bar.tapeSpan * beat.duration) / bar.sourceDuration,
      );
      const halfH = Math.max(
        1,
        maxWaveHalf * Math.pow(clamp(beat.median_volume, 0, 1), 2.4) * 0.95,
      );
      ctx.fillStyle = "rgba(224, 162, 102, 0.36)";
      ctx.fillRect(bx, bar.tapeY - halfH, bw, halfH * 2);
    }

    // Crisp top and bottom metallic guide rails.
    ctx.strokeStyle = "rgba(210, 224, 245, 0.3)";
    ctx.lineWidth = 1;
    ctx.strokeRect(bar.tapeLeft, tapeTop, bar.tapeSpan, bar.tapeH);

    // Subtle jump routing arcs tucked underneath the tape bar.
    const arcAvailDrop = Math.max(14, bar.bandBottom - tapeBottom - 24);
    for (const voice of barVoices) {
      if (voice.isMain || state.beats.length < 2) continue;
      let maxDelta = 1;
      for (let i = 0; i < state.beats.length - 1; i += 1) {
        const cur = voice.targetAt(i);
        const next = voice.targetAt(i + 1);
        if (!cur || !next) continue;
        const delta = Math.abs(next.which - cur.which);
        if (delta > maxDelta) maxDelta = delta;
      }
      ctx.strokeStyle = colorWithAlpha(voice.color, 0.24);
      ctx.lineWidth = 1.3;
      for (let i = 1; i < state.beats.length - 1; i += 1) {
        const cur = voice.targetAt(i);
        const next = voice.targetAt(i + 1);
        if (!cur || !next || next.which - cur.which === 1) continue;
        const fromX =
          bar.tapeLeft + (bar.tapeSpan * cur.start) / bar.sourceDuration;
        const toX =
          bar.tapeLeft + (bar.tapeSpan * next.start) / bar.sourceDuration;
        const cx = (fromX + toX) * 0.5;
        const drop = Math.max(
          Math.min(10, arcAvailDrop),
          (Math.abs(next.which - cur.which) / maxDelta) * arcAvailDrop,
        );
        const cy = tapeBottom + drop * 1.65;
        ctx.beginPath();
        ctx.moveTo(fromX, tapeBottom + 1);
        ctx.quadraticCurveTo(cx, cy, toX, tapeBottom + 1);
        ctx.stroke();
      }
    }

    // Minimal time ruler ticks along the bottom of each bar band.
    if (typeof ctx.fillText === "function") {
      ctx.font = "500 9.5px system-ui, sans-serif";
      ctx.fillStyle = "rgba(186, 204, 232, 0.52)";
      ctx.textBaseline = "bottom";
      for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
        const tx = bar.tapeLeft + bar.tapeSpan * frac;
        ctx.textAlign =
          frac === 0 ? "left" : frac === 1 ? "right" : "center";
        ctx.fillText(
          formatTimeLabel(bar.sourceDuration * frac),
          tx,
          bar.bandBottom - 2,
        );
      }
    }
  }

  drawVoiceLegend(ctx, state.voices, 18, 18, Math.max(120, state.width - 36));
  ctx.restore();
}

/**
 * Renders the live glowing playheads, jump-snap sparks, unison lock ring,
 * and dual-bar sync tether along the simplified Tape Loop bar(s).
 */
function drawTapeLoopOverlay(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  const bars = computeTapeBarGeometries(state);
  if (bars.length === 0 || state.currentIndex < 0) {
    return;
  }

  const mainBeat = state.beats[state.currentIndex];
  const mainTime = mainBeat?.start ?? 0;

  ctx.save();

  const barLeadAnchors: Array<{ x: number; y: number; color: string } | null> =
    [];

  for (const bar of bars) {
    const barVoices = state.voices.filter(
      (v) => v.sourceIndex === bar.sourceIndex,
    );
    const tapeTop = bar.tapeY - bar.tapeH * 0.5;
    const tapeBottom = bar.tapeY + bar.tapeH * 0.5;
    const mainActiveIdx =
      bar.sourceIndex === 0 && !state.inFinishOut ? state.currentIndex : null;
    let unisonDetected = false;
    let leadAnchor: { x: number; y: number; color: string } | null = null;
    let aboveTier = 0;
    let belowTier = 0;

    for (let vIdx = 0; vIdx < barVoices.length; vIdx += 1) {
      const voice = barVoices[vIdx];
      if (voice.activeBeatIndex === null) continue;
      const activeBeat = voice.sourceBeats[voice.activeBeatIndex];
      if (!activeBeat) continue;

      const headX =
        bar.tapeLeft + (bar.tapeSpan * activeBeat.start) / bar.sourceDuration;
      const sliceW = Math.max(
        3,
        (bar.tapeSpan * activeBeat.duration) / bar.sourceDuration,
      );

      if (!leadAnchor) {
        leadAnchor = { x: headX, y: bar.tapeY, color: voice.color };
      }

      if (
        !voice.isMain &&
        mainActiveIdx !== null &&
        voice.activeBeatIndex === mainActiveIdx
      ) {
        unisonDetected = true;
      }

      // Live electric jump snap arc when this voice just leaped across the tape.
      if (!voice.isMain && !state.inFinishOut && state.currentIndex > 0) {
        const prevTarget = voice.targetAt(state.currentIndex - 1);
        const curTarget = voice.targetAt(state.currentIndex);
        if (
          prevTarget &&
          curTarget &&
          curTarget.which !== prevTarget.which + 1
        ) {
          const prevX =
            bar.tapeLeft +
            (bar.tapeSpan * prevTarget.start) / bar.sourceDuration;
          const jumpSpan = Math.abs(headX - prevX);
          const arcLift = clamp(jumpSpan * 0.22, 14, 40);
          const mountAbove = vIdx % 2 === 0;
          const anchorY = mountAbove ? tapeTop : tapeBottom;
          const ctrlY = mountAbove ? anchorY - arcLift : anchorY + arcLift;

          ctx.strokeStyle = colorWithAlpha(voice.color, 0.85);
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.moveTo(prevX, anchorY);
          ctx.quadraticCurveTo((prevX + headX) * 0.5, ctrlY, headX, anchorY);
          ctx.stroke();

          ctx.fillStyle = colorWithAlpha(voice.color, 0.34);
          ctx.beginPath();
          ctx.arc(headX, bar.tapeY, 13, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Illuminated tape slice and glowing vertical read-gap beam.
      ctx.fillStyle = colorWithAlpha(voice.color, 0.58);
      ctx.fillRect(headX, tapeTop + 1, sliceW, bar.tapeH - 2);

      ctx.strokeStyle = voice.color;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(headX, tapeTop - 2);
      ctx.lineTo(headX, tapeBottom + 2);
      ctx.stroke();

      // Alternate playhead markers above and below the bar so 2–8 voices stay legible.
      const mountAbove = vIdx % 2 === 0;
      const tier = mountAbove ? aboveTier++ : belowTier++;
      const stemLen = 8 + (tier % 2) * 12;
      const headH = 11;
      const headW = 14;
      const carriageY = mountAbove
        ? tapeTop - stemLen - headH
        : tapeBottom + stemLen;

      ctx.strokeStyle = colorWithAlpha(voice.color, 0.78);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(headX, mountAbove ? tapeTop : tapeBottom);
      ctx.lineTo(headX, mountAbove ? carriageY + headH : carriageY);
      ctx.stroke();

      ctx.fillStyle = "rgba(18, 24, 38, 0.94)";
      ctx.fillRect(headX - headW * 0.5, carriageY, headW, headH);
      ctx.strokeStyle = voice.color;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(headX - headW * 0.5, carriageY, headW, headH);

      const ledY = carriageY + headH * 0.5;
      ctx.fillStyle = colorWithAlpha(voice.color, 0.32);
      ctx.beginPath();
      ctx.arc(headX, ledY, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = voice.color;
      ctx.beginPath();
      ctx.arc(headX, ledY, 3.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(headX, ledY, 1.3, 0, Math.PI * 2);
      ctx.fill();

      if (typeof ctx.fillText === "function" && barVoices.length <= 6) {
        const tag = voice.isMain
          ? formatTimeLabel(activeBeat.start)
          : state.isDual && voice.sourceIndex === 1
            ? formatTimeLabel(activeBeat.start)
            : formatSignedTimeDelta(activeBeat.start - mainTime);
        const drawLeft = headX > bar.tapeRight - 56;
        ctx.font = "600 9.5px system-ui, sans-serif";
        ctx.textAlign = drawLeft ? "right" : "left";
        ctx.textBaseline = "middle";
        ctx.fillStyle = colorWithAlpha(voice.color, 0.95);
        ctx.fillText(
          tag,
          drawLeft ? headX - headW * 0.5 - 4 : headX + headW * 0.5 + 4,
          ledY,
        );
      }
    }

    if (unisonDetected && mainBeat) {
      const unisonX =
        bar.tapeLeft + (bar.tapeSpan * mainBeat.start) / bar.sourceDuration;
      ctx.strokeStyle = "rgba(255, 245, 196, 0.85)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(unisonX, bar.tapeY, bar.tapeH * 0.65, 0, Math.PI * 2);
      ctx.stroke();
    }

    barLeadAnchors.push(leadAnchor);
  }

  // Dual-bar sync tether linking Song 1 and Song 2 active lead heads.
  if (bars.length === 2 && barLeadAnchors[0] && barLeadAnchors[1]) {
    const a = barLeadAnchors[0];
    const b = barLeadAnchors[1];
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.34)";
    ctx.lineWidth = 1.6;
    if (typeof ctx.setLineDash === "function") {
      ctx.setLineDash([4, 4]);
    }
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

/**
 * Resolves a click on a Tape Loop bar directly to the target main beat.
 */
function hitTestTapeLoop(
  wx: number,
  wy: number,
  state: AutocanonizerRenderState,
): number | null {
  const bars = computeTapeBarGeometries(state);
  if (bars.length === 0 || state.beats.length === 0) {
    return null;
  }

  let bestBar = bars[0];
  let bestDist = Number.POSITIVE_INFINITY;
  for (const bar of bars) {
    const dist = Math.abs(wy - bar.tapeY);
    if (dist < bestDist) {
      bestDist = dist;
      bestBar = bar;
    }
  }

  if (
    wx < bestBar.tapeLeft - 14 ||
    wx > bestBar.tapeRight + 14 ||
    wy < bestBar.bandTop - 8 ||
    wy > bestBar.bandBottom + 8
  ) {
    return null;
  }

  const frac = clamp((wx - bestBar.tapeLeft) / bestBar.tapeSpan, 0, 1);
  const targetTime = frac * bestBar.sourceDuration;
  const localIdx = findBeatIndexByTime(bestBar.sourceBeats, targetTime);

  if (bestBar.sourceIndex === 0) {
    return clamp(localIdx, 0, state.beats.length - 1);
  }
  const bar2Voice = state.voices.find((v) => v.sourceIndex === 1);
  if (bar2Voice) {
    return findMainBeatForVoiceTarget(bar2Voice, localIdx, state.beats.length);
  }
  return clamp(
    Math.round(frac * (state.beats.length - 1)),
    0,
    state.beats.length - 1,
  );
}

// ============================================================================
// 5. Counterpoint Loom (Pitch-register silk ribbons weaving across playback)
// ============================================================================

const LOOM_PITCH_NAMES = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
] as const;

interface LoomBeatContour {
  register: number;
  pitchClass: number | null;
}

/**
 * Computes a normalized melodic pitch-register contour (`0..1`) and dominant
 * chroma pitch class (`0..11`) for each beat, smoothing gently within sections
 * and falling back cleanly when segment pitch metadata is absent.
 */
function computeLoomContours(
  beats: readonly CanonizerBeat[],
): LoomBeatContour[] {
  const n = beats.length;
  if (n === 0) {
    return [];
  }

  const rawRegisters = new Array<number>(n).fill(0.5);
  const pitchClasses = new Array<number | null>(n).fill(null);
  const brightnessVals: number[] = [];
  const rawBrightness = new Array<number | null>(n).fill(null);

  for (let i = 0; i < n; i += 1) {
    const beat = beats[i];
    const segs =
      Array.isArray(beat.overlappingSegments) &&
      beat.overlappingSegments.length > 0
        ? beat.overlappingSegments
        : beat.oseg
          ? [beat.oseg]
          : [];

    if (segs.length > 0) {
      const chroma = new Array<number>(12).fill(0);
      let chromaSum = 0;
      let brightSum = 0;
      let brightCount = 0;

      for (const seg of segs) {
        if (Array.isArray(seg.pitches) && seg.pitches.length >= 12) {
          for (let p = 0; p < 12; p += 1) {
            const val = Math.max(0, Number(seg.pitches[p]) || 0);
            chroma[p] += val;
            chromaSum += val;
          }
        }
        if (
          Array.isArray(seg.timbre) &&
          seg.timbre.length > 1 &&
          Number.isFinite(seg.timbre[1])
        ) {
          brightSum += seg.timbre[1];
          brightCount += 1;
        }
      }

      if (chromaSum > 1e-4) {
        let weightedPitch = 0;
        let bestClass = 0;
        let bestEnergy = -1;
        for (let p = 0; p < 12; p += 1) {
          weightedPitch += (p / 11) * chroma[p];
          if (chroma[p] > bestEnergy) {
            bestEnergy = chroma[p];
            bestClass = p;
          }
        }
        rawRegisters[i] = weightedPitch / chromaSum;
        pitchClasses[i] = bestClass;
      } else {
        rawRegisters[i] = clamp(beat.median_volume, 0, 1);
      }

      if (brightCount > 0) {
        const avgBright = brightSum / brightCount;
        rawBrightness[i] = avgBright;
        brightnessVals.push(avgBright);
      }
    } else {
      // Deterministic melodic fallback when test or minimal beats lack segments.
      const vol = clamp(beat.median_volume, 0, 1);
      const secWave = Math.sin((beat.section + 1) * 1.35 + beat.which * 0.42);
      rawRegisters[i] = clamp(0.45 * vol + 0.35 + 0.2 * secWave, 0.05, 0.95);
    }
  }

  // Blend normalized spectral brightness (timbre[1]) into chroma register so
  // bass vs. treble passages separate clearly across the vertical loom.
  if (brightnessVals.length >= 2) {
    let minB = Number.POSITIVE_INFINITY;
    let maxB = Number.NEGATIVE_INFINITY;
    for (const b of brightnessVals) {
      if (b < minB) minB = b;
      if (b > maxB) maxB = b;
    }
    const spanB = maxB - minB;
    if (spanB > 1e-4) {
      for (let i = 0; i < n; i += 1) {
        const b = rawBrightness[i];
        if (b !== null) {
          const normB = (b - minB) / spanB;
          rawRegisters[i] = rawRegisters[i] * 0.48 + normB * 0.52;
        }
      }
    }
  }

  // Light 3-beat triangular smoothing within each section for silk-like flow.
  const smoothed = new Array<number>(n);
  for (let i = 0; i < n; i += 1) {
    const sec = beats[i].section;
    let sum = rawRegisters[i] * 0.5;
    let weight = 0.5;
    if (i > 0 && beats[i - 1].section === sec) {
      sum += rawRegisters[i - 1] * 0.25;
      weight += 0.25;
    }
    if (i + 1 < n && beats[i + 1].section === sec) {
      sum += rawRegisters[i + 1] * 0.25;
      weight += 0.25;
    }
    smoothed[i] = sum / weight;
  }

  // Normalize song contour cleanly into [0.08, 0.92] so ribbons fill the loom.
  let minR = Number.POSITIVE_INFINITY;
  let maxR = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < n; i += 1) {
    if (smoothed[i] < minR) minR = smoothed[i];
    if (smoothed[i] > maxR) maxR = smoothed[i];
  }
  const spanR = maxR - minR;

  return smoothed.map((val, i) => ({
    register:
      spanR > 1e-4 ? 0.08 + ((val - minR) / spanR) * 0.84 : 0.5,
    pitchClass: pitchClasses[i],
  }));
}

function computeLoomBounds(state: AutocanonizerRenderState): PlotBounds {
  const left = 54;
  const right = Math.max(left + 60, state.width - 24);
  const top = 42;
  const bottom = Math.max(top + 64, state.height - 28);
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  };
}

function getLoomX(
  bounds: PlotBounds,
  mainIdx: number,
  totalBeats: number,
): number {
  const denom = Math.max(1, totalBeats - 1);
  return bounds.left + (clamp(mainIdx, 0, denom) / denom) * bounds.width;
}

function getLoomY(bounds: PlotBounds, register: number): number {
  return bounds.bottom - clamp(register, 0, 1) * bounds.height;
}

interface LoomRibbonSample {
  x: number;
  y: number;
  halfW: number;
}

/**
 * Strokes and fills a single contiguous variable-width silk ribbon segment
 * with subtle dark over/under weave casing so voice crossings read with depth.
 */
function drawLoomRibbonRun(
  ctx: CanvasRenderingContext2D,
  samples: readonly LoomRibbonSample[],
  color: string,
  fillAlpha: number,
  coreAlpha: number,
  coreWidth: number,
  withCasing: boolean,
): void {
  if (samples.length < 2) {
    return;
  }

  // Variable-width translucent silk body polygon.
  ctx.fillStyle = colorWithAlpha(color, fillAlpha);
  ctx.beginPath();
  ctx.moveTo(samples[0].x, samples[0].y - samples[0].halfW);
  for (let i = 1; i < samples.length; i += 1) {
    const prev = samples[i - 1];
    const cur = samples[i];
    const mx = (prev.x + cur.x) * 0.5;
    const my = (prev.y - prev.halfW + (cur.y - cur.halfW)) * 0.5;
    ctx.quadraticCurveTo(prev.x, prev.y - prev.halfW, mx, my);
  }
  const last = samples[samples.length - 1];
  ctx.lineTo(last.x, last.y - last.halfW);
  ctx.lineTo(last.x, last.y + last.halfW);
  for (let i = samples.length - 2; i >= 0; i -= 1) {
    const next = samples[i + 1];
    const cur = samples[i];
    const mx = (next.x + cur.x) * 0.5;
    const my = (next.y + next.halfW + (cur.y + cur.halfW)) * 0.5;
    ctx.quadraticCurveTo(next.x, next.y + next.halfW, mx, my);
  }
  ctx.lineTo(samples[0].x, samples[0].y + samples[0].halfW);
  if (typeof ctx.closePath === "function") {
    ctx.closePath();
  }
  ctx.fill();

  const traceCenterline = () => {
    ctx.beginPath();
    ctx.moveTo(samples[0].x, samples[0].y);
    for (let i = 1; i < samples.length; i += 1) {
      const prev = samples[i - 1];
      const cur = samples[i];
      ctx.quadraticCurveTo(
        prev.x,
        prev.y,
        (prev.x + cur.x) * 0.5,
        (prev.y + cur.y) * 0.5,
      );
    }
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
  };

  // Dark weave shadow casing makes pitch crossings clearly read as over/under.
  if (withCasing) {
    ctx.strokeStyle = "rgba(6, 10, 18, 0.5)";
    ctx.lineWidth = coreWidth + 2.2;
    traceCenterline();
  }

  // Luminous silk core filament.
  ctx.strokeStyle = colorWithAlpha(color, coreAlpha);
  ctx.lineWidth = coreWidth;
  traceCenterline();
}

/**
 * Renders the static Counterpoint Loom pitch-register warp grid and all
 * voice silk ribbons with shuttle-jump stitch arcs.
 */
function drawCounterpointLoomBase(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  if (state.beats.length === 0 || state.width <= 0 || state.height <= 0) {
    return;
  }
  const bounds = computeLoomBounds(state);
  const totalBeats = state.beats.length;
  const mainDur = Math.max(0.001, state.trackDuration);
  const mainContours = computeLoomContours(state.beats);
  const otherContours =
    state.otherBeats.length > 0 ? computeLoomContours(state.otherBeats) : [];

  ctx.save();

  // Alternating vertical section cloth bands.
  for (let s = 0; s < state.sections.length; s += 1) {
    const sec = state.sections[s];
    const x1 = bounds.left + (sec.start / mainDur) * bounds.width;
    const x2 =
      bounds.left + ((sec.start + sec.duration) / mainDur) * bounds.width;
    ctx.fillStyle =
      s % 2 === 0
        ? "rgba(255, 255, 255, 0.02)"
        : "rgba(255, 255, 255, 0.045)";
    ctx.fillRect(x1, bounds.top, Math.max(1, x2 - x1), bounds.height);
  }

  // Horizontal warp threads representing harmonic pitch register bands.
  const warpTicks: ReadonlyArray<{ frac: number; label: string }> = [
    { frac: 0.9, label: "High ↑" },
    { frac: 0.7, label: "Upper" },
    { frac: 0.5, label: "Mid" },
    { frac: 0.3, label: "Lower" },
    { frac: 0.1, label: "Low ↓" },
  ];
  for (const tick of warpTicks) {
    const y = getLoomY(bounds, tick.frac);
    ctx.strokeStyle =
      tick.frac === 0.5
        ? "rgba(255, 255, 255, 0.12)"
        : "rgba(255, 255, 255, 0.06)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(bounds.left, y);
    ctx.lineTo(bounds.right, y);
    ctx.stroke();

    if (typeof ctx.fillText === "function") {
      ctx.font = "500 10px system-ui, sans-serif";
      ctx.fillStyle = "rgba(200, 214, 235, 0.62)";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(tick.label, bounds.left - 8, y);
    }
  }

  // Draw voice ribbons from background branches forward so Blue weaves on top.
  const maxHalfW = state.voices.length >= 6 ? 5.5 : 8.5;
  const minHalfW = state.voices.length >= 6 ? 1.2 : 1.7;

  for (let vIdx = state.voices.length - 1; vIdx >= 0; vIdx -= 1) {
    const voice = state.voices[vIdx];
    const contours = voice.sourceIndex === 1 ? otherContours : mainContours;
    if (contours.length === 0) continue;

    let currentRun: LoomRibbonSample[] = [];
    let prevWhich: number | null = null;
    let prevPt: LoomRibbonSample | null = null;

    const flushRun = () => {
      if (currentRun.length >= 2) {
        drawLoomRibbonRun(
          ctx,
          currentRun,
          voice.color,
          voice.isMain ? 0.22 : 0.17,
          voice.isMain ? 0.86 : 0.72,
          voice.isMain ? 2.1 : 1.5,
          true,
        );
      }
      currentRun = [];
    };

    for (let i = 0; i < totalBeats; i += 1) {
      const target = voice.targetAt(i);
      if (!target) {
        flushRun();
        prevWhich = null;
        prevPt = null;
        continue;
      }
      const contour =
        contours[clamp(target.which, 0, contours.length - 1)] ?? contours[0];
      const vol = Math.pow(clamp(target.median_volume, 0, 1), 1.6);
      const sample: LoomRibbonSample = {
        x: getLoomX(bounds, i, totalBeats),
        y: getLoomY(bounds, contour.register),
        halfW: minHalfW + vol * (maxHalfW - minHalfW),
      };

      const isJump =
        !voice.isMain &&
        prevWhich !== null &&
        target.which !== prevWhich + 1;
      if (isJump) {
        flushRun();
        // Delicate dashed shuttle-jump stitch linking cut to new melodic entry.
        if (prevPt) {
          ctx.save();
          ctx.strokeStyle = colorWithAlpha(voice.color, 0.34);
          ctx.lineWidth = 1.1;
          if (typeof ctx.setLineDash === "function") {
            ctx.setLineDash([3, 3]);
          }
          ctx.beginPath();
          ctx.moveTo(prevPt.x, prevPt.y);
          ctx.quadraticCurveTo(
            (prevPt.x + sample.x) * 0.5,
            Math.min(prevPt.y, sample.y) - 10,
            sample.x,
            sample.y,
          );
          ctx.stroke();
          ctx.restore();

          // Tiny shuttle knot diamond at the entry beat.
          ctx.fillStyle = colorWithAlpha(voice.color, 0.65);
          ctx.beginPath();
          ctx.moveTo(sample.x, sample.y - 3);
          ctx.lineTo(sample.x + 3, sample.y);
          ctx.lineTo(sample.x, sample.y + 3);
          ctx.lineTo(sample.x - 3, sample.y);
          if (typeof ctx.closePath === "function") {
            ctx.closePath();
          }
          ctx.fill();
        }
      }

      currentRun.push(sample);
      prevWhich = target.which;
      prevPt = sample;
    }
    flushRun();
  }

  // Loom frame border, axis caption, and voice legend.
  ctx.strokeStyle = "rgba(255, 255, 255, 0.1)";
  ctx.lineWidth = 1;
  ctx.strokeRect(bounds.left, bounds.top, bounds.width, bounds.height);

  if (typeof ctx.fillText === "function") {
    ctx.font = "600 10px system-ui, sans-serif";
    ctx.fillStyle = "rgba(200, 214, 235, 0.55)";
    ctx.textAlign = "right";
    ctx.textBaseline = "top";
    ctx.fillText("Playback Timeline →", bounds.right, bounds.bottom + 8);
  }
  drawVoiceLegend(ctx, state.voices, bounds.left, 18, bounds.width);

  ctx.restore();
}

/**
 * Renders the live Counterpoint Loom shuttle reed bar, glowing recent weave
 * trails, harmonic convergence shimmers, and staggered pitch-class badges.
 */
function drawCounterpointLoomOverlay(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  if (state.beats.length === 0 || state.currentIndex < 0) {
    return;
  }
  const bounds = computeLoomBounds(state);
  const totalBeats = state.beats.length;
  const scanX = getLoomX(bounds, state.currentIndex, totalBeats);
  const mainContours = computeLoomContours(state.beats);
  const otherContours =
    state.otherBeats.length > 0 ? computeLoomContours(state.otherBeats) : [];

  ctx.save();

  // Vertical live loom shuttle reed bar.
  ctx.strokeStyle = "rgba(255, 255, 255, 0.32)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(scanX, bounds.top);
  ctx.lineTo(scanX, bounds.bottom);
  ctx.stroke();

  const trailLen = 22;
  const maxHalfW = state.voices.length >= 6 ? 6.2 : 9.4;
  const minHalfW = state.voices.length >= 6 ? 1.5 : 2.1;

  const activeNodes: Array<{
    x: number;
    y: number;
    color: string;
    pitchClass: number | null;
    label: string;
    isMain: boolean;
  }> = [];

  for (const voice of state.voices) {
    const contours = voice.sourceIndex === 1 ? otherContours : mainContours;
    if (contours.length === 0) continue;

    // Brightly illuminate the recently woven ribbon tail behind the shuttle bar.
    if (!state.inFinishOut) {
      const startTrail = Math.max(0, state.currentIndex - trailLen);
      let run: LoomRibbonSample[] = [];
      let prevWhich: number | null = null;

      const flushGlowRun = () => {
        if (run.length >= 2) {
          drawLoomRibbonRun(
            ctx,
            run,
            voice.color,
            0.34,
            0.96,
            voice.isMain ? 3.2 : 2.5,
            false,
          );
        }
        run = [];
      };

      for (let i = startTrail; i <= state.currentIndex; i += 1) {
        const target = voice.targetAt(i);
        if (!target) {
          flushGlowRun();
          prevWhich = null;
          continue;
        }
        if (
          !voice.isMain &&
          prevWhich !== null &&
          target.which !== prevWhich + 1
        ) {
          flushGlowRun();
        }
        const contour =
          contours[clamp(target.which, 0, contours.length - 1)] ?? contours[0];
        const vol = Math.pow(clamp(target.median_volume, 0, 1), 1.6);
        run.push({
          x: getLoomX(bounds, i, totalBeats),
          y: getLoomY(bounds, contour.register),
          halfW: minHalfW + vol * (maxHalfW - minHalfW),
        });
        prevWhich = target.which;
      }
      flushGlowRun();
    }

    if (voice.activeBeatIndex !== null) {
      const contour =
        contours[clamp(voice.activeBeatIndex, 0, contours.length - 1)] ??
        contours[0];
      const y = getLoomY(bounds, contour.register);
      const noteName =
        contour.pitchClass !== null
          ? LOOM_PITCH_NAMES[contour.pitchClass]
          : null;
      const activeBeat = voice.sourceBeats[voice.activeBeatIndex];
      const label = noteName
        ? `${voice.shortLabel} · ${noteName}`
        : activeBeat
          ? formatTimeLabel(activeBeat.start)
          : voice.shortLabel;
      activeNodes.push({
        x: scanX,
        y,
        color: voice.color,
        pitchClass: contour.pitchClass,
        label,
        isMain: voice.isMain,
      });
    }
  }

  // Luminous vertical chord thread linking all active voices on the shuttle bar.
  if (activeNodes.length >= 2) {
    const minY = Math.min(...activeNodes.map((n) => n.y));
    const maxY = Math.max(...activeNodes.map((n) => n.y));
    ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(scanX, minY);
    ctx.lineTo(scanX, maxY);
    ctx.stroke();

    // Harmonic convergence shimmers when two active voices share chroma or cross tightly.
    for (let i = 0; i < activeNodes.length; i += 1) {
      for (let j = i + 1; j < activeNodes.length; j += 1) {
        const a = activeNodes[i];
        const b = activeNodes[j];
        const sameChroma =
          a.pitchClass !== null && a.pitchClass === b.pitchClass;
        const tightCrossing = Math.abs(a.y - b.y) <= 14;
        if (!sameChroma && !tightCrossing) continue;
        const midY = (a.y + b.y) * 0.5;
        ctx.fillStyle = "rgba(255, 244, 198, 0.24)";
        ctx.beginPath();
        ctx.arc(scanX, midY, 12, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "rgba(255, 246, 210, 0.78)";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(scanX, midY - 6);
        ctx.lineTo(scanX + 6, midY);
        ctx.lineTo(scanX, midY + 6);
        ctx.lineTo(scanX - 6, midY);
        if (typeof ctx.closePath === "function") {
          ctx.closePath();
        }
        ctx.stroke();
      }
    }
  }

  // Sort active nodes vertically to stagger pitch labels cleanly without collisions.
  const sortedNodes = [...activeNodes].sort((a, b) => a.y - b.y);
  const drawLeft = scanX > bounds.right - 92;
  let lastLabelY = Number.NEGATIVE_INFINITY;

  for (const node of sortedNodes) {
    ctx.fillStyle = colorWithAlpha(node.color, 0.3);
    ctx.beginPath();
    ctx.arc(node.x, node.y, node.isMain ? 11 : 9, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = node.color;
    ctx.beginPath();
    ctx.arc(node.x, node.y, node.isMain ? 5.8 : 4.8, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(node.x, node.y, 2.1, 0, Math.PI * 2);
    ctx.fill();

    if (typeof ctx.fillText === "function") {
      const labelY = clamp(
        Math.max(node.y, lastLabelY + 13),
        bounds.top + 8,
        bounds.bottom - 8,
      );
      lastLabelY = labelY;
      ctx.font = "600 10px system-ui, sans-serif";
      ctx.textAlign = drawLeft ? "right" : "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = colorWithAlpha(node.color, 0.95);
      ctx.fillText(node.label, drawLeft ? node.x - 10 : node.x + 10, labelY);
    }
  }

  ctx.restore();
}

/**
 * Resolves a click on the Counterpoint Loom linearly to the target main beat.
 */
function hitTestCounterpointLoom(
  wx: number,
  wy: number,
  state: AutocanonizerRenderState,
): number | null {
  if (state.beats.length === 0) {
    return null;
  }
  const bounds = computeLoomBounds(state);
  if (
    wx < bounds.left - 16 ||
    wx > bounds.right + 16 ||
    wy < bounds.top - 12 ||
    wy > bounds.bottom + 12
  ) {
    return null;
  }
  const frac = clamp((wx - bounds.left) / Math.max(1, bounds.width), 0, 1);
  return Math.round(frac * (state.beats.length - 1));
}

// ============================================================================
// 6. Harmony Mandala (Circle-of-Fifths 12-spoke chroma radar)
// ============================================================================

const CIRCLE_OF_FIFTHS_ORDER = [0, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10, 5] as const;

interface MandalaGeometry {
  cx: number;
  cy: number;
  outerR: number;
  innerR: number;
}

function computeMandalaGeometry(
  state: AutocanonizerRenderState,
): MandalaGeometry | null {
  if (state.width <= 0 || state.height <= 0 || state.beats.length === 0) {
    return null;
  }
  const cx = state.width * 0.5;
  const cy = state.height * 0.53;
  const outerR = Math.max(
    44,
    Math.min(state.width * 0.36, state.height * 0.39),
  );
  return {
    cx,
    cy,
    outerR,
    innerR: Math.max(18, outerR * 0.24),
  };
}

/**
 * Extracts a normalized 12-bin chroma vector (`0..1` per pitch class `C..B`)
 * from a beat's segments, falling back to a clean synthetic triad when segment
 * pitch arrays are absent.
 */
function extractBeatChromaVector(beat: CanonizerBeat): number[] {
  const chroma = new Array<number>(12).fill(0);
  const segs =
    Array.isArray(beat.overlappingSegments) &&
    beat.overlappingSegments.length > 0
      ? beat.overlappingSegments
      : beat.oseg
        ? [beat.oseg]
        : [];
  let maxVal = 0;

  if (segs.length > 0) {
    for (const seg of segs) {
      if (Array.isArray(seg.pitches) && seg.pitches.length >= 12) {
        for (let p = 0; p < 12; p += 1) {
          chroma[p] += Math.max(0, Number(seg.pitches[p]) || 0);
        }
      }
    }
    for (let p = 0; p < 12; p += 1) {
      if (chroma[p] > maxVal) maxVal = chroma[p];
    }
  }

  if (maxVal > 1e-4) {
    for (let p = 0; p < 12; p += 1) {
      chroma[p] = clamp(chroma[p] / maxVal, 0, 1);
    }
    return chroma;
  }

  // Deterministic triad fallback when beats lack segment chroma data.
  const root = (beat.section * 5 + beat.which * 2) % 12;
  const vol = clamp(beat.median_volume, 0.25, 1);
  chroma[root] = vol;
  chroma[(root + 4) % 12] = vol * 0.72;
  chroma[(root + 7) % 12] = vol * 0.85;
  return chroma;
}

/**
 * Computes cosine similarity (`0..1`) between two 12-bin chroma vectors.
 */
function chromaCosineSimilarity(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < 12; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA * normB);
  return denom > 1e-5 ? clamp(dot / denom, 0, 1) : 0;
}

/**
 * Renders the static Circle-of-Fifths radar grid, pitch-class labels, and a
 * faint track-wide average harmonic footprint.
 */
function drawHarmonyMandalaBase(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  const geo = computeMandalaGeometry(state);
  if (!geo) {
    return;
  }
  const { cx, cy, outerR, innerR } = geo;

  ctx.save();

  // Concentric radar rings.
  ctx.fillStyle = "rgba(8, 12, 22, 0.45)";
  ctx.beginPath();
  ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
  ctx.fill();

  for (const frac of [0.25, 0.5, 0.75, 1]) {
    const r = innerR + (outerR - innerR) * frac;
    ctx.strokeStyle =
      frac === 1 ? "rgba(255, 255, 255, 0.18)" : "rgba(255, 255, 255, 0.08)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  // 12 radial spokes arranged in Circle-of-Fifths order.
  for (let spoke = 0; spoke < 12; spoke += 1) {
    const angle = -Math.PI / 2 + (spoke / 12) * Math.PI * 2;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.09)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx + cosA * innerR, cy + sinA * innerR);
    ctx.lineTo(cx + cosA * outerR, cy + sinA * outerR);
    ctx.stroke();

    if (typeof ctx.fillText === "function") {
      const pitchIdx = CIRCLE_OF_FIFTHS_ORDER[spoke];
      const labelR = outerR + 14;
      ctx.font = "600 10.5px system-ui, sans-serif";
      ctx.fillStyle = "rgba(210, 224, 246, 0.72)";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        LOOM_PITCH_NAMES[pitchIdx],
        cx + cosA * labelR,
        cy + sinA * labelR,
      );
    }
  }

  // Song-wide average chroma footprint ghost polygon.
  const avgChroma = new Array<number>(12).fill(0);
  const sampleStep = Math.max(1, Math.floor(state.beats.length / 120));
  let sampleCount = 0;
  for (let i = 0; i < state.beats.length; i += sampleStep) {
    const vec = extractBeatChromaVector(state.beats[i]);
    for (let p = 0; p < 12; p += 1) {
      avgChroma[p] += vec[p];
    }
    sampleCount += 1;
  }
  if (sampleCount > 0) {
    let maxAvg = 0;
    for (let p = 0; p < 12; p += 1) {
      avgChroma[p] /= sampleCount;
      if (avgChroma[p] > maxAvg) maxAvg = avgChroma[p];
    }
    if (maxAvg > 1e-4) {
      ctx.fillStyle = "rgba(170, 206, 255, 0.08)";
      ctx.strokeStyle = "rgba(170, 206, 255, 0.18)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let spoke = 0; spoke < 12; spoke += 1) {
        const pitchIdx = CIRCLE_OF_FIFTHS_ORDER[spoke];
        const angle = -Math.PI / 2 + (spoke / 12) * Math.PI * 2;
        const r = innerR + (avgChroma[pitchIdx] / maxAvg) * (outerR - innerR) * 0.85;
        const px = cx + Math.cos(angle) * r;
        const py = cy + Math.sin(angle) * r;
        if (spoke === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      if (typeof ctx.closePath === "function") {
        ctx.closePath();
      }
      ctx.fill();
      ctx.stroke();
    }
  }

  drawVoiceLegend(ctx, state.voices, 18, 20, Math.max(120, state.width * 0.34));
  ctx.restore();
}

/**
 * Renders live per-voice chroma polygons, white-gold consonance petals where
 * active voices lock onto shared pitch classes, and a center harmony readout.
 */
function drawHarmonyMandalaOverlay(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  const geo = computeMandalaGeometry(state);
  if (!geo || state.currentIndex < 0) {
    return;
  }
  const { cx, cy, outerR, innerR } = geo;
  const spanR = outerR - innerR;

  ctx.save();

  const activeProfiles: Array<{
    voice: AutocanonizerVoiceDescriptor;
    chroma: number[];
    dominantSpoke: number;
    dominantPitch: number;
  }> = [];

  for (const voice of state.voices) {
    if (voice.activeBeatIndex === null) continue;
    const beat = voice.sourceBeats[voice.activeBeatIndex];
    if (!beat) continue;
    const chroma = extractBeatChromaVector(beat);
    let dominantPitch = 0;
    let bestVal = -1;
    for (let p = 0; p < 12; p += 1) {
      if (chroma[p] > bestVal) {
        bestVal = chroma[p];
        dominantPitch = p;
      }
    }
    const dominantSpoke = CIRCLE_OF_FIFTHS_ORDER.indexOf(
      dominantPitch as (typeof CIRCLE_OF_FIFTHS_ORDER)[number],
    );
    activeProfiles.push({
      voice,
      chroma,
      dominantSpoke: dominantSpoke >= 0 ? dominantSpoke : 0,
      dominantPitch,
    });
  }

  // Draw secondary polygons first so Blue's harmonic contour remains crisp on top.
  const orderedProfiles = [...activeProfiles].reverse();
  for (const entry of orderedProfiles) {
    const fillAlpha = activeProfiles.length >= 5 ? 0.12 : 0.18;
    ctx.fillStyle = colorWithAlpha(entry.voice.color, fillAlpha);
    ctx.strokeStyle = colorWithAlpha(
      entry.voice.color,
      entry.voice.isMain ? 0.94 : 0.78,
    );
    ctx.lineWidth = entry.voice.isMain ? 2.4 : 1.7;
    ctx.beginPath();
    for (let spoke = 0; spoke < 12; spoke += 1) {
      const pitchIdx = CIRCLE_OF_FIFTHS_ORDER[spoke];
      const angle = -Math.PI / 2 + (spoke / 12) * Math.PI * 2;
      const r = innerR + entry.chroma[pitchIdx] * spanR;
      const px = cx + Math.cos(angle) * r;
      const py = cy + Math.sin(angle) * r;
      if (spoke === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    if (typeof ctx.closePath === "function") {
      ctx.closePath();
    }
    ctx.fill();
    ctx.stroke();
  }

  // Highlight shared harmonic lock spokes where 2+ voices strongly reinforce a pitch.
  if (activeProfiles.length >= 2) {
    const overlapSpokes: number[] = [];
    for (let spoke = 0; spoke < 12; spoke += 1) {
      const pitchIdx = CIRCLE_OF_FIFTHS_ORDER[spoke];
      const energies = activeProfiles
        .map((p) => p.chroma[pitchIdx])
        .sort((a, b) => b - a);
      const secondStrongest = energies[1] ?? 0;
      overlapSpokes.push(secondStrongest);
      if (secondStrongest >= 0.45) {
        const angle = -Math.PI / 2 + (spoke / 12) * Math.PI * 2;
        const r = innerR + secondStrongest * spanR;
        const x1 = cx + Math.cos(angle) * innerR;
        const y1 = cy + Math.sin(angle) * innerR;
        const x2 = cx + Math.cos(angle) * r;
        const y2 = cy + Math.sin(angle) * r;
        ctx.strokeStyle = `rgba(255, 248, 214, ${(0.28 + secondStrongest * 0.62).toFixed(3)})`;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
    }

    // Translucent white-gold consonance inner polygon showing shared harmonic mass.
    ctx.fillStyle = "rgba(255, 250, 224, 0.16)";
    ctx.beginPath();
    for (let spoke = 0; spoke < 12; spoke += 1) {
      const angle = -Math.PI / 2 + (spoke / 12) * Math.PI * 2;
      const r = innerR + overlapSpokes[spoke] * spanR;
      const px = cx + Math.cos(angle) * r;
      const py = cy + Math.sin(angle) * r;
      if (spoke === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    if (typeof ctx.closePath === "function") {
      ctx.closePath();
    }
    ctx.fill();
  }

  // Peak-pitch glowing orbs on each active voice's strongest spoke.
  for (const entry of activeProfiles) {
    const angle = -Math.PI / 2 + (entry.dominantSpoke / 12) * Math.PI * 2;
    const r = innerR + entry.chroma[entry.dominantPitch] * spanR;
    const px = cx + Math.cos(angle) * r;
    const py = cy + Math.sin(angle) * r;

    ctx.fillStyle = colorWithAlpha(entry.voice.color, 0.3);
    ctx.beginPath();
    ctx.arc(px, py, 9.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = entry.voice.color;
    ctx.beginPath();
    ctx.arc(px, py, 4.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(px, py, 2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Center hub consonance score and dominant pitch readout.
  ctx.fillStyle = "rgba(10, 14, 24, 0.9)";
  ctx.beginPath();
  ctx.arc(cx, cy, innerR - 1, 0, Math.PI * 2);
  ctx.fill();

  if (typeof ctx.fillText === "function" && innerR >= 20) {
    const mainProfile = activeProfiles.find((p) => p.voice.isMain) ?? activeProfiles[0];
    const others = activeProfiles.filter((p) => p !== mainProfile);
    let syncPct: number | null = null;
    if (mainProfile && others.length > 0) {
      let sum = 0;
      for (const other of others) {
        sum += chromaCosineSimilarity(mainProfile.chroma, other.chroma);
      }
      syncPct = Math.round((sum / others.length) * 100);
    }

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "rgba(240, 246, 255, 0.92)";
    ctx.font = "700 12px system-ui, sans-serif";
    ctx.fillText(
      mainProfile ? LOOM_PITCH_NAMES[mainProfile.dominantPitch] : "—",
      cx,
      cy - 5,
    );
    ctx.fillStyle = "rgba(186, 206, 236, 0.76)";
    ctx.font = "600 9.5px system-ui, sans-serif";
    ctx.fillText(
      syncPct !== null ? `${syncPct}% SYNC` : `${activeProfiles.length} ACTIVE`,
      cx,
      cy + 8,
    );
  }

  ctx.restore();
}

/**
 * Resolves a click on the Harmony Mandala wheel by clock angle to the main beat.
 */
function hitTestHarmonyMandala(
  wx: number,
  wy: number,
  state: AutocanonizerRenderState,
): number | null {
  const geo = computeMandalaGeometry(state);
  if (!geo || state.beats.length === 0) {
    return null;
  }
  const dist = Math.hypot(wx - geo.cx, wy - geo.cy);
  if (dist < 8 || dist > geo.outerR + 30) {
    return null;
  }
  let angle = Math.atan2(wy - geo.cy, wx - geo.cx) + Math.PI / 2;
  if (angle < 0) angle += Math.PI * 2;
  const targetTime = clamp(
    (angle / (Math.PI * 2)) * Math.max(0.001, state.trackDuration),
    0,
    state.trackDuration,
  );
  return findBeatIndexByTime(state.beats, targetTime);
}

// ============================================================================
// 7. Stereo Soundstage (Spatial concert stage driven by live pan, gain & offset)
// ============================================================================

interface SoundstageGeometry {
  cx: number;
  listenerY: number;
  minR: number;
  maxR: number;
  maxSpreadAngle: number;
  maxAbsOffsetSec: number;
}

function computeSoundstageGeometry(
  state: AutocanonizerRenderState,
): SoundstageGeometry | null {
  if (state.width <= 0 || state.height <= 0 || state.beats.length === 0) {
    return null;
  }
  const cx = state.width * 0.5;
  const listenerY = state.height - 34;
  const maxR = Math.max(
    56,
    Math.min(state.width * 0.44, state.height - 78),
  );
  const minR = Math.max(28, maxR * 0.24);

  let maxAbs = 10;
  for (const voice of state.voices) {
    if (voice.isMain) continue;
    const step = Math.max(1, Math.floor(state.beats.length / 80));
    for (let i = 0; i < state.beats.length; i += step) {
      const mb = state.beats[i];
      const target = voice.targetAt(i);
      if (!mb || !target) continue;
      const absDelta = Math.abs(target.start - mb.start);
      if (absDelta > maxAbs) maxAbs = absDelta;
    }
  }

  return {
    cx,
    listenerY,
    minR,
    maxR,
    maxSpreadAngle: (72 * Math.PI) / 180,
    maxAbsOffsetSec: Math.max(10, Math.ceil(maxAbs / 10) * 10),
  };
}

function formatPanBadge(pan: number): string {
  const pct = Math.round(Math.abs(pan) * 100);
  if (pct < 4) return "C";
  return pan < 0 ? `L${pct}` : `R${pct}`;
}

/**
 * Renders the semicircular Stereo Soundstage floor arcs, L/C/R stereo rays,
 * and bottom-center listener marker.
 */
function drawStereoSoundstageBase(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  const geo = computeSoundstageGeometry(state);
  if (!geo) {
    return;
  }
  const { cx, listenerY, minR, maxR, maxSpreadAngle } = geo;
  const startAngle = -Math.PI / 2 - maxSpreadAngle;
  const endAngle = -Math.PI / 2 + maxSpreadAngle;

  ctx.save();

  // Semicircular concert stage floor fill.
  ctx.fillStyle = "rgba(8, 13, 24, 0.5)";
  ctx.beginPath();
  ctx.moveTo(cx, listenerY);
  ctx.arc(cx, listenerY, maxR, startAngle, endAngle);
  if (typeof ctx.closePath === "function") {
    ctx.closePath();
  }
  ctx.fill();

  // Concentric acoustic depth rings (foreground -> deep stage).
  for (const frac of [0, 0.33, 0.66, 1]) {
    const r = minR + (maxR - minR) * frac;
    ctx.strokeStyle =
      frac === 1 ? "rgba(255, 255, 255, 0.18)" : "rgba(255, 255, 255, 0.08)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, listenerY, r, startAngle, endAngle);
    ctx.stroke();
  }

  // Stereo pan angle rays (L, L50, C, R50, R).
  const raySpecs: ReadonlyArray<{ pan: number; label: string }> = [
    { pan: -1, label: "L" },
    { pan: -0.5, label: "L50" },
    { pan: 0, label: "C" },
    { pan: 0.5, label: "R50" },
    { pan: 1, label: "R" },
  ];
  for (const spec of raySpecs) {
    const angle = -Math.PI / 2 + spec.pan * maxSpreadAngle;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    ctx.strokeStyle =
      spec.pan === 0
        ? "rgba(255, 255, 255, 0.14)"
        : "rgba(255, 255, 255, 0.07)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx + cosA * minR, listenerY + sinA * minR);
    ctx.lineTo(cx + cosA * maxR, listenerY + sinA * maxR);
    ctx.stroke();

    if (typeof ctx.fillText === "function") {
      const labelR = maxR + 13;
      ctx.font = "600 10px system-ui, sans-serif";
      ctx.fillStyle = "rgba(200, 216, 240, 0.68)";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(spec.label, cx + cosA * labelR, listenerY + sinA * labelR);
    }
  }

  // Bottom-center listener head & headphone arc icon.
  ctx.fillStyle = "rgba(200, 218, 245, 0.2)";
  ctx.beginPath();
  ctx.arc(cx, listenerY, 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(220, 234, 255, 0.72)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, listenerY, 14, -Math.PI * 0.85, -Math.PI * 0.15);
  ctx.stroke();
  if (typeof ctx.fillText === "function") {
    ctx.font = "600 9.5px system-ui, sans-serif";
    ctx.fillStyle = "rgba(190, 208, 236, 0.62)";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText("LISTENER", cx, listenerY + 13);
  }

  drawVoiceLegend(ctx, state.voices, 18, 18, Math.max(120, state.width - 36));
  ctx.restore();
}

/**
 * Renders live spatial voice orbs on the Stereo Soundstage positioned by
 * real stereo pan, mix gain, and canon time offset, with loudness ripples and
 * unison beams.
 */
function drawStereoSoundstageOverlay(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  const geo = computeSoundstageGeometry(state);
  if (!geo) {
    return;
  }
  const { cx, listenerY, minR, maxR, maxSpreadAngle, maxAbsOffsetSec } = geo;
  const mainBeat =
    state.currentIndex >= 0 ? state.beats[state.currentIndex] : undefined;
  const mainTime = mainBeat?.start ?? 0;

  ctx.save();

  const placed: Array<{
    voice: AutocanonizerVoiceDescriptor;
    x: number;
    y: number;
    pan: number;
    gain: number;
    vol: number;
    active: boolean;
    inUnison: boolean;
    offsetSec: number;
  }> = [];

  const totalVoices = Math.max(1, state.voices.length);
  for (let vIdx = 0; vIdx < state.voices.length; vIdx += 1) {
    const voice = state.voices[vIdx];
    const pan = clamp(voice.pan ?? 0, -1, 1);
    const gain = clamp(voice.gain ?? 1, 0, 2);
    const activeBeat =
      state.currentIndex >= 0 && voice.activeBeatIndex !== null
        ? voice.sourceBeats[voice.activeBeatIndex]
        : null;
    const active = Boolean(activeBeat) && gain > 0;
    const offsetSec =
      activeBeat && !voice.isMain ? activeBeat.start - mainTime : 0;
    const inUnison =
      active &&
      !voice.isMain &&
      voice.sourceIndex === 0 &&
      !state.inFinishOut &&
      voice.activeBeatIndex === state.currentIndex;

    // Gentle fan offset only when pan is dead-center so stacked mono voices stay distinguishable.
    const centeredFan =
      Math.abs(pan) < 0.03 && totalVoices > 1
        ? ((vIdx / (totalVoices - 1)) - 0.5) * 0.24
        : 0;
    const effectivePan = clamp(pan + centeredFan, -1, 1);
    const angle = -Math.PI / 2 + effectivePan * maxSpreadAngle;

    // Depth: louder gain pulls forward; larger canon offset pushes deeper into the room.
    const offsetNorm = voice.isMain
      ? 0.08
      : clamp(Math.abs(offsetSec) / maxAbsOffsetSec, 0.14, 0.94);
    const gainPull = clamp((gain - 1) * 0.18, -0.15, 0.18);
    const depthFrac = active
      ? clamp(offsetNorm - gainPull, 0.08, 0.96)
      : 0.96;
    const r = minR + depthFrac * (maxR - minR);
    const x = cx + Math.cos(angle) * r;
    const y = listenerY + Math.sin(angle) * r;

    placed.push({
      voice,
      x,
      y,
      pan,
      gain,
      vol: activeBeat ? clamp(activeBeat.median_volume, 0.1, 1) : 0.15,
      active,
      inUnison,
      offsetSec,
    });
  }

  const mainNode = placed.find((p) => p.voice.isMain && p.active);

  // Sightline rays from listener and stereo tethers between Blue and active canon voices.
  for (const node of placed) {
    if (!node.active) continue;
    ctx.strokeStyle = colorWithAlpha(
      node.voice.color,
      clamp(0.14 + node.gain * 0.14, 0.1, 0.42),
    );
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(cx, listenerY);
    ctx.lineTo(node.x, node.y);
    ctx.stroke();

    if (mainNode && node !== mainNode) {
      ctx.strokeStyle = node.inUnison
        ? "rgba(255, 248, 206, 0.82)"
        : colorWithAlpha(node.voice.color, 0.36);
      ctx.lineWidth = node.inUnison ? 2.4 : 1.3;
      ctx.beginPath();
      ctx.moveTo(mainNode.x, mainNode.y);
      ctx.lineTo(node.x, node.y);
      ctx.stroke();
    }
  }

  // Pulsing wavefront ripples + glowing voice orbs + pan/offset tags.
  for (const node of placed) {
    const baseR = node.active
      ? clamp(6 + node.vol * 7 * Math.sqrt(Math.max(0.25, node.gain)), 6, 17)
      : 5;

    if (node.active) {
      // Two acoustic wavefront ripples scaling with live beat loudness.
      for (const mult of [1.75, 2.5]) {
        ctx.strokeStyle = colorWithAlpha(
          node.voice.color,
          mult < 2 ? 0.36 : 0.16,
        );
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(node.x, node.y, baseR * mult, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    ctx.fillStyle = colorWithAlpha(
      node.voice.color,
      node.active ? 0.32 : 0.12,
    );
    ctx.beginPath();
    ctx.arc(node.x, node.y, baseR * 1.4, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = node.active
      ? node.voice.color
      : colorWithAlpha(node.voice.color, 0.35);
    ctx.beginPath();
    ctx.arc(node.x, node.y, baseR, 0, Math.PI * 2);
    ctx.fill();

    if (node.active) {
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(node.x, node.y, Math.max(2, baseR * 0.34), 0, Math.PI * 2);
      ctx.fill();
    }

    if (typeof ctx.fillText === "function") {
      const panTag = formatPanBadge(node.pan);
      const detail = !node.active
        ? `${node.voice.shortLabel} · ${panTag}`
        : node.voice.isMain
          ? `${node.voice.shortLabel} · ${panTag}`
          : `${node.voice.shortLabel} · ${panTag} (${formatSignedTimeDelta(node.offsetSec)})`;
      ctx.font = "600 9.5px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillStyle = node.active
        ? colorWithAlpha(node.voice.color, 0.96)
        : "rgba(180, 196, 224, 0.45)";
      ctx.fillText(detail, node.x, node.y - baseR - 5);
    }
  }

  ctx.restore();
}

/**
 * Resolves a click on the Stereo Soundstage horizontally to a main beat.
 */
function hitTestStereoSoundstage(
  wx: number,
  wy: number,
  state: AutocanonizerRenderState,
): number | null {
  const geo = computeSoundstageGeometry(state);
  if (!geo || state.beats.length === 0) {
    return null;
  }
  const stageLeft = geo.cx - geo.maxR;
  const stageRight = geo.cx + geo.maxR;
  if (
    wx < stageLeft - 14 ||
    wx > stageRight + 14 ||
    wy < geo.listenerY - geo.maxR - 18 ||
    wy > geo.listenerY + 18
  ) {
    return null;
  }
  const frac = clamp((wx - stageLeft) / Math.max(1, stageRight - stageLeft), 0, 1);
  return Math.round(frac * (state.beats.length - 1));
}

// ============================================================================
// 8. Piano Roll (Scrolling DAW chromatic score across 2–8 active voices)
// ============================================================================

const PIANO_ROLL_BEATS_BEHIND = 18;
const PIANO_ROLL_BEATS_AHEAD = 30;
const BLACK_KEY_PITCH_CLASSES: ReadonlySet<number> = new Set([1, 3, 6, 8, 10]);

interface PianoRollBounds extends PlotBounds {
  keyW: number;
  rowH: number;
  playheadX: number;
  beatW: number;
}

function computePianoRollBounds(
  state: AutocanonizerRenderState,
): PianoRollBounds {
  const keyW = 42;
  const left = 16 + keyW;
  const right = Math.max(left + 80, state.width - 18);
  const top = 38;
  const bottom = Math.max(top + 72, state.height - 22);
  const width = right - left;
  const height = bottom - top;
  const totalWindow = PIANO_ROLL_BEATS_BEHIND + PIANO_ROLL_BEATS_AHEAD;
  const beatW = width / totalWindow;
  const playheadX = left + PIANO_ROLL_BEATS_BEHIND * beatW;
  return {
    left,
    top,
    right,
    bottom,
    width,
    height,
    keyW,
    rowH: height / 12,
    playheadX,
    beatW,
  };
}

/**
 * Extracts the top 1–2 dominant pitch classes (`0..11`) from a beat for Piano Roll rendering.
 */
function extractBeatTopNotes(beat: CanonizerBeat): number[] {
  const chroma = extractBeatChromaVector(beat);
  let bestIdx = 0;
  let bestVal = -1;
  let secondIdx = -1;
  let secondVal = -1;
  for (let p = 0; p < 12; p += 1) {
    const v = chroma[p];
    if (v > bestVal) {
      secondVal = bestVal;
      secondIdx = bestIdx;
      bestVal = v;
      bestIdx = p;
    } else if (v > secondVal) {
      secondVal = v;
      secondIdx = p;
    }
  }
  if (secondIdx >= 0 && secondVal >= bestVal * 0.76 && secondVal >= 0.55) {
    return [bestIdx, secondIdx];
  }
  return [bestIdx];
}

/**
 * Renders the static 12-row chromatic Piano Roll grid and left keyboard strip.
 */
function drawPianoRollBase(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  if (state.beats.length === 0 || state.width <= 0 || state.height <= 0) {
    return;
  }
  const bounds = computePianoRollBounds(state);
  const keyLeft = bounds.left - bounds.keyW;

  ctx.save();

  for (let row = 0; row < 12; row += 1) {
    // Row 0 at top = B (11), Row 11 at bottom = C (0).
    const pitchClass = 11 - row;
    const isBlack = BLACK_KEY_PITCH_CLASSES.has(pitchClass);
    const y = bounds.top + row * bounds.rowH;

    // Chromatic lane background shading.
    ctx.fillStyle = isBlack
      ? "rgba(8, 12, 22, 0.58)"
      : "rgba(255, 255, 255, 0.032)";
    ctx.fillRect(bounds.left, y, bounds.width, bounds.rowH);

    // Subtle horizontal lane divider.
    ctx.strokeStyle = "rgba(255, 255, 255, 0.07)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(bounds.left, y);
    ctx.lineTo(bounds.right, y);
    ctx.stroke();

    // Left piano keycap.
    ctx.fillStyle = isBlack
      ? "rgba(18, 22, 34, 0.95)"
      : "rgba(220, 230, 245, 0.14)";
    ctx.fillRect(keyLeft, y + 0.5, bounds.keyW - 2, Math.max(1, bounds.rowH - 1));
    ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = 0.8;
    ctx.strokeRect(
      keyLeft,
      y + 0.5,
      bounds.keyW - 2,
      Math.max(1, bounds.rowH - 1),
    );

    if (typeof ctx.fillText === "function" && bounds.rowH >= 10) {
      ctx.font = isBlack
        ? "600 9px system-ui, sans-serif"
        : "700 9.5px system-ui, sans-serif";
      ctx.fillStyle = isBlack
        ? "rgba(185, 200, 225, 0.72)"
        : "rgba(235, 244, 255, 0.86)";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(
        LOOM_PITCH_NAMES[pitchClass],
        bounds.left - 7,
        y + bounds.rowH * 0.5,
      );
    }
  }

  // Outer roll border and voice legend.
  ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
  ctx.lineWidth = 1;
  ctx.strokeRect(bounds.left, bounds.top, bounds.width, bounds.height);
  drawVoiceLegend(ctx, state.voices, keyLeft, 18, bounds.width + bounds.keyW);

  ctx.restore();
}

/**
 * Renders the scrolling polyphonic MIDI note bars, measure grid, active
 * playhead bar, and illuminated piano keys.
 */
function drawPianoRollOverlay(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  if (state.beats.length === 0) {
    return;
  }
  const bounds = computePianoRollBounds(state);
  const focusIndex = state.currentIndex >= 0 ? state.currentIndex : 0;
  const startBeat = focusIndex - PIANO_ROLL_BEATS_BEHIND;
  const endBeat = focusIndex + PIANO_ROLL_BEATS_AHEAD;
  const voiceCount = Math.max(1, state.voices.length);

  ctx.save();

  // Scrolling beat & 4-beat bar gridlines.
  for (let b = startBeat; b <= endBeat; b += 1) {
    if (b < 0 || b >= state.beats.length) continue;
    const x = bounds.playheadX + (b - focusIndex) * bounds.beatW;
    const isBar = b % 4 === 0;
    ctx.strokeStyle = isBar
      ? "rgba(255, 255, 255, 0.14)"
      : "rgba(255, 255, 255, 0.045)";
    ctx.lineWidth = isBar ? 1.1 : 0.8;
    ctx.beginPath();
    ctx.moveTo(x, bounds.top);
    ctx.lineTo(x, bounds.bottom);
    ctx.stroke();
  }

  // Track which voices hit each piano key right at the playhead.
  const activeKeyColors = new Map<number, string[]>();

  // Draw voices from background branches forward so Blue stays prominent.
  const subLaneH = Math.max(
    3,
    Math.min(bounds.rowH * 0.68, (bounds.rowH - 2) / Math.min(voiceCount, 4)),
  );

  for (let vIdx = state.voices.length - 1; vIdx >= 0; vIdx -= 1) {
    const voice = state.voices[vIdx];
    const laneSlot = vIdx % Math.min(voiceCount, 4);
    const laneSpan = Math.max(0, bounds.rowH - subLaneH - 2);
    const laneOffset =
      Math.min(voiceCount, 4) <= 1
        ? (bounds.rowH - subLaneH) * 0.5
        : 1 + (laneSlot / (Math.min(voiceCount, 4) - 1)) * laneSpan;

    // Collect note occurrences across the visible window and merge contiguous sustained notes.
    const activeRuns = new Map<
      number,
      { startIdx: number; endIdx: number; lastTargetWhich: number; vol: number }
    >();

    const drawNoteBar = (
      pitchClass: number,
      runStart: number,
      runEnd: number,
      vol: number,
    ) => {
      const row = 11 - pitchClass;
      const x1 = Math.max(
        bounds.left,
        bounds.playheadX + (runStart - focusIndex) * bounds.beatW,
      );
      const x2 = Math.min(
        bounds.right,
        bounds.playheadX + (runEnd + 1 - focusIndex) * bounds.beatW - 1.5,
      );
      if (x2 <= x1) return;

      const y = bounds.top + row * bounds.rowH + laneOffset;
      const isNow =
        state.currentIndex >= 0 &&
        runStart <= state.currentIndex &&
        runEnd >= state.currentIndex;
      const isPast = state.currentIndex >= 0 && runEnd < state.currentIndex;
      const alpha = isNow ? 0.94 : isPast ? 0.42 : 0.68;

      ctx.fillStyle = colorWithAlpha(
        voice.color,
        clamp(alpha * (0.65 + vol * 0.35), 0.25, 0.98),
      );
      ctx.fillRect(x1, y, x2 - x1, subLaneH);

      if (isNow) {
        ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
        ctx.lineWidth = 1.2;
        ctx.strokeRect(x1, y, x2 - x1, subLaneH);
      }
    };

    for (let b = Math.max(0, startBeat); b <= Math.min(state.beats.length - 1, endBeat); b += 1) {
      const target =
        state.inFinishOut && b === state.currentIndex
          ? voice.activeBeatIndex !== null
            ? voice.sourceBeats[voice.activeBeatIndex]
            : null
          : voice.targetAt(b);

      const notes = target ? extractBeatTopNotes(target) : [];
      const noteSet = new Set(notes);

      // Flush any sustained notes that ended or were interrupted by a canon jump.
      for (const [pc, run] of Array.from(activeRuns.entries())) {
        const jumped =
          target && !voice.isMain && target.which !== run.lastTargetWhich + 1;
        if (!noteSet.has(pc) || jumped) {
          drawNoteBar(pc, run.startIdx, run.endIdx, run.vol);
          activeRuns.delete(pc);
        }
      }

      if (target) {
        const vol = clamp(target.median_volume, 0.2, 1);
        for (const pc of notes) {
          const existing = activeRuns.get(pc);
          if (existing) {
            existing.endIdx = b;
            existing.lastTargetWhich = target.which;
            existing.vol = Math.max(existing.vol, vol);
          } else {
            activeRuns.set(pc, {
              startIdx: b,
              endIdx: b,
              lastTargetWhich: target.which,
              vol,
            });
          }

          if (b === state.currentIndex) {
            const list = activeKeyColors.get(pc) ?? [];
            list.push(voice.color);
            activeKeyColors.set(pc, list);
          }
        }
      }
    }

    for (const [pc, run] of activeRuns.entries()) {
      drawNoteBar(pc, run.startIdx, run.endIdx, run.vol);
    }
  }

  // Illuminate active piano keys on the left keyboard strip.
  const keyLeft = bounds.left - bounds.keyW;
  for (const [pc, colors] of activeKeyColors.entries()) {
    const row = 11 - pc;
    const y = bounds.top + row * bounds.rowH;
    ctx.fillStyle = colorWithAlpha(colors[0], 0.42);
    ctx.fillRect(keyLeft + 1, y + 1, bounds.keyW - 3, Math.max(1, bounds.rowH - 2));
    for (let c = 0; c < Math.min(colors.length, 4); c += 1) {
      ctx.fillStyle = colors[c];
      ctx.beginPath();
      ctx.arc(
        keyLeft + 6 + c * 6,
        y + bounds.rowH * 0.5,
        2.4,
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }
  }

  // Glowing vertical live playhead bar.
  ctx.strokeStyle = "rgba(255, 255, 255, 0.78)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(bounds.playheadX, bounds.top);
  ctx.lineTo(bounds.playheadX, bounds.bottom);
  ctx.stroke();

  if (typeof ctx.fillText === "function" && state.currentIndex >= 0) {
    const mainBeat = state.beats[state.currentIndex];
    ctx.font = "700 10px system-ui, sans-serif";
    ctx.fillStyle = "rgba(240, 246, 255, 0.9)";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(
      mainBeat ? formatTimeLabel(mainBeat.start) : "0:00",
      bounds.playheadX,
      bounds.top - 4,
    );
  }

  ctx.restore();
}

/**
 * Resolves a click inside the scrolling Piano Roll window to the beat under `wx`.
 */
function hitTestPianoRoll(
  wx: number,
  wy: number,
  state: AutocanonizerRenderState,
): number | null {
  if (state.beats.length === 0) {
    return null;
  }
  const bounds = computePianoRollBounds(state);
  if (
    wx < bounds.left ||
    wx > bounds.right ||
    wy < bounds.top ||
    wy > bounds.bottom
  ) {
    return null;
  }
  const focusIndex = state.currentIndex >= 0 ? state.currentIndex : 0;
  const deltaBeats = Math.round((wx - bounds.playheadX) / bounds.beatW);
  return clamp(focusIndex + deltaBeats, 0, state.beats.length - 1);
}

// ============================================================================
// Style 9: Soundscape (2D) & Style 10: Manifold (3D)
// ============================================================================

type CombinedAutocanonizerAcousticCache = {
  otherBeatsRef: readonly CanonizerBeat[];
  combined: CanonizerBeat[];
  pitchColors: string[];
};

const combinedAcousticCache = new WeakMap<
  readonly CanonizerBeat[],
  CombinedAutocanonizerAcousticCache
>();

/**
 * Returns a stable combined beat list (Song 1 + Song 2 when in dual-song mix)
 * and precomputed pitch colors so PCA projections and WebGL GPU buffers stay
 * cached across frames with zero per-frame reallocation.
 */
export function resolveCombinedAutocanonizerBeats(
  beats: readonly CanonizerBeat[],
  otherBeats: readonly CanonizerBeat[],
  isDual: boolean,
): CombinedAutocanonizerAcousticCache {
  const existing = combinedAcousticCache.get(beats);
  if (existing && existing.otherBeatsRef === otherBeats) {
    return existing;
  }
  const combined: CanonizerBeat[] =
    isDual && otherBeats.length > 0
      ? [...beats, ...otherBeats]
      : (beats as CanonizerBeat[]);
  const pitchColors = computePitchBeatColors(combined).map((c) => c ?? "");
  const entry: CombinedAutocanonizerAcousticCache = {
    otherBeatsRef: otherBeats,
    combined,
    pitchColors,
  };
  combinedAcousticCache.set(beats, entry);
  return entry;
}

/**
 * Convenience wrapper extracting the cached combined acoustic beats from render state.
 */
function resolveCombinedAcousticBeats(
  state: AutocanonizerRenderState,
): CombinedAutocanonizerAcousticCache {
  return resolveCombinedAutocanonizerBeats(
    state.beats,
    state.otherBeats,
    state.isDual,
  );
}

/**
 * Reads live CSS visualizer theme variables (with dark-theme defaults for tests).
 */
function readAutocanonizerVizTheme(): VizThemeColors {
  let beatFill = "#FFD46A";
  let beatHighlight = "#FFD46A";
  let edgeStroke = "rgba(74, 199, 255, 0.5)";
  let edgeSelected = "#FFD46A";
  if (
    typeof window !== "undefined" &&
    typeof document !== "undefined" &&
    typeof window.getComputedStyle === "function"
  ) {
    const styles = window.getComputedStyle(document.documentElement);
    beatFill = styles.getPropertyValue("--beat-fill").trim() || beatFill;
    beatHighlight =
      styles.getPropertyValue("--beat-highlight").trim() || beatHighlight;
    edgeStroke =
      styles.getPropertyValue("--edge-stroke").trim() || edgeStroke;
    edgeSelected =
      styles.getPropertyValue("--edge-selected").trim() || beatHighlight;
  }
  const parseRgb = (hex: string): { r: number; g: number; b: number } | null => {
    const clean = hex.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(clean)) {
      return {
        r: parseInt(clean.slice(1, 3), 16),
        g: parseInt(clean.slice(3, 5), 16),
        b: parseInt(clean.slice(5, 7), 16),
      };
    }
    return null;
  };
  return {
    edgeStroke,
    beatFill,
    edgeSelected,
    beatHighlight,
    beatHighlightRgb: parseRgb(beatHighlight) ?? { r: 255, g: 212, b: 106 },
  };
}

/**
 * Builds a lightweight `CustomVizRenderHelpers` adapter so Autocanonizer Soundscape
 * and 3D Manifold can reuse the shared smooth heatmap and WebGL3DLayer GPU renderer.
 */
function createAutocanonizerVizHelpers(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
  combined: CanonizerBeat[],
  pitchColors: readonly string[],
): CustomVizRenderHelpers {
  const theme = readAutocanonizerVizTheme();
  const density = state.visualDensity ?? 1;
  const effectMode: VisualEffectMode = state.visualEffectMode ?? "0";
  const count = combined.length;

  const withAlpha = (cssColor: string, alpha: number, fallback: string): string => {
    const a = clamp(alpha, 0, 1);
    const trimmed = cssColor.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
      return colorWithAlpha(trimmed, a);
    }
    const hslMatch = /^hsl\(([^)]+)\)$/i.exec(trimmed);
    if (hslMatch) {
      return `hsla(${hslMatch[1]}, ${a.toFixed(3)})`;
    }
    const rgbMatch = /^rgb\(([^)]+)\)$/i.exec(trimmed);
    if (rgbMatch) {
      return `rgba(${rgbMatch[1]}, ${a.toFixed(3)})`;
    }
    return fallback;
  };

  const resolvePitchBeatColor = (
    beatIdx: number,
    alpha: number,
    fallback: string,
  ): string => {
    const base = pitchColors[beatIdx];
    return base ? withAlpha(base, alpha, fallback) : fallback;
  };

  const resolveEngineBeatColor = (
    beatIdx: number,
    alpha: number,
    fallback: string,
  ): string => {
    const base = combined[beatIdx]?.color;
    return base ? withAlpha(base, alpha, fallback) : fallback;
  };

  const resolveBeatHighlightColor = (alpha: number): string => {
    const rgb = theme.beatHighlightRgb;
    return rgb
      ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${clamp(alpha, 0, 1).toFixed(3)})`
      : theme.beatHighlight;
  };

  const resolveModeBeatColor = (
    beatIdx: number,
    alpha: number,
    fallback: string,
    similarityHint = 0.7,
  ): string => {
    if (effectMode === "1") {
      const hue = (beatIdx / Math.max(1, count)) * 360;
      return `hsla(${hue.toFixed(1)}, 100%, 64%, ${clamp(alpha, 0, 1).toFixed(3)})`;
    }
    if (effectMode === "2") {
      return `hsla(${(clamp(similarityHint, 0, 1) * 140).toFixed(1)}, 100%, 58%, ${clamp(alpha, 0, 1).toFixed(3)})`;
    }
    if (effectMode === "3") {
      return resolveEngineBeatColor(beatIdx, alpha, fallback);
    }
    if (effectMode === "4") {
      return resolvePitchBeatColor(beatIdx, alpha, fallback);
    }
    return resolvePitchBeatColor(beatIdx, alpha, fallback);
  };

  return {
    baseCtx: ctx,
    overlayCtx: ctx,
    size: { width: state.width, height: state.height },
    center: { x: state.width * 0.5, y: state.height * 0.5 },
    data: {
      beats: combined,
      edges: [],
      beatVisits: [],
      beatColors: pitchColors,
      lastBranchPoint: 0,
      anchorEdgeId: null,
      userAnchorEdgeId: null,
    },
    positions: [],
    theme,
    visualPreferences: {
      useSquareBeats: Boolean(state.useSquareBeats),
      useAltSeekShape: false,
      visualEffectMode: effectMode,
      visualDensity: density,
    },
    anchorHighlightEnabled: false,
    matrixGrid: null,
    getEdgeGeometry: () => null,
    drawEdge: () => {},
    resolvePitchBeatColor,
    resolveEngineBeatColor,
    resolveModeBeatColor,
    resolveBeatHighlightColor,
  };
}

/**
 * Maps a voice's local beat index into the combined acoustic beat index.
 */
function resolveCombinedVoiceBeatIndex(
  voice: AutocanonizerVoiceDescriptor,
  localIndex: number,
  state: AutocanonizerRenderState,
): number {
  if (localIndex < 0 || localIndex >= voice.sourceBeats.length) {
    return -1;
  }
  return state.isDual && voice.sourceIndex === 1
    ? state.beats.length + localIndex
    : localIndex;
}

/**
 * Collects the recent global acoustic indices for one voice up to the current beat.
 */
function collectVoiceTrailIndices(
  voice: AutocanonizerVoiceDescriptor,
  state: AutocanonizerRenderState,
  maxTrailPoints: number,
): number[] {
  const result: number[] = [];
  if (state.currentIndex < 0) {
    return result;
  }
  if (state.inFinishOut) {
    if (voice.activeBeatIndex !== null) {
      const startLocal = Math.max(0, voice.activeBeatIndex - maxTrailPoints + 1);
      for (let local = startLocal; local <= voice.activeBeatIndex; local += 1) {
        const globalIdx = resolveCombinedVoiceBeatIndex(voice, local, state);
        if (globalIdx >= 0) {
          result.push(globalIdx);
        }
      }
    }
    return result;
  }
  const startMain = Math.max(0, state.currentIndex - maxTrailPoints + 1);
  for (let mainIdx = startMain; mainIdx <= state.currentIndex; mainIdx += 1) {
    const target = voice.targetAt(mainIdx);
    if (!target) {
      continue;
    }
    const globalIdx = resolveCombinedVoiceBeatIndex(voice, target.which, state);
    if (globalIdx >= 0) {
      result.push(globalIdx);
    }
  }
  if (voice.activeBeatIndex !== null) {
    const headGlobal = resolveCombinedVoiceBeatIndex(
      voice,
      voice.activeBeatIndex,
      state,
    );
    if (headGlobal >= 0 && result[result.length - 1] !== headGlobal) {
      result.push(headGlobal);
    }
  }
  return result;
}

/**
 * Draws the Autocanonizer 2D Soundscape base layer: coordinate reticle, smooth blurred
 * acoustic density heatmap, section cluster rings, and density-scaled beat dust.
 */
function drawAutocanonizerSoundscapeBase(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  const bounds = getSoundscapeBounds(state.width, state.height);
  if (bounds.width <= 0 || bounds.height <= 0 || state.beats.length === 0) {
    return;
  }

  const { combined, pitchColors } = resolveCombinedAcousticBeats(state);
  const cache = computeSoundscapeProjection(combined);
  const helpers = createAutocanonizerVizHelpers(ctx, state, combined, pitchColors);
  const density = state.visualDensity ?? 1;
  const effectMode = state.visualEffectMode ?? "0";

  // 1. Subtle coordinate crosshair and concentric framing rings.
  ctx.save();
  ctx.strokeStyle = "rgba(130, 175, 225, 0.13)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(bounds.left, bounds.cy);
  ctx.lineTo(bounds.left + bounds.width, bounds.cy);
  ctx.moveTo(bounds.cx, bounds.top);
  ctx.lineTo(bounds.cx, bounds.top + bounds.height);
  const baseRadius = Math.min(bounds.width, bounds.height) * 0.5;
  for (const scale of [0.33, 0.66, 0.96]) {
    const r = baseRadius * scale;
    ctx.moveTo(bounds.cx + r, bounds.cy);
    ctx.arc(bounds.cx, bounds.cy, r, 0, Math.PI * 2);
  }
  ctx.stroke();

  // 2. Smooth Gaussian-blurred, bilinearly upscaled acoustic density heatmap.
  drawSmoothSoundscapeHeatmap(ctx, helpers, bounds, cache, density, effectMode);

  // 3. Dashed section cluster halos.
  if (cache.sectionClusters.length > 0) {
    if (typeof ctx.setLineDash === "function") {
      ctx.setLineDash([4, 4]);
    }
    ctx.lineWidth = 1;
    for (const cluster of cache.sectionClusters) {
      const cx = bounds.cx + cluster.nx * (bounds.width * 0.5);
      const cy = bounds.cy + cluster.ny * (bounds.height * 0.5);
      const r = Math.max(
        10,
        cluster.nr * Math.min(bounds.width, bounds.height) * 0.5,
      );
      ctx.strokeStyle = helpers.resolveModeBeatColor(
        cluster.repBeat,
        0.24,
        "rgba(74, 199, 255, 0.24)",
        0.8,
      );
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (typeof ctx.setLineDash === "function") {
      ctx.setLineDash([]);
    }
  }

  // 4. Density-scaled beat dots across the acoustic field.
  const dotRadius =
    density >= 128
      ? 0.45
      : density >= 64
        ? 0.55
        : density >= 32
          ? 0.7
          : density >= 16
            ? 0.85
            : density >= 8
              ? 1.05
              : density >= 4
                ? 1.3
                : density === 2
                  ? 1.6
                  : 2.2;
  const dotAlpha = density >= 32 ? 0.46 : density >= 8 ? 0.6 : 0.78;
  const useRect =
    (Boolean(state.useSquareBeats) || dotRadius <= 1.2) &&
    typeof ctx.fillRect === "function";
  const halfW = bounds.width * 0.5;
  const halfH = bounds.height * 0.5;

  for (let i = 0; i < combined.length; i += 1) {
    const x = bounds.cx + cache.nx[i] * halfW;
    const y = bounds.cy + cache.ny[i] * halfH;
    ctx.fillStyle = helpers.resolveModeBeatColor(
      i,
      dotAlpha,
      "rgba(255, 212, 106, 0.6)",
    );
    if (useRect) {
      ctx.fillRect(x - dotRadius, y - dotRadius, dotRadius * 2, dotRadius * 2);
    } else {
      ctx.beginPath();
      ctx.arc(x, y, dotRadius, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

/**
 * Draws multi-voice glowing comet trails, harmonic convergence tethers, and head orbs
 * on the Autocanonizer 2D Soundscape overlay.
 */
function drawAutocanonizerSoundscapeOverlay(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  if (state.currentIndex < 0 || state.beats.length === 0) {
    return;
  }
  const bounds = getSoundscapeBounds(state.width, state.height);
  if (bounds.width <= 0 || bounds.height <= 0) {
    return;
  }

  const { combined } = resolveCombinedAcousticBeats(state);
  const cache = computeSoundscapeProjection(combined);
  const density = state.visualDensity ?? 1;
  const maxTrailPoints = resolveVisualTrailLength(density);
  const halfW = bounds.width * 0.5;
  const halfH = bounds.height * 0.5;
  const minDim = Math.min(bounds.width, bounds.height);
  const jumpThresholdSq = (minDim * 0.42) ** 2;

  const project2D = (idx: number): { x: number; y: number } => ({
    x: bounds.cx + cache.nx[idx] * halfW,
    y: bounds.cy + cache.ny[idx] * halfH,
  });

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const activeHeads: Array<{
    voice: AutocanonizerVoiceDescriptor;
    x: number;
    y: number;
  }> = [];

  // Draw secondary voices first so Main (Blue) renders cleanly on top.
  const orderedVoices = [...state.voices].sort((a, b) =>
    a.isMain === b.isMain ? 0 : a.isMain ? 1 : -1,
  );

  for (const voice of orderedVoices) {
    const trail = collectVoiceTrailIndices(voice, state, maxTrailPoints);
    if (trail.length > 1) {
      for (let k = 0; k < trail.length - 1; k += 1) {
        const from = project2D(trail[k]);
        const to = project2D(trail[k + 1]);
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const isJump = dx * dx + dy * dy > jumpThresholdSq;
        const t = (k + 1) / Math.max(1, trail.length - 1);
        const baseAlpha = 0.14 + 0.78 * Math.pow(t, 1.3);

        // Outer soft glow pass in voice color.
        ctx.strokeStyle = colorWithAlpha(
          voice.color,
          baseAlpha * (isJump ? 0.22 : 0.42),
        );
        ctx.lineWidth = (isJump ? 1.8 : 3.2) + t * (isJump ? 1.8 : 4.0);
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
        ctx.stroke();

        // Crisp inner filament core.
        ctx.strokeStyle = colorWithAlpha(
          voice.color,
          clamp(baseAlpha * (isJump ? 0.65 : 1.0), 0, 1),
        );
        ctx.lineWidth = 1.0 + t * (isJump ? 1.0 : 2.1);
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
        ctx.stroke();
      }
    }

    if (voice.activeBeatIndex !== null) {
      const headIdx = resolveCombinedVoiceBeatIndex(
        voice,
        voice.activeBeatIndex,
        state,
      );
      if (headIdx >= 0 && headIdx < combined.length) {
        const pt = project2D(headIdx);
        activeHeads.push({ voice, x: pt.x, y: pt.y });
      }
    }
  }

  // Draw harmonic convergence tethers from Main to each active canon voice.
  const mainHead = activeHeads.find((h) => h.voice.isMain);
  if (mainHead) {
    for (const head of activeHeads) {
      if (head === mainHead) continue;
      const dist = Math.hypot(head.x - mainHead.x, head.y - mainHead.y);
      const closeness = clamp(1 - dist / Math.max(1, minDim * 0.45), 0, 1);
      ctx.strokeStyle =
        closeness > 0.6
          ? `rgba(255, 255, 255, ${(0.28 + closeness * 0.42).toFixed(3)})`
          : colorWithAlpha(head.voice.color, 0.24 + closeness * 0.34);
      ctx.lineWidth = 1.1 + closeness * 1.4;
      ctx.beginPath();
      ctx.moveTo(mainHead.x, mainHead.y);
      ctx.lineTo(head.x, head.y);
      ctx.stroke();
    }
  }

  // Draw glowing head orbs + rings per active voice.
  for (const head of activeHeads) {
    const r = head.voice.isMain ? 6.5 : 5.2;
    if (typeof ctx.createRadialGradient === "function") {
      const grad = ctx.createRadialGradient(
        head.x,
        head.y,
        1,
        head.x,
        head.y,
        r * 2.2,
      );
      grad.addColorStop(0, "rgba(255, 255, 255, 0.96)");
      grad.addColorStop(0.45, colorWithAlpha(head.voice.color, 0.88));
      grad.addColorStop(1, colorWithAlpha(head.voice.color, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(head.x, head.y, r * 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = head.voice.color;
    ctx.lineWidth = head.voice.isMain ? 1.8 : 1.5;
    ctx.beginPath();
    ctx.arc(head.x, head.y, r + 2.8, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.restore();
}

/**
 * Click-to-seek hit-testing for Autocanonizer 2D Soundscape: picks the closest main beat.
 */
function hitTestAutocanonizerSoundscape(
  wx: number,
  wy: number,
  state: AutocanonizerRenderState,
): number | null {
  const bounds = getSoundscapeBounds(state.width, state.height);
  if (bounds.width <= 0 || bounds.height <= 0 || state.beats.length === 0) {
    return null;
  }
  const { combined } = resolveCombinedAcousticBeats(state);
  const cache = computeSoundscapeProjection(combined);
  const halfW = bounds.width * 0.5;
  const halfH = bounds.height * 0.5;
  const mainCount = state.beats.length;
  const step = mainCount > 4000 ? Math.ceil(mainCount / 4000) : 1;
  let bestIdx = -1;
  let bestDistSq = 28 * 28;
  for (let i = 0; i < mainCount; i += step) {
    const x = bounds.cx + cache.nx[i] * halfW;
    const y = bounds.cy + cache.ny[i] * halfH;
    const dx = x - wx;
    const dy = y - wy;
    const dSq = dx * dx + dy * dy;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
    }
  }
  return bestIdx >= 0 ? bestIdx : null;
}

/**
 * Draws the Autocanonizer 3D Manifold base layer using the hardware-composited WebGL3DLayer
 * when available, or a depth-modulated Canvas2D fallback in headless environments.
 */
function drawAutocanonizerManifoldBase(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  if (state.beats.length === 0 || state.width <= 0 || state.height <= 0) {
    return;
  }
  const { combined, pitchColors } = resolveCombinedAcousticBeats(state);
  const geometry = computeViz3DGeometry("manifold", combined);
  const camera = state.camera3D ?? getDefaultCamera3D("manifold");
  const helpers = createAutocanonizerVizHelpers(ctx, state, combined, pitchColors);

  if (state.webgl3D) {
    const rendered = state.webgl3D.render(
      "manifold",
      geometry,
      camera,
      helpers,
      [],
      null,
      [],
      1,
    );
    if (rendered) {
      return;
    }
  }

  // CPU Canvas2D fallback for non-WebGL / headless test environments.
  const pts = geometry.points;
  const amps = geometry.manifold?.amplitudes;
  const density = state.visualDensity ?? 1;
  const hopLimit =
    density >= 128
      ? 0.22
      : density >= 32
        ? 0.28
        : density >= 8
          ? 0.42
          : density >= 4
            ? 0.55
            : 0.72;
  const projected = pts.map((p) =>
    projectPoint3D(p, camera, state.width, state.height),
  );

  ctx.save();
  ctx.lineWidth = density >= 8 ? 0.75 : 0.95;
  for (let i = 0; i < pts.length - 1; i += 1) {
    if (state.isDual && i === state.beats.length - 1) {
      continue;
    }
    const ampA = amps ? (amps[i] ?? 1) : 1;
    const ampB = amps ? (amps[i + 1] ?? 1) : 1;
    if (ampA < 0.012 && ampB < 0.012) continue;
    const pFrom = projected[i];
    const pTo = projected[i + 1];
    if (pFrom.behindCamera || pTo.behindCamera) continue;
    const hop = Math.hypot(
      pts[i + 1].x - pts[i].x,
      pts[i + 1].y - pts[i].y,
      pts[i + 1].z - pts[i].z,
    );
    if (hop > hopLimit) continue;
    const depth = (pFrom.depthNorm + pTo.depthNorm) * 0.5;
    const alpha =
      (0.14 + 0.4 * Math.pow(depth, 1.3)) *
      (density >= 32 ? 0.34 : density >= 8 ? 0.6 : 0.9) *
      ((ampA + ampB) * 0.5);
    ctx.strokeStyle = helpers.resolveModeBeatColor(
      i,
      alpha,
      "rgba(120, 210, 255, 0.25)",
    );
    ctx.beginPath();
    ctx.moveTo(pFrom.x, pFrom.y);
    ctx.lineTo(pTo.x, pTo.y);
    ctx.stroke();
  }

  const radiusScale =
    density >= 128
      ? 0.22
      : density >= 64
        ? 0.28
        : density >= 32
          ? 0.35
          : density >= 16
            ? 0.44
            : density >= 8
              ? 0.56
              : density >= 4
                ? 0.68
                : density === 2
                  ? 0.84
                  : 1;
  for (let i = 0; i < pts.length; i += 1) {
    const p = projected[i];
    if (p.behindCamera) continue;
    const amp = amps ? (amps[i] ?? 1) : 1;
    if (amp < 0.012) continue;
    const alpha = clamp(0.28 + 0.72 * Math.pow(p.depthNorm, 1.3), 0.22, 0.96) * amp;
    const r = clamp((1.4 + p.depthNorm * 2.2) * radiusScale, 0.55, 3.4);
    ctx.fillStyle = helpers.resolveModeBeatColor(
      i,
      alpha,
      "rgba(130, 215, 255, 0.5)",
    );
    if (r <= 1.2 && typeof ctx.fillRect === "function") {
      ctx.fillRect(p.x - r, p.y - r, r * 2, r * 2);
    } else {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

/**
 * Draws multi-voice glowing 3D comet ribbons, harmonic convergence tethers, and head orbs
 * on the Autocanonizer 3D Manifold overlay using sparse projection (~40–280 points).
 */
function drawAutocanonizerManifoldOverlay(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  if (state.currentIndex < 0 || state.beats.length === 0) {
    return;
  }
  if (state.width <= 0 || state.height <= 0) {
    return;
  }

  const { combined } = resolveCombinedAcousticBeats(state);
  const geometry = computeViz3DGeometry("manifold", combined);
  const pts = geometry.points;
  const amps = geometry.manifold?.amplitudes;
  const camera = state.camera3D ?? getDefaultCamera3D("manifold");
  const density = state.visualDensity ?? 1;
  const maxTrailPoints = resolveVisualTrailLength(density);
  const minDim = Math.min(state.width, state.height);

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const activeHeads: Array<{
    voice: AutocanonizerVoiceDescriptor;
    x: number;
    y: number;
    depthNorm: number;
    amp: number;
    pt3: { x: number; y: number; z: number };
  }> = [];

  const orderedVoices = [...state.voices].sort((a, b) =>
    a.isMain === b.isMain ? 0 : a.isMain ? 1 : -1,
  );

  for (const voice of orderedVoices) {
    const trail = collectVoiceTrailIndices(voice, state, maxTrailPoints);
    if (trail.length > 1) {
      for (let k = 0; k < trail.length - 1; k += 1) {
        const fromIdx = trail[k];
        const toIdx = trail[k + 1];
        const from3 = pts[fromIdx];
        const to3 = pts[toIdx];
        if (!from3 || !to3) continue;
        const fromProj = projectPoint3D(from3, camera, state.width, state.height);
        const toProj = projectPoint3D(to3, camera, state.width, state.height);
        if (fromProj.behindCamera || toProj.behindCamera) continue;

        const t = (k + 1) / Math.max(1, trail.length - 1);
        const isJump = Math.abs(toIdx - fromIdx) > density * 2;
        const depthAvg = (fromProj.depthNorm + toProj.depthNorm) * 0.5;
        const segAmp = amps
          ? ((amps[fromIdx] ?? 1) + (amps[toIdx] ?? 1)) * 0.5
          : 1;
        const ampMod = 0.3 + 0.7 * segAmp;
        const baseAlpha =
          (0.14 + 0.78 * Math.pow(t, 1.35)) * (0.45 + 0.55 * depthAvg) * ampMod;

        // Soft outer glow pass in the voice's signature color.
        ctx.strokeStyle = colorWithAlpha(
          voice.color,
          baseAlpha * (isJump ? 0.28 : 0.44),
        );
        ctx.lineWidth = (isJump ? 1.8 : 3.2) + t * (isJump ? 2.0 : 4.2);
        ctx.beginPath();
        ctx.moveTo(fromProj.x, fromProj.y);
        ctx.lineTo(toProj.x, toProj.y);
        ctx.stroke();

        // Bright inner filament core.
        ctx.strokeStyle = colorWithAlpha(
          voice.color,
          clamp(baseAlpha * (isJump ? 0.78 : 1.0), 0, 1),
        );
        ctx.lineWidth = 1.0 + t * (isJump ? 1.1 : 2.1);
        ctx.beginPath();
        ctx.moveTo(fromProj.x, fromProj.y);
        ctx.lineTo(toProj.x, toProj.y);
        ctx.stroke();
      }
    }

    if (voice.activeBeatIndex !== null) {
      const headIdx = resolveCombinedVoiceBeatIndex(
        voice,
        voice.activeBeatIndex,
        state,
      );
      const pt3 = headIdx >= 0 ? pts[headIdx] : undefined;
      if (pt3) {
        const proj = projectPoint3D(pt3, camera, state.width, state.height);
        if (!proj.behindCamera) {
          activeHeads.push({
            voice,
            x: proj.x,
            y: proj.y,
            depthNorm: proj.depthNorm,
            amp: amps ? (amps[headIdx] ?? 1) : 1,
            pt3,
          });
        }
      }
    }
  }

  // Draw 3D harmonic convergence tethers from Main to each active canon voice.
  const mainHead = activeHeads.find((h) => h.voice.isMain);
  if (mainHead) {
    for (const head of activeHeads) {
      if (head === mainHead) continue;
      const dist3 = Math.hypot(
        head.pt3.x - mainHead.pt3.x,
        head.pt3.y - mainHead.pt3.y,
        head.pt3.z - mainHead.pt3.z,
      );
      const closeness = clamp(1 - dist3 / 1.15, 0, 1);
      ctx.strokeStyle =
        closeness > 0.6
          ? `rgba(255, 255, 255, ${(0.28 + closeness * 0.44).toFixed(3)})`
          : colorWithAlpha(head.voice.color, 0.24 + closeness * 0.36);
      ctx.lineWidth = 1.1 + closeness * 1.5;
      ctx.beginPath();
      ctx.moveTo(mainHead.x, mainHead.y);
      ctx.lineTo(head.x, head.y);
      ctx.stroke();
    }
  }

  // Draw depth-scaled glowing comet head orbs + rings per active voice.
  for (const head of activeHeads) {
    const headAlphaMod = 0.35 + 0.65 * head.amp;
    const baseR = head.voice.isMain ? 5.6 : 4.5;
    const headRadius = baseR + head.depthNorm * 4.2;
    if (typeof ctx.createRadialGradient === "function" && minDim > 0) {
      const grad = ctx.createRadialGradient(
        head.x,
        head.y,
        1,
        head.x,
        head.y,
        headRadius * 2.2,
      );
      grad.addColorStop(
        0,
        `rgba(255, 255, 255, ${(0.96 * headAlphaMod).toFixed(3)})`,
      );
      grad.addColorStop(0.45, colorWithAlpha(head.voice.color, 0.88 * headAlphaMod));
      grad.addColorStop(1, colorWithAlpha(head.voice.color, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(head.x, head.y, headRadius * 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = colorWithAlpha(head.voice.color, 0.95 * headAlphaMod);
    ctx.lineWidth = head.voice.isMain ? 1.8 : 1.5;
    ctx.beginPath();
    ctx.arc(head.x, head.y, headRadius + 3.0, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.restore();
}

/**
 * Click-to-seek hit-testing for Autocanonizer 3D Manifold: picks the nearest projected main beat.
 */
function hitTestAutocanonizerManifold(
  wx: number,
  wy: number,
  state: AutocanonizerRenderState,
): number | null {
  if (state.beats.length === 0 || state.width <= 0 || state.height <= 0) {
    return null;
  }
  const { combined } = resolveCombinedAcousticBeats(state);
  const geometry = computeViz3DGeometry("manifold", combined);
  const camera = state.camera3D ?? getDefaultCamera3D("manifold");
  const mainCount = state.beats.length;
  const step = mainCount > 2500 ? Math.ceil(mainCount / 2500) : 1;
  let bestIdx = -1;
  let bestDistSq = 24 * 24;
  for (let i = 0; i < mainCount; i += step) {
    const pt = geometry.points[i];
    if (!pt) continue;
    const proj = projectPoint3D(pt, camera, state.width, state.height);
    if (proj.behindCamera) continue;
    const dx = proj.x - wx;
    const dy = proj.y - wy;
    const dSq = dx * dx + dy * dy;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
    }
  }
  return bestIdx >= 0 ? bestIdx : null;
}

// ============================================================================
// 11. Waveform (Full-track PCM overview + canon arcs + stacked live voice strips)
// ============================================================================

const AUTOCANONIZER_WAVEFORM_WINDOW_SEC = 8;

interface AutocanonizerOverviewStrip {
  sourceIndex: 0 | 1;
  label: string;
  x: number;
  width: number;
  topY: number;
  bottomY: number;
  midY: number;
  waveHalfH: number;
  arcMaxH: number;
  duration: number;
  beats: readonly CanonizerBeat[];
  sections: readonly CanonizerSection[];
  audioBuffer: AudioBuffer | null | undefined;
}

interface AutocanonizerVoiceStripGeometry {
  voiceIndex: number;
  x: number;
  width: number;
  centerX: number;
  topY: number;
  bottomY: number;
  midY: number;
  waveHalfH: number;
  gutterX: number;
  gutterWidth: number;
}

interface AutocanonizerWaveformLayout {
  padX: number;
  overviewTop: number;
  overviewBottom: number;
  overviewStrips: AutocanonizerOverviewStrip[];
  stripsTop: number;
  stripsBottom: number;
  voiceStrips: AutocanonizerVoiceStripGeometry[];
  windowSec: number;
  sharedDuration: number;
}

/**
 * Formats seconds as compact `m:ss.d` for the Autocanonizer Waveform center playhead badge.
 */
function formatWaveformReadout(seconds: number): string {
  const clamped = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(clamped / 60);
  const secs = Math.floor(clamped % 60);
  const tenths = Math.floor((clamped - Math.floor(clamped)) * 10);
  return `${mins}:${String(secs).padStart(2, "0")}.${tenths}`;
}

/**
 * Computes top overview waveform geometry and bottom stacked live-scrolling
 * voice strip geometry for single-song (2–8 voices) and dual-song (2/4/8 voices).
 */
function computeAutocanonizerWaveformLayout(
  state: AutocanonizerRenderState,
): AutocanonizerWaveformLayout | null {
  const voiceCount = state.voices.length;
  if (voiceCount === 0 || state.width <= 0 || state.height <= 0) {
    return null;
  }
  const padX = clamp(state.width * 0.025, 14, 24);
  const padTop = 12;
  const padBottom = 12;
  const sectionGap = 10;
  const innerW = Math.max(40, state.width - padX * 2);
  const innerH = Math.max(80, state.height - padTop - padBottom - sectionGap);
  const overviewFraction = voiceCount >= 6 ? 0.3 : voiceCount >= 4 ? 0.34 : 0.38;
  const overviewH = Math.max(52, innerH * overviewFraction);
  const overviewTop = padTop;
  const overviewBottom = overviewTop + overviewH;

  const sharedDuration = state.isDual
    ? Math.max(0.01, state.trackDuration, state.otherDuration)
    : Math.max(0.01, state.trackDuration);

  const overviewStrips: AutocanonizerOverviewStrip[] = [];
  if (state.isDual && state.otherBeats.length > 0) {
    const dualGap = 6;
    const eachH = Math.max(22, (overviewH - dualGap) * 0.5);
    const labelW = clamp(state.width * 0.08, 48, 66);
    const stripX = padX + labelW;
    const stripW = Math.max(40, innerW - labelW);
    overviewStrips.push({
      sourceIndex: 0,
      label: "Song 1",
      x: stripX,
      width: stripW,
      topY: overviewTop,
      bottomY: overviewTop + eachH,
      midY: overviewTop + eachH * 0.5,
      waveHalfH: Math.max(6, eachH * 0.24),
      arcMaxH: Math.max(8, eachH * 0.44),
      duration: Math.max(0.01, state.trackDuration),
      beats: state.beats,
      sections: state.sections,
      audioBuffer: state.mainAudioBuffer,
    });
    const top2 = overviewTop + eachH + dualGap;
    overviewStrips.push({
      sourceIndex: 1,
      label: "Song 2",
      x: stripX,
      width: stripW,
      topY: top2,
      bottomY: top2 + eachH,
      midY: top2 + eachH * 0.5,
      waveHalfH: Math.max(6, eachH * 0.24),
      arcMaxH: Math.max(8, eachH * 0.44),
      duration: Math.max(0.01, state.otherDuration),
      beats: state.otherBeats,
      sections: state.otherSections,
      audioBuffer: state.otherAudioBuffer,
    });
  } else {
    overviewStrips.push({
      sourceIndex: 0,
      label: "",
      x: padX,
      width: innerW,
      topY: overviewTop,
      bottomY: overviewBottom,
      midY: overviewTop + overviewH * 0.5,
      waveHalfH: Math.max(10, overviewH * 0.24),
      arcMaxH: Math.max(14, overviewH * 0.46),
      duration: Math.max(0.01, state.trackDuration),
      beats: state.beats,
      sections: state.sections,
      audioBuffer: state.mainAudioBuffer,
    });
  }

  const stripsTop = overviewBottom + sectionGap;
  const stripsBottom = Math.max(stripsTop + 32, state.height - padBottom);
  const labelGutter = clamp(state.width * 0.14, 82, 128);
  const stripX = padX + labelGutter;
  const stripW = Math.max(40, state.width - stripX - padX);
  const rowGap = voiceCount >= 7 ? 3 : voiceCount >= 5 ? 4 : 6;
  const hasDualSplit =
    state.isDual && state.voices.some((v) => v.sourceIndex === 1);
  const splitExtraGap = hasDualSplit ? 8 : 0;
  const availStripsH = Math.max(
    voiceCount * 16,
    stripsBottom - stripsTop - rowGap * Math.max(0, voiceCount - 1) - splitExtraGap,
  );
  const rowH = availStripsH / voiceCount;

  const voiceStrips: AutocanonizerVoiceStripGeometry[] = [];
  let cursorY = stripsTop;
  let splitApplied = false;
  for (let i = 0; i < voiceCount; i += 1) {
    const voice = state.voices[i];
    if (hasDualSplit && !splitApplied && voice.sourceIndex === 1) {
      cursorY += splitExtraGap;
      splitApplied = true;
    }
    const topY = cursorY;
    const bottomY = topY + rowH;
    voiceStrips.push({
      voiceIndex: i,
      x: stripX,
      width: stripW,
      centerX: stripX + stripW * 0.5,
      topY,
      bottomY,
      midY: topY + rowH * 0.5,
      waveHalfH: Math.max(5, rowH * 0.42),
      gutterX: padX,
      gutterWidth: labelGutter - 6,
    });
    cursorY = bottomY + rowGap;
  }

  return {
    padX,
    overviewTop,
    overviewBottom,
    overviewStrips,
    stripsTop,
    stripsBottom,
    voiceStrips,
    windowSec: AUTOCANONIZER_WAVEFORM_WINDOW_SEC,
    sharedDuration,
  };
}

/**
 * Resolves the continuous live audio time (seconds) for an Autocanonizer voice,
 * preferring AudioContext-anchored `liveVoiceTimes` and falling back to beat start.
 */
function resolveAutocanonizerVoiceTime(
  state: AutocanonizerRenderState,
  voice: AutocanonizerVoiceDescriptor,
): number | null {
  const live = state.liveVoiceTimes?.[voice.key];
  if (typeof live === "number" && Number.isFinite(live)) {
    return clamp(live, 0, Math.max(0.01, voice.sourceDuration));
  }
  if (voice.activeBeatIndex !== null) {
    const beat = voice.sourceBeats[voice.activeBeatIndex];
    if (beat) {
      return clamp(beat.start, 0, Math.max(0.01, voice.sourceDuration));
    }
  }
  // Before playback begins, preview beat 0 targets so the strips are populated immediately.
  if (state.currentIndex < 0 && state.beats.length > 0) {
    const previewTarget = voice.isMain ? state.beats[0] : voice.targetAt(0);
    if (previewTarget) {
      return clamp(previewTarget.start, 0, Math.max(0.01, voice.sourceDuration));
    }
    return 0;
  }
  return null;
}

/**
 * Draws the Autocanonizer Waveform base canvas:
 * - Top full-track PCM overview(s) with section strips and colored canon jump arcs.
 * - Bottom stacked voice strip frames, voice labels, and zero-crossing baselines.
 */
function drawAutocanonizerWaveformBase(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  const layout = computeAutocanonizerWaveformLayout(state);
  if (!layout || state.beats.length === 0) {
    return;
  }

  ctx.save();

  // 1. Overview card backdrop & border.
  const overviewW = Math.max(0, state.width - layout.padX * 2);
  ctx.fillStyle = "rgba(255, 255, 255, 0.025)";
  ctx.fillRect(
    layout.padX,
    layout.overviewTop,
    overviewW,
    layout.overviewBottom - layout.overviewTop,
  );
  ctx.strokeStyle = "rgba(148, 197, 255, 0.14)";
  ctx.lineWidth = 1;
  ctx.strokeRect(
    layout.padX,
    layout.overviewTop,
    overviewW,
    layout.overviewBottom - layout.overviewTop,
  );

  // 2. Render each overview PCM strip (1 in solo mode, 2 in dual-song mode).
  for (const strip of layout.overviewStrips) {
    const peaks = resolveWaveformPeaks(
      strip.audioBuffer,
      strip.beats,
      strip.duration,
    );
    const spanRatio = clamp(strip.duration / layout.sharedDuration, 0.05, 1);
    const activeW = strip.width * spanRatio;

    if (strip.label && typeof ctx.fillText === "function") {
      ctx.font = "600 10px system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle =
        strip.sourceIndex === 0
          ? "rgba(130, 185, 255, 0.85)"
          : "rgba(255, 140, 232, 0.85)";
      ctx.fillText(strip.label, layout.padX + 6, strip.midY);
    }

    // Canon jump arcs for voices belonging to this overview source track.
    const stripVoices = state.voices.filter(
      (v) => !v.isMain && v.sourceIndex === strip.sourceIndex,
    );
    for (let vi = 0; vi < stripVoices.length; vi += 1) {
      const voice = stripVoices[vi];
      let maxDelta = 1;
      for (let i = 0; i < state.beats.length - 1; i += 1) {
        const cur = voice.targetAt(i);
        const next = voice.targetAt(i + 1);
        if (!cur || !next) continue;
        const delta = Math.abs(next.which - cur.which);
        if (delta > maxDelta) maxDelta = delta;
      }

      const dir = vi % 2 === 0 ? -1 : 1;
      ctx.strokeStyle = colorWithAlpha(
        voice.color,
        stripVoices.length >= 4 ? 0.34 : 0.48,
      );
      ctx.lineWidth = stripVoices.length >= 4 ? 1.2 : 1.7;

      for (let i = 1; i < state.beats.length - 1; i += 1) {
        const cur = voice.targetAt(i);
        const next = voice.targetAt(i + 1);
        if (!cur || !next) continue;
        const delta = next.which - cur.which;
        if (delta === 1) continue;
        const fromX =
          strip.x + (strip.width * cur.start) / layout.sharedDuration;
        const toX =
          strip.x + (strip.width * next.start) / layout.sharedDuration;
        const cx = (fromX + toX) * 0.5;
        const apex =
          strip.waveHalfH * 0.8 +
          (Math.abs(delta) / maxDelta) *
            Math.max(4, strip.arcMaxH - strip.waveHalfH * 0.8);
        const cy = strip.midY + dir * apex * 1.9;
        ctx.beginPath();
        ctx.moveTo(fromX, strip.midY);
        ctx.quadraticCurveTo(cx, cy, toX, strip.midY);
        ctx.stroke();
      }
    }

    // Mirrored overview PCM waveform bars (solid gapless columns).
    const cols = Math.max(48, Math.min(1600, Math.floor(activeW)));
    const colW = activeW / cols;
    const sampled = sampleWaveformWindow(peaks, 0, strip.duration, cols, false);
    const baseHue = strip.sourceIndex === 0 ? 212 : 316;

    for (let c = 0; c < sampled.count; c += 1) {
      if (!sampled.inBounds[c]) continue;
      const x0 = Math.round(strip.x + c * colW);
      const x1 = Math.round(strip.x + (c + 1) * colW);
      const barW = x1 - x0;
      if (barW <= 0) continue;
      const posH = Math.max(1, Math.abs(sampled.max[c]) * strip.waveHalfH);
      const negH = Math.max(1, Math.abs(sampled.min[c]) * strip.waveHalfH);
      const rmsH = Math.max(0.8, sampled.rms[c] * strip.waveHalfH);
      const bright = sampled.brightness[c];
      const hue = baseHue - 24 * (1 - bright);

      ctx.fillStyle = `hsla(${hue.toFixed(1)}, 78%, 62%, 0.32)`;
      ctx.fillRect(x0, strip.midY - posH, barW, posH + negH);

      ctx.fillStyle = `hsla(${hue.toFixed(1)}, 86%, 70%, 0.68)`;
      ctx.fillRect(x0, strip.midY - rmsH, barW, rmsH * 2);
    }

    // Thin section ribbon along the centerline of the overview.
    const secH = state.isDual ? 2 : 3;
    for (let s = 0; s < strip.sections.length; s += 1) {
      const sec = strip.sections[s];
      const sx = strip.x + (strip.width * sec.start) / layout.sharedDuration;
      const sw = Math.max(
        1,
        (strip.width * sec.duration) / layout.sharedDuration,
      );
      ctx.fillStyle = sectionHueColor(s, 0.55);
      ctx.fillRect(sx, strip.midY - secH * 0.5, sw, secH);
    }
  }

  // 3. Stacked live-scrolling voice strip cards and static labels.
  for (let i = 0; i < layout.voiceStrips.length; i += 1) {
    const strip = layout.voiceStrips[i];
    const voice = state.voices[i];
    if (!voice) continue;

    // Subtle divider between Song 1 and Song 2 voices in dual-song mode.
    if (
      state.isDual &&
      i > 0 &&
      voice.sourceIndex === 1 &&
      state.voices[i - 1]?.sourceIndex === 0
    ) {
      const dividerY = (layout.voiceStrips[i - 1].bottomY + strip.topY) * 0.5;
      ctx.save();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
      ctx.lineWidth = 1;
      if (typeof ctx.setLineDash === "function") {
        ctx.setLineDash([5, 5]);
      }
      ctx.beginPath();
      ctx.moveTo(layout.padX, dividerY);
      ctx.lineTo(state.width - layout.padX, dividerY);
      ctx.stroke();
      ctx.restore();
    }

    // Alternating row backdrop.
    ctx.fillStyle =
      i % 2 === 0 ? "rgba(255, 255, 255, 0.025)" : "rgba(255, 255, 255, 0.045)";
    ctx.fillRect(
      layout.padX,
      strip.topY,
      overviewW,
      strip.bottomY - strip.topY,
    );

    // Strip border around the scrolling deck area.
    ctx.strokeStyle = colorWithAlpha(voice.color, 0.18);
    ctx.lineWidth = 1;
    ctx.strokeRect(
      strip.x,
      strip.topY,
      strip.width,
      strip.bottomY - strip.topY,
    );

    // Zero-crossing baseline.
    ctx.strokeStyle = colorWithAlpha(voice.color, 0.22);
    ctx.beginPath();
    ctx.moveTo(strip.x, strip.midY);
    ctx.lineTo(strip.x + strip.width, strip.midY);
    ctx.stroke();

    // Left voice color pill + label.
    const dotX = strip.gutterX + 10;
    ctx.fillStyle = voice.color;
    ctx.beginPath();
    ctx.arc(dotX, strip.midY, 4, 0, Math.PI * 2);
    ctx.fill();

    if (typeof ctx.fillText === "function") {
      ctx.font =
        layout.voiceStrips.length >= 7
          ? "600 10px system-ui, sans-serif"
          : "600 11px system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = colorWithAlpha(voice.color, 0.95);
      ctx.fillText(
        voice.label,
        dotX + 8,
        strip.midY,
        Math.max(24, strip.gutterWidth - 48),
      );
    }
  }

  // Subtle -4s / +4s window indicators on the last voice strip.
  const lastStrip = layout.voiceStrips[layout.voiceStrips.length - 1];
  if (lastStrip && typeof ctx.fillText === "function") {
    const halfWin = layout.windowSec * 0.5;
    ctx.font = "600 9.5px system-ui, sans-serif";
    ctx.fillStyle = "rgba(200, 218, 240, 0.42)";
    ctx.textBaseline = "bottom";
    ctx.textAlign = "left";
    ctx.fillText(`-${halfWin.toFixed(0)}s`, lastStrip.x + 6, lastStrip.bottomY - 2);
    ctx.textAlign = "right";
    ctx.fillText(
      `+${halfWin.toFixed(0)}s`,
      lastStrip.x + lastStrip.width - 6,
      lastStrip.bottomY - 2,
    );
  }

  ctx.restore();
}

interface AutocanonizerVoiceDeckSegment {
  deckStartOffset: number;
  deckEndOffset: number;
  audioStartSec: number;
  audioEndSec: number;
}

interface AutocanonizerVoiceDeckSeam {
  deckOffsetSec: number;
  kind: "enter" | "jump" | "mute";
  toTimeSec: number;
  forward: boolean;
}

interface AutocanonizerVoiceTimeline {
  segments: AutocanonizerVoiceDeckSegment[];
  seams: AutocanonizerVoiceDeckSeam[];
  nextEntrySec: number | null;
}

/**
 * Builds the deterministic spliced canon timeline for one Autocanonizer voice
 * across `[-halfWin, +halfWin]` centered on `mainTime`. Silent spans remain
 * empty while upcoming entries, canon jumps, and cut-outs glide seamlessly
 * across the center playhead without popping in or teleporting.
 */
export function buildAutocanonizerVoiceTimeline(
  state: AutocanonizerRenderState,
  voice: AutocanonizerVoiceDescriptor,
  mainTime: number,
  voiceLiveTime: number | null,
  halfWin: number,
): AutocanonizerVoiceTimeline {
  const safeHalf = Math.max(0.5, halfWin);
  const srcDur = Math.max(0.01, voice.sourceDuration);

  // During finish-out (main ended, trailing voices play linearly), fall back to linear voice time.
  if (state.inFinishOut) {
    if (voiceLiveTime === null) {
      return { segments: [], seams: [], nextEntrySec: null };
    }
    return {
      segments: [
        {
          deckStartOffset: -safeHalf,
          deckEndOffset: safeHalf,
          audioStartSec: voiceLiveTime - safeHalf,
          audioEndSec: voiceLiveTime + safeHalf,
        },
      ],
      seams: [],
      nextEntrySec: null,
    };
  }

  // Main voice runs linearly along `0..trackDuration`.
  if (voice.isMain) {
    const startMain = Math.max(0, mainTime - safeHalf);
    const endMain = Math.min(state.trackDuration, mainTime + safeHalf);
    if (endMain <= startMain + 1e-4) {
      return { segments: [], seams: [], nextEntrySec: null };
    }
    return {
      segments: [
        {
          deckStartOffset: startMain - mainTime,
          deckEndOffset: endMain - mainTime,
          audioStartSec: startMain,
          audioEndSec: endMain,
        },
      ],
      seams: [],
      nextEntrySec: null,
    };
  }

  const mainBeats = state.beats;
  if (mainBeats.length === 0) {
    return { segments: [], seams: [], nextEntrySec: null };
  }

  const winStartMain = mainTime - safeHalf;
  const winEndMain = mainTime + safeHalf;
  const firstIdx = Math.max(0, findBeatIndexByTime(mainBeats, winStartMain) - 1);

  type Run = {
    startMainSec: number;
    endMainSec: number;
    startAudioSec: number;
    firstTargetWhich: number;
    lastTargetWhich: number;
  };

  const runs: Run[] = [];
  const seams: AutocanonizerVoiceDeckSeam[] = [];
  let activeRun: Run | null = null;
  let prevHadTarget = false;
  let prevTargetWhich: number | null = null;

  // Seed predecessor state from the beat immediately preceding the scan start.
  if (firstIdx > 0) {
    const prevTarget = voice.targetAt(firstIdx - 1);
    prevHadTarget = prevTarget !== null;
    prevTargetWhich = prevTarget ? prevTarget.which : null;
  }

  for (let m = firstIdx; m < mainBeats.length; m += 1) {
    const mb = mainBeats[m];
    const mbStart = mb.start;
    const nextMb = mainBeats[m + 1];
    // Align beat end with next beat start when sequential so adjacent runs meet with zero seam gap.
    const mbEnd =
      nextMb && nextMb.start > mbStart
        ? nextMb.start
        : mbStart + Math.max(0.01, mb.duration);
    if (mbStart >= winEndMain) {
      break;
    }
    const target = voice.targetAt(m);
    if (mbEnd <= winStartMain) {
      prevHadTarget = target !== null;
      prevTargetWhich = target ? target.which : null;
      continue;
    }

    if (target !== null) {
      const contiguous =
        activeRun !== null && target.which === activeRun.lastTargetWhich + 1;
      if (contiguous && activeRun) {
        activeRun.endMainSec = mbEnd;
        activeRun.lastTargetWhich = target.which;
      } else {
        if (activeRun) {
          runs.push(activeRun);
        }
        // Only record a transition seam if the boundary falls inside the visible window.
        if (mbStart > winStartMain + 1e-4 && mbStart < winEndMain - 1e-4) {
          const isJump = prevHadTarget && prevTargetWhich !== null;
          seams.push({
            deckOffsetSec: mbStart - mainTime,
            kind: isJump ? "jump" : "enter",
            toTimeSec: target.start,
            forward:
              prevTargetWhich !== null ? target.which >= prevTargetWhich : true,
          });
        }
        activeRun = {
          startMainSec: mbStart,
          endMainSec: mbEnd,
          startAudioSec: target.start,
          firstTargetWhich: target.which,
          lastTargetWhich: target.which,
        };
      }
      prevHadTarget = true;
      prevTargetWhich = target.which;
    } else {
      if (activeRun) {
        runs.push(activeRun);
        activeRun = null;
        if (mbStart > winStartMain + 1e-4 && mbStart < winEndMain - 1e-4) {
          seams.push({
            deckOffsetSec: mbStart - mainTime,
            kind: "mute",
            toTimeSec: 0,
            forward: true,
          });
        }
      }
      prevHadTarget = false;
      prevTargetWhich = null;
    }
  }
  if (activeRun) {
    runs.push(activeRun);
  }

  const segments: AutocanonizerVoiceDeckSegment[] = [];
  for (const run of runs) {
    const clippedStartMain = Math.max(winStartMain, run.startMainSec);
    const clippedEndMain = Math.min(winEndMain, run.endMainSec);
    if (clippedEndMain <= clippedStartMain + 1e-4) {
      continue;
    }
    const deckStartOffset = clippedStartMain - mainTime;
    const deckEndOffset = clippedEndMain - mainTime;
    const expectedAudioAtZero = run.startAudioSec + (mainTime - run.startMainSec);
    let audioStartSec: number;
    let audioEndSec: number;

    // Anchor the run spanning the center playhead to Web Audio time ONLY when
    // `voiceLiveTime` actually belongs to this run (guards against timer jitter
    // right as `mainTime` crosses a canon jump boundary before `playBeat` fires).
    const activeBeatMatchesRun =
      voice.activeBeatIndex === null ||
      (voice.activeBeatIndex >= run.firstTargetWhich &&
        voice.activeBeatIndex <= run.lastTargetWhich);
    const liveTimeBelongsToRun =
      voiceLiveTime !== null &&
      activeBeatMatchesRun &&
      Math.abs(voiceLiveTime - expectedAudioAtZero) < 0.25;

    if (
      deckStartOffset <= 1e-4 &&
      deckEndOffset >= -1e-4 &&
      liveTimeBelongsToRun &&
      voiceLiveTime !== null
    ) {
      audioStartSec = voiceLiveTime + deckStartOffset;
      audioEndSec = voiceLiveTime + deckEndOffset;
    } else {
      audioStartSec = run.startAudioSec + (clippedStartMain - run.startMainSec);
      audioEndSec = run.startAudioSec + (clippedEndMain - run.startMainSec);
    }

    audioStartSec = clamp(audioStartSec, -safeHalf, srcDur + safeHalf);
    audioEndSec = clamp(audioEndSec, -safeHalf, srcDur + safeHalf);
    segments.push({
      deckStartOffset,
      deckEndOffset,
      audioStartSec,
      audioEndSec,
    });
  }

  let nextEntrySec: number | null = null;
  if (voiceLiveTime === null) {
    for (const seam of seams) {
      if (seam.kind === "enter" && seam.deckOffsetSec >= 0) {
        nextEntrySec = seam.deckOffsetSec;
        break;
      }
    }
  }

  return { segments, seams, nextEntrySec };
}

/**
 * Draws the 60fps Autocanonizer Waveform overlay:
 * - Overview zoom bracket and multi-voice glowing playheads + unison lock rings.
 * - Stacked live-scrolling spliced PCM voice strips locked to a shared center playhead.
 */
function drawAutocanonizerWaveformOverlay(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  const layout = computeAutocanonizerWaveformLayout(state);
  if (!layout || state.beats.length === 0) {
    return;
  }

  const halfWin = layout.windowSec * 0.5;
  const mainVoice = state.voices[0];
  const mainTime = mainVoice
    ? resolveAutocanonizerVoiceTime(state, mainVoice) ?? 0
    : 0;

  // Pre-resolve peaks per source track (O(1) WeakMap cache hits after first frame).
  const mainPeaks = resolveWaveformPeaks(
    state.mainAudioBuffer,
    state.beats,
    state.trackDuration,
  );
  const otherPeaks =
    state.isDual && state.otherBeats.length > 0
      ? resolveWaveformPeaks(
          state.otherAudioBuffer,
          state.otherBeats,
          state.otherDuration,
        )
      : mainPeaks;

  const resolvedTimes = state.voices.map((voice) =>
    resolveAutocanonizerVoiceTime(state, voice),
  );

  ctx.save();

  // 1. Overview zoom bracket around main voice + per-voice playhead needles.
  const mainOverview = layout.overviewStrips[0];
  if (mainOverview) {
    const winX0 =
      mainOverview.x +
      (mainOverview.width * Math.max(0, mainTime - halfWin)) /
        layout.sharedDuration;
    const winX1 =
      mainOverview.x +
      (mainOverview.width * Math.min(mainOverview.duration, mainTime + halfWin)) /
        layout.sharedDuration;
    const bracketTop = mainOverview.midY - mainOverview.waveHalfH - 4;
    const bracketH = mainOverview.waveHalfH * 2 + 8;
    ctx.fillStyle = "rgba(79, 143, 255, 0.14)";
    ctx.fillRect(winX0, bracketTop, Math.max(2, winX1 - winX0), bracketH);
    ctx.strokeStyle = "rgba(79, 143, 255, 0.55)";
    ctx.lineWidth = 1.2;
    ctx.strokeRect(winX0, bracketTop, Math.max(2, winX1 - winX0), bracketH);
  }

  for (let i = state.voices.length - 1; i >= 0; i -= 1) {
    const voice = state.voices[i];
    const tSec = resolvedTimes[i];
    if (tSec === null) continue;
    const strip =
      layout.overviewStrips.find((s) => s.sourceIndex === voice.sourceIndex) ??
      layout.overviewStrips[0];
    if (!strip) continue;
    const px = strip.x + (strip.width * tSec) / layout.sharedDuration;

    ctx.strokeStyle = voice.color;
    ctx.lineWidth = voice.isMain ? 2 : 1.6;
    ctx.beginPath();
    ctx.moveTo(px, strip.midY - strip.waveHalfH - 5);
    ctx.lineTo(px, strip.midY + strip.waveHalfH + 5);
    ctx.stroke();

    ctx.fillStyle = voice.color;
    ctx.beginPath();
    ctx.arc(px, strip.midY, voice.isMain ? 3.8 : 3, 0, Math.PI * 2);
    ctx.fill();
  }

  // Highlight unison lock on the main overview when a same-song canon voice aligns with main.
  if (mainOverview && mainVoice && state.currentIndex >= 0) {
    for (let i = 1; i < state.voices.length; i += 1) {
      const voice = state.voices[i];
      const tSec = resolvedTimes[i];
      if (
        voice.sourceIndex === 0 &&
        tSec !== null &&
        Math.abs(tSec - mainTime) < 0.14
      ) {
        const px =
          mainOverview.x +
          (mainOverview.width * mainTime) / layout.sharedDuration;
        ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(px, mainOverview.midY, 6.5, 0, Math.PI * 2);
        ctx.stroke();
        break;
      }
    }
  }

  // 2. Stacked live-scrolling spliced PCM voice strips.
  const firstStrip = layout.voiceStrips[0];
  const lastStrip = layout.voiceStrips[layout.voiceStrips.length - 1];
  const beatStride = Math.max(1, state.visualDensity ?? 1);

  for (let i = 0; i < layout.voiceStrips.length; i += 1) {
    const strip = layout.voiceStrips[i];
    const voice = state.voices[i];
    if (!voice) continue;
    const voiceTime = resolvedTimes[i];
    const timeline = buildAutocanonizerVoiceTimeline(
      state,
      voice,
      mainTime,
      voiceTime,
      halfWin,
    );

    // Right-aligned live delta / countdown / status badge in the left gutter.
    if (typeof ctx.fillText === "function") {
      ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      if (voiceTime === null) {
        if (timeline.nextEntrySec !== null) {
          ctx.fillStyle = colorWithAlpha(voice.color, 0.6);
          ctx.fillText(
            `in ${timeline.nextEntrySec.toFixed(1)}s`,
            strip.gutterX + strip.gutterWidth,
            strip.midY,
          );
        } else {
          ctx.fillStyle = "rgba(180, 195, 215, 0.42)";
          ctx.fillText("—", strip.gutterX + strip.gutterWidth, strip.midY);
        }
      } else {
        const badgeText = voice.isMain
          ? "0s"
          : voice.sourceIndex === 1
            ? formatTimeLabel(voiceTime)
            : formatSignedTimeDelta(voiceTime - mainTime);
        ctx.fillStyle = colorWithAlpha(voice.color, 0.85);
        ctx.fillText(badgeText, strip.gutterX + strip.gutterWidth, strip.midY);
      }
    }

    if (timeline.segments.length === 0 && timeline.seams.length === 0) {
      continue;
    }

    const peaks = voice.sourceIndex === 1 ? otherPeaks : mainPeaks;
    const pxPerSec = strip.width / layout.windowSec;
    const stripInnerH = Math.max(0, strip.bottomY - strip.topY - 2);
    const gainScale = clamp(voice.gain ?? 1, 0.25, 1.35);
    const stripBinsPerBucket = resolveTimeLockedBinsPerBucket(
      peaks,
      layout.windowSec,
      strip.width,
    );

    ctx.save();
    if (typeof ctx.rect === "function" && typeof ctx.clip === "function") {
      ctx.beginPath();
      ctx.rect(
        strip.x + 1,
        strip.topY + 1,
        Math.max(0, strip.width - 2),
        stripInnerH,
      );
      ctx.clip();
    }

    // 2a. Render each active canon segment clipped cleanly to its exact pixel span.
    const srcBeats = voice.sourceBeats;
    for (const seg of timeline.segments) {
      const segSpanSec = seg.deckEndOffset - seg.deckStartOffset;
      if (segSpanSec <= 1e-4) continue;
      const segX0 = Math.round(strip.centerX + seg.deckStartOffset * pxPerSec);
      const segX1 = Math.round(strip.centerX + seg.deckEndOffset * pxPerSec);
      const segW = segX1 - segX0;
      if (segW <= 0) continue;

      ctx.save();
      if (typeof ctx.rect === "function" && typeof ctx.clip === "function") {
        ctx.beginPath();
        ctx.rect(segX0, strip.topY + 1, segW, stripInnerH);
        ctx.clip();
      }

      // Scrolling 3-tier beat grid ticks for this segment's source beats.
      const useCustomMeterGrid =
        voice.sourceIndex === 0 && Boolean(state.meterGrid);
      const rawMainBeats = state.rawMainBeats ?? srcBeats;
      const rawFirst = Math.max(
        0,
        findBeatIndexByTime(srcBeats, seg.audioStartSec) - beatStride,
      );
      const firstIdx = Math.floor(rawFirst / beatStride) * beatStride;
      for (let b = firstIdx; b < srcBeats.length; b += beatStride) {
        const beat = srcBeats[b];
        if (beat.start > seg.audioEndSec + 0.2) break;
        if (beat.start < seg.audioStartSec - 0.2) continue;
        const rawIdx = Math.floor(b / beatStride);
        const rawBeat = useCustomMeterGrid ? (rawMainBeats[rawIdx] ?? beat) : beat;
        const gridLines = useCustomMeterGrid
          ? resolveWaveformBeatGridLines(
              rawBeat,
              rawIdx,
              rawMainBeats,
              state.meterGrid,
            )
          : [
              {
                timeSec: beat.start,
                accentTier:
                  beat.indexInParent === 0
                    ? ("downbeat" as const)
                    : ("beat" as const),
                isSubdivision: false,
              },
            ];
        for (const line of gridLines) {
          const lx =
            strip.centerX +
            (seg.deckStartOffset + (line.timeSec - seg.audioStartSec)) * pxPerSec;
          if (lx < segX0 - 10 || lx > segX1 + 10) continue;
          const isDownbeat = line.accentTier === "downbeat";
          const isGroupAccent = line.accentTier === "group";
          ctx.strokeStyle = isDownbeat
            ? colorWithAlpha(voice.color, 0.34)
            : isGroupAccent
              ? colorWithAlpha(voice.color, 0.19)
              : line.isSubdivision
                ? "rgba(255, 255, 255, 0.04)"
                : "rgba(255, 255, 255, 0.07)";
          ctx.lineWidth = isDownbeat
            ? 1.35
            : isGroupAccent
              ? 1.05
              : line.isSubdivision
                ? 0.65
                : 0.8;
          ctx.beginPath();
          ctx.moveTo(lx, strip.topY + 2);
          ctx.lineTo(lx, strip.bottomY - 2);
          ctx.stroke();
        }
      }

      // Time-locked gapless PCM bars using a single uniform stride across all segments.
      const slice = sampleTimeLockedWaveformWindow(
        peaks,
        seg.audioStartSec,
        seg.audioEndSec,
        Math.max(1, Math.ceil(segW)),
        stripBinsPerBucket,
      );

      for (let c = 0; c < slice.count; c += 1) {
        const x0 = Math.round(
          strip.centerX +
            (seg.deckStartOffset + (slice.startSec[c] - seg.audioStartSec)) *
              pxPerSec,
        );
        const x1 = Math.round(
          strip.centerX +
            (seg.deckStartOffset + (slice.endSec[c] - seg.audioStartSec)) *
              pxPerSec,
        );
        const barW = x1 - x0;
        if (barW <= 0) continue;
        const midX = (x0 + x1) * 0.5;
        const isPast = midX < strip.centerX;
        const pastFade = isPast ? 0.52 : 1;
        const posH = Math.max(
          1,
          Math.min(
            strip.waveHalfH,
            Math.abs(slice.max[c]) * strip.waveHalfH * gainScale,
          ),
        );
        const negH = Math.max(
          1,
          Math.min(
            strip.waveHalfH,
            Math.abs(slice.min[c]) * strip.waveHalfH * gainScale,
          ),
        );
        const rmsH = Math.max(
          0.8,
          Math.min(strip.waveHalfH, slice.rms[c] * strip.waveHalfH * gainScale),
        );

        ctx.fillStyle = colorWithAlpha(voice.color, 0.34 * pastFade);
        ctx.fillRect(x0, strip.midY - posH, barW, posH + negH);

        ctx.fillStyle = colorWithAlpha(voice.color, 0.88 * pastFade);
        ctx.fillRect(x0, strip.midY - rmsH, barW, rmsH * 2);
      }

      ctx.restore();
    }

    // 2b. Render entry, canon-jump, and mute transition seams smoothly scrolling with the tape.
    for (const seam of timeline.seams) {
      const sx = Math.round(strip.centerX + seam.deckOffsetSec * pxPerSec);
      if (sx < strip.x || sx > strip.x + strip.width) {
        continue;
      }
      const isPast = seam.deckOffsetSec < 0;
      const lineAlpha =
        seam.kind === "mute"
          ? isPast
            ? 0.25
            : 0.48
          : isPast
            ? 0.45
            : 0.92;

      if (seam.kind !== "mute") {
        ctx.fillStyle = colorWithAlpha(voice.color, isPast ? 0.08 : 0.2);
        ctx.fillRect(sx - 2, strip.topY + 1, 4, stripInnerH);
      }

      ctx.strokeStyle = colorWithAlpha(voice.color, lineAlpha);
      ctx.lineWidth = seam.kind === "mute" ? 1.2 : isPast ? 1.4 : 2;
      ctx.beginPath();
      ctx.moveTo(sx, strip.topY + 2);
      ctx.lineTo(sx, strip.bottomY - 2);
      ctx.stroke();

      // Compact timestamp tag beside upcoming entry/jump seams when strip is tall enough.
      if (
        seam.kind !== "mute" &&
        !isPast &&
        stripInnerH >= 24 &&
        typeof ctx.fillText === "function"
      ) {
        const prefix =
          seam.kind === "enter" ? "▸" : seam.forward ? "↷" : "↶";
        const tag = `${prefix} ${formatTimeLabel(seam.toTimeSec)}`;
        ctx.font = "700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        const tw =
          typeof ctx.measureText === "function"
            ? ctx.measureText(tag).width
            : tag.length * 5.8;
        const pillW = tw + 8;
        const pillH = 14;
        const pillX = Math.min(strip.x + strip.width - pillW - 3, sx + 4);
        const pillY = strip.topY + 3;
        ctx.fillStyle = "rgba(10, 14, 24, 0.82)";
        ctx.fillRect(pillX, pillY, pillW, pillH);
        ctx.strokeStyle = colorWithAlpha(voice.color, 0.8);
        ctx.lineWidth = 1;
        ctx.strokeRect(pillX, pillY, pillW, pillH);
        ctx.fillStyle = colorWithAlpha(voice.color, 0.96);
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(tag, pillX + 4, pillY + pillH * 0.5);
      }
    }

    ctx.restore();
  }

  // 3. Shared vertical center playhead across all stacked voice strips + timestamp badge.
  if (firstStrip && lastStrip) {
    ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(firstStrip.centerX, firstStrip.topY);
    ctx.lineTo(firstStrip.centerX, lastStrip.bottomY);
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(firstStrip.centerX, firstStrip.topY + 7);
    ctx.lineTo(firstStrip.centerX - 4.5, firstStrip.topY);
    ctx.lineTo(firstStrip.centerX + 4.5, firstStrip.topY);
    ctx.closePath();
    ctx.fill();

    if (typeof ctx.fillText === "function") {
      const label = formatWaveformReadout(mainTime);
      ctx.font = "700 10px ui-monospace, SFMono-Regular, Menlo, monospace";
      const tw =
        typeof ctx.measureText === "function"
          ? ctx.measureText(label).width
          : label.length * 6.2;
      const pillW = tw + 10;
      const pillH = 15;
      const pillX = firstStrip.centerX - pillW * 0.5;
      const pillY = Math.max(layout.overviewBottom + 1, firstStrip.topY - pillH - 2);
      ctx.fillStyle = "rgba(10, 14, 24, 0.86)";
      ctx.fillRect(pillX, pillY, pillW, pillH);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.6)";
      ctx.lineWidth = 1;
      ctx.strokeRect(pillX, pillY, pillW, pillH);
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, firstStrip.centerX, pillY + pillH * 0.5);
    }
  }

  ctx.restore();
}

/**
 * Hit-tests clicks on either the top overview waveform strip(s) or any stacked
 * scrolling voice strip, resolving back to the corresponding main beat index.
 */
function hitTestAutocanonizerWaveform(
  wx: number,
  wy: number,
  state: AutocanonizerRenderState,
): number | null {
  const layout = computeAutocanonizerWaveformLayout(state);
  if (!layout || state.beats.length === 0) {
    return null;
  }

  // 1. Check top overview strip(s).
  for (const strip of layout.overviewStrips) {
    if (
      wx >= strip.x &&
      wx <= strip.x + strip.width &&
      wy >= strip.topY &&
      wy <= strip.bottomY
    ) {
      const ratio = clamp((wx - strip.x) / Math.max(1, strip.width), 0, 1);
      const targetTime = ratio * layout.sharedDuration;
      if (strip.sourceIndex === 0) {
        return findBeatIndexByTime(state.beats, targetTime);
      }
      const otherVoice = state.voices.find((v) => v.sourceIndex === 1);
      const targetIdx = findBeatIndexByTime(strip.beats, targetTime);
      return otherVoice
        ? findMainBeatForVoiceTarget(otherVoice, targetIdx, state.beats.length)
        : findBeatIndexByTime(state.beats, targetTime);
    }
  }

  // 2. Check bottom stacked scrolling voice strips (aligned directly to main playback offset).
  const mainVoice = state.voices[0];
  const mainTime = mainVoice
    ? resolveAutocanonizerVoiceTime(state, mainVoice) ?? 0
    : 0;
  for (let i = 0; i < layout.voiceStrips.length; i += 1) {
    const strip = layout.voiceStrips[i];
    if (
      wx >= strip.x &&
      wx <= strip.x + strip.width &&
      wy >= strip.topY &&
      wy <= strip.bottomY
    ) {
      if (!state.inFinishOut) {
        const targetMainTime = clamp(
          mainTime +
            ((wx - strip.centerX) / Math.max(1, strip.width)) * layout.windowSec,
          0,
          Math.max(0.01, state.trackDuration),
        );
        return findBeatIndexByTime(state.beats, targetMainTime);
      }
      const voice = state.voices[i];
      if (!voice) continue;
      const baseTime = resolveAutocanonizerVoiceTime(state, voice);
      if (baseTime === null) {
        return null;
      }
      const targetTime = clamp(
        baseTime +
          ((wx - strip.centerX) / Math.max(1, strip.width)) * layout.windowSec,
        0,
        Math.max(0.01, voice.sourceDuration),
      );
      const targetIdx = findBeatIndexByTime(voice.sourceBeats, targetTime);
      return voice.isMain
        ? targetIdx
        : findMainBeatForVoiceTarget(voice, targetIdx, state.beats.length);
    }
  }

  return null;
}

// ============================================================================
// Dispatcher API used by AutocanonizerViz
// ============================================================================

/**
 * Renders the static base canvas layer for non-Classic Autocanonizer styles (1..11).
 */
export function drawAutocanonizerCustomBase(
  vizIndex: number,
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  switch (vizIndex) {
    case 1:
      drawVoiceLanesBase(ctx, state);
      break;
    case 2:
      drawCanonRingsBase(ctx, state);
      break;
    case 3:
      drawCanonOffsetBase(ctx, state);
      break;
    case 4:
      drawTapeLoopBase(ctx, state);
      break;
    case 5:
      drawCounterpointLoomBase(ctx, state);
      break;
    case 6:
      drawHarmonyMandalaBase(ctx, state);
      break;
    case 7:
      drawStereoSoundstageBase(ctx, state);
      break;
    case 8:
      drawPianoRollBase(ctx, state);
      break;
    case 9:
      drawAutocanonizerSoundscapeBase(ctx, state);
      break;
    case 10:
      drawAutocanonizerManifoldBase(ctx, state);
      break;
    case 11:
      drawAutocanonizerWaveformBase(ctx, state);
      break;
    default:
      break;
  }
}

/**
 * Renders the dynamic overlay canvas layer for non-Classic Autocanonizer styles (1..11).
 */
export function drawAutocanonizerCustomOverlay(
  vizIndex: number,
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  switch (vizIndex) {
    case 1:
      drawVoiceLanesOverlay(ctx, state);
      break;
    case 2:
      drawCanonRingsOverlay(ctx, state);
      break;
    case 3:
      drawCanonOffsetOverlay(ctx, state);
      break;
    case 4:
      drawTapeLoopOverlay(ctx, state);
      break;
    case 5:
      drawCounterpointLoomOverlay(ctx, state);
      break;
    case 6:
      drawHarmonyMandalaOverlay(ctx, state);
      break;
    case 7:
      drawStereoSoundstageOverlay(ctx, state);
      break;
    case 8:
      drawPianoRollOverlay(ctx, state);
      break;
    case 9:
      drawAutocanonizerSoundscapeOverlay(ctx, state);
      break;
    case 10:
      drawAutocanonizerManifoldOverlay(ctx, state);
      break;
    case 11:
      drawAutocanonizerWaveformOverlay(ctx, state);
      break;
    default:
      break;
  }
}

/**
 * Resolves a world-space click `(wx, wy)` in a non-Classic Autocanonizer style
 * into the target main beat index, or `null` when outside interactive bounds.
 */
export function hitTestAutocanonizerCustomViz(
  vizIndex: number,
  wx: number,
  wy: number,
  state: AutocanonizerRenderState,
): number | null {
  switch (vizIndex) {
    case 1:
      return hitTestVoiceLanes(wx, wy, state);
    case 2:
      return hitTestCanonRings(wx, wy, state);
    case 3:
      return hitTestCanonOffset(wx, wy, state);
    case 4:
      return hitTestTapeLoop(wx, wy, state);
    case 5:
      return hitTestCounterpointLoom(wx, wy, state);
    case 6:
      return hitTestHarmonyMandala(wx, wy, state);
    case 7:
      return hitTestStereoSoundstage(wx, wy, state);
    case 8:
      return hitTestPianoRoll(wx, wy, state);
    case 9:
      return hitTestAutocanonizerSoundscape(wx, wy, state);
    case 10:
      return hitTestAutocanonizerManifold(wx, wy, state);
    case 11:
      return hitTestAutocanonizerWaveform(wx, wy, state);
    default:
      return null;
  }
}
