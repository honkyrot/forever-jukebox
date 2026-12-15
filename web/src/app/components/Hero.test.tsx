import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { pulseVizStats } from "../playback/status-ui";
import { useAppStore } from "../store";
import { Hero } from "./Hero";

describe("Hero", () => {
  beforeEach(() => {
    localStorage.clear();
    act(() => {
      useAppStore.setState({
        heroTitleBpmSyncEnabled: true,
        bpmBarEnabled: true,
        isRunning: true,
        isPaused: false,
        vizStatsPulseId: 0,
        vizStatsPulseBeatIndex: null,
        vizStatsPulseBeat: null,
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
      });
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("pulses #hero-title-home lightly on beats and strongly on every 4th beat / downbeat", () => {
    render(<Hero />);
    const titleButton = document.getElementById("hero-title-home");
    expect(titleButton).not.toBeNull();
    expect(titleButton?.classList.contains("is-bpm-synced")).toBe(true);

    // Beat 0 (downbeat) -> strong pulse.
    act(() => {
      useAppStore.setState({
        vizStatsPulseId: 1,
        vizStatsPulseBeatIndex: 0,
        vizStatsPulseBeat: { which: 0, localWhich: 0 },
      });
    });
    expect(titleButton?.classList.contains("is-bpm-pulse-strong")).toBe(true);
    expect(titleButton?.classList.contains("is-bpm-pulse")).toBe(false);

    // Beats 1, 2, 3 -> light pulses.
    for (const [pulseId, beatIndex] of [
      [2, 1],
      [3, 2],
      [4, 3],
    ] as const) {
      act(() => {
        useAppStore.setState({
          vizStatsPulseId: pulseId,
          vizStatsPulseBeatIndex: beatIndex,
          vizStatsPulseBeat: { which: beatIndex, localWhich: beatIndex },
        });
      });
      expect(titleButton?.classList.contains("is-bpm-pulse")).toBe(true);
      expect(titleButton?.classList.contains("is-bpm-pulse-strong")).toBe(false);
    }

    // Beat 4 (4th beat / next downbeat) -> strong pulse.
    act(() => {
      useAppStore.setState({
        vizStatsPulseId: 5,
        vizStatsPulseBeatIndex: 4,
        vizStatsPulseBeat: { which: 4, localWhich: 4 },
      });
    });
    expect(titleButton?.classList.contains("is-bpm-pulse-strong")).toBe(true);

    // Respects BPM bar beat offset for downbeat accenting.
    act(() => {
      useAppStore.setState({
        bpmBarTimeSignatureMode: "custom",
        bpmBarNumerator: 4,
        bpmBarDenominator: 4,
        bpmBarBeatOffset: 2,
        vizStatsPulseId: 6,
        vizStatsPulseBeatIndex: 6,
        vizStatsPulseBeat: { which: 6, localWhich: 6 },
      });
    });
    expect(titleButton?.classList.contains("is-bpm-pulse-strong")).toBe(true);
  });

  it("ignores bare reset pulses and clears pulse classes on pause, stop, or disable", () => {
    render(<Hero />);
    const titleButton = document.getElementById("hero-title-home")!;

    // Bare reset pulse without beat index/data should not trigger a pulse class.
    act(() => {
      useAppStore.setState({
        vizStatsPulseId: 1,
        vizStatsPulseBeatIndex: null,
        vizStatsPulseBeat: null,
      });
    });
    expect(titleButton.classList.contains("is-bpm-pulse")).toBe(false);
    expect(titleButton.classList.contains("is-bpm-pulse-strong")).toBe(false);

    // Real beat pulse sets class, then pausing clears it.
    act(() => {
      useAppStore.setState({
        vizStatsPulseId: 2,
        vizStatsPulseBeatIndex: 1,
        vizStatsPulseBeat: { which: 1 },
      });
    });
    expect(titleButton.classList.contains("is-bpm-pulse")).toBe(true);

    act(() => {
      useAppStore.setState({ isPaused: true, isRunning: false });
    });
    expect(titleButton.classList.contains("is-bpm-pulse")).toBe(false);
    expect(titleButton.classList.contains("is-bpm-synced")).toBe(false);

    // Resuming and stopping (vizStatsPulseId -> 0) clears pulse classes.
    act(() => {
      useAppStore.setState({
        isPaused: false,
        isRunning: true,
        vizStatsPulseId: 3,
        vizStatsPulseBeatIndex: 4,
        vizStatsPulseBeat: { which: 4 },
      });
    });
    expect(titleButton.classList.contains("is-bpm-pulse-strong")).toBe(true);

    act(() => {
      useAppStore.setState({
        isRunning: false,
        vizStatsPulseId: 0,
        vizStatsPulseBeatIndex: null,
        vizStatsPulseBeat: null,
      });
    });
    expect(titleButton.classList.contains("is-bpm-pulse-strong")).toBe(false);

    // Disabling heroTitleBpmSyncEnabled strips pulse and sync classes.
    act(() => {
      useAppStore.setState({
        isRunning: true,
        vizStatsPulseId: 4,
        vizStatsPulseBeatIndex: 0,
        vizStatsPulseBeat: { which: 0 },
      });
    });
    expect(titleButton.classList.contains("is-bpm-pulse-strong")).toBe(true);

    act(() => {
      useAppStore.setState({ heroTitleBpmSyncEnabled: false });
    });
    expect(titleButton.classList.contains("is-bpm-pulse-strong")).toBe(false);
    expect(titleButton.classList.contains("is-bpm-synced")).toBe(false);
  });

  it("still pulses when bpmBarEnabled is false if heroTitleBpmSyncEnabled is true, and skips when both are false", () => {
    act(() => {
      useAppStore.setState({
        bpmBarEnabled: false,
        heroTitleBpmSyncEnabled: true,
        vizStatsPulseId: 0,
      });
    });
    pulseVizStats(0, { which: 0 });
    expect(useAppStore.getState().vizStatsPulseId).toBe(1);

    act(() => {
      useAppStore.setState({
        bpmBarEnabled: false,
        heroTitleBpmSyncEnabled: false,
      });
    });
    pulseVizStats(1, { which: 1 });
    expect(useAppStore.getState().vizStatsPulseId).toBe(1);
  });

  it("does not re-render Hero on beat ticks when heroTitleBpmSyncEnabled is false", () => {
    act(() => {
      useAppStore.setState({ heroTitleBpmSyncEnabled: false });
    });
    let renders = 0;
    render(
      <Profiler id="hero" onRender={() => (renders += 1)}>
        <Hero />
      </Profiler>,
    );
    const initialRenders = renders;

    act(() => {
      useAppStore.setState({
        vizStatsPulseId: 1,
        vizStatsPulseBeatIndex: 0,
        vizStatsPulseBeat: { which: 0 },
      });
    });
    act(() => {
      useAppStore.setState({
        vizStatsPulseId: 2,
        vizStatsPulseBeatIndex: 1,
        vizStatsPulseBeat: { which: 1 },
      });
    });

    expect(renders).toBe(initialRenders);
  });
});
