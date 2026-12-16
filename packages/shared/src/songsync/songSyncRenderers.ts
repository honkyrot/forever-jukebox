import {
  HIGHWAY_AHEAD_BEATS,
  HIGHWAY_BEHIND_BEATS,
  HIGHWAY_LANE_COUNT,
  HIGHWAY_LANE_HUES,
  type HighwayLayout,
  type HorizonProfile,
  computeHighwayLayout,
  computeHorizonProfile,
} from "../viz/dataDrivenLayouts";
import type {
  SongSyncActiveCursors,
  SongSyncVizTrack,
} from "./SongSyncViz";

export interface SongSyncRenderState {
  tracks: readonly SongSyncVizTrack[];
  masterTrackIndex: number;
  alignedMaps: ReadonlyArray<ReadonlyArray<number | null>>;
  activeCursors: SongSyncActiveCursors | null;
  width: number;
  height: number;
  maxDuration: number;
  focusMasterBeat: number;
  highwayLayouts: ReadonlyArray<HighwayLayout>;
  horizonProfiles: ReadonlyArray<HorizonProfile>;
}

export interface SongSyncDeckGeometry {
  trackIndex: number;
  topCx: number;
  botCx: number;
  topY: number;
  hitY: number;
  bottomY: number;
  topHalfW: number;
  bottomHalfW: number;
}

interface SyncRingGeometry {
  trackIndex: number;
  cx: number;
  cy: number;
  radius: number;
}

interface WarpPlotBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  maxAbsOffset: number;
}

