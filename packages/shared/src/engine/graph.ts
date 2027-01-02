import { buildCoverSyncCrossEdges } from "./coverSync";
import {
  buildTimeSignatureBranchGrid,
  buildTimeSignatureCrossEdges,
  clampTimeSignatureTrackOffset,
  DEFAULT_TIME_SIGNATURE_BRANCH_MODE,
  normalizeTimeSignatureBranchMode,
  resolveTimeSignatureBeatPosition,
  resolveTimeSignatureBranchStepBeats,
} from "./timeSignatureBranching";
import {
  BarAlignmentMode,
  Edge,
  JukeboxConfig,
  JukeboxGraphState,
  QuantumBase,
  Segment,
  TimeSignatureBranchMode,
  TrackAnalysis,
} from "./types";

const TIMBRE_WEIGHT = 1;
const PITCH_WEIGHT = 10;
const LOUD_START_WEIGHT = 1;
const LOUD_MAX_WEIGHT = 1;
const DURATION_WEIGHT = 100;
const CONFIDENCE_WEIGHT = 1;

export const DEFAULT_MIN_LONG_BRANCH_PERCENT = 20;
export const DEFAULT_BAR_ALIGNMENT_MODE: BarAlignmentMode = "strict";

// Asymmetric diagonal phrase-context window: weighted slightly forward so what
// plays immediately after a jump dominates perceived smoothness, while -1
// guards harmonic entry into the jump point.
export const CONTEXT_WINDOW_OFFSETS = [-1, 0, 1, 2] as const;
export const CONTEXT_WINDOW_WEIGHTS = [0.2, 0.35, 0.25, 0.2] as const;
const CONTEXT_DURATION_MISMATCH_TOLERANCE = 0.2;
const CONTEXT_DURATION_MISMATCH_SCALE = 100;
const CONTEXT_DURATION_MISMATCH_MAX_PENALTY = 40;
const CONTEXT_MATRIX_MAX_BEATS = 2000;

/**
 * Normalizes a bar alignment mode string, defaulting unknown values to "strict".
 */
export function normalizeBarAlignmentMode(mode?: string): BarAlignmentMode {
  if (mode === "custom" || mode === "context") {
    return mode;
  }
  return DEFAULT_BAR_ALIGNMENT_MODE;
}

// Floor and ceiling for a threshold a user or a stored param can pin. The floor
// is unrelated to the sweep floor of 10 in computeDefaultThreshold: a computed
// default can never land below 10, but 2..9 are meaningful pins. The ceiling
// mirrors the default maxBranchThreshold, above which a threshold saturates
// because edges are only precalculated that far; the two are kept equal by
// convention rather than by construction.
export const MIN_THRESHOLD = 2;
export const MAX_THRESHOLD = 80;
export const MIN_MAX_BRANCHES = 1;
export const MAX_MAX_BRANCHES = 512;

// Clamps maxBranches to a valid integer in [MIN_MAX_BRANCHES, MAX_MAX_BRANCHES].
export function clampMaxBranches(raw: number): number {
  if (!Number.isFinite(raw)) {
    return 8;
  }
  return Math.max(MIN_MAX_BRANCHES, Math.min(MAX_MAX_BRANCHES, Math.round(raw)));
}

// Reads a pinned threshold from a URL param or a stored config value. Auto is
// the ground state, so anything that is not a usable pin — missing, unparseable,
// negative, or below the floor — reads as null rather than as an error. Values
// above the ceiling clamp, so the number that is reported is the number that acts.
export function parsePinnedThreshold(raw: unknown): number | null {
  let parsed = Number.NaN;
  if (typeof raw === "string") {
    parsed = Number.parseInt(raw, 10);
  } else if (typeof raw === "number") {
    parsed = Math.round(raw);
  }
  if (!Number.isFinite(parsed) || parsed < MIN_THRESHOLD) {
    return null;
  }
  return Math.min(parsed, MAX_THRESHOLD);
}

export function calculateMinLongBranch(
  totalBeats: number,
  percent = DEFAULT_MIN_LONG_BRANCH_PERCENT,
): number {
  const resolvedPercent =
    Number.isFinite(percent) && percent > 0
      ? Math.min(percent, 100)
      : DEFAULT_MIN_LONG_BRANCH_PERCENT;
  return Math.floor((Math.max(0, totalBeats) * resolvedPercent) / 100);
}

/**
 * Converts a maximum jump percentage into a beat-distance cap (0 means unlimited).
 */
export function calculateMaxLongBranch(
  totalBeats: number,
  percent = 0,
): number {
  if (!Number.isFinite(percent) || percent <= 0 || percent >= 100) {
    return 0;
  }
  return Math.max(1, Math.floor((Math.max(0, totalBeats) * percent) / 100));
}

function euclideanDistance(v1: number[], v2: number[]): number {
  let sum = 0;
  for (let i = 0; i < v1.length; i += 1) {
    const delta = v2[i] - v1[i];
    sum += delta * delta;
  }
  return Math.sqrt(sum);
}

function getSegmentDistance(
  seg1: Segment,
  seg2: Segment,
  durationScale = 1,
): number {
  const timbre = euclideanDistance(seg1.timbre, seg2.timbre);
  const pitch = euclideanDistance(seg1.pitches, seg2.pitches);
  const loudStart = Math.abs(seg1.loudness_start - seg2.loudness_start);
  const loudMax = Math.abs(seg1.loudness_max - seg2.loudness_max);
  const duration = Math.abs(seg1.duration - seg2.duration * durationScale);
  const confidence = Math.abs(seg1.confidence - seg2.confidence);
  return (
    timbre * TIMBRE_WEIGHT +
    pitch * PITCH_WEIGHT +
    loudStart * LOUD_START_WEIGHT +
    loudMax * LOUD_MAX_WEIGHT +
    duration * DURATION_WEIGHT +
    confidence * CONFIDENCE_WEIGHT
  );
}

/**
 * Returns true when two beats belong to different tracks in a multi-track mix.
 */
function isCrossTrackPair(q1: QuantumBase, q2: QuantumBase): boolean {
  return (
    q1.trackIndex !== undefined &&
    q2.trackIndex !== undefined &&
    q1.trackIndex !== q2.trackIndex
  );
}

/**
 * Returns true when an analysis spans multiple merged tracks.
 */
function isMultiTrackAnalysis(analysis: TrackAnalysis): boolean {
  if (analysis.tracks && analysis.tracks.length >= 2) {
    return true;
  }
  let firstTrackIndex: number | undefined;
  for (const beat of analysis.beats) {
    if (beat.trackIndex === undefined) {
      continue;
    }
    if (firstTrackIndex === undefined) {
      firstTrackIndex = beat.trackIndex;
    } else if (beat.trackIndex !== firstTrackIndex) {
      return true;
    }
  }
  return false;
}

// The branch distance between two beats: segment likeness plus 100 when their positions in the bar differ.
export function beatPairDistance(
  q1: QuantumBase,
  q2: QuantumBase,
  ignoreBarPositionPenalty = false,
): number {
  if (q1.overlappingSegments.length === 0) {
    return Number.POSITIVE_INFINITY;
  }
  const isCrossTrack = isCrossTrackPair(q1, q2);
  // Normalize segment durations by beat length ratio when comparing across
  // tracks so remixes at different BPMs are not penalized for tempo differences.
  const durationScale =
    isCrossTrack && q1.duration > 0 && q2.duration > 0
      ? q1.duration / q2.duration
      : 1;
  let sum = 0;
  for (let j = 0; j < q1.overlappingSegments.length; j += 1) {
    const seg1 = q1.overlappingSegments[j];
    let distance = 100;
    if (j < q2.overlappingSegments.length) {
      const seg2 = q2.overlappingSegments[j];
      if (seg1.which !== seg2.which) {
        distance = getSegmentDistance(seg1, seg2, durationScale);
      }
    }
    sum += distance;
  }
  const pdistance =
    ignoreBarPositionPenalty ||
    (q1.indexInParent !== undefined &&
      q2.indexInParent !== undefined &&
      q1.indexInParent === q2.indexInParent)
      ? 0
      : 100;
  return sum / q1.overlappingSegments.length + pdistance;
}

