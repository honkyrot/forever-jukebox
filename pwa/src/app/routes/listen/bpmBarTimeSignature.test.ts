import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_TIME_SIGNATURE_BRANCH_MODE } from "@forever-jukebox/shared";
import {
  isBpmBarDownbeat,
  resolveBpmBarActiveSegment,
  resolveBpmBarBeatTicks,
  resolveBpmBarPulseLayout,
  resolveBpmBarSegmentCount,
  resolveBpmBarSmoothAnimation,
  resolveEffectiveMetronomeConfig,
  resolveHudMeterReadout,
  resolveStoredBpmBarBeatOffsetForTrack,
  resolveStoredBpmBarGrouping,
  resolveTrackMeterMapState,
  storeBpmBarBeatOffsetForTrack,
  storeBpmBarGrouping,
  storeTrackMeterMapOverride,
  type BpmBarTimeSignatureInput,
} from "./bpmBarTimeSignature";

function createInput(
  overrides: Partial<BpmBarTimeSignatureInput> = {},
): BpmBarTimeSignatureInput {
  return {
    bpmBarTimeSignatureMode: "auto",
    bpmBarNumerator: 4,
    bpmBarDenominator: 4,
    bpmBarBeatOffset: 0,
    multiTrackEnabled: false,
    coverSyncEnabled: false,
    timeSignatureBranchingEnabled: false,
    timeSignatureBranchMode: DEFAULT_TIME_SIGNATURE_BRANCH_MODE,
    timeSignatureNumerator: 4,
    timeSignatureDenominator: 4,
    timeSignatureTrackOffsets: [0],
    timeSignatureSimilarityRestrictEnabled: false,
    timeSignatureSimilarityNumerator: 4,
    timeSignatureSimilarityDenominator: 4,
    metronomeEnabled: false,
    metronomeDetectedBeatsPerBar: 4,
    ...overrides,
  };
}

