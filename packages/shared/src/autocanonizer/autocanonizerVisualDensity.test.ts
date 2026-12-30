import { describe, expect, it } from "vitest";
import type { Segment, VisualSubbeats } from "../engine/types";
import type { CanonizerBeat } from "./AutocanonizerViz";
import { expandCanonizerBeats } from "./autocanonizerVisualDensity";

function makeSeg(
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
    timbre: [timbreBase, timbreBase + 5, timbreBase - 3, timbreBase + 1],
  };
}

function makeCanonizerBeats(count: number): CanonizerBeat[] {
  const beats: CanonizerBeat[] = [];
  for (let i = 0; i < count; i += 1) {
    const segA = makeSeg(i * 2, i * 1.0, 0.5, i % 12, -18 + i, 10 + i * 2);
    const segB = makeSeg(
      i * 2 + 1,
      i * 1.0 + 0.5,
      0.5,
      (i + 4) % 12,
      -10 + i,
      20 + i * 2,
    );
    const beat = {
      start: i * 1.0,
      duration: 1.0,
      confidence: 0.9,
      which: i,
      prev: null,
      next: null,
      overlappingSegments: [segA, segB],
      oseg: segA,
      neighbors: [],
      allNeighbors: [],
      section: 0,
      volume: 0.5,
      median_volume: 0.5,
      color: "#4488ff",
      otherGain: 1,
    } as unknown as CanonizerBeat;
    beat.other = beat;
    beats.push(beat);
  }
  for (let i = 0; i < count; i += 1) {
    beats[i].prev = i > 0 ? beats[i - 1] : null;
    beats[i].next = i < count - 1 ? beats[i + 1] : null;
    beats[i].other = beats[(i + 1) % count];
    beats[i].gold = beats[(i + 2) % count];
    beats[i].goldGain = 1;
  }
  return beats;
}

describe("expandCanonizerBeats", () => {
  it("returns original beats unchanged at 1x density", () => {
    const main = makeCanonizerBeats(3);
    const expanded = expandCanonizerBeats(main, undefined, [], undefined, 1);
    expect(expanded.density).toBe(1);
    expect(expanded.beats).toBe(main);
  });

  it("expands beats to 4x using backend quarter-beat visualSubbeats and maps voice links cleanly", () => {
    const main = makeCanonizerBeats(3);
    const visualSubbeats: VisualSubbeats = {
      subdivisions: 4,
      items: Array.from({ length: 12 }, (_, idx) => {
        const pitches = new Array<number>(12).fill(0);
        pitches[idx % 12] = 1;
        return {
          loudness_start: -28 + idx * 2,
          loudness_max: -24 + idx * 2,
          pitches,
          timbre: [idx * 4, idx * 2, -idx, idx * 0.5],
        };
      }),
    };

    const expanded = expandCanonizerBeats(
      main,
      visualSubbeats,
      [],
      undefined,
      4,
    );

    expect(expanded.density).toBe(4);
    expect(expanded.beats).toHaveLength(12);
    expect(expanded.beats[0].start).toBeCloseTo(0);
    expect(expanded.beats[1].start).toBeCloseTo(0.25);
    expect(expanded.beats[2].start).toBeCloseTo(0.5);
    expect(expanded.beats[3].start).toBeCloseTo(0.75);

    // Every quarter-beat receives its distinct pitch class from visualSubbeats.
    for (let i = 0; i < 12; i += 1) {
      expect(expanded.beats[i].overlappingSegments[0].pitches[i]).toBe(1);
    }

    // Voice pointers advance cleanly across consecutive sub-beats without false jumps.
    // Raw beat 0 pointed `other` to raw beat 1 -> visual sub-beats 0..3 point to 4..7.
    expect(expanded.beats[0].other.which).toBe(4);
    expect(expanded.beats[1].other.which).toBe(5);
    expect(expanded.beats[2].other.which).toBe(6);
    expect(expanded.beats[3].other.which).toBe(7);
    expect(expanded.beats[1].gold?.which).toBe(9);
  });

  it("stays at 1x without visualSubbeats and maps dual-song targets when both tracks have visualSubbeats", () => {
    const main = makeCanonizerBeats(2);
    const other = makeCanonizerBeats(2);
    main[0].other = other[1];
    main[1].other = other[0];

    // Without visualSubbeats, expansion stays at 1x until reanalyzed.
    const unanalyzed = expandCanonizerBeats(main, undefined, other, undefined, 2);
    expect(unanalyzed.density).toBe(1);
    expect(unanalyzed.beats).toBe(main);

    const makeSubbeats = (): VisualSubbeats => ({
      subdivisions: 2,
      items: Array.from({ length: 4 }, (_, idx) => {
        const pitches = new Array<number>(12).fill(0);
        pitches[idx % 12] = 1;
        return {
          loudness_start: -22 + idx * 2,
          loudness_max: -18 + idx * 2,
          pitches,
          timbre: [idx * 4, idx * 2, -idx, idx * 0.5],
        };
      }),
    });

    const expanded = expandCanonizerBeats(
      main,
      makeSubbeats(),
      other,
      makeSubbeats(),
      2,
    );

    expect(expanded.density).toBe(2);
    expect(expanded.beats).toHaveLength(4);
    expect(expanded.otherBeats).toHaveLength(4);
    // Dual-song target references resolve into `expanded.otherBeats`.
    expect(expanded.beats[0].other).toBe(expanded.otherBeats[2]);
    expect(expanded.beats[1].other).toBe(expanded.otherBeats[3]);
    expect(expanded.beats[2].other).toBe(expanded.otherBeats[0]);
  });

  it("expands beats to 16x and downsamples 16x analysis to 8x with aligned voice links", () => {
    const main = makeCanonizerBeats(2);
    const subbeats16: VisualSubbeats = {
      subdivisions: 16,
      items: Array.from({ length: 32 }, (_, idx) => {
        const pitches = new Array<number>(12).fill(0);
        pitches[idx % 12] = 1;
        return {
          loudness_start: -34 + idx,
          loudness_max: -30 + idx,
          pitches,
          timbre: [idx * 2, idx, -idx, idx * 0.5],
        };
      }),
    };

    const expanded16 = expandCanonizerBeats(main, subbeats16, [], undefined, 16);
    expect(expanded16.density).toBe(16);
    expect(expanded16.beats).toHaveLength(32);
    expect(expanded16.beats[0].other.which).toBe(16);
    expect(expanded16.beats[15].other.which).toBe(31);

    const expanded8 = expandCanonizerBeats(main, subbeats16, [], undefined, 8);
    expect(expanded8.density).toBe(8);
    expect(expanded8.beats).toHaveLength(16);
    expect(expanded8.beats[0].other.which).toBe(8);
    expect(expanded8.beats[7].other.which).toBe(15);
  });
});