/**
 * Penalizes large same-track beat-duration mismatches in phrase-context mode so
 * short additive subdivisions do not jump onto longer dotted beats.
 */
function sameTrackBeatDurationPenalty(q1: QuantumBase, q2: QuantumBase): number {
  if (isCrossTrackPair(q1, q2)) {
    return 0;
  }
  if (q1.duration <= 0 || q2.duration <= 0) {
    return 0;
  }
  const maxDuration = Math.max(q1.duration, q2.duration);
  const ratioDelta = Math.abs(q1.duration - q2.duration) / maxDuration;
  if (ratioDelta <= CONTEXT_DURATION_MISMATCH_TOLERANCE) {
    return 0;
  }
  return Math.min(
    CONTEXT_DURATION_MISMATCH_MAX_PENALTY,
    (ratioDelta - CONTEXT_DURATION_MISMATCH_TOLERANCE) *
      CONTEXT_DURATION_MISMATCH_SCALE,
  );
}

/**
 * Creates a lazily cached bar-agnostic beat distance lookup for phrase-context
 * diagonal scoring so overlapping window queries avoid redundant work.
 */
function createRawDistanceLookup(
  quanta: readonly QuantumBase[],
): (i: number, j: number) => number {
  const n = quanta.length;
  if (n > CONTEXT_MATRIX_MAX_BEATS) {
    return (i: number, j: number) =>
      beatPairDistance(quanta[i], quanta[j], true);
  }
  // Sentinel -1 marks uncomputed entries; valid distances are always >= 0 or Infinity.
  const cache = new Float64Array(n * n).fill(-1);
  return (i: number, j: number): number => {
    const idx = i * n + j;
    const cached = cache[idx];
    if (cached !== -1) {
      return cached;
    }
    const dist = beatPairDistance(quanta[i], quanta[j], true);
    cache[idx] = dist;
    return dist;
  };
}

/**
 * Computes bar-agnostic similarity between two beats using a weighted diagonal
 * window of surrounding beats so odd, shifting, or polyrhythmic meters align by
 * musical phrase context without relying on analyzed bar positions.
 */
export function contextBeatPairDistance(
  quanta: readonly QuantumBase[],
  indexA: number,
  indexB: number,
  rawDistanceAt?: (i: number, j: number) => number,
): number {
  const n = quanta.length;
  if (
    indexA < 0 ||
    indexA >= n ||
    indexB < 0 ||
    indexB >= n ||
    indexA === indexB
  ) {
    return Number.POSITIVE_INFINITY;
  }
  const qA = quanta[indexA];
  const qB = quanta[indexB];
  if (qA.overlappingSegments.length === 0) {
    return Number.POSITIVE_INFINITY;
  }
  const lookup =
    rawDistanceAt ??
    ((i: number, j: number) => beatPairDistance(quanta[i], quanta[j], true));
  const centerDist = lookup(indexA, indexB);
  if (!Number.isFinite(centerDist)) {
    return Number.POSITIVE_INFINITY;
  }

  let weightedSum = 0;
  let weightTotal = 0;
  for (let w = 0; w < CONTEXT_WINDOW_OFFSETS.length; w += 1) {
    const offset = CONTEXT_WINDOW_OFFSETS[w];
    const ii = indexA + offset;
    const jj = indexB + offset;
    if (ii < 0 || ii >= n || jj < 0 || jj >= n) {
      continue;
    }
    const qi = quanta[ii];
    const qj = quanta[jj];
    // Keep phrase context strictly inside each endpoint's own track slice.
    if (qi.trackIndex !== qA.trackIndex || qj.trackIndex !== qB.trackIndex) {
      continue;
    }
    const baseDist = offset === 0 ? centerDist : lookup(ii, jj);
    if (!Number.isFinite(baseDist)) {
      continue;
    }
    const weight = CONTEXT_WINDOW_WEIGHTS[w];
    weightedSum += weight * (baseDist + sameTrackBeatDurationPenalty(qi, qj));
    weightTotal += weight;
  }

  return weightTotal > 0 ? weightedSum / weightTotal : Number.POSITIVE_INFINITY;
}

/**
 * Precomputes each beat's 0-based position within a custom time-signature bar
 * so every beat in an odd meter (e.g. beats 1..7 of 7/4) can branch to its
 * matching bar position without restricting branches to downbeats only.
 */
function buildCustomBarPositions(
  quanta: readonly QuantumBase[],
  numerator?: number,
  denominator?: number,
  trackOffsets?: readonly number[],
  useCoverSync = false,
): Int32Array {
  const positions = new Int32Array(quanta.length);
  for (let i = 0; i < quanta.length; i += 1) {
    positions[i] = resolveTimeSignatureBeatPosition(quanta, quanta[i], {
      numerator,
      denominator,
      trackOffsets,
      useCoverSync,
    });
  }
  return positions;
}

export type BeatPairMatch = {
  distance: number;
  // Branch-stats scale: 100 at distance 0, 0 at MAX_THRESHOLD or beyond.
  percent: number;
  sameBarPosition: boolean;
  quality: "good" | "fair" | "poor";
};

const GOOD_MATCH_PERCENT = 50;
const FAIR_MATCH_PERCENT = 25;

export function beatPairMatch(q1: QuantumBase, q2: QuantumBase): BeatPairMatch {
  const distance = beatPairDistance(q1, q2);
  const percent = Number.isFinite(distance)
    ? Math.round(Math.max(0, 1 - distance / MAX_THRESHOLD) * 100)
    : 0;
  const sameBarPosition =
    q1.indexInParent !== undefined && q1.indexInParent === q2.indexInParent;
  let quality: BeatPairMatch["quality"] = "poor";
  if (sameBarPosition && percent >= GOOD_MATCH_PERCENT) {
    quality = "good";
  } else if (sameBarPosition && percent >= FAIR_MATCH_PERCENT) {
    quality = "fair";
  }
  return { distance, percent, sameBarPosition, quality };
}

type EdgeFilter = "all" | "same-track" | "cross-track";

/**
 * Precomputes nearest-neighbor edges for a single beat, keeping separate
 * same-track and cross-track pools in multi-track mixes when same-song
 * branches are allowed so same-song matches cannot crowd out cross-song ones.
 */
function calculateNearestNeighborsForQuantum(
  quanta: QuantumBase[],
  maxNeighbors: number,
  maxThreshold: number,
  q1: QuantumBase,
  allEdges: Edge[],
  crossTrackOnly = false,
  isMultiTrack = false,
  sameTrackOnly = false,
  allowedBeatIndices?: ReadonlySet<number>,
  barAlignmentMode: BarAlignmentMode = DEFAULT_BAR_ALIGNMENT_MODE,
  customBarPositions?: Int32Array,
  rawDistanceAt?: (i: number, j: number) => number,
) {
  if (
    q1.overlappingSegments.length === 0 ||
    (allowedBeatIndices && !allowedBeatIndices.has(q1.which))
  ) {
    q1.allNeighbors = [];
    return;
  }

  const separatePools = isMultiTrack && !crossTrackOnly && !sameTrackOnly;
  const ignoreBarPositionPenalty = Boolean(allowedBeatIndices);
  const edges: Edge[] = [];
  const crossEdges: Edge[] = [];

  for (let i = 0; i < quanta.length; i += 1) {
    if (i === q1.which) {
      continue;
    }

    const q2 = quanta[i];
    if (allowedBeatIndices && !allowedBeatIndices.has(q2.which)) {
      continue;
    }
    const isCrossTrack = isCrossTrackPair(q1, q2);
    if (
      crossTrackOnly &&
      q1.trackIndex !== undefined &&
      q2.trackIndex !== undefined &&
      !isCrossTrack
    ) {
      continue;
    }
    if (sameTrackOnly && isCrossTrack) {
      continue;
    }
    let totalDistance: number;
    if (barAlignmentMode === "context") {
      totalDistance = contextBeatPairDistance(
        quanta,
        q1.which,
        q2.which,
        rawDistanceAt,
      );
    } else if (
      !ignoreBarPositionPenalty &&
      barAlignmentMode === "custom" &&
      customBarPositions
    ) {
      const barPenalty =
        customBarPositions[q1.which] === customBarPositions[q2.which] ? 0 : 100;
      if (barPenalty >= maxThreshold) {
        continue;
      }
      totalDistance = beatPairDistance(q1, q2, true) + barPenalty;
    } else {
      totalDistance = beatPairDistance(q1, q2, ignoreBarPositionPenalty);
    }
    if (totalDistance < maxThreshold) {
      const edge: Edge = {
        id: -1,
        src: q1,
        dest: q2,
        distance: totalDistance,
        deleted: false,
      };
      if (separatePools && isCrossTrack) {
        crossEdges.push(edge);
      } else {
        edges.push(edge);
      }
    }
  }

  edges.sort((a, b) => a.distance - b.distance);

  q1.allNeighbors = [];
  for (let i = 0; i < maxNeighbors && i < edges.length; i += 1) {
    const edge = edges[i];
    edge.id = allEdges.length;
    allEdges.push(edge);
    q1.allNeighbors.push(edge);
  }

  if (separatePools) {
    crossEdges.sort((a, b) => a.distance - b.distance);
    for (let i = 0; i < maxNeighbors && i < crossEdges.length; i += 1) {
      const edge = crossEdges[i];
      edge.id = allEdges.length;
      allEdges.push(edge);
      q1.allNeighbors.push(edge);
    }
  }
}

