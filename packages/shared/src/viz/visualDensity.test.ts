import { describe, expect, it } from "vitest";
import {
  expandVisualizationData,
  normalizeVisualDensity,
  resolveVisualTrailLength,
  type VisualizationDataInput,
} from "./visualDensity";
import type { Edge, QuantumBase, Segment, VisualSubbeats } from "../engine/types";

function makeSegment(
  which: number,
  start: number,
  duration: number,
  pitchIndex: number,
  loudnessMax: number,
  timbreBase: number,
): Segment {
  const pitches = new Array<number>(12).fill(0);
  pitches[pitchIndex % 12] = 1;
  return {
    which,
    start,
    duration,
    confidence: 1,
    loudness_start: loudnessMax - 4,
    loudness_max: loudnessMax,
    loudness_max_time: 0,
    pitches,
    timbre: [timbreBase, timbreBase + 10, timbreBase - 5, timbreBase + 2],
  };
}

function makeRawData(withVisualSubbeats: boolean): VisualizationDataInput {
  const seg0 = makeSegment(0, 0.0, 0.5, 0, -14, 10);
  const seg1 = makeSegment(1, 0.5, 0.5, 4, -8, 25);
  const seg2 = makeSegment(2, 1.0, 1.0, 7, -10, 40);

  const beat0: QuantumBase = {
    start: 0.0,
    duration: 1.0,
    confidence: 0.9,
    which: 0,
    prev: null,
    next: null,
    indexInParent: 0,
    overlappingSegments: [seg0, seg1],
    oseg: seg0,
    neighbors: [],
    allNeighbors: [],
  };
  const beat1: QuantumBase = {
    start: 1.0,
    duration: 1.0,
    confidence: 0.8,
    which: 1,
    prev: beat0,
    next: null,
    indexInParent: 1,
    overlappingSegments: [seg2],
    oseg: seg2,
    neighbors: [],
    allNeighbors: [],
  };
  beat0.next = beat1;

  const edge: Edge = {
    id: 42,
    src: beat1,
    dest: beat0,
    distance: 12.5,
    deleted: false,
  };
  beat1.neighbors.push(edge);
  beat1.allNeighbors.push(edge);

  const visualSubbeats: VisualSubbeats | undefined = withVisualSubbeats
    ? {
        subdivisions: 4,
        items: Array.from({ length: 8 }, (_, idx) => {
          const pitches = new Array<number>(12).fill(0);
          pitches[idx % 12] = 1;
          return {
            loudness_start: -24 + idx * 2,
            loudness_max: -20 + idx * 2,
            pitches,
            timbre: [idx * 5, idx * 3, -idx * 2, idx],
          };
        }),
      }
    : undefined;

  return {
    beats: [beat0, beat1],
    beatVisits: [2, 1],
    beatColors: ["#112233", "#445566"],
    edges: [edge],
    lastBranchPoint: 1,
    anchorEdgeId: 42,
    userAnchorEdgeId: null,
    ...(visualSubbeats ? { visualSubbeats } : {}),
  };
}

