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
// 4. Echo Matrix (2D Beat-vs-Beat offset grid with live voice diagonals)
// ============================================================================

function computeEchoMatrixBounds(state: AutocanonizerRenderState): PlotBounds {
  const padTop = 36;
  const padBottom = 26;
  const padSide = 28;
  const maxW = Math.max(60, state.width - padSide * 2);
  const maxH = Math.max(60, state.height - padTop - padBottom);
  const size = Math.min(maxW, maxH);
  const left = (state.width - size) * 0.5;
  const top = padTop + (maxH - size) * 0.5;
  return {
    left,
    top,
    right: left + size,
    bottom: top + size,
    width: size,
    height: size,
  };
}

function getMatrixPoint(
  bounds: PlotBounds,
  mainIdx: number,
  mainTotal: number,
  targetIdx: number,
  targetTotal: number,
): { x: number; y: number } {
  const xFrac = clamp(mainIdx / Math.max(1, mainTotal - 1), 0, 1);
  const yFrac = clamp(targetIdx / Math.max(1, targetTotal - 1), 0, 1);
  return {
    x: bounds.left + xFrac * bounds.width,
    y: bounds.bottom - yFrac * bounds.height,
  };
}

function drawEchoMatrixBase(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  if (state.beats.length === 0 || state.width <= 0 || state.height <= 0) {
    return;
  }
  const bounds = computeEchoMatrixBounds(state);
  const mainCount = state.beats.length;
  const yBeats =
    state.isDual && !state.quadMode && state.otherBeats.length > 0
      ? state.otherBeats
      : state.beats;
  const yCount = yBeats.length;

  ctx.save();

  // Dark matrix panel backdrop.
  ctx.fillStyle = "rgba(8, 12, 22, 0.58)";
  ctx.fillRect(bounds.left, bounds.top, bounds.width, bounds.height);

  // Downsampled section & loudness self-similarity heatmap backdrop.
  const gridN = Math.min(48, Math.max(12, Math.min(mainCount, yCount)));
  const cellW = bounds.width / gridN;
  const cellH = bounds.height / gridN;
  for (let gx = 0; gx < gridN; gx += 1) {
    const bx =
      state.beats[Math.min(mainCount - 1, Math.floor((gx / gridN) * mainCount))];
    if (!bx) continue;
    for (let gy = 0; gy < gridN; gy += 1) {
      const by =
        yBeats[Math.min(yCount - 1, Math.floor((gy / gridN) * yCount))];
      if (!by) continue;
      const volDiff = Math.abs(bx.median_volume - by.median_volume);
      const sameSection = !state.isDual && bx.section === by.section;
      const sim = clamp((sameSection ? 0.55 : 0.25) * (1 - volDiff), 0, 0.65);
      if (sim < 0.14) continue;
      ctx.fillStyle = sameSection
        ? sectionHueColor(bx.section, sim * 0.26)
        : `rgba(120, 165, 255, ${(sim * 0.18).toFixed(3)})`;
      ctx.fillRect(
        bounds.left + gx * cellW,
        bounds.bottom - (gy + 1) * cellH,
        cellW + 0.5,
        cellH + 0.5,
      );
    }
  }

  // Border & main unison diagonal (y = x).
  ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
  ctx.lineWidth = 1;
  ctx.strokeRect(bounds.left, bounds.top, bounds.width, bounds.height);

  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
  ctx.lineWidth = 1;
  if (typeof ctx.setLineDash === "function") {
    ctx.setLineDash([4, 4]);
  }
  ctx.beginPath();
  ctx.moveTo(bounds.left, bounds.bottom);
  ctx.lineTo(bounds.right, bounds.top);
  ctx.stroke();
  ctx.restore();

  // Translucent canon voice diagonal traces across the matrix.
  for (let vIdx = state.voices.length - 1; vIdx >= 0; vIdx -= 1) {
    const voice = state.voices[vIdx];
    const targetTotal = Math.max(1, voice.sourceBeats.length);
    let prev: { x: number; y: number } | null = null;
    let prevWhich: number | null = null;

    for (let i = 0; i < mainCount; i += 1) {
      const target = voice.targetAt(i);
      if (!target) {
        prev = null;
        prevWhich = null;
        continue;
      }
      const pt = getMatrixPoint(bounds, i, mainCount, target.which, targetTotal);
      if (prev && prevWhich !== null) {
        const isJump = !voice.isMain && target.which !== prevWhich + 1;
        if (isJump) {
          ctx.save();
          ctx.strokeStyle = colorWithAlpha(voice.color, 0.24);
          ctx.lineWidth = 1;
          if (typeof ctx.setLineDash === "function") {
            ctx.setLineDash([2, 3]);
          }
          ctx.beginPath();
          ctx.moveTo(prev.x, prev.y);
          ctx.lineTo(pt.x, pt.y);
          ctx.stroke();
          ctx.restore();
        } else {
          ctx.strokeStyle = colorWithAlpha(
            voice.color,
            voice.isMain ? 0.65 : 0.72,
          );
          ctx.lineWidth = voice.isMain ? 2 : 1.8;
          ctx.beginPath();
          ctx.moveTo(prev.x, prev.y);
          ctx.lineTo(pt.x, pt.y);
          ctx.stroke();
        }
      }
      prev = pt;
      prevWhich = target.which;
    }
  }

  // Axis captions & legend.
  if (typeof ctx.fillText === "function") {
    ctx.font = "500 10px system-ui, sans-serif";
    ctx.fillStyle = "rgba(200, 214, 235, 0.65)";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(
      "Main Beat →",
      bounds.left + bounds.width * 0.5,
      bounds.bottom + 8,
    );
  }
  drawVoiceLegend(ctx, state.voices, 18, 18, Math.max(120, state.width - 36));

  ctx.restore();
}