const cachedNeighborParams = new WeakMap<
  QuantumBase[],
  {
    maxNeighbors: number;
    maxThreshold: number;
    crossTrackOnly: boolean;
    isMultiTrack: boolean;
    coverSync: boolean;
    timeSignatureBranching: boolean;
    timeSignatureBranchMode: TimeSignatureBranchMode;
    timeSignatureStepBeats: number;
    timeSignatureSimilarityRestrict: boolean;
    timeSignatureSimilarityStepBeats: number;
    timeSignatureOffsetsKey: string;
    barAlignmentMode: BarAlignmentMode;
    customBarStepBeats: number;
    eligibleBeatCount?: number;
  }
>();

function precalculateNearestNeighbors(
  quanta: QuantumBase[],
  maxNeighbors: number,
  maxThreshold: number,
  allEdges: Edge[],
  crossTrackOnly = false,
  isMultiTrack = false,
  coverSync = false,
  timeSignatureBranching = false,
  timeSignatureBranchMode: TimeSignatureBranchMode = DEFAULT_TIME_SIGNATURE_BRANCH_MODE,
  timeSignatureNumerator?: number,
  timeSignatureDenominator?: number,
  timeSignatureTrackOffsets?: readonly number[],
  timeSignatureSimilarityRestrict = false,
  timeSignatureSimilarityNumerator?: number,
  timeSignatureSimilarityDenominator?: number,
  barAlignmentMode: BarAlignmentMode = DEFAULT_BAR_ALIGNMENT_MODE,
): number | undefined {
  if (quanta.length === 0) {
    return undefined;
  }
  const normalizedMode = normalizeTimeSignatureBranchMode(
    timeSignatureBranchMode,
  );
  const normalizedBarAlignmentMode = normalizeBarAlignmentMode(barAlignmentMode);
  const timeSignatureStepBeats = timeSignatureBranching
    ? resolveTimeSignatureBranchStepBeats(
        timeSignatureNumerator,
        timeSignatureDenominator,
      )
    : 0;
  const timeSignatureSimilarityStepBeats = timeSignatureSimilarityRestrict
    ? resolveTimeSignatureBranchStepBeats(
        timeSignatureSimilarityNumerator,
        timeSignatureSimilarityDenominator,
      )
    : 0;
  const customBarStepBeats =
    normalizedBarAlignmentMode === "custom"
      ? resolveTimeSignatureBranchStepBeats(
          timeSignatureSimilarityNumerator,
          timeSignatureSimilarityDenominator,
        )
      : 0;
  const timeSignatureOffsetsKey =
    timeSignatureBranching ||
    timeSignatureSimilarityRestrict ||
    normalizedBarAlignmentMode === "custom"
      ? (timeSignatureTrackOffsets ?? [])
          .map((offset) => clampTimeSignatureTrackOffset(offset))
          .join(",")
      : "";
  const cached = cachedNeighborParams.get(quanta);
  // Reuse precalculated neighbors when they were manually seeded (no cache entry)
  // or when the neighbor cap, distance ceiling, and multi-track modes match.
  const paramsMatch =
    cached !== undefined &&
    cached.maxNeighbors === maxNeighbors &&
    cached.maxThreshold === maxThreshold &&
    cached.crossTrackOnly === crossTrackOnly &&
    cached.isMultiTrack === isMultiTrack &&
    cached.coverSync === coverSync &&
    cached.timeSignatureBranching === timeSignatureBranching &&
    cached.timeSignatureBranchMode === normalizedMode &&
    cached.timeSignatureStepBeats === timeSignatureStepBeats &&
    cached.timeSignatureSimilarityRestrict === timeSignatureSimilarityRestrict &&
    cached.timeSignatureSimilarityStepBeats ===
      timeSignatureSimilarityStepBeats &&
    cached.timeSignatureOffsetsKey === timeSignatureOffsetsKey &&
    cached.barAlignmentMode === normalizedBarAlignmentMode &&
    cached.customBarStepBeats === customBarStepBeats;
  const canReuseCached =
    paramsMatch || (!cached && quanta[0].allNeighbors.length > 0);
  if (canReuseCached) {
    allEdges.length = 0;
    for (const q of quanta) {
      for (const edge of q.allNeighbors) {
        allEdges.push(edge);
      }
    }
    return cached?.eligibleBeatCount;
  }
  allEdges.length = 0;
  let eligibleBeatCount: number | undefined;
  const rawDistanceAt =
    normalizedBarAlignmentMode === "context"
      ? createRawDistanceLookup(quanta)
      : undefined;
  const customBarPositions =
    normalizedBarAlignmentMode === "custom" && !timeSignatureSimilarityRestrict
      ? buildCustomBarPositions(
          quanta,
          timeSignatureSimilarityNumerator,
          timeSignatureSimilarityDenominator,
          timeSignatureTrackOffsets,
          isMultiTrack && coverSync,
        )
      : undefined;
  if (
    isMultiTrack &&
    timeSignatureBranching &&
    normalizedMode === "overwrite"
  ) {
    // Overwrite similarity-based cross-track edges with time-signature
    // boundary cross-track edges while keeping same-track branches unless
    // crossTrackOnly is enabled.
    const timeSigEdgesByBeat = buildTimeSignatureCrossEdges(quanta, {
      numerator: timeSignatureNumerator,
      denominator: timeSignatureDenominator,
      trackOffsets: timeSignatureTrackOffsets,
      useCoverSync: coverSync,
    });
    for (const q of quanta) {
      if (crossTrackOnly) {
        q.allNeighbors = [];
      } else {
        calculateNearestNeighborsForQuantum(
          quanta,
          maxNeighbors,
          maxThreshold,
          q,
          allEdges,
          false,
          true,
          true,
          undefined,
          normalizedBarAlignmentMode,
          customBarPositions,
          rawDistanceAt,
        );
      }
      const edges = timeSigEdgesByBeat.get(q.which) ?? [];
      for (const edge of edges) {
        edge.id = allEdges.length;
        allEdges.push(edge);
        q.allNeighbors.push(edge);
      }
    }
  } else {
    const restrictGrid = timeSignatureSimilarityRestrict
      ? buildTimeSignatureBranchGrid(quanta, {
          numerator: timeSignatureSimilarityNumerator,
          denominator: timeSignatureSimilarityDenominator,
          trackOffsets: timeSignatureTrackOffsets,
          useCoverSync: isMultiTrack && coverSync,
        })
      : null;
    const allowedBeatIndices = restrictGrid?.boundaryBeatIndices;
    eligibleBeatCount = allowedBeatIndices?.size;

    if (isMultiTrack && coverSync) {
      const coverEdgesByBeat = buildCoverSyncCrossEdges(quanta, maxThreshold);
      for (const q of quanta) {
        if (
          crossTrackOnly ||
          (allowedBeatIndices && !allowedBeatIndices.has(q.which))
        ) {
          q.allNeighbors = [];
        } else {
          calculateNearestNeighborsForQuantum(
            quanta,
            maxNeighbors,
            maxThreshold,
            q,
            allEdges,
            false,
            true,
            true,
            allowedBeatIndices,
            normalizedBarAlignmentMode,
            customBarPositions,
            rawDistanceAt,
          );
        }
        if (allowedBeatIndices && !allowedBeatIndices.has(q.which)) {
          continue;
        }
        const coverEdges = coverEdgesByBeat.get(q.which) ?? [];
        for (const edge of coverEdges) {
          if (allowedBeatIndices && !allowedBeatIndices.has(edge.dest.which)) {
            continue;
          }
          edge.id = allEdges.length;
          allEdges.push(edge);
          q.allNeighbors.push(edge);
        }
      }
    } else {
      for (const q of quanta) {
        calculateNearestNeighborsForQuantum(
          quanta,
          maxNeighbors,
          maxThreshold,
          q,
          allEdges,
          crossTrackOnly,
          isMultiTrack,
          false,
          allowedBeatIndices,
          normalizedBarAlignmentMode,
          customBarPositions,
          rawDistanceAt,
        );
      }
    }
    if (isMultiTrack && timeSignatureBranching && normalizedMode === "combine") {
      // Layer auto-created time-signature bar edges using their own signature
      // grid onto the similarity neighbor pool without duplicating edges or
      // distorting auto-threshold sweeps.
      const autoGrid = buildTimeSignatureBranchGrid(quanta, {
        numerator: timeSignatureNumerator,
        denominator: timeSignatureDenominator,
        trackOffsets: timeSignatureTrackOffsets,
        useCoverSync: coverSync,
      });
      for (const q of quanta) {
        const tsEdges = autoGrid.edgesByBeat.get(q.which) ?? [];
        for (const tsEdge of tsEdges) {
          const existing = q.allNeighbors.find(
            (edge) => edge.dest.which === tsEdge.dest.which,
          );
          if (existing) {
            existing.timeSignature = true;
            continue;
          }
          const rawDist = beatPairDistance(tsEdge.src, tsEdge.dest, true);
          tsEdge.distance = Number.isFinite(rawDist)
            ? Math.max(0, Math.min(maxThreshold, rawDist))
            : maxThreshold;
          tsEdge.timeSignature = true;
          tsEdge.timeSignatureForced = true;
          tsEdge.id = allEdges.length;
          allEdges.push(tsEdge);
          q.allNeighbors.push(tsEdge);
        }
      }
    }
  }
  cachedNeighborParams.set(quanta, {
    maxNeighbors,
    maxThreshold,
    crossTrackOnly,
    isMultiTrack,
    coverSync,
    timeSignatureBranching,
    timeSignatureBranchMode: normalizedMode,
    timeSignatureStepBeats,
    timeSignatureSimilarityRestrict,
    timeSignatureSimilarityStepBeats,
    timeSignatureOffsetsKey,
    barAlignmentMode: normalizedBarAlignmentMode,
    customBarStepBeats,
    eligibleBeatCount,
  });
  return eligibleBeatCount;
}

