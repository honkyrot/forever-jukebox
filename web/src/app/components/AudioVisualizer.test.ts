import { describe, expect, it } from "vitest";
import { buildBarBinRanges } from "./AudioVisualizer";

describe("buildBarBinRanges", () => {
  it("returns one non-overlapping, ascending range per bar within bounds", () => {
    const ranges = buildBarBinRanges(40, 1024, 48000);
    expect(ranges).toHaveLength(40);
    for (let i = 0; i < ranges.length; i += 1) {
      const [start, end] = ranges[i];
      expect(start).toBeLessThanOrEqual(end);
      expect(end).toBeLessThan(1024);
      if (i > 0) {
        expect(start).toBeGreaterThanOrEqual(ranges[i - 1][1]);
      }
    }
  });

  it("gives higher bars wider bin spans on the log scale", () => {
    const ranges = buildBarBinRanges(40, 1024, 48000);
    const lowSpan = ranges[1][1] - ranges[1][0];
    const highSpan = ranges[38][1] - ranges[38][0];
    expect(highSpan).toBeGreaterThan(lowSpan);
  });

  it("gives every linear-scale bar a similar bin span", () => {
    const ranges = buildBarBinRanges(40, 1024, 48000, 0);
    const spans = ranges.map(([s, e]) => e - s);
    expect(Math.max(...spans) - Math.min(...spans)).toBeLessThanOrEqual(2);
  });

  it("blends between linear and log spacing for intermediate freqScale values", () => {
    const linear = buildBarBinRanges(40, 1024, 48000, 0);
    const mid = buildBarBinRanges(40, 1024, 48000, 0.5);
    const log = buildBarBinRanges(40, 1024, 48000, 1);
    expect(mid[5][1]).toBeGreaterThan(log[5][1]);
    expect(mid[5][1]).toBeLessThan(linear[5][1]);
  });
});
