import {
  ANCHOR_HIGHLIGHT_COLOR,
  MAX_EDGES_BASE,
} from "../constants/visualization";
import {
  resolveWaveformBeatGridLines,
  type WaveformMeterGridConfig,
} from "../engine/meterMap";
import type { Edge, PredictedJump, QuantumBase, TrackSliceMeta } from "../engine/types";
import { parseCssColorToRgba } from "./viz3dWebGL";
import {
  HIGHWAY_AHEAD_BEATS,
  HIGHWAY_BEHIND_BEATS,
  HIGHWAY_LANE_COUNT,
  HIGHWAY_LANE_HUES,
  HIGHWAY_LANE_LABELS,
  PITCH_CLASS_LABELS,
  buildWaveformDeckTimeline,
  computeConstellationData,
  computeHighwayLayout,
  computeHorizonProfile,
  computeMetroLayout,
  computeSoundscapeProjection,
  computeTapestryLayout,
  findWaveformBeatAtTime,
  getConstellationBounds,
  getHighwayBounds,
  getHorizonBounds,
  getMetroBounds,
  getRiverBounds,
  getSectionRuns,
  getSoundscapeBounds,
  getTapestryBounds,
  getWaveformBounds,
  projectHighwayNote,
  resolveWaveformTrackDuration,
  type WaveformJumpEvent,
} from "./dataDrivenLayouts";
import {
  resolveTimeLockedBinsPerBucket,
  resolveWaveformPeaks,
  sampleTimeLockedWaveformWindow,
  sampleWaveformWindow,
} from "./waveformPeaks";
import type { MatrixSimilarityGrid } from "./extraLayouts";

const BEAT_DOT_RADIUS_PX = 2;
const EDGE_LAYERS = 4;
const CUSTOM_JUMP_FADE_MS = 1000;
const HIGHWAY_JUMP_RAINBOW_HUES = [4, 28, 50, 132, 188, 224, 272, 318] as const;

export type VizPoint = { x: number; y: number };

export type VizThemeColors = {
  edgeStroke: string;
  beatFill: string;
  edgeSelected: string;
  beatHighlight: string;
  beatHighlightRgb: { r: number; g: number; b: number } | null;
};

import {
  resolveVisualTrailLength,
  type VisualDensity,
} from "./visualDensity";

export type VizRenderPreferences = {
  visualEffectMode: "0" | "1" | "2" | "3" | "4";
  useSquareBeats: boolean;
  useAltSeekShape: boolean;
  visualDensity?: VisualDensity;
  subBeatSnap?: boolean;
};

export type VizRenderData = {
  beats: QuantumBase[];
  beatVisits: readonly number[];
  beatColors: readonly string[];
  edges: Edge[];
  lastBranchPoint: number;
  anchorEdgeId: number | null;
  userAnchorEdgeId: number | null;
  tracks?: TrackSliceMeta[];
};

export interface CustomVizRenderHelpers {
  baseCtx: CanvasRenderingContext2D;
  overlayCtx: CanvasRenderingContext2D;
  size: { width: number; height: number };
  center: VizPoint;
  data: VizRenderData;
  positions: VizPoint[];
  theme: VizThemeColors;
  visualPreferences: VizRenderPreferences;
  anchorHighlightEnabled: boolean;
  matrixGrid: MatrixSimilarityGrid | null;
  traversedEdgeCounts?: ReadonlyMap<string, number>;
  recentTrail?: readonly number[];
  predictedJumps?: readonly PredictedJump[];
  recentWaveformJumps?: readonly WaveformJumpEvent[];
  jumpLine?: { from: number; to: number; at: number } | null;
  audioBuffer?: AudioBuffer | null;
  rawBeats?: readonly QuantumBase[] | null;
  meterGrid?: WaveformMeterGridConfig | null;
  now?: number;
  resolveModeBeatColor: (
    beatIndex: number,
    alpha: number,
    fallback: string,
    similarityRatio?: number,
  ) => string;
  resolveBeatHighlightColor: (alpha: number) => string;
  resolveEngineBeatColor: (
    beatIndex: number,
    alpha: number,
    fallback: string,
  ) => string;
  resolvePitchBeatColor: (
    beatIndex: number,
    alpha: number,
    fallback: string,
  ) => string;
  drawEdge: (
    ctx: CanvasRenderingContext2D,
    edge: Edge,
    color: string,
    lineWidth: number,
  ) => void;
  getEdgeGeometry: (
    edge: Edge,
  ) => { bend: boolean; control: [number, number] | null } | null;
}

/**
 * Computes the maximum non-deleted edge distance for similarity normalization.
 */
function getMaxEdgeDistance(edges: readonly Edge[]): number {
  let maxDistance = 0;
  for (const e of edges) {
    if (!e.deleted && e.distance > maxDistance) {
      maxDistance = e.distance;
    }
  }
  return maxDistance;
}

/**
 * Resolves a fallback RGBA string from the theme's beat highlight RGB when available.
 */
function themeHighlightRgba(
  theme: VizThemeColors,
  alpha: number,
  defaultRgba: string,
): string {
  if (!theme.beatHighlightRgb) {
    return defaultRgba;
  }
  const { r, g, b } = theme.beatHighlightRgb;
  return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
}

/**
 * Renders active branch edges and the highlighted/pinned anchor edge using the
 * active `visualEffectMode`, shared across custom data-driven layouts.
 */
function drawBranchEdgesAndAnchor(
  ctx: CanvasRenderingContext2D,
  helpers: CustomVizRenderHelpers,
  maxDistance: number,
): void {
  const { data, positions, theme, visualPreferences } = helpers;
  const edges = data.edges;
  const step =
    edges.length > MAX_EDGES_BASE
      ? Math.ceil(edges.length / MAX_EDGES_BASE)
      : 1;
  const mode = visualPreferences.visualEffectMode;

  if (mode === "0") {
    ctx.strokeStyle = theme.edgeStroke;
    ctx.lineWidth = 1;
    for (let layer = 0; layer < EDGE_LAYERS; layer += 1) {
      let drawn = false;
      ctx.beginPath();
      for (let i = 0; i < edges.length; i += step) {
        const edge = edges[i];
        if (edge.deleted || edge.src.which % EDGE_LAYERS !== layer) {
          continue;
        }
        const from = positions[edge.src.which];
        const to = positions[edge.dest.which];
        if (!from || !to) {
          continue;
        }
        const geometry = helpers.getEdgeGeometry(edge);
        ctx.moveTo(from.x, from.y);
        if (geometry?.bend && geometry.control) {
          ctx.quadraticCurveTo(
            geometry.control[0],
            geometry.control[1],
            to.x,
            to.y,
          );
        } else {
          ctx.lineTo(to.x, to.y);
        }
        drawn = true;
      }
      if (drawn) {
        ctx.stroke();
      }
    }
  } else {
    ctx.lineWidth = 1;
    for (let i = 0; i < edges.length; i += step) {
      const edge = edges[i];
      if (edge.deleted) {
        continue;
      }
      const from = positions[edge.src.which];
      const to = positions[edge.dest.which];
      if (!from || !to) {
        continue;
      }
      if (mode === "1") {
        if (typeof ctx.createLinearGradient === "function") {
          const gradient = ctx.createLinearGradient(from.x, from.y, to.x, to.y);
          let hue1 = (edge.src.which / Math.max(1, positions.length)) * 360;
          let hue2 = (edge.dest.which / Math.max(1, positions.length)) * 360;
          if (Math.abs(hue1 - hue2) > 180) {
            if (hue1 < hue2) {
              hue1 += 360;
            } else {
              hue2 += 360;
            }
          }
          gradient.addColorStop(0, `hsla(${hue1 % 360}, 100%, 65%, 0.6)`);
          gradient.addColorStop(
            0.5,
            `hsla(${((hue1 + hue2) / 2) % 360}, 100%, 65%, 0.6)`,
          );
          gradient.addColorStop(1, `hsla(${hue2 % 360}, 100%, 65%, 0.6)`);
          ctx.strokeStyle = gradient;
        } else {
          const hue = (edge.src.which / Math.max(1, positions.length)) * 360;
          ctx.strokeStyle = `hsla(${hue}, 100%, 65%, 0.6)`;
        }
      } else if (mode === "2") {
        const similarity =
          maxDistance > 0 ? 1 - edge.distance / maxDistance : 1;
        ctx.strokeStyle = `hsla(${similarity * 140}, 100%, 50%, 0.7)`;
      } else if (mode === "3") {
        ctx.strokeStyle = helpers.resolveEngineBeatColor(
          edge.src.which,
          0.6,
          theme.edgeStroke,
        );
      } else {
        ctx.strokeStyle = helpers.resolvePitchBeatColor(
          edge.src.which,
          0.6,
          theme.edgeStroke,
        );
      }
      const geometry = helpers.getEdgeGeometry(edge);
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      if (geometry?.bend && geometry.control) {
        ctx.quadraticCurveTo(
          geometry.control[0],
          geometry.control[1],
          to.x,
          to.y,
        );
      } else {
        ctx.lineTo(to.x, to.y);
      }
      ctx.stroke();
    }
  }

  const highlightedAnchorEdgeId =
    data.userAnchorEdgeId ??
    (helpers.anchorHighlightEnabled ? data.anchorEdgeId : null);
  if (highlightedAnchorEdgeId !== null) {
    for (const edge of edges) {
      if (edge.deleted || edge.id !== highlightedAnchorEdgeId) {
        continue;
      }
      helpers.drawEdge(ctx, edge, ANCHOR_HIGHLIGHT_COLOR, 1.8);
      break;
    }
  }
}

/**
 * Renders beat dots or squares for custom layouts, supporting per-beat radius
 * overrides and mode-specific color overrides.
 */
