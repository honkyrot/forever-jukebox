import {
  ANCHOR_HIGHLIGHT_COLOR,
  MAX_EDGES_BASE,
} from "../constants/visualization";
import type { Edge, QuantumBase } from "../engine/types";
import {
  PITCH_CLASS_LABELS,
  computeConstellationData,
  computeFingerprintLayout,
  computeHorizonProfile,
  computeMetroLayout,
  computeSoundscapeProjection,
  computeTapestryLayout,
  getConstellationBounds,
  getHorizonBounds,
  getMetroBounds,
  getSectionRuns,
  getSoundscapeBounds,
  getTapestryBounds,
  getTimeLagBounds,
  getTimeLagCellPoint,
} from "./dataDrivenLayouts";
import type { MatrixSimilarityGrid } from "./extraLayouts";

const BEAT_DOT_RADIUS_PX = 2;
const EDGE_LAYERS = 4;

export type VizPoint = { x: number; y: number };

export type VizThemeColors = {
  edgeStroke: string;
  beatFill: string;
  edgeSelected: string;
  beatHighlight: string;
  beatHighlightRgb: { r: number; g: number; b: number } | null;
};

export type VizRenderPreferences = {
  visualEffectMode: "0" | "1" | "2" | "3" | "4";
  useSquareBeats: boolean;
  useAltSeekShape: boolean;
};

