// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  AUDIO_VISUALIZER_MAX_BARS,
  AUDIO_VISUALIZER_MIN_BARS,
  DEFAULT_AUDIO_VISUALIZER_SETTINGS,
  normalizeAudioVisualizerSettings,
  resolveStoredAudioVisualizerSettings,
} from "./audio-visualizer-settings";

describe("audio visualizer settings", () => {
  it("fills defaults for missing or invalid fields", () => {
    expect(normalizeAudioVisualizerSettings(null)).toEqual(
      DEFAULT_AUDIO_VISUALIZER_SETTINGS,
    );
    expect(
      normalizeAudioVisualizerSettings({
        colorMode: "bogus" as never,
        flatColor: "red",
        placement: "nowhere" as never,
      }),
    ).toEqual(DEFAULT_AUDIO_VISUALIZER_SETTINGS);
    expect(
      normalizeAudioVisualizerSettings({ placement: "background" }).placement,
    ).toBe("background");
    expect(
      normalizeAudioVisualizerSettings({ placement: "inline" }).placement,
    ).toBe("inline");
  });

  it("clamps bars, smoothing, amplitude, curve, and freqScale to their ranges", () => {
    const high = normalizeAudioVisualizerSettings({
      bars: 9999,
      smoothing: 5,
      amplitude: 50,
      amplitudeCurve: 12,
      freqScale: 3,
    });
    expect(high.bars).toBe(AUDIO_VISUALIZER_MAX_BARS);
    expect(high.smoothing).toBe(0.95);
    expect(high.amplitude).toBe(2);
    expect(high.amplitudeCurve).toBe(4);
    expect(high.freqScale).toBe(1);
    const low = normalizeAudioVisualizerSettings({
      bars: 1,
      smoothing: -1,
      amplitude: 0,
      amplitudeCurve: -2,
      freqScale: -1,
    });
    expect(low.bars).toBe(AUDIO_VISUALIZER_MIN_BARS);
    expect(low.smoothing).toBe(0);
    expect(low.amplitude).toBe(0.1);
    expect(low.amplitudeCurve).toBe(0.2);
    expect(low.freqScale).toBe(0);
  });

  it("migrates legacy bar-count and discrete scaleMode keys", () => {
    localStorage.clear();
    localStorage.setItem("audioVisualizerBars", "64");
    expect(resolveStoredAudioVisualizerSettings().bars).toBe(64);
    localStorage.setItem(
      "audioVisualizerSettings",
      JSON.stringify({ bars: 24, scaleMode: "linear" }),
    );
    const stored = resolveStoredAudioVisualizerSettings();
    expect(stored.bars).toBe(24);
    expect(stored.freqScale).toBe(0);
    localStorage.clear();
  });
});
