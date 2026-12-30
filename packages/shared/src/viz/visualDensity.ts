import { computeBeatColors } from "../engine/beatColors";
import type {
  Edge,
  QuantumBase,
  Segment,
  TrackSliceMeta,
  VisualSubbeatFeature,
  VisualSubbeats,
} from "../engine/types";

export type VisualDensity = 1 | 2 | 4 | 8 | 16 | 32 | 64 | 128;

export const VISUAL_DENSITY_OPTIONS: readonly VisualDensity[] = [
  1, 2, 4, 8, 16, 32, 64, 128,
];
export const DEFAULT_VISUAL_DENSITY: VisualDensity = 1;

/**
 * Computes the comet trail length (in rendered points) for a visual density preset,
 * starting at 8 points at 1x and adding +4 points per density level
 * (`8, 12, 16, 20, 24, 28, 32, 36` for `1x..128x`).
 */
export function resolveVisualTrailLength(density: VisualDensity): number {
  const level = Math.max(0, Math.round(Math.log2(Math.max(1, density))));
  return 8 + level * 4;
}

export interface VisualizationDataInput {
  beats: QuantumBase[];
  beatVisits: readonly number[];
  beatColors: readonly string[];
  edges: Edge[];
  lastBranchPoint: number;
  anchorEdgeId: number | null;
  userAnchorEdgeId: number | null;
  tracks?: TrackSliceMeta[];
  visualSubbeats?: VisualSubbeats;
}

export interface VisualDensityExpansion<TData extends VisualizationDataInput> {
  density: VisualDensity;
  data: TData;
  rawEdgeByVisualEdge: Map<Edge, Edge>;
  visualEdgeByRawEdge: Map<Edge, Edge>;
  syncVisits: () => void;
}

/**
 * Normalizes an unknown density value into one of the supported presets (`1`, `2`, `4`, `8`, `16`, `32`, `64`, or `128`).
 */
export function normalizeVisualDensity(value: unknown): VisualDensity {
  const num =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number.parseInt(value, 10)
        : Number.NaN;
  if (
    num === 2 ||
    num === 4 ||
    num === 8 ||
    num === 16 ||
    num === 32 ||
    num === 64 ||
    num === 128
  ) {
    return num;
  }
  return 1;
}

/**
 * Builds a synthetic `Segment` by averaging one or more backend quarter-beat feature items.
 */
function buildSubbeatSegmentFromFeatures(
  items: readonly VisualSubbeatFeature[],
  startIdx: number,
  count: number,
  startTime: number,
  duration: number,
  which: number,
): Segment {
  const pitches = new Array<number>(12).fill(0);
  const timbreLen = Math.max(4, items[startIdx]?.timbre.length ?? 4);
  const timbre = new Array<number>(timbreLen).fill(0);
  let loudnessStart = 0;
  let loudnessMax = Number.NEGATIVE_INFINITY;
  let validCount = 0;

  for (let offset = 0; offset < count; offset += 1) {
    const sample = items[startIdx + offset];
    if (!sample) {
      continue;
    }
    if (validCount === 0) {
      loudnessStart = sample.loudness_start;
    }
    if (sample.loudness_max > loudnessMax) {
      loudnessMax = sample.loudness_max;
    }
    for (let pc = 0; pc < 12; pc += 1) {
      pitches[pc] += sample.pitches[pc] ?? 0;
    }
    for (let t = 0; t < timbreLen; t += 1) {
      timbre[t] += sample.timbre[t] ?? 0;
    }
    validCount += 1;
  }

  if (validCount > 1) {
    // Re-normalize averaged pitches so dominant pitch class remains 1.0 when non-zero.
    let maxPitch = 0;
    for (let pc = 0; pc < 12; pc += 1) {
      pitches[pc] /= validCount;
      if (pitches[pc] > maxPitch) {
        maxPitch = pitches[pc];
      }
    }
    if (maxPitch > 0) {
      for (let pc = 0; pc < 12; pc += 1) {
        pitches[pc] /= maxPitch;
      }
    }
    for (let t = 0; t < timbreLen; t += 1) {
      timbre[t] /= validCount;
    }
  } else if (validCount === 0) {
    loudnessMax = 0;
  }

  return {
    start: startTime,
    duration,
    confidence: 1,
    loudness_start: loudnessStart,
    loudness_max: Number.isFinite(loudnessMax) ? loudnessMax : loudnessStart,
    loudness_max_time: 0,
    pitches,
    timbre,
    which,
  };
}

/**
 * Resolves the highest visual density (`1`, `2`, `4`, `8`, `16`, `32`, `64`, or `128`) backed by real
 * `visualSubbeats` data for `beatCount` beats without exceeding `requested`.
 */
export function resolveEffectiveVisualDensity(
  requested: VisualDensity,
  beatCount: number,
  visualSubbeats?: VisualSubbeats,
): VisualDensity {
  if (requested === 1 || beatCount <= 0 || !visualSubbeats) {
    return 1;
  }
  const available = visualSubbeats.subdivisions;
  if (
    (available !== 2 &&
      available !== 4 &&
      available !== 8 &&
      available !== 16 &&
      available !== 32 &&
      available !== 64 &&
      available !== 128) ||
    visualSubbeats.items.length !== beatCount * available
  ) {
    return 1;
  }
  if (available >= requested) {
    return requested;
  }
  return available;
}

/**
 * Expands raw 1x engine visualization data into `density`x visual nodes (2x or 4x)
 * when the track contains matching `visualSubbeats` analysis data; otherwise returns
 * the raw 1x data unchanged.
 */