interface HorizonBandGeometry {
  trackIndex: number;
  startX: number;
  endX: number;
  spanX: number;
  baseY: number;
  ridgeH: number;
  reflectH: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function isTrackDimmed(track: SongSyncVizTrack, anySolo: boolean): boolean {
  return track.muted || (anySolo && !track.solo);
}

function formatDurationLabel(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function formatSignedOffset(seconds: number): string {
  const rounded = Math.abs(seconds) < 0.05 ? 0 : seconds;
  const sign = rounded >= 0 ? "+" : "-";
  return `${sign}${Math.abs(rounded).toFixed(1)}s`;
}

function formatTrackBadge(track: SongSyncVizTrack, idx: number, includeDuration = true): string {
  const parts: string[] = [track.title || `Track ${idx + 1}`];
  if (typeof track.tempo === "number" && Number.isFinite(track.tempo)) {
    parts.push(`${Math.round(track.tempo)} BPM`);
  }
  if (includeDuration) {
    parts.push(formatDurationLabel(track.duration));
  }
  if (track.isMaster) {
    parts.push("Master");
  }
  if (track.muted) {
    parts.push("Muted");
  } else if (track.solo) {
    parts.push("Solo");
  }
  return parts.join(" · ");
}

/**
 * Converts a CSS `#RRGGBB` hex string into an `rgba(r, g, b, alpha)` color string,
 * falling back cleanly if another color syntax is supplied.
 */
function hexToRgba(color: string, alpha: number): string {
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
  return color;
}

/**
 * Computes and caches Highway and Horizon profiles for every track in `tracks`.
 */
export function buildSongSyncRenderCaches(tracks: readonly SongSyncVizTrack[]): {
  highwayLayouts: HighwayLayout[];
  horizonProfiles: HorizonProfile[];
} {
  const highwayLayouts = tracks.map((track) => computeHighwayLayout(track.beats));
  const horizonProfiles = tracks.map((track) => computeHorizonProfile(track.beats));
  return { highwayLayouts, horizonProfiles };
}

// ============================================================================
// 1. Multi-Highway (Rock Band-style parallel synced decks)
// ============================================================================

/**
 * Computes side-by-side trapezoid perspective decks for every track in Song Sync.
 */
export function computeSongSyncHighwayDecks(
  tracks: readonly SongSyncVizTrack[],
  width: number,
  height: number,
): SongSyncDeckGeometry[] {
  const n = tracks.length;
  if (n === 0 || width <= 0 || height <= 0) {
    return [];
  }
  const padX = Math.max(14, width * 0.035);
  const gap = Math.max(8, Math.min(22, width * 0.02));
  const availW = Math.max(60, width - padX * 2 - gap * Math.max(0, n - 1));
  const bottomHalfW = Math.max(24, Math.min(availW / (2 * n), 165));
  const topHalfW = Math.max(12, bottomHalfW * 0.42);
  const totalRowW = n * bottomHalfW * 2 + Math.max(0, n - 1) * gap;
  const rowLeft = (width - totalRowW) * 0.5;
  const topY = Math.min(Math.max(52, height * 0.14), Math.max(52, height - 76));
  const bottomY = Math.max(topY + 40, height - 22);
  const hitY = topY + (bottomY - topY) * 0.8;

  return tracks.map((track, i) => {
    const botCx = rowLeft + i * (bottomHalfW * 2 + gap) + bottomHalfW;
    const topCx = botCx + (width * 0.5 - botCx) * 0.2;
    return {
      trackIndex: track.trackIndex,
      topCx,
      botCx,
      topY,
      hitY,
      bottomY,
      topHalfW,
      bottomHalfW,
    };
  });
}

function projectSongSyncHighwayPoint(
  deltaBeats: number,
  laneIndex: number,
  deck: SongSyncDeckGeometry,
): {
  x: number;
  y: number;
  depth: number;
  scale: number;
  laneWidth: number;
  visible: boolean;
} {
  const rawMax = 1 / (1 + HIGHWAY_AHEAD_BEATS * 0.15);
  const safeDelta = Math.max(-5, deltaBeats);
  const raw = 1 / (1 + safeDelta * 0.15);
  const depth = (raw - rawMax) / Math.max(1e-6, 1 - rawMax);
  const maxDepth =
    1 + (deck.bottomY - deck.hitY) / Math.max(1, deck.hitY - deck.topY);
  const visible =
    deltaBeats >= -HIGHWAY_BEHIND_BEATS &&
    deltaBeats <= HIGHWAY_AHEAD_BEATS &&
    depth >= 0 &&
    depth <= maxDepth;
  const clampedDepth = clamp(depth, 0, maxDepth);

  const y = deck.topY + clampedDepth * (deck.hitY - deck.topY);
  const yNorm = (y - deck.topY) / Math.max(1, deck.bottomY - deck.topY);
  const cx = deck.topCx + yNorm * (deck.botCx - deck.topCx);
  const halfW = deck.topHalfW + yNorm * (deck.bottomHalfW - deck.topHalfW);
  const laneWidth = (halfW * 2) / HIGHWAY_LANE_COUNT;
  const clampedLane = clamp(laneIndex, 0, HIGHWAY_LANE_COUNT - 1);
  const x = cx - halfW + (clampedLane + 0.5) * laneWidth;
  const scale = clamp(0.32 + 0.68 * clampedDepth, 0.26, 1.25);
  return { x, y, depth: clampedDepth, scale, laneWidth, visible };
}

function drawMultiHighwayBase(
  ctx: CanvasRenderingContext2D,
  state: SongSyncRenderState,
): void {
  const decks = computeSongSyncHighwayDecks(
    state.tracks,
    state.width,
    state.height,
  );
  if (decks.length === 0) {
    return;
  }

  const anySolo = state.tracks.some((t) => t.solo);
  ctx.save();

  for (let i = 0; i < decks.length; i += 1) {
    const deck = decks[i];
    const track = state.tracks[i];
    if (!track) continue;

    const dimmed = isTrackDimmed(track, anySolo);
    const alphaScale = dimmed ? 0.35 : 1;
    const topLeft = deck.topCx - deck.topHalfW;
    const topRight = deck.topCx + deck.topHalfW;
    const botLeft = deck.botCx - deck.bottomHalfW;
    const botRight = deck.botCx + deck.bottomHalfW;

    // 1. Perspective trapezoid road bed.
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
      grad.addColorStop(0, hexToRgba(track.color, 0.08 * alphaScale));
      grad.addColorStop(1, hexToRgba(track.color, 0.24 * alphaScale));
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = hexToRgba(track.color, 0.16 * alphaScale);
    }
    ctx.fill();

    // 2. Converging lane dividers.
    ctx.strokeStyle = `rgba(255, 255, 255, ${(0.15 * alphaScale).toFixed(3)})`;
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

    // 3. Outer glowing rails.
    ctx.strokeStyle = hexToRgba(track.color, (dimmed ? 0.25 : 0.72));
    ctx.lineWidth = dimmed ? 1.4 : 2.2;
    ctx.beginPath();
    ctx.moveTo(topLeft, deck.topY);
    ctx.lineTo(botLeft, deck.bottomY);
    ctx.moveTo(topRight, deck.topY);
    ctx.lineTo(botRight, deck.bottomY);
    ctx.stroke();

    // 4. Hit-line receptor strip and 6 lane slots.
    const hitNorm =
      (deck.hitY - deck.topY) / Math.max(1, deck.bottomY - deck.topY);
    const hitCx = deck.topCx + hitNorm * (deck.botCx - deck.topCx);
    const hitHalfW =
      deck.topHalfW + hitNorm * (deck.bottomHalfW - deck.topHalfW);

    ctx.strokeStyle = dimmed
      ? "rgba(255, 255, 255, 0.2)"
      : "rgba(255, 255, 255, 0.65)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(hitCx - hitHalfW - 4, deck.hitY);
    ctx.lineTo(hitCx + hitHalfW + 4, deck.hitY);
    ctx.stroke();

    const hitLaneW = (hitHalfW * 2) / HIGHWAY_LANE_COUNT;
    const slotRx = Math.max(4, hitLaneW * 0.34);
    const slotRy = Math.max(2.5, slotRx * 0.45);
    for (let l = 0; l < HIGHWAY_LANE_COUNT; l += 1) {
      const slotX = hitCx - hitHalfW + (l + 0.5) * hitLaneW;
      ctx.strokeStyle = `hsla(${HIGHWAY_LANE_HUES[l]}, 80%, 60%, ${(0.34 * alphaScale).toFixed(3)})`;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      if (typeof ctx.ellipse === "function") {
        ctx.ellipse(slotX, deck.hitY, slotRx, slotRy, 0, 0, Math.PI * 2);
      } else {
        ctx.arc(slotX, deck.hitY, slotRx * 0.75, 0, Math.PI * 2);
      }
      ctx.stroke();
    }

    // 5. Full untruncated track title + metadata badge above the deck horizon.
    if (typeof ctx.fillText === "function") {
      const titleText = track.title || `Track ${i + 1}`;
      const metaParts: string[] = [];
      if (typeof track.tempo === "number" && Number.isFinite(track.tempo)) {
        metaParts.push(`${Math.round(track.tempo)} BPM`);
      }
      if (track.isMaster) metaParts.push("Master");
      if (track.muted) metaParts.push("Muted");
      else if (track.solo) metaParts.push("Solo");

      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillStyle = dimmed ? "rgba(255, 255, 255, 0.42)" : track.color;
      ctx.font = "600 12px system-ui, sans-serif";
      const maxHeaderW = Math.max(60, deck.bottomHalfW * 2.05);
      ctx.fillText(titleText, deck.topCx, deck.topY - 20, maxHeaderW);

      if (metaParts.length > 0) {
        ctx.fillStyle = dimmed
          ? "rgba(255, 255, 255, 0.28)"
          : "rgba(220, 232, 255, 0.72)";
        ctx.font = "500 10px system-ui, sans-serif";
        ctx.fillText(metaParts.join(" · "), deck.topCx, deck.topY - 6, maxHeaderW);
      }
    }
  }

  ctx.restore();
}

function drawMultiHighwayOverlay(
  ctx: CanvasRenderingContext2D,
  state: SongSyncRenderState,
): void {
  const decks = computeSongSyncHighwayDecks(
    state.tracks,
    state.width,
    state.height,
  );
  const masterTrack = state.tracks[state.masterTrackIndex];
  if (decks.length === 0 || !masterTrack || masterTrack.beats.length === 0) {
    return;
  }

  const anySolo = state.tracks.some((t) => t.solo);
  const focusBeat = clamp(
    state.focusMasterBeat,
    0,
    Math.max(0, masterTrack.beats.length - 1),
  );
  const startMaster = Math.max(0, Math.floor(focusBeat) - HIGHWAY_BEHIND_BEATS);
  const endMaster = Math.min(
    masterTrack.beats.length - 1,
    Math.ceil(focusBeat) + HIGHWAY_AHEAD_BEATS,
  );

  const edgeFade = (depth: number): number => {
    if (depth < 0.08) return clamp(depth / 0.08, 0, 1);
    if (depth > 1.05) return clamp((1.22 - depth) / 0.17, 0, 1);
    return 1;
  };

  ctx.save();

  // 1. Synchronized horizontal beat grid lines scrolling together across every deck.
  for (let m = startMaster; m <= endMaster; m += 1) {
    const delta = m - focusBeat;
    const isMeasure = m % 4 === 0;
    for (let i = 0; i < decks.length; i += 1) {
      const deck = decks[i];
      const track = state.tracks[i];
      if (!track) continue;
      const dimmed = isTrackDimmed(track, anySolo);
      const pt = projectSongSyncHighwayPoint(delta, 0, deck);
      if (!pt.visible) continue;
      const fade = edgeFade(pt.depth);
      if (fade <= 0) continue;

      const yNorm = (pt.y - deck.topY) / Math.max(1, deck.bottomY - deck.topY);
      const cx = deck.topCx + yNorm * (deck.botCx - deck.topCx);
      const halfW = deck.topHalfW + yNorm * (deck.bottomHalfW - deck.topHalfW);

      ctx.strokeStyle = isMeasure
        ? hexToRgba(track.color, (dimmed ? 0.16 : 0.42) * fade)
        : `rgba(255, 255, 255, ${((dimmed ? 0.05 : 0.12) * fade).toFixed(3)})`;
      ctx.lineWidth = isMeasure ? 1.5 : 0.8;
      ctx.beginPath();
      ctx.moveTo(cx - halfW, pt.y);
      ctx.lineTo(cx + halfW, pt.y);
      ctx.stroke();
    }
  }

  // 2. Approaching aligned note gems for each track (far-to-near painter's order).
  // When alignedMaps[t][m] === null, no gem renders so dropout gaps stay visible.
  const hittingDecks: Array<{ cx: number; y: number; color: string }> = [];

  for (let i = 0; i < decks.length; i += 1) {
    const deck = decks[i];
    const track = state.tracks[i];
    if (!track || track.beats.length === 0) continue;

    const dimmed = isTrackDimmed(track, anySolo);
    const layout = state.highwayLayouts[i];
    const map = i === state.masterTrackIndex ? null : state.alignedMaps[i];
    const alphaScale = dimmed ? 0.28 : 1;

    for (let m = endMaster; m >= startMaster; m -= 1) {
      const mappedBeat =
        i === state.masterTrackIndex ? m : (map?.[m] ?? null);
      if (
        mappedBeat === null ||
        mappedBeat === undefined ||
        mappedBeat < 0 ||
        mappedBeat >= track.beats.length
      ) {
        continue;
      }

      const delta = m - focusBeat;
      const lane =
        layout?.lanes[mappedBeat] ?? (mappedBeat % HIGHWAY_LANE_COUNT);
      const pt = projectSongSyncHighwayPoint(delta, lane, deck);
      if (!pt.visible) continue;
      const fade = edgeFade(pt.depth);
      if (fade <= 0) continue;

      const energy = layout?.energy[mappedBeat] ?? 0.5;
      const isDownbeat = layout?.isDownbeat[mappedBeat] === 1;
      const isHit = Math.abs(delta) < 0.35;
      const gemW = Math.max(
        5,
        Math.min(pt.laneWidth * 0.68, (11 + energy * 5) * pt.scale),
      );
      const gemH = Math.max(3, gemW * 0.46);

      ctx.fillStyle = hexToRgba(
        track.color,
        clamp((0.45 + pt.depth * 0.52) * alphaScale * fade, 0.08, 0.98),
      );
      ctx.beginPath();
      if (typeof ctx.ellipse === "function") {
        ctx.ellipse(pt.x, pt.y, gemW * 0.5, gemH * 0.5, 0, 0, Math.PI * 2);
      } else {
        ctx.arc(pt.x, pt.y, gemW * 0.4, 0, Math.PI * 2);
      }
      ctx.fill();

      if (isHit || isDownbeat) {
        ctx.strokeStyle = isHit && !dimmed
          ? `rgba(255, 255, 255, ${fade.toFixed(3)})`
          : hexToRgba(track.color, 0.8 * alphaScale * fade);
        ctx.lineWidth = isHit ? 1.8 : 1.1;
        ctx.stroke();
      }
    }

    // Receptor hit flare when the active synced beat lands on an unmuted deck.
    if (state.activeCursors && !dimmed) {
      const cursorBeat = state.activeCursors.beatIndicesByTrack[i];
      if (
        cursorBeat !== null &&
        cursorBeat !== undefined &&
        cursorBeat >= 0 &&
        cursorBeat < track.beats.length
      ) {
        const hitLane =
          layout?.lanes[cursorBeat] ?? (cursorBeat % HIGHWAY_LANE_COUNT);
        const hitPt = projectSongSyncHighwayPoint(0, hitLane, deck);
        const padRx = Math.max(7, hitPt.laneWidth * 0.42);
        const padRy = Math.max(3.5, padRx * 0.46);
        const beatFrac = clamp(focusBeat - Math.floor(focusBeat), 0, 1);
        const pulse = Math.pow(1 - beatFrac, 1.5);

        ctx.strokeStyle = `rgba(255, 255, 255, ${(0.45 + 0.5 * pulse).toFixed(3)})`;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        if (typeof ctx.ellipse === "function") {
          ctx.ellipse(hitPt.x, deck.hitY, padRx, padRy, 0, 0, Math.PI * 2);
        } else {
          ctx.arc(hitPt.x, deck.hitY, padRx * 0.75, 0, Math.PI * 2);
        }
        ctx.stroke();

        if (typeof ctx.createLinearGradient === "function") {
          const beamH = 18 + 24 * pulse;
          const beam = ctx.createLinearGradient(0, deck.hitY - beamH, 0, deck.hitY);
          beam.addColorStop(0, "rgba(255, 255, 255, 0)");
          beam.addColorStop(1, hexToRgba(track.color, 0.25 + 0.3 * pulse));
          ctx.fillStyle = beam;
          ctx.fillRect(hitPt.x - padRx * 0.5, deck.hitY - beamH, padRx, beamH);
        }

        const hitNorm =
          (deck.hitY - deck.topY) / Math.max(1, deck.bottomY - deck.topY);
        const hitCx = deck.topCx + hitNorm * (deck.botCx - deck.topCx);
        hittingDecks.push({ cx: hitCx, y: deck.hitY, color: track.color });
      }
    }
  }

  // 3. Subtle horizontal sync beam connecting simultaneously hitting unmuted decks.
  if (hittingDecks.length >= 2) {
    ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(hittingDecks[0].cx, hittingDecks[0].y);
    for (let j = 1; j < hittingDecks.length; j += 1) {
      ctx.lineTo(hittingDecks[j].cx, hittingDecks[j].y);
    }
    ctx.stroke();
  }

  ctx.restore();
}

function hitTestMultiHighway(
  wx: number,
  wy: number,
  state: SongSyncRenderState,
): { trackIndex: number; beatIndex: number } | null {
  const decks = computeSongSyncHighwayDecks(
    state.tracks,
    state.width,
    state.height,
  );
  const masterTrack = state.tracks[state.masterTrackIndex];
  if (decks.length === 0 || !masterTrack || masterTrack.beats.length === 0) {
    return null;
  }

  let bestDeckIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < decks.length; i += 1) {
    const deck = decks[i];
    const yNorm = clamp(
      (wy - deck.topY) / Math.max(1, deck.bottomY - deck.topY),
      0,
      1,
    );
    const cx = deck.topCx + yNorm * (deck.botCx - deck.topCx);
    const dist = Math.abs(wx - cx);
    if (dist < bestDist) {
      bestDist = dist;
      bestDeckIdx = i;
    }
  }

