import { ANCHOR_HIGHLIGHT_COLOR, MAX_EDGES_BASE } from "../constants/visualization";
import type { Edge } from "../engine/types";
import {
  HIGHWAY_AHEAD_BEATS,
  HIGHWAY_BEHIND_BEATS,
  HIGHWAY_LANE_COUNT,
  HIGHWAY_LANE_HUES,
  computeHighwayLayout,
  getHighwayBounds,
  projectHighwayNote,
} from "./dataDrivenLayouts";
import {
  drawHighwayBase,
  type CustomVizRenderHelpers,
  type VizThemeColors,
} from "./dataDrivenRenderers";
import {
  computeChordWheelArcs,
  computeMultiBandHighwayDecks,
  computeTurntableDecks,
  formatShortTrackLabel,
  getMultiTrackHue,
  projectBandHighwayNote,
  resolveBandDeckFocusBeat,
  resolveTrackBeatWindow,
  resolveTrackSlices,
} from "./multiTrackLayouts";

const CUSTOM_JUMP_FADE_MS = 1000;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function themeHighlightRgba(
  theme: VizThemeColors,
  alpha: number,
  fallback: string,
): string {
  if (!theme.beatHighlightRgb) {
    return fallback;
  }
  const { r, g, b } = theme.beatHighlightRgb;
  return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
}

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
 * Strokes edges for multi-song circular layouts, styling intra-track loops softly
 * and rendering cross-track jump bridges with bright two-track gradients.
 */
function drawMultiTrackSplitEdges(
  helpers: CustomVizRenderHelpers,
  maxDistance: number,
  intraAlpha = 0.2,
  crossAlpha = 0.68,
): void {
  const { baseCtx: ctx, data, positions, theme, visualPreferences } = helpers;
  const edges = data.edges;
  const step =
    edges.length > MAX_EDGES_BASE
      ? Math.ceil(edges.length / MAX_EDGES_BASE)
      : 1;
  const mode = visualPreferences.visualEffectMode;

  for (let i = 0; i < edges.length; i += step) {
    const edge = edges[i];
    if (edge.deleted) continue;
    const from = positions[edge.src.which];
    const to = positions[edge.dest.which];
    if (!from || !to) continue;

    const srcTrack = data.beats[edge.src.which]?.trackIndex ?? 0;
    const destTrack = data.beats[edge.dest.which]?.trackIndex ?? 0;
    const isCross = srcTrack !== destTrack;
    const alpha = isCross ? crossAlpha : intraAlpha;

    if (mode === "0") {
      if (isCross) {
        const hueA = getMultiTrackHue(srcTrack);
        const hueB = getMultiTrackHue(destTrack);
        if (typeof ctx.createLinearGradient === "function") {
          const grad = ctx.createLinearGradient(from.x, from.y, to.x, to.y);
          grad.addColorStop(0, `hsla(${hueA}, 92%, 64%, ${alpha.toFixed(3)})`);
          grad.addColorStop(1, `hsla(${hueB}, 92%, 64%, ${alpha.toFixed(3)})`);
          ctx.strokeStyle = grad;
        } else {
          ctx.strokeStyle = `hsla(${hueA}, 92%, 64%, ${alpha.toFixed(3)})`;
        }
        ctx.lineWidth = 1.45;
      } else {
        const hue = getMultiTrackHue(srcTrack);
        ctx.strokeStyle = `hsla(${hue}, 74%, 58%, ${alpha.toFixed(3)})`;
        ctx.lineWidth = 0.9;
      }
    } else if (mode === "1") {
      const hue = (edge.src.which / Math.max(1, positions.length)) * 360;
      ctx.strokeStyle = `hsla(${hue}, 100%, 65%, ${alpha.toFixed(3)})`;
      ctx.lineWidth = isCross ? 1.4 : 0.9;
    } else if (mode === "2") {
      const sim = maxDistance > 0 ? 1 - edge.distance / maxDistance : 1;
      ctx.strokeStyle = `hsla(${sim * 140}, 100%, 55%, ${alpha.toFixed(3)})`;
      ctx.lineWidth = isCross ? 1.4 : 0.9;
    } else if (mode === "3") {
      ctx.strokeStyle = helpers.resolveEngineBeatColor(
        edge.src.which,
        alpha,
        theme.edgeStroke,
      );
      ctx.lineWidth = isCross ? 1.4 : 0.9;
    } else {
      ctx.strokeStyle = helpers.resolvePitchBeatColor(
        edge.src.which,
        alpha,
        theme.edgeStroke,
      );
      ctx.lineWidth = isCross ? 1.4 : 0.9;
    }

    const geometry = helpers.getEdgeGeometry(edge);
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    if (geometry?.bend && geometry.control) {
      ctx.quadraticCurveTo(geometry.control[0], geometry.control[1], to.x, to.y);
    } else {
      ctx.lineTo(to.x, to.y);
    }
    ctx.stroke();
  }

  const highlightedAnchorEdgeId =
    data.userAnchorEdgeId ??
    (helpers.anchorHighlightEnabled ? data.anchorEdgeId : null);
  if (highlightedAnchorEdgeId !== null) {
    for (const edge of edges) {
      if (edge.deleted || edge.id !== highlightedAnchorEdgeId) continue;
      helpers.drawEdge(ctx, edge, ANCHOR_HIGHLIGHT_COLOR, 2);
      break;
    }
  }
}

/**
 * Draws track-colored beat markers around multi-song platters or chord arcs.
 */