export function expandVisualizationData<TData extends VisualizationDataInput>(
  rawData: TData,
  requestedDensity: VisualDensity,
): VisualDensityExpansion<TData> {
  const density = resolveEffectiveVisualDensity(
    requestedDensity,
    rawData.beats.length,
    rawData.visualSubbeats,
  );
  if (density === 1 || rawData.beats.length === 0 || !rawData.visualSubbeats) {
    return {
      density: 1,
      data: rawData,
      rawEdgeByVisualEdge: new Map(),
      visualEdgeByRawEdge: new Map(),
      syncVisits: () => {},
    };
  }

  const rawBeats = rawData.beats;
  const rawCount = rawBeats.length;
  const visualCount = rawCount * density;
  const subbeats = rawData.visualSubbeats;
  const featureStride = subbeats.subdivisions / density;

  const visualBeats: QuantumBase[] = new Array(visualCount);
  const allVisualSegments: Segment[] = [];
  let hasAnySegments = false;

  for (let b = 0; b < rawCount; b += 1) {
    const rawBeat = rawBeats[b];
    const subDuration = rawBeat.duration / density;

    for (let s = 0; s < density; s += 1) {
      const v = b * density + s;
      const subStart = rawBeat.start + subDuration * s;
      const featureStartIdx = b * subbeats.subdivisions + s * featureStride;
      const syntheticSeg = buildSubbeatSegmentFromFeatures(
        subbeats.items,
        featureStartIdx,
        featureStride,
        subStart,
        subDuration,
        v,
      );
      const overlappingSegments: Segment[] = [syntheticSeg];
      allVisualSegments.push(syntheticSeg);
      hasAnySegments = true;

      visualBeats[v] = {
        start: subStart,
        duration: subDuration,
        confidence: rawBeat.confidence,
        which: v,
        trackIndex: rawBeat.trackIndex,
        localWhich:
          rawBeat.localWhich !== undefined
            ? rawBeat.localWhich * density + s
            : undefined,
        trackBeatCount:
          rawBeat.trackBeatCount !== undefined
            ? rawBeat.trackBeatCount * density
            : undefined,
        prev: null,
        next: null,
        parent: rawBeat.parent,
        indexInParent:
          rawBeat.indexInParent !== undefined
            ? rawBeat.indexInParent * density + s
            : undefined,
        overlappingSegments,
        oseg: overlappingSegments[0] ?? rawBeat.oseg ?? null,
        neighbors: [],
        allNeighbors: [],
        reach: rawBeat.reach,
      };
    }
  }

  for (let v = 0; v < visualCount; v += 1) {
    visualBeats[v].prev = v > 0 ? visualBeats[v - 1] : null;
    visualBeats[v].next = v < visualCount - 1 ? visualBeats[v + 1] : null;
  }

  const rawEdgeByVisualEdge = new Map<Edge, Edge>();
  const visualEdgeByRawEdge = new Map<Edge, Edge>();
  const visualEdges: Edge[] = [];

  for (const rawEdge of rawData.edges) {
    const srcIdx = rawEdge.src.which * density;
    const destIdx = rawEdge.dest.which * density;
    const srcBeat = visualBeats[srcIdx];
    const destBeat = visualBeats[destIdx];
    if (!srcBeat || !destBeat) {
      continue;
    }
    const visualEdge: Edge = {
      ...rawEdge,
      src: srcBeat,
      dest: destBeat,
    };
    rawEdgeByVisualEdge.set(visualEdge, rawEdge);
    visualEdgeByRawEdge.set(rawEdge, visualEdge);
    visualEdges.push(visualEdge);
  }

  // Attach remapped neighbor lists onto each primary beat slot so hover previews work.
  for (let b = 0; b < rawCount; b += 1) {
    const rawBeat = rawBeats[b];
    const primary = visualBeats[b * density];
    for (const rawNeighbor of rawBeat.neighbors) {
      const mapped = visualEdgeByRawEdge.get(rawNeighbor);
      if (mapped) {
        primary.neighbors.push(mapped);
      }
    }
    for (const rawNeighbor of rawBeat.allNeighbors) {
      const mapped = visualEdgeByRawEdge.get(rawNeighbor);
      if (mapped) {
        primary.allNeighbors.push(mapped);
      }
    }
  }

  const visualBeatVisits = new Array<number>(visualCount).fill(0);
  const syncVisits = () => {
    const source = rawData.beatVisits;
    for (let b = 0; b < rawCount; b += 1) {
      const visits = source[b] ?? 0;
      const base = b * density;
      for (let s = 0; s < density; s += 1) {
        visualBeatVisits[base + s] = visits;
      }
    }
  };
  syncVisits();

  const visualBeatColors = hasAnySegments
    ? computeBeatColors(visualBeats, allVisualSegments)
    : Array.from({ length: visualCount }, (_, v) => {
        const rawIdx = Math.floor(v / density);
        return rawData.beatColors[rawIdx] ?? "#333333";
      });

  const visualTracks = rawData.tracks
    ? rawData.tracks.map((track) => ({
        ...track,
        startBeatIndex: track.startBeatIndex * density,
        beatCount: track.beatCount * density,
      }))
    : undefined;

  const expandedData: TData = {
    ...rawData,
    beats: visualBeats,
    beatVisits: visualBeatVisits,
    beatColors: visualBeatColors,
    edges: visualEdges,
    lastBranchPoint:
      rawData.lastBranchPoint >= 0 ? rawData.lastBranchPoint * density : -1,
    ...(visualTracks ? { tracks: visualTracks } : {}),
  };

  return {
    density,
    data: expandedData,
    rawEdgeByVisualEdge,
    visualEdgeByRawEdge,
    syncVisits,
  };
}
