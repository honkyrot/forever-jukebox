import { describe, expect, it } from "vitest";
import {
  buildBarBinRanges,
  FALLBACK_MAX_WIDTH_FRACTION,
  MIN_GUTTER_PX,
  resolveVisualizerLayout,
} from "./AudioVisualizer";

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

describe("resolveVisualizerLayout", () => {
  it("uses side gutters on wide desktop viewports", () => {
    expect(resolveVisualizerLayout(1920, { left: 340, right: 1580 })).toEqual({
      mode: "gutters",
      leftGutter: 340,
      rightGutter: 340,
    });
  });

  it("uses side gutters at the exact minimum gutter width", () => {
    const viewport = 1240 + MIN_GUTTER_PX * 2;
    expect(
      resolveVisualizerLayout(viewport, {
        left: MIN_GUTTER_PX,
        right: viewport - MIN_GUTTER_PX,
      }),
    ).toEqual({
      mode: "gutters",
      leftGutter: MIN_GUTTER_PX,
      rightGutter: MIN_GUTTER_PX,
    });
  });

  it("falls back to inline mode on vertical monitors and phones with zero gutters", () => {
    expect(resolveVisualizerLayout(1080, { left: 0, right: 1080 })).toEqual({
      mode: "inline",
      leftGutter: 0,
      rightGutter: 0,
    });
    expect(resolveVisualizerLayout(390, { left: 0, right: 390 })).toEqual({
      mode: "inline",
      leftGutter: 0,
      rightGutter: 0,
    });
  });

  it("falls back to inline mode when gutters are narrower than MIN_GUTTER_PX", () => {
    const crampedViewport = 1240 + (MIN_GUTTER_PX - 1) * 2;
    expect(
      resolveVisualizerLayout(crampedViewport, {
        left: MIN_GUTTER_PX - 1,
        right: crampedViewport - (MIN_GUTTER_PX - 1),
      }),
    ).toEqual({
      mode: "inline",
      leftGutter: 0,
      rightGutter: 0,
    });
  });

  it("falls back to inline mode when the viz panel is fullscreen even on wide screens", () => {
    expect(
      resolveVisualizerLayout(1920, { left: 340, right: 1580 }, true),
    ).toEqual({
      mode: "inline",
      leftGutter: 0,
      rightGutter: 0,
    });
  });

  it("falls back to inline mode when #app bounds are unavailable in auto mode", () => {
    expect(resolveVisualizerLayout(1920, null)).toEqual({
      mode: "inline",
      leftGutter: 0,
      rightGutter: 0,
    });
  });

  it("forces inline mode even on wide screens when placement is inline", () => {
    expect(
      resolveVisualizerLayout(1920, { left: 340, right: 1580 }, false, "inline"),
    ).toEqual({
      mode: "inline",
      leftGutter: 0,
      rightGutter: 0,
    });
  });

  it("keeps wide side gutters when placement is background on wide screens", () => {
    expect(
      resolveVisualizerLayout(
        1920,
        { left: 340, right: 1580 },
        false,
        "background",
      ),
    ).toEqual({
      mode: "gutters",
      leftGutter: 340,
      rightGutter: 340,
    });
  });

  it("uses viewport-based background reach on narrow and vertical screens when placement is background", () => {
    expect(
      resolveVisualizerLayout(1080, { left: 0, right: 1080 }, false, "background"),
    ).toEqual({
      mode: "gutters",
      leftGutter: 1080 * FALLBACK_MAX_WIDTH_FRACTION,
      rightGutter: 1080 * FALLBACK_MAX_WIDTH_FRACTION,
    });
    expect(
      resolveVisualizerLayout(
        1350,
        { left: 55, right: 1295 },
        false,
        "background",
      ),
    ).toEqual({
      mode: "gutters",
      leftGutter: 1350 * FALLBACK_MAX_WIDTH_FRACTION,
      rightGutter: 1350 * FALLBACK_MAX_WIDTH_FRACTION,
    });
  });

  it("stays out of the viz during fullscreen when placement is background", () => {
    expect(
      resolveVisualizerLayout(
        1920,
        { left: 340, right: 1580 },
        true,
        "background",
      ),
    ).toEqual({
      mode: "gutters",
      leftGutter: 340,
      rightGutter: 340,
    });
  });
});
