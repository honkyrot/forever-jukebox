import type { PredictedJump, QuantumBase, TrackSliceMeta } from "../engine/types";
import {
  HIGHWAY_AHEAD_BEATS,
  HIGHWAY_BEHIND_BEATS,
  HIGHWAY_LANE_COUNT,
  computeHighwayLayout,
  type HighwayProjectedNote,
} from "./dataDrivenLayouts";
import type {
  LayoutEdgeControlPointResolver,
  LayoutPositioner,
} from "./extraLayouts";

function clampScalar(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export const MULTI_TRACK_HUES = [
  204, 342, 146, 38, 272, 174, 14, 88,
] as const;

export type TurntableDeck = {
  trackIndex: number;
  title: string;
  tempo?: number;
  hue: number;
  cx: number;
  cy: number;
  radius: number;
  startBeatIndex: number;
  beatCount: number;
};

export type ChordWheelArc = {
  trackIndex: number;
  title: string;
  tempo?: number;
  hue: number;
  cx: number;
  cy: number;
  radius: number;
  startAngle: number;
  endAngle: number;
  startBeatIndex: number;
  beatCount: number;
};

export type MultiHighwayTrackWindow = {
  trackIndex: number;
  slice: TrackSliceMeta;
  startBeat: number;
  endBeat: number;
};

export type BandHighwayDeck = {
  trackIndex: number;
  title: string;
  tempo?: number;
  hue: number;
  topCx: number;
  botCx: number;
  topY: number;
  hitY: number;
  bottomY: number;
  topHalfW: number;
  bottomHalfW: number;
  startBeatIndex: number;
  beatCount: number;
};

/**
 * Returns a consistent distinct HSL hue for `trackIndex`.
 */
export function getMultiTrackHue(trackIndex: number): number {
  const safe = Math.max(0, Math.floor(trackIndex));
  return MULTI_TRACK_HUES[safe % MULTI_TRACK_HUES.length];
}

/**
 * Formats a track title for canvas labels without truncation unless an explicit limit is supplied.
 */
export function formatShortTrackLabel(
  slice: Pick<TrackSliceMeta, "trackIndex" | "title">,
  maxLen?: number,
): string {
  const raw = slice.title?.trim() || `Track ${slice.trackIndex + 1}`;
  if (
    typeof maxLen !== "number" ||
    !Number.isFinite(maxLen) ||
    maxLen <= 0 ||
    raw.length <= maxLen
  ) {
    return raw;
  }
  return `${raw.slice(0, Math.max(1, maxLen - 1))}…`;
}

/**
 * Returns explicit `tracks` metadata or derives contiguous track slices from `beat.trackIndex`.
 */
export function resolveTrackSlices(
  beats: readonly QuantumBase[],
  tracks?: readonly TrackSliceMeta[],
): TrackSliceMeta[] {
  if (tracks && tracks.length > 0) {
    return [...tracks];
  }
  if (beats.length === 0) {
    return [];
  }
  const derived: TrackSliceMeta[] = [];
  let currentTrackIdx = -1;
  for (let i = 0; i < beats.length; i += 1) {
    const tIdx = beats[i]?.trackIndex ?? 0;
    const prevSlice = derived[derived.length - 1];
    if (!prevSlice || tIdx !== currentTrackIdx) {
      currentTrackIdx = tIdx;
      derived.push({
        trackIndex: tIdx,
        title: `Track ${tIdx + 1}`,
        duration: Math.max(0, beats[i]?.duration ?? 0),
        tempoRatio: 1,
        startTimeOffset: beats[i]?.start ?? 0,
        startBeatIndex: i,
        beatCount: 1,
      });
    } else {
      prevSlice.beatCount += 1;
      prevSlice.duration += Math.max(0, beats[i]?.duration ?? 0);
    }
  }
  return derived;
}

/**
 * Computes circular platter centers and radii for DJ Turntables layout.
 */
export function computeTurntableDecks(
  beats: readonly QuantumBase[],
  tracks: readonly TrackSliceMeta[] | undefined,
  width: number,
  height: number,
): TurntableDeck[] {
  const slices = resolveTrackSlices(beats, tracks);
  const n = slices.length;
  if (n === 0 || width <= 0 || height <= 0) {
    return [];
  }

  const decks: TurntableDeck[] = [];
  if (n === 1) {
    const radius = Math.max(28, Math.min(width * 0.32, height * 0.36));
    const s = slices[0];
    decks.push({
      trackIndex: s.trackIndex,
      title: formatShortTrackLabel(s),
      tempo: s.tempo,
      hue: getMultiTrackHue(s.trackIndex),
      cx: width * 0.5,
      cy: height * 0.52,
      radius,
      startBeatIndex: s.startBeatIndex,
      beatCount: s.beatCount,
    });
    return decks;
  }

  if (n === 2) {
    const isWide = width >= height * 0.9;
    const radius = isWide
      ? Math.max(28, Math.min(width * 0.21, height * 0.36))
      : Math.max(26, Math.min(width * 0.32, height * 0.19));
    for (let i = 0; i < 2; i += 1) {
      const s = slices[i];
      decks.push({
        trackIndex: s.trackIndex,
        title: formatShortTrackLabel(s),
        tempo: s.tempo,
        hue: getMultiTrackHue(s.trackIndex),
        cx: isWide ? width * (i === 0 ? 0.275 : 0.725) : width * 0.5,
        cy: isWide ? height * 0.52 : height * (i === 0 ? 0.29 : 0.73),
        radius,
        startBeatIndex: s.startBeatIndex,
        beatCount: s.beatCount,
      });
    }
    return decks;
  }

  if (n === 3) {
    const isUltraWide = width / Math.max(1, height) > 1.75;
    if (isUltraWide) {
      const radius = Math.max(24, Math.min(width * 0.145, height * 0.34));
      const xs = [0.2, 0.5, 0.8];
      for (let i = 0; i < 3; i += 1) {
        const s = slices[i];
        decks.push({
          trackIndex: s.trackIndex,
          title: formatShortTrackLabel(s),
          tempo: s.tempo,
          hue: getMultiTrackHue(s.trackIndex),
          cx: width * xs[i],
          cy: height * 0.52,
          radius,
          startBeatIndex: s.startBeatIndex,
          beatCount: s.beatCount,
        });
      }
      return decks;
    }
    const radius = Math.max(24, Math.min(width * 0.18, height * 0.21));
    const centers: Array<[number, number]> = [
      [width * 0.5, height * 0.28],
      [width * 0.28, height * 0.71],
      [width * 0.72, height * 0.71],
    ];
    for (let i = 0; i < 3; i += 1) {
      const s = slices[i];
      decks.push({
        trackIndex: s.trackIndex,
        title: formatShortTrackLabel(s),
        tempo: s.tempo,
        hue: getMultiTrackHue(s.trackIndex),
        cx: centers[i][0],
        cy: centers[i][1],
        radius,
        startBeatIndex: s.startBeatIndex,
        beatCount: s.beatCount,
      });
    }
    return decks;
  }

  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const padX = Math.min(40, width * 0.08);
  const padY = Math.min(34, height * 0.09);
  const cellW = Math.max(1, (width - padX * 2) / cols);
  const cellH = Math.max(1, (height - padY * 2) / rows);
  const radius = Math.max(20, Math.min(cellW, cellH) * 0.37);

  for (let i = 0; i < n; i += 1) {
    const s = slices[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    decks.push({
      trackIndex: s.trackIndex,
      title: formatShortTrackLabel(s),
      tempo: s.tempo,
      hue: getMultiTrackHue(s.trackIndex),
      cx: padX + (col + 0.5) * cellW,
      cy: padY + (row + 0.5) * cellH,
      radius,
      startBeatIndex: s.startBeatIndex,
      beatCount: s.beatCount,
    });
  }
  return decks;
}

/**
 * Positions beats around each song's vinyl platter rim for the DJ Turntables visualizer.
 */
export function createMultiTurntablesPositioner(): LayoutPositioner {
  return (data, width, height) => {
    const count = data.beats.length;
    if (count <= 0) {
      return [];
    }
    const decks = computeTurntableDecks(data.beats, data.tracks, width, height);
    const deckByTrack = new Map<number, TurntableDeck>();
    for (const d of decks) {
      deckByTrack.set(d.trackIndex, d);
    }

    return data.beats.map((beat, i) => {
      const deck =
        deckByTrack.get(beat.trackIndex ?? 0) ?? decks[0] ?? null;
      if (!deck) {
        return { x: width * 0.5, y: height * 0.5 };
      }
      const localCount = Math.max(1, deck.beatCount);
      const localIdx = clampScalar(
        beat.localWhich ?? i - deck.startBeatIndex,
        0,
        Math.max(0, localCount - 1),
      );
      const angle = (localIdx / localCount) * Math.PI * 2 - Math.PI / 2;
      const rimR = deck.radius * 0.88;
      return {
        x: clampScalar(deck.cx + Math.cos(angle) * rimR, 0, width),
        y: clampScalar(deck.cy + Math.sin(angle) * rimR, 0, height),
      };
    });
  };
}

/**
 * Separates intra-deck loops (curving inward toward platter hub) from cross-deck
 * jump bridges (bowing smoothly across open space between decks).
 */
export function createMultiTurntablesControlPointResolver(): LayoutEdgeControlPointResolver {
  return ({ from, to, fromIndex, toIndex, data, center }) => {
    const width = center.x * 2;
    const height = center.y * 2;
    const decks = computeTurntableDecks(data.beats, data.tracks, width, height);
    const fromBeat = data.beats[fromIndex];
    const toBeat = data.beats[toIndex];
    const fromTrack = fromBeat?.trackIndex ?? 0;
    const toTrack = toBeat?.trackIndex ?? 0;

    const midX = (from.x + to.x) * 0.5;
    const midY = (from.y + to.y) * 0.5;

    if (fromTrack === toTrack) {
      const deck = decks.find((d) => d.trackIndex === fromTrack) ?? decks[0];
      if (!deck) {
        return [midX, midY];
      }
      return [
        midX * 0.5 + deck.cx * 0.5,
        midY * 0.5 + deck.cy * 0.5,
      ];
    }

    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const chord = Math.hypot(dx, dy);
    if (chord <= 1e-4) {
      return [midX, midY];
    }
    const sign = toIndex >= fromIndex ? -1 : 1;
    const arch = Math.min(76, Math.max(24, chord * 0.22));
    return [
      midX + (-dy / chord) * arch * sign,
      midY + (dx / chord) * arch * sign,
    ];
  };
}

/**
 * Partitions the perimeter circle into proportional colored arc slices per song
 * for the Circos Chord Wheel visualizer.
 */
export function computeChordWheelArcs(
  beats: readonly QuantumBase[],
  tracks: readonly TrackSliceMeta[] | undefined,
  width: number,
  height: number,
): ChordWheelArc[] {
  const slices = resolveTrackSlices(beats, tracks);
  const n = slices.length;
  if (n === 0 || width <= 0 || height <= 0) {
    return [];
  }
  const cx = width * 0.5;
  const cy = height * 0.5;
  const radius = Math.max(32, Math.min(width, height) * 0.36);

  if (n === 1) {
    const s = slices[0];
    return [
      {
        trackIndex: s.trackIndex,
        title: formatShortTrackLabel(s),
        tempo: s.tempo,
        hue: getMultiTrackHue(s.trackIndex),
        cx,
        cy,
        radius,
        startAngle: -Math.PI / 2,
        endAngle: Math.PI * 1.5 - 0.04,
        startBeatIndex: s.startBeatIndex,
        beatCount: s.beatCount,
      },
    ];
  }

  const gap = Math.min(0.14, (Math.PI * 0.36) / n);
  const usableTotal = Math.max(0.4, Math.PI * 2 - gap * n);
  const totalBeats = Math.max(
    1,
    slices.reduce((sum, s) => sum + Math.max(1, s.beatCount), 0),
  );
  const minFloor = Math.min(0.16, usableTotal / (n * 2));
  const flexSpan = Math.max(0, usableTotal - minFloor * n);

  const arcs: ChordWheelArc[] = [];
  let angle = -Math.PI / 2;
  for (const s of slices) {
    const span =
      minFloor + (Math.max(1, s.beatCount) / totalBeats) * flexSpan;
    arcs.push({
      trackIndex: s.trackIndex,
      title: formatShortTrackLabel(s),
      tempo: s.tempo,
      hue: getMultiTrackHue(s.trackIndex),
      cx,
      cy,
      radius,
      startAngle: angle,
      endAngle: angle + span,
      startBeatIndex: s.startBeatIndex,
      beatCount: s.beatCount,
    });
    angle += span + gap;
  }
  return arcs;
}

/**
 * Places each track's beats along its outer slice on the Chord Wheel ring.
 */
export function createMultiChordPositioner(): LayoutPositioner {
  return (data, width, height) => {
    const count = data.beats.length;
    if (count <= 0) {
      return [];
    }
    const arcs = computeChordWheelArcs(data.beats, data.tracks, width, height);
    const arcByTrack = new Map<number, ChordWheelArc>();
    for (const arc of arcs) {
      arcByTrack.set(arc.trackIndex, arc);
    }

    return data.beats.map((beat, i) => {
      const arc = arcByTrack.get(beat.trackIndex ?? 0) ?? arcs[0];
      if (!arc) {
        return { x: width * 0.5, y: height * 0.5 };
      }
      const localCount = Math.max(1, arc.beatCount);
      const localIdx = clampScalar(
        beat.localWhich ?? i - arc.startBeatIndex,
        0,
        Math.max(0, localCount - 1),
      );
      const frac = localCount > 1 ? localIdx / (localCount - 1) : 0.5;
      const theta = arc.startAngle + frac * (arc.endAngle - arc.startAngle);
      return {
        x: clampScalar(arc.cx + Math.cos(theta) * arc.radius, 0, width),
        y: clampScalar(arc.cy + Math.sin(theta) * arc.radius, 0, height),
      };
    });
  };
}

/**
 * Routes cross-song chords cleanly through the hollow center of the Chord Wheel,
 * while tucking same-song loops gently just inside the outer ring.
 */
export function createMultiChordControlPointResolver(): LayoutEdgeControlPointResolver {
  return ({ from, to, fromIndex, toIndex, data, center }) => {
    const fromTrack = data.beats[fromIndex]?.trackIndex ?? 0;
    const toTrack = data.beats[toIndex]?.trackIndex ?? 0;
    const midX = (from.x + to.x) * 0.5;
    const midY = (from.y + to.y) * 0.5;

    if (fromTrack === toTrack) {
      return [
        midX * 0.84 + center.x * 0.16,
        midY * 0.84 + center.y * 0.16,
      ];
    }
    return [
      midX * 0.22 + center.x * 0.78,
      midY * 0.22 + center.y * 0.78,
    ];
  };
}

/**
 * Resolves the active song slice and beat bounds around `focusBeat` for the
 * multi-song Rhythm Highway so beats from other songs never bleed into the active deck.
 */
export function resolveTrackBeatWindow(
  beats: readonly QuantumBase[],
  tracks: readonly TrackSliceMeta[] | undefined,
  beatIndex: number,
  focusBeatOverride?: number,
): MultiHighwayTrackWindow | null {
  if (beats.length === 0) {
    return null;
  }
  const slices = resolveTrackSlices(beats, tracks);
  if (slices.length === 0) {
    return null;
  }
  const safeIdx = clampScalar(
    beatIndex >= 0 ? beatIndex : 0,
    0,
    beats.length - 1,
  );
  const beatTrack = beats[safeIdx]?.trackIndex ?? 0;
  const slice =
    slices.find((s) => s.trackIndex === beatTrack) ??
    slices.find(
      (s) =>
        safeIdx >= s.startBeatIndex &&
        safeIdx < s.startBeatIndex + s.beatCount,
    ) ??
    slices[0];
  const focus =
    typeof focusBeatOverride === "number" && Number.isFinite(focusBeatOverride)
      ? focusBeatOverride
      : safeIdx;
  const sliceEnd = Math.min(
    beats.length - 1,
    slice.startBeatIndex + Math.max(0, slice.beatCount - 1),
  );
  return {
    trackIndex: slice.trackIndex,
    slice,
    startBeat: Math.max(
      slice.startBeatIndex,
      Math.floor(focus) - HIGHWAY_BEHIND_BEATS,
    ),
    endBeat: Math.min(sliceEnd, Math.ceil(focus) + HIGHWAY_AHEAD_BEATS),
  };
}

/**
 * Computes side-by-side Rock Band-style perspective highway trapezoids, angled
 * subtly inward toward the horizon for multi-song parallel scrolling.
 */
export function computeMultiBandHighwayDecks(
  beats: readonly QuantumBase[],
  tracks: readonly TrackSliceMeta[] | undefined,
  width: number,
  height: number,
): BandHighwayDeck[] {
  const slices = resolveTrackSlices(beats, tracks);
  const n = slices.length;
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
  const topY = Math.min(Math.max(42, height * 0.16), Math.max(42, height - 80));
  const bottomY = Math.max(topY + 48, height - 26);
  const hitY = topY + (bottomY - topY) * 0.84;

  return slices.map((s, i) => {
    const botCx = rowLeft + i * (bottomHalfW * 2 + gap) + bottomHalfW;
    const topCx = botCx + (width * 0.5 - botCx) * 0.22;
    return {
      trackIndex: s.trackIndex,
      title: formatShortTrackLabel(s),
      tempo: s.tempo,
      hue: getMultiTrackHue(s.trackIndex),
      topCx,
      botCx,
      topY,
      hitY,
      bottomY,
      topHalfW,
      bottomHalfW,
      startBeatIndex: s.startBeatIndex,
      beatCount: s.beatCount,
    };
  });
}

/**
 * Projects a beat offset (`deltaBeats`) onto an angled side-by-side Rock Band deck.
 */
export function projectBandHighwayNote(
  deltaBeats: number,
  laneIndex: number,
  deck: BandHighwayDeck,
): HighwayProjectedNote {
  const rawMax = 1 / (1 + HIGHWAY_AHEAD_BEATS * 0.15);
  const safeDelta = Math.max(-5, deltaBeats);
  const raw = 1 / (1 + safeDelta * 0.15);
  const depth = (raw - rawMax) / (1 - rawMax);
  const maxDepth =
    1 + (deck.bottomY - deck.hitY) / Math.max(1, deck.hitY - deck.topY);
  const visible =
    deltaBeats >= -HIGHWAY_BEHIND_BEATS &&
    deltaBeats <= HIGHWAY_AHEAD_BEATS &&
    depth >= 0 &&
    depth <= maxDepth;
  const clampedDepth = clampScalar(depth, 0, maxDepth);

  const y = deck.topY + clampedDepth * (deck.hitY - deck.topY);
  const yNorm = (y - deck.topY) / Math.max(1, deck.bottomY - deck.topY);
  const cx = deck.topCx + yNorm * (deck.botCx - deck.topCx);
  const halfW = deck.topHalfW + yNorm * (deck.bottomHalfW - deck.topHalfW);
  const laneWidth = (halfW * 2) / HIGHWAY_LANE_COUNT;
  const clampedLane = clampScalar(laneIndex, 0, HIGHWAY_LANE_COUNT - 1);
  const x = cx - halfW + (clampedLane + 0.5) * laneWidth;
  const scale = clampScalar(0.3 + 0.7 * clampedDepth, 0.24, 1.25);

  return { x, y, scale, laneWidth, depth: clampedDepth, visible };
}

/**
 * Resolves the scrolling focus beat for `deck`: returns `activeFocusBeat` for the
 * playing song, or locks standby decks to upcoming cross-song jump landings (falling back
 * to proportional beat sync).
 */
export function resolveBandDeckFocusBeat(
  deck: BandHighwayDeck,
  activeTrackIndex: number,
  activeFocusBeat: number,
  activeSlice: TrackSliceMeta,
  beats: readonly QuantumBase[],
  predictedJumps?: readonly PredictedJump[],
): number {
  if (deck.trackIndex === activeTrackIndex) {
    return activeFocusBeat;
  }

  if (predictedJumps && predictedJumps.length > 0) {
    let bestJump: PredictedJump | null = null;
    for (const jump of predictedJumps) {
      if (
        (beats[jump.fromIndex]?.trackIndex ?? 0) === activeTrackIndex &&
        (beats[jump.toIndex]?.trackIndex ?? 0) === deck.trackIndex &&
        jump.fromIndex >= activeFocusBeat - 0.5 &&
        (!bestJump || jump.fromIndex < bestJump.fromIndex)
      ) {
        bestJump = jump;
      }
    }
    if (bestJump) {
      return bestJump.toIndex - (bestJump.fromIndex - activeFocusBeat);
    }
  }

  const activeSliceEnd = Math.min(
    beats.length - 1,
    activeSlice.startBeatIndex + Math.max(0, activeSlice.beatCount - 1),
  );
  const scanStart = Math.max(
    activeSlice.startBeatIndex,
    Math.floor(activeFocusBeat),
  );
  const scanEnd = Math.min(
    activeSliceEnd,
    Math.ceil(activeFocusBeat) + HIGHWAY_AHEAD_BEATS,
  );
  for (let i = scanStart; i <= scanEnd; i += 1) {
    const neighbors = beats[i]?.neighbors;
    if (!neighbors) continue;
    for (const edge of neighbors) {
      if (!edge.deleted && (edge.dest.trackIndex ?? 0) === deck.trackIndex) {
        return edge.dest.which - (edge.src.which - activeFocusBeat);
      }
    }
  }

  const activeLocalFrac = clampScalar(
    (activeFocusBeat - activeSlice.startBeatIndex) /
      Math.max(1, activeSlice.beatCount - 1),
    0,
    1,
  );
  return deck.startBeatIndex + activeLocalFrac * Math.max(0, deck.beatCount - 1);
}

/**
 * Computes deterministic 2D base positions across each track's angled highway deck
 * for edge lookup and hover fallback.
 */
export function createMultiBandHighwayPositioner(): LayoutPositioner {
  return (data, width, height) => {
    const count = data.beats.length;
    if (count <= 0) {
      return [];
    }
    const decks = computeMultiBandHighwayDecks(
      data.beats,
      data.tracks,
      width,
      height,
    );
    const deckByTrack = new Map<number, BandHighwayDeck>();
    for (const d of decks) {
      deckByTrack.set(d.trackIndex, d);
    }
    const layout = computeHighwayLayout(data.beats);

    return data.beats.map((beat, i) => {
      const deck = deckByTrack.get(beat.trackIndex ?? 0) ?? decks[0];
      if (!deck) {
        return { x: width * 0.5, y: height * 0.5 };
      }
      const localCount = Math.max(1, deck.beatCount);
      const localIdx = clampScalar(
        beat.localWhich ?? i - deck.startBeatIndex,
        0,
        Math.max(0, localCount - 1),
      );
      const t = localCount > 1 ? localIdx / (localCount - 1) : 1;
      const y = deck.topY + t * (deck.hitY - deck.topY);
      const yNorm = (y - deck.topY) / Math.max(1, deck.bottomY - deck.topY);
      const cx = deck.topCx + yNorm * (deck.botCx - deck.topCx);
      const halfW = deck.topHalfW + yNorm * (deck.bottomHalfW - deck.topHalfW);
      const laneW = (halfW * 2) / HIGHWAY_LANE_COUNT;
      const lane = layout.lanes[i] ?? i % HIGHWAY_LANE_COUNT;
      return {
        x: clampScalar(cx - halfW + (lane + 0.5) * laneW, 0, width),
        y: clampScalar(y, 0, height),
      };
    });
  };
}

/**
 * Separates intra-deck loops along a deck from cross-deck arcs between parallel highways.
 */
export function createMultiBandHighwayControlPointResolver(): LayoutEdgeControlPointResolver {
  return ({ from, to, fromIndex, toIndex, data }) => {
    const midX = (from.x + to.x) * 0.5;
    const midY = (from.y + to.y) * 0.5;
    const fromTrack = data.beats[fromIndex]?.trackIndex ?? 0;
    const toTrack = data.beats[toIndex]?.trackIndex ?? 0;
    if (fromTrack !== toTrack) {
      const lift = Math.min(64, Math.max(20, Math.abs(to.x - from.x) * 0.25));
      return [midX, midY - lift];
    }
    const forward = toIndex >= fromIndex;
    const bow = Math.min(36, Math.max(12, Math.abs(to.y - from.y) * 0.22));
    return [midX + (forward ? bow : -bow), midY];
  };
}