describe("visualDensity", () => {
  it("normalizes supported visual density presets and defaults invalid inputs to 1", () => {
    expect(normalizeVisualDensity(1)).toBe(1);
    expect(normalizeVisualDensity(2)).toBe(2);
    expect(normalizeVisualDensity(4)).toBe(4);
    expect(normalizeVisualDensity(8)).toBe(8);
    expect(normalizeVisualDensity(16)).toBe(16);
    expect(normalizeVisualDensity(32)).toBe(32);
    expect(normalizeVisualDensity(64)).toBe(64);
    expect(normalizeVisualDensity(128)).toBe(128);
    expect(normalizeVisualDensity("2")).toBe(2);
    expect(normalizeVisualDensity("4")).toBe(4);
    expect(normalizeVisualDensity("8")).toBe(8);
    expect(normalizeVisualDensity("16")).toBe(16);
    expect(normalizeVisualDensity("32")).toBe(32);
    expect(normalizeVisualDensity("64")).toBe(64);
    expect(normalizeVisualDensity("128")).toBe(128);
    expect(normalizeVisualDensity("3")).toBe(1);
    expect(normalizeVisualDensity("256")).toBe(1);
    expect(normalizeVisualDensity(undefined)).toBe(1);
    expect(normalizeVisualDensity(null)).toBe(1);
  });

  it("returns raw data unchanged at 1x density", () => {
    const raw = makeRawData(true);
    const expanded = expandVisualizationData(raw, 1);
    expect(expanded.density).toBe(1);
    expect(expanded.data).toBe(raw);
  });

  it("expands beats to 4x using backend quarter-beat visualSubbeats and remaps edges/visits", () => {
    const raw = makeRawData(true);
    const expanded = expandVisualizationData(raw, 4);

    expect(expanded.density).toBe(4);
    expect(expanded.data.beats).toHaveLength(8);
    expect(expanded.data.lastBranchPoint).toBe(4);
    expect(expanded.data.beats[0].start).toBeCloseTo(0.0);
    expect(expanded.data.beats[1].start).toBeCloseTo(0.25);
    expect(expanded.data.beats[2].start).toBeCloseTo(0.5);
    expect(expanded.data.beats[3].start).toBeCloseTo(0.75);

    // Each quarter-beat gets its own distinct pitch class from visualSubbeats.
    for (let i = 0; i < 8; i += 1) {
      expect(expanded.data.beats[i].overlappingSegments[0].pitches[i]).toBe(1);
      expect(expanded.data.beats[i].overlappingSegments[0].loudness_max).toBe(
        -20 + i * 2,
      );
    }

    // Edge maps from real beat 1 -> 0 to visual beat 4 -> 0 and reverse-maps cleanly.
    expect(expanded.data.edges).toHaveLength(1);
    const visualEdge = expanded.data.edges[0];
    expect(visualEdge.src.which).toBe(4);
    expect(visualEdge.dest.which).toBe(0);
    expect(expanded.rawEdgeByVisualEdge.get(visualEdge)).toBe(raw.edges[0]);
    expect(expanded.visualEdgeByRawEdge.get(raw.edges[0])).toBe(visualEdge);

    // Live beat visits propagate to expanded tiles when syncVisits runs.
    expect(expanded.data.beatVisits).toEqual([2, 2, 2, 2, 1, 1, 1, 1]);
    (raw.beatVisits as number[])[1] = 5;
    expanded.syncVisits();
    expect(expanded.data.beatVisits).toEqual([2, 2, 2, 2, 5, 5, 5, 5]);
  });

  it("averages pairs of quarter-beat features cleanly at 2x density", () => {
    const raw = makeRawData(true);
    const expanded = expandVisualizationData(raw, 2);

    expect(expanded.data.beats).toHaveLength(4);
    // First half-beat averages quarter-beat items 0 and 1 (pitches 0 and 1).
    const firstPitches = expanded.data.beats[0].overlappingSegments[0].pitches;
    expect(firstPitches[0]).toBeCloseTo(1);
    expect(firstPitches[1]).toBeCloseTo(1);
    expect(firstPitches[2]).toBe(0);
  });

  it("stays at 1x on tracks without visualSubbeats until reanalyzed", () => {
    const raw = makeRawData(false);
    const expanded = expandVisualizationData(raw, 2);

    expect(expanded.density).toBe(1);
    expect(expanded.data).toBe(raw);
    expect(expanded.data.beats).toHaveLength(2);
  });

  it("expands beats to 16x and downsamples 16x visualSubbeats cleanly to 8x", () => {
    const raw = makeRawData(false);
    raw.visualSubbeats = {
      subdivisions: 16,
      items: Array.from({ length: 32 }, (_, idx) => {
        const pitches = new Array<number>(12).fill(0);
        pitches[idx % 12] = 1;
        return {
          loudness_start: -32 + idx,
          loudness_max: -30 + idx,
          pitches,
          timbre: [idx * 2, idx, -idx, idx * 0.5],
        };
      }),
    };

    const expanded16 = expandVisualizationData(raw, 16);
    expect(expanded16.density).toBe(16);
    expect(expanded16.data.beats).toHaveLength(32);
    expect(expanded16.data.lastBranchPoint).toBe(16);
    expect(expanded16.data.beats[1].start).toBeCloseTo(1 / 16);
    expect(expanded16.data.edges[0].src.which).toBe(16);
    expect(expanded16.data.edges[0].dest.which).toBe(0);

    const expanded8 = expandVisualizationData(raw, 8);
    expect(expanded8.density).toBe(8);
    expect(expanded8.data.beats).toHaveLength(16);
    expect(expanded8.data.beats[1].start).toBeCloseTo(1 / 8);
    const firstPitches = expanded8.data.beats[0].overlappingSegments[0].pitches;
    expect(firstPitches[0]).toBeCloseTo(1);
    expect(firstPitches[1]).toBeCloseTo(1);
    expect(firstPitches[2]).toBe(0);
  });

  it("expands beats to 64x and downsamples 64x visualSubbeats cleanly to 32x", () => {
    const raw = makeRawData(false);
    raw.visualSubbeats = {
      subdivisions: 64,
      items: Array.from({ length: 128 }, (_, idx) => {
        const pitches = new Array<number>(12).fill(0);
        pitches[idx % 12] = 1;
        return {
          loudness_start: -40 + idx * 0.25,
          loudness_max: -36 + idx * 0.25,
          pitches,
          timbre: [idx, idx * 0.5, -idx * 0.25, idx * 0.1],
        };
      }),
    };

    const expanded64 = expandVisualizationData(raw, 64);
    expect(expanded64.density).toBe(64);
    expect(expanded64.data.beats).toHaveLength(128);
    expect(expanded64.data.lastBranchPoint).toBe(64);
    expect(expanded64.data.beats[1].start).toBeCloseTo(1 / 64);

    const expanded32 = expandVisualizationData(raw, 32);
    expect(expanded32.density).toBe(32);
    expect(expanded32.data.beats).toHaveLength(64);
    expect(expanded32.data.beats[1].start).toBeCloseTo(1 / 32);
  });

  it("expands beats to 128x and downsamples 128x visualSubbeats cleanly to 64x", () => {
    const raw = makeRawData(false);
    raw.visualSubbeats = {
      subdivisions: 128,
      items: Array.from({ length: 256 }, (_, idx) => {
        const pitches = new Array<number>(12).fill(0);
        pitches[idx % 12] = 1;
        return {
          loudness_start: -42 + idx * 0.125,
          loudness_max: -38 + idx * 0.125,
          pitches,
          timbre: [idx, idx * 0.5, -idx * 0.25, idx * 0.1],
        };
      }),
    };

    const expanded128 = expandVisualizationData(raw, 128);
    expect(expanded128.density).toBe(128);
    expect(expanded128.data.beats).toHaveLength(256);
    expect(expanded128.data.lastBranchPoint).toBe(128);
    expect(expanded128.data.beats[1].start).toBeCloseTo(1 / 128);

    const expanded64 = expandVisualizationData(raw, 64);
    expect(expanded64.density).toBe(64);
    expect(expanded64.data.beats).toHaveLength(128);
    expect(expanded64.data.beats[1].start).toBeCloseTo(1 / 64);
  });

  it("scales comet trail length by +4 points per density level (8..36 across 1x..128x)", () => {
    expect(resolveVisualTrailLength(1)).toBe(8);
    expect(resolveVisualTrailLength(2)).toBe(12);
    expect(resolveVisualTrailLength(4)).toBe(16);
    expect(resolveVisualTrailLength(8)).toBe(20);
    expect(resolveVisualTrailLength(16)).toBe(24);
    expect(resolveVisualTrailLength(32)).toBe(28);
    expect(resolveVisualTrailLength(64)).toBe(32);
    expect(resolveVisualTrailLength(128)).toBe(36);
  });
});
