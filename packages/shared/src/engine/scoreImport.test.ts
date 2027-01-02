import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  alignScoreToBeatsWithChromaDtw,
  compileScoreToMeterSections,
  parseMidiScore,
  parseMuseScoreXml,
  parseMusicXmlScore,
  parseScoreFileBytes,
  summarizeParsedScore,
  type MeterBeatRef,
  type ParsedScore,
} from "./index";

/**
 * Encodes a non-negative integer as a MIDI variable-length quantity (VLQ).
 */
function encodeVlq(value: number): number[] {
  const bytes = [value & 0x7f];
  let v = value >> 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return bytes;
}

/**
 * Builds a minimal valid Standard MIDI File (Format 1, 480 TPQ) for testing.
 */
function buildTestMidi(events: Array<{ delta: number; bytes: number[] }>): Uint8Array {
  const trackBody: number[] = [];
  for (const ev of events) {
    trackBody.push(...encodeVlq(ev.delta), ...ev.bytes);
  }
  // End of track meta event.
  trackBody.push(0x00, 0xff, 0x2f, 0x00);

  const header = [
    0x4d, 0x54, 0x68, 0x64, // MThd
    0x00, 0x00, 0x00, 0x06, // len = 6
    0x00, 0x01, // format 1
    0x00, 0x01, // 1 track
    0x01, 0xe0, // 480 ticks per quarter
  ];
  const trkLen = trackBody.length;
  const trackHeader = [
    0x4d, 0x54, 0x72, 0x6b, // MTrk
    (trkLen >>> 24) & 0xff,
    (trkLen >>> 16) & 0xff,
    (trkLen >>> 8) & 0xff,
    trkLen & 0xff,
  ];
  return new Uint8Array([...header, ...trackHeader, ...trackBody]);
}

/**
 * Builds a valid ZIP archive containing raw-deflated UTF-8 files (for .mxl / .mscz tests).
 */
function buildTestZip(entries: Array<{ name: string; content: string }>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
  const u32 = (v: number) => [
    v & 0xff,
    (v >> 8) & 0xff,
    (v >> 16) & 0xff,
    (v >>> 24) & 0xff,
  ];

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const rawBytes = encoder.encode(entry.content);
    const deflated = new Uint8Array(deflateRawSync(rawBytes));

    const localHeader = new Uint8Array([
      0x50, 0x4b, 0x03, 0x04,
      ...u16(20), ...u16(0), ...u16(8), // method 8 = deflate
      ...u16(0), ...u16(0),
      ...u32(0), // crc ignored by reader
      ...u32(deflated.length),
      ...u32(rawBytes.length),
      ...u16(nameBytes.length),
      ...u16(0),
      ...nameBytes,
      ...deflated,
    ]);
    localParts.push(localHeader);

    const cdEntry = new Uint8Array([
      0x50, 0x4b, 0x01, 0x02,
      ...u16(20), ...u16(20), ...u16(0), ...u16(8),
      ...u16(0), ...u16(0),
      ...u32(0),
      ...u32(deflated.length),
      ...u32(rawBytes.length),
      ...u16(nameBytes.length),
      ...u16(0), ...u16(0), ...u16(0), ...u16(0),
      ...u32(0),
      ...u32(offset),
      ...nameBytes,
    ]);
    cdParts.push(cdEntry);
    offset += localHeader.length;
  }

  const cdSize = cdParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array([
    0x50, 0x4b, 0x05, 0x06,
    ...u16(0), ...u16(0),
    ...u16(entries.length),
    ...u16(entries.length),
    ...u32(cdSize),
    ...u32(offset),
    ...u16(0),
  ]);

  const total = offset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