function drawBeatMarkers(
  ctx: CanvasRenderingContext2D,
  helpers: CustomVizRenderHelpers,
  maxDistance: number,
  options?: {
    getRadius?: (index: number) => number;
    getDefaultColor?: (index: number) => string;
  },
): void {
  const { data, positions, center, theme, visualPreferences } = helpers;
  const mode = visualPreferences.visualEffectMode;
  const useSquare = visualPreferences.useSquareBeats;
  const canTransform =
    typeof ctx.translate === "function" &&
    typeof ctx.rotate === "function" &&
    typeof ctx.fillRect === "function";

  for (let i = 0; i < positions.length; i += 1) {
    const p = positions[i];
    if (!p) {
      continue;
    }
    let fill = options?.getDefaultColor
      ? options.getDefaultColor(i)
      : theme.beatFill;
    if (mode === "1") {
      fill = `hsl(${(i / Math.max(1, positions.length)) * 360}, 100%, 65%)`;
    } else if (mode === "2") {
      let bestDistance = maxDistance;
      for (const e of data.edges) {
        if (!e.deleted && e.src.which === i && e.distance < bestDistance) {
          bestDistance = e.distance;
        }
      }
      const similarity = maxDistance > 0 ? 1 - bestDistance / maxDistance : 1;
      fill = `hsla(${similarity * 140}, 100%, 65%, 0.8)`;
    } else if (mode === "3") {
      fill = helpers.resolveEngineBeatColor(i, 1, theme.beatFill);
    } else if (mode === "4") {
      fill = helpers.resolvePitchBeatColor(i, 1, theme.beatFill);
    }

    const radius = options?.getRadius ? options.getRadius(i) : BEAT_DOT_RADIUS_PX;
    ctx.fillStyle = fill;
    if (useSquare && canTransform) {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(Math.atan2(p.y - center.y, p.x - center.x));
      ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
      ctx.restore();
    } else if (useSquare && typeof ctx.fillRect === "function") {
      ctx.fillRect(p.x - radius, p.y - radius, radius * 2, radius * 2);
    } else {
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

let soundscapeHeatmapCanvas: HTMLCanvasElement | null = null;

/**
 * Runs a multi-pass separable 5-tap Gaussian blur (`[1, 4, 6, 4, 1] / 16`) over a
 * premultiplied RGBA float buffer (`size x size x 4`) so dense overlapping cells
 * blend into a smooth aurora instead of hard checkerboard squares.
 */
function blurPremultipliedRgbaGrid(
  src: Float32Array,
  size: number,
  passes: number,
): Float32Array {
  const weights = [1 / 16, 4 / 16, 6 / 16, 4 / 16, 1 / 16];
  let current = src;
  let temp = new Float32Array(src.length);
  const last = size - 1;

  for (let pass = 0; pass < passes; pass += 1) {
    // Horizontal pass.
    for (let r = 0; r < size; r += 1) {
      const rowBase = r * size;
      for (let c = 0; c < size; c += 1) {
        let rr = 0;
        let gg = 0;
        let bb = 0;
        let aa = 0;
        for (let k = -2; k <= 2; k += 1) {
          const cc = c + k < 0 ? 0 : c + k > last ? last : c + k;
          const off = (rowBase + cc) * 4;
          const w = weights[k + 2];
          rr += current[off] * w;
          gg += current[off + 1] * w;
          bb += current[off + 2] * w;
          aa += current[off + 3] * w;
        }
        const outOff = (rowBase + c) * 4;
        temp[outOff] = rr;
        temp[outOff + 1] = gg;
        temp[outOff + 2] = bb;
        temp[outOff + 3] = aa;
      }
    }

    // Vertical pass.
    const next = new Float32Array(src.length);
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        let rr = 0;
        let gg = 0;
        let bb = 0;
        let aa = 0;
        for (let k = -2; k <= 2; k += 1) {
          const rrIdx = r + k < 0 ? 0 : r + k > last ? last : r + k;
          const off = (rrIdx * size + c) * 4;
          const w = weights[k + 2];
          rr += temp[off] * w;
          gg += temp[off + 1] * w;
          bb += temp[off + 2] * w;
          aa += temp[off + 3] * w;
        }
        const outOff = (r * size + c) * 4;
        next[outOff] = rr;
        next[outOff + 1] = gg;
        next[outOff + 2] = bb;
        next[outOff + 3] = aa;
      }
    }
    current = next;
    temp = new Float32Array(src.length);
  }
  return current;
}

/**
 * Draws the Soundscape acoustic density heatmap as a smoothly blurred, bilinearly upscaled
 * field whose opacity automatically softens at high visual densities (`8x..128x`) so outer
 * clusters stay framed without creating checkerboard noise in the dense core.
 */
export function drawSmoothSoundscapeHeatmap(
  ctx: CanvasRenderingContext2D,
  helpers: CustomVizRenderHelpers,
  bounds: { left: number; top: number; width: number; height: number },
  cache: ReturnType<typeof computeSoundscapeProjection>,
  density: number,
  mode: string,
): void {
  const { theme } = helpers;
  const dSize = cache.densitySize;
  // Dial back heatmap strength as sub-beat density rises (dense point clouds self-shade).
  const maxAlpha =
    density >= 32 ? 0.16 : density >= 8 ? 0.22 : density >= 2 ? 0.3 : 0.38;
  const defaultRgb: [number, number, number, number] = theme.beatHighlightRgb
    ? [
        theme.beatHighlightRgb.r / 255,
        theme.beatHighlightRgb.g / 255,
        theme.beatHighlightRgb.b / 255,
        1,
      ]
    : [74 / 255, 199 / 255, 1, 1];

  const resolveCellAlpha = (val: number) =>
    Math.min(maxAlpha, Math.pow(val, 0.72) * maxAlpha);

  if (typeof document !== "undefined" && typeof ctx.drawImage === "function") {
    if (!soundscapeHeatmapCanvas) {
      soundscapeHeatmapCanvas = document.createElement("canvas");
    }
    if (
      soundscapeHeatmapCanvas.width !== dSize ||
      soundscapeHeatmapCanvas.height !== dSize
    ) {
      soundscapeHeatmapCanvas.width = dSize;
      soundscapeHeatmapCanvas.height = dSize;
    }
    const offCtx = soundscapeHeatmapCanvas.getContext("2d");
    if (offCtx && typeof offCtx.createImageData === "function") {
      const premul = new Float32Array(dSize * dSize * 4);
      const fallbackCss = themeHighlightRgba(
        theme,
        1,
        "rgba(74, 199, 255, 1)",
      );
      for (let i = 0; i < dSize * dSize; i += 1) {
        const val = cache.densityValues[i];
        if (val <= 0.04) {
          continue;
        }
        const alpha = resolveCellAlpha(val);
        const repBeat = cache.densityRepBeats[i];
        const rgba =
          mode === "0" || repBeat < 0
            ? defaultRgb
            : parseCssColorToRgba(
                helpers.resolveModeBeatColor(repBeat, 1, fallbackCss, val),
                defaultRgb,
              );
        const off = i * 4;
        premul[off] = rgba[0] * alpha;
        premul[off + 1] = rgba[1] * alpha;
        premul[off + 2] = rgba[2] * alpha;
        premul[off + 3] = alpha;
      }

      const blurred = blurPremultipliedRgbaGrid(premul, dSize, 2);
      const img = offCtx.createImageData(dSize, dSize);
      const pixels = img.data;
      for (let i = 0; i < dSize * dSize; i += 1) {
        const off = i * 4;
        const a = blurred[off + 3];
        if (a <= 0.002) {
          continue;
        }
        const invA = 1 / a;
        pixels[off] = Math.round(Math.min(1, blurred[off] * invA) * 255);
        pixels[off + 1] = Math.round(Math.min(1, blurred[off + 1] * invA) * 255);
        pixels[off + 2] = Math.round(Math.min(1, blurred[off + 2] * invA) * 255);
        pixels[off + 3] = Math.round(Math.min(1, a) * 255);
      }
      offCtx.putImageData(img, 0, 0);

      ctx.save();
      ctx.imageSmoothingEnabled = true;
      if ("imageSmoothingQuality" in ctx) {
        ctx.imageSmoothingQuality = "high";
      }
      ctx.drawImage(
        soundscapeHeatmapCanvas,
        bounds.left,
        bounds.top,
        bounds.width,
        bounds.height,
      );
      ctx.restore();
      return;
    }
  }

  // Fallback for headless/mocked Canvas2D contexts without ImageData/drawImage.
  if (typeof ctx.fillRect === "function") {
    const cellW = bounds.width / dSize;
    const cellH = bounds.height / dSize;
    const drawW = Math.max(1, Math.ceil(cellW));
    const drawH = Math.max(1, Math.ceil(cellH));
    for (let r = 0; r < dSize; r += 1) {
      for (let c = 0; c < dSize; c += 1) {
        const idx = r * dSize + c;
        const val = cache.densityValues[idx];
        if (val <= 0.05) {
          continue;
        }
        const repBeat = cache.densityRepBeats[idx];
        const alpha = resolveCellAlpha(val);
        const fallback = themeHighlightRgba(
          theme,
          alpha,
          `rgba(74, 199, 255, ${alpha.toFixed(3)})`,
        );
        ctx.fillStyle =
          mode === "0" || repBeat < 0
            ? fallback
            : helpers.resolveModeBeatColor(repBeat, alpha, fallback, val);
        ctx.fillRect(
          bounds.left + c * cellW,
          bounds.top + r * cellH,
          drawW,
          drawH,
        );
      }
    }
  }
}

/**
 * Draws the 2D Soundscape base layer: subtle reticle, smooth density field,
 * section cluster rings, chronological acoustic trajectory, branch edges, and beats.
 */
export function drawSoundscapeBase(helpers: CustomVizRenderHelpers): void {
  const { baseCtx: ctx, size, data, positions, theme, visualPreferences } =
    helpers;
  const bounds = getSoundscapeBounds(size.width, size.height);
  if (bounds.width <= 0 || bounds.height <= 0) {
    return;
  }

  const cache = computeSoundscapeProjection(data.beats);
  const maxDistance = getMaxEdgeDistance(data.edges);
  const mode = visualPreferences.visualEffectMode;

  // 1. Subtle coordinate crosshair and concentric framing rings.
  ctx.strokeStyle = themeHighlightRgba(theme, 0.11, "rgba(74, 199, 255, 0.11)");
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

  // 2. Smooth blurred acoustic density field (auto-softened at high sub-beat densities).
  const density = visualPreferences.visualDensity ?? 1;
  drawSmoothSoundscapeHeatmap(ctx, helpers, bounds, cache, density, mode);

  // 3. Dashed section cluster halos.
  if (cache.sectionClusters.length > 0) {
    ctx.save();
    if (typeof ctx.setLineDash === "function") {
      ctx.setLineDash([4, 4]);
    }
    ctx.lineWidth = 1;
    for (const cluster of cache.sectionClusters) {
      const cx = bounds.cx + cluster.nx * (bounds.width * 0.5);
      const cy = bounds.cy + cluster.ny * (bounds.height * 0.5);
      const r = Math.max(10, cluster.nr * Math.min(bounds.width, bounds.height) * 0.5);
      const fallback = themeHighlightRgba(theme, 0.24, "rgba(74, 199, 255, 0.24)");
      ctx.strokeStyle =
        mode === "0"
          ? fallback
          : helpers.resolveModeBeatColor(cluster.repBeat, 0.34, fallback, 0.8);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (typeof ctx.setLineDash === "function") {
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  // 4. Subtle local chronological trajectory segments (skip long cross-cloud jumps
  //    and stride by visual density so dense sub-beats never cobweb over the heatmap).
  if (positions.length > 1) {
    const minDim = Math.min(bounds.width, bounds.height);
    const maxLocalHopSq = (minDim * 0.16) ** 2;
    const trajStride = Math.max(1, density);
    const trajAlpha =
      density >= 8 ? 0.035 : density >= 4 ? 0.045 : density === 2 ? 0.06 : 0.085;
    ctx.strokeStyle = themeHighlightRgba(
      theme,
      trajAlpha,
      `rgba(255, 255, 255, ${trajAlpha.toFixed(3)})`,
    );
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    let hasSegment = false;
    for (let i = 0; i + trajStride < positions.length; i += trajStride) {
      const a = positions[i];
      const b = positions[i + trajStride];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      if (dx * dx + dy * dy > maxLocalHopSq) {
        continue;
      }
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      hasSegment = true;
    }
    if (hasSegment) {
      ctx.stroke();
    }
  }

  // 5. Branch edges, anchor highlight, and density-scaled beat markers.
  drawBranchEdgesAndAnchor(ctx, helpers, maxDistance);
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
                  : BEAT_DOT_RADIUS_PX;
  drawBeatMarkers(ctx, helpers, maxDistance, {
    getRadius: () => dotRadius,
  });
}

/**
 * Draws a glowing density-scaled comet tail along the Soundscape trajectory up to `currentIndex`.
 */
export function drawSoundscapeOverlay(
  helpers: CustomVizRenderHelpers,
  currentIndex: number,
): void {
  const { overlayCtx: ctx, positions, visualPreferences } = helpers;
  if (currentIndex <= 0 || positions.length < 2) {
    return;
  }
  const density = visualPreferences.visualDensity ?? 1;
  const trailLen = resolveVisualTrailLength(density);
  const start = Math.max(0, currentIndex - trailLen);
  ctx.save();
  ctx.lineCap = "round";
  for (let i = start; i < currentIndex; i += 1) {
    const from = positions[i];
    const to = positions[i + 1];
    if (!from || !to) continue;
    const t = (i - start + 1) / (currentIndex - start + 1);
    ctx.strokeStyle = helpers.resolveBeatHighlightColor(0.18 + 0.62 * t);
    ctx.lineWidth = 1.2 + t * 2.2;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Draws the Topographic Energy Horizon base layer: elevation rules, 3 layered
 * contour silhouettes, mirrored reflection, arching branch edges, and ridge crest.
 */
export function drawHorizonBase(helpers: CustomVizRenderHelpers): void {
  const { baseCtx: ctx, size, data, positions, theme, visualPreferences } =
    helpers;
  const bounds = getHorizonBounds(size.width, size.height);
  if (bounds.width <= 0 || bounds.height <= 0 || positions.length === 0) {
    return;
  }

  const profile = computeHorizonProfile(data.beats);
  const count = positions.length;
  const maxDistance = getMaxEdgeDistance(data.edges);
  const mode = visualPreferences.visualEffectMode;
  const right = bounds.left + bounds.width;

  // 1. Subtle elevation rules, horizon baseline, and section boundary ticks.
  ctx.strokeStyle = theme.edgeStroke;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const frac of [0.33, 0.66, 1.0]) {
    const y = bounds.baseY - frac * bounds.ridgeH;
    ctx.moveTo(bounds.left, y);
    ctx.lineTo(right, y);
  }
  ctx.moveTo(bounds.left, bounds.baseY);
  ctx.lineTo(right, bounds.baseY);
  for (const secBeat of profile.sectionBoundaries) {
    const pos = positions[secBeat];
    if (!pos) continue;
    ctx.moveTo(pos.x, bounds.baseY - bounds.ridgeH);
    ctx.lineTo(pos.x, bounds.baseY + bounds.reflectH * 0.5);
  }
  ctx.stroke();

  // 2. Three layered topographic elevation strips + mirrored underwater reflection.
  if (typeof ctx.fillRect === "function" && count >= 2) {
    const density = visualPreferences.visualDensity ?? 1;
    const strips = Math.min(count, Math.min(1024, 160 * density));
    const stripW = bounds.width / strips;
    const drawW = Math.max(1, Math.ceil(stripW));

    for (let s = 0; s < strips; s += 1) {
      const beatIdx = Math.min(
        count - 1,
        Math.round((s / Math.max(1, strips - 1)) * (count - 1)),
      );
      const x = bounds.left + s * stripW;
      const energy = 0.08 + 0.92 * profile.energy[beatIdx];
      const bright = profile.brightness[beatIdx];

      for (const layer of [
        { scale: 1.0, alpha: 0.14 },
        { scale: 0.68, alpha: 0.18 },
        { scale: 0.36, alpha: 0.24 },
      ]) {
        const h = energy * bounds.ridgeH * layer.scale;
        const alpha = layer.alpha * (0.75 + 0.25 * bright);
        const fallback = themeHighlightRgba(
          theme,
          alpha,
          `rgba(74, 199, 255, ${alpha.toFixed(3)})`,
        );
        ctx.fillStyle =
          mode === "0"
            ? fallback
            : helpers.resolveModeBeatColor(beatIdx, alpha, fallback, energy);
        ctx.fillRect(x, bounds.baseY - h, drawW, h);
      }

      // Mirrored reflection below the horizon baseline.
      const reflectH = energy * bounds.reflectH;
      const rAlpha = 0.11 + 0.09 * energy;
      const rFallback = themeHighlightRgba(
        theme,
        rAlpha,
        `rgba(74, 199, 255, ${rAlpha.toFixed(3)})`,
      );
      ctx.fillStyle =
        mode === "0"
          ? rFallback
          : helpers.resolveModeBeatColor(beatIdx, rAlpha, rFallback, energy);
      ctx.fillRect(x, bounds.baseY, drawW, reflectH);
    }
  }

  // 3. Forward/backward branch arcs above and below the terrain.
  drawBranchEdgesAndAnchor(ctx, helpers, maxDistance);

  // 4. Glowing ridge crest polyline + beat markers.
  if (count >= 2) {
    ctx.strokeStyle = helpers.resolveBeatHighlightColor(0.55);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(positions[0].x, positions[0].y);
    for (let i = 1; i < count; i += 1) {
      ctx.lineTo(positions[i].x, positions[i].y);
    }
    ctx.stroke();
  }
  drawBeatMarkers(ctx, helpers, maxDistance);
}

/**
 * Draws a vertical elevation drop-line on the Horizon overlay for the active or hovered beat.
 */
export function drawHorizonOverlay(
  helpers: CustomVizRenderHelpers,
  beatIndex: number,
  color: string,
): void {
  const { overlayCtx: ctx, size, positions } = helpers;
  const pos = positions[beatIndex];
  if (!pos) return;
  const bounds = getHorizonBounds(size.width, size.height);
  const deltaY = Math.max(0, bounds.baseY - pos.y);
  const reflectY = bounds.baseY + (deltaY / Math.max(1, bounds.ridgeH)) * bounds.reflectH;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(pos.x, pos.y);
  ctx.lineTo(pos.x, Math.min(bounds.top + bounds.height, reflectY));
  ctx.stroke();
  ctx.restore();
}

/**
 * Formats seconds as `m:ss.d` for the zoomed Waveform deck playhead readout.
 */
function formatWaveformTime(seconds: number): string {
  const clamped = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(clamped / 60);
  const secs = Math.floor(clamped % 60);
  const tenths = Math.floor((clamped - Math.floor(clamped)) * 10);
  return `${mins}:${String(secs).padStart(2, "0")}.${tenths}`;
}

/**
 * Formats seconds as compact `m:ss` for jump destination pills.
 */
function formatWaveformShortTime(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

/**
 * Computes a Rekordbox-inspired frequency-brightness tint for default Waveform
 * mode (warm amber/indigo lows shifting to crisp cyan/ice highs) blended with
 * the active theme highlight hue when available.
 */
function waveformDefaultColor(
  brightness: number,
  alpha: number,
  theme: VizThemeColors,
): string {
  const b = Math.max(0, Math.min(1, brightness));
  const a = Math.max(0, Math.min(1, alpha)).toFixed(3);
  if (theme.beatHighlightRgb) {
    // Shift gently from warmer bass tint toward bright theme highlight on treble transients.
    const { r, g, b: tb } = theme.beatHighlightRgb;
    const warmR = Math.min(255, Math.round(r * 0.65 + 115));
    const warmG = Math.min(255, Math.round(g * 0.55 + 55));
    const warmB = Math.min(255, Math.round(tb * 0.7 + 40));
    const hiR = Math.min(255, Math.round(r * 0.85 + 38));
    const hiG = Math.min(255, Math.round(g * 0.9 + 30));
    const hiB = Math.min(255, Math.round(tb * 0.95 + 20));
    const outR = Math.round(warmR + (hiR - warmR) * b);
    const outG = Math.round(warmG + (hiG - warmG) * b);
    const outB = Math.round(warmB + (hiB - warmB) * b);
    return `rgba(${outR}, ${outG}, ${outB}, ${a})`;
  }
  const hue = 24 + b * 176;
  const sat = 82 - b * 10;
  const light = 54 + b * 14;
  return `hsla(${hue.toFixed(1)}, ${sat.toFixed(1)}%, ${light.toFixed(1)}%, ${a})`;
}

/**
 * Resolves a bar color for a Waveform column at `beatIdx` respecting the user's
 * active `visualEffectMode`.
 */
function resolveWaveformColumnColor(
  helpers: CustomVizRenderHelpers,
  beatIdx: number,
  brightness: number,
  alpha: number,
  maxDistance: number,
): string {
  const mode = helpers.visualPreferences.visualEffectMode;
  const fallback = waveformDefaultColor(brightness, alpha, helpers.theme);
  if (mode === "0") {
    return fallback;
  }
  let simRatio = 0.7;
  if (mode === "2" && maxDistance > 0) {
    const neighbors = helpers.data.beats[beatIdx]?.neighbors ?? [];
    let bestDist = maxDistance;
    for (const edge of neighbors) {
      if (!edge.deleted && edge.distance < bestDist) {
        bestDist = edge.distance;
      }
    }
    simRatio = Math.max(0, Math.min(1, 1 - bestDist / maxDistance));
  }
  return helpers.resolveModeBeatColor(beatIdx, alpha, fallback, simRatio);
}

/**
 * Draws the Dual-View Waveform base layer:
 * - Top panel: full-track mirrored PCM overview waveform with section markers
 *   and forward (above) / backward (below) jump arcs.
 * - Bottom panel: recessed CDJ-style deck frame and time-window ruler ready for
 *   the 60fps scrolling waveform overlay.
 */
export function drawWaveformBase(helpers: CustomVizRenderHelpers): void {
  const { baseCtx: ctx, size, data, theme } = helpers;
  const bounds = getWaveformBounds(size.width, size.height);
  if (bounds.width <= 0 || bounds.overviewBottom <= bounds.overviewTop) {
    return;
  }

  const beats = data.beats;
  const duration = resolveWaveformTrackDuration(beats, helpers.audioBuffer?.duration);
  const peaks = resolveWaveformPeaks(helpers.audioBuffer, beats, duration);
  const maxDistance = getMaxEdgeDistance(data.edges);

  ctx.save();

  // 1. Subtle backdrop cards for Overview (top) and Live Scrolling Deck (bottom).
  ctx.fillStyle = "rgba(255, 255, 255, 0.025)";
  ctx.fillRect(
    bounds.left,
    bounds.overviewTop,
    bounds.width,
    bounds.overviewBottom - bounds.overviewTop,
  );
  ctx.fillStyle = "rgba(255, 255, 255, 0.035)";
  ctx.fillRect(
    bounds.left,
    bounds.deckTop,
    bounds.width,
    bounds.deckBottom - bounds.deckTop,
  );

  ctx.strokeStyle = themeHighlightRgba(theme, 0.14, "rgba(148, 197, 255, 0.14)");
  ctx.lineWidth = 1;
  ctx.strokeRect(
    bounds.left,
    bounds.overviewTop,
    bounds.width,
    bounds.overviewBottom - bounds.overviewTop,
  );
  ctx.strokeRect(
    bounds.left,
    bounds.deckTop,
    bounds.width,
    bounds.deckBottom - bounds.deckTop,
  );

  // 2. Section dividers & faint alternating tint bands on the overview panel.
  const sections = getSectionRuns(beats);
  for (let s = 0; s < sections.length; s += 1) {
    const run = sections[s];
    const startBeat = beats[run.start];
    const endBeat = beats[run.end];
    if (!startBeat || !endBeat) continue;
    const x0 = bounds.left + (startBeat.start / duration) * bounds.width;
    const x1 =
      bounds.left +
      ((endBeat.start + Math.max(0.05, endBeat.duration)) / duration) *
        bounds.width;
    if (s % 2 === 1) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.02)";
      ctx.fillRect(
        x0,
        bounds.overviewMidY - bounds.overviewWaveHalfH,
        Math.max(1, x1 - x0),
        bounds.overviewWaveHalfH * 2,
      );
    }
    if (s > 0) {
      ctx.strokeStyle = themeHighlightRgba(theme, 0.13, "rgba(255, 255, 255, 0.13)");
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0, bounds.overviewMidY - bounds.overviewWaveHalfH - 4);
      ctx.lineTo(x0, bounds.overviewMidY + bounds.overviewWaveHalfH + 4);
      ctx.stroke();
    }
  }

  // 3. Branch arcs above (forward) and below (backward) the overview waveform.
  drawBranchEdgesAndAnchor(ctx, helpers, maxDistance);

  // 4. Full-track mirrored PCM overview waveform (solid gapless peak + inner RMS core).
  const overviewCols = Math.max(48, Math.min(1600, Math.floor(bounds.width)));
  const colW = bounds.width / overviewCols;
  const overview = sampleWaveformWindow(peaks, 0, duration, overviewCols, false);

  for (let c = 0; c < overview.count; c += 1) {
    if (!overview.inBounds[c]) continue;
    const x0 = Math.round(bounds.left + c * colW);
    const x1 = Math.round(bounds.left + (c + 1) * colW);
    const barW = x1 - x0;
    if (barW <= 0) continue;
    const tSec = ((c + 0.5) / overview.count) * duration;
    const beatIdx = findWaveformBeatAtTime(beats, tSec);
    const posH = Math.max(1, Math.abs(overview.max[c]) * bounds.overviewWaveHalfH);
    const negH = Math.max(1, Math.abs(overview.min[c]) * bounds.overviewWaveHalfH);
    const rmsH = Math.max(0.8, overview.rms[c] * bounds.overviewWaveHalfH);
    const bright = overview.brightness[c];

    ctx.fillStyle = resolveWaveformColumnColor(
      helpers,
      beatIdx,
      bright,
      0.34,
      maxDistance,
    );
    ctx.fillRect(x0, bounds.overviewMidY - posH, barW, posH + negH);

    ctx.fillStyle = resolveWaveformColumnColor(
      helpers,
      beatIdx,
      Math.min(1, bright + 0.15),
      0.72,
      maxDistance,
    );
    ctx.fillRect(x0, bounds.overviewMidY - rmsH, barW, rmsH * 2);
  }

  // Zero-crossing baseline across both overview and deck.
  ctx.strokeStyle = themeHighlightRgba(theme, 0.2, "rgba(255, 255, 255, 0.2)");
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(bounds.left, bounds.overviewMidY);
  ctx.lineTo(bounds.left + bounds.width, bounds.overviewMidY);
  ctx.moveTo(bounds.left, bounds.deckMidY);
  ctx.lineTo(bounds.left + bounds.width, bounds.deckMidY);
  ctx.stroke();

  // 5. Subtle panel labels and deck time-offset ruler (-5s / 0s / +5s).
  if (typeof ctx.fillText === "function") {
    ctx.font = "600 10px system-ui, sans-serif";
    ctx.fillStyle = themeHighlightRgba(theme, 0.55, "rgba(210, 228, 255, 0.55)");
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText("OVERVIEW", bounds.left + 8, bounds.overviewTop + 6);
    ctx.fillText("LIVE DECK", bounds.left + 8, bounds.deckTop + 6);

    const halfSec = bounds.windowSec * 0.5;
    ctx.textBaseline = "bottom";
    ctx.fillStyle = themeHighlightRgba(theme, 0.42, "rgba(200, 218, 240, 0.42)");
    ctx.textAlign = "left";
    ctx.fillText(`-${halfSec.toFixed(0)}s`, bounds.left + 8, bounds.deckBottom - 4);
    ctx.textAlign = "right";
    ctx.fillText(
      `+${halfSec.toFixed(0)}s`,
      bounds.left + bounds.width - 8,
      bounds.deckBottom - 4,
    );
  }

  ctx.restore();
}

/**
 * Draws the 60fps Waveform overlay:
 * - Overview zoom-window bracket(s), played-region tint, hover hairline, and playhead needle.
 * - Zoomed scrolling PCM deck centered on `focusTimeSec` with seamless jump
 *   splicing: upcoming predicted jumps cut directly into their destination
 *   waveforms at the splice seam, while past jumps keep the just-played audio
 *   scrolling cleanly off to the left without teleporting.
 */
export function drawWaveformOverlay(
  helpers: CustomVizRenderHelpers,
  beatIndex: number,
  cursorColor: string,
  focusTimeSec: number,
  hoveredBeat: number | null,
): void {
  const { overlayCtx: ctx, size, data, theme } = helpers;
  const bounds = getWaveformBounds(size.width, size.height);
  if (bounds.width <= 0 || bounds.deckBottom <= bounds.deckTop) {
    return;
  }

  const beats = data.beats;
  const duration = resolveWaveformTrackDuration(beats, helpers.audioBuffer?.duration);
  const peaks = resolveWaveformPeaks(helpers.audioBuffer, beats, duration);
  const maxDistance = getMaxEdgeDistance(data.edges);
  const focusTime = Math.max(
    0,
    Math.min(duration, Number.isFinite(focusTimeSec) ? focusTimeSec : 0),
  );
  const halfWin = bounds.windowSec * 0.5;
  const timeline = buildWaveformDeckTimeline({
    beats,
    duration,
    focusTime,
    halfWindowSec: halfWin,
    predictedJumps: helpers.predictedJumps,
    recentJumps: helpers.recentWaveformJumps,
  });

  ctx.save();

  // 1. Overview zoom-window bracket(s) + played progress tint + playhead needle.
  const playX = bounds.left + (focusTime / duration) * bounds.width;

  // Played tint along the overview waveform band.
  if (beatIndex >= 0 && playX > bounds.left) {
    ctx.fillStyle = themeHighlightRgba(theme, 0.09, "rgba(74, 199, 255, 0.09)");
    ctx.fillRect(
      bounds.left,
      bounds.overviewMidY - bounds.overviewWaveHalfH,
      playX - bounds.left,
      bounds.overviewWaveHalfH * 2,
    );
  }

  // Highlight every audio slice currently visible in the bottom deck on the overview.
  const bracketTop = bounds.overviewMidY - bounds.overviewWaveHalfH - 5;
  const bracketH = bounds.overviewWaveHalfH * 2 + 10;
  for (const seg of timeline.segments) {
    const a0 = Math.max(0, Math.min(duration, seg.audioStartSec));
    const a1 = Math.max(0, Math.min(duration, seg.audioEndSec));
    if (a1 <= a0 + 0.01) continue;
    const bx0 = bounds.left + (a0 / duration) * bounds.width;
    const bx1 = bounds.left + (a1 / duration) * bounds.width;
    const bw = Math.max(2, bx1 - bx0);
    ctx.fillStyle = themeHighlightRgba(
      theme,
      seg.isSplicedPreview ? 0.08 : 0.12,
      seg.isSplicedPreview
        ? "rgba(74, 199, 255, 0.08)"
        : "rgba(74, 199, 255, 0.12)",
    );
    ctx.fillRect(bx0, bracketTop, bw, bracketH);
    ctx.strokeStyle = themeHighlightRgba(
      theme,
      seg.isSplicedPreview ? 0.36 : 0.52,
      seg.isSplicedPreview
        ? "rgba(74, 199, 255, 0.36)"
        : "rgba(74, 199, 255, 0.52)",
    );
    ctx.lineWidth = seg.isSplicedPreview ? 1 : 1.2;
    ctx.strokeRect(bx0, bracketTop, bw, bracketH);
  }

  // Subtle hover hairline on overview.
  if (hoveredBeat !== null && beats[hoveredBeat]) {
    const hoverBeat = beats[hoveredBeat];
    const hoverX =
      bounds.left +
      ((hoverBeat.start + hoverBeat.duration * 0.5) / duration) * bounds.width;
    ctx.strokeStyle = helpers.resolveBeatHighlightColor(0.55);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(hoverX, bounds.overviewTop + 4);
    ctx.lineTo(hoverX, bounds.overviewBottom - 4);
    ctx.stroke();
  }

  // Overview vertical playhead needle.
  ctx.strokeStyle = cursorColor;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(playX, bounds.overviewMidY - bounds.overviewWaveHalfH - 8);
  ctx.lineTo(playX, bounds.overviewMidY + bounds.overviewWaveHalfH + 8);
  ctx.stroke();
  ctx.fillStyle = cursorColor;
  ctx.beginPath();
  ctx.arc(playX, bounds.overviewMidY, 4, 0, Math.PI * 2);
  ctx.fill();

  // 2. Clipped 60fps Zoomed Scrolling Deck with seamless jump splicing.
  ctx.save();
  if (typeof ctx.rect === "function" && typeof ctx.clip === "function") {
    ctx.beginPath();
    ctx.rect(
      bounds.left + 1,
      bounds.deckTop + 1,
      Math.max(0, bounds.width - 2),
      Math.max(0, bounds.deckBottom - bounds.deckTop - 2),
    );
    ctx.clip();
  }

  const pxPerSec = bounds.width / bounds.windowSec;
  const beatStride = Math.max(1, helpers.visualPreferences.visualDensity ?? 1);
  const deckInnerH = Math.max(0, bounds.deckBottom - bounds.deckTop - 2);
  const deckBinsPerBucket = resolveTimeLockedBinsPerBucket(
    peaks,
    bounds.windowSec,
    bounds.width,
  );

  // Render each spliced timeline segment clipped strictly to its exact pixel span.
  for (const seg of timeline.segments) {
    const segSpanSec = seg.deckEndOffset - seg.deckStartOffset;
    if (segSpanSec <= 1e-4) continue;
    const segX0 = Math.round(bounds.deckCenterX + seg.deckStartOffset * pxPerSec);
    const segX1 = Math.round(bounds.deckCenterX + seg.deckEndOffset * pxPerSec);
    const segW = segX1 - segX0;
    if (segW <= 0) continue;

    ctx.save();
    if (typeof ctx.rect === "function" && typeof ctx.clip === "function") {
      ctx.beginPath();
      ctx.rect(segX0, bounds.deckTop + 1, segW, deckInnerH);
      ctx.clip();
    }

    // 2a. Scrolling 3-tier beat grid (downbeats, additive group accents, beats/subdivisions)
    //     aligned with the active BPM bar time signature and shifting meter maps.
    const rawBeats = helpers.rawBeats ?? beats;
    const rawFirstBeat = Math.max(
      0,
      findWaveformBeatAtTime(beats, seg.audioStartSec) - beatStride,
    );
    const firstVisBeat = Math.floor(rawFirstBeat / beatStride) * beatStride;
    for (let i = firstVisBeat; i < beats.length; i += beatStride) {
      const b = beats[i];
      if (b.start > seg.audioEndSec + 0.2) {
        break;
      }
      if (b.start < seg.audioStartSec - 0.2) {
        continue;
      }
      const bx =
        bounds.deckCenterX +
        (seg.deckStartOffset + (b.start - seg.audioStartSec)) * pxPerSec;
      const rawIdx = Math.floor(i / beatStride);
      const rawBeat = rawBeats[rawIdx] ?? b;
      const gridLines = resolveWaveformBeatGridLines(
        rawBeat,
        rawIdx,
        rawBeats,
        helpers.meterGrid,
      );

      for (const line of gridLines) {
        const lx =
          bounds.deckCenterX +
          (seg.deckStartOffset + (line.timeSec - seg.audioStartSec)) * pxPerSec;
        if (lx < segX0 - 10 || lx > segX1 + 10) {
          continue;
        }
        const isPast = lx < bounds.deckCenterX;
        const isDownbeat = line.accentTier === "downbeat";
        const isGroupAccent = line.accentTier === "group";
        const lineAlpha = isDownbeat
          ? isPast
            ? 0.26
            : 0.44
          : isGroupAccent
            ? isPast
              ? 0.14
              : 0.26
            : line.isSubdivision
              ? isPast
                ? 0.035
                : 0.075
              : isPast
                ? 0.06
                : 0.12;
        ctx.strokeStyle = themeHighlightRgba(
          theme,
          lineAlpha,
          `rgba(255, 255, 255, ${lineAlpha.toFixed(3)})`,
        );
        ctx.lineWidth = isDownbeat
          ? 1.45
          : isGroupAccent
            ? 1.15
            : line.isSubdivision
              ? 0.75
              : 1;
        ctx.beginPath();
        ctx.moveTo(lx, bounds.deckTop + 16);
        ctx.lineTo(lx, bounds.deckBottom - 16);
        ctx.stroke();

        // Crisp rail cap ticks distinguish bar 1 downbeats and additive group starts.
        if (isDownbeat || isGroupAccent) {
          const capLen = isDownbeat ? 5 : 4;
          const capAlpha = isDownbeat
            ? isPast
              ? 0.42
              : 0.78
            : isPast
              ? 0.28
              : 0.52;
          ctx.strokeStyle = themeHighlightRgba(
            theme,
            capAlpha,
            `rgba(255, 255, 255, ${capAlpha.toFixed(3)})`,
          );
          ctx.lineWidth = isDownbeat ? 2 : 1.5;
          ctx.beginPath();
          ctx.moveTo(lx, bounds.deckTop + 16);
          ctx.lineTo(lx, bounds.deckTop + 16 + capLen);
          ctx.moveTo(lx, bounds.deckBottom - 16 - capLen);
          ctx.lineTo(lx, bounds.deckBottom - 16);
          ctx.stroke();
        }

        // Shifting meter-section pill at section downbeats (skip near center playhead badge).
        if (
          line.meterTransitionLabel &&
          typeof ctx.fillText === "function" &&
          Math.abs(lx - bounds.deckCenterX) >= 54
        ) {
          const label = line.meterTransitionLabel;
          ctx.font = "700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
          const tw =
            typeof ctx.measureText === "function"
              ? ctx.measureText(label).width
              : label.length * 5.8;
          const pillW = tw + 8;
          const pillH = 14;
          const pillX = Math.min(bounds.left + bounds.width - pillW - 4, lx + 4);
          const pillY = bounds.deckTop + 22;
          ctx.fillStyle = `rgba(10, 14, 24, ${(isPast ? 0.52 : 0.8).toFixed(2)})`;
          ctx.fillRect(pillX, pillY, pillW, pillH);
          ctx.strokeStyle = themeHighlightRgba(
            theme,
            isPast ? 0.35 : 0.7,
            `rgba(255, 255, 255, ${(isPast ? 0.35 : 0.7).toFixed(2)})`,
          );
          ctx.lineWidth = 1;
          ctx.strokeRect(pillX, pillY, pillW, pillH);
          ctx.fillStyle = themeHighlightRgba(
            theme,
            isPast ? 0.65 : 0.96,
            `rgba(255, 255, 255, ${(isPast ? 0.65 : 0.96).toFixed(2)})`,
          );
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillText(label, pillX + 4, pillY + pillH * 0.5);
        }
      }

      if (bx < segX0 - 10 || bx > segX1 + 10) {
        continue;
      }
      const isPast = bx < bounds.deckCenterX;

      // Subtle branch availability pip along deck rails for beats with active branches.
      const neighbors = b.neighbors;
      if (neighbors && neighbors.length > 0) {
        let hasForward = false;
        let hasBackward = false;
        for (const edge of neighbors) {
          if (edge.deleted) continue;
          if (edge.dest.which >= i) {
            hasForward = true;
          } else {
            hasBackward = true;
          }
          if (hasForward && hasBackward) break;
        }
        const pipAlpha = isPast ? 0.3 : 0.72;
        if (hasForward) {
          ctx.fillStyle = `rgba(74, 222, 128, ${pipAlpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(bx, bounds.deckTop + 12, 2.4, 0, Math.PI * 2);
          ctx.fill();
        }
        if (hasBackward) {
          ctx.fillStyle = `rgba(251, 146, 60, ${pipAlpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(bx, bounds.deckBottom - 12, 2.4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // 2b. High-resolution mirrored PCM waveform (time-locked, uniform stride across all segments).
    const deckSlice = sampleTimeLockedWaveformWindow(
      peaks,
      seg.audioStartSec,
      seg.audioEndSec,
      Math.max(1, Math.ceil(segW)),
      deckBinsPerBucket,
    );

    for (let c = 0; c < deckSlice.count; c += 1) {
      const x0 = Math.round(
        bounds.deckCenterX +
          (seg.deckStartOffset + (deckSlice.startSec[c] - seg.audioStartSec)) *
            pxPerSec,
      );
      const x1 = Math.round(
        bounds.deckCenterX +
          (seg.deckStartOffset + (deckSlice.endSec[c] - seg.audioStartSec)) *
            pxPerSec,
      );
      const barW = x1 - x0;
      if (barW <= 0) continue;
      const midX = (x0 + x1) * 0.5;
      const tSec = (deckSlice.startSec[c] + deckSlice.endSec[c]) * 0.5;
      const beatIdx = findWaveformBeatAtTime(beats, tSec);
      const isPast = midX < bounds.deckCenterX;
      const pastScale = isPast ? 0.55 : 1;
      const bright = deckSlice.brightness[c];

      const posH = Math.max(1.5, Math.abs(deckSlice.max[c]) * bounds.deckWaveHalfH);
      const negH = Math.max(1.5, Math.abs(deckSlice.min[c]) * bounds.deckWaveHalfH);
      const rmsH = Math.max(1, deckSlice.rms[c] * bounds.deckWaveHalfH);

      // Outer peak envelope.
      ctx.fillStyle = resolveWaveformColumnColor(
        helpers,
        beatIdx,
        bright,
        0.38 * pastScale,
        maxDistance,
      );
      ctx.fillRect(x0, bounds.deckMidY - posH, barW, posH + negH);

      // Bright inner RMS core.
      ctx.fillStyle = resolveWaveformColumnColor(
        helpers,
        beatIdx,
        Math.min(1, bright + 0.18),
        0.86 * pastScale,
        maxDistance,
      );
      ctx.fillRect(x0, bounds.deckMidY - rmsH, barW, rmsH * 2);
    }

    ctx.restore();
  }

  // 2c. Splice seam dividers and destination time pills at every jump transition.
  for (const splice of timeline.splices) {
    const sx = Math.round(bounds.deckCenterX + splice.deckOffsetSec * pxPerSec);
    if (sx < bounds.left || sx > bounds.left + bounds.width) {
      continue;
    }
    const forward = splice.toIndex >= splice.fromIndex;
    const colorIdx =
      (((splice.sequenceIndex) % HIGHWAY_JUMP_RAINBOW_HUES.length) +
        HIGHWAY_JUMP_RAINBOW_HUES.length) %
      HIGHWAY_JUMP_RAINBOW_HUES.length;
    const hue = HIGHWAY_JUMP_RAINBOW_HUES[colorIdx];
    const lineAlpha = splice.isPast ? 0.5 : 0.92;
    const glowAlpha = splice.isPast ? 0.1 : 0.22;

    // Soft splice glow ribbon.
    ctx.fillStyle = `hsla(${hue}, 96%, 64%, ${glowAlpha.toFixed(3)})`;
    ctx.fillRect(sx - 3, bounds.deckTop + 2, 6, deckInnerH);

    // Crisp full-height splice seam line.
    ctx.strokeStyle = `hsla(${hue}, 100%, 72%, ${lineAlpha.toFixed(3)})`;
    ctx.lineWidth = splice.isPast ? 1.5 : 2;
    ctx.beginPath();
    ctx.moveTo(sx, bounds.deckTop + 2);
    ctx.lineTo(sx, bounds.deckBottom - 2);
    ctx.stroke();

    // Destination timestamp badge pinned neatly beside the splice seam.
    if (typeof ctx.fillText === "function") {
      const targetText = `${forward ? "↷" : "↶"} ${formatWaveformShortTime(splice.toTimeSec)}`;
      const nearCenterPlayhead = Math.abs(sx - bounds.deckCenterX) < 56;
      const railY =
        forward && !nearCenterPlayhead
          ? bounds.deckTop + 20
          : bounds.deckBottom - 20;
      ctx.font = "700 10px ui-monospace, SFMono-Regular, Menlo, monospace";
      const tw =
        typeof ctx.measureText === "function"
          ? ctx.measureText(targetText).width
          : targetText.length * 6.2;
      const pillW = tw + 10;
      const pillH = 16;
      const pillX = Math.min(bounds.left + bounds.width - pillW - 4, sx + 5);
      const pillY = railY - pillH * 0.5;
      ctx.fillStyle = `rgba(10, 14, 24, ${(splice.isPast ? 0.58 : 0.84).toFixed(2)})`;
      ctx.fillRect(pillX, pillY, pillW, pillH);
      ctx.strokeStyle = `hsla(${hue}, 96%, 68%, ${(splice.isPast ? 0.45 : 0.85).toFixed(2)})`;
      ctx.lineWidth = 1;
      ctx.strokeRect(pillX, pillY, pillW, pillH);
      ctx.fillStyle = `hsla(${hue}, 100%, 82%, ${(splice.isPast ? 0.65 : 0.98).toFixed(2)})`;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(targetText, pillX + 5, railY);
    }
  }

  // 2d. Jump-warp pulse at the center playhead when a branch jump just fired.
  const jump = helpers.jumpLine;
  const now = helpers.now ?? Date.now();
  if (jump) {
    const age = now - jump.at;
    if (age >= 0 && age < CUSTOM_JUMP_FADE_MS) {
      const alpha = 1 - age / CUSTOM_JUMP_FADE_MS;
      const pulseW = 10 + (1 - alpha) * 44;
      ctx.fillStyle = helpers.resolveBeatHighlightColor(alpha * 0.24);
      ctx.fillRect(
        bounds.deckCenterX - pulseW * 0.5,
        bounds.deckTop,
        pulseW,
        bounds.deckBottom - bounds.deckTop,
      );
    }
  }

  // 2e. Fixed center playhead needle + chevron caps + live timestamp pill.
  ctx.strokeStyle = cursorColor;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(bounds.deckCenterX, bounds.deckTop + 2);
  ctx.lineTo(bounds.deckCenterX, bounds.deckBottom - 2);
  ctx.stroke();

  ctx.fillStyle = cursorColor;
  // Top downward triangle.
  ctx.beginPath();
  ctx.moveTo(bounds.deckCenterX, bounds.deckTop + 10);
  ctx.lineTo(bounds.deckCenterX - 5, bounds.deckTop + 2);
  ctx.lineTo(bounds.deckCenterX + 5, bounds.deckTop + 2);
  ctx.closePath();
  ctx.fill();
  // Bottom upward triangle.
  ctx.beginPath();
  ctx.moveTo(bounds.deckCenterX, bounds.deckBottom - 10);
  ctx.lineTo(bounds.deckCenterX - 5, bounds.deckBottom - 2);
  ctx.lineTo(bounds.deckCenterX + 5, bounds.deckBottom - 2);
  ctx.closePath();
  ctx.fill();

  if (typeof ctx.fillText === "function") {
    const timeText = formatWaveformTime(focusTime);
    ctx.font = "700 11px ui-monospace, SFMono-Regular, Menlo, monospace";
    const textW =
      typeof ctx.measureText === "function"
        ? ctx.measureText(timeText).width
        : timeText.length * 6.8;
    const pillW = textW + 12;
    const pillH = 18;
    const pillX = bounds.deckCenterX - pillW * 0.5;
    const pillY = bounds.deckTop + 14;
    ctx.fillStyle = "rgba(10, 14, 24, 0.82)";
    ctx.fillRect(pillX, pillY, pillW, pillH);
    ctx.strokeStyle = cursorColor;
    ctx.lineWidth = 1;
    ctx.strokeRect(pillX, pillY, pillW, pillH);
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(timeText, bounds.deckCenterX, pillY + pillH * 0.5);
  }

  ctx.restore();
  ctx.restore();
}

/**
 * Draws the Circle-of-Fifths Harmonic Constellation base layer: radar rings,
 * 12 pitch-class spokes and weighted anchors, constellation filaments, edges, and stars.
 */
export function drawConstellationBase(helpers: CustomVizRenderHelpers): void {
  const { baseCtx: ctx, size, data, positions, theme, visualPreferences } =
    helpers;
  const bounds = getConstellationBounds(size.width, size.height);
  if (bounds.outerRadius <= 0) {
    return;
  }

  const constellation = computeConstellationData(data.beats);
  const maxDistance = getMaxEdgeDistance(data.edges);
  const mode = visualPreferences.visualEffectMode;

  // 1. Concentric radar rings and 12 Circle-of-Fifths spokes.
  ctx.strokeStyle = themeHighlightRgba(theme, 0.12, "rgba(74, 199, 255, 0.12)");
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const frac of [0.25, 0.5, 0.75, 1.0]) {
    const r = bounds.outerRadius * frac;
    ctx.moveTo(bounds.cx + r, bounds.cy);
    ctx.arc(bounds.cx, bounds.cy, r, 0, Math.PI * 2);
  }
  for (let k = 0; k < 12; k += 1) {
    const angle = (k / 12) * Math.PI * 2 - Math.PI / 2;
    ctx.moveTo(bounds.cx, bounds.cy);
    ctx.lineTo(
      bounds.cx + Math.cos(angle) * bounds.outerRadius,
      bounds.cy + Math.sin(angle) * bounds.outerRadius,
    );
  }
  ctx.stroke();

  // 2. Perimeter pitch-class anchors sized by song-wide harmonic weight + labels.
  for (let k = 0; k < 12; k += 1) {
    const angle = (k / 12) * Math.PI * 2 - Math.PI / 2;
    const ax = bounds.cx + Math.cos(angle) * bounds.outerRadius;
    const ay = bounds.cy + Math.sin(angle) * bounds.outerRadius;
    const weight = constellation.pitchTotals[k] ?? 0;
    const hue = (k / 12) * 360;
    const anchorRadius = 3 + weight * 5;

    if (weight > 0.15) {
      ctx.fillStyle = `hsla(${hue}, 85%, 60%, ${(0.12 + weight * 0.18).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(ax, ay, anchorRadius * 2.1, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = `hsla(${hue}, 88%, 64%, ${(0.45 + weight * 0.55).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(ax, ay, anchorRadius, 0, Math.PI * 2);
    ctx.fill();

    if (typeof ctx.fillText === "function") {
      const labelR = bounds.outerRadius + 13;
      const lx = bounds.cx + Math.cos(angle) * labelR;
      const ly = bounds.cy + Math.sin(angle) * labelR;
      ctx.fillStyle = `hsla(${hue}, 80%, 75%, ${(0.55 + weight * 0.45).toFixed(3)})`;
      ctx.font = "600 10px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(PITCH_CLASS_LABELS[k], lx, ly);
    }
  }

  // 3. Faint chronological constellation filaments.
  if (positions.length > 1) {
    ctx.strokeStyle = themeHighlightRgba(theme, 0.14, "rgba(255, 255, 255, 0.14)");
    ctx.lineWidth = 0.85;
    ctx.beginPath();
    ctx.moveTo(positions[0].x, positions[0].y);
    for (let i = 1; i < positions.length; i += 1) {
      ctx.lineTo(positions[i].x, positions[i].y);
    }
    ctx.stroke();
  }

  // 4. Branch edges + anchor + beat stars sized by harmonic coherence.
  drawBranchEdgesAndAnchor(ctx, helpers, maxDistance);
  drawBeatMarkers(ctx, helpers, maxDistance, {
    getRadius: (index) =>
      BEAT_DOT_RADIUS_PX + (constellation.coherence[index] ?? 0) * 1.4,
    getDefaultColor: (index) =>
      mode === "0"
        ? helpers.resolvePitchBeatColor(index, 0.88, theme.beatFill)
        : theme.beatFill,
  });
}

/**
 * Draws the live radial tonal vector from the wheel center through the active beat
 * out to the Circle-of-Fifths rim.
 */
export function drawConstellationOverlay(
  helpers: CustomVizRenderHelpers,
  beatIndex: number,
  color: string,
): void {
  const { overlayCtx: ctx, size, positions } = helpers;
  const pos = positions[beatIndex];
  if (!pos) return;
  const bounds = getConstellationBounds(size.width, size.height);
  const dx = pos.x - bounds.cx;
  const dy = pos.y - bounds.cy;
  const dist = Math.hypot(dx, dy);

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(bounds.cx, bounds.cy);
  ctx.lineTo(pos.x, pos.y);
  ctx.stroke();

  if (dist > 2 && bounds.outerRadius > 0) {
    const rimX = bounds.cx + (dx / dist) * bounds.outerRadius;
    const rimY = bounds.cy + (dy / dist) * bounds.outerRadius;
    ctx.globalAlpha = 0.35;
    ctx.beginPath();
    ctx.moveTo(pos.x, pos.y);
    ctx.lineTo(rimX, rimY);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Draws the Measure-Aligned Phrase Tapestry base layer: alternating section row
 * bands, barlines, left-margin measure numbers, branch arcs, and downbeat-weighted dots.
 */
export function drawTapestryBase(helpers: CustomVizRenderHelpers): void {
  const { baseCtx: ctx, size, data, positions, theme } = helpers;
  const bounds = getTapestryBounds(size.width, size.height);
  if (bounds.width <= 0 || bounds.height <= 0 || positions.length === 0) {
    return;
  }

  const layout = computeTapestryLayout(data.beats);
  const maxDistance = getMaxEdgeDistance(data.edges);
  const rowH = bounds.height / Math.max(1, layout.rowCount);
  const barW = bounds.width / Math.max(1, layout.barsPerRow);
  const right = bounds.left + bounds.width;
  const bottom = bounds.top + bounds.height;

  // 1. Alternating subtle section row bands.
  if (typeof ctx.fillRect === "function") {
    for (let r = 0; r < layout.rowCount; r += 1) {
      if (layout.rowSectionIndex[r] % 2 === 1) {
        ctx.fillStyle = themeHighlightRgba(
          theme,
          0.045,
          "rgba(74, 199, 255, 0.045)",
        );
        ctx.fillRect(bounds.left, bounds.top + r * rowH, bounds.width, rowH);
      }
    }
  }

  // 2. Vertical measure barlines and horizontal phrase staff lines.
  ctx.strokeStyle = theme.edgeStroke;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let r = 0; r < layout.rowCount; r += 1) {
    const staffY = bounds.top + (r + 0.5) * rowH;
    ctx.moveTo(bounds.left, staffY);
    ctx.lineTo(right, staffY);
  }
  for (let b = 0; b <= layout.barsPerRow; b += 1) {
    const x = bounds.left + b * barW;
    ctx.moveTo(x, bounds.top);
    ctx.lineTo(x, bottom);
  }
  ctx.stroke();

  // Emphasize outer frame and phrase midpoint barline when >= 4 bars per row.
  if (layout.barsPerRow >= 4 && layout.barsPerRow % 2 === 0) {
    const midX = bounds.left + (layout.barsPerRow * 0.5) * barW;
    ctx.strokeStyle = themeHighlightRgba(theme, 0.22, "rgba(74, 199, 255, 0.22)");
    ctx.beginPath();
    ctx.moveTo(midX, bounds.top);
    ctx.lineTo(midX, bottom);
    ctx.stroke();
  }

  // 3. Left-margin measure numbers, thinned for tall tracks.
  if (typeof ctx.fillText === "function") {
    const labelStep = layout.rowCount > 16 ? Math.ceil(layout.rowCount / 14) : 1;
    ctx.fillStyle = themeHighlightRgba(theme, 0.5, "rgba(200, 220, 255, 0.5)");
    ctx.font = "600 9.5px system-ui, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let r = 0; r < layout.rowCount; r += labelStep) {
      const staffY = bounds.top + (r + 0.5) * rowH;
      ctx.fillText(`B${layout.rowStartBar[r]}`, bounds.left - 6, staffY);
    }
  }

  // 4. Branch arcs and downbeat-emphasized markers.
  drawBranchEdgesAndAnchor(ctx, helpers, maxDistance);
  drawBeatMarkers(ctx, helpers, maxDistance, {
    getRadius: (index) => (layout.isDownbeat[index] === 1 ? 2.8 : 1.8),
  });
}

/**
 * Highlights the active beat's measure slot on the Tapestry overlay.
 */
export function drawTapestryOverlay(
  helpers: CustomVizRenderHelpers,
  beatIndex: number,
  color: string,
): void {
  const { overlayCtx: ctx, size, data } = helpers;
  if (beatIndex < 0 || beatIndex >= data.beats.length) {
    return;
  }
  const bounds = getTapestryBounds(size.width, size.height);
  if (bounds.width <= 0 || bounds.height <= 0) {
    return;
  }
  const layout = computeTapestryLayout(data.beats);
  const row = layout.row[beatIndex];
  const barInRow = layout.barIndex[beatIndex] % layout.barsPerRow;
  const barW = bounds.width / Math.max(1, layout.barsPerRow);
  const rowH = bounds.height / Math.max(1, layout.rowCount);
  const x = bounds.left + barInRow * barW;
  const y = bounds.top + row * rowH;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.25;
  if (typeof ctx.fillRect === "function") {
    ctx.fillStyle = helpers.resolveBeatHighlightColor(0.12);
    ctx.fillRect(x, y, barW, rowH);
  }
  ctx.beginPath();
  ctx.moveTo(x, y + 2);
  ctx.lineTo(x, y + rowH - 2);
  ctx.moveTo(x + barW, y + 2);
  ctx.lineTo(x + barW, y + rowH - 2);
  ctx.stroke();
  ctx.restore();
}

/**
 * Draws the Section Metro Map base layer: dashed line turnarounds, colored section
 * transit rails, left-margin line badges, transfer arcs, and ringed interchange stations.
 */
export function drawMetroBase(helpers: CustomVizRenderHelpers): void {
  const { baseCtx: ctx, size, data, positions, theme, visualPreferences } =
    helpers;
  const bounds = getMetroBounds(size.width, size.height);
  if (bounds.width <= 0 || bounds.height <= 0 || positions.length === 0) {
    return;
  }

  const layout = computeMetroLayout(data.beats);
  const maxDistance = getMaxEdgeDistance(data.edges);
  const mode = visualPreferences.visualEffectMode;

  // 1. Faint dashed turnaround connectors from end of line l to start of line l+1.
  if (layout.lines.length > 1) {
    ctx.save();
    if (typeof ctx.setLineDash === "function") {
      ctx.setLineDash([4, 4]);
    }
    ctx.strokeStyle = themeHighlightRgba(theme, 0.22, "rgba(255, 255, 255, 0.22)");
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let l = 0; l < layout.lines.length - 1; l += 1) {
      const endPos = positions[layout.lines[l].end];
      const nextStartPos = positions[layout.lines[l + 1].start];
      if (!endPos || !nextStartPos) continue;
      ctx.moveTo(endPos.x, endPos.y);
      ctx.lineTo(nextStartPos.x, nextStartPos.y);
    }
    ctx.stroke();
    if (typeof ctx.setLineDash === "function") {
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  // 2. Colored rounded metro transit rails and left-margin S1..SN badges.
  ctx.save();
  ctx.lineCap = "round";
  for (const line of layout.lines) {
    const startPos = positions[line.start];
    const endPos = positions[line.end];
    if (!startPos || !endPos) continue;

    ctx.strokeStyle = `hsla(${line.hue}, 82%, 58%, 0.45)`;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(startPos.x, startPos.y);
    ctx.lineTo(endPos.x, endPos.y);
    ctx.stroke();

    if (typeof ctx.fillText === "function") {
      ctx.fillStyle = `hsla(${line.hue}, 88%, 72%, 0.9)`;
      ctx.font = "700 10px system-ui, sans-serif";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(line.label, bounds.left - 8, startPos.y);
    }
  }
  ctx.restore();

  // 3. Transfer arcs and anchor highlight.
  drawBranchEdgesAndAnchor(ctx, helpers, maxDistance);

  // 4. Identify interchange stations (beats participating in any active edge).
  const isInterchange = new Uint8Array(positions.length);
  for (const edge of data.edges) {
    if (edge.deleted) continue;
    if (edge.src.which >= 0 && edge.src.which < positions.length) {
      isInterchange[edge.src.which] = 1;
    }
    if (edge.dest.which >= 0 && edge.dest.which < positions.length) {
      isInterchange[edge.dest.which] = 1;
    }
  }

  // Draw small stops for non-branch beats and ringed interchange stations for transfer nodes.
  drawBeatMarkers(ctx, helpers, maxDistance, {
    getRadius: (index) => (isInterchange[index] === 1 ? 4 : 1.6),
    getDefaultColor: (index) => {
      const line = layout.lines[layout.beatLine[index]];
      if (!line) return theme.beatFill;
      return `hsla(${line.hue}, 85%, 64%, 0.92)`;
    },
  });

  if (mode === "0" || mode === "1" || mode === "2" || mode === "3" || mode === "4") {
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.25;
    for (let i = 0; i < positions.length; i += 1) {
      if (isInterchange[i] !== 1) continue;
      const p = positions[i];
      if (!p) continue;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
}

/**
 * Illuminates the active beat's transit line rail and interchange ring on the Metro overlay.
 */
export function drawMetroOverlay(
  helpers: CustomVizRenderHelpers,
  beatIndex: number,
  color: string,
): void {
  const { overlayCtx: ctx, data, positions } = helpers;
  const pos = positions[beatIndex];
  if (!pos) return;
  const layout = computeMetroLayout(data.beats);
  const line = layout.lines[layout.beatLine[beatIndex]];
  if (!line) return;
  const startPos = positions[line.start];
  const endPos = positions[line.end];

  ctx.save();
  if (startPos && endPos) {
    ctx.strokeStyle = `hsla(${line.hue}, 92%, 68%, 0.42)`;
    ctx.lineWidth = 6;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(startPos.x, startPos.y);
    ctx.lineTo(endPos.x, endPos.y);
    ctx.stroke();
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, 13.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

// ============================================================================
// Rhythm Highway Renderers
// ============================================================================

/**
 * Draws the Rhythm Highway perspective deck, lane dividers, neon side rails,
 * and bottom hit-bar receptor strip with pitch-pair lane labels.
 */
export function drawHighwayBase(helpers: CustomVizRenderHelpers): void {
  const { baseCtx: ctx, size, theme } = helpers;
  const bounds = getHighwayBounds(size.width, size.height);
  if (bounds.bottomY <= bounds.topY) {
    return;
  }

  const topLeft = bounds.cx - bounds.topHalfW;
  const topRight = bounds.cx + bounds.topHalfW;
  const botLeft = bounds.cx - bounds.bottomHalfW;
  const botRight = bounds.cx + bounds.bottomHalfW;

  ctx.save();
  // Dark perspective deck trapezoid.
  ctx.beginPath();
  ctx.moveTo(topLeft, bounds.topY);
  ctx.lineTo(topRight, bounds.topY);
  ctx.lineTo(botRight, bounds.bottomY);
  ctx.lineTo(botLeft, bounds.bottomY);
  if (typeof ctx.closePath === "function") {
    ctx.closePath();
  }
  if (typeof ctx.createLinearGradient === "function") {
    const deckGrad = ctx.createLinearGradient(0, bounds.topY, 0, bounds.bottomY);
    deckGrad.addColorStop(0, "rgba(8, 12, 24, 0.28)");
    deckGrad.addColorStop(1, "rgba(10, 16, 32, 0.72)");
    ctx.fillStyle = deckGrad;
  } else {
    ctx.fillStyle = "rgba(10, 16, 32, 0.6)";
  }
  ctx.fill();

  // Horizon crest glow.
  ctx.strokeStyle = themeHighlightRgba(theme, 0.35, "rgba(74, 199, 255, 0.35)");
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(topLeft - 12, bounds.topY);
  ctx.lineTo(topRight + 12, bounds.topY);
  ctx.stroke();

  // Internal lane dividers.
  ctx.strokeStyle = themeHighlightRgba(theme, 0.16, "rgba(255, 255, 255, 0.16)");
  ctx.lineWidth = 1;
  for (let l = 1; l < HIGHWAY_LANE_COUNT; l += 1) {
    const frac = l / HIGHWAY_LANE_COUNT;
    const tx = topLeft + frac * bounds.topHalfW * 2;
    const bx = botLeft + frac * bounds.bottomHalfW * 2;
    ctx.beginPath();
    ctx.moveTo(tx, bounds.topY);
    ctx.lineTo(bx, bounds.bottomY);
    ctx.stroke();
  }

  // Glowing side rails.
  ctx.strokeStyle = themeHighlightRgba(theme, 0.55, "rgba(74, 199, 255, 0.55)");
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(topLeft, bounds.topY);
  ctx.lineTo(botLeft, bounds.bottomY);
  ctx.moveTo(topRight, bounds.topY);
  ctx.lineTo(botRight, bounds.bottomY);
  ctx.stroke();

  // Hit-bar line and 6 lane receptor pads.
  const hitFrac = 0.84;
  const hitHalfW =
    bounds.topHalfW + hitFrac * (bounds.bottomHalfW - bounds.topHalfW);
  const hitLeft = bounds.cx - hitHalfW;
  const hitRight = bounds.cx + hitHalfW;
  ctx.strokeStyle = themeHighlightRgba(theme, 0.48, "rgba(255, 255, 255, 0.48)");
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(hitLeft, bounds.hitY);
  ctx.lineTo(hitRight, bounds.hitY);
  ctx.stroke();

  const laneW = (hitHalfW * 2) / HIGHWAY_LANE_COUNT;
  for (let l = 0; l < HIGHWAY_LANE_COUNT; l += 1) {
    const px = hitLeft + (l + 0.5) * laneW;
    const hue = HIGHWAY_LANE_HUES[l];
    const padRx = Math.max(7, laneW * 0.34);
    const padRy = Math.max(4, padRx * 0.42);
    ctx.strokeStyle = `hsla(${hue}, 88%, 64%, 0.55)`;
    ctx.fillStyle = `hsla(${hue}, 82%, 44%, 0.16)`;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    if (typeof ctx.ellipse === "function") {
      ctx.ellipse(px, bounds.hitY, padRx, padRy, 0, 0, Math.PI * 2);
    } else {
      ctx.arc(px, bounds.hitY, padRx * 0.7, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.stroke();

    if (typeof ctx.fillText === "function") {
      ctx.font = "600 9px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillStyle = `hsla(${hue}, 88%, 74%, 0.78)`;
      ctx.fillText(HIGHWAY_LANE_LABELS[l], px, bounds.hitY + padRy + 4);
    }
  }
  ctx.restore();
}

/**
 * Draws scrolling measure fret lines, upcoming branch fork paths, approaching beat gems,
 * active hit-bar flare, and jump-warp streaks on the Rhythm Highway overlay.
 */
export function drawHighwayOverlay(
  helpers: CustomVizRenderHelpers,
  currentIndex: number,
  cursorColor: string,
  hoveredBeat: number | null,
  focusBeatOverride?: number,
): void {
  const { overlayCtx: ctx, size, data, theme, visualPreferences } = helpers;
  const count = data.beats.length;
  if (count === 0) {
    return;
  }
  const bounds = getHighwayBounds(size.width, size.height);
  if (bounds.bottomY <= bounds.topY) {
    return;
  }

  const layout = computeHighwayLayout(data.beats);
  const focusBeat =
    typeof focusBeatOverride === "number" && Number.isFinite(focusBeatOverride)
      ? focusBeatOverride
      : currentIndex >= 0
        ? currentIndex
        : 0;
  const startBeat = Math.max(0, Math.floor(focusBeat) - HIGHWAY_BEHIND_BEATS);
  const endBeat = Math.min(count - 1, Math.ceil(focusBeat) + HIGHWAY_AHEAD_BEATS);
  const maxDistance = getMaxEdgeDistance(data.edges);
  const effectMode = visualPreferences.visualEffectMode;
  const now = helpers.now ?? Date.now();
  const maxDepth =
    1 + (bounds.bottomY - bounds.hitY) / Math.max(1, bounds.hitY - bounds.topY);
  const edgeFade = (depth: number): number => {
    if (depth < 0.08) {
      return Math.max(0, depth / 0.08);
    }
    if (depth > 1) {
      return Math.max(0, 1 - (depth - 1) / Math.max(0.05, maxDepth - 1));
    }
    return 1;
  };

  ctx.save();

  // 1. Scrolling downbeat fret lines back-to-front.
  for (let i = endBeat; i >= startBeat; i -= 1) {
    if (layout.isDownbeat[i] !== 1) continue;
    const delta = i - focusBeat;
    const p = projectHighwayNote(delta, 0, bounds);
    if (!p.visible) continue;
    const fade = edgeFade(p.depth);
    if (fade <= 0) continue;
    const hitHalfW =
      bounds.topHalfW + 0.84 * (bounds.bottomHalfW - bounds.topHalfW);
    const halfW = bounds.topHalfW + p.depth * (hitHalfW - bounds.topHalfW);
    const alpha = Math.max(0.08, Math.min(0.42, 0.12 + p.depth * 0.28)) * fade;
    ctx.strokeStyle = themeHighlightRgba(
      theme,
      alpha,
      `rgba(255, 255, 255, ${alpha.toFixed(3)})`,
    );
    ctx.lineWidth = Math.max(0.8, 1.4 * p.scale);
    ctx.beginPath();
    ctx.moveTo(bounds.cx - halfW, p.y);
    ctx.lineTo(bounds.cx + halfW, p.y);
    ctx.stroke();
  }

  // 2. Shoulder branch indicators for beats with active branch edges in the visible window.
  for (let i = endBeat; i >= startBeat; i -= 1) {
    const neighbors = data.beats[i]?.neighbors;
    if (!neighbors || neighbors.length === 0) continue;
    const delta = i - focusBeat;
    const p = projectHighwayNote(delta, 0, bounds);
    if (!p.visible) continue;
    const fade = edgeFade(p.depth);
    if (fade <= 0) continue;
    const hitHalfW =
      bounds.topHalfW + 0.84 * (bounds.bottomHalfW - bounds.topHalfW);
    const halfW = bounds.topHalfW + p.depth * (hitHalfW - bounds.topHalfW);
    for (const edge of neighbors) {
      if (edge.deleted) continue;
      const forward = edge.dest.which >= i;
      const sideX = forward ? bounds.cx + halfW + 5 : bounds.cx - halfW - 5;
      const dir = forward ? 1 : -1;
      const sizePx = Math.max(3, 5 * p.scale);
      const chevronAlpha = (0.45 * fade).toFixed(3);
      ctx.strokeStyle = forward
        ? `rgba(74, 222, 128, ${chevronAlpha})`
        : `rgba(251, 146, 60, ${chevronAlpha})`;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(sideX, p.y - sizePx * 0.5);
      ctx.lineTo(sideX + dir * sizePx, p.y);
      ctx.lineTo(sideX, p.y + sizePx * 0.5);
      ctx.stroke();
      break;
    }
  }

  // 3. Predicted upcoming branch forks peeling off the highway deck in ROYGBIV hues.
  const predicted = helpers.predictedJumps ?? [];
  for (let rank = predicted.length - 1; rank >= 0; rank -= 1) {
    const jump = predicted[rank];
    const delta = jump.fromIndex - focusBeat;
    if (delta < -HIGHWAY_BEHIND_BEATS || delta > HIGHWAY_AHEAD_BEATS) {
      continue;
    }
    const lane = layout.lanes[jump.fromIndex] ?? 0;
    const p = projectHighwayNote(delta, lane, bounds);
    if (!p.visible) continue;
    const fade = edgeFade(p.depth);
    if (fade <= 0) continue;

    const colorIdx =
      (((jump.sequenceIndex ?? rank) % HIGHWAY_JUMP_RAINBOW_HUES.length) +
        HIGHWAY_JUMP_RAINBOW_HUES.length) %
      HIGHWAY_JUMP_RAINBOW_HUES.length;
    const hue = HIGHWAY_JUMP_RAINBOW_HUES[colorIdx];
    const forward = jump.toIndex >= jump.fromIndex;
    const dir = forward ? 1 : -1;
    const hitHalfW =
      bounds.topHalfW + 0.84 * (bounds.bottomHalfW - bounds.topHalfW);
    const halfW = bounds.topHalfW + p.depth * (hitHalfW - bounds.topHalfW);
    const edgeX = bounds.cx + dir * (halfW + 34 * p.scale + 18);
    const endY = Math.max(bounds.topY, p.y - 26 * p.scale);

    ctx.strokeStyle = `hsla(${hue}, 96%, 62%, ${(0.28 * fade).toFixed(3)})`;
    ctx.lineWidth = Math.max(4, 7 * p.scale);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.quadraticCurveTo(
      bounds.cx + dir * (halfW + 10),
      p.y,
      edgeX,
      endY,
    );
    ctx.stroke();

    ctx.strokeStyle = `hsla(${hue}, 100%, 72%, ${(0.92 * fade).toFixed(3)})`;
    ctx.lineWidth = Math.max(1.8, 2.8 * p.scale);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.quadraticCurveTo(
      bounds.cx + dir * (halfW + 10),
      p.y,
      edgeX,
      endY,
    );
    ctx.stroke();

    if (typeof ctx.fillText === "function") {
      const label = `${forward ? "↷" : "↶"} #${jump.toIndex + 1}`;
      ctx.font = "700 10px system-ui, sans-serif";
      ctx.textAlign = forward ? "left" : "right";
      ctx.textBaseline = "middle";
      ctx.fillStyle = `hsla(${hue}, 100%, 78%, ${(0.95 * fade).toFixed(3)})`;
      ctx.fillText(label, edgeX + dir * 4, endY);
    }
  }

  // 4. Approaching note gems drawn back-to-front.
  for (let i = endBeat; i >= startBeat; i -= 1) {
    const delta = i - focusBeat;
    const lane = layout.lanes[i] ?? 0;
    const p = projectHighwayNote(delta, lane, bounds);
    if (!p.visible) continue;
    const fade = edgeFade(p.depth);
    if (fade <= 0) continue;

    const laneHue = HIGHWAY_LANE_HUES[lane];
    const energy = layout.energy[i] ?? 0.5;
    const baseGemAlpha = Math.max(0.35, Math.min(0.96, 0.35 + p.depth * 0.6)) * fade;
    let fill = `hsla(${laneHue}, 90%, 62%, ${baseGemAlpha.toFixed(3)})`;
    if (effectMode === "1") {
      fill = `hsla(${(i / Math.max(1, count)) * 360}, 100%, 65%, ${(0.9 * fade).toFixed(3)})`;
    } else if (effectMode === "2") {
      let bestDist = maxDistance;
      for (const e of data.beats[i]?.neighbors ?? []) {
        if (!e.deleted && e.distance < bestDist) {
          bestDist = e.distance;
        }
      }
      const sim = maxDistance > 0 ? 1 - bestDist / maxDistance : 1;
      fill = `hsla(${sim * 140}, 100%, 60%, ${(0.9 * fade).toFixed(3)})`;
    } else if (effectMode === "3") {
      fill = helpers.resolveEngineBeatColor(i, 0.92 * fade, fill);
    } else if (effectMode === "4") {
      fill = helpers.resolvePitchBeatColor(i, 0.92 * fade, fill);
    }

    const gemW = Math.max(5, Math.min(p.laneWidth * 0.66, (13 + energy * 6) * p.scale));
    const gemH = Math.max(3, gemW * 0.46);
    const isHit = currentIndex >= 0 && i === currentIndex && Math.abs(delta) < 0.35;
    const isHovered = hoveredBeat !== null && i === hoveredBeat;

    ctx.fillStyle = fill;
    ctx.beginPath();
    if (typeof ctx.ellipse === "function") {
      ctx.ellipse(p.x, p.y, gemW * 0.5, gemH * 0.5, 0, 0, Math.PI * 2);
    } else {
      ctx.arc(p.x, p.y, gemW * 0.4, 0, Math.PI * 2);
    }
    ctx.fill();

    if (layout.isDownbeat[i] === 1 || isHovered || isHit) {
      ctx.strokeStyle = isHit
        ? `rgba(255, 255, 255, ${fade.toFixed(3)})`
        : isHovered
          ? cursorColor
          : `rgba(255, 255, 255, ${(0.7 * fade).toFixed(3)})`;
      ctx.lineWidth = isHit ? 2 : 1.2;
      if (isHovered) {
        ctx.globalAlpha = fade;
      }
      ctx.stroke();
      if (isHovered) {
        ctx.globalAlpha = 1;
      }
    }
  }

  // 5. Active hit-bar receptor flare when playing.
  if (currentIndex >= 0 && currentIndex < count) {
    const activeLane = layout.lanes[currentIndex] ?? 0;
    const hitPt = projectHighwayNote(0, activeLane, bounds);
    const padRx = Math.max(9, hitPt.laneWidth * 0.4);
    const padRy = Math.max(5, padRx * 0.45);
    const beatProgress = Math.max(0, Math.min(1, focusBeat - currentIndex));
    const hitPulse = Math.pow(1 - beatProgress, 1.6);

    ctx.globalAlpha = 0.45 + 0.55 * hitPulse;
    ctx.strokeStyle = cursorColor;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    if (typeof ctx.ellipse === "function") {
      ctx.ellipse(hitPt.x, bounds.hitY, padRx, padRy, 0, 0, Math.PI * 2);
    } else {
      ctx.arc(hitPt.x, bounds.hitY, padRx * 0.8, 0, Math.PI * 2);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;

    // Subtle vertical flare beam above the hit pad, decaying smoothly over the beat.
    if (typeof ctx.createLinearGradient === "function") {
      const beamH = 22 + 28 * hitPulse;
      const beam = ctx.createLinearGradient(0, bounds.hitY - beamH, 0, bounds.hitY);
      beam.addColorStop(0, "rgba(255, 255, 255, 0)");
      beam.addColorStop(
        1,
        themeHighlightRgba(
          theme,
          0.16 + 0.34 * hitPulse,
          `rgba(74, 199, 255, ${(0.16 + 0.34 * hitPulse).toFixed(3)})`,
        ),
      );
      ctx.fillStyle = beam;
      ctx.fillRect(hitPt.x - padRx * 0.5, bounds.hitY - beamH, padRx, beamH);
    }
  }

  // 6. Jump-warp streak when a branch jump just fired.
  const jump = helpers.jumpLine;
  if (jump) {
    const age = now - jump.at;
    if (age >= 0 && age < CUSTOM_JUMP_FADE_MS) {
      const alpha = 1 - age / CUSTOM_JUMP_FADE_MS;
      const fromLane = layout.lanes[jump.from] ?? 0;
      const toLane = layout.lanes[jump.to] ?? 0;
      const fromPt = projectHighwayNote(0, fromLane, bounds);
      const toPt = projectHighwayNote(0, toLane, bounds);
      const midX = (fromPt.x + toPt.x) * 0.5;
      const arcY = bounds.hitY - 38 * alpha;
      ctx.strokeStyle = helpers.resolveBeatHighlightColor(alpha * 0.9);
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(fromPt.x, bounds.hitY);
      ctx.quadraticCurveTo(midX, arcY, toPt.x, bounds.hitY);
      ctx.stroke();
    }
  }

  ctx.restore();
}

// ============================================================================
// Live River Delta Renderers
// ============================================================================

/**
 * Draws the dormant Live River Delta basin: topographic contour guides, faint
 * potential channels, anchor highlight, and riverbed beat pebbles.
 */
export function drawRiverBase(helpers: CustomVizRenderHelpers): void {
  const { baseCtx: ctx, size, data, positions, theme } = helpers;
  const bounds = getRiverBounds(size.width, size.height);
  if (bounds.width <= 0 || bounds.height <= 0 || positions.length === 0) {
    return;
  }

  const maxDistance = getMaxEdgeDistance(data.edges);

  // 1. Subtle bathymetric flow contour lines from headwaters to delta mouth.
  ctx.save();
  ctx.strokeStyle = themeHighlightRgba(theme, 0.08, "rgba(74, 199, 255, 0.08)");
  ctx.lineWidth = 1;
  for (const frac of [0.22, 0.5, 0.78]) {
    const y = bounds.top + bounds.height * frac;
    ctx.beginPath();
    ctx.moveTo(bounds.left, bounds.top + bounds.height * 0.5);
    ctx.quadraticCurveTo(
      bounds.left + bounds.width * 0.45,
      y,
      bounds.left + bounds.width,
      y,
    );
    ctx.stroke();
  }

  // 2. Dormant chronological riverbed stem.
  if (positions.length > 1) {
    ctx.strokeStyle = themeHighlightRgba(theme, 0.14, "rgba(120, 175, 220, 0.14)");
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(positions[0].x, positions[0].y);
    for (let i = 1; i < positions.length; i += 1) {
      ctx.lineTo(positions[i].x, positions[i].y);
    }
    ctx.stroke();
  }
  ctx.restore();

  // 3. Faint dormant branch channels + anchor highlight.
  ctx.save();
  ctx.globalAlpha = 0.32;
  drawBranchEdgesAndAnchor(ctx, helpers, maxDistance);
  ctx.restore();

  // 4. Small riverbed stones.
  drawBeatMarkers(ctx, helpers, maxDistance, {
    getRadius: () => 1.5,
  });
}

/**
 * Draws carved glowing currents whose width scales logarithmically with live
 * edge/step traversals during the session, plus a luminous wake behind `beatIndex`.
 */
export function drawRiverOverlay(
  helpers: CustomVizRenderHelpers,
  beatIndex: number,
  cursorColor: string,
): void {
  const { overlayCtx: ctx, data, positions, theme } = helpers;
  if (positions.length === 0) {
    return;
  }

  const visits = data.beatVisits;
  const traversed = helpers.traversedEdgeCounts;

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // 1. Carved sequential stem segments where both endpoints have been visited.
  for (let i = 0; i < positions.length - 1; i += 1) {
    const vA = visits[i] ?? 0;
    const vB = visits[i + 1] ?? 0;
    if (vA <= 0 || vB <= 0) {
      continue;
    }
    const from = positions[i];
    const to = positions[i + 1];
    if (!from || !to) continue;
    const flowCount = Math.min(vA, vB);
    const width = 1.6 + Math.min(6.5, Math.log2(1 + flowCount) * 1.8);
    ctx.strokeStyle = themeHighlightRgba(
      theme,
      Math.min(0.45, 0.16 + flowCount * 0.05),
      "rgba(56, 189, 248, 0.28)",
    );
    ctx.lineWidth = width + 2.4;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();

    ctx.strokeStyle = "rgba(165, 243, 252, 0.72)";
    ctx.lineWidth = Math.max(1, width * 0.45);
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
  }

  // 2. Carved jump channels weighted by live traversal frequency.
  if (traversed && traversed.size > 0) {
    const edgeLookup = new Map<string, Edge>();
    for (const edge of data.edges) {
      if (!edge.deleted) {
        edgeLookup.set(`${edge.src.which}:${edge.dest.which}`, edge);
      }
    }
    for (const [key, count] of traversed) {
      if (count <= 0) continue;
      const sep = key.indexOf(":");
      if (sep < 0) continue;
      const fromIdx = Number(key.slice(0, sep));
      const toIdx = Number(key.slice(sep + 1));
      if (toIdx === fromIdx + 1) continue;
      const from = positions[fromIdx];
      const to = positions[toIdx];
      if (!from || !to) continue;

      const matchedEdge = edgeLookup.get(key);
      const geom = matchedEdge ? helpers.getEdgeGeometry(matchedEdge) : null;
      const width = 1.6 + Math.min(7.5, Math.log2(1 + count) * 2.1);

      const traceChannel = () => {
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        if (geom?.bend && geom.control) {
          ctx.quadraticCurveTo(geom.control[0], geom.control[1], to.x, to.y);
        } else {
          ctx.lineTo(to.x, to.y);
        }
      };

      // Outer river bank glow.
      ctx.strokeStyle = helpers.resolveBeatHighlightColor(
        Math.min(0.45, 0.18 + count * 0.06),
      );
      ctx.lineWidth = width + 3;
      traceChannel();
      ctx.stroke();

      // Luminous inner current core.
      ctx.strokeStyle = `rgba(186, 230, 253, ${Math.min(0.95, 0.48 + count * 0.08).toFixed(3)})`;
      ctx.lineWidth = Math.max(1.2, width * 0.5);
      traceChannel();
      ctx.stroke();
    }
  }

  // 3. Recent wake trail and active ripple rings.
  const trail = helpers.recentTrail ?? [];
  if (trail.length > 1) {
    for (let k = 1; k < trail.length; k += 1) {
      const prevPt = positions[trail[k - 1]];
      const currPt = positions[trail[k]];
      if (!prevPt || !currPt) continue;
      if (Math.hypot(currPt.x - prevPt.x, currPt.y - prevPt.y) > 220) {
        continue;
      }
      const alpha = (k / trail.length) * 0.8;
      ctx.strokeStyle = cursorColor;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(prevPt.x, prevPt.y);
      ctx.lineTo(currPt.x, currPt.y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  const activePos = beatIndex >= 0 ? positions[beatIndex] : null;
  if (activePos) {
    ctx.strokeStyle = cursorColor;
    ctx.lineWidth = 1.5;
    ctx.globalAlpha = 0.72;
    ctx.beginPath();
    ctx.arc(activePos.x, activePos.y, 13, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 0.35;
    ctx.beginPath();
    ctx.arc(activePos.x, activePos.y, 20, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}
