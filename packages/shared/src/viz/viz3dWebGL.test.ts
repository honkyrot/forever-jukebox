import { describe, expect, it } from "vitest";
import type { QuantumBase } from "../engine/types";
import { computeManifoldRelativeAmplitudes } from "./viz3dLayouts";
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

  it("computes per-beat relative amplitude alpha for Manifold (loud = 1.0, quiet fades out)", () => {
    const makeBeat = (which: number, loudnessMax?: number): QuantumBase => ({
      start: which * 0.5,
      duration: 0.5,
      confidence: 1,
      which,
      prev: null,
      next: null,
      overlappingSegments:
        loudnessMax === undefined
          ? []
          : [
              {
                start: which * 0.5,
                duration: 0.5,
                confidence: 1,
                loudness_start: loudnessMax - 2,
                loudness_max: loudnessMax,
                loudness_max_time: 0.1,
                pitches: new Array(12).fill(0.1),
                timbre: [0, 0, 0, 0],
                which,
              },
            ],
      neighbors: [],
      allNeighbors: [],
    });

    const beats = [
      makeBeat(0, -10), // loud peak
      makeBeat(1, -16), // -6 dB half amplitude
      makeBeat(2, -28), // quiet
      makeBeat(3, -55), // silence / room tone
    ];
    const amps = computeManifoldRelativeAmplitudes(beats);
    expect(amps[0]).toBeCloseTo(1.0, 3);
    expect(amps[1]).toBeGreaterThan(0.3);
    expect(amps[1]).toBeLessThan(0.6);
    expect(amps[2]).toBeGreaterThan(0.02);
    expect(amps[2]).toBeLessThan(amps[1]);
    expect(amps[3]).toBe(0);

    // Missing loudness metadata defaults to full opacity.
    const fallbackAmps = computeManifoldRelativeAmplitudes([makeBeat(0), makeBeat(1)]);
    expect(fallbackAmps[0]).toBe(1);
    expect(fallbackAmps[1]).toBe(1);
  });
});