describe("scoreImport (MIDI, MusicXML, MXL, MSCZ, and Chroma DTW)", () => {
  it("parses MIDI time signatures, markers, tempo, and half-beat /8 transitions", async () => {
    // 1 bar of 11/8 (5.5 quarters = 2640 ticks), then 1 bar of 4/8 (2 quarters = 960 ticks),
    // then 2 bars of 4/4 (8 quarters = 3840 ticks).
    const tpq = 480;
    const midiBytes = buildTestMidi([
      { delta: 0, bytes: [0xff, 0x03, 4, 0x54, 0x65, 0x73, 0x74] }, // Track name "Test"
      { delta: 0, bytes: [0xff, 0x51, 0x03, 0x06, 0x1a, 0x80] }, // 400,000 us = 150 BPM
      { delta: 0, bytes: [0xff, 0x58, 0x04, 11, 3, 24, 8] }, // 11/8 (2^3 = 8)
      { delta: 0, bytes: [0x90, 60, 100] }, // C4 on ch 0
      { delta: 0, bytes: [0x99, 36, 120] }, // Kick on percussion ch 9 (ignored for chroma)
      { delta: 2640, bytes: [0x80, 60, 0] },
      { delta: 0, bytes: [0xff, 0x58, 0x04, 4, 3, 24, 8] }, // 4/8 at 5.5 quarters!
      { delta: 0, bytes: [0x90, 67, 90] }, // G4
      { delta: 960, bytes: [0x80, 67, 0] },
      { delta: 0, bytes: [0xff, 0x06, 4, 0x44, 0x72, 0x6f, 0x70] }, // Marker "Drop"
      { delta: 0, bytes: [0xff, 0x58, 0x04, 4, 2, 24, 8] }, // 4/4 at 7.5 quarters!
      { delta: tpq * 8, bytes: [0x89, 36, 0] },
    ]);

    const parsed = await parseScoreFileBytes(midiBytes, "sanctuary.mid");
    expect(parsed.format).toBe("midi");
    expect(parsed.title).toBe("Test");
    expect(parsed.initialTempoBpm).toBe(150);
    // Percussion channel 9 should not be added to melodic chroma notes.
    expect(parsed.notes).toHaveLength(2);
    expect(parsed.notes[0].pitchClass).toBe(0); // C
    expect(parsed.notes[1].pitchClass).toBe(7); // G

    const summary = summarizeParsedScore(parsed);
    expect(summary.uniqueMeters).toEqual(["11/8", "4/8", "4/4"]);

    const beats: MeterBeatRef[] = Array.from({ length: 30 }, (_, which) => ({
      which,
      start: which * 0.4,
      duration: 0.4,
    }));
    const sections = compileScoreToMeterSections(parsed, {
      anchorBeatIndex: 4,
      beatScale: 1,
      beats,
    });
    expect(sections).toHaveLength(3);
    expect(sections[0]).toMatchObject({ startBeat: 4, numerator: 11, denominator: 8 });
    // 4 + 5.5 quarters = beat 9 + half-beat subdivision 1!
    expect(sections[1]).toMatchObject({
      startBeat: 9,
      startSubdivision: 1,
      numerator: 4,
      denominator: 8,
    });
    // 4/4 sits on whole quarter grid (startSubdivision omitted).
    expect(sections[2]).toMatchObject({
      startBeat: 11,
      numerator: 4,
      denominator: 4,
      label: "Drop",
    });

    // Direct parseMidiScore entry point works identically.
    expect(parseMidiScore(midiBytes).measures.length).toBe(parsed.measures.length);
  });

  it("parses MusicXML and compressed .mxl archives including repeats and rehearsal marks", async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <work><work-title>Second Sanctuary</work-title></work>
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>2</divisions>
        <time><beats>9</beats><beat-type>8</beat-type></time>
      </attributes>
      <direction><direction-type><rehearsal>Intro</rehearsal></direction-type><sound tempo="171"/></direction>
      <barline location="left"><repeat direction="forward"/></barline>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>9</duration></note>
      <barline location="right"><repeat direction="backward" times="2"/></barline>
    </measure>
    <measure number="2">
      <attributes><time><beats>5</beats><beat-type>8</beat-type></time></attributes>
      <direction><direction-type><rehearsal>Bridge</rehearsal></direction-type></direction>
      <note><pitch><step>F</step><alter>1</alter><octave>4</octave></pitch><duration>5</duration></note>
    </measure>
  </part>
</score-partwise>`;

    const direct = parseMusicXmlScore(xml);
    expect(direct.title).toBe("Second Sanctuary");
    expect(direct.initialTempoBpm).toBe(171);
    // Repeat unrolls measure 1 twice, then measure 2 once -> 3 total measures.
    expect(direct.measures.map((m) => `${m.numerator}/${m.denominator}`)).toEqual([
      "9/8",
      "9/8",
      "5/8",
    ]);
    expect(direct.measures[0].label).toBe("Intro");
    expect(direct.measures[2].label).toBe("Bridge");
    expect(direct.notes[2].pitchClass).toBe(6); // F#

    // Test compressed .mxl ZIP extraction via container.xml.
    const mxlBytes = buildTestZip([
      {
        name: "META-INF/container.xml",
        content:
          '<container><rootfiles><rootfile full-path="score.musicxml"/></rootfiles></container>',
      },
      { name: "score.musicxml", content: xml },
    ]);
    const fromMxl = await parseScoreFileBytes(mxlBytes, "sanctuary.mxl");
    expect(fromMxl.format).toBe("mxl");
    expect(fromMxl.measures).toHaveLength(3);
    expect(fromMxl.title).toBe("Second Sanctuary");
  });

  it("parses MuseScore .mscx and compressed .mscz archives", async () => {
    const mscx = `<?xml version="1.0" encoding="UTF-8"?>
<museScore version="4.20">
  <Score>
    <metaTag name="workTitle">Vivid</metaTag>
    <Staff id="1">
      <Measure>
        <voice>
          <TimeSig><sigN>6</sigN><sigD>8</sigD></TimeSig>
          <Tempo><tempo>3.33333</tempo></Tempo>
          <Chord><durationType>half</durationType><dots>1</dots><Note><pitch>69</pitch></Note></Chord>
        </voice>
      </Measure>
      <Measure>
        <voice>
          <RehearsalMark><text>Vocals</text></RehearsalMark>
          <TimeSig><sigN>4</sigN><sigD>4</sigD></TimeSig>
          <Chord><durationType>whole</durationType><Note><pitch>64</pitch></Note></Chord>
        </voice>
      </Measure>
      <Measure>
        <voice>
          <TimeSig><sigN>7</sigN><sigD>8</sigD></TimeSig>
          <Chord><durationType>half</durationType><Note><pitch>62</pitch></Note></Chord>
        </voice>
      </Measure>
    </Staff>
  </Score>
</museScore>`;

    const direct = parseMuseScoreXml(mscx);
    expect(direct.title).toBe("Vivid");
    expect(direct.initialTempoBpm).toBeCloseTo(200, 0);
    expect(direct.measures.map((m) => `${m.numerator}/${m.denominator}`)).toEqual([
      "6/8",
      "4/4",
      "7/8",
    ]);
    expect(direct.measures[1].label).toBe("Vocals");

    const msczBytes = buildTestZip([{ name: "vivid.mscx", content: mscx }]);
    const fromMscz = await parseScoreFileBytes(msczBytes, "vivid.mscz");
    expect(fromMscz.format).toBe("mscz");
    expect(fromMscz.measures).toHaveLength(3);
  });

  it("auto-aligns a score onto audio beats with intro padding and chroma rotation via Chroma DTW", () => {
    // Score: 2 bars of 7/4 (14 beats) + 2 bars of 4/4 (8 beats) = 22 quarter beats
    // with a distinctive chord progression across each beat.
    const beatPitchClasses = [
      0, 0, 4, 4, 7, 7, 11,
      2, 2, 5, 5, 9, 9, 0,
      7, 7, 11, 11, 2, 2, 5, 5,
    ];
    const score: ParsedScore = {
      format: "musicxml",
      title: "Money Test",
      initialTempoBpm: 120,
      measures: [
        { measureNumber: 1, numerator: 7, denominator: 4, quarterLength: 7, startQuarter: 0, startSec: 0 },
        { measureNumber: 2, numerator: 7, denominator: 4, quarterLength: 7, startQuarter: 7, startSec: 3.5 },
        { measureNumber: 3, numerator: 4, denominator: 4, quarterLength: 4, startQuarter: 14, startSec: 7.0, label: "Solo" },
        { measureNumber: 4, numerator: 4, denominator: 4, quarterLength: 4, startQuarter: 18, startSec: 9.0 },
      ],
      notes: beatPitchClasses.map((pc, idx) => ({
        pitchClass: pc,
        startQuarter: idx,
        durationQuarter: 0.9,
        velocity: 0.9,
      })),
      totalQuarters: 22,
      totalDurationSec: 11,
    };

    // Audio has 6 beats of silent intro padding + transposed/A-based chroma (+5 semitone rotation) + 4 outro beats.
    const INTRO_BEATS = 6;
    const CHROMA_ROTATION = 5;
    const audioBeats: MeterBeatRef[] = [];
    for (let i = 0; i < INTRO_BEATS + beatPitchClasses.length + 4; i += 1) {
      const pitches = new Array<number>(12).fill(0);
      if (i >= INTRO_BEATS && i < INTRO_BEATS + beatPitchClasses.length) {
        const pc = beatPitchClasses[i - INTRO_BEATS];
        pitches[(pc + CHROMA_ROTATION) % 12] = 1.0;
      }
      audioBeats.push({
        which: i,
        start: i * 0.5,
        duration: 0.5,
        overlappingSegments: [{ pitches }],
      });
    }

    const aligned = alignScoreToBeatsWithChromaDtw(score, audioBeats, {
      beatScale: "auto",
    });
    expect(aligned.beatScale).toBe(1);
    expect(aligned.chromaShift).toBe(CHROMA_ROTATION);
    expect(aligned.anchorBeatIndex).toBe(INTRO_BEATS);
    expect(aligned.confidence).toBeGreaterThan(0.8);
    expect(aligned.sections).toHaveLength(2);
    expect(aligned.sections[0]).toMatchObject({
      startBeat: 6,
      numerator: 7,
      denominator: 4,
    });
    expect(aligned.sections[1]).toMatchObject({
      startBeat: 20, // 6 + 14 beats!
      numerator: 4,
      denominator: 4,
      label: "Solo",
    });
  });
});