/**
 * Computes branch beat-distance and forward/backward direction.
 *
 * In single-track mode, uses raw beat index delta. In multi-track mode,
 * normalizes both same-track and cross-track endpoints by their own track's
 * beat span and scales to `totalBeats` so percentage thresholds apply equally.
 */
function resolveEdgeJumpDistanceAndDirection(
  q: QuantumBase,
  dest: QuantumBase,
  totalBeats: number,
): { distance: number; isForward: boolean } {
  if (
    q.trackBeatCount === undefined ||
    dest.trackBeatCount === undefined ||
    q.localWhich === undefined ||
    dest.localWhich === undefined
  ) {
    return {
      distance: Math.abs(dest.which - q.which),
      isForward: dest.which > q.which,
    };
  }
  // Normalize each endpoint within its own track so a percentage jump threshold
  // scales uniformly across both same-track and cross-track edges.
  const srcCount = Math.max(1, q.trackBeatCount - 1);
  const destCount = Math.max(1, dest.trackBeatCount - 1);
  const srcFrac = q.localWhich / srcCount;
  const destFrac = dest.localWhich / destCount;
  return {
    distance: Math.abs(destFrac - srcFrac) * Math.max(1, totalBeats),
    isForward:
      q.trackIndex === dest.trackIndex
        ? dest.which > q.which
        : destFrac > srcFrac,
  };
}

/**
 * Filters a beat's candidate edges by direction, jump-distance bounds, and
 * separate same-track / cross-track similarity thresholds.
 */
function extractNearestNeighbors(
  q: QuantumBase,
  maxThreshold: number,
  config: JukeboxConfig,
  totalBeats: number,
  crossTrackThreshold?: number,
  edgeFilter: EdgeFilter = "all",
  forThresholdSweep = false,
): Edge[] {
  const neighbors: Edge[] = [];
  for (const neighbor of q.allNeighbors) {
    if (neighbor.deleted) {
      continue;
    }
    if (forThresholdSweep && neighbor.timeSignatureForced) {
      continue;
    }
    const isCrossTrack = isCrossTrackPair(q, neighbor.dest);
    if (edgeFilter === "same-track" && isCrossTrack) {
      continue;
    }
    if (edgeFilter === "cross-track" && !isCrossTrack) {
      continue;
    }
    if (config.crossTrackOnly && q.trackIndex !== undefined && !isCrossTrack) {
      continue;
    }
    if (!forThresholdSweep && neighbor.timeSignature && isCrossTrack) {
      neighbors.push(neighbor);
      continue;
    }
    // Cover-sync jumps connect parallel moments across tracks, so direction
    // and timeline-span filters only apply to standard similarity edges.
    if (!(config.coverSync && isCrossTrack)) {
      const { distance, isForward } = resolveEdgeJumpDistanceAndDirection(
        q,
        neighbor.dest,
        totalBeats,
      );
      if (config.justBackwards && isForward) {
        continue;
      }
      if (config.justLongBranches && distance < config.minLongBranch) {
        continue;
      }
      if (
        config.maxLongBranch !== undefined &&
        config.maxLongBranch > 0 &&
        distance > config.maxLongBranch
      ) {
        continue;
      }
    }
    const edgeThreshold =
      isCrossTrack && crossTrackThreshold !== undefined
        ? crossTrackThreshold
        : maxThreshold;
    if (neighbor.distance <= edgeThreshold) {
      neighbors.push(neighbor);
    }
  }
  return neighbors;
}

/**
 * Collects active outgoing neighbors for every beat and returns the count of
 * beats that have at least one branch.
 */
function collectNearestNeighbors(
  quanta: QuantumBase[],
  maxThreshold: number,
  config: JukeboxConfig,
  crossTrackThreshold?: number,
  edgeFilter: EdgeFilter = "all",
  forThresholdSweep = false,
): number {
  let branchingCount = 0;
  const totalBeats = quanta.length;
  for (const q of quanta) {
    q.neighbors = extractNearestNeighbors(
      q,
      maxThreshold,
      config,
      totalBeats,
      crossTrackThreshold,
      edgeFilter,
      forThresholdSweep,
    );
    if (q.neighbors.length > 0) {
      branchingCount += 1;
    }
  }
  return branchingCount;
}

function longestBackwardBranch(quanta: QuantumBase[]): number {
  let longest = 0;
  for (let i = 0; i < quanta.length; i += 1) {
    const q = quanta[i];
    for (const neighbor of q.neighbors) {
      const delta = i - neighbor.dest.which;
      if (delta > longest) {
        longest = delta;
      }
    }
  }
  return (longest * 100) / quanta.length;
}

function calculateEarliestReachableByBeat(quanta: QuantumBase[]): Map<number, number> {
  const earliest = new Map<number, number>();
  for (const q of quanta) {
    earliest.set(q.which, q.which);
  }
  const maxIter = quanta.length;
  for (let iter = 0; iter < maxIter; iter += 1) {
    let changed = false;
    for (let i = quanta.length - 1; i >= 0; i -= 1) {
      const q = quanta[i];
      const current = earliest.get(q.which) ?? q.which;
      let best = current;
      if (q.next) {
        best = Math.min(best, earliest.get(q.next.which) ?? q.next.which);
      }
      for (const neighbor of q.neighbors) {
        best = Math.min(
          best,
          earliest.get(neighbor.dest.which) ?? neighbor.dest.which,
        );
      }
      if (best < current) {
        earliest.set(q.which, best);
        changed = true;
      }
    }
    if (!changed) {
      break;
    }
  }
  return earliest;
}

