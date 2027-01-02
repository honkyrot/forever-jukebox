import { describe, expect, it } from "vitest";
import {
  applyPatternDslToSection,
  formatMeterSectionPatternDsl,
  generateFibonacciMeterBars,
  generateStepRampMeterBars,
  parseMeterPatternDsl,
  resolveMeterAtBeat,
  resolveWaveformBeatGridLines,
  sanitizeCustomMeterPreset,
  type MeterBeatRef,
  type MeterSection,
} from "./index";

describe("meterPatterns generators and shorthand DSL", () => {
  it("generates ascending, duplicate-start, and mirrored Fibonacci sequences up to 21/8", () => {
    const standard = generateFibonacciMeterBars({ maxNumerator: 21, denominator: 8 });
    expect(standard.map((bar) => `${bar.numerator}/${bar.denominator}`)).toEqual([
      "1/8",
      "2/8",
      "3/8",
      "5/8",
      "8/8",
      "13/8",
      "21/8",
    ]);

    const dupStart = generateFibonacciMeterBars({
      startA: 1,
      startB: 1,
      maxNumerator: 21,
      denominator: 8,
    });
    expect(dupStart.map((bar) => bar.numerator)).toEqual([1, 1, 2, 3, 5, 8, 13, 21]);

    const mirrored = generateFibonacciMeterBars({
      maxNumerator: 8,
      denominator: 8,
      mode: "mirror",
    });
    expect(mirrored.map((bar) => bar.numerator)).toEqual([1, 2, 3, 5, 8, 5, 3, 2]);
  });

  it("generates ascending, descending, and mirrored step ramps", () => {
    expect(
      generateStepRampMeterBars({ start: 9, end: 7, denominator: 8 }).map(
        (bar) => bar.numerator,
      ),
    ).toEqual([9, 8, 7]);
    expect(
      generateStepRampMeterBars({
        start: 5,
        end: 9,
        step: 2,
        denominator: 8,
        mirror: true,
      }).map((bar) => bar.numerator),
    ).toEqual([5, 7, 9, 7]);
  });

  it("parses generator shorthand, multipliers, groupings, and lead-in | pattern syntax", () => {
    const fib = parseMeterPatternDsl("fib(1..21)/8");
    expect(fib.ok).toBe(true);
    if (fib.ok) {
      expect(fib.value.leadIn).toEqual([]);
      expect(fib.value.pattern.map((bar) => bar.numerator)).toEqual([
        1, 2, 3, 5, 8, 13, 21,
      ]);
      expect(fib.value.primary).toEqual({ numerator: 1, denominator: 8 });
    }

    const fibDup = parseMeterPatternDsl("fib(1,1..21)/8");
    expect(fibDup.ok).toBe(true);
    if (fibDup.ok) {
      expect(fibDup.value.pattern.map((bar) => bar.numerator)).toEqual([
        1, 1, 2, 3, 5, 8, 13, 21,
      ]);
    }

    const thirdSanctuary = parseMeterPatternDsl("4x 11/8(3+3+3+2), 4/8 | 11/8(3+3+3+2)");
    expect(thirdSanctuary.ok).toBe(true);
    if (thirdSanctuary.ok) {
      expect(thirdSanctuary.value.leadIn).toHaveLength(5);
      expect(thirdSanctuary.value.leadIn[4]).toEqual({ numerator: 4, denominator: 8 });
      expect(thirdSanctuary.value.pattern).toEqual([]);
      expect(thirdSanctuary.value.primary).toEqual({
        numerator: 11,
        denominator: 8,
        grouping: [3, 3, 3, 2],
      });

      const section = applyPatternDslToSection(
        { startTimeSec: 25, startBeat: 72 },
        thirdSanctuary.value,
      );
      expect(formatMeterSectionPatternDsl(section)).toBe(
        "4x 11/8(3+3+3+2), 4/8 | 11/8(3+3+3+2)",
      );
    }

    const badGrouping = parseMeterPatternDsl("7/8(3+3)");
    expect(badGrouping.ok).toBe(false);

    const badDen = parseMeterPatternDsl("5/6");
    expect(badDen.ok).toBe(false);
  });

  it("walks a repeating Fibonacci 1..21/8 cycle cleanly across beats and Waveform barlines", () => {
    const parsed = parseMeterPatternDsl("fib(1..21)/8");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const section: MeterSection = applyPatternDslToSection(
      { startTimeSec: 0, startBeat: 0, label: "Fibonacci" },
      parsed.value,
    );
    // Total eighth notes in one cycle: 1 + 2 + 3 + 5 + 8 + 13 + 21 = 53 eighth notes (= 26.5 quarter beats).
    const beats: MeterBeatRef[] = Array.from({ length: 30 }, (_, which) => ({
      which,
      start: which * 0.5,
      duration: 0.5,
    }));

    const downbeatMeters: string[] = [];
    const waveformLabels: string[] = [];
    for (let b = 0; b < 28; b += 1) {
      for (let sub = 0; sub < 2; sub += 1) {
        const res = resolveMeterAtBeat([section], b, beats[b], beats, 0, sub);
        if (res && res.positionInBar === 0) {
          downbeatMeters.push(res.meterLabel);
        }
      }
      const gridLines = resolveWaveformBeatGridLines(
        beats[b] as { which: number; start: number; duration: number },
        b,
        beats as { which: number; start: number; duration: number }[],
        {
          mode: "auto",
          numerator: 4,
          denominator: 4,
          beatOffset: 0,
          meterSections: [section],
        },
      );
      for (const line of gridLines) {
        if (line.meterTransitionLabel) {
          waveformLabels.push(line.meterTransitionLabel);
        }
      }
    }

    // One complete cycle plus the wrap-around into the next 1/8 and 2/8.
    expect(downbeatMeters.slice(0, 9)).toEqual([
      "1/8",
      "2/8",
      "3/8",
      "5/8",
      "8/8",
      "13/8",
      "21/8",
      "1/8",
      "2/8",
    ]);
    expect(waveformLabels.slice(0, 8)).toEqual([
      "1/8",
      "2/8",
      "3/8",
      "5/8",
      "8/8",
      "13/8",
      "21/8",
      "1/8",
    ]);
  });

  it("sanitizes custom meter presets and rejects invalid records", () => {
    const clean = sanitizeCustomMeterPreset({
      name: "  Gilded Runner Fib  ",
      dsl: "fib(1..21)/8",
      sections: [{ startTimeSec: 0, numerator: 21, denominator: 8 }],
    });
    expect(clean).not.toBeNull();
    expect(clean?.id).toBe("gilded-runner-fib");
    expect(clean?.name).toBe("Gilded Runner Fib");

    expect(sanitizeCustomMeterPreset({ name: "", sections: [] })).toBeNull();
    expect(sanitizeCustomMeterPreset(null)).toBeNull();
  });
});
