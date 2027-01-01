import { describe, expect, it } from "vitest";
import {
  buildFallbackWaveformPeaks,
  extractWaveformPeaks,
  resolveTimeLockedBinsPerBucket,
  resolveWaveformPeaks,
  sampleTimeLockedWaveformWindow,
  sampleWaveformWindow,
} from "./waveformPeaks";

function createMockAudioBuffer(
  left: Float32Array,
  sampleRate = 1000,
  right?: Float32Array,
): AudioBuffer {
  const channels = right ? [left, right] : [left];
  return {
    duration: left.length / sampleRate,
    length: left.length,
    sampleRate,
    numberOfChannels: channels.length,
    getChannelData: (idx: number) => channels[idx],
  } as unknown as AudioBuffer;
}

describe("waveformPeaks", () => {
  it("extracts cached dual-resolution peaks, RMS, and brightness from real AudioBuffer PCM", () => {
    const sampleRate = 1000;
    const total = 2000; // 2 seconds
    const samples = new Float32Array(total);
    // First half: low-frequency quiet sine; second half: high-frequency loud square wave.
    for (let i = 0; i < total; i += 1) {
      if (i < 1000) {
        samples[i] = 0.2 * Math.sin((2 * Math.PI * 10 * i) / sampleRate);
      } else {
        samples[i] = i % 4 < 2 ? 0.9 : -0.9;
      }
    }
    const buffer = createMockAudioBuffer(samples, sampleRate);
    const peaks = extractWaveformPeaks(buffer);
    expect(peaks).not.toBeNull();
    expect(peaks!.isRealAudio).toBe(true);
    expect(peaks!.duration).toBeCloseTo(2, 5);
    expect(peaks!.maxPeak).toBeCloseTo(0.9, 2);

    // WeakMap cache returns the exact same object on repeat calls.
    expect(extractWaveformPeaks(buffer)).toBe(peaks);

    // Second half should have noticeably higher peak and brightness than first half.
    const firstSlice = sampleWaveformWindow(peaks!, 0.1, 0.9, 16, true);
    const secondSlice = sampleWaveformWindow(peaks!, 1.1, 1.9, 16, true);
    const firstMax = Math.max(...Array.from(firstSlice.max));
    const secondMax = Math.max(...Array.from(secondSlice.max));
    const firstBright =
      Array.from(firstSlice.brightness).reduce((a, b) => a + b, 0) / 16;
    const secondBright =
      Array.from(secondSlice.brightness).reduce((a, b) => a + b, 0) / 16;
    expect(secondMax).toBeGreaterThan(firstMax * 3);
    expect(secondBright).toBeGreaterThan(firstBright);
  });

  it("returns null for missing or non-readable AudioBuffers and falls back to beat loudness", () => {
    expect(extractWaveformPeaks(null)).toBeNull();
    expect(extractWaveformPeaks({ duration: 10 } as AudioBuffer)).toBeNull();

    const beats = [
      {
        start: 0,
        duration: 1,
        oseg: { loudness_max: -40, timbre: [0, -30, 0, 0] },
      },
      {
        start: 1,
        duration: 1,
        oseg: { loudness_max: -4, timbre: [0, 80, 0, 0] },
      },
    ];
    const resolved = resolveWaveformPeaks({ duration: 2 } as AudioBuffer, beats as any, 2);
    expect(resolved.isRealAudio).toBe(false);
    expect(resolved.duration).toBeCloseTo(2, 4);
    expect(buildFallbackWaveformPeaks(beats as any, 2)).toBe(resolved);

    const quiet = sampleWaveformWindow(resolved, 0.05, 0.95, 8, true);
    const loud = sampleWaveformWindow(resolved, 1.05, 1.95, 8, true);
    expect(Math.max(...Array.from(loud.max))).toBeGreaterThan(
      Math.max(...Array.from(quiet.max)),
    );
  });

  it("marks out-of-range time slices as out of bounds with zero amplitude", () => {
    const samples = new Float32Array(1000).fill(0.5);
    const peaks = extractWaveformPeaks(createMockAudioBuffer(samples, 1000))!;
    const slice = sampleWaveformWindow(peaks, -0.5, 1.5, 20, true);
    // Columns 0..4 are before t=0, columns 15..19 are after t=1.
    expect(slice.inBounds[0]).toBe(0);
    expect(slice.max[0]).toBe(0);
    expect(slice.inBounds[10]).toBe(1);
    expect(slice.max[10]).toBeGreaterThan(0.4);
    expect(slice.inBounds[19]).toBe(0);
    expect(slice.max[19]).toBe(0);
  });

  it("locks scrolling buckets to fixed audio time boundaries across shifted windows", () => {
    const samples = new Float32Array(4000);
    for (let i = 0; i < samples.length; i += 1) {
      samples[i] = Math.sin(i * 0.17) * (0.2 + 0.7 * (i / samples.length));
    }
    const peaks = extractWaveformPeaks(createMockAudioBuffer(samples, 1000))!;
    const a = sampleTimeLockedWaveformWindow(peaks, 0.5, 2.5, 100);
    const b = sampleTimeLockedWaveformWindow(peaks, 0.537, 2.537, 100);
    expect(a.count).toBeGreaterThan(10);
    expect(b.count).toBeGreaterThan(10);

    // Overlapping buckets keep identical start/end timestamps and peak heights.
    const overlapIdxB = Array.from(b.startSec).findIndex(
      (t) => Math.abs(t - a.startSec[5]) < 1e-9,
    );
    expect(overlapIdxB).toBeGreaterThanOrEqual(0);
    expect(b.endSec[overlapIdxB]).toBeCloseTo(a.endSec[5], 9);
    expect(b.max[overlapIdxB]).toBeCloseTo(a.max[5], 6);
    expect(b.rms[overlapIdxB]).toBeCloseTo(a.rms[5], 6);

    // Uniform deck stride keeps short spliced segments and full-width segments at identical bin resolution.
    const stride = resolveTimeLockedBinsPerBucket(peaks, 2.0, 1200);
    expect(stride).toBe(1);
    const fullSeg = sampleTimeLockedWaveformWindow(peaks, 0.5, 2.5, 1200, stride);
    const shortSeg = sampleTimeLockedWaveformWindow(peaks, 1.0, 1.5, 300, stride);
    const fullStep = fullSeg.endSec[0] - fullSeg.startSec[0];
    const shortStep = shortSeg.endSec[0] - shortSeg.startSec[0];
    expect(shortStep).toBeCloseTo(fullStep, 9);
  });
});