function resolveEarlyTargetBeat(
  quanta: QuantumBase[],
  fallbackPct: number,
): number {
  const fallbackBeat = Math.floor((quanta.length * fallbackPct) / 100);
  const lateHintCapBeat = Math.floor(quanta.length * 0.55);
  const lateSourceStart = Math.floor(quanta.length * 0.66);
  let firstBackwardDestination = Number.POSITIVE_INFINITY;
  let firstLateBackwardDestination = Number.POSITIVE_INFINITY;
  for (const q of quanta) {
    for (const neighbor of q.neighbors) {
      if (
        neighbor.dest.which < q.which &&
        neighbor.dest.which < firstBackwardDestination
      ) {
        firstBackwardDestination = neighbor.dest.which;
      }
      if (
        q.which >= lateSourceStart &&
        neighbor.dest.which < q.which &&
        neighbor.dest.which < firstLateBackwardDestination
      ) {
        firstLateBackwardDestination = neighbor.dest.which;
      }
    }
  }
  if (
    !Number.isFinite(firstBackwardDestination) &&
    !Number.isFinite(firstLateBackwardDestination)
  ) {
    return fallbackBeat;
  }
  // Keep late-branch hints useful but bounded so they cannot collapse the
  // target zone too close to the end of the track.
  const boundedLateHint = Number.isFinite(firstLateBackwardDestination)
    ? Math.min(firstLateBackwardDestination, lateHintCapBeat)
    : 0;
  return Math.max(
    fallbackBeat,
    Number.isFinite(firstBackwardDestination) ? firstBackwardDestination : 0,
    boundedLateHint,
  );
}

interface NeighborOutcome {
  branchesToTarget: number;
  earliestReachable: number;
  immediateBackward: number;
  distance: number;
}

interface AnchorTierRule {
  maxAdditionalBranches: number;
  minImmediateBackward: number;
}

interface AnchorSourceCandidate {
  index: number;
  outcome: NeighborOutcome;
}

interface AnchorDecisionContext {
  earlyTargetBeat: number;
  branchesToTarget: Map<number, number>;
  earliestByBeat: Map<number, number>;
}

const LATE_ANCHOR_BRANCH_TOLERANCE = 1;
const LATE_ANCHOR_IMMEDIATE_RATIO = 0.6;
const LATE_ANCHOR_EARLIEST_SLACK_PCT = 0.02;
const LATE_ANCHOR_EARLIEST_SLACK_MIN = 4;
const LATE_ANCHOR_EXTRA_HOP_MAX_LANDING_PCT = 0.5;
const LATE_ANCHOR_NEARBY_SOURCE_WINDOW = 4;
const LATE_ANCHOR_NEARBY_IMMEDIATE_RATIO = 0.8;

function calculateBranchesToEarlyTarget(
  quanta: QuantumBase[],
  earlyTargetBeat: number,
): Map<number, number> {
  const branchesNeeded = new Map<number, number>();
  for (const q of quanta) {
    branchesNeeded.set(
      q.which,
      q.which <= earlyTargetBeat ? 0 : Number.POSITIVE_INFINITY,
    );
  }
  const maxIter = quanta.length;
  for (let iter = 0; iter < maxIter; iter += 1) {
    let changed = false;
    for (let i = quanta.length - 1; i >= 0; i -= 1) {
      const q = quanta[i];
      let best = branchesNeeded.get(q.which) ?? Number.POSITIVE_INFINITY;
      if (q.next) {
        best = Math.min(
          best,
          branchesNeeded.get(q.next.which) ?? Number.POSITIVE_INFINITY,
        );
      }
      for (const neighbor of q.neighbors) {
        const destCost =
          branchesNeeded.get(neighbor.dest.which) ?? Number.POSITIVE_INFINITY;
        if (Number.isFinite(destCost)) {
          best = Math.min(best, destCost + 1);
        }
      }
      const current = branchesNeeded.get(q.which) ?? Number.POSITIVE_INFINITY;
      if (best < current) {
        branchesNeeded.set(q.which, best);
        changed = true;
      }
    }
    if (!changed) {
      break;
    }
  }
  return branchesNeeded;
}

function selectBestBackwardNeighborOutcome(
  q: QuantumBase,
  earliestByBeat: Map<number, number>,
  branchesToTarget: Map<number, number>,
): NeighborOutcome | null {
  let best: NeighborOutcome | null = null;
  for (const neighbor of q.neighbors) {
    const immediateBackward = q.which - neighbor.dest.which;
    if (immediateBackward <= 0) {
      continue;
    }
    const candidate: NeighborOutcome = {
      branchesToTarget:
        branchesToTarget.get(neighbor.dest.which) ?? Number.POSITIVE_INFINITY,
      earliestReachable:
        earliestByBeat.get(neighbor.dest.which) ?? neighbor.dest.which,
      immediateBackward,
      distance: neighbor.distance,
    };
    if (
      !best ||
      candidate.branchesToTarget < best.branchesToTarget ||
      (candidate.branchesToTarget === best.branchesToTarget &&
        candidate.earliestReachable < best.earliestReachable) ||
      (candidate.branchesToTarget === best.branchesToTarget &&
        candidate.earliestReachable === best.earliestReachable &&
        candidate.distance < best.distance) ||
      (candidate.branchesToTarget === best.branchesToTarget &&
        candidate.earliestReachable === best.earliestReachable &&
        candidate.distance === best.distance &&
        candidate.immediateBackward > best.immediateBackward)
    ) {
      best = candidate;
    }
  }
  return best;
}

function buildAnchorTierRules(minLongBranch: number): AnchorTierRule[] {
  return [
    // best: direct or one-hop return with a long jump
    {
      maxAdditionalBranches: 1,
      minImmediateBackward: minLongBranch,
    },
    // good: allow one extra hop and a medium jump
    {
      maxAdditionalBranches: 2,
      minImmediateBackward: Math.max(2, Math.floor(minLongBranch * 0.5)),
    },
    // ok: allow deeper chaining as long as there is still a meaningful back jump
    {
      maxAdditionalBranches: 3,
      minImmediateBackward: Math.max(1, Math.floor(minLongBranch * 0.25)),
    },
  ];
}

function compareAnchorOutcomeQuality(
  a: NeighborOutcome,
  b: NeighborOutcome,
): number {
  return (
    a.branchesToTarget - b.branchesToTarget ||
    a.earliestReachable - b.earliestReachable ||
    b.immediateBackward - a.immediateBackward ||
    a.distance - b.distance
  );
}

function buildAnchorDecisionContext(quanta: QuantumBase[]): AnchorDecisionContext {
  const earlyTargetBeat = resolveEarlyTargetBeat(quanta, 25);
  return {
    earlyTargetBeat,
    branchesToTarget: calculateBranchesToEarlyTarget(quanta, earlyTargetBeat),
    earliestByBeat: calculateEarliestReachableByBeat(quanta),
  };
}

function collectAnchorTierCandidates(
  quanta: QuantumBase[],
  range: { start: number; end: number },
  rule: AnchorTierRule,
  context: AnchorDecisionContext,
): AnchorSourceCandidate[] {
  const candidates: AnchorSourceCandidate[] = [];
  for (let i = range.end; i >= range.start; i -= 1) {
    const q = quanta[i];
    const outcome = selectBestBackwardNeighborOutcome(
      q,
      context.earliestByBeat,
      context.branchesToTarget,
    );
    if (
      outcome &&
      outcome.branchesToTarget <= rule.maxAdditionalBranches &&
      outcome.earliestReachable <= context.earlyTargetBeat &&
      outcome.immediateBackward >= rule.minImmediateBackward
    ) {
      candidates.push({ index: i, outcome });
    }
  }
  return candidates;
}

function pickLatestAnchorCandidate(
  candidates: AnchorSourceCandidate[],
): AnchorSourceCandidate {
  let latest = candidates[0];
  for (let i = 1; i < candidates.length; i += 1) {
    if (candidates[i].index > latest.index) {
      latest = candidates[i];
    }
  }
  return latest;
}