describe("bpmBarTimeSignature", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it("resolves segment count for off, custom, and auto modes", () => {
    expect(
      resolveBpmBarSegmentCount(
        createInput({ bpmBarTimeSignatureMode: "off" }),
      ),
    ).toBeNull();

    // Auto mode defaults to 4/4 segments (or detected bar length) even when metronome is off.
    expect(resolveBpmBarSegmentCount(createInput())).toBe(4);
    expect(
      resolveBpmBarActiveSegment(createInput(), 0, { which: 0 }),
    ).toEqual({ segmentCount: 4, activeSegmentIndex: 0 });
    expect(
      resolveBpmBarActiveSegment(createInput(), 2, { which: 2 }),
    ).toEqual({ segmentCount: 4, activeSegmentIndex: 2 });

    expect(
      resolveBpmBarSegmentCount(
        createInput({
          bpmBarTimeSignatureMode: "custom",
          bpmBarNumerator: 3,
          bpmBarDenominator: 4,
        }),
      ),
    ).toBe(3);

    expect(
      resolveBpmBarSegmentCount(
        createInput({
          bpmBarTimeSignatureMode: "auto",
          timeSignatureSimilarityRestrictEnabled: true,
          timeSignatureSimilarityNumerator: 5,
          timeSignatureSimilarityDenominator: 4,
        }),
      ),
    ).toBe(5);

    expect(
      resolveBpmBarSegmentCount(
        createInput({
          bpmBarTimeSignatureMode: "auto",
          metronomeEnabled: true,
          metronomeDetectedBeatsPerBar: 5,
        }),
      ),
    ).toBe(5);
    expect(
      resolveEffectiveMetronomeConfig(
        createInput({
          bpmBarTimeSignatureMode: "custom",
          bpmBarNumerator: 3,
          bpmBarDenominator: 4,
          bpmBarBeatOffset: -1,
        }),
      ),
    ).toEqual({ beatsPerBarOverride: 3, beatOffset: -1 });
    expect(
      isBpmBarDownbeat(
        createInput({
          bpmBarTimeSignatureMode: "custom",
          bpmBarNumerator: 3,
          bpmBarDenominator: 4,
          bpmBarBeatOffset: -1,
        }),
        2,
        null,
      ),
    ).toBe(true);
  });

  it("resolves active segment index respecting track offsets in custom mode", () => {
    const input = createInput({
      bpmBarTimeSignatureMode: "custom",
      bpmBarNumerator: 4,
      bpmBarDenominator: 4,
      bpmBarBeatOffset: 1,
    });
    expect(resolveBpmBarActiveSegment(input, 1, null)).toEqual({
      segmentCount: 4,
      activeSegmentIndex: 0,
    });
    expect(resolveBpmBarActiveSegment(input, 4, null)).toEqual({
      segmentCount: 4,
      activeSegmentIndex: 3,
    });
  });

  it("computes smooth sweep fractions and elapsed compensation", () => {
    const anim = resolveBpmBarSmoothAnimation({
      segmentCount: 4,
      activeSegmentIndex: 2,
      beatIndex: 2,
      beat: { which: 2, duration: 0.5, start: 1.0 },
      playbackRate: 1,
      currentTimeSec: 1.1,
    });
    expect(anim).not.toBeNull();
    expect(anim?.isDownbeat).toBe(false);
    expect(anim?.toFraction).toBeCloseTo(0.75);
    expect(anim?.fromFraction).toBeGreaterThan(0.5);
    expect(anim?.durationMs).toBeCloseTo(400, -1);

    const downbeat = resolveBpmBarSmoothAnimation({
      segmentCount: 4,
      activeSegmentIndex: 0,
      beatIndex: 0,
      beat: { which: 0, duration: 0.5 },
    });
    expect(downbeat?.isDownbeat).toBe(true);
    expect(downbeat?.fromFraction).toBe(0);
    expect(downbeat?.toFraction).toBe(0.25);
  });

  it("stores per-track beat offsets and clears zero values", () => {
    storeBpmBarBeatOffsetForTrack("track-a", 2);
    expect(resolveStoredBpmBarBeatOffsetForTrack("track-a")).toBe(2);
    storeBpmBarBeatOffsetForTrack("track-a", 0);
    expect(resolveStoredBpmBarBeatOffsetForTrack("track-a")).toBe(0);
  });

  it("resolves /8 eighth-note groupings, sub-beat ticks, and persisted grouping overrides", () => {
    storeBpmBarGrouping("3+3+3");
    expect(resolveStoredBpmBarGrouping()).toBe("3+3+3");
    storeBpmBarGrouping("");
    expect(resolveStoredBpmBarGrouping()).toBe("");

    const input98 = createInput({
      bpmBarTimeSignatureMode: "custom",
      bpmBarNumerator: 9,
      bpmBarDenominator: 8,
    });
    const layout = resolveBpmBarPulseLayout(input98, 1, { which: 1, duration: 0.5 }, null, 1);
    expect(layout.segmentCount).toBe(9);
    expect(layout.subdivisionsPerBeat).toBe(2);
    expect(layout.groups).toEqual([3, 3, 3]);
    expect(layout.activeSegmentIndex).toBe(3);
    expect(layout.accentTier).toBe("group");

    const ticks = resolveBpmBarBeatTicks(input98, 1, { which: 1, duration: 0.5 });
    expect(ticks.map((t) => ({ sub: t.subdivisionIndex, seg: t.segmentIndex, accent: t.accent }))).toEqual([
      { sub: 0, seg: 2, accent: "beat" },
      { sub: 1, seg: 3, accent: "group" },
    ]);
  });

  it("keeps curated filename presets opt-in and morphs across pattern bars when enabled", () => {
    const initial = resolveTrackMeterMapState({
      trackId: "fp-gilded",
      filename: "04 - Gilded Runner.flac",
    });
    expect(initial.source).toBe("none");
    expect(initial.curatedDisabled).toBe(true);
    expect(initial.curatedEntry?.id).toBe("gilded-runner-hoyo-mix");
    expect(initial.sections).toEqual([]);

    storeTrackMeterMapOverride("fp-gilded", { useCurated: true });
    const resolved = resolveTrackMeterMapState({
      trackId: "fp-gilded",
      filename: "04 - Gilded Runner.flac",
    });
    expect(resolved.source).toBe("curated");
    expect(resolved.curatedEntry?.id).toBe("gilded-runner-hoyo-mix");

    const beats = Array.from({ length: 16 }, (_, idx) => ({
      which: idx,
      localWhich: idx,
      start: idx * 0.5,
      duration: 0.5,
      prev: null,
      next: null,
      overlappingSegments: [],
      neighbors: [],
      allNeighbors: [],
    }));
    const input = createInput({
      bpmBarTimeSignatureMode: "auto",
      meterSections: resolved.sections,
    });

    // Intro pattern cycles 5/8 -> 7/8 -> 8/8: beat 0 is 5/8 downbeat, beat 2 sub 1 is 7/8 downbeat.
    const b0 = resolveBpmBarPulseLayout(input, 0, beats[0], beats, 0);
    expect(b0.segmentCount).toBe(5);
    expect(b0.meterLabel).toBe("5/8");
    const b2sub1 = resolveBpmBarPulseLayout(input, 2, beats[2], beats, 1);
    expect(b2sub1.segmentCount).toBe(7);
    expect(b2sub1.meterLabel).toBe("7/8");
    expect(b2sub1.activeSegmentIndex).toBe(0);
    expect(b2sub1.accentTier).toBe("downbeat");

    expect(resolveHudMeterReadout(input, 2, beats[2], beats, 1).label).toBe("7/8");

    storeTrackMeterMapOverride("fp-gilded", null);
    expect(
      resolveTrackMeterMapState({
        trackId: "fp-gilded",
        filename: "04 - Gilded Runner.flac",
      }).sections,
    ).toEqual([]);
  });

  it("morphs Auto BPM bar segments dynamically across variable analyzed bar lengths", () => {
    const bar5 = {
      start: 0,
      duration: 2.5,
      which: 0,
      prev: null,
      next: null as unknown as never,
      overlappingSegments: [],
      neighbors: [],
      allNeighbors: [],
      children: Array.from({ length: 5 }, (_, i) => ({ which: i })),
    };
    const bar4 = {
      start: 2.5,
      duration: 2.0,
      which: 1,
      prev: bar5,
      next: null,
      overlappingSegments: [],
      neighbors: [],
      allNeighbors: [],
      children: Array.from({ length: 4 }, (_, i) => ({ which: 5 + i })),
    };
    (bar5 as { next: unknown }).next = bar4;

    const input = createInput({ metronomeDetectedBeatsPerBar: 4 });
    const oddBeat = resolveBpmBarPulseLayout(
      input,
      3,
      { which: 3, indexInParent: 3, parent: bar5 as never },
    );
    expect(oddBeat.segmentCount).toBe(5);
    expect(oddBeat.activeSegmentIndex).toBe(3);
    expect(oddBeat.groups).toEqual([3, 2]);
    expect(oddBeat.accentTier).toBe("group");
    expect(
      resolveHudMeterReadout(input, 3, {
        which: 3,
        indexInParent: 3,
        parent: bar5 as never,
      }).label,
    ).toBe("5/4");

    const evenBeat = resolveBpmBarPulseLayout(
      input,
      5,
      { which: 5, indexInParent: 0, parent: bar4 as never },
    );
    expect(evenBeat.segmentCount).toBe(4);
    expect(
      resolveHudMeterReadout(input, 5, {
        which: 5,
        indexInParent: 0,
        parent: bar4 as never,
      }).label,
    ).toBeNull();
  });
});