  const deck = decks[bestDeckIdx];
  const depth = clamp(
    (wy - deck.topY) / Math.max(1, deck.hitY - deck.topY),
    0,
    1.25,
  );
  const rawMax = 1 / (1 + HIGHWAY_AHEAD_BEATS * 0.15);
  const raw = clamp(rawMax + depth * (1 - rawMax), 0.12, 2);
  const delta = (1 / raw - 1) / 0.15;
  const masterBeat = Math.round(
    clamp(state.focusMasterBeat + delta, 0, masterTrack.beats.length - 1),
  );

  if (bestDeckIdx === state.masterTrackIndex) {
    return { trackIndex: state.masterTrackIndex, beatIndex: masterBeat };
  }
  const mapped = state.alignedMaps[bestDeckIdx]?.[masterBeat];
  if (mapped !== null && mapped !== undefined) {
    return { trackIndex: bestDeckIdx, beatIndex: mapped };
  }
  return { trackIndex: state.masterTrackIndex, beatIndex: masterBeat };
}

// ============================================================================
// 2. Sync Rings (Concentric radial rings with live DTW sync tethers)
// ============================================================================

function computeSyncRingGeometries(
  tracks: readonly SongSyncVizTrack[],
  width: number,
  height: number,
): SyncRingGeometry[] {
  const n = tracks.length;
  if (n === 0 || width <= 0 || height <= 0) {
    return [];
  }
  const cx = width * 0.5;
  const cy = height * 0.53;
  const maxR = Math.max(36, Math.min(width * 0.36, height * 0.39));
  const minR = Math.max(20, maxR * 0.28);

  return tracks.map((track, idx) => {
    const t = n <= 1 ? 0.5 : idx / (n - 1);
    const radius = maxR - t * (maxR - minR);
    return { trackIndex: track.trackIndex, cx, cy, radius };
  });
}