function shouldPreferBestQualityOverLatest(
  bestQuality: AnchorSourceCandidate,
  latest: AnchorSourceCandidate,
): boolean {
  const latestIsNearby =
    latest.index - bestQuality.index <= LATE_ANCHOR_NEARBY_SOURCE_WINDOW;
  const latestNeedsMoreBranches =
    latest.outcome.branchesToTarget > bestQuality.outcome.branchesToTarget;
  const nearbyImmediateFloor = Math.floor(
    bestQuality.outcome.immediateBackward * LATE_ANCHOR_NEARBY_IMMEDIATE_RATIO,
  );
  const latestIsMeaningfullyShorter =
    latest.outcome.immediateBackward < nearbyImmediateFloor;
  return latestIsNearby && latestNeedsMoreBranches && latestIsMeaningfullyShorter;
}

function filterLateBiasAnchorCandidates(
  candidates: AnchorSourceCandidate[],
  bestQuality: AnchorSourceCandidate,
  rule: AnchorTierRule,
  quantaLength: number,
): AnchorSourceCandidate[] {
  const earliestSlack = Math.max(
    LATE_ANCHOR_EARLIEST_SLACK_MIN,
    Math.floor(quantaLength * LATE_ANCHOR_EARLIEST_SLACK_PCT),
  );
  const immediateFloor = Math.max(
    rule.minImmediateBackward,
    Math.floor(bestQuality.outcome.immediateBackward * LATE_ANCHOR_IMMEDIATE_RATIO),
  );
  const maxExtraHopLandingBeat = Math.floor(
    quantaLength * LATE_ANCHOR_EXTRA_HOP_MAX_LANDING_PCT,
  );
  return candidates.filter((candidate) => {
    const landingBeat = candidate.index - candidate.outcome.immediateBackward;
    const allowByLandingDepth =
      candidate.outcome.branchesToTarget === 0 ||
      landingBeat <= maxExtraHopLandingBeat;
    return (
      allowByLandingDepth &&
      candidate.outcome.branchesToTarget <=
        bestQuality.outcome.branchesToTarget + LATE_ANCHOR_BRANCH_TOLERANCE &&
      candidate.outcome.earliestReachable <=
        bestQuality.outcome.earliestReachable + earliestSlack &&
      candidate.outcome.immediateBackward >= immediateFloor
    );
  });
}

function findBestTieredAnchorSource(
  quanta: QuantumBase[],
  context: AnchorDecisionContext,
  minSourceIndex: number,
  minLongBranch: number,
): number | null {
  const rules = buildAnchorTierRules(minLongBranch);
  const preferredLateStart = Math.max(
    minSourceIndex,
    Math.floor(quanta.length * 0.8),
  );
  const ranges: Array<{ start: number; end: number }> = [
    { start: preferredLateStart, end: quanta.length - 1 },
    { start: minSourceIndex, end: preferredLateStart - 1 },
  ];
  for (const rule of rules) {
    for (const range of ranges) {
      if (range.end < range.start) {
        continue;
      }
      const candidates = collectAnchorTierCandidates(quanta, range, rule, context);
      if (candidates.length === 0) {
        continue;
      }
      const bestQuality = candidates.reduce(
        (best, candidate) =>
          compareAnchorOutcomeQuality(candidate.outcome, best.outcome) < 0
            ? candidate
            : best,
        candidates[0],
      );
      const lateBiasCandidates = filterLateBiasAnchorCandidates(
        candidates,
        bestQuality,
        rule,
        quanta.length,
      );
      if (lateBiasCandidates.length > 0) {
        const latest = pickLatestAnchorCandidate(lateBiasCandidates);
        if (shouldPreferBestQualityOverLatest(bestQuality, latest)) {
          return bestQuality.index;
        }
        return latest.index;
      }
      return bestQuality.index;
    }
  }
  return null;
}

function insertBestBackwardBranch(
  quanta: QuantumBase[],
  threshold: number,
  maxThreshold: number,
  minSourceIndex = Math.floor(quanta.length * 0.66),
  context?: AnchorDecisionContext,
  minJump = 1,
  crossTrackThreshold?: number,
  crossTrackOnly = false,
): number | null {
  const decisionContext = context ?? buildAnchorDecisionContext(quanta);
  const branches: Array<{
    branchesToTarget: number;
    earliestReachable: number;
    immediateBackward: number;
    distance: number;
    q: QuantumBase;
    edge: Edge;
  }> = [];
  for (let i = 0; i < quanta.length; i += 1) {
    const q = quanta[i];
    if (q.which < minSourceIndex) {
      continue;
    }
    for (const neighbor of q.allNeighbors) {
      if (neighbor.deleted || neighbor.timeSignature) {
        continue;
      }
      const isCrossTrack = isCrossTrackPair(q, neighbor.dest);
      if (crossTrackOnly && q.trackIndex !== undefined && !isCrossTrack) {
        continue;
      }
      const delta = i - neighbor.dest.which;
      if (delta >= minJump && neighbor.distance < maxThreshold) {
        const edgeThreshold =
          isCrossTrack && crossTrackThreshold !== undefined
            ? crossTrackThreshold
            : threshold;
        if (neighbor.distance <= edgeThreshold) {
          continue;
        }
        branches.push({
          branchesToTarget:
            decisionContext.branchesToTarget.get(neighbor.dest.which) ??
            Number.POSITIVE_INFINITY,
          earliestReachable:
            decisionContext.earliestByBeat.get(neighbor.dest.which) ??
            neighbor.dest.which,
          immediateBackward: delta,
          distance: neighbor.distance,
          q,
          edge: neighbor,
        });
      }
    }
  }
  if (branches.length === 0) {
    return null;
  }
  branches.sort(
    (a, b) =>
      a.branchesToTarget - b.branchesToTarget ||
      a.earliestReachable - b.earliestReachable ||
      a.distance - b.distance ||
      b.immediateBackward - a.immediateBackward,
  );
  const best = branches[0];
  best.q.neighbors.push(best.edge);
  return best.q.which;
}

function findExistingAnchorSource(
  quanta: QuantumBase[],
  minLongBranch: number,
  context?: AnchorDecisionContext,
): number | null {
  const decisionContext = context ?? buildAnchorDecisionContext(quanta);
  const minSourceIndex = Math.floor(quanta.length * 0.66);
  const tieredSource = findBestTieredAnchorSource(
    quanta,
    decisionContext,
    minSourceIndex,
    minLongBranch,
  );
  if (tieredSource !== null) {
    return tieredSource;
  }

  let bestSource = -1;
  let bestBranchesToTarget = Number.POSITIVE_INFINITY;
  let bestEarliestReachable = Number.POSITIVE_INFINITY;
  let bestDistance = Number.POSITIVE_INFINITY;
  let bestImmediate = Number.NEGATIVE_INFINITY;

  for (let i = minSourceIndex; i < quanta.length; i += 1) {
    const q = quanta[i];
    for (const neighbor of q.neighbors) {
      const immediate = q.which - neighbor.dest.which;
      if (immediate <= 0) {
        continue;
      }
      const targetBranches =
        decisionContext.branchesToTarget.get(neighbor.dest.which) ??
        Number.POSITIVE_INFINITY;
      if (targetBranches > 0) {
        continue;
      }
      const earliestReachable =
        decisionContext.earliestByBeat.get(neighbor.dest.which) ??
        neighbor.dest.which;
      if (
        targetBranches < bestBranchesToTarget ||
        (targetBranches === bestBranchesToTarget &&
          earliestReachable < bestEarliestReachable) ||
        (targetBranches === bestBranchesToTarget &&
          earliestReachable === bestEarliestReachable &&
          neighbor.distance < bestDistance) ||
        (targetBranches === bestBranchesToTarget &&
          earliestReachable === bestEarliestReachable &&
          neighbor.distance === bestDistance &&
          q.which > bestSource) ||
        (targetBranches === bestBranchesToTarget &&
          earliestReachable === bestEarliestReachable &&
          neighbor.distance === bestDistance &&
          q.which === bestSource &&
          immediate > bestImmediate)
      ) {
        bestSource = q.which;
        bestBranchesToTarget = targetBranches;
        bestEarliestReachable = earliestReachable;
        bestDistance = neighbor.distance;
        bestImmediate = immediate;
      }
    }
  }

  return bestSource >= 0 ? bestSource : null;
}

