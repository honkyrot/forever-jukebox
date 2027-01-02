import { beforeEach, describe, expect, it, vi } from "vitest";
import type { QuantumBase } from "@forever-jukebox/shared";
import {
  DEFAULT_BPM_BAR_SMOOTH_DURATION_MS,
  DEFAULT_BPM_BAR_STYLE,
  DEFAULT_BPM_BAR_TIME_SIGNATURE_MODE,
  deleteStoredCustomMeterPreset,
  MAX_BPM_BAR_SEGMENTS,
  MAX_BPM_BAR_SMOOTH_DURATION_MS,
  MAX_STORED_SIMILARITY_RESTRICT_TRACKS,
  MIN_BPM_BAR_SMOOTH_DURATION_MS,
  isBpmBarDownbeat,
  isPulseBpmBarStyle,
  isSmoothBpmBarStyle,
  normalizeBpmBarStyle,
  normalizeBpmBarTimeSignatureMode,
  readStoredBpmBarOffsetMap,
  readStoredCustomMeterPresets,
  readStoredTimeSignatureSimilarityRestrictMap,
  resolveBpmBarActiveSegment,
  resolveBpmBarBeatTicks,
  resolveBpmBarPulseLayout,
  resolveBpmBarSegmentCount,
  resolveBpmBarSmoothAnimation,
  resolveEffectiveMetronomeConfig,
  resolveHeroTitleBeatPulse,
  resolveHudMeterReadout,
  resolveStoredBpmBarBeatOffsetForTrack,
  resolveStoredBpmBarDenominator,
  resolveStoredBpmBarGrouping,
  resolveStoredBpmBarNumerator,
  resolveStoredBpmBarStyle,
  resolveStoredBpmBarTimeSignatureMode,
  resolveStoredHeroTitleBpmSyncEnabled,
  resolveStoredTimeSignatureSimilarityRestrictForTrack,
  resolveTrackMeterMapState,
  storeBpmBarBeatOffsetForTrack,
  storeBpmBarDenominator,
  storeBpmBarGrouping,
  storeBpmBarNumerator,
  storeBpmBarStyle,
  storeBpmBarTimeSignatureMode,
  storeHeroTitleBpmSyncEnabled,
  storeTimeSignatureSimilarityRestrictForTrack,
  storeTrackMeterMapOverride,
  upsertStoredCustomMeterPreset,
  type BpmBarTimeSignatureInput,
} from "./bpmBarTimeSignature";

function makeInput(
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
    timeSignatureBranchMode: "overwrite",
    timeSignatureNumerator: 4,
    timeSignatureDenominator: 4,
    timeSignatureTrackOffsets: [],
    timeSignatureSimilarityRestrictEnabled: false,
    timeSignatureSimilarityNumerator: 4,
    timeSignatureSimilarityDenominator: 4,
    metronomeEnabled: false,
    metronomeDetectedBeatsPerBar: 4,
    ...overrides,
  };
}

function makeBeat(
  which: number,
  extra: Partial<QuantumBase> = {},
): QuantumBase {
  return {
    start: which * 0.5,
    duration: 0.5,
    which,
    prev: null,
    next: null,
    overlappingSegments: [],
    neighbors: [],
    allNeighbors: [],
    ...extra,
  };
}

function stubLocalStorage() {
  const store = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  } as Storage;
}

