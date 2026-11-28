import { describe, expect, it } from "vitest";
import type { CanonizerBeat } from "./AutocanonizerViz";
import {
  planCanonizerRender,
  type CanonizerRenderSegment,
} from "./canonizerRenderPlan";

// Contiguous linked beats; `others[i]` is the index beat `i` is paired with.
function makeBeats(start: number, durations: number[], others: number[]) {
  let cursor = start;
  const beats = durations.map((duration, which) => {
    const beat = { which, start: cursor, duration, otherGain: 1 };
    cursor += duration;
    return beat as unknown as CanonizerBeat;
  });
  beats.forEach((beat, index) => {
    beat.prev = beats[index - 1] ?? null;
    beat.next = beats[index + 1] ?? null;
    beat.other = beats[others[index]];
  });
  return beats;
}

function expectSegments(
  actual: CanonizerRenderSegment[],
  expected: Array<[number, number, number, number]>,
) {
  expect(actual).toHaveLength(expected.length);
  expected.forEach(([outputStart, duration, sourceOffset, gain], index) => {
    expect(actual[index].outputStart).toBeCloseTo(outputStart);
    expect(actual[index].duration).toBeCloseTo(duration);
    expect(actual[index].sourceOffset).toBeCloseTo(sourceOffset);
    expect(actual[index].gain).toBeCloseTo(gain);
  });
}

const centered = { mainPan: 0, otherPan: 0 };