export function selectExistingAnchorSource(
  quanta: QuantumBase[],
  minLongBranch: number,
): number | null {
  return findExistingAnchorSource(quanta, minLongBranch);
}

function calculateReachability(quanta: QuantumBase[]) {
  const maxIter = 1000;
  for (const q of quanta) {
    q.reach = quanta.length - q.which;
  }
  // Propagate the furthest reachable beat through backward links and neighbors.
  for (let iter = 0; iter < maxIter; iter += 1) {
    let changeCount = 0;
    for (let qi = 0; qi < quanta.length; qi += 1) {
      const q = quanta[qi];
      let changed = false;
      for (const neighbor of q.neighbors) {
        const q2 = neighbor.dest;
        if (
          q2.reach !== undefined &&
          q.reach !== undefined &&
          q2.reach > q.reach
        ) {
          q.reach = q2.reach;
          changed = true;
        }
      }
      if (qi < quanta.length - 1) {
        const q2 = quanta[qi + 1];
        if (
          q2.reach !== undefined &&
          q.reach !== undefined &&
          q2.reach > q.reach
        ) {
          q.reach = q2.reach;
          changed = true;
        }
      }
      if (changed) {
        changeCount += 1;
        for (let j = 0; j < q.which; j += 1) {
          const q2 = quanta[j];
          if (
            q2.reach !== undefined &&
            q.reach !== undefined &&
            q2.reach < q.reach
          ) {
            q2.reach = q.reach;
          }
        }
      }
    }
    if (changeCount === 0) {
      break;
    }
  }
}

function findBestLastBeat(
  quanta: QuantumBase[],
  context: AnchorDecisionContext,
  minLongBranch: number,
): { index: number; longestReach: number } {
  const minLastBranchIndex = Math.floor(quanta.length * 0.66);
  const tieredSource = findBestTieredAnchorSource(
    quanta,
    context,
    minLastBranchIndex,
    minLongBranch,
  );
  if (tieredSource !== null) {
    const distanceToEnd = quanta.length - tieredSource;
    const q = quanta[tieredSource];
    const reach =
      q.reach !== undefined
        ? ((q.reach - distanceToEnd) * 100) / quanta.length
        : 0;
    return { index: tieredSource, longestReach: reach };
  }
  let bestEarlyIndex = -1;
  let bestEarlyTargetBranches = Number.POSITIVE_INFINITY;
  let bestEarlyReachable = Number.POSITIVE_INFINITY;
  let bestEarlyImmediate = Number.NEGATIVE_INFINITY;
  let bestEarlyDistance = Number.POSITIVE_INFINITY;
  let bestEarlyLongestReach = 0;
  let longest = 0;
  let longestReach = 0;
  for (let i = quanta.length - 1; i >= 0; i -= 1) {
    const q = quanta[i];
    const distanceToEnd = quanta.length - i;
    const reach =
      q.reach !== undefined
        ? ((q.reach - distanceToEnd) * 100) / quanta.length
        : 0;
    const bestOutcome = selectBestBackwardNeighborOutcome(
      q,
      context.earliestByBeat,
      context.branchesToTarget,
    );
    if (bestOutcome) {
      if (
        i >= minLastBranchIndex &&
        bestOutcome.earliestReachable <= context.earlyTargetBeat &&
        (bestOutcome.branchesToTarget < bestEarlyTargetBranches ||
          (bestOutcome.branchesToTarget === bestEarlyTargetBranches &&
            bestOutcome.earliestReachable < bestEarlyReachable) ||
          (bestOutcome.branchesToTarget === bestEarlyTargetBranches &&
            bestOutcome.earliestReachable === bestEarlyReachable &&
            bestOutcome.distance < bestEarlyDistance) ||
          (bestOutcome.branchesToTarget === bestEarlyTargetBranches &&
            bestOutcome.earliestReachable === bestEarlyReachable &&
            bestOutcome.distance === bestEarlyDistance &&
            bestOutcome.immediateBackward > bestEarlyImmediate) ||
          (bestOutcome.branchesToTarget === bestEarlyTargetBranches &&
            bestOutcome.earliestReachable === bestEarlyReachable &&
            bestOutcome.distance === bestEarlyDistance &&
            bestOutcome.immediateBackward === bestEarlyImmediate &&
            i > bestEarlyIndex))
      ) {
        bestEarlyIndex = i;
        bestEarlyTargetBranches = bestOutcome.branchesToTarget;
        bestEarlyReachable = bestOutcome.earliestReachable;
        bestEarlyImmediate = bestOutcome.immediateBackward;
        bestEarlyDistance = bestOutcome.distance;
        bestEarlyLongestReach = reach;
      }
    }
    if (
      i >= minLastBranchIndex &&
      reach > longestReach &&
      q.neighbors.length > 0
    ) {
      longestReach = reach;
      longest = i;
    }
  }
  if (bestEarlyIndex >= 0) {
    return { index: bestEarlyIndex, longestReach: bestEarlyLongestReach };
  }
  return { index: longest, longestReach };
}

function filterOutBadBranches(quanta: QuantumBase[], lastIndex: number) {
  for (let i = 0; i < lastIndex; i += 1) {
    const q = quanta[i];
    q.neighbors = q.neighbors.filter(
      (neighbor) => Boolean(neighbor.timeSignature) || neighbor.dest.which < lastIndex,
    );
  }
}

function hasSequentialBranch(
  q: QuantumBase,
  neighbor: Edge,
  lastBranchPoint: number,
) {
  if (q.which === lastBranchPoint) {
    return false;
  }
  const qp = q.prev;
  if (!qp) {
    return false;
  }
  const distance = q.which - neighbor.dest.which;
  for (const prevNeighbor of qp.neighbors) {
    const odistance = qp.which - prevNeighbor.dest.which;
    if (distance === odistance) {
      return true;
    }
  }
  return false;
}

function filterOutSequentialBranches(
  quanta: QuantumBase[],
  lastBranchPoint: number,
  skipCrossTrack = false,
) {
  for (let i = quanta.length - 1; i >= 1; i -= 1) {
    const q = quanta[i];
    q.neighbors = q.neighbors.filter(
      (neighbor) =>
        Boolean(neighbor.timeSignature) ||
        (skipCrossTrack && isCrossTrackPair(q, neighbor.dest)) ||
        !hasSequentialBranch(q, neighbor, lastBranchPoint),
    );
  }
}

/**
 * Sweeps candidate thresholds from 10 upward until at least 1/6 of beats have
 * an active branch within the specified edge subset.
 */
function computeDefaultThreshold(
  quanta: QuantumBase[],
  config: JukeboxConfig,
  edgeFilter: EdgeFilter = "all",
  eligibleBeatCount?: number,
): number {
  const targetBranchCount = Math.max(1, eligibleBeatCount ?? quanta.length) / 6;
  const densityConfig = {
    ...config,
    justBackwards: false,
    justLongBranches: false,
    maxLongBranch: 0,
  };
  for (let t = 10; t < config.maxBranchThreshold; t += 5) {
    const count = collectNearestNeighbors(
      quanta,
      t,
      densityConfig,
      t,
      edgeFilter,
      true,
    );
    if (count >= targetBranchCount) {
      return t;
    }
  }
  return config.maxBranchThreshold;
}

