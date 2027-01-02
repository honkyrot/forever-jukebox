import { describe, expect, it } from "vitest";
import {
  CURATED_METER_MAPS,
  METER_CHANGE_HOLD_BEATS,
  clearMeterShiftFlag,
  createMeterShiftTrackerState,
  findCuratedMeterMap,
  formatMeterLabel,
  formatMeterTimestamp,
  normalizeMeterMatchText,
  normalizeMeterSections,
  parseMeterSectionsJson,
  parseMeterTimestamp,
  resolveMeterAtBeat,
  resolveSectionAnchorBeatIndex,
  resolveWaveformBeatGridLines,
  serializeMeterSectionsJson,
  stepMeterShiftTracker,
  type MeterBeatRef,
  type MeterSection,
} from "./index";

function makeBeats(count: number, beatDuration = 0.5): MeterBeatRef[] {
  return Array.from({ length: count }, (_, idx) => ({
    which: idx,
    localWhich: idx,
    start: idx * beatDuration,
    duration: beatDuration,
  }));
}

describe("meterMap engine", () => {
  it("formats and parses timestamps and meter labels", () => {
    expect(formatMeterLabel(7, 8)).toBe("7/8");
    expect(formatMeterLabel(0, 99)).toBe("1/16");

    expect(formatMeterTimestamp(0)).toBe("0:00");
    expect(formatMeterTimestamp(67)).toBe("1:07");
    expect(formatMeterTimestamp(25.5)).toBe("0:25.5");

    expect(parseMeterTimestamp("0:00")).toBe(0);
    expect(parseMeterTimestamp("1:07")).toBe(67);
    expect(parseMeterTimestamp("1:07.5")).toBe(67.5);
    expect(parseMeterTimestamp("1:02:03")).toBe(3723);
    expect(parseMeterTimestamp("45.25")).toBe(45.25);
    expect(parseMeterTimestamp("")).toBeNull();
    expect(parseMeterTimestamp("-5")).toBeNull();
    expect(parseMeterTimestamp("abc")).toBeNull();
  });

  it("normalizes, sorts, serializes, and parses JSON meter sections", () => {
    const unsorted: MeterSection[] = [
      { startTimeSec: 67, numerator: 5, denominator: 8, grouping: "2+3", label: "Bridge" },
      { startTimeSec: 0, numerator: 9, denominator: 8, grouping: [2, 3, 4], label: "Intro" },
      { startTimeSec: 25, numerator: 12, denominator: 8 },
    ];
    const normalized = normalizeMeterSections(unsorted);
    expect(normalized.map((s) => s.startTimeSec)).toEqual([0, 25, 67]);
    expect(normalized[0].grouping).toEqual([2, 3, 4]);
    expect(normalized[2].grouping).toEqual([2, 3]);

    const json = serializeMeterSectionsJson(normalized);
    const parsed = parseMeterSectionsJson(json);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.sections).toEqual(normalized);
    }

    const wrapped = parseMeterSectionsJson(JSON.stringify({ sections: normalized }));
    expect(wrapped.ok).toBe(true);

    expect(parseMeterSectionsJson("").ok).toBe(false);
    expect(parseMeterSectionsJson("{bad json").ok).toBe(false);
    expect(parseMeterSectionsJson("[]").ok).toBe(false);
  });

  it("resolves shifting meter sections accurately across forward and backward jumps", () => {
    // 200 beats at 0.5s each (120 BPM): 0s..100s
    const beats = makeBeats(200, 0.5);
    const sections: MeterSection[] = [
      { startTimeSec: 0, numerator: 9, denominator: 8, grouping: [2, 3, 4], label: "Intro" },
      { startTimeSec: 25, numerator: 12, denominator: 8, grouping: [3, 3, 3, 3], label: "Main A" },
      { startTimeSec: 67, numerator: 5, denominator: 8, grouping: [2, 3], label: "Bridge" },
    ];

    // Preview before playback starts uses section 0 when it begins at 0:00.
    const preview = resolveMeterAtBeat(sections, null, null, beats);
    expect(preview?.meterLabel).toBe("9/8");
    expect(preview?.groupingLabel).toBe("2+3+4");
    expect(preview?.sectionLabel).toBe("Intro");

    // Beat 0 (0.0s): Intro 9/8 [2+3+4], downbeat at pos 0, sub 1 at pos 1.
    const b0s0 = resolveMeterAtBeat(sections, 0, beats[0], beats, 0, 0);
    expect(b0s0?.meterLabel).toBe("9/8");
    expect(b0s0?.positionInBar).toBe(0);
    expect(b0s0?.accentTier).toBe("downbeat");

    // Beat 1 (0.5s), sub 0 -> pos 2 (start of group 2 in [2,3,4] => "group").
    const b1s0 = resolveMeterAtBeat(sections, 1, beats[1], beats, 0, 0);
    expect(b1s0?.positionInBar).toBe(2);
    expect(b1s0?.accentTier).toBe("group");

    // Beat 50 (25.0s): enters Main A 12/8 anchored cleanly at beat 50 -> pos 0 downbeat!
    expect(resolveSectionAnchorBeatIndex(sections[1], beats)).toBe(50);
    const b50 = resolveMeterAtBeat(sections, 50, beats[50], beats, 0, 0);
    expect(b50?.sectionIndex).toBe(1);
    expect(b50?.meterLabel).toBe("12/8");
    expect(b50?.positionInBar).toBe(0);
    expect(b50?.accentTier).toBe("downbeat");

    // Beat 134 (67.0s): enters Bridge 5/8 [2+3] anchored cleanly at beat 134 -> pos 0 downbeat.
    const b134 = resolveMeterAtBeat(sections, 134, beats[134], beats, 0, 0);
    expect(b134?.sectionIndex).toBe(2);
    expect(b134?.meterLabel).toBe("5/8");
    expect(b134?.groupingLabel).toBe("2+3");
    expect(b134?.positionInBar).toBe(0);
    expect(b134?.accentTier).toBe("downbeat");

    // Beat 135 (67.5s), sub 0 -> pos 2 (start of 3-group in 2+3 => "group").
    const b135 = resolveMeterAtBeat(sections, 135, beats[135], beats, 0, 0);
    expect(b135?.positionInBar).toBe(2);
    expect(b135?.accentTier).toBe("group");

    // Jumping backwards from beat 135 back to beat 50 immediately restores 12/8 downbeat.
    const jumpedBack = resolveMeterAtBeat(sections, 50, beats[50], beats, 0, 0);
    expect(jumpedBack?.meterLabel).toBe("12/8");
    expect(jumpedBack?.positionInBar).toBe(0);
  });

  it("returns null before the first pinned section when the user only pins a mid-song bridge", () => {
    const beats = makeBeats(100, 0.5);
    const midSongOnly: MeterSection[] = [
      { startTimeSec: 30, numerator: 7, denominator: 8, grouping: [2, 2, 3], label: "Bridge" },
    ];
    expect(resolveMeterAtBeat(midSongOnly, null, null, beats)).toBeNull();
    expect(resolveMeterAtBeat(midSongOnly, 10, beats[10], beats)).toBeNull();

    const atBridge = resolveMeterAtBeat(midSongOnly, 60, beats[60], beats);
    expect(atBridge?.meterLabel).toBe("7/8");
    expect(atBridge?.positionInBar).toBe(0);
  });

  it("cycles multi-bar pattern sequences (e.g. 5/8 + 7/8 in Schism) bar-by-bar", () => {
    const beats = makeBeats(20, 0.5);
    const sections: MeterSection[] = [
      {
        startTimeSec: 0,
        numerator: 5,
        denominator: 8,
        pattern: [
          { numerator: 5, denominator: 8, grouping: [2, 3] },
          { numerator: 7, denominator: 8, grouping: [2, 2, 3] },
        ],
        label: "Main Riff",
      },
    ];

    // Total cycle = 5 + 7 = 12 eighth-note subdivisions = 6 quarter beats.
    const trace: Array<{ meter: string; pos: number; tier: string }> = [];
    for (let b = 0; b < 6; b += 1) {
      for (let sub = 0; sub < 2; sub += 1) {
        const res = resolveMeterAtBeat(sections, b, beats[b], beats, 0, sub);
        expect(res).not.toBeNull();
        trace.push({
          meter: res!.meterLabel,
          pos: res!.positionInBar,
          tier: res!.accentTier,
        });
      }
    }
    expect(trace.map((x) => x.meter)).toEqual([
      "5/8", "5/8", "5/8", "5/8", "5/8",
      "7/8", "7/8", "7/8", "7/8", "7/8", "7/8", "7/8",
    ]);
    expect(trace.map((x) => x.pos)).toEqual([0, 1, 2, 3, 4, 0, 1, 2, 3, 4, 5, 6]);
    expect(trace.map((x) => x.tier)).toEqual([
      "downbeat", "beat", "group", "beat", "beat",
      "downbeat", "beat", "group", "beat", "group", "beat", "beat",
    ]);

    // Beat 6 wraps cleanly back to 5/8 downbeat.
    const wrapped = resolveMeterAtBeat(sections, 6, beats[6], beats, 0, 0);
    expect(wrapped?.meterLabel).toBe("5/8");
    expect(wrapped?.positionInBar).toBe(0);
    expect(wrapped?.accentTier).toBe("downbeat");
  });

  it("tracks meter shifts without flashing on initial seed and clears after hold beats", () => {
    let state = createMeterShiftTrackerState();
    state = stepMeterShiftTracker(state, "9/8", "2+3+4", "Intro");
    expect(state.meterLabel).toBe("9/8");
    expect(state.changed).toBe(false);

    // Shift to 12/8 triggers highlight.
    state = stepMeterShiftTracker(state, "12/8", "3+3+3+3", "Main A");
    expect(state.meterLabel).toBe("12/8");
    expect(state.changed).toBe(true);
    expect(state.beatsSinceChange).toBe(0);

    // Holds for METER_CHANGE_HOLD_BEATS - 1 subsequent beats, then clears.
    for (let i = 1; i < METER_CHANGE_HOLD_BEATS; i += 1) {
      state = stepMeterShiftTracker(state, "12/8", "3+3+3+3", "Main A");
      expect(state.changed).toBe(true);
    }
    state = stepMeterShiftTracker(state, "12/8", "3+3+3+3", "Main A");
    expect(state.changed).toBe(false);

    // Grouping-only shift (e.g. Blue Rondo 9/8 2+2+2+3 -> 9/8 3+3+3) also triggers highlight.
    state = stepMeterShiftTracker(state, "9/8", "2+2+2+3", "Aksak");
    state = clearMeterShiftFlag(state);
    expect(state.changed).toBe(false);
    state = stepMeterShiftTracker(state, "9/8", "3+3+3", "Aksak");
    expect(state.changed).toBe(true);
  });
});