describe("planCanonizerRender", () => {
  it("returns null without beats", () => {
    expect(
      planCanonizerRender([], { finishOutSong: false, ...centered }),
    ).toBeNull();
  });

  it("plans one pass of both voices when not finishing out", () => {
    const beats = makeBeats(2, [1, 1, 1, 1], [2, 3, 0, 1]);
    beats[1].otherGain = 0.5;
    beats[2].otherGain = 0.5;

    const plan = planCanonizerRender(beats, {
      finishOutSong: false,
      mainPan: -0.5,
      otherPan: 0.25,
    });

    expect(plan?.durationSeconds).toBeCloseTo(4);
    expect(plan?.voices.map((voice) => voice.pan)).toEqual([-0.5, 0.25]);
    expectSegments(plan!.voices[0].segments, [[0, 4, 2, 0.55]]);
    // The other voice runs on through sequential partners and restarts at the jump.
    expectSegments(plan!.voices[1].segments, [
      [0, 1, 4, 0.45],
      [1, 1, 4, 0.225],
      [2, 1, 0, 0.225],
      [3, 1, 0, 0.45],
    ]);
  });

  it("ends the main voice at the final beat and plays the other voice out", () => {
    const beats = makeBeats(2, [1, 1, 1, 1], [2, 3, 0, 1]);
    beats[1].otherGain = 0.5;

    const plan = planCanonizerRender(beats, {
      finishOutSong: true,
      ...centered,
    });

    expect(plan?.durationSeconds).toBeCloseTo(6);
    expectSegments(plan!.voices[0].segments, [[0, 3, 2, 0.55]]);
    expectSegments(plan!.voices[1].segments, [
      [0, 1, 4, 0.45],
      [1, 1, 4, 0.225],
      [2, 1, 0, 0.45],
      // From the final beat's partner to the end of the track.
      [3, 1, 0, 0.225],
      [4, 1, 0, 0.45],
      [5, 1, 0, 0.45],
    ]);
  });

  it("resyncs the other voice once it drifts past the skew limit", () => {
    const beats = makeBeats(
      0,
      [1, 1, 1, 0.97, 0.97, 0.97],
      [3, 4, 5, 3, 4, 5],
    );

    const plan = planCanonizerRender(beats, {
      finishOutSong: false,
      ...centered,
    });

    const offsets = plan!.voices[1].segments.map(
      (segment) => segment.sourceOffset,
    );
    expect(offsets[0]).toBeCloseTo(3);
    expect(offsets[1]).toBeCloseTo(3);
    expect(offsets[2]).toBeCloseTo(2.94);
  });

  it("plans a 2-song dual mix with sourceIndex 1 and otherBeats finish-out", () => {
    const main = makeBeats(0, [1, 1], [0, 0]);
    const other = makeBeats(10, [1, 1, 1], [0, 1, 2]);
    main[0].other = other[1];
    main[1].other = other[0];

    const plan = planCanonizerRender(main, {
      finishOutSong: true,
      mainPan: -0.25,
      otherPan: 0.25,
      mainGain: 1.5,
      otherGain: 0.5,
      isDual: true,
      otherBeats: other,
    });

    expect(plan?.voices.map((v) => v.sourceIndex)).toEqual([0, 1]);
    expect(plan?.durationSeconds).toBeCloseTo(4);
    expectSegments(plan!.voices[0].segments, [[0, 1, 0, 0.55 * 1.5]]);
    expectSegments(plan!.voices[1].segments, [
      [0, 1, 11, 0.45 * 0.5],
      [1, 1, 9, 0.45 * 0.5],
      [2, 1, 9, 0.45 * 0.5],
      [3, 1, 9, 0.45 * 0.5],
    ]);
  });

  it("plans a 4-voice quad mix with quad blend weights, gains, and pink sync resync", () => {
    const main = makeBeats(0, [1, 1], [1, 0]);
    const other = makeBeats(5, [0.95, 0.95], [0, 1]);
    main[0].pink = other[0];
    main[1].pink = other[1];
    main[0].pinkGain = 1;
    main[1].pinkGain = 0.5;
    main[0].gold = other[1];
    main[1].gold = other[0];
    main[0].goldGain = 0.5;
    main[1].goldGain = 1;

    const plan = planCanonizerRender(main, {
      finishOutSong: false,
      mainPan: -0.5,
      otherPan: -0.25,
      pinkPan: 0.25,
      goldPan: 0.5,
      mainGain: 1,
      otherGain: 1.5,
      pinkGain: 0.5,
      goldGain: 2,
      isDual: true,
      quadMode: true,
      otherBeats: other,
    });

    expect(plan?.voices).toHaveLength(4);
    expect(plan?.voices.map((v) => v.sourceIndex)).toEqual([0, 0, 1, 1]);
    expect(plan?.voices.map((v) => v.pan)).toEqual([-0.5, -0.25, 0.25, 0.5]);
    expectSegments(plan!.voices[0].segments, [[0, 2, 0, 0.4]]);
    expectSegments(plan!.voices[1].segments, [
      [0, 1, 1, 0.31 * 1.5],
      [1, 1, -1, 0.31 * 1.5],
    ]);
    // Pink resyncs on beat 1 because |1 - 0.95| = 0.05 > QUAD_SYNC_MAX_SKEW_DELTA (0.025).
    expectSegments(plan!.voices[2].segments, [
      [0, 1, 5, 0.4 * 0.5],
      [1, 1, 4.95, 0.4 * 0.5 * 0.5],
    ]);
    expectSegments(plan!.voices[3].segments, [
      [0, 1, 5.95, 0.31 * 2 * 0.5],
      [1, 1, 4, 0.31 * 2],
    ]);
  });

  it("plans a 3-voice single-song trio with 0.48/0.36/0.36 weights, muted sections, and dual-branch finish-out", () => {
    const beats = makeBeats(0, [1, 1, 1, 1], [1, 2, 3, 2]);
    beats[0].gold = beats[2];
    beats[0].goldGain = 1;
    beats[1].gold = beats[1];
    beats[1].goldGain = 0;
    beats[2].gold = beats[0];
    beats[2].goldGain = 0.5;
    beats[3].gold = beats[1];
    beats[3].goldGain = 1;

    const looped = planCanonizerRender(beats, {
      finishOutSong: false,
      mainPan: -0.25,
      otherPan: 0.25,
      goldPan: 0.75,
      trioMode: true,
    });
    expect(looped?.voices).toHaveLength(3);
    expect(looped?.voices.map((v) => v.sourceIndex)).toEqual([0, 0, 0]);
    expect(looped?.voices.map((v) => v.pan)).toEqual([-0.25, 0.25, 0.75]);
    expect(looped?.durationSeconds).toBeCloseTo(4);
    expectSegments(looped!.voices[0].segments, [[0, 4, 0, 0.48]]);
    expectSegments(looped!.voices[1].segments, [
      [0, 1, 1, 0.36],
      [1, 1, 1, 0.36],
      [2, 1, 1, 0.36],
      [3, 1, -1, 0.36],
    ]);
    expectSegments(looped!.voices[2].segments, [
      [0, 1, 2, 0.36],
      [1, 1, 0, 0],
      [2, 1, -2, 0.18],
      [3, 1, -2, 0.36],
    ]);

    // Finish-out: final beat (index 3) has other=2 (2 beats left) and gold=1 (3 beats left).
    // Both play out until both reach beat 3 (total 3s main + 3s finish-out = 6s).
    const finishOut = planCanonizerRender(beats, {
      finishOutSong: true,
      mainPan: 0,
      otherPan: 0,
      goldPan: 0,
      trioMode: true,
    });
    expect(finishOut?.durationSeconds).toBeCloseTo(6);
    expectSegments(finishOut!.voices[0].segments, [[0, 3, 0, 0.48]]);
    expectSegments(finishOut!.voices[1].segments, [
      [0, 1, 1, 0.36],
      [1, 1, 1, 0.36],
      [2, 1, 1, 0.36],
      [3, 1, -1, 0.36],
      [4, 1, -1, 0.36],
    ]);
    expectSegments(finishOut!.voices[2].segments, [
      [0, 1, 2, 0.36],
      [1, 1, 0, 0],
      [2, 1, -2, 0.18],
      [3, 1, -2, 0.36],
      [4, 1, -2, 0.36],
      [5, 1, -2, 0.36],
    ]);
  });

  it("stops Gold at the final beat during trio finish-out if Gold was muted on the final beat", () => {
    const beats = makeBeats(0, [1, 1, 1], [1, 2, 1]);
    beats[0].gold = beats[2];
    beats[0].goldGain = 1;
    beats[1].gold = beats[0];
    beats[1].goldGain = 1;
    beats[2].gold = beats[2];
    beats[2].goldGain = 0;

    const plan = planCanonizerRender(beats, {
      finishOutSong: true,
      mainPan: 0,
      otherPan: 0,
      goldPan: 0,
      trioMode: true,
    });
    // Final beat (2) has other=1 (2 beats left: 1, 2) and muted gold -> total 2s + 2s = 4s.
    expect(plan?.durationSeconds).toBeCloseTo(4);
    expect(plan!.voices[2].segments).toHaveLength(2);
  });

  it("mixes 4 single-song voices (0.44/0.32/0.32/0.32) and finishes out all active branches", () => {
    const beats = makeBeats(0, [1, 1, 1, 1], [1, 2, 3, 2]);
    beats[0].gold = beats[2];
    beats[0].goldGain = 1;
    beats[1].gold = beats[3];
    beats[1].goldGain = 1;
    beats[2].gold = beats[0];
    beats[2].goldGain = 0.5;
    beats[3].gold = beats[2];
    beats[3].goldGain = 1;

    beats[0].pink = beats[3];
    beats[0].pinkGain = 1;
    beats[1].pink = beats[1];
    beats[1].pinkGain = 0; // muted section
    beats[2].pink = beats[1];
    beats[2].pinkGain = 0.5; // ducked entry
    beats[3].pink = beats[0];
    beats[3].pinkGain = 1; // 4 beats left in finish-out: 0, 1, 2, 3

    const looped = planCanonizerRender(beats, {
      finishOutSong: false,
      mainPan: -0.5,
      otherPan: 0.5,
      goldPan: 0.25,
      pinkPan: -0.25,
      singleVoiceCount: 4,
    });
    expect(looped?.voices).toHaveLength(4);
    expect(looped?.voices.map((v) => v.sourceIndex)).toEqual([0, 0, 0, 0]);
    expect(looped?.voices.map((v) => v.pan)).toEqual([-0.5, 0.5, 0.25, -0.25]);
    expect(looped?.durationSeconds).toBeCloseTo(4);
    expectSegments(looped!.voices[0].segments, [[0, 4, 0, 0.44]]);
    expectSegments(looped!.voices[3].segments, [
      [0, 1, 3, 0.32],
      [1, 1, 0, 0],
      [2, 1, -1, 0.16],
      [3, 1, -3, 0.32],
    ]);

    // Finish-out: main stops at beat 3 (t=3); other finishes at t=5, gold finishes at t=5, pink plays 0,1,2,3 (t=7).
    const finishOut = planCanonizerRender(beats, {
      finishOutSong: true,
      mainPan: 0,
      otherPan: 0,
      goldPan: 0,
      pinkPan: 0,
      singleVoiceCount: 4,
    });
    expect(finishOut?.durationSeconds).toBeCloseTo(7);
    expectSegments(finishOut!.voices[0].segments, [[0, 3, 0, 0.44]]);
    expect(finishOut!.voices[1].segments).toHaveLength(5);
    expect(finishOut!.voices[2].segments).toHaveLength(5);
    expectSegments(finishOut!.voices[3].segments, [
      [0, 1, 3, 0.32],
      [1, 1, 0, 0],
      [2, 1, -1, 0.16],
      [3, 1, -3, 0.32],
      [4, 1, -3, 0.32],
      [5, 1, -3, 0.32],
      [6, 1, -3, 0.32],
    ]);
  });

  it("plans an 8-voice octuple (4+4) mix with 0.31/0.23 weights, muted branches, and skew resync", () => {
    const main = makeBeats(0, [1, 1], [1, 0]);
    const other = makeBeats(5, [0.95, 0.95], [0, 1]);
    main[0].pink = other[0];
    main[1].pink = other[1];
    main[0].pinkGain = 1;
    main[1].pinkGain = 1;
    main[0].gold = other[1];
    main[1].gold = other[0];
    main[0].goldGain = 1;
    main[1].goldGain = 1;
    main[0].violet = main[1];
    main[1].violet = main[0];
    main[0].violetGain = 1;
    main[1].violetGain = 0;
    main[0].aqua = main[0];
    main[1].aqua = main[1];
    main[0].aquaGain = 0.5;
    main[1].aquaGain = 1;
    main[0].red = other[0];
    main[1].red = other[1];
    main[0].redGain = 1;
    main[1].redGain = 1;
    main[0].lime = other[1];
    main[1].lime = other[0];
    main[0].limeGain = 0;
    main[1].limeGain = 1;

    const plan = planCanonizerRender(main, {
      finishOutSong: false,
      mainPan: -0.5,
      otherPan: -0.25,
      pinkPan: 0.25,
      goldPan: 0.5,
      violetPan: -0.75,
      aquaPan: -0.1,
      redPan: 0.75,
      limePan: 0.1,
      violetGain: 1.5,
      aquaGain: 2,
      redGain: 0.5,
      limeGain: 1,
      isDual: true,
      dualVoiceCount: 8,
      otherBeats: other,
    });

    expect(plan?.voices).toHaveLength(8);
    expect(plan?.voices.map((v) => v.sourceIndex)).toEqual([
      0, 0, 1, 1, 0, 0, 1, 1,
    ]);
    expect(plan?.voices.map((v) => v.pan)).toEqual([
      -0.5, -0.25, 0.25, 0.5, -0.75, -0.1, 0.75, 0.1,
    ]);
    expectSegments(plan!.voices[0].segments, [[0, 2, 0, 0.31]]);
    expectSegments(plan!.voices[1].segments, [
      [0, 1, 1, 0.23],
      [1, 1, -1, 0.23],
    ]);
    expectSegments(plan!.voices[2].segments, [
      [0, 1, 5, 0.31],
      [1, 1, 4.95, 0.31],
    ]);
    expectSegments(plan!.voices[3].segments, [
      [0, 1, 5.95, 0.23],
      [1, 1, 4, 0.23],
    ]);
    expectSegments(plan!.voices[4].segments, [
      [0, 1, 1, 0.23 * 1.5],
      [1, 1, 0, 0],
    ]);
    expectSegments(plan!.voices[5].segments, [
      [0, 1, 0, 0.23 * 2 * 0.5],
      [1, 1, 0, 0.23 * 2],
    ]);
    expectSegments(plan!.voices[6].segments, [
      [0, 1, 5, 0.23 * 0.5],
      [1, 1, 4.95, 0.23 * 0.5],
    ]);
    expectSegments(plan!.voices[7].segments, [
      [0, 1, 0, 0],
      [1, 1, 4, 0.23],
    ]);
  });

  it("mixes 8 single-song voices (0.33/0.24) and finishes out voices 5-8", () => {
    const beats = makeBeats(0, [1, 1, 1], [1, 2, 1]);
    beats[0].gold = beats[2];
    beats[0].goldGain = 1;
    beats[1].gold = beats[0];
    beats[1].goldGain = 1;
    beats[2].gold = beats[2];
    beats[2].goldGain = 1;
    beats[0].pink = beats[1];
    beats[0].pinkGain = 1;
    beats[1].pink = beats[2];
    beats[1].pinkGain = 1;
    beats[2].pink = beats[2];
    beats[2].pinkGain = 1;
    beats[0].violet = beats[2];
    beats[0].violetGain = 1;
    beats[1].violet = beats[1];
    beats[1].violetGain = 0;
    beats[2].violet = beats[0];
    beats[2].violetGain = 1; // 3 beats left in finish-out: 0, 1, 2
    beats[0].red = beats[1];
    beats[0].redGain = 1;
    beats[1].red = beats[2];
    beats[1].redGain = 1;
    beats[2].red = beats[1];
    beats[2].redGain = 1;
    beats[0].lime = beats[0];
    beats[0].limeGain = 0;
    beats[1].lime = beats[0];
    beats[1].limeGain = 0;
    beats[2].lime = beats[2];
    beats[2].limeGain = 0;
    beats[0].aqua = beats[0];
    beats[0].aquaGain = 1;
    beats[1].aqua = beats[1];
    beats[1].aquaGain = 1;
    beats[2].aqua = beats[2];
    beats[2].aquaGain = 1;

    const looped = planCanonizerRender(beats, {
      finishOutSong: false,
      mainPan: -0.5,
      otherPan: 0.5,
      goldPan: 0.2,
      pinkPan: -0.2,
      violetPan: 0.4,
      redPan: -0.4,
      limePan: 0.7,
      aquaPan: -0.7,
      singleVoiceCount: 8,
    });
    expect(looped?.voices).toHaveLength(8);
    expect(looped?.voices.map((v) => v.sourceIndex)).toEqual([
      0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(looped?.voices.map((v) => v.pan)).toEqual([
      -0.5, 0.5, 0.2, -0.2, 0.4, -0.4, 0.7, -0.7,
    ]);
    expectSegments(looped!.voices[0].segments, [[0, 3, 0, 0.33]]);
    expectSegments(looped!.voices[4].segments, [
      [0, 1, 2, 0.24],
      [1, 1, 0, 0],
      [2, 1, -2, 0.24],
    ]);
    expectSegments(looped!.voices[6].segments, [
      [0, 1, 0, 0],
      [1, 1, 0, 0],
      [2, 1, 0, 0],
    ]);

    // Finish-out: main stops at beat 2 (t=2); other=1 (2 beats left), violet=0 (3 beats left) -> total 5s.
    const finishOut = planCanonizerRender(beats, {
      finishOutSong: true,
      mainPan: 0,
      otherPan: 0,
      singleVoiceCount: 8,
    });
    expect(finishOut?.durationSeconds).toBeCloseTo(5);
    expectSegments(finishOut!.voices[0].segments, [[0, 2, 0, 0.33]]);
    expectSegments(finishOut!.voices[4].segments, [
      [0, 1, 2, 0.24],
      [1, 1, 0, 0],
      [2, 1, -2, 0.24],
      [3, 1, -2, 0.24],
      [4, 1, -2, 0.24],
    ]);
  });
});