function addAnchorBranch(
  quanta: QuantumBase[],
  threshold: number,
  config: JukeboxConfig,
  crossTrackThreshold?: number,
): number | null {
  const decisionContext = buildAnchorDecisionContext(quanta);
  const preferredLateStart = Math.floor(quanta.length * 0.8);
  const maxAnchorThreshold = longestBackwardBranch(quanta) < 50 ? 65 : 55;
  const existingAnchorSource = findExistingAnchorSource(
    quanta,
    config.minLongBranch,
    decisionContext,
  );
  if (existingAnchorSource !== null && existingAnchorSource >= preferredLateStart) {
    // Existing end-of-track branch already reaches the early target zone.
    return existingAnchorSource;
  }
  // When a maximum jump distance cap is active, avoid forcing a long backward
  // anchor branch that violates the user's jump cap.
  if (config.maxLongBranch !== undefined && config.maxLongBranch > 0) {
    return existingAnchorSource;
  }
  // Inserted anchors always jump backward; long-only mode also holds them to the min length.
  const minInsertedJump = config.justLongBranches
    ? Math.max(1, config.minLongBranch)
    : 1;
  const lateInsertedSource = insertBestBackwardBranch(
    quanta,
    threshold,
    maxAnchorThreshold,
    preferredLateStart,
    decisionContext,
    minInsertedJump,
    crossTrackThreshold,
    Boolean(config.crossTrackOnly),
  );
  if (lateInsertedSource !== null) {
    return lateInsertedSource;
  }
  if (existingAnchorSource !== null) {
    return existingAnchorSource;
  }
  return insertBestBackwardBranch(
    quanta,
    threshold,
    maxAnchorThreshold,
    Math.floor(quanta.length * 0.66),
    decisionContext,
    minInsertedJump,
    crossTrackThreshold,
    Boolean(config.crossTrackOnly),
  );
}

function applyBranchFilters(
  quanta: QuantumBase[],
  config: JukeboxConfig,
  preferredLastBranchPoint: number | null,
): { lastBranchPoint: number; longestReach: number } {
  calculateReachability(quanta);
  const decisionContext = buildAnchorDecisionContext(quanta);
  let selectedLastBranchPoint: number;
  let selectedLongestReach: number;
  if (
    preferredLastBranchPoint !== null &&
    preferredLastBranchPoint >= 0 &&
    preferredLastBranchPoint < quanta.length &&
    quanta[preferredLastBranchPoint].neighbors.length > 0
  ) {
    const q = quanta[preferredLastBranchPoint];
    const preferredOutcome = selectBestBackwardNeighborOutcome(
      q,
      decisionContext.earliestByBeat,
      decisionContext.branchesToTarget,
    );
    const preferredCanReachTarget =
      preferredOutcome !== null &&
      Number.isFinite(preferredOutcome.branchesToTarget);
    if (!preferredCanReachTarget) {
      selectedLastBranchPoint = -1;
      selectedLongestReach = 0;
    } else {
      const distanceToEnd = quanta.length - preferredLastBranchPoint;
      selectedLastBranchPoint = preferredLastBranchPoint;
      selectedLongestReach =
        q.reach !== undefined
          ? ((q.reach - distanceToEnd) * 100) / quanta.length
          : 0;
    }
  } else {
    const hasEligibleAnchorSource =
      findExistingAnchorSource(quanta, config.minLongBranch, decisionContext) !==
      null;
    if (!hasEligibleAnchorSource) {
      selectedLastBranchPoint = -1;
      selectedLongestReach = 0;
    } else {
      const { index, longestReach } = findBestLastBeat(
        quanta,
        decisionContext,
        config.minLongBranch,
      );
      selectedLastBranchPoint = index;
      selectedLongestReach = longestReach;
    }
  }
  filterOutBadBranches(quanta, selectedLastBranchPoint);
  if (config.removeSequentialBranches) {
    filterOutSequentialBranches(quanta, selectedLastBranchPoint);
  }
  return { lastBranchPoint: selectedLastBranchPoint, longestReach: selectedLongestReach };
}

/**
 * Precomputes nearest-neighbor edges, resolves default/pinned similarity
 * thresholds, inserts the end-of-track anchor, and applies branch filters.
 */
export function buildJumpGraph(
  analysis: TrackAnalysis,
  config: JukeboxConfig,
): JukeboxGraphState {
  const quanta = analysis.beats;
  const allEdges: Edge[] = [];
  const isMultiTrack = isMultiTrackAnalysis(analysis);
  const useCoverSync = isMultiTrack && Boolean(config.coverSync);
  const useTimeSignatureBranching =
    isMultiTrack && Boolean(config.timeSignatureBranching);
  const timeSignatureBranchMode = normalizeTimeSignatureBranchMode(
    config.timeSignatureBranchMode,
  );
  const useTimeSignatureOverwrite =
    useTimeSignatureBranching && timeSignatureBranchMode === "overwrite";
  const eligibleBeatCount = precalculateNearestNeighbors(
    quanta,
    clampMaxBranches(config.maxBranches),
    config.maxBranchThreshold,
    allEdges,
    Boolean(config.crossTrackOnly),
    isMultiTrack,
    useCoverSync,
    useTimeSignatureBranching,
    timeSignatureBranchMode,
    config.timeSignatureNumerator,
    config.timeSignatureDenominator,
    config.timeSignatureTrackOffsets,
    Boolean(config.timeSignatureSimilarityRestrict),
    config.timeSignatureSimilarityNumerator,
    config.timeSignatureSimilarityDenominator,
    normalizeBarAlignmentMode(config.barAlignmentMode),
  );

  if (!isMultiTrack) {
    const computedThreshold = computeDefaultThreshold(
      quanta,
      config,
      "all",
      eligibleBeatCount,
    );
    const threshold =
      config.currentThreshold !== 0
        ? config.currentThreshold
        : computedThreshold;
    collectNearestNeighbors(quanta, threshold, config);
    const preferredLastBranchPoint = addAnchorBranch(quanta, threshold, config);
    const { lastBranchPoint, longestReach } = applyBranchFilters(
      quanta,
      config,
      preferredLastBranchPoint,
    );

    return {
      computedThreshold,
      currentThreshold: threshold,
      lastBranchPoint,
      totalBeats: quanta.length,
      longestReach,
      allEdges,
    };
  }

  if (useTimeSignatureOverwrite) {
    // Time-signature bar-boundary cross edges overwrite cross-track similarity
    // branches while allowing same-track branches when crossTrackOnly is false.
    const computedThreshold = config.crossTrackOnly
      ? 0
      : computeDefaultThreshold(quanta, config, "same-track");
    const threshold = config.crossTrackOnly
      ? 0
      : config.currentThreshold !== 0
        ? config.currentThreshold
        : computedThreshold;
    collectNearestNeighbors(quanta, threshold, config, 0);
    if (config.removeSequentialBranches && !config.crossTrackOnly) {
      filterOutSequentialBranches(quanta, -1, true);
    }
    return {
      computedThreshold,
      currentThreshold: threshold,
      computedCrossThreshold: 0,
      currentCrossThreshold: 0,
      lastBranchPoint: -1,
      totalBeats: quanta.length,
      longestReach: 0,
      allEdges,
    };
  }

  // Compute independent auto defaults for cross-song and same-song branches so
  // tuning cross-song similarity never alters independent branch behavior.
  const computedCrossThreshold = computeDefaultThreshold(
    quanta,
    config,
    "cross-track",
    eligibleBeatCount,
  );
  const computedThreshold = config.crossTrackOnly
    ? computedCrossThreshold
    : computeDefaultThreshold(
        quanta,
        config,
        "same-track",
        eligibleBeatCount,
      );
  const threshold =
    config.currentThreshold !== 0
      ? config.currentThreshold
      : computedThreshold;
  const crossThreshold =
    config.crossTrackThreshold !== undefined && config.crossTrackThreshold !== 0
      ? config.crossTrackThreshold
      : computedCrossThreshold;
  collectNearestNeighbors(quanta, threshold, config, crossThreshold);

  if (useCoverSync) {
    // Cover-sync tracks wrap natively per song, so skip single-track anchor
    // pruning that would drop aligned branches near the tail of the mix.
    if (config.removeSequentialBranches && !config.crossTrackOnly) {
      filterOutSequentialBranches(quanta, -1, true);
    }
    return {
      computedThreshold,
      currentThreshold: threshold,
      computedCrossThreshold,
      currentCrossThreshold: crossThreshold,
      lastBranchPoint: -1,
      totalBeats: quanta.length,
      longestReach: 0,
      allEdges,
    };
  }

  const preferredLastBranchPoint = addAnchorBranch(
    quanta,
    threshold,
    config,
    crossThreshold,
  );
  const { lastBranchPoint, longestReach } = applyBranchFilters(
    quanta,
    config,
    preferredLastBranchPoint,
  );

  return {
    computedThreshold,
    currentThreshold: threshold,
    computedCrossThreshold,
    currentCrossThreshold: crossThreshold,
    lastBranchPoint,
    totalBeats: quanta.length,
    longestReach,
    allEdges,
  };
}