describe("curatedMeterMaps", () => {
  it("normalizes diacritics, file extensions, and remaster/OST noise", () => {
    expect(normalizeMeterMatchText("Blue Rondo à la Turk (2011 Remaster)")).toBe(
      "blue rondo a la turk",
    );
    expect(normalizeMeterMatchText("04 - Gilded Runner (Official Audio).mp3")).toBe(
      "04 gilded runner",
    );
  });

  it("matches iconic curated tracks and protects generic titles from false positives", () => {
    expect(CURATED_METER_MAPS.length).toBeGreaterThanOrEqual(10);

    expect(
      findCuratedMeterMap({ title: "Gilded Runner", artist: "HOYO-MiX" })?.id,
    ).toBe("gilded-runner-hoyo-mix");
    expect(
      findCuratedMeterMap({ filename: "04 - Gilded Runner.flac" })?.id,
    ).toBe("gilded-runner-hoyo-mix");
    expect(
      findCuratedMeterMap({ title: "The Second Sanctuary", artist: "Toby Fox" })?.id,
    ).toBe("the-second-sanctuary-toby-fox");
    expect(
      findCuratedMeterMap({ title: "The Third Sanctuary", artist: "Toby Fox" })?.id,
    ).toBe("the-third-sanctuary-toby-fox");
    expect(
      findCuratedMeterMap({ title: "Blue Rondo à la Turk", artist: "Dave Brubeck" })?.id,
    ).toBe("blue-rondo-a-la-turk-dave-brubeck");

    // "Money" matches Pink Floyd, but NEVER an unrelated artist or bare filename.
    expect(
      findCuratedMeterMap({ title: "Money", artist: "Pink Floyd" })?.id,
    ).toBe("money-pink-floyd");
    expect(
      findCuratedMeterMap({ title: "Money", artist: "LISA" }),
    ).toBeNull();
    expect(
      findCuratedMeterMap({ filename: "Money.mp3" }),
    ).toBeNull();
    expect(
      findCuratedMeterMap({ filename: "Pink Floyd - Money.mp3" })?.id,
    ).toBe("money-pink-floyd");
  });

  it("resolves 3-tier Waveform beatgrid lines for custom 5/4, 7/8 subdivisions, and shifting meter sections", () => {
    const beats = makeBeats(120, 0.5).map((b) => ({
      ...b,
      start: b.start ?? b.which * 0.5,
      duration: b.duration ?? 0.5,
      indexInParent: b.which % 4,
    }));

    // Custom 5/4 (3+2): beat 0 downbeat, beat 3 group accent, beat 5 downbeat.
    const fiveFour = [0, 1, 2, 3, 4, 5].map(
      (idx) =>
        resolveWaveformBeatGridLines(beats[idx], idx, beats, {
          mode: "custom",
          numerator: 5,
          denominator: 4,
          beatOffset: 0,
        })[0].accentTier,
    );
    expect(fiveFour).toEqual([
      "downbeat",
      "beat",
      "beat",
      "group",
      "beat",
      "downbeat",
    ]);

    // Custom 7/8 (2+2+3): produces 2 lines per quarter beat with downbeat on beat 3 sub 1.
    const sevenEight = [0, 1, 2, 3].flatMap((idx) =>
      resolveWaveformBeatGridLines(beats[idx], idx, beats, {
        mode: "custom",
        numerator: 7,
        denominator: 8,
        beatOffset: 0,
      }),
    );
    expect(sevenEight).toHaveLength(8);
    expect(sevenEight.map((l) => l.accentTier)).toEqual([
      "downbeat",
      "beat",
      "group",
      "beat",
      "group",
      "beat",
      "beat",
      "downbeat",
    ]);
    expect(sevenEight[7].isSubdivision).toBe(true);
    expect(sevenEight[7].timeSec).toBeCloseTo(1.75, 5);

    // Shifting meter map emits transition labels on section-start barlines.
    const shiftingSections: MeterSection[] = [
      { startTimeSec: 0, numerator: 9, denominator: 8, grouping: [2, 3, 4] },
      { startTimeSec: 25, numerator: 12, denominator: 8, grouping: [3, 3, 3, 3] },
    ];
    const atShift = resolveWaveformBeatGridLines(beats[50], 50, beats, {
      mode: "auto",
      numerator: 4,
      denominator: 4,
      beatOffset: 0,
      meterSections: shiftingSections,
    });
    expect(atShift[0].accentTier).toBe("downbeat");
    expect(atShift[0].meterTransitionLabel).toBe("12/8");
  });

  it("snaps curated snapToOnset sections from silent beats to the real acoustic drop and supports half-beat startSubdivision", () => {
    // Reproduces The Third Sanctuary 0:25 silence -> 0:25.35 loud 11/8 drop.
    const quietSeg = {
      loudness_start: -55,
      loudness_max: -52,
      timbre: [10, 0, 0, 0, 0, 0],
      pitches: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1],
    };
    const loudSeg = {
      loudness_start: -6,
      loudness_max: -3,
      timbre: [60, 40, -25, 18, 12, -10],
      pitches: [1, 0, 0, 0.8, 0, 0, 0, 0.9, 0, 0, 0, 0],
    };
    const beats: MeterBeatRef[] = [];
    // Sparse half-time intro beats up to 25.0s (duration 0.70s), then 0.35s beats from 25.35s onward.
    let cursor = 0;
    for (let i = 0; i < 36; i += 1) {
      beats.push({
        which: i,
        localWhich: i,
        start: cursor,
        duration: 0.7,
        overlappingSegments: [quietSeg],
      });
      cursor += 0.7;
    }
    // Beat 35 sits at 24.6s (silent, with a 0.70->0.35s tempo halving & room-noise chroma swing);
    // beat 36 sits at 25.0s (silent, with late-tail bleed at 25.33s);
    // beat 37 sits at 25.35s (the real loud drop!).
    beats[35] = {
      which: 35,
      localWhich: 35,
      start: 24.65,
      duration: 0.35,
      overlappingSegments: [
        {
          start: 24.65,
          loudness_start: -54,
          loudness_max: -50,
          timbre: [80, -40, 50, -30, 20, -10],
          pitches: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        },
      ],
    };
    beats.push({
      which: 36,
      localWhich: 36,
      start: 25.0,
      duration: 0.35,
      overlappingSegments: [
        {
          ...quietSeg,
          start: 25.0,
          loudness_start: -32,
          loudness_max: -9.4,
          loudness_max_time: 0.34, // trailing 10ms peak from next beat's attack!
        },
        { ...loudSeg, start: 25.33 }, // trailing 20ms segment bleed from next beat's attack!
      ],
    });
    for (let i = 37; i < 65; i += 1) {
      beats.push({
        which: i,
        localWhich: i,
        start: 25.35 + (i - 37) * 0.35,
        duration: 0.35,
        overlappingSegments: [{ ...loudSeg, start: 25.35 + (i - 37) * 0.35 }],
      });
    }

    const sections: MeterSection[] = [
      { startTimeSec: 0, numerator: 9, denominator: 4, grouping: [3, 3, 3] },
      {
        startTimeSec: 25,
        snapToOnset: true,
        numerator: 11,
        denominator: 8,
        grouping: [2, 2, 2, 2, 3],
        leadIn: [
          { numerator: 11, denominator: 8, grouping: [2, 2, 2, 2, 3] },
          { numerator: 11, denominator: 8, grouping: [2, 2, 2, 2, 3] },
          { numerator: 11, denominator: 8, grouping: [2, 2, 2, 2, 3] },
          { numerator: 4, denominator: 8, grouping: [2, 2] },
        ],
        label: "11/8 + 4/8 · Main A",
      },
    ];

    // Anchor skips BOTH silent beat 35 (24.65s tempo jump) and silent beat 36 (25.0s tail bleed)
    // and locks dead-on to the loud drop at beat 37 (25.35s).
    expect(resolveSectionAnchorBeatIndex(sections[1], beats)).toBe(37);
    expect(resolveMeterAtBeat(sections, 35, beats[35], beats)?.meterLabel).toBe("9/4");
    expect(resolveMeterAtBeat(sections, 36, beats[36], beats)?.meterLabel).toBe("9/4");
    const dropMeter = resolveMeterAtBeat(sections, 37, beats[37], beats, 0, 0);
    expect(dropMeter?.meterLabel).toBe("11/8");
    expect(dropMeter?.positionInBar).toBe(0);
    expect(dropMeter?.accentTier).toBe("downbeat");

    // 3 bars of 11/8 (33 eighth notes = 16.5 beats) -> beat 53 sub 1 enters 4/8 [2+2] downbeat!
    const fourEightStart = resolveMeterAtBeat(sections, 53, beats[53], beats, 0, 1);
    expect(fourEightStart?.meterLabel).toBe("4/8");
    expect(fourEightStart?.groupingLabel).toBe("2+2");
    expect(fourEightStart?.positionInBar).toBe(0);
    expect(fourEightStart?.isMeterSwitchDownbeat).toBe(true);

    // 4 eighth notes later (37 eighth notes = 18.5 beats) -> beat 55 sub 1 hands off seamlessly to repeating 11/8!
    const mainAStart = resolveMeterAtBeat(sections, 55, beats[55], beats, 0, 1);
    expect(mainAStart?.meterLabel).toBe("11/8");
    expect(mainAStart?.positionInBar).toBe(0);
    expect(mainAStart?.isMeterSwitchDownbeat).toBe(true);
    expect(mainAStart?.inLeadIn).toBe(false);

    // Next repeating bar of 11/8 (beat 61 sub 0) does NOT emit a duplicate meter-switch pill.
    const mainABar2 = resolveMeterAtBeat(sections, 61, beats[61], beats, 0, 0);
    expect(mainABar2?.meterLabel).toBe("11/8");
    expect(mainABar2?.positionInBar).toBe(0);
    expect(mainABar2?.isMeterSwitchDownbeat).toBe(false);

    // Half-beat startSubdivision = 1 shifts downbeat 1 onto the second eighth note (sub = 1).
    const halfBeatSections: MeterSection[] = [
      {
        startTimeSec: 25.35,
        startBeat: 37,
        startSubdivision: 1,
        numerator: 11,
        denominator: 8,
        grouping: [2, 2, 2, 2, 3],
      },
    ];
    expect(
      resolveMeterAtBeat(halfBeatSections, 37, beats[37], beats, 0, 0)?.accentTier,
    ).toBe("beat");
    const sub1 = resolveMeterAtBeat(halfBeatSections, 37, beats[37], beats, 0, 1);
    expect(sub1?.positionInBar).toBe(0);
    expect(sub1?.accentTier).toBe("downbeat");
  });

  it("emits 3-tier accents and shift labels on Auto Waveform beatgrid for variable Beat This! bars", () => {
    const bar7: {
      children: unknown[];
      prev: { children: unknown[] } | null;
      next: { children: unknown[] } | null;
    } = { children: Array.from({ length: 7 }), prev: null, next: null };
    const bar4: {
      children: unknown[];
      prev: { children: unknown[] } | null;
      next: { children: unknown[] } | null;
    } = { children: Array.from({ length: 4 }), prev: bar7, next: null };
    const tailPartial2: {
      children: unknown[];
      prev: { children: unknown[] } | null;
      next: { children: unknown[] } | null;
    } = { children: Array.from({ length: 2 }), prev: bar4, next: null };
    bar7.next = bar4;
    bar4.next = tailPartial2;

    const autoConfig = {
      mode: "auto" as const,
      numerator: 4,
      denominator: 4,
      beatOffset: 0,
    };

    // 7/4 bar gets default 4+3 additive accents (downbeat 0, group 4).
    const tiers7 = Array.from({ length: 7 }, (_, i) =>
      resolveWaveformBeatGridLines(
        { which: i, start: i * 0.5, duration: 0.5, indexInParent: i, parent: bar7 },
        i,
        null,
        autoConfig,
      )[0].accentTier,
    );
    expect(tiers7).toEqual([
      "downbeat",
      "beat",
      "beat",
      "beat",
      "group",
      "beat",
      "beat",
    ]);

    // Transition from 7/4 -> 4/4 emits a "4/4" transition pill on the new bar's downbeat.
    const shiftTo4 = resolveWaveformBeatGridLines(
      { which: 7, start: 3.5, duration: 0.5, indexInParent: 0, parent: bar4 },
      7,
      null,
      autoConfig,
    )[0];
    expect(shiftTo4.accentTier).toBe("downbeat");
    expect(shiftTo4.meterTransitionLabel).toBe("4/4");

    // Truncated trailing 2-beat fade-out bar does not emit a spurious "2/4" shift label.
    const trailing = resolveWaveformBeatGridLines(
      { which: 11, start: 5.5, duration: 0.5, indexInParent: 0, parent: tailPartial2 },
      11,
      null,
      autoConfig,
    )[0];
    expect(trailing.meterTransitionLabel).toBeUndefined();
  });
});