function getSyncRingPoint(
  ring: SyncRingGeometry,
  beatStartSec: number,
  maxDuration: number,
): { x: number; y: number; angle: number } {
  const angle = -Math.PI / 2 + (beatStartSec / Math.max(0.001, maxDuration)) * Math.PI * 2;
  return {
    x: ring.cx + Math.cos(angle) * ring.radius,
    y: ring.cy + Math.sin(angle) * ring.radius,
    angle,
  };
}

function drawSyncRingsBase(
  ctx: CanvasRenderingContext2D,
  state: SongSyncRenderState,
): void {
  const rings = computeSyncRingGeometries(state.tracks, state.width, state.height);
  if (rings.length === 0) {
    return;
  }

  const anySolo = state.tracks.some((t) => t.solo);
  const cx = rings[0].cx;
  const cy = rings[0].cy;
  const outerR = rings[0].radius;

  ctx.save();

  // Subtle clock tick marks around outer perimeter.
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1;
  for (let tick = 0; tick < 12; tick += 1) {
    const a = -Math.PI / 2 + (tick / 12) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (outerR + 4), cy + Math.sin(a) * (outerR + 4));
    ctx.lineTo(cx + Math.cos(a) * (outerR + 10), cy + Math.sin(a) * (outerR + 10));
    ctx.stroke();
  }

  // Subtle DTW alignment chords between master ring and secondary rings.
  const masterTrack = state.tracks[state.masterTrackIndex];
  const masterRing = rings[state.masterTrackIndex];
  if (masterTrack && masterRing && masterTrack.beats.length > 0) {
    const stride = Math.max(4, Math.ceil(masterTrack.beats.length / 40));
    ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
    ctx.lineWidth = 1;
    for (let t = 0; t < state.tracks.length; t += 1) {
      if (t === state.masterTrackIndex) continue;
      const otherTrack = state.tracks[t];
      const otherRing = rings[t];
      const map = state.alignedMaps[t];
      if (!otherTrack || !otherRing || !map) continue;

      ctx.beginPath();
      for (let m = 0; m < masterTrack.beats.length; m += stride) {
        const targetIdx = map[m];
        if (targetIdx === null || targetIdx === undefined) continue;
        const mBeat = masterTrack.beats[m];
        const oBeat = otherTrack.beats[targetIdx];
        if (!mBeat || !oBeat) continue;
        const p1 = getSyncRingPoint(masterRing, mBeat.start, state.maxDuration);
        const p2 = getSyncRingPoint(otherRing, oBeat.start, state.maxDuration);
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
      }
      ctx.stroke();
    }
  }

  // Track rings & beat color arcs.
  for (let t = 0; t < state.tracks.length; t += 1) {
    const track = state.tracks[t];
    const ring = rings[t];
    if (!ring) continue;
    const dimmed = isTrackDimmed(track, anySolo);

    // Full reference circle + active duration rail.
    ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(ring.cx, ring.cy, ring.radius, 0, Math.PI * 2);
    ctx.stroke();

    const endAngle =
      -Math.PI / 2 + (track.duration / Math.max(0.001, state.maxDuration)) * Math.PI * 2;
    ctx.strokeStyle = dimmed
      ? "rgba(180, 190, 210, 0.22)"
      : hexToRgba(track.color, 0.4);
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(ring.cx, ring.cy, ring.radius, -Math.PI / 2, endAngle);
    ctx.stroke();

    for (let i = 0; i < track.beats.length; i += 1) {
      const beat = track.beats[i];
      const a1 =
        -Math.PI / 2 + (beat.start / Math.max(0.001, state.maxDuration)) * Math.PI * 2;
      const a2 =
        -Math.PI / 2 +
        ((beat.start + beat.duration) / Math.max(0.001, state.maxDuration)) *
          Math.PI *
          2;
      ctx.strokeStyle = dimmed
        ? "rgba(180, 190, 210, 0.22)"
        : (beat.color ?? track.color);
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.arc(ring.cx, ring.cy, ring.radius, a1, Math.max(a1 + 0.004, a2 - 0.002));
      ctx.stroke();
    }
  }

  // Non-overlapping full-title track legend in the upper-left corner.
  if (typeof ctx.fillText === "function") {
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.font = "600 12px system-ui, sans-serif";
    for (let t = 0; t < state.tracks.length; t += 1) {
      const track = state.tracks[t];
      const dimmed = isTrackDimmed(track, anySolo);
      const y = 20 + t * 18;
      ctx.fillStyle = dimmed ? "rgba(180, 190, 210, 0.45)" : track.color;
      ctx.beginPath();
      ctx.arc(20, y, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = dimmed ? "rgba(255, 255, 255, 0.45)" : track.color;
      ctx.fillText(formatTrackBadge(track, t), 30, y);
    }
  }

  ctx.restore();
}