function drawEchoMatrixOverlay(
  ctx: CanvasRenderingContext2D,
  state: AutocanonizerRenderState,
): void {
  if (state.beats.length === 0 || state.currentIndex < 0) {
    return;
  }
  const bounds = computeEchoMatrixBounds(state);
  const mainCount = state.beats.length;
  const diagPt = getMatrixPoint(
    bounds,
    state.currentIndex,
    mainCount,
    state.currentIndex,
    mainCount,
  );

  ctx.save();

  // Live scan column at current main beat + horizontal reference through main diagonal.
  ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(diagPt.x, bounds.top);
  ctx.lineTo(diagPt.x, bounds.bottom);
  ctx.stroke();

  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(bounds.left, diagPt.y);
  ctx.lineTo(bounds.right, diagPt.y);
  ctx.stroke();

  const tailLen = 18;
  for (const voice of state.voices) {
    const targetTotal = Math.max(1, voice.sourceBeats.length);

    // Glowing diagonal comet tail leading up to the current beat.
    if (!state.inFinishOut) {
      const startTail = Math.max(0, state.currentIndex - tailLen);
      let prev: { x: number; y: number } | null = null;
      let prevWhich: number | null = null;
      for (let i = startTail; i <= state.currentIndex; i += 1) {
        const target = voice.targetAt(i);
        if (!target) {
          prev = null;
          prevWhich = null;
          continue;
        }
        const pt = getMatrixPoint(
          bounds,
          i,
          mainCount,
          target.which,
          targetTotal,
        );
        if (
          prev &&
          prevWhich !== null &&
          (voice.isMain || target.which === prevWhich + 1)
        ) {
          const frac =
            (i - startTail) / Math.max(1, state.currentIndex - startTail);
          ctx.strokeStyle = colorWithAlpha(voice.color, 0.2 + frac * 0.78);
          ctx.lineWidth = 3.2;
          ctx.beginPath();
          ctx.moveTo(prev.x, prev.y);
          ctx.lineTo(pt.x, pt.y);
          ctx.stroke();
        }
        prev = pt;
        prevWhich = target.which;
      }
    }

    if (voice.activeBeatIndex !== null) {
      const pt = getMatrixPoint(
        bounds,
        state.currentIndex,
        mainCount,
        voice.activeBeatIndex,
        targetTotal,
      );

      // Dashed offset connector back to the main diagonal so canon lag/lead stands out.
      if (!voice.isMain) {
        ctx.save();
        ctx.strokeStyle = colorWithAlpha(voice.color, 0.45);
        ctx.lineWidth = 1.2;
        if (typeof ctx.setLineDash === "function") {
          ctx.setLineDash([3, 3]);
        }
        ctx.beginPath();
        ctx.moveTo(diagPt.x, diagPt.y);
        ctx.lineTo(pt.x, pt.y);
        ctx.stroke();
        ctx.restore();
      }

      ctx.fillStyle = colorWithAlpha(voice.color, 0.3);
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 9.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = voice.color;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 2.1, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}

function hitTestEchoMatrix(
  wx: number,
  wy: number,
  state: AutocanonizerRenderState,
): number | null {
  if (state.beats.length === 0) {
    return null;
  }
  const bounds = computeEchoMatrixBounds(state);
  if (
    wx < bounds.left - 12 ||
    wx > bounds.right + 12 ||
    wy < bounds.top - 12 ||
    wy > bounds.bottom + 12
  ) {
    return null;
  }
  const frac = clamp((wx - bounds.left) / Math.max(1, bounds.width), 0, 1);
  return Math.round(frac * (state.beats.length - 1));
}

// ============================================================================
// Dispatcher API used by AutocanonizerViz
// ============================================================================

/**
 * Renders the static base canvas layer for non-Classic Autocanonizer styles (1..4).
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
      drawEchoMatrixBase(ctx, state);
      break;
    default:
      break;
  }
}

/**
 * Renders the dynamic overlay canvas layer for non-Classic Autocanonizer styles (1..4).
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
      drawEchoMatrixOverlay(ctx, state);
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
      return hitTestEchoMatrix(wx, wy, state);
    default:
      return null;
  }
}
