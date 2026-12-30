import { describe, expect, it } from "vitest";
import { createWebGL3DLayer, parseCssColorToRgba } from "./viz3dWebGL";

describe("viz3dWebGL", () => {
  it("parses hex, rgb/rgba, and hsl/hsla CSS color strings for GPU buffers", () => {
    const hex = parseCssColorToRgba("#ff8000");
    expect(hex[0]).toBeCloseTo(1, 3);
    expect(hex[1]).toBeCloseTo(128 / 255, 3);
    expect(hex[2]).toBeCloseTo(0, 3);
    expect(hex[3]).toBeCloseTo(1, 3);

    const shortHex = parseCssColorToRgba("#0f8");
    expect(shortHex[0]).toBeCloseTo(0, 3);
    expect(shortHex[1]).toBeCloseTo(1, 3);
    expect(shortHex[2]).toBeCloseTo(0x88 / 255, 3);

    const rgba = parseCssColorToRgba("rgba(51, 102, 255, 0.5)");
    expect(rgba[0]).toBeCloseTo(0.2, 3);
    expect(rgba[1]).toBeCloseTo(0.4, 3);
    expect(rgba[2]).toBeCloseTo(1, 3);
    expect(rgba[3]).toBeCloseTo(0.5, 3);

    const hsla = parseCssColorToRgba("hsla(120, 100%, 50%, 0.75)");
    expect(hsla[0]).toBeCloseTo(0, 3);
    expect(hsla[1]).toBeCloseTo(1, 3);
    expect(hsla[2]).toBeCloseTo(0, 3);
    expect(hsla[3]).toBeCloseTo(0.75, 3);

    const fallback: [number, number, number, number] = [0.1, 0.2, 0.3, 0.4];
    expect(parseCssColorToRgba("not-a-color", fallback)).toEqual(fallback);
  });

  it("returns null cleanly when WebGL is unavailable so Canvas2D fallback runs", () => {
    expect(createWebGL3DLayer()).toBeNull();
  });
});