function drawSyncRingsOverlay(
  ctx: CanvasRenderingContext2D,
  state: SongSyncRenderState,
): void {
  if (!state.activeCursors) return;
  const rings = computeSyncRingGeometries(state.tracks, state.width, state.height);
  const masterTrack = state.tracks[state.masterTrackIndex];
  const masterRing = rings[state.masterTrackIndex];
  const masterBeat = masterTrack?.beats[state.activeCursors.masterBeatIndex];
  if (!masterTrack || !masterRing || !masterBeat) {
    return;
  }

  const anySolo = state.tracks.some((t) => t.solo);
  const masterPt = getSyncRingPoint(masterRing, masterBeat.start, state.maxDuration);
  const pts: Array<{ x: number; y: number; color: string; muted: boolean }> = [];

  ctx.save();

  for (let t = 0; t < state.tracks.length; t += 1) {
    if (t === state.masterTrackIndex) continue;
    const track = state.tracks[t];
    const ring = rings[t];
    const beatIdx = state.activeCursors.beatIndicesByTrack[t];
    if (!track || !ring || beatIdx === null || beatIdx === undefined) continue;
    const beat = track.beats[beatIdx];
    if (!beat) continue;

    const muted = isTrackDimmed(track, anySolo);
    const pt = getSyncRingPoint(ring, beat.start, state.maxDuration);
    pts.push({ x: pt.x, y: pt.y, color: track.color, muted });

    // Glowing radial sync tether curved slightly inward toward the hub.
    const midX = (masterPt.x + pt.x) * 0.5;
    const midY = (masterPt.y + pt.y) * 0.5;
    const ctrlX = midX + (ring.cx - midX) * 0.25;
    const ctrlY = midY + (ring.cy - midY) * 0.25;

    ctx.save();
    ctx.strokeStyle = muted
      ? "rgba(255, 255, 255, 0.25)"
      : hexToRgba(track.color, 0.78);
    ctx.lineWidth = muted ? 1 : 2.2;
    if (muted && typeof ctx.setLineDash === "function") {
      ctx.setLineDash([4, 4]);
    }
    ctx.beginPath();
    ctx.moveTo(masterPt.x, masterPt.y);
    if (typeof ctx.quadraticCurveTo === "function") {
      ctx.quadraticCurveTo(ctrlX, ctrlY, pt.x, pt.y);
    } else {
      ctx.lineTo(pt.x, pt.y);
    }
    ctx.stroke();
    ctx.restore();
  }

  for (const pt of pts) {
    ctx.fillStyle = pt.muted ? "rgba(200, 200, 200, 0.45)" : pt.color;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 7, 0, Math.PI * 2);
    ctx.fill();
  }

  const masterMuted = isTrackDimmed(masterTrack, anySolo);
  ctx.fillStyle = masterMuted ? "rgba(200, 200, 200, 0.55)" : masterTrack.color;
  ctx.beginPath();
  ctx.arc(masterPt.x, masterPt.y, 8, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function hitTestSyncRings(
  wx: number,
  wy: number,
  state: SongSyncRenderState,
): { trackIndex: number; beatIndex: number } | null {
  const rings = computeSyncRingGeometries(state.tracks, state.width, state.height);
  if (rings.length === 0) return null;

  const dx = wx - rings[0].cx;
  const dy = wy - rings[0].cy;
  const dist = Math.hypot(dx, dy);

  let bestTrackIdx = 0;
  let bestRingDist = Number.POSITIVE_INFINITY;
  for (let t = 0; t < rings.length; t += 1) {
    const deltaR = Math.abs(rings[t].radius - dist);
    if (deltaR < bestRingDist) {
      bestRingDist = deltaR;
      bestTrackIdx = t;
    }
  }

  const track = state.tracks[bestTrackIdx];
  if (!track || track.beats.length === 0) return null;

  // Map click angle clockwise starting at 12 o'clock (-PI/2).
  let clickAngle = Math.atan2(dy, dx) + Math.PI / 2;
  if (clickAngle < 0) clickAngle += Math.PI * 2;
  const targetTime = (clickAngle / (Math.PI * 2)) * state.maxDuration;

  let bestBeatIdx = 0;
  let bestTimeDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < track.beats.length; i += 1) {
    const d = Math.abs(track.beats[i].start - targetTime);
    if (d < bestTimeDist) {
      bestTimeDist = d;
      bestBeatIdx = i;
    }
  }
  return { trackIndex: bestTrackIdx, beatIndex: bestBeatIdx };
}

// ============================================================================
// 3. DTW Warp Graph (2-song Warp Matrix / 3+-song Lead-Lag Offset Curves)
// ============================================================================

function computeWarpPlotBounds(state: SongSyncRenderState): WarpPlotBounds {
  const left = Math.max(68, state.width * 0.1);
  const right = Math.max(left + 40, state.width - Math.max(36, state.width * 0.06));
  const top = Math.max(58, state.height * 0.18);
  const bottom = Math.max(top + 40, state.height - Math.max(46, state.height * 0.15));

  let maxAbsOffset = 2;
  if (state.tracks.length >= 3) {
    const master = state.tracks[state.masterTrackIndex];
    if (master) {
      for (let t = 0; t < state.tracks.length; t += 1) {
        if (t === state.masterTrackIndex) continue;
        const other = state.tracks[t];
        const map = state.alignedMaps[t];
        if (!other || !map) continue;
        for (let m = 0; m < master.beats.length; m += 1) {
          const target = map[m];
          if (target === null || target === undefined) continue;
          const mBeat = master.beats[m];
          const oBeat = other.beats[target];
          if (!mBeat || !oBeat) continue;
          maxAbsOffset = Math.max(maxAbsOffset, Math.abs(oBeat.start - mBeat.start));
        }
      }
    }
  }

  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    maxAbsOffset,
  };
}