function drawMultiTrackBeatDots(
  helpers: CustomVizRenderHelpers,
  maxDistance: number,
  radiusPx = 2.1,
): void {
  const { baseCtx: ctx, data, positions, center, theme, visualPreferences } = helpers;
  const mode = visualPreferences.visualEffectMode;
  const useSquare = visualPreferences.useSquareBeats;
  const canTransform =
    typeof ctx.translate === "function" &&
    typeof ctx.rotate === "function" &&
    typeof ctx.fillRect === "function";

  for (let i = 0; i < positions.length; i += 1) {
    const p = positions[i];
    if (!p) continue;
    const trackHue = getMultiTrackHue(data.beats[i]?.trackIndex ?? 0);
    let fill = `hsla(${trackHue}, 86%, 68%, 0.88)`;
    if (mode === "1") {
      fill = `hsl(${(i / Math.max(1, positions.length)) * 360}, 100%, 65%)`;
    } else if (mode === "2") {
      let bestDist = maxDistance;
      for (const e of data.beats[i]?.neighbors ?? []) {
        if (!e.deleted && e.distance < bestDist) {
          bestDist = e.distance;
        }
      }
      const sim = maxDistance > 0 ? 1 - bestDist / maxDistance : 1;
      fill = `hsla(${sim * 140}, 100%, 65%, 0.85)`;
    } else if (mode === "3") {
      fill = helpers.resolveEngineBeatColor(i, 1, theme.beatFill);
    } else if (mode === "4") {
      fill = helpers.resolvePitchBeatColor(i, 1, theme.beatFill);
    }

    ctx.fillStyle = fill;
    if (useSquare && canTransform) {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(Math.atan2(p.y - center.y, p.x - center.x));
      ctx.fillRect(-radiusPx, -radiusPx, radiusPx * 2, radiusPx * 2);
      ctx.restore();
    } else if (useSquare && typeof ctx.fillRect === "function") {
      ctx.fillRect(p.x - radiusPx, p.y - radiusPx, radiusPx * 2, radiusPx * 2);
    } else {
      ctx.beginPath();
      ctx.arc(p.x, p.y, radiusPx, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

// ============================================================================
// DJ Turntables Renderers
// ============================================================================

/**
 * Draws DJ platter bases (vinyl groove rings, center discs, song metadata, tonearms),
 * intra-deck loops, cross-deck jump bridges, and platter rim beats.
 */
export function drawMultiTurntablesBase(helpers: CustomVizRenderHelpers): void {
  const { baseCtx: ctx, size, data } = helpers;
  const decks = computeTurntableDecks(
    data.beats,
    data.tracks,
    size.width,
    size.height,
  );
  if (decks.length === 0) {
    return;
  }

  ctx.save();
  for (const deck of decks) {
    const { cx, cy, radius, hue } = deck;

    // 1. Clean dark platter disc with subtle concentric rings.
    ctx.fillStyle = "rgba(8, 12, 20, 0.72)";
    ctx.strokeStyle = `hsla(${hue}, 82%, 62%, 0.42)`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.lineWidth = 1;
    for (const frac of [0.78, 0.64, 0.5, 0.36]) {
      ctx.strokeStyle = `hsla(${hue}, 70%, 60%, 0.14)`;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * frac, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 2. Simple center label circle & spindle dot.
    const labelR = Math.max(12, radius * 0.25);
    if (typeof ctx.createRadialGradient === "function") {
      const grad = ctx.createRadialGradient(cx, cy, labelR * 0.1, cx, cy, labelR);
      grad.addColorStop(0, `hsla(${hue}, 92%, 68%, 0.92)`);
      grad.addColorStop(1, `hsla(${hue}, 78%, 42%, 0.85)`);
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = `hsla(${hue}, 84%, 55%, 0.88)`;
    }
    ctx.beginPath();
    ctx.arc(cx, cy, labelR, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "rgba(12, 16, 24, 0.95)";
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(2.5, labelR * 0.16), 0, Math.PI * 2);
    ctx.fill();

    if (typeof ctx.fillText === "function") {
      ctx.font = "700 11px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillStyle = `hsla(${hue}, 92%, 82%, 0.94)`;
      const bpmSuffix =
        typeof deck.tempo === "number" && Number.isFinite(deck.tempo)
          ? ` · ${Math.round(deck.tempo)} BPM`
          : "";
      ctx.fillText(`${deck.title}${bpmSuffix}`, cx, cy - radius - 8);
    }
  }
  ctx.restore();

  const maxDist = getMaxEdgeDistance(data.edges);
  drawMultiTrackSplitEdges(helpers, maxDist, 0.2, 0.68);
  drawMultiTrackBeatDots(helpers, maxDist, 2.2);
}

/**
 * Highlights the active DJ deck platter, stylus wake arc, and platter needle point.
 */
export function drawMultiTurntablesOverlay(
  helpers: CustomVizRenderHelpers,
  beatIndex: number,
  cursorColor: string,
): void {
  if (beatIndex < 0) return;
  const { overlayCtx: ctx, size, data, positions } = helpers;
  const pos = positions[beatIndex];
  if (!pos) return;
  const decks = computeTurntableDecks(
    data.beats,
    data.tracks,
    size.width,
    size.height,
  );
  const activeTrack = data.beats[beatIndex]?.trackIndex ?? 0;
  const activeDeck = decks.find((d) => d.trackIndex === activeTrack) ?? decks[0];
  if (!activeDeck) return;

  const angle = Math.atan2(pos.y - activeDeck.cy, pos.x - activeDeck.cx);
  const rimR = activeDeck.radius * 0.88;

  ctx.save();
  // Active platter outer halo ring.
  ctx.strokeStyle = `hsla(${activeDeck.hue}, 95%, 70%, 0.45)`;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(activeDeck.cx, activeDeck.cy, activeDeck.radius + 3, 0, Math.PI * 2);
  ctx.stroke();

  // Glowing rim wake arc leading into the current beat.
  ctx.strokeStyle = cursorColor;
  ctx.lineWidth = 3.2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(activeDeck.cx, activeDeck.cy, rimR, angle - 0.55, angle);
  ctx.stroke();
  ctx.restore();
}

// ============================================================================
// Circos Chord Wheel Renderers
// ============================================================================

/**
 * Draws outer per-song arc ribbons, song labels, interior cross-song chords,
 * and rim beat markers for the multi-song Chord Wheel.
 */
export function drawMultiChordBase(helpers: CustomVizRenderHelpers): void {
  const { baseCtx: ctx, size, data } = helpers;
  const arcs = computeChordWheelArcs(
    data.beats,
    data.tracks,
    size.width,
    size.height,
  );
  if (arcs.length === 0) return;

  ctx.save();
  for (const arc of arcs) {
    const ribbonR = arc.radius + 11;
    ctx.strokeStyle = `hsla(${arc.hue}, 88%, 62%, 0.78)`;
    ctx.lineWidth = 8;
    ctx.lineCap = "butt";
    ctx.beginPath();
    ctx.arc(arc.cx, arc.cy, ribbonR, arc.startAngle, arc.endAngle);
    ctx.stroke();

    if (typeof ctx.fillText === "function") {
      const midAngle = (arc.startAngle + arc.endAngle) * 0.5;
      const labelR = ribbonR + 14;
      const lx = arc.cx + Math.cos(midAngle) * labelR;
      const ly = arc.cy + Math.sin(midAngle) * labelR;
      ctx.font = "700 10px system-ui, sans-serif";
      ctx.textAlign =
        Math.cos(midAngle) > 0.25
          ? "left"
          : Math.cos(midAngle) < -0.25
            ? "right"
            : "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = `hsla(${arc.hue}, 92%, 80%, 0.92)`;
      const bpmSuffix =
        typeof arc.tempo === "number" && Number.isFinite(arc.tempo)
          ? ` (${Math.round(arc.tempo)})`
          : "";
      ctx.fillText(`${arc.title}${bpmSuffix}`, lx, ly);
    }
  }
  ctx.restore();

  const maxDist = getMaxEdgeDistance(data.edges);
  drawMultiTrackSplitEdges(helpers, maxDist, 0.16, 0.66);
  drawMultiTrackBeatDots(helpers, maxDist, 2.0);
}

/**
 * Highlights the active song arc slice and current beat radial tick on Chord Wheel.
 */
export function drawMultiChordOverlay(
  helpers: CustomVizRenderHelpers,
  beatIndex: number,
  cursorColor: string,
): void {
  if (beatIndex < 0) return;
  const { overlayCtx: ctx, size, data, positions } = helpers;
  const pos = positions[beatIndex];
  if (!pos) return;
  const arcs = computeChordWheelArcs(
    data.beats,
    data.tracks,
    size.width,
    size.height,
  );
  const activeTrack = data.beats[beatIndex]?.trackIndex ?? 0;
  const activeArc = arcs.find((a) => a.trackIndex === activeTrack) ?? arcs[0];
  if (!activeArc) return;

  const angle = Math.atan2(pos.y - activeArc.cy, pos.x - activeArc.cx);
  ctx.save();
  ctx.strokeStyle = `hsla(${activeArc.hue}, 100%, 72%, 0.9)`;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(
    activeArc.cx,
    activeArc.cy,
    activeArc.radius + 17,
    activeArc.startAngle,
    activeArc.endAngle,
  );
  ctx.stroke();

  ctx.strokeStyle = cursorColor;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(
    activeArc.cx + Math.cos(angle) * (activeArc.radius - 8),
    activeArc.cy + Math.sin(angle) * (activeArc.radius - 8),
  );
  ctx.lineTo(
    activeArc.cx + Math.cos(angle) * (activeArc.radius + 18),
    activeArc.cy + Math.sin(angle) * (activeArc.radius + 18),
  );
  ctx.stroke();
  ctx.restore();
}

// ============================================================================
// Multi-Song Highway Renderers
// ============================================================================

/**
 * Draws the shared 6-lane Rhythm Highway perspective deck base layer.
 */
export function drawMultiHighwayBase(helpers: CustomVizRenderHelpers): void {
  drawHighwayBase(helpers);
}

/**
 * Draws the multi-song Rhythm Highway overlay: restricts scrolling notes strictly to
 * the active song's slice, tints side rails by track hue, labels cross-song branch
 * forks (`T2 #45`), and draws a track pill switcher bar above the horizon.
 */
export function drawMultiHighwayOverlay(
  helpers: CustomVizRenderHelpers,
  currentIndex: number,
  cursorColor: string,
  hoveredBeat: number | null,
  focusBeatOverride?: number,
): void {
  const { overlayCtx: ctx, size, data, theme, visualPreferences } = helpers;
  const count = data.beats.length;
  if (count === 0) return;

  const bounds = getHighwayBounds(size.width, size.height);
  if (bounds.bottomY <= bounds.topY) return;

  const focusBeat =
    typeof focusBeatOverride === "number" && Number.isFinite(focusBeatOverride)
      ? focusBeatOverride
      : currentIndex >= 0
        ? currentIndex
        : 0;
  const window = resolveTrackBeatWindow(
    data.beats,
    data.tracks,
    currentIndex >= 0 ? currentIndex : 0,
    focusBeat,
  );
  if (!window) return;

  const { startBeat, endBeat, slice, trackIndex } = window;
  const activeHue = getMultiTrackHue(trackIndex);
  const slices = resolveTrackSlices(data.beats, data.tracks);
  const sliceByTrack = new Map(slices.map((s) => [s.trackIndex, s]));
  const layout = computeHighwayLayout(data.beats);
  const maxDistance = getMaxEdgeDistance(data.edges);
  const effectMode = visualPreferences.visualEffectMode;
  const now = helpers.now ?? Date.now();
  const maxDepth =
    1 + (bounds.bottomY - bounds.hitY) / Math.max(1, bounds.hitY - bounds.topY);
  const edgeFade = (depth: number): number => {
    if (depth < 0.08) return Math.max(0, depth / 0.08);
    if (depth > 1) {
      return Math.max(0, 1 - (depth - 1) / Math.max(0.05, maxDepth - 1));
    }
    return 1;
  };

  ctx.save();

  // Active-song tinted rail overlay & top song pill.
  const topLeft = bounds.cx - bounds.topHalfW;
  const topRight = bounds.cx + bounds.topHalfW;
  const botLeft = bounds.cx - bounds.bottomHalfW;
  const botRight = bounds.cx + bounds.bottomHalfW;
  ctx.strokeStyle = `hsla(${activeHue}, 92%, 66%, 0.78)`;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(topLeft, bounds.topY);
  ctx.lineTo(botLeft, bounds.bottomY);
  ctx.moveTo(topRight, bounds.topY);
  ctx.lineTo(botRight, bounds.bottomY);
  ctx.stroke();

  if (typeof ctx.fillText === "function" && slices.length > 0) {
    const labelParts = [
      `T${trackIndex + 1}: ${formatShortTrackLabel(slice)}`,
    ];
    if (typeof slice.tempo === "number" && Number.isFinite(slice.tempo)) {
      labelParts.push(`${Math.round(slice.tempo)} BPM`);
    }
    ctx.font = "700 11px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillStyle = `hsla(${activeHue}, 94%, 76%, 0.95)`;
    ctx.fillText(labelParts.join(" · "), bounds.cx, bounds.topY - 8);
  }

  // 1. Scrolling downbeat fret lines for the active track window.
  for (let i = endBeat; i >= startBeat; i -= 1) {
    if (layout.isDownbeat[i] !== 1) continue;
    const p = projectHighwayNote(i - focusBeat, 0, bounds);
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

  // 2. Shoulder badges for same-song and cross-song branch edges.
  for (let i = endBeat; i >= startBeat; i -= 1) {
    const neighbors = data.beats[i]?.neighbors;
    if (!neighbors || neighbors.length === 0) continue;
    const p = projectHighwayNote(i - focusBeat, 0, bounds);
    if (!p.visible) continue;
    const fade = edgeFade(p.depth);
    if (fade <= 0) continue;
    const hitHalfW =
      bounds.topHalfW + 0.84 * (bounds.bottomHalfW - bounds.topHalfW);
    const halfW = bounds.topHalfW + p.depth * (hitHalfW - bounds.topHalfW);

    let crossEdge: Edge | null = null;
    let firstValidEdge: Edge | null = null;
    for (const edge of neighbors) {
      if (edge.deleted) continue;
      if (!firstValidEdge) firstValidEdge = edge;
      if ((edge.dest.trackIndex ?? 0) !== trackIndex) {
        crossEdge = edge;
        break;
      }
    }
    const edgeToDraw = crossEdge ?? firstValidEdge;
    if (!edgeToDraw) continue;

    const destTrack = edgeToDraw.dest.trackIndex ?? 0;
    const isCross = destTrack !== trackIndex;
    const forward = isCross ? destTrack > trackIndex : edgeToDraw.dest.which >= i;
    const dir = forward ? 1 : -1;
    const sideX = bounds.cx + dir * (halfW + 6);
    const sizePx = Math.max(3, 5 * p.scale);

    if (isCross) {
      const destHue = getMultiTrackHue(destTrack);
      ctx.fillStyle = `hsla(${destHue}, 92%, 62%, ${(0.88 * fade).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(sideX + dir * 4, p.y, Math.max(3, 4.2 * p.scale), 0, Math.PI * 2);
      ctx.fill();
      if (typeof ctx.fillText === "function" && p.depth > 0.35) {
        ctx.font = "700 9px system-ui, sans-serif";
        ctx.textAlign = forward ? "left" : "right";
        ctx.textBaseline = "middle";
        ctx.fillStyle = `hsla(${destHue}, 96%, 78%, ${(0.92 * fade).toFixed(3)})`;
        ctx.fillText(`T${destTrack + 1}`, sideX + dir * 10, p.y);
      }
    } else {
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
    }
  }

  // 3. Predicted upcoming branch forks (color-coded by destination track when crossing songs).
  const predicted = helpers.predictedJumps ?? [];
  for (let rank = predicted.length - 1; rank >= 0; rank -= 1) {
    const jump = predicted[rank];
    if (jump.fromIndex < slice.startBeatIndex || jump.fromIndex > endBeat) {
      continue;
    }
    const delta = jump.fromIndex - focusBeat;
    if (delta < -HIGHWAY_BEHIND_BEATS || delta > HIGHWAY_AHEAD_BEATS) continue;
    const lane = layout.lanes[jump.fromIndex] ?? 0;
    const p = projectHighwayNote(delta, lane, bounds);
    if (!p.visible) continue;
    const fade = edgeFade(p.depth);
    if (fade <= 0) continue;

    const destTrack = data.beats[jump.toIndex]?.trackIndex ?? 0;
    const isCross = destTrack !== trackIndex;
    const hue = isCross ? getMultiTrackHue(destTrack) : activeHue;
    const forward = isCross ? destTrack > trackIndex : jump.toIndex >= jump.fromIndex;
    const dir = forward ? 1 : -1;
    const hitHalfW =
      bounds.topHalfW + 0.84 * (bounds.bottomHalfW - bounds.topHalfW);
    const halfW = bounds.topHalfW + p.depth * (hitHalfW - bounds.topHalfW);
    const edgeX = bounds.cx + dir * (halfW + 34 * p.scale + 18);
    const endY = Math.max(bounds.topY, p.y - 26 * p.scale);

    ctx.strokeStyle = `hsla(${hue}, 96%, 62%, ${(0.3 * fade).toFixed(3)})`;
    ctx.lineWidth = Math.max(4, 7 * p.scale);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.quadraticCurveTo(bounds.cx + dir * (halfW + 10), p.y, edgeX, endY);
    ctx.stroke();

    ctx.strokeStyle = `hsla(${hue}, 100%, 74%, ${(0.95 * fade).toFixed(3)})`;
    ctx.lineWidth = Math.max(1.8, 2.8 * p.scale);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.quadraticCurveTo(bounds.cx + dir * (halfW + 10), p.y, edgeX, endY);
    ctx.stroke();

    if (typeof ctx.fillText === "function") {
      const destSlice = sliceByTrack.get(destTrack);
      const localBeatNum =
        (data.beats[jump.toIndex]?.localWhich ??
          (destSlice ? jump.toIndex - destSlice.startBeatIndex : jump.toIndex)) + 1;
      const prefix = isCross ? `T${destTrack + 1} ` : "";
      const label = `${forward ? "↷" : "↶"} ${prefix}#${localBeatNum}`;
      ctx.font = "700 10px system-ui, sans-serif";
      ctx.textAlign = forward ? "left" : "right";
      ctx.textBaseline = "middle";
      ctx.fillStyle = `hsla(${hue}, 100%, 80%, ${(0.95 * fade).toFixed(3)})`;
      ctx.fillText(label, edgeX + dir * 4, endY);
    }
  }

  // 4. Approaching note gems for the active track.
  for (let i = endBeat; i >= startBeat; i -= 1) {
    const delta = i - focusBeat;
    const lane = layout.lanes[i] ?? 0;
    const p = projectHighwayNote(delta, lane, bounds);
    if (!p.visible) continue;
    const fade = edgeFade(p.depth);
    if (fade <= 0) continue;

    const laneHue = HIGHWAY_LANE_HUES[lane];
    const energy = layout.energy[i] ?? 0.5;
    const baseGemAlpha =
      Math.max(0.35, Math.min(0.96, 0.35 + p.depth * 0.6)) * fade;
    let fill = `hsla(${laneHue}, 90%, 62%, ${baseGemAlpha.toFixed(3)})`;
    if (effectMode === "1") {
      fill = `hsla(${(i / Math.max(1, count)) * 360}, 100%, 65%, ${(0.9 * fade).toFixed(3)})`;
    } else if (effectMode === "2") {
      let bestDist = maxDistance;
      for (const e of data.beats[i]?.neighbors ?? []) {
        if (!e.deleted && e.distance < bestDist) bestDist = e.distance;
      }
      const sim = maxDistance > 0 ? 1 - bestDist / maxDistance : 1;
      fill = `hsla(${sim * 140}, 100%, 60%, ${(0.9 * fade).toFixed(3)})`;
    } else if (effectMode === "3") {
      fill = helpers.resolveEngineBeatColor(i, 0.92 * fade, fill);
    } else if (effectMode === "4") {
      fill = helpers.resolvePitchBeatColor(i, 0.92 * fade, fill);
    }

    const gemW = Math.max(
      5,
      Math.min(p.laneWidth * 0.66, (13 + energy * 6) * p.scale),
    );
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
          : `hsla(${activeHue}, 92%, 78%, ${(0.8 * fade).toFixed(3)})`;
      ctx.lineWidth = isHit ? 2 : 1.2;
      if (isHovered) ctx.globalAlpha = fade;
      ctx.stroke();
      if (isHovered) ctx.globalAlpha = 1;
    }
  }

  // 5. Hit-bar receptor pulse & beam flare.
  if (currentIndex >= 0 && currentIndex < count) {
    const activeLane = layout.lanes[currentIndex] ?? 0;
    const hitPt = projectHighwayNote(0, activeLane, bounds);
    const padRx = Math.max(9, hitPt.laneWidth * 0.4);
    const padRy = Math.max(5, padRx * 0.45);
    const beatProgress = clamp(focusBeat - currentIndex, 0, 1);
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

    if (typeof ctx.createLinearGradient === "function") {
      const beamH = 22 + 28 * hitPulse;
      const beam = ctx.createLinearGradient(0, bounds.hitY - beamH, 0, bounds.hitY);
      beam.addColorStop(0, "rgba(255, 255, 255, 0)");
      beam.addColorStop(
        1,
        `hsla(${activeHue}, 94%, 68%, ${(0.18 + 0.34 * hitPulse).toFixed(3)})`,
      );
      ctx.fillStyle = beam;
      ctx.fillRect(hitPt.x - padRx * 0.5, bounds.hitY - beamH, padRx, beamH);
    }
  }

  // 6. Jump-warp portal streak on branch jumps (wider glowing flash across songs).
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
      const arcY = bounds.hitY - 42 * alpha;
      const fromTrack = data.beats[jump.from]?.trackIndex ?? 0;
      const toTrack = data.beats[jump.to]?.trackIndex ?? 0;
      const crossJump = fromTrack !== toTrack;
      ctx.strokeStyle = crossJump
        ? `hsla(${getMultiTrackHue(toTrack)}, 100%, 72%, ${(alpha * 0.95).toFixed(3)})`
        : helpers.resolveBeatHighlightColor(alpha * 0.9);
      ctx.lineWidth = crossJump ? 3.4 : 2.6;
      ctx.beginPath();
      ctx.moveTo(fromPt.x, bounds.hitY);
      ctx.quadraticCurveTo(midX, arcY, toPt.x, bounds.hitY);
      ctx.stroke();
    }
  }

  ctx.restore();
}

// ============================================================================
// Rock Band-Style Multi-Highway Renderers
// ============================================================================

/**
 * Draws side-by-side angled perspective highway decks (one per track),
 * with converging lane lines, hit-bar receptors, and track headers.
 */
export function drawMultiBandHighwayBase(helpers: CustomVizRenderHelpers): void {
  const { baseCtx: ctx, size, data, theme } = helpers;
  const decks = computeMultiBandHighwayDecks(
    data.beats,
    data.tracks,
    size.width,
    size.height,
  );
  if (decks.length === 0) {
    return;
  }

  ctx.save();
  for (const deck of decks) {
    const topLeft = deck.topCx - deck.topHalfW;
    const topRight = deck.topCx + deck.topHalfW;
    const botLeft = deck.botCx - deck.bottomHalfW;
    const botRight = deck.botCx + deck.bottomHalfW;

    // 1. Perspective highway deck surface.
    ctx.beginPath();
    ctx.moveTo(topLeft, deck.topY);
    ctx.lineTo(topRight, deck.topY);
    ctx.lineTo(botRight, deck.bottomY);
    ctx.lineTo(botLeft, deck.bottomY);
    if (typeof ctx.closePath === "function") {
      ctx.closePath();
    } else {
      ctx.lineTo(topLeft, deck.topY);
    }

    if (typeof ctx.createLinearGradient === "function") {
      const grad = ctx.createLinearGradient(0, deck.topY, 0, deck.bottomY);
      grad.addColorStop(0, `hsla(${deck.hue}, 60%, 10%, 0.42)`);
      grad.addColorStop(1, `hsla(${deck.hue}, 55%, 16%, 0.8)`);
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = "rgba(10, 14, 22, 0.72)";
    }
    ctx.fill();

    // 2. Top horizon line & converging internal 6-lane dividers.
    ctx.strokeStyle = `hsla(${deck.hue}, 82%, 62%, 0.28)`;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(topLeft - 4, deck.topY);
    ctx.lineTo(topRight + 4, deck.topY);
    ctx.stroke();

    ctx.strokeStyle = themeHighlightRgba(theme, 0.16, "rgba(255, 255, 255, 0.16)");
    ctx.lineWidth = 1;
    for (let l = 1; l < HIGHWAY_LANE_COUNT; l += 1) {
      const frac = l / HIGHWAY_LANE_COUNT;
      const tx = topLeft + frac * deck.topHalfW * 2;
      const bx = botLeft + frac * deck.bottomHalfW * 2;
      ctx.beginPath();
      ctx.moveTo(tx, deck.topY);
      ctx.lineTo(bx, deck.bottomY);
      ctx.stroke();
    }

    // 3. Track-tinted side rails.
    ctx.strokeStyle = `hsla(${deck.hue}, 86%, 62%, 0.56)`;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(topLeft, deck.topY);
    ctx.lineTo(botLeft, deck.bottomY);
    ctx.moveTo(topRight, deck.topY);
    ctx.lineTo(botRight, deck.bottomY);
    ctx.stroke();

    // 4. Hit-bar line and 6 receptor pads.
    const hitNorm =
      (deck.hitY - deck.topY) / Math.max(1, deck.bottomY - deck.topY);
    const hitCx = deck.topCx + hitNorm * (deck.botCx - deck.topCx);
    const hitHalfW =
      deck.topHalfW + hitNorm * (deck.bottomHalfW - deck.topHalfW);
    const hitLeft = hitCx - hitHalfW;
    const hitRight = hitCx + hitHalfW;

    ctx.strokeStyle = themeHighlightRgba(theme, 0.45, "rgba(255, 255, 255, 0.45)");
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(hitLeft, deck.hitY);
    ctx.lineTo(hitRight, deck.hitY);
    ctx.stroke();

    const laneW = (hitHalfW * 2) / HIGHWAY_LANE_COUNT;
    for (let l = 0; l < HIGHWAY_LANE_COUNT; l += 1) {
      const px = hitLeft + (l + 0.5) * laneW;
      const laneHue = HIGHWAY_LANE_HUES[l];
      const padRx = Math.max(4, laneW * 0.34);
      const padRy = Math.max(2.5, padRx * 0.42);
      ctx.strokeStyle = `hsla(${laneHue}, 88%, 64%, 0.55)`;
      ctx.fillStyle = `hsla(${laneHue}, 82%, 44%, 0.16)`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      if (typeof ctx.ellipse === "function") {
        ctx.ellipse(px, deck.hitY, padRx, padRy, 0, 0, Math.PI * 2);
      } else {
        ctx.arc(px, deck.hitY, padRx * 0.7, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.stroke();
    }

    // 5. Compact track label above horizon.
    if (typeof ctx.fillText === "function") {
      ctx.font = "700 10px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillStyle = `hsla(${deck.hue}, 90%, 76%, 0.88)`;
      const bpmSuffix =
        typeof deck.tempo === "number" && Number.isFinite(deck.tempo)
          ? ` · ${Math.round(deck.tempo)}`
          : "";
      ctx.fillText(
        `T${deck.trackIndex + 1}: ${deck.title}${bpmSuffix}`,
        deck.topCx,
        deck.topY - 7,
        Math.max(96, deck.bottomHalfW * 2),
      );
    }
  }
  ctx.restore();
}

/**
 * Draws synchronized scrolling notes across all side-by-side Rock Band decks,
 * active hit-bar receptor pulse, glowing cross-deck predicted jump bridges, and
 * cross-deck jump warp streaks.
 */
export function drawMultiBandHighwayOverlay(
  helpers: CustomVizRenderHelpers,
  currentIndex: number,
  cursorColor: string,
  hoveredBeat: number | null,
  focusBeatOverride?: number,
): void {
  const { overlayCtx: ctx, size, data, visualPreferences } = helpers;
  const count = data.beats.length;
  if (count === 0) return;

  const decks = computeMultiBandHighwayDecks(
    data.beats,
    data.tracks,
    size.width,
    size.height,
  );
  if (decks.length === 0) return;

  const focusBeat =
    typeof focusBeatOverride === "number" && Number.isFinite(focusBeatOverride)
      ? focusBeatOverride
      : currentIndex >= 0
        ? currentIndex
        : 0;
  const activeWindow = resolveTrackBeatWindow(
    data.beats,
    data.tracks,
    currentIndex >= 0 ? currentIndex : 0,
    focusBeat,
  );
  if (!activeWindow) return;

  const layout = computeHighwayLayout(data.beats);
  const maxDistance = getMaxEdgeDistance(data.edges);
  const effectMode = visualPreferences.visualEffectMode;
  const now = helpers.now ?? Date.now();
  const deckFocusMap = new Map<number, number>();
  const deckByTrack = new Map<number, (typeof decks)[number]>();

  for (const deck of decks) {
    deckByTrack.set(deck.trackIndex, deck);
    deckFocusMap.set(
      deck.trackIndex,
      resolveBandDeckFocusBeat(
        deck,
        activeWindow.trackIndex,
        focusBeat,
        activeWindow.slice,
        data.beats,
        helpers.predictedJumps,
      ),
    );
  }

  ctx.save();

  for (const deck of decks) {
    const isActiveDeck = deck.trackIndex === activeWindow.trackIndex;
    const deckAlpha = isActiveDeck ? 1 : 0.54;
    const deckFocus = deckFocusMap.get(deck.trackIndex) ?? deck.startBeatIndex;
    const deckEnd = Math.min(
      count - 1,
      deck.startBeatIndex + Math.max(0, deck.beatCount - 1),
    );
    const startBeat = Math.max(
      deck.startBeatIndex,
      Math.floor(deckFocus) - HIGHWAY_BEHIND_BEATS,
    );
    const endBeat = Math.min(
      deckEnd,
      Math.ceil(deckFocus) + HIGHWAY_AHEAD_BEATS,
    );
    const maxDepth =
      1 + (deck.bottomY - deck.hitY) / Math.max(1, deck.hitY - deck.topY);
    const edgeFade = (depth: number): number => {
      if (depth < 0.08) return Math.max(0, depth / 0.08);
      if (depth > 1) {
        return Math.max(0, 1 - (depth - 1) / Math.max(0.05, maxDepth - 1));
      }
      return 1;
    };

    const topLeft = deck.topCx - deck.topHalfW;
    const topRight = deck.topCx + deck.topHalfW;
    const botLeft = deck.botCx - deck.bottomHalfW;
    const botRight = deck.botCx + deck.bottomHalfW;

    if (isActiveDeck) {
      ctx.strokeStyle = `hsla(${deck.hue}, 96%, 70%, 0.9)`;
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      ctx.moveTo(topLeft, deck.topY);
      ctx.lineTo(botLeft, deck.bottomY);
      ctx.moveTo(topRight, deck.topY);
      ctx.lineTo(botRight, deck.bottomY);
      ctx.stroke();
    }

    // 1. Scrolling downbeat frets on this deck.
    for (let i = endBeat; i >= startBeat; i -= 1) {
      if (layout.isDownbeat[i] !== 1) continue;
      const p = projectBandHighwayNote(i - deckFocus, 0, deck);
      if (!p.visible) continue;
      const fade = edgeFade(p.depth) * deckAlpha;
      if (fade <= 0) continue;
      const yNorm =
        (p.y - deck.topY) / Math.max(1, deck.bottomY - deck.topY);
      const cx = deck.topCx + yNorm * (deck.botCx - deck.topCx);
      const halfW = deck.topHalfW + yNorm * (deck.bottomHalfW - deck.topHalfW);
      const alpha = Math.max(0.06, Math.min(0.4, 0.1 + p.depth * 0.28)) * fade;
      ctx.strokeStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
      ctx.lineWidth = Math.max(0.7, 1.3 * p.scale);
      ctx.beginPath();
      ctx.moveTo(cx - halfW, p.y);
      ctx.lineTo(cx + halfW, p.y);
      ctx.stroke();
    }

    // 2. Approaching note gems drawn back-to-front on this deck.
    for (let i = endBeat; i >= startBeat; i -= 1) {
      const delta = i - deckFocus;
      const lane = layout.lanes[i] ?? 0;
      const p = projectBandHighwayNote(delta, lane, deck);
      if (!p.visible) continue;
      const fade = edgeFade(p.depth) * deckAlpha;
      if (fade <= 0) continue;

      const laneHue = HIGHWAY_LANE_HUES[lane];
      const energy = layout.energy[i] ?? 0.5;
      const baseAlpha =
        Math.max(0.35, Math.min(0.96, 0.35 + p.depth * 0.6)) * fade;
      let fill = `hsla(${laneHue}, 90%, 62%, ${baseAlpha.toFixed(3)})`;
      if (effectMode === "1") {
        fill = `hsla(${(i / Math.max(1, count)) * 360}, 100%, 65%, ${(0.9 * fade).toFixed(3)})`;
      } else if (effectMode === "2") {
        let bestDist = maxDistance;
        for (const e of data.beats[i]?.neighbors ?? []) {
          if (!e.deleted && e.distance < bestDist) bestDist = e.distance;
        }
        const sim = maxDistance > 0 ? 1 - bestDist / maxDistance : 1;
        fill = `hsla(${sim * 140}, 100%, 60%, ${(0.9 * fade).toFixed(3)})`;
      } else if (effectMode === "3") {
        fill = helpers.resolveEngineBeatColor(i, 0.92 * fade, fill);
      } else if (effectMode === "4") {
        fill = helpers.resolvePitchBeatColor(i, 0.92 * fade, fill);
      }

      const gemW = Math.max(
        4,
        Math.min(p.laneWidth * 0.72, (11 + energy * 5) * p.scale),
      );
      const gemH = Math.max(2.6, gemW * 0.48);
      const isHit =
        isActiveDeck &&
        currentIndex >= 0 &&
        i === currentIndex &&
        Math.abs(delta) < 0.35;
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
            : `hsla(${deck.hue}, 92%, 78%, ${(0.78 * fade).toFixed(3)})`;
        ctx.lineWidth = isHit ? 2 : 1.1;
        if (isHovered) ctx.globalAlpha = fade;
        ctx.stroke();
        if (isHovered) ctx.globalAlpha = 1;
      }
    }

    // 3. Active hit-bar receptor flare & vertical pulse beam on the playing deck.
    if (isActiveDeck && currentIndex >= 0 && currentIndex < count) {
      const activeLane = layout.lanes[currentIndex] ?? 0;
      const hitPt = projectBandHighwayNote(0, activeLane, deck);
      const padRx = Math.max(6, hitPt.laneWidth * 0.42);
      const padRy = Math.max(3.5, padRx * 0.45);
      const beatProgress = clamp(deckFocus - currentIndex, 0, 1);
      const hitPulse = Math.pow(1 - beatProgress, 1.6);

      ctx.globalAlpha = 0.45 + 0.55 * hitPulse;
      ctx.strokeStyle = cursorColor;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      if (typeof ctx.ellipse === "function") {
        ctx.ellipse(hitPt.x, deck.hitY, padRx, padRy, 0, 0, Math.PI * 2);
      } else {
        ctx.arc(hitPt.x, deck.hitY, padRx * 0.8, 0, Math.PI * 2);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;

      if (typeof ctx.createLinearGradient === "function") {
        const beamH = 20 + 26 * hitPulse;
        const beam = ctx.createLinearGradient(0, deck.hitY - beamH, 0, deck.hitY);
        beam.addColorStop(0, "rgba(255, 255, 255, 0)");
        beam.addColorStop(
          1,
          `hsla(${deck.hue}, 94%, 68%, ${(0.18 + 0.34 * hitPulse).toFixed(3)})`,
        );
        ctx.fillStyle = beam;
        ctx.fillRect(hitPt.x - padRx * 0.5, deck.hitY - beamH, padRx, beamH);
      }
    }
  }

  // 4. Cross-deck predicted jump bridges arcing between parallel highways.
  const predicted = helpers.predictedJumps ?? [];
  for (let rank = predicted.length - 1; rank >= 0; rank -= 1) {
    const jump = predicted[rank];
    const fromTrack = data.beats[jump.fromIndex]?.trackIndex ?? 0;
    const toTrack = data.beats[jump.toIndex]?.trackIndex ?? 0;
    if (fromTrack === toTrack) continue;
    const fromDeck = deckByTrack.get(fromTrack);
    const toDeck = deckByTrack.get(toTrack);
    if (!fromDeck || !toDeck) continue;

    const fromFocus = deckFocusMap.get(fromTrack) ?? fromDeck.startBeatIndex;
    const toFocus = deckFocusMap.get(toTrack) ?? toDeck.startBeatIndex;
    const fromPt = projectBandHighwayNote(
      jump.fromIndex - fromFocus,
      layout.lanes[jump.fromIndex] ?? 0,
      fromDeck,
    );
    const toPt = projectBandHighwayNote(
      jump.toIndex - toFocus,
      layout.lanes[jump.toIndex] ?? 0,
      toDeck,
    );
    if (!fromPt.visible || !toPt.visible) continue;

    const midX = (fromPt.x + toPt.x) * 0.5;
    const midY = Math.min(fromPt.y, toPt.y) - 26;
    ctx.strokeStyle = `hsla(${toDeck.hue}, 96%, 64%, 0.3)`;
    ctx.lineWidth = 5;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(fromPt.x, fromPt.y);
    ctx.quadraticCurveTo(midX, midY, toPt.x, toPt.y);
    ctx.stroke();

    ctx.strokeStyle = `hsla(${toDeck.hue}, 100%, 76%, 0.92)`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(fromPt.x, fromPt.y);
    ctx.quadraticCurveTo(midX, midY, toPt.x, toPt.y);
    ctx.stroke();
  }

  // 5. Live jump-warp streak across hit bars when a branch fires.
  const jump = helpers.jumpLine;
  if (jump) {
    const age = now - jump.at;
    if (age >= 0 && age < CUSTOM_JUMP_FADE_MS) {
      const alpha = 1 - age / CUSTOM_JUMP_FADE_MS;
      const fromTrack = data.beats[jump.from]?.trackIndex ?? 0;
      const toTrack = data.beats[jump.to]?.trackIndex ?? 0;
      const fromDeck = deckByTrack.get(fromTrack) ?? decks[0];
      const toDeck = deckByTrack.get(toTrack) ?? fromDeck;
      const fromPt = projectBandHighwayNote(
        0,
        layout.lanes[jump.from] ?? 0,
        fromDeck,
      );
      const toPt = projectBandHighwayNote(
        0,
        layout.lanes[jump.to] ?? 0,
        toDeck,
      );
      const midX = (fromPt.x + toPt.x) * 0.5;
      const arcY = Math.min(fromDeck.hitY, toDeck.hitY) - 48 * alpha;
      ctx.strokeStyle =
        fromTrack !== toTrack
          ? `hsla(${toDeck.hue}, 100%, 74%, ${(alpha * 0.95).toFixed(3)})`
          : helpers.resolveBeatHighlightColor(alpha * 0.9);
      ctx.lineWidth = fromTrack !== toTrack ? 3.4 : 2.4;
      ctx.beginPath();
      ctx.moveTo(fromPt.x, fromDeck.hitY);
      ctx.quadraticCurveTo(midX, arcY, toPt.x, toDeck.hitY);
      ctx.stroke();
    }
  }

  ctx.restore();
}