export type VizRenderData = {
  beats: QuantumBase[];
  beatVisits: readonly number[];
  beatColors: readonly string[];
  edges: Edge[];
  lastBranchPoint: number;
  anchorEdgeId: number | null;
  userAnchorEdgeId: number | null;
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

/**
 * Draws the 2D Soundscape base layer: subtle reticle, 48x48 Gaussian density field,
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

  // 2. Splatted acoustic density field.
  if (typeof ctx.fillRect === "function") {
    const dSize = cache.densitySize;
    const cellW = bounds.width / dSize;
    const cellH = bounds.height / dSize;
    const drawW = Math.max(1, Math.ceil(cellW));
    const drawH = Math.max(1, Math.ceil(cellH));
    for (let r = 0; r < dSize; r += 1) {
      for (let c = 0; c < dSize; c += 1) {
        const idx = r * dSize + c;
        const val = cache.densityValues[idx];
        if (val <= 0.08) {
          continue;
        }
        const repBeat = cache.densityRepBeats[idx];
        const alpha = val * 0.34;
        if (mode === "0" || repBeat < 0) {
          ctx.fillStyle = themeHighlightRgba(
            theme,
            alpha,
            `rgba(74, 199, 255, ${alpha.toFixed(3)})`,
          );
        } else {
          const fallback = themeHighlightRgba(
            theme,
            alpha,
            `rgba(74, 199, 255, ${alpha.toFixed(3)})`,
          );
          ctx.fillStyle = helpers.resolveModeBeatColor(
            repBeat,
            alpha,
            fallback,
            val,
          );
        }
        ctx.fillRect(
          bounds.left + c * cellW,
          bounds.top + r * cellH,
          drawW,
          drawH,
        );
      }
    }
  }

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

  // 4. Faint chronological trajectory ribbon through acoustic space.
  if (positions.length > 1) {
    ctx.strokeStyle = themeHighlightRgba(theme, 0.16, "rgba(255, 255, 255, 0.16)");
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(positions[0].x, positions[0].y);
    for (let i = 1; i < positions.length; i += 1) {
      ctx.lineTo(positions[i].x, positions[i].y);
    }
    ctx.stroke();
  }

  // 5. Branch edges, anchor highlight, and beat markers.
  drawBranchEdgesAndAnchor(ctx, helpers, maxDistance);
  drawBeatMarkers(ctx, helpers, maxDistance);
}

/**
 * Draws a glowing 8-beat comet tail along the Soundscape trajectory up to `currentIndex`.
 */
export function drawSoundscapeOverlay(
  helpers: CustomVizRenderHelpers,
  currentIndex: number,
): void {
  const { overlayCtx: ctx, positions } = helpers;
  if (currentIndex <= 0 || positions.length < 2) {
    return;
  }
  const trailLen = 8;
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
 * Draws the sheared 45-degree Time-Lag recurrence matrix base layer:
 * similarity bands, rhombus bounds, centerline, lag gridlines, and branch dots.
 */
export function drawTimeLagBase(helpers: CustomVizRenderHelpers): void {
  const {
    baseCtx: ctx,
    size,
    data,
    positions,
    theme,
    visualPreferences,
    matrixGrid,
  } = helpers;
  const bounds = getTimeLagBounds(size.width, size.height);
  if (bounds.width <= 0 || bounds.height <= 0) {
    return;
  }
  const count = positions.length;
  const edges = data.edges;
  const mode = visualPreferences.visualEffectMode;
  const maxDistance = getMaxEdgeDistance(edges);

  // 1. Similarity heatmap projected into (time, lag) rhombus coordinates.
  if (matrixGrid && typeof ctx.fillRect === "function") {
    const { size: gridSize, values, repBeats } = matrixGrid;
    const cellW = Math.max(1.5, Math.ceil(bounds.width / gridSize));
    const cellH = Math.max(1.5, Math.ceil(bounds.halfH / gridSize));

    for (let r = 0; r < gridSize; r += 1) {
      const repBeat = repBeats[r];
      for (let c = 0; c < gridSize; c += 1) {
        if (r === c) continue;
        const intensity = values[r * gridSize + c];
        if (intensity <= 0.1) continue;
        const pt = getTimeLagCellPoint(r, c, gridSize, bounds);
        const alpha = intensity * (mode === "2" ? 0.58 : 0.5);
        const fallback = themeHighlightRgba(
          theme,
          alpha,
          `rgba(74, 199, 255, ${alpha.toFixed(3)})`,
        );
        ctx.fillStyle =
          mode === "0"
            ? fallback
            : helpers.resolveModeBeatColor(repBeat, alpha, fallback, intensity);
        ctx.fillRect(pt.x - cellW * 0.5, pt.y - cellH * 0.5, cellW, cellH);
      }
    }
  }

  // 2. Valid rhombus boundary, centerline, lag lines, and section ticks.
  const right = bounds.left + bounds.width;
  const bottom = bounds.top + bounds.height;
  ctx.strokeStyle = theme.edgeStroke;
  ctx.lineWidth = 1;
  ctx.beginPath();
  // Rhombus envelope enclosing achievable (src, dest - src) points.
  ctx.moveTo(bounds.left, bounds.top);
  ctx.lineTo(right, bounds.midY);
  ctx.lineTo(right, bottom);
  ctx.lineTo(bounds.left, bounds.midY);
  if (typeof ctx.closePath === "function") {
    ctx.closePath();
  } else {
    ctx.lineTo(bounds.left, bounds.top);
  }
  // Centerline (zero lag).
  ctx.moveTo(bounds.left, bounds.midY);
  ctx.lineTo(right, bounds.midY);

  // Faint horizontal lag reference rules clipped to the rhombus envelope.
  for (const frac of [0.25, 0.5, 0.75]) {
    const yUp = bounds.midY - frac * bounds.halfH;
    const xEndUp = bounds.left + (1 - frac) * bounds.width;
    ctx.moveTo(bounds.left, yUp);
    ctx.lineTo(xEndUp, yUp);

    const yDown = bounds.midY + frac * bounds.halfH;
    const xStartDown = bounds.left + frac * bounds.width;
    ctx.moveTo(xStartDown, yDown);
    ctx.lineTo(right, yDown);
  }

  // Vertical section boundary lines inside the rhombus at pos.x.
  const runs = getSectionRuns(data.beats);
  for (let s = 1; s < runs.length; s += 1) {
    const beatIdx = runs[s].start;
    const pos = positions[beatIdx];
    if (!pos || count <= 1) continue;
    const t = beatIdx / (count - 1);
    const topY = bounds.top + t * bounds.halfH;
    const botY = bounds.midY + t * bounds.halfH;
    ctx.moveTo(pos.x, topY);
    ctx.lineTo(pos.x, botY);
  }
  ctx.stroke();

  // 3. Plot active branch edges as off-centerline lag dots.
  const dotRadius = Math.max(
    1.8,
    Math.min(3.5, (bounds.width / Math.max(40, count)) * 1.35),
  );
  const step =
    edges.length > MAX_EDGES_BASE
      ? Math.ceil(edges.length / MAX_EDGES_BASE)
      : 1;
  for (let i = 0; i < edges.length; i += step) {
    const edge = edges[i];
    if (edge.deleted) continue;
    const cell = getTimeLagCellPoint(
      edge.src.which,
      edge.dest.which,
      count,
      bounds,
    );
    const similarity = maxDistance > 0 ? 1 - edge.distance / maxDistance : 1;
    const fallback = helpers.resolveBeatHighlightColor(0.8);
    ctx.fillStyle =
      mode === "0"
        ? fallback
        : helpers.resolveModeBeatColor(edge.src.which, 0.85, fallback, similarity);
    ctx.beginPath();
    ctx.arc(cell.x, cell.y, dotRadius, 0, Math.PI * 2);
    ctx.fill();
  }

  // 4. Highlight pinned/default anchor edge cell.
  const highlightedAnchorEdgeId =
    data.userAnchorEdgeId ??
    (helpers.anchorHighlightEnabled ? data.anchorEdgeId : null);
  if (highlightedAnchorEdgeId !== null) {
    for (const edge of edges) {
      if (edge.deleted || edge.id !== highlightedAnchorEdgeId) continue;
      const cell = getTimeLagCellPoint(
        edge.src.which,
        edge.dest.which,
        count,
        bounds,
      );
      ctx.fillStyle = ANCHOR_HIGHLIGHT_COLOR;
      ctx.beginPath();
      ctx.arc(cell.x, cell.y, dotRadius + 1.5, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
  }

  // 5. Centerline beat dots.
  drawBeatMarkers(ctx, helpers, maxDistance);
}

/**
 * Draws the vertical Time-Lag scanline clipped to the rhombus at `beatIndex`,
 * plus highlighted outgoing branch lag dots for that beat.
 */
export function drawTimeLagScanline(
  helpers: CustomVizRenderHelpers,
  beatIndex: number,
  lineColor: string,
  cellColor: string,
): void {
  const { overlayCtx: ctx, size, data, positions } = helpers;
  const pos = positions[beatIndex];
  const beat = data.beats[beatIndex];
  const count = positions.length;
  if (!pos || !beat || count === 0) {
    return;
  }
  const bounds = getTimeLagBounds(size.width, size.height);
  if (bounds.width <= 0 || bounds.height <= 0) {
    return;
  }

  const t = count > 1 ? beatIndex / (count - 1) : 0.5;
  const topY = bounds.top + t * bounds.halfH;
  const botY = bounds.midY + t * bounds.halfH;

  ctx.strokeStyle = lineColor;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pos.x, topY);
  ctx.lineTo(pos.x, botY);
  ctx.stroke();

  ctx.fillStyle = cellColor;
  for (const edge of beat.neighbors) {
    if (edge.deleted) continue;
    const cell = getTimeLagCellPoint(beatIndex, edge.dest.which, count, bounds);
    ctx.beginPath();
    ctx.arc(cell.x, cell.y, 4, 0, Math.PI * 2);
    ctx.fill();
  }
}

/**
 * Draws the stepped Time-Lag jump flash from `fromIndex` up/down to its lag cell and across to `toIndex`.
 */
export function drawTimeLagJump(
  helpers: CustomVizRenderHelpers,
  fromIndex: number,
  toIndex: number,
  color: string,
): void {
  const { overlayCtx: ctx, size, positions } = helpers;
  const from = positions[fromIndex];
  const to = positions[toIndex];
  if (!from || !to) {
    return;
  }
  const bounds = getTimeLagBounds(size.width, size.height);
  const cell = getTimeLagCellPoint(fromIndex, toIndex, positions.length, bounds);

  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(from.x, bounds.midY);
  ctx.lineTo(from.x, cell.y);
  ctx.lineTo(to.x, cell.y);
  ctx.lineTo(to.x, bounds.midY);
  ctx.stroke();

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(from.x, cell.y, 4, 0, Math.PI * 2);
  ctx.fill();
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
    const strips = Math.min(count, 160);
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
 * Draws the Force-Folded Fingerprint base layer: specimen reticle, loop-knot halos,
 * smooth quadratic-midpoint elastic backbone, branch edges, beats, and start/end rings.
 */
export function drawFingerprintBase(helpers: CustomVizRenderHelpers): void {
  const { baseCtx: ctx, size, center, data, positions, theme } = helpers;
  if (positions.length === 0) {
    return;
  }

  const cache = computeFingerprintLayout(data.beats, data.edges);
  const maxDistance = getMaxEdgeDistance(data.edges);
  const minDim = Math.min(size.width, size.height);

  // 1. Subtle specimen framing reticle.
  ctx.strokeStyle = themeHighlightRgba(theme, 0.1, "rgba(74, 199, 255, 0.1)");
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const r of [minDim * 0.22, minDim * 0.42]) {
    if (r <= 0) continue;
    ctx.moveTo(center.x + r, center.y);
    ctx.arc(center.x, center.y, r, 0, Math.PI * 2);
  }
  ctx.stroke();

  // 2. Soft knot halos around heavily branched loop hubs.
  for (let i = 0; i < positions.length; i += 1) {
    const intensity = cache.knotIntensity[i] ?? 0;
    if (intensity < 0.35) continue;
    const p = positions[i];
    ctx.fillStyle = themeHighlightRgba(
      theme,
      0.06 + intensity * 0.08,
      `rgba(255, 212, 106, ${(0.06 + intensity * 0.08).toFixed(3)})`,
    );
    ctx.beginPath();
    ctx.arc(p.x, p.y, 8 + intensity * 10, 0, Math.PI * 2);
    ctx.fill();
  }

  // 3. Smooth sequential elastic backbone ribbon.
  if (positions.length >= 2) {
    const traceSpline = () => {
      ctx.beginPath();
      ctx.moveTo(positions[0].x, positions[0].y);
      for (let i = 1; i < positions.length - 1; i += 1) {
        const midX = (positions[i].x + positions[i + 1].x) * 0.5;
        const midY = (positions[i].y + positions[i + 1].y) * 0.5;
        ctx.quadraticCurveTo(positions[i].x, positions[i].y, midX, midY);
      }
      const last = positions[positions.length - 1];
      ctx.lineTo(last.x, last.y);
    };

    ctx.strokeStyle = themeHighlightRgba(theme, 0.14, "rgba(74, 199, 255, 0.14)");
    ctx.lineWidth = 4;
    traceSpline();
    ctx.stroke();

    ctx.strokeStyle = helpers.resolveBeatHighlightColor(0.38);
    ctx.lineWidth = 1.4;
    traceSpline();
    ctx.stroke();
  }

  // 4. Branch edges + anchor + beat markers.
  drawBranchEdgesAndAnchor(ctx, helpers, maxDistance);
  drawBeatMarkers(ctx, helpers, maxDistance);

  // 5. Distinct start (beat 0) and end (last beat) markers.
  const first = positions[0];
  const last = positions[positions.length - 1];
  if (first) {
    ctx.strokeStyle = "#3ddc84";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(first.x, first.y, 5, 0, Math.PI * 2);
    ctx.stroke();
  }
  if (last && positions.length > 1) {
    ctx.strokeStyle = theme.edgeSelected;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(last.x, last.y, 5, 0, Math.PI * 2);
    ctx.stroke();
  }
}

/**
 * Draws an outer halo ring around the active beat cursor in Fingerprint so it stays
 * easy to track inside tight loop knots.
 */
export function drawFingerprintOverlay(
  helpers: CustomVizRenderHelpers,
  beatIndex: number,
  color: string,
): void {
  const pos = helpers.positions[beatIndex];
  if (!pos) return;
  const ctx = helpers.overlayCtx;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, 15, 0, Math.PI * 2);
  ctx.stroke();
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