describe("bpmBarTimeSignature", () => {
  beforeEach(() => {
    stubLocalStorage();
  });

  it("normalizes and persists BPM bar time-signature settings", () => {
    expect(normalizeBpmBarTimeSignatureMode(undefined)).toBe(
      DEFAULT_BPM_BAR_TIME_SIGNATURE_MODE,
    );
    expect(normalizeBpmBarTimeSignatureMode("off")).toBe("off");
    expect(normalizeBpmBarTimeSignatureMode("custom")).toBe("custom");
    expect(normalizeBpmBarTimeSignatureMode("unknown")).toBe("auto");

    expect(resolveStoredBpmBarTimeSignatureMode()).toBe("auto");
    expect(resolveStoredBpmBarNumerator()).toBe(4);
    expect(resolveStoredBpmBarDenominator()).toBe(4);
    expect(resolveStoredBpmBarBeatOffsetForTrack("song-a")).toBe(0);

    storeBpmBarTimeSignatureMode("custom");
    storeBpmBarNumerator(7);
    storeBpmBarDenominator(8);
    storeBpmBarBeatOffsetForTrack("song-a", -3);
    storeBpmBarBeatOffsetForTrack("song-b", 2);

    expect(resolveStoredBpmBarTimeSignatureMode()).toBe("custom");
    expect(resolveStoredBpmBarNumerator()).toBe(7);
    expect(resolveStoredBpmBarDenominator()).toBe(8);
    expect(resolveStoredBpmBarBeatOffsetForTrack("song-a")).toBe(-3);
    expect(resolveStoredBpmBarBeatOffsetForTrack("song-b")).toBe(2);
    expect(resolveStoredBpmBarBeatOffsetForTrack("song-c")).toBe(0);
    expect(readStoredBpmBarOffsetMap()).toEqual({ "song-a": -3, "song-b": 2 });

    // Resetting a song to 0 removes only its entry without affecting other songs.
    storeBpmBarBeatOffsetForTrack("song-a", 0);
    expect(resolveStoredBpmBarBeatOffsetForTrack("song-a")).toBe(0);
    expect(resolveStoredBpmBarBeatOffsetForTrack("song-b")).toBe(2);

    // Null/empty track IDs are safe no-ops and legacy scalar strings fall back to 0.
    storeBpmBarBeatOffsetForTrack(null, 4);
    expect(resolveStoredBpmBarBeatOffsetForTrack(null)).toBe(0);
    localStorage.setItem("fj-bpm-bar-ts-offset", "2");
    expect(resolveStoredBpmBarBeatOffsetForTrack("song-b")).toBe(0);
  });

  it("defaults auto mode to 4/4 segments (or detected bar length) and resolves solid bar when off", () => {
    const defaultAuto = makeInput();
    expect(resolveBpmBarSegmentCount(defaultAuto)).toBe(4);
    expect(resolveBpmBarActiveSegment(defaultAuto, 0, makeBeat(0))).toEqual({
      segmentCount: 4,
      activeSegmentIndex: 0,
    });
    expect(resolveBpmBarActiveSegment(defaultAuto, 1, makeBeat(1))).toEqual({
      segmentCount: 4,
      activeSegmentIndex: 1,
    });
    expect(resolveBpmBarActiveSegment(defaultAuto, 3, makeBeat(3))).toEqual({
      segmentCount: 4,
      activeSegmentIndex: 3,
    });
    expect(resolveBpmBarActiveSegment(defaultAuto, 4, makeBeat(4))).toEqual({
      segmentCount: 4,
      activeSegmentIndex: 0,
    });

    // Follows detected track bar length even when metronome is disabled, and falls back to 4/4 on invalid values.
    const detected34 = makeInput({
      metronomeEnabled: false,
      metronomeDetectedBeatsPerBar: 3,
      bpmBarBeatOffset: 1,
    });
    expect(resolveBpmBarSegmentCount(detected34)).toBe(3);
    expect(resolveBpmBarActiveSegment(detected34, 1, makeBeat(1))).toEqual({
      segmentCount: 3,
      activeSegmentIndex: 0,
    });
    expect(
      resolveBpmBarSegmentCount(
        makeInput({ metronomeDetectedBeatsPerBar: Number.NaN }),
      ),
    ).toBe(4);

    // Explicit "off" mode renders a single solid bar even if branching is active.
    expect(
      resolveBpmBarActiveSegment(
        makeInput({
          bpmBarTimeSignatureMode: "off",
          multiTrackEnabled: true,
          timeSignatureBranchingEnabled: true,
        }),
        0,
        makeBeat(0),
      ),
    ).toEqual({ segmentCount: null, activeSegmentIndex: null });
  });

  it("tracks multi-track time signatures in auto mode with proper priority and offsets", () => {
    // Similarity restrict (4/4) takes priority over combine auto-create (4/2).
    const bothInput = makeInput({
      multiTrackEnabled: true,
      timeSignatureSimilarityRestrictEnabled: true,
      timeSignatureSimilarityNumerator: 4,
      timeSignatureSimilarityDenominator: 4,
      timeSignatureBranchingEnabled: true,
      timeSignatureBranchMode: "combine",
      timeSignatureNumerator: 4,
      timeSignatureDenominator: 2,
      timeSignatureTrackOffsets: [0, 1],
    });
    expect(resolveBpmBarSegmentCount(bothInput)).toBe(4);
    expect(
      resolveBpmBarActiveSegment(
        bothInput,
        0,
        makeBeat(0, { trackIndex: 0, localWhich: 0 }),
      ),
    ).toEqual({ segmentCount: 4, activeSegmentIndex: 0 });
    expect(
      resolveBpmBarActiveSegment(
        bothInput,
        19,
        makeBeat(19, { trackIndex: 1, localWhich: 3 }),
      ),
    ).toEqual({ segmentCount: 4, activeSegmentIndex: 2 });

    // Overwrite mode takes priority over similarity restrict.
    const overwriteInput = makeInput({
      ...bothInput,
      timeSignatureBranchMode: "overwrite",
    });
    expect(resolveBpmBarSegmentCount(overwriteInput)).toBe(8);
    expect(
      resolveBpmBarActiveSegment(
        overwriteInput,
        7,
        makeBeat(7, { trackIndex: 0, localWhich: 7 }),
      ),
    ).toEqual({ segmentCount: 8, activeSegmentIndex: 7 });
  });

  it("follows metronome detected bar structure and BPM bar offset in auto mode", () => {
    const bar3 = { start: 0, duration: 1.5, which: 0, prev: null, next: null, overlappingSegments: [], neighbors: [], allNeighbors: [], children: [{}, {}, {}] as QuantumBase[] };
    const input = makeInput({
      metronomeEnabled: true,
      metronomeDetectedBeatsPerBar: 3,
      bpmBarBeatOffset: 1,
    });
    expect(
      resolveBpmBarActiveSegment(
        input,
        2,
        makeBeat(2, { indexInParent: 2, parent: bar3 }),
      ),
    ).toEqual({ segmentCount: 3, activeSegmentIndex: 1 });
    expect(
      isBpmBarDownbeat(input, 1, makeBeat(1, { indexInParent: 1, parent: bar3 })),
    ).toBe(true);
    expect(
      isBpmBarDownbeat(input, 2, makeBeat(2, { indexInParent: 2, parent: bar3 })),
    ).toBe(false);

    // Custom 6/4 with negative offset drives both BPM bar segments and metronome downbeats.
    const custom64 = makeInput({
      bpmBarTimeSignatureMode: "custom",
      bpmBarNumerator: 6,
      bpmBarDenominator: 4,
      bpmBarBeatOffset: -1,
      metronomeEnabled: true,
    });
    expect(resolveEffectiveMetronomeConfig(custom64)).toEqual({
      beatsPerBarOverride: 6,
      beatOffset: -1,
    });
    expect(
      resolveBpmBarActiveSegment(custom64, 5, makeBeat(5, { localWhich: 5 })),
    ).toEqual({ segmentCount: 6, activeSegmentIndex: 0 });
    expect(isBpmBarDownbeat(custom64, 5, makeBeat(5, { localWhich: 5 }))).toBe(
      true,
    );
  });

  it("supports custom time signatures and caps segments at MAX_BPM_BAR_SEGMENTS", () => {
    const custom42 = makeInput({
      bpmBarTimeSignatureMode: "custom",
      bpmBarNumerator: 4,
      bpmBarDenominator: 2,
      bpmBarBeatOffset: 2,
    });
    expect(resolveBpmBarActiveSegment(custom42, 2, makeBeat(2))).toEqual({
      segmentCount: 8,
      activeSegmentIndex: 0,
    });
    expect(resolveBpmBarActiveSegment(custom42, 9, makeBeat(9))).toEqual({
      segmentCount: 8,
      activeSegmentIndex: 7,
    });

    const capped = makeInput({
      bpmBarTimeSignatureMode: "custom",
      bpmBarNumerator: 32,
      bpmBarDenominator: 4,
    });
    expect(resolveBpmBarSegmentCount(capped)).toBe(MAX_BPM_BAR_SEGMENTS);
  });

  it("tracks single-track similarity bar restriction and offset in auto mode", () => {
    const input = makeInput({
      multiTrackEnabled: false,
      timeSignatureSimilarityRestrictEnabled: true,
      timeSignatureSimilarityNumerator: 4,
      timeSignatureSimilarityDenominator: 4,
      timeSignatureTrackOffsets: [1],
    });
    expect(resolveBpmBarSegmentCount(input)).toBe(4);
    expect(resolveBpmBarActiveSegment(input, 1, makeBeat(1))).toEqual({
      segmentCount: 4,
      activeSegmentIndex: 0,
    });
    expect(resolveBpmBarActiveSegment(input, 4, makeBeat(4))).toEqual({
      segmentCount: 4,
      activeSegmentIndex: 3,
    });
  });

  it("normalizes and persists BPM bar style", () => {
    expect(normalizeBpmBarStyle(undefined)).toBe(DEFAULT_BPM_BAR_STYLE);
    expect(normalizeBpmBarStyle("pulse")).toBe("pulse");
    expect(normalizeBpmBarStyle("smooth")).toBe("smooth");
    expect(normalizeBpmBarStyle("smooth-pulse")).toBe("smooth-pulse");
    expect(normalizeBpmBarStyle("other")).toBe("pulse");

    expect(isSmoothBpmBarStyle("pulse")).toBe(false);
    expect(isSmoothBpmBarStyle("smooth")).toBe(true);
    expect(isSmoothBpmBarStyle("smooth-pulse")).toBe(true);
    expect(isPulseBpmBarStyle("pulse")).toBe(true);
    expect(isPulseBpmBarStyle("smooth")).toBe(false);
    expect(isPulseBpmBarStyle("smooth-pulse")).toBe(true);

    expect(resolveStoredBpmBarStyle()).toBe("pulse");
    storeBpmBarStyle("smooth");
    expect(resolveStoredBpmBarStyle()).toBe("smooth");
    expect(localStorage.getItem("fj-bpm-bar-style")).toBe("smooth");
    storeBpmBarStyle("smooth-pulse");
    expect(resolveStoredBpmBarStyle()).toBe("smooth-pulse");
    expect(localStorage.getItem("fj-bpm-bar-style")).toBe("smooth-pulse");
  });

  it("computes smooth animation slices for single beats, measures, playback rate, and poll lag", () => {
    // No time signature: skips empty reset pulses, animates 0 -> 1 per beat.
    expect(
      resolveBpmBarSmoothAnimation({
        segmentCount: null,
        activeSegmentIndex: null,
        beatIndex: null,
        beat: null,
      }),
    ).toBeNull();

    expect(
      resolveBpmBarSmoothAnimation({
        segmentCount: null,
        activeSegmentIndex: null,
        beatIndex: 2,
        beat: makeBeat(2, { start: 1.0, duration: 0.5 }),
      }),
    ).toEqual({
      fromFraction: 0,
      toFraction: 1,
      durationMs: 500,
      isDownbeat: false,
    });

    // Measure progress across 4/4 beats.
    expect(
      resolveBpmBarSmoothAnimation({
        segmentCount: 4,
        activeSegmentIndex: 0,
        beatIndex: 0,
        beat: makeBeat(0, { start: 0, duration: 0.5 }),
      }),
    ).toEqual({
      fromFraction: 0,
      toFraction: 0.25,
      durationMs: 500,
      isDownbeat: true,
    });

    expect(
      resolveBpmBarSmoothAnimation({
        segmentCount: 4,
        activeSegmentIndex: 2,
        beatIndex: 2,
        beat: makeBeat(2, { start: 1.0, duration: 0.5 }),
        playbackRate: 1.25,
      }),
    ).toEqual({
      fromFraction: 0.5,
      toFraction: 0.75,
      durationMs: 400,
      isDownbeat: false,
    });

    // Poll-latency compensation advances start fraction and shortens remaining duration.
    expect(
      resolveBpmBarSmoothAnimation({
        segmentCount: 4,
        activeSegmentIndex: 1,
        beatIndex: 1,
        beat: makeBeat(1, { start: 0.5, duration: 0.5 }),
        currentTimeSec: 0.6,
      }),
    ).toEqual({
      fromFraction: 0.3,
      toFraction: 0.5,
      durationMs: 400,
      isDownbeat: false,
    });

    // Missing duration falls back to default; extreme durations clamp cleanly.
    expect(
      resolveBpmBarSmoothAnimation({
        segmentCount: 4,
        activeSegmentIndex: 3,
        beatIndex: 3,
        beat: { which: 3 },
      }),
    ).toEqual({
      fromFraction: 0.75,
      toFraction: 1,
      durationMs: DEFAULT_BPM_BAR_SMOOTH_DURATION_MS,
      isDownbeat: false,
    });
    expect(
      resolveBpmBarSmoothAnimation({
        segmentCount: null,
        activeSegmentIndex: null,
        beatIndex: 0,
        beat: makeBeat(0, { duration: 0.005 }),
      })?.durationMs,
    ).toBe(MIN_BPM_BAR_SMOOTH_DURATION_MS);
    expect(
      resolveBpmBarSmoothAnimation({
        segmentCount: null,
        activeSegmentIndex: null,
        beatIndex: 0,
        beat: makeBeat(0, { duration: 25 }),
      })?.durationMs,
    ).toBe(MAX_BPM_BAR_SMOOTH_DURATION_MS);
  });

  it("persists, clamps, evicts, and clears per-song similarity restriction settings", () => {
    expect(resolveStoredTimeSignatureSimilarityRestrictForTrack("song-a")).toBeNull();
    expect(readStoredTimeSignatureSimilarityRestrictMap()).toEqual({});

    storeTimeSignatureSimilarityRestrictForTrack("song-a", {
      numerator: 3,
      denominator: 4,
    });
    storeTimeSignatureSimilarityRestrictForTrack("song-b", {
      numerator: 99,
      denominator: 99,
    });

    expect(resolveStoredTimeSignatureSimilarityRestrictForTrack("song-a")).toEqual({
      numerator: 3,
      denominator: 4,
    });
    expect(resolveStoredTimeSignatureSimilarityRestrictForTrack("song-b")).toEqual({
      numerator: 64,
      denominator: 16,
    });
    expect(resolveStoredTimeSignatureSimilarityRestrictForTrack("song-c")).toBeNull();

    // Clearing song-a removes only its entry; clearing song-b removes the key from storage.
    storeTimeSignatureSimilarityRestrictForTrack("song-a", null);
    expect(resolveStoredTimeSignatureSimilarityRestrictForTrack("song-a")).toBeNull();
    expect(resolveStoredTimeSignatureSimilarityRestrictForTrack("song-b")).toEqual({
      numerator: 64,
      denominator: 16,
    });
    storeTimeSignatureSimilarityRestrictForTrack("song-b", null);
    expect(localStorage.getItem("fj-ts-similarity-restrict")).toBeNull();

    // Null/empty track IDs are safe no-ops.
    storeTimeSignatureSimilarityRestrictForTrack(null, { numerator: 5, denominator: 4 });
    storeTimeSignatureSimilarityRestrictForTrack("   ", { numerator: 5, denominator: 4 });
    expect(resolveStoredTimeSignatureSimilarityRestrictForTrack(null)).toBeNull();

    // Malformed JSON and invalid entries are ignored cleanly.
    localStorage.setItem("fj-ts-similarity-restrict", "{bad-json");
    expect(readStoredTimeSignatureSimilarityRestrictMap()).toEqual({});
    localStorage.setItem(
      "fj-ts-similarity-restrict",
      JSON.stringify({
        "": { numerator: 3, denominator: 4 },
        badScalar: 4,
        badNums: { numerator: "3", denominator: 4 },
        valid: { numerator: 7, denominator: 8 },
      }),
    );
    expect(readStoredTimeSignatureSimilarityRestrictMap()).toEqual({
      valid: { numerator: 7, denominator: 8 },
    });

    // LRU eviction caps stored tracks at MAX_STORED_SIMILARITY_RESTRICT_TRACKS.
    localStorage.clear();
    for (let i = 0; i < MAX_STORED_SIMILARITY_RESTRICT_TRACKS + 2; i += 1) {
      storeTimeSignatureSimilarityRestrictForTrack(`track-${i}`, {
        numerator: 5,
        denominator: 4,
      });
    }
    const afterEviction = readStoredTimeSignatureSimilarityRestrictMap();
    expect(Object.keys(afterEviction).length).toBe(
      MAX_STORED_SIMILARITY_RESTRICT_TRACKS,
    );
    expect(afterEviction["track-0"]).toBeUndefined();
    expect(afterEviction["track-1"]).toBeUndefined();
    expect(afterEviction[`track-${MAX_STORED_SIMILARITY_RESTRICT_TRACKS + 1}`]).toEqual({
      numerator: 5,
      denominator: 4,
    });

    // Storage access errors are swallowed gracefully.
    vi.spyOn(localStorage, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(readStoredTimeSignatureSimilarityRestrictMap()).toEqual({});
    expect(() =>
      storeTimeSignatureSimilarityRestrictForTrack("song-x", {
        numerator: 3,
        denominator: 4,
      }),
    ).not.toThrow();
  });

  it("persists and resolves the hero-title BPM sync toggle with true default", () => {
    expect(resolveStoredHeroTitleBpmSyncEnabled()).toBe(true);

    storeHeroTitleBpmSyncEnabled(false);
    expect(localStorage.getItem("fj-hero-title-bpm-sync")).toBe("false");
    expect(resolveStoredHeroTitleBpmSyncEnabled()).toBe(false);

    storeHeroTitleBpmSyncEnabled(true);
    expect(localStorage.getItem("fj-hero-title-bpm-sync")).toBe("true");
    expect(resolveStoredHeroTitleBpmSyncEnabled()).toBe(true);

    vi.spyOn(localStorage, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(resolveStoredHeroTitleBpmSyncEnabled()).toBe(true);
    expect(() => storeHeroTitleBpmSyncEnabled(false)).not.toThrow();
  });

  it("resolves hero-title light beat pulses and strong downbeat pulses", () => {
    const input = makeInput();
    expect(resolveHeroTitleBeatPulse(input, null, null)).toBeNull();
    expect(resolveHeroTitleBeatPulse(input, -1, null)).toBeNull();

    // Default 4/4 pulses strong on beat 0/4/8 and light on beats 1/2/3.
    expect(resolveHeroTitleBeatPulse(input, 0, makeBeat(0))).toBe("strong");
    expect(resolveHeroTitleBeatPulse(input, 1, makeBeat(1))).toBe("light");
    expect(resolveHeroTitleBeatPulse(input, 2, makeBeat(2))).toBe("light");
    expect(resolveHeroTitleBeatPulse(input, 3, makeBeat(3))).toBe("light");
    expect(resolveHeroTitleBeatPulse(input, 4, makeBeat(4))).toBe("strong");

    // Respects custom time signatures and BPM bar beat offsets.
    const customInput = makeInput({
      bpmBarTimeSignatureMode: "custom",
      bpmBarNumerator: 3,
      bpmBarDenominator: 4,
      bpmBarBeatOffset: 1,
    });
    expect(resolveHeroTitleBeatPulse(customInput, 0, makeBeat(0))).toBe("light");
    expect(resolveHeroTitleBeatPulse(customInput, 1, makeBeat(1))).toBe("strong");
    expect(resolveHeroTitleBeatPulse(customInput, 2, makeBeat(2))).toBe("light");
    expect(resolveHeroTitleBeatPulse(customInput, 4, makeBeat(4))).toBe("strong");
  });

  it("follows custom similarity time signature in auto mode when barAlignmentMode is custom", () => {
    const input = makeInput({
      bpmBarTimeSignatureMode: "auto",
      timeSignatureSimilarityRestrictEnabled: false,
      timeSignatureSimilarityNumerator: 7,
      timeSignatureSimilarityDenominator: 4,
      barAlignmentMode: "custom",
    });
    expect(resolveBpmBarSegmentCount(input)).toBe(7);
    expect(resolveEffectiveMetronomeConfig(input)).toEqual({
      beatsPerBarOverride: 7,
      beatOffset: 0,
    });
    expect(resolveBpmBarActiveSegment(input, 6, makeBeat(6))).toEqual({
      segmentCount: 7,
      activeSegmentIndex: 6,
    });
    expect(resolveBpmBarActiveSegment(input, 7, makeBeat(7))).toEqual({
      segmentCount: 7,
      activeSegmentIndex: 0,
    });
  });

  it("supports exact /8 eighth-note subdivisions, 3-tier additive accents, and persisted grouping overrides", () => {
    expect(resolveStoredBpmBarGrouping()).toBe("");
    storeBpmBarGrouping("3+2+2");
    expect(resolveStoredBpmBarGrouping()).toBe("3+2+2");
    storeBpmBarGrouping("");
    expect(resolveStoredBpmBarGrouping()).toBe("");

    const input78 = makeInput({
      bpmBarTimeSignatureMode: "custom",
      bpmBarNumerator: 7,
      bpmBarDenominator: 8,
    });
    expect(resolveBpmBarSegmentCount(input78)).toBe(7);
    expect(resolveEffectiveMetronomeConfig(input78)).toEqual({
      beatsPerBarOverride: 7,
      beatOffset: 0,
    });

    // Across 4 quarter-note beats (= 8 eighth notes), 7/8 (2+2+3) wraps cleanly
    // on beat 3, subdivision 1 (the 8th eighth note = beat 1 of bar 2).
    const allTicks = [0, 1, 2, 3].flatMap((b) =>
      resolveBpmBarBeatTicks(
        input78,
        b,
        makeBeat(b, { start: b * 0.5, duration: 0.5 }),
      ),
    );
    expect(allTicks.map((t) => t.segmentIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 0]);
    expect(allTicks.map((t) => t.accent)).toEqual([
      "downbeat",
      "beat",
      "group",
      "beat",
      "group",
      "beat",
      "beat",
      "downbeat",
    ]);
    expect(allTicks[0].offsetSeconds).toBe(0);
    expect(allTicks[1].offsetSeconds).toBeCloseTo(0.25, 5);

    // Prefers analyzed tatum child timestamps when present.
    const tatumBeat = makeBeat(0, {
      start: 1.0,
      duration: 0.6,
      children: [makeBeat(0, { start: 1.0, duration: 0.35 }), makeBeat(1, { start: 1.35, duration: 0.25 })],
    });
    const tatumTicks = resolveBpmBarBeatTicks(input78, 0, tatumBeat, null, 1);
    expect(tatumTicks[1].offsetSeconds).toBeCloseTo(0.35, 5);

    // Custom grouping override "3+2+2" moves secondary group accents to indices 3 and 5.
    const layoutCustom = resolveBpmBarPulseLayout(
      { ...input78, bpmBarGrouping: "3+2+2" },
      1,
      makeBeat(1),
      null,
      1,
    );
    expect(layoutCustom.groups).toEqual([3, 2, 2]);
    expect(layoutCustom.groupStartIndices).toEqual([3, 5]);
    expect(layoutCustom.activeSegmentIndex).toBe(3);
    expect(layoutCustom.accentTier).toBe("group");

    // Smooth animation divides beat duration across /8 subdivisions.
    expect(
      resolveBpmBarSmoothAnimation({
        segmentCount: 7,
        activeSegmentIndex: 1,
        beatIndex: 0,
        beat: makeBeat(0, { start: 0, duration: 0.5 }),
        subdivisionsPerBeat: 2,
        subdivisionIndex: 1,
      }),
    ).toEqual({
      fromFraction: 1 / 7,
      toFraction: 2 / 7,
      durationMs: 250,
      isDownbeat: false,
    });
  });

  it("keeps curated presets opt-in by default and morphs BPM bar segments when enabled", () => {
    // Matches curated preset metadata without auto-overriding Beat This! audio bars.
    const defaultState = resolveTrackMeterMapState({
      trackId: "track-second-sanctuary",
      title: "The Second Sanctuary",
      artist: "Toby Fox",
    });
    expect(defaultState.source).toBe("none");
    expect(defaultState.curatedDisabled).toBe(true);
    expect(defaultState.curatedEntry?.id).toBe("the-second-sanctuary-toby-fox");
    expect(defaultState.sections).toEqual([]);

    // Explicitly opting into the curated preset activates its sections.
    storeTrackMeterMapOverride("track-second-sanctuary", { useCurated: true });
    const curated = resolveTrackMeterMapState({
      trackId: "track-second-sanctuary",
      title: "The Second Sanctuary",
      artist: "Toby Fox",
    });
    expect(curated.source).toBe("curated");
    expect(curated.curatedDisabled).toBe(false);
    expect(curated.sections.length).toBeGreaterThanOrEqual(4);

    // Clearing the override returns to audio-detected bars.
    storeTrackMeterMapOverride("track-second-sanctuary", null);
    const cleared = resolveTrackMeterMapState({
      trackId: "track-second-sanctuary",
      title: "The Second Sanctuary",
      artist: "Toby Fox",
    });
    expect(cleared.source).toBe("none");
    expect(cleared.curatedDisabled).toBe(true);
    expect(cleared.sections).toEqual([]);

    // In Auto mode with active meterSections, segments morph across section boundaries.
    const beats = Array.from({ length: 160 }, (_, idx) =>
      makeBeat(idx, { start: idx * 0.5, duration: 0.5 }),
    );
    const shiftingInput = makeInput({
      bpmBarTimeSignatureMode: "auto",
      meterSections: curated.sections,
    });
    expect(resolveBpmBarSegmentCount(shiftingInput)).toBe(9);

    const introLayout = resolveBpmBarPulseLayout(shiftingInput, 0, beats[0], beats, 0);
    expect(introLayout.segmentCount).toBe(9);
    expect(introLayout.groups).toEqual([2, 3, 4]);
    expect(introLayout.meterLabel).toBe("9/8");

    // Beat 50 = 25.0s -> 12/8 Main A.
    const mainALayout = resolveBpmBarPulseLayout(shiftingInput, 50, beats[50], beats, 0);
    expect(mainALayout.segmentCount).toBe(12);
    expect(mainALayout.groups).toEqual([3, 3, 3, 3]);
    expect(mainALayout.meterLabel).toBe("12/8");
    expect(mainALayout.activeSegmentIndex).toBe(0);

    // Beat 134 = 67.0s -> 5/8 Bridge.
    const bridgeLayout = resolveBpmBarPulseLayout(shiftingInput, 134, beats[134], beats, 0);
    expect(bridgeLayout.segmentCount).toBe(5);
    expect(bridgeLayout.groups).toEqual([2, 3]);
    expect(bridgeLayout.meterLabel).toBe("5/8");
    expect(bridgeLayout.sectionLabel).toBe("Bridge");

    // HUD readout hides on plain 4/4 Auto tracks, shows on meter-mapped and odd tracks.
    expect(resolveHudMeterReadout(makeInput(), 0, beats[0], beats).label).toBeNull();
    expect(
      resolveHudMeterReadout(shiftingInput, 134, beats[134], beats),
    ).toEqual({
      label: "5/8",
      groupingLabel: "2+3",
      sectionLabel: "Bridge",
    });
  });

  it("dynamically morphs Auto BPM bar segments and HUD pill from variable Beat This! bar lengths", () => {
    const bar7: QuantumBase = {
      start: 0,
      duration: 3.5,
      which: 0,
      prev: null,
      next: null,
      overlappingSegments: [],
      neighbors: [],
      allNeighbors: [],
      children: Array.from({ length: 7 }, (_, i) => makeBeat(i)),
    };
    const bar4: QuantumBase = {
      start: 3.5,
      duration: 2.0,
      which: 1,
      prev: bar7,
      next: null,
      overlappingSegments: [],
      neighbors: [],
      allNeighbors: [],
      children: Array.from({ length: 4 }, (_, i) => makeBeat(7 + i)),
    };
    const partialTailBar2: QuantumBase = {
      start: 5.5,
      duration: 1.0,
      which: 2,
      prev: bar4,
      next: null,
      overlappingSegments: [],
      neighbors: [],
      allNeighbors: [],
      children: Array.from({ length: 2 }, (_, i) => makeBeat(11 + i)),
    };
    bar7.next = bar4;
    bar4.next = partialTailBar2;

    const input44Base = makeInput({ metronomeDetectedBeatsPerBar: 4 });
    // 7-beat bar dynamically expands to 7 segments with 4+3 grouping and shows 7/4 HUD pill.
    const layout7 = resolveBpmBarPulseLayout(
      input44Base,
      4,
      makeBeat(4, { indexInParent: 4, parent: bar7 }),
    );
    expect(layout7.segmentCount).toBe(7);
    expect(layout7.activeSegmentIndex).toBe(4);
    expect(layout7.groups).toEqual([4, 3]);
    expect(layout7.accentTier).toBe("group");
    expect(layout7.meterLabel).toBe("7/4");
    expect(
      resolveHudMeterReadout(
        input44Base,
        4,
        makeBeat(4, { indexInParent: 4, parent: bar7 }),
      ).label,
    ).toBe("7/4");

    // 4-beat bar stays clean 4/4 with uncluttered HUD.
    const layout4 = resolveBpmBarPulseLayout(
      input44Base,
      7,
      makeBeat(7, { indexInParent: 0, parent: bar4 }),
    );
    expect(layout4.segmentCount).toBe(4);
    expect(layout4.groups).toBeNull();
    expect(
      resolveHudMeterReadout(
        input44Base,
        7,
        makeBeat(7, { indexInParent: 0, parent: bar4 }),
      ).label,
    ).toBeNull();

    // Truncated trailing fade-out bar keeps dominant 4/4 instead of flickering to 2/4.
    const layoutTail = resolveBpmBarPulseLayout(
      input44Base,
      11,
      makeBeat(11, { indexInParent: 0, parent: partialTailBar2 }),
    );
    expect(layoutTail.segmentCount).toBe(4);
  });

  it("renders true 21 segments for 21/8 bars with MAX_BPM_BAR_SEGMENTS=24", () => {
    expect(MAX_BPM_BAR_SEGMENTS).toBe(24);
    const custom21 = makeInput({
      bpmBarTimeSignatureMode: "custom",
      bpmBarNumerator: 21,
      bpmBarDenominator: 8,
    });
    const layout = resolveBpmBarPulseLayout(custom21, 0, makeBeat(0), [makeBeat(0)], 0);
    expect(layout.segmentCount).toBe(21);
    expect(layout.groups).toEqual([3, 3, 3, 3, 3, 3, 3]);
    expect(layout.meterLabel).toBe("21/8");

    // 10th quarter beat, 1st eighth-note subdivision -> 0-based index 20 (the 21st segment).
    const lastSub = resolveBpmBarPulseLayout(custom21, 10, makeBeat(10), null, 0);
    expect(lastSub.activeSegmentIndex).toBe(20);
    expect(lastSub.segmentCount).toBe(21);
  });

  it("auto-activates server admin meter pins, allows local bypass, and persists custom presets", () => {
    const adminPin = {
      name: "Fibonacci -> 21/8",
      sections: [
        {
          startTimeSec: 0,
          startBeat: 0,
          numerator: 1,
          denominator: 8,
          pattern: [
            { numerator: 1, denominator: 8 },
            { numerator: 2, denominator: 8 },
            { numerator: 3, denominator: 8 },
            { numerator: 5, denominator: 8 },
            { numerator: 8, denominator: 8 },
            { numerator: 13, denominator: 8 },
            { numerator: 21, denominator: 8 },
          ],
        },
      ],
    };

    // Server admin pin auto-activates without any localStorage override.
    const autoAdmin = resolveTrackMeterMapState({
      trackId: "job-gilded-runner",
      title: "Gilded Runner",
      artist: "HOYO-MIX",
      adminPin,
    });
    expect(autoAdmin.source).toBe("admin");
    expect(autoAdmin.adminPinDisabled).toBe(false);
    expect(autoAdmin.sections).toHaveLength(1);
    expect(autoAdmin.sections[0].pattern).toHaveLength(7);

    // Local disable bypasses the server pin back to Beat This! detected bars.
    storeTrackMeterMapOverride("job-gilded-runner", { disabled: true });
    const bypassed = resolveTrackMeterMapState({
      trackId: "job-gilded-runner",
      title: "Gilded Runner",
      artist: "HOYO-MIX",
      adminPin,
    });
    expect(bypassed.source).toBe("none");
    expect(bypassed.adminPinDisabled).toBe(true);
    expect(bypassed.sections).toEqual([]);

    // Clearing the local bypass immediately restores the auto-activated admin pin.
    storeTrackMeterMapOverride("job-gilded-runner", null);
    const restored = resolveTrackMeterMapState({
      trackId: "job-gilded-runner",
      title: "Gilded Runner",
      artist: "HOYO-MIX",
      adminPin,
    });
    expect(restored.source).toBe("admin");
    expect(restored.adminPinDisabled).toBe(false);

    // Custom presets round-trip via localStorage.
    const saved = upsertStoredCustomMeterPreset({
      name: "My 21/8 Fib",
      dsl: "fib(1..21)/8",
      sections: adminPin.sections,
    });
    expect(saved).toHaveLength(1);
    expect(readStoredCustomMeterPresets()[0].id).toBe("my-21-8-fib");
    expect(deleteStoredCustomMeterPreset("my-21-8-fib")).toEqual([]);
  });
});