function drawDtwWarpBase(
  ctx: CanvasRenderingContext2D,
  state: SongSyncRenderState,
): void {
  const master = state.tracks[state.masterTrackIndex];
  if (!master || master.beats.length === 0) return;

  const bounds = computeWarpPlotBounds(state);
  const masterDur = Math.max(0.001, master.duration);
  const anySolo = state.tracks.some((t) => t.solo);

  ctx.save();

  // Plot backdrop & border.
  ctx.fillStyle = "rgba(10, 14, 24, 0.45)";
  ctx.fillRect(bounds.left, bounds.top, bounds.width, bounds.height);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.2)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(bounds.left, bounds.top);
  ctx.lineTo(bounds.right, bounds.top);
  ctx.lineTo(bounds.right, bounds.bottom);
  ctx.lineTo(bounds.left, bounds.bottom);
  ctx.lineTo(bounds.left, bounds.top);
  ctx.stroke();

  if (state.tracks.length === 2) {
    // 2-track mode: Master (X) vs Secondary (Y) DTW warp path.
    const secIdx = state.masterTrackIndex === 0 ? 1 : 0;
    const secondary = state.tracks[secIdx];
    const map = state.alignedMaps[secIdx] ?? [];
    const secDur = Math.max(0.001, secondary.duration);
    const secDimmed = isTrackDimmed(secondary, anySolo);

    // Diagonal proportional tempo reference line.
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
    ctx.lineWidth = 1;
    if (typeof ctx.setLineDash === "function") {
      ctx.setLineDash([5, 5]);
    }
    ctx.beginPath();
    ctx.moveTo(bounds.left, bounds.bottom);
    ctx.lineTo(bounds.right, bounds.top);
    ctx.stroke();
    ctx.restore();

    // Vertical shaded bands where secondary has dropout gaps (null).
    ctx.fillStyle = "rgba(255, 95, 95, 0.12)";
    for (let m = 0; m < master.beats.length; m += 1) {
      if (map[m] !== null && map[m] !== undefined) continue;
      const beat = master.beats[m];
      const x1 = bounds.left + (beat.start / masterDur) * bounds.width;
      const next = master.beats[m + 1];
      const x2 = next
        ? bounds.left + (next.start / masterDur) * bounds.width
        : bounds.left + ((beat.start + beat.duration) / masterDur) * bounds.width;
      ctx.fillRect(x1, bounds.top, Math.max(1.5, x2 - x1), bounds.height);
    }

    // DTW warp curve segmented on contiguous aligned spans.
    ctx.strokeStyle = secDimmed
      ? "rgba(180, 190, 210, 0.35)"
      : secondary.color;
    ctx.lineWidth = secDimmed ? 1.5 : 2.8;
    ctx.beginPath();
    let drawing = false;
    for (let m = 0; m < master.beats.length; m += 1) {
      const targetIdx = map[m];
      const mBeat = master.beats[m];
      const oBeat =
        targetIdx !== null && targetIdx !== undefined
          ? secondary.beats[targetIdx]
          : undefined;
      if (!mBeat || !oBeat) {
        drawing = false;
        continue;
      }
      const x = bounds.left + (mBeat.start / masterDur) * bounds.width;
      const y = bounds.bottom - (oBeat.start / secDur) * bounds.height;
      if (!drawing) {
        ctx.moveTo(x, y);
        drawing = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    if (typeof ctx.fillText === "function") {
      ctx.font = "600 12px system-ui, sans-serif";
      ctx.fillStyle = master.color;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(
        `X: ${formatTrackBadge(master, state.masterTrackIndex)}`,
        bounds.left,
        bounds.bottom + 10,
      );

      ctx.fillStyle = secDimmed ? "rgba(255,255,255,0.45)" : secondary.color;
      ctx.textBaseline = "bottom";
      ctx.fillText(
        `Y: ${formatTrackBadge(secondary, secIdx)}`,
        bounds.left,
        bounds.top - 10,
      );
    }
  } else {
    // 3+ track mode (or 1-track fallback): Lead/Lag warp offset vs Master timeline.
    const midY = bounds.top + bounds.height * 0.5;
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.25)";
    ctx.lineWidth = 1;
    if (typeof ctx.setLineDash === "function") {
      ctx.setLineDash([4, 4]);
    }
    ctx.beginPath();
    ctx.moveTo(bounds.left, midY);
    ctx.lineTo(bounds.right, midY);
    ctx.stroke();
    ctx.restore();

    for (let t = 0; t < state.tracks.length; t += 1) {
      if (t === state.masterTrackIndex) continue;
      const other = state.tracks[t];
      const map = state.alignedMaps[t] ?? [];
      const dimmed = isTrackDimmed(other, anySolo);

      ctx.strokeStyle = dimmed ? "rgba(180, 190, 210, 0.25)" : other.color;
      ctx.lineWidth = dimmed ? 1.3 : 2.3;
      ctx.beginPath();
      let drawing = false;
      for (let m = 0; m < master.beats.length; m += 1) {
        const targetIdx = map[m];
        const mBeat = master.beats[m];
        const oBeat =
          targetIdx !== null && targetIdx !== undefined
            ? other.beats[targetIdx]
            : undefined;
        if (!mBeat || !oBeat) {
          drawing = false;
          continue;
        }
        const offset = oBeat.start - mBeat.start;
        const x = bounds.left + (mBeat.start / masterDur) * bounds.width;
        const y =
          midY - (offset / Math.max(0.5, bounds.maxAbsOffset)) * (bounds.height * 0.44);
        if (!drawing) {
          ctx.moveTo(x, y);
          drawing = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }

    if (typeof ctx.fillText === "function") {
      ctx.font = "600 11px system-ui, sans-serif";
      ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(`+${bounds.maxAbsOffset.toFixed(1)}s`, bounds.left - 8, bounds.top + 8);
      ctx.fillText("0s", bounds.left - 8, midY);
      ctx.fillText(`-${bounds.maxAbsOffset.toFixed(1)}s`, bounds.left - 8, bounds.bottom - 8);

      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillStyle = master.color;
      ctx.fillText(
        `Master Timeline: ${formatTrackBadge(master, state.masterTrackIndex)}`,
        bounds.left,
        bounds.bottom + 10,
      );

      let legendY = 14;
      for (let t = 0; t < state.tracks.length; t += 1) {
        if (t === state.masterTrackIndex) continue;
        const track = state.tracks[t];
        const dimmed = isTrackDimmed(track, anySolo);
        ctx.fillStyle = dimmed ? "rgba(255,255,255,0.42)" : track.color;
        ctx.textBaseline = "middle";
        ctx.fillText(formatTrackBadge(track, t, false), bounds.left, legendY);
        legendY += 15;
      }
    }
  }

  ctx.restore();
}

function drawDtwWarpOverlay(
  ctx: CanvasRenderingContext2D,
  state: SongSyncRenderState,
): void {
  if (!state.activeCursors) return;
  const master = state.tracks[state.masterTrackIndex];
  const mIdx = state.activeCursors.masterBeatIndex;
  const mBeat = master?.beats[mIdx];
  if (!master || !mBeat) return;

  const bounds = computeWarpPlotBounds(state);
  const masterDur = Math.max(0.001, master.duration);
  const cursorX = bounds.left + (mBeat.start / masterDur) * bounds.width;
  const anySolo = state.tracks.some((t) => t.solo);

  ctx.save();

  // Vertical Master playhead hairline.
  ctx.strokeStyle = "rgba(255, 255, 255, 0.4)";
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(cursorX, bounds.top);
  ctx.lineTo(cursorX, bounds.bottom);
  ctx.stroke();

  if (state.tracks.length === 2) {
    const secIdx = state.masterTrackIndex === 0 ? 1 : 0;
    const secondary = state.tracks[secIdx];
    const targetIdx = state.activeCursors.beatIndicesByTrack[secIdx];
    const secBeat =
      targetIdx !== null && targetIdx !== undefined
        ? secondary?.beats[targetIdx]
        : undefined;
    const secDimmed = secondary ? isTrackDimmed(secondary, anySolo) : false;

    if (secBeat && secondary) {
      const secDur = Math.max(0.001, secondary.duration);
      const cursorY = bounds.bottom - (secBeat.start / secDur) * bounds.height;

      ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(bounds.left, cursorY);
      ctx.lineTo(bounds.right, cursorY);
      ctx.stroke();

      ctx.fillStyle = secDimmed ? "rgba(200, 200, 200, 0.55)" : secondary.color;
      ctx.beginPath();
      ctx.arc(cursorX, cursorY, 7.5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Dropped section: anchor indicator on bottom axis.
      ctx.fillStyle = "rgba(255, 110, 110, 0.75)";
      ctx.beginPath();
      ctx.arc(cursorX, bounds.bottom, 6, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    const midY = bounds.top + bounds.height * 0.5;
    for (let t = 0; t < state.tracks.length; t += 1) {
      if (t === state.masterTrackIndex) continue;
      const other = state.tracks[t];
      const targetIdx = state.activeCursors.beatIndicesByTrack[t];
      const oBeat =
        targetIdx !== null && targetIdx !== undefined
          ? other?.beats[targetIdx]
          : undefined;
      if (!other || !oBeat) continue;

      const dimmed = isTrackDimmed(other, anySolo);
      const offset = oBeat.start - mBeat.start;
      const y =
        midY - (offset / Math.max(0.5, bounds.maxAbsOffset)) * (bounds.height * 0.44);

      ctx.fillStyle = dimmed ? "rgba(200, 200, 200, 0.5)" : other.color;
      ctx.beginPath();
      ctx.arc(cursorX, y, 6.5, 0, Math.PI * 2);
      ctx.fill();

      if (typeof ctx.fillText === "function" && !dimmed) {
        ctx.font = "600 11px system-ui, sans-serif";
        ctx.textAlign = cursorX > bounds.right - 64 ? "right" : "left";
        ctx.textBaseline = "middle";
        ctx.fillText(
          formatSignedOffset(offset),
          cursorX + (cursorX > bounds.right - 64 ? -10 : 10),
          y,
        );
      }
    }
  }

  ctx.restore();
}

function hitTestDtwWarp(
  wx: number,
  _wy: number,
  state: SongSyncRenderState,
): { trackIndex: number; beatIndex: number } | null {
  const master = state.tracks[state.masterTrackIndex];
  if (!master || master.beats.length === 0) return null;

  const bounds = computeWarpPlotBounds(state);
  const frac = clamp((wx - bounds.left) / Math.max(1, bounds.width), 0, 1);
  const targetSec = frac * Math.max(0.001, master.duration);

  let bestBeatIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < master.beats.length; i += 1) {
    const d = Math.abs(master.beats[i].start - targetSec);
    if (d < bestDist) {
      bestDist = d;
      bestBeatIdx = i;
    }
  }
  return { trackIndex: state.masterTrackIndex, beatIndex: bestBeatIdx };
}

// ============================================================================
// 4. Energy Horizons (Layered loudness & brightness terrain silhouettes)
// ============================================================================

function computeHorizonBands(
  tracks: readonly SongSyncVizTrack[],
  width: number,
  height: number,
  maxDuration: number,
): HorizonBandGeometry[] {
  const n = tracks.length;
  if (n === 0 || width <= 0 || height <= 0) {
    return [];
  }
  const padX = 36;
  const fullSpanX = Math.max(1, width - padX * 2);
  const topPad = Math.max(46, height * 0.14);
  const bottomPad = Math.max(26, height * 0.08);
  const availH = Math.max(40, height - topPad - bottomPad);
  const bandStep = availH / n;

  return tracks.map((track, idx) => {
    const baseY = topPad + (idx + 0.62) * bandStep;
    const ridgeH = clamp(bandStep * 0.48, 12, 72);
    const reflectH = clamp(bandStep * 0.24, 6, 32);
    const spanX = (track.duration / Math.max(0.001, maxDuration)) * fullSpanX;
    return {
      trackIndex: track.trackIndex,
      startX: padX,
      endX: padX + spanX,
      spanX,
      baseY,
      ridgeH,
      reflectH,
    };
  });
}

function drawEnergyHorizonsBase(
  ctx: CanvasRenderingContext2D,
  state: SongSyncRenderState,
): void {
  const bands = computeHorizonBands(
    state.tracks,
    state.width,
    state.height,
    state.maxDuration,
  );
  if (bands.length === 0) return;

  const anySolo = state.tracks.some((t) => t.solo);
  const fullSpanX = Math.max(1, state.width - 72);
  ctx.save();

  // Subtle DTW alignment threads connecting aligned beats across adjacent horizons.
  const masterTrack = state.tracks[state.masterTrackIndex];
  const masterBand = bands[state.masterTrackIndex];
  if (masterTrack && masterBand) {
    const stride = Math.max(4, Math.ceil(masterTrack.beats.length / 44));
    ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
    ctx.lineWidth = 1;
    for (let t = 0; t < state.tracks.length; t += 1) {
      if (t === state.masterTrackIndex) continue;
      const otherTrack = state.tracks[t];
      const otherBand = bands[t];
      const map = state.alignedMaps[t];
      if (!otherTrack || !otherBand || !map) continue;

      ctx.beginPath();
      for (let m = 0; m < masterTrack.beats.length; m += stride) {
        const targetIdx = map[m];
        if (targetIdx === null || targetIdx === undefined) continue;
        const mBeat = masterTrack.beats[m];
        const oBeat = otherTrack.beats[targetIdx];
        if (!mBeat || !oBeat) continue;
        const x1 = masterBand.startX + (mBeat.start / state.maxDuration) * fullSpanX;
        const x2 = otherBand.startX + (oBeat.start / state.maxDuration) * fullSpanX;
        ctx.moveTo(x1, masterBand.baseY);
        ctx.lineTo(x2, otherBand.baseY);
      }
      ctx.stroke();
    }
  }

  for (let t = 0; t < state.tracks.length; t += 1) {
    const track = state.tracks[t];
    const band = bands[t];
    const profile = state.horizonProfiles[t];
    if (!band) continue;
    const dimmed = isTrackDimmed(track, anySolo);
    const ampScale = dimmed ? 0.18 : 1;

    // Baseline rail.
    ctx.strokeStyle = dimmed
      ? "rgba(255, 255, 255, 0.14)"
      : "rgba(255, 255, 255, 0.28)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(band.startX, band.baseY);
    ctx.lineTo(Math.max(band.startX + 1, band.endX), band.baseY);
    ctx.stroke();

    if (track.beats.length > 0) {
      // Upper energy silhouette fill.
      ctx.beginPath();
      ctx.moveTo(band.startX, band.baseY);
      for (let i = 0; i < track.beats.length; i += 1) {
        const x =
          band.startX + (track.beats[i].start / state.maxDuration) * fullSpanX;
        const e = profile?.energy[i] ?? 0.5;
        const y = band.baseY - e * band.ridgeH * ampScale;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(Math.max(band.startX + 1, band.endX), band.baseY);
      if (typeof ctx.closePath === "function") {
        ctx.closePath();
      }
      ctx.fillStyle = hexToRgba(track.color, dimmed ? 0.14 : 0.32);
      ctx.fill();

      // Crest stroke.
      ctx.beginPath();
      for (let i = 0; i < track.beats.length; i += 1) {
        const x =
          band.startX + (track.beats[i].start / state.maxDuration) * fullSpanX;
        const e = profile?.energy[i] ?? 0.5;
        const y = band.baseY - e * band.ridgeH * ampScale;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = dimmed
        ? "rgba(200, 210, 230, 0.32)"
        : track.color;
      ctx.lineWidth = dimmed ? 1 : 2;
      ctx.stroke();

      // Soft lower reflection silhouette.
      ctx.beginPath();
      ctx.moveTo(band.startX, band.baseY);
      for (let i = 0; i < track.beats.length; i += 1) {
        const x =
          band.startX + (track.beats[i].start / state.maxDuration) * fullSpanX;
        const e = profile?.energy[i] ?? 0.5;
        const y = band.baseY + e * band.reflectH * ampScale;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(Math.max(band.startX + 1, band.endX), band.baseY);
      if (typeof ctx.closePath === "function") {
        ctx.closePath();
      }
      ctx.fillStyle = hexToRgba(track.color, dimmed ? 0.06 : 0.14);
      ctx.fill();
    }

    // Full-title track label anchored cleanly above each horizon band.
    if (typeof ctx.fillText === "function") {
      ctx.fillStyle = dimmed ? "rgba(255, 255, 255, 0.45)" : track.color;
      ctx.font = "600 12px system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      ctx.fillText(
        formatTrackBadge(track, t),
        band.startX,
        band.baseY - band.ridgeH * 0.72 - 6,
      );
    }
  }

  ctx.restore();
}

function drawEnergyHorizonsOverlay(
  ctx: CanvasRenderingContext2D,
  state: SongSyncRenderState,
): void {
  if (!state.activeCursors) return;
  const bands = computeHorizonBands(
    state.tracks,
    state.width,
    state.height,
    state.maxDuration,
  );
  const masterTrack = state.tracks[state.masterTrackIndex];
  const masterBand = bands[state.masterTrackIndex];
  const mBeatIdx = state.activeCursors.masterBeatIndex;
  const mBeat = masterTrack?.beats[mBeatIdx];
  if (!masterTrack || !masterBand || !mBeat) return;

  const fullSpanX = Math.max(1, state.width - 72);
  const anySolo = state.tracks.some((t) => t.solo);
  const crestPoints: Array<{ x: number; y: number; color: string; muted: boolean }> = [];

  for (let t = 0; t < state.tracks.length; t += 1) {
    const track = state.tracks[t];
    const band = bands[t];
    const beatIdx = state.activeCursors.beatIndicesByTrack[t];
    if (!band || beatIdx === null || beatIdx === undefined) continue;
    const beat = track.beats[beatIdx];
    if (!beat) continue;

    const dimmed = isTrackDimmed(track, anySolo);
    const profile = state.horizonProfiles[t];
    const e = profile?.energy[beatIdx] ?? 0.5;
    const ampScale = dimmed ? 0.18 : 1;
    const x = band.startX + (beat.start / state.maxDuration) * fullSpanX;
    const y = band.baseY - e * band.ridgeH * ampScale;
    crestPoints.push({ x, y, color: track.color, muted: dimmed });
  }

  if (crestPoints.length === 0) return;

  ctx.save();

  // Sync connector threading through active horizon crests.
  const masterEnergy = state.horizonProfiles[state.masterTrackIndex]?.energy[mBeatIdx] ?? 0.5;
  const masterDimmed = isTrackDimmed(masterTrack, anySolo);
  const masterX = masterBand.startX + (mBeat.start / state.maxDuration) * fullSpanX;
  const masterY = masterBand.baseY - masterEnergy * masterBand.ridgeH * (masterDimmed ? 0.18 : 1);

  for (const pt of crestPoints) {
    ctx.strokeStyle = pt.muted
      ? "rgba(255, 255, 255, 0.22)"
      : "rgba(255, 255, 255, 0.65)";
    ctx.lineWidth = pt.muted ? 1 : 1.8;
    ctx.beginPath();
    ctx.moveTo(masterX, masterY);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();

    ctx.fillStyle = pt.muted ? "rgba(200, 200, 200, 0.5)" : pt.color;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, pt.muted ? 5.5 : 7, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

function hitTestEnergyHorizons(
  wx: number,
  wy: number,
  state: SongSyncRenderState,
): { trackIndex: number; beatIndex: number } | null {
  const bands = computeHorizonBands(
    state.tracks,
    state.width,
    state.height,
    state.maxDuration,
  );
  if (bands.length === 0) return null;

  let bestTrackIdx = 0;
  let bestYDist = Number.POSITIVE_INFINITY;
  for (let t = 0; t < bands.length; t += 1) {
    const d = Math.abs(bands[t].baseY - wy);
    if (d < bestYDist) {
      bestYDist = d;
      bestTrackIdx = t;
    }
  }

  const track = state.tracks[bestTrackIdx];
  const band = bands[bestTrackIdx];
  if (!track || !band || track.beats.length === 0) return null;

  const fullSpanX = Math.max(1, state.width - 72);
  let bestBeatIdx = 0;
  let bestXDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < track.beats.length; i += 1) {
    const bx = band.startX + (track.beats[i].start / state.maxDuration) * fullSpanX;
    const d = Math.abs(bx - wx);
    if (d < bestXDist) {
      bestXDist = d;
      bestBeatIdx = i;
    }
  }
  return { trackIndex: bestTrackIdx, beatIndex: bestBeatIdx };
}

// ============================================================================
// Mode Dispatchers
// ============================================================================

/**
 * Draws the static base layer for Song Sync visualization modes 1..4
 * (`Multi-Highway`, `Sync Rings`, `DTW Warp`, `Energy Horizons`).
 */
export function drawSongSyncCustomBase(
  modeIndex: number,
  ctx: CanvasRenderingContext2D,
  state: SongSyncRenderState,
): void {
  switch (modeIndex) {
    case 1:
      drawMultiHighwayBase(ctx, state);
      break;
    case 2:
      drawSyncRingsBase(ctx, state);
      break;
    case 3:
      drawDtwWarpBase(ctx, state);
      break;
    case 4:
      drawEnergyHorizonsBase(ctx, state);
      break;
    default:
      break;
  }
}

/**
 * Draws the dynamic overlay layer for Song Sync visualization modes 1..4.
 */
export function drawSongSyncCustomOverlay(
  modeIndex: number,
  ctx: CanvasRenderingContext2D,
  state: SongSyncRenderState,
): void {
  switch (modeIndex) {
    case 1:
      drawMultiHighwayOverlay(ctx, state);
      break;
    case 2:
      drawSyncRingsOverlay(ctx, state);
      break;
    case 3:
      drawDtwWarpOverlay(ctx, state);
      break;
    case 4:
      drawEnergyHorizonsOverlay(ctx, state);
      break;
    default:
      break;
  }
}

/**
 * Resolves a world-space click `(wx, wy)` to `{ trackIndex, beatIndex }`
 * for Song Sync visualization modes 1..4.
 */
export function hitTestSongSyncCustomViz(
  modeIndex: number,
  wx: number,
  wy: number,
  state: SongSyncRenderState,
): { trackIndex: number; beatIndex: number } | null {
  switch (modeIndex) {
    case 1:
      return hitTestMultiHighway(wx, wy, state);
    case 2:
      return hitTestSyncRings(wx, wy, state);
    case 3:
      return hitTestDtwWarp(wx, wy, state);
    case 4:
      return hitTestEnergyHorizons(wx, wy, state);
    default:
      return null;
  }
}
