import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { VISUALIZATION_LABELS } from "../../constants";
import { useAppStore } from "../../store";
import { VizContainer } from "./VizContainer";

const h = vi.hoisted(() => ({
  attachViz: vi.fn(),
  jukebox: {
    getCount: vi.fn(() => 6),
    resizeNow: vi.fn(),
    resizeActive: vi.fn(),
  },
  autocanonizer: { resizeNow: vi.fn() },
}));

vi.mock("../../runtime", () => ({
  attachViz: h.attachViz,
  getAppContext: vi.fn(() => ({
    jukebox: h.jukebox,
    autocanonizer: h.autocanonizer,
  })),
}));

class StubResizeObserver {
  static instances: StubResizeObserver[] = [];
  callback: ResizeObserverCallback;
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    StubResizeObserver.instances.push(this);
  }
  trigger() {
    this.callback([], this as unknown as ResizeObserver);
  }
}

describe("VizContainer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    act(() => {
      useAppStore.setState({
        audioLoaded: false,
        analysisLoaded: false,
        audioModePreparing: false,
        playMode: "jukebox",
        branchStats: null,
        playlist: { tracks: [], currentIndex: -1 },
        volumePct: 50,
        isFullscreen: false,
        bpmBarEnabled: true,
        bpmBarStyle: "pulse",
        isPaused: false,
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
        vizStatsPulseId: 0,
        vizStatsPulseBeatIndex: null,
        vizStatsPulseBeat: null,
      });
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("hands the panel and layer nodes to attachViz under StrictMode", () => {
    render(
      <StrictMode>
        <VizContainer />
      </StrictMode>,
    );
    expect(h.attachViz).toHaveBeenCalled();
    const nodes = h.attachViz.mock.calls[0][0];
    expect(nodes.vizPanel.id).toBe("viz-panel");
    expect(nodes.vizLayer.id).toBe("viz-layer");
    expect(nodes.canonizerLayer.id).toBe("canonizer-layer");
    // every (re-)attach passes the SAME nodes — the layers never remount
    for (const call of h.attachViz.mock.calls) {
      expect(call[0].vizLayer).toBe(nodes.vizLayer);
      expect(call[0].canonizerLayer).toBe(nodes.canonizerLayer);
    }
  });

  it("keeps the layer nodes identical across state-driven re-renders", () => {
    render(<VizContainer />);
    const layer = document.getElementById("viz-layer");
    const canonizer = document.getElementById("canonizer-layer");
    act(() => {
      useAppStore.setState({
        audioLoaded: true,
        analysisLoaded: true,
        playMode: "autocanonizer",
      });
    });
    expect(document.getElementById("viz-layer")).toBe(layer);
    expect(document.getElementById("canonizer-layer")).toBe(canonizer);
    expect(
      document.getElementById("jukebox-viz")?.classList.contains("is-canonizer"),
    ).toBe(true);
    expect(
      document.getElementById("viz-panel")?.classList.contains("hidden"),
    ).toBe(false);
  });

  it("hides the panel until loaded and resizes on reveal", () => {
    render(<VizContainer />);
    expect(
      document.getElementById("viz-panel")?.classList.contains("hidden"),
    ).toBe(true);
    act(() => {
      useAppStore.setState({ audioLoaded: true, analysisLoaded: true });
    });
    expect(
      document.getElementById("viz-panel")?.classList.contains("hidden"),
    ).toBe(false);
    expect(h.jukebox.resizeActive).toHaveBeenCalled();
  });

  it("observes the panel with ResizeObserver and resizes both controllers", () => {
    StubResizeObserver.instances = [];
    vi.stubGlobal("ResizeObserver", StubResizeObserver);
    const { unmount } = render(<VizContainer />);

    // An effect remount (StrictMode-style) can create then disconnect an
    // earlier observer; the last one is the live subscription.
    expect(StubResizeObserver.instances.length).toBeGreaterThanOrEqual(1);
    const observer =
      StubResizeObserver.instances[StubResizeObserver.instances.length - 1];
    expect(observer.observe).toHaveBeenCalledWith(
      document.getElementById("viz-panel"),
    );
    expect(observer.observe).toHaveBeenCalledWith(
      document.getElementById("canonizer-layer"),
    );

    act(() => observer.trigger());
    expect(h.jukebox.resizeNow).toHaveBeenCalled();
    expect(h.autocanonizer.resizeNow).toHaveBeenCalled();

    unmount();
    expect(observer.disconnect).toHaveBeenCalled();
  });

  it("falls back to the window resize listener without ResizeObserver", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");
    const { unmount } = render(<VizContainer />);

    expect(addSpy).toHaveBeenCalledWith("resize", expect.any(Function));

    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(h.jukebox.resizeNow).toHaveBeenCalled();
    expect(h.autocanonizer.resizeNow).toHaveBeenCalled();

    unmount();
    expect(removeSpy).toHaveBeenCalledWith("resize", expect.any(Function));
  });

  it("pulses 1/2/3/4 segments by default in auto mode, solidly when off, and adapts to active signatures", () => {
    render(<VizContainer />);
    const vizStats = document.getElementById("viz-stats");
    expect(vizStats).not.toBeNull();
    const defaultSegmentsContainer = document.getElementById("bpm-bar-segments");
    expect(defaultSegmentsContainer).not.toBeNull();
    const defaultSegments =
      defaultSegmentsContainer?.querySelectorAll(".bpm-bar-segment");
    expect(defaultSegments).toHaveLength(4);

    // Default auto mode pulses segment 1 (downbeat) on beat 0 and segment 2 on beat 1.
    act(() => {
      useAppStore.setState({
        vizStatsPulseId: 1,
        vizStatsPulseBeatIndex: 0,
        vizStatsPulseBeat: { which: 0 },
      });
    });
    expect(vizStats?.classList.contains("pulse")).toBe(false);
    expect(defaultSegments?.[0]?.classList.contains("is-pulsing")).toBe(true);
    expect(defaultSegments?.[1]?.classList.contains("is-pulsing")).toBe(false);

    act(() => {
      useAppStore.setState({
        vizStatsPulseId: 2,
        vizStatsPulseBeatIndex: 1,
        vizStatsPulseBeat: { which: 1 },
      });
    });
    expect(defaultSegments?.[1]?.classList.contains("is-pulsing")).toBe(true);

    // Switching BPM bar time signature to "off" removes segments and pulses #viz-stats solidly.
    act(() => {
      useAppStore.setState({
        bpmBarTimeSignatureMode: "off",
        vizStatsPulseId: 3,
        vizStatsPulseBeatIndex: 2,
      });
    });
    expect(document.getElementById("bpm-bar-segments")).toBeNull();
    expect(vizStats?.classList.contains("pulse")).toBe(true);

    // Enable 4/4 similarity restriction in multi-track auto mode -> splits into 4 segments.
    act(() => {
      useAppStore.setState({
        bpmBarTimeSignatureMode: "auto",
        multiTrackEnabled: true,
        timeSignatureSimilarityRestrictEnabled: true,
        timeSignatureSimilarityNumerator: 4,
        timeSignatureSimilarityDenominator: 4,
        vizStatsPulseId: 4,
        vizStatsPulseBeatIndex: 0,
        vizStatsPulseBeat: { which: 0, localWhich: 0, trackIndex: 0 },
      });
    });

    const segmentsContainer = document.getElementById("bpm-bar-segments");
    expect(segmentsContainer).not.toBeNull();
    const segments = segmentsContainer?.querySelectorAll(".bpm-bar-segment");
    expect(segments).toHaveLength(4);
    expect(vizStats?.classList.contains("pulse")).toBe(false);
    expect(segments?.[0]?.classList.contains("is-pulsing")).toBe(true);
    expect(segments?.[1]?.classList.contains("is-pulsing")).toBe(false);

    // Beat 2 (index 1) pulses segment 2.
    act(() => {
      useAppStore.setState({
        vizStatsPulseId: 5,
        vizStatsPulseBeatIndex: 1,
        vizStatsPulseBeat: { which: 1, localWhich: 1, trackIndex: 0 },
      });
    });
    expect(segments?.[1]?.classList.contains("is-pulsing")).toBe(true);

    // Custom 4/2 mode switches to 8 segments even outside multi-track.
    act(() => {
      useAppStore.setState({
        multiTrackEnabled: false,
        bpmBarTimeSignatureMode: "custom",
        bpmBarNumerator: 4,
        bpmBarDenominator: 2,
        vizStatsPulseId: 6,
        vizStatsPulseBeatIndex: 7,
        vizStatsPulseBeat: { which: 7 },
      });
    });
    const customSegments = document.querySelectorAll(
      "#bpm-bar-segments .bpm-bar-segment",
    );
    expect(customSegments).toHaveLength(8);
    expect(customSegments[7]?.classList.contains("is-pulsing")).toBe(true);
  });

  it("animates a smooth progress bar across single beats and time-signature measures", () => {
    act(() => {
      useAppStore.setState({
        bpmBarEnabled: true,
        bpmBarStyle: "smooth",
        bpmBarTimeSignatureMode: "off",
      });
    });

    render(<VizContainer />);
    const vizStats = document.getElementById("viz-stats");
    const smoothBar = document.getElementById("bpm-bar-smooth");
    const smoothFill = document.getElementById("bpm-bar-smooth-fill");
    expect(smoothBar).not.toBeNull();
    expect(smoothFill).not.toBeNull();
    expect(document.getElementById("bpm-bar-segments")).toBeNull();
    expect(document.getElementById("bpm-bar-smooth-ticks")).toBeNull();
    expect(smoothFill?.classList.contains("is-animating")).toBe(false);

    // Single-beat progress when no time signature is active.
    act(() => {
      useAppStore.setState({
        vizStatsPulseId: 1,
        vizStatsPulseBeatIndex: 0,
        vizStatsPulseBeat: { which: 0, start: 0, duration: 0.4 },
      });
    });
    expect(vizStats?.classList.contains("pulse")).toBe(false);
    expect(smoothFill?.classList.contains("is-animating")).toBe(true);
    expect(smoothFill?.classList.contains("is-downbeat")).toBe(false);
    expect(smoothFill?.style.getPropertyValue("--bpm-bar-from")).toBe("0");
    expect(smoothFill?.style.getPropertyValue("--bpm-bar-to")).toBe("1");
    expect(smoothFill?.style.getPropertyValue("--bpm-bar-duration")).toBe(
      "400ms",
    );

    // Custom 4/4 measure: beat 1 fills 0 -> 0.25 with downbeat styling.
    act(() => {
      useAppStore.setState({
        bpmBarTimeSignatureMode: "custom",
        bpmBarNumerator: 4,
        bpmBarDenominator: 4,
        vizStatsPulseId: 2,
        vizStatsPulseBeatIndex: 0,
        vizStatsPulseBeat: { which: 0, start: 0, duration: 0.5 },
      });
    });
    expect(document.getElementById("bpm-bar-segments")).toBeNull();
    const ticks = document.querySelectorAll(
      "#bpm-bar-smooth-ticks .bpm-bar-smooth-tick",
    );
    expect(ticks).toHaveLength(3);
    expect((ticks[0] as HTMLElement).style.left).toBe("25%");
    expect((ticks[1] as HTMLElement).style.left).toBe("50%");
    expect((ticks[2] as HTMLElement).style.left).toBe("75%");
    expect(smoothFill?.classList.contains("is-animating")).toBe(true);
    expect(smoothFill?.classList.contains("is-downbeat")).toBe(true);
    expect(smoothFill?.style.getPropertyValue("--bpm-bar-from")).toBe("0");
    expect(smoothFill?.style.getPropertyValue("--bpm-bar-to")).toBe("0.25");
    expect(smoothFill?.style.getPropertyValue("--bpm-bar-duration")).toBe(
      "500ms",
    );

    // Beat 2 fills 0.25 -> 0.5 without downbeat styling.
    act(() => {
      useAppStore.setState({
        vizStatsPulseId: 3,
        vizStatsPulseBeatIndex: 1,
        vizStatsPulseBeat: { which: 1, start: 0.5, duration: 0.5 },
      });
    });
    expect(smoothFill?.classList.contains("is-downbeat")).toBe(false);
    expect(smoothFill?.style.getPropertyValue("--bpm-bar-from")).toBe("0.25");
    expect(smoothFill?.style.getPropertyValue("--bpm-bar-to")).toBe("0.5");

    // Pausing freezes the animation without resetting it.
    act(() => {
      useAppStore.setState({ isPaused: true });
    });
    expect(smoothBar?.classList.contains("is-paused")).toBe(true);
    expect(smoothFill?.classList.contains("is-animating")).toBe(true);

    // Stopping clears pulse ID and resets the smooth fill.
    act(() => {
      useAppStore.setState({
        isPaused: false,
        vizStatsPulseId: 0,
        vizStatsPulseBeatIndex: null,
        vizStatsPulseBeat: null,
      });
    });
    expect(smoothBar?.classList.contains("is-paused")).toBe(false);
    expect(smoothFill?.classList.contains("is-animating")).toBe(false);
    expect(smoothFill?.style.getPropertyValue("--bpm-bar-to")).toBe("");
  });

  it("combines smooth progress with pulse flashes in smooth-pulse mode", () => {
    act(() => {
      useAppStore.setState({
        bpmBarEnabled: true,
        bpmBarStyle: "smooth-pulse",
        bpmBarTimeSignatureMode: "off",
      });
    });

    render(<VizContainer />);
    const vizStats = document.getElementById("viz-stats");
    const smoothFill = document.getElementById("bpm-bar-smooth-fill");
    expect(smoothFill).not.toBeNull();
    expect(document.getElementById("bpm-bar-segments")).toBeNull();

    // Bare reset pulses (no beat index or beat) should not animate or pulse.
    act(() => {
      useAppStore.setState({
        vizStatsPulseId: 1,
        vizStatsPulseBeatIndex: null,
        vizStatsPulseBeat: null,
      });
    });
    expect(vizStats?.classList.contains("pulse")).toBe(false);
    expect(smoothFill?.classList.contains("is-animating")).toBe(false);

    // Real beat hit triggers both smooth fill and #viz-stats.pulse when unsegmented.
    act(() => {
      useAppStore.setState({
        vizStatsPulseId: 2,
        vizStatsPulseBeatIndex: 0,
        vizStatsPulseBeat: { which: 0, start: 0, duration: 0.5 },
      });
    });
    expect(vizStats?.classList.contains("pulse")).toBe(true);
    expect(smoothFill?.classList.contains("is-animating")).toBe(true);
    expect(smoothFill?.style.getPropertyValue("--bpm-bar-from")).toBe("0");
    expect(smoothFill?.style.getPropertyValue("--bpm-bar-to")).toBe("1");

    // In 4/4 mode, renders overlay segments + ticks and pulses the active segment.
    act(() => {
      useAppStore.setState({
        bpmBarTimeSignatureMode: "custom",
        bpmBarNumerator: 4,
        bpmBarDenominator: 4,
        vizStatsPulseId: 3,
        vizStatsPulseBeatIndex: 0,
        vizStatsPulseBeat: { which: 0, start: 0, duration: 0.5 },
      });
    });
    const segmentsContainer = document.getElementById("bpm-bar-segments");
    expect(segmentsContainer?.classList.contains("is-overlay")).toBe(true);
    const segments = segmentsContainer?.querySelectorAll(".bpm-bar-segment");
    expect(segments).toHaveLength(4);
    expect(
      document.querySelectorAll("#bpm-bar-smooth-ticks .bpm-bar-smooth-tick"),
    ).toHaveLength(3);
    expect(vizStats?.classList.contains("pulse")).toBe(false);
    expect(segments?.[0]?.classList.contains("is-pulsing")).toBe(true);
    expect(smoothFill?.classList.contains("is-animating")).toBe(true);
    expect(smoothFill?.style.getPropertyValue("--bpm-bar-to")).toBe("0.25");

    // Beat 2 advances smooth fill and pulses segment 2.
    act(() => {
      useAppStore.setState({
        vizStatsPulseId: 4,
        vizStatsPulseBeatIndex: 1,
        vizStatsPulseBeat: { which: 1, start: 0.5, duration: 0.5 },
      });
    });
    expect(segments?.[1]?.classList.contains("is-pulsing")).toBe(true);
    expect(smoothFill?.style.getPropertyValue("--bpm-bar-from")).toBe("0.25");
    expect(smoothFill?.style.getPropertyValue("--bpm-bar-to")).toBe("0.5");

    // Stopping clears both smooth fill and segment pulse classes.
    act(() => {
      useAppStore.setState({
        vizStatsPulseId: 0,
        vizStatsPulseBeatIndex: null,
        vizStatsPulseBeat: null,
      });
    });
    expect(smoothFill?.classList.contains("is-animating")).toBe(false);
    expect(segments?.[0]?.classList.contains("is-pulsing")).toBe(false);
    expect(segments?.[1]?.classList.contains("is-pulsing")).toBe(false);
  });

  it("resizes Autocanonizer when toggling 3-Voice mode or Karaoke lyrics", () => {
    act(() => {
      useAppStore.setState({
        audioLoaded: true,
        analysisLoaded: true,
        playMode: "autocanonizer",
        autocanonizerMixEnabled: false,
        autocanonizerTrioMode: false,
        lyricsKaraokeEnabled: false,
        appConfig: {
          allow_user_upload: false,
          allow_user_url: false,
          allow_lyrics: true,
        },
      });
    });

    render(<VizContainer />);
    h.autocanonizer.resizeNow.mockClear();

    act(() => {
      useAppStore.setState({ lyricsKaraokeEnabled: true });
    });
    expect(h.autocanonizer.resizeNow).toHaveBeenCalledTimes(1);

    act(() => {
      useAppStore.setState({ autocanonizerTrioMode: true });
    });
    expect(h.autocanonizer.resizeNow).toHaveBeenCalledTimes(2);

    act(() => {
      useAppStore.setState({ autocanonizerTrioMode: false });
    });
    expect(h.autocanonizer.resizeNow).toHaveBeenCalledTimes(3);

    act(() => {
      useAppStore.setState({ autocanonizerSingleVoiceCount: 4 });
    });
    expect(h.autocanonizer.resizeNow).toHaveBeenCalledTimes(4);
  });

  it("mounts VizSeekBar inside .viz-info and hides #jukebox-times for non-linear visualizations", () => {
    act(() => {
      useAppStore.setState({
        audioLoaded: true,
        analysisLoaded: true,
        playMode: "jukebox",
        multiTrackEnabled: false,
        activeVizIndex: VISUALIZATION_LABELS.indexOf("Classic"),
        vizData: {
          beats: [
            { which: 0, start: 0, duration: 0.5 },
            { which: 1, start: 0.5, duration: 0.5 },
          ],
          beatVisits: [0, 0],
          beatColors: ["#4ac7ff", "#4ac7ff"],
          edges: [],
          lastBranchPoint: -1,
          anchorEdgeId: null,
          userAnchorEdgeId: null,
        } as any,
      });
    });

    render(<VizContainer />);
    expect(document.getElementById("viz-seek-bar")).toBeNull();
    expect(
      document.getElementById("jukebox-times")?.classList.contains("is-hidden"),
    ).toBe(false);
    h.jukebox.resizeActive.mockClear();

    act(() => {
      useAppStore.setState({
        activeVizIndex: VISUALIZATION_LABELS.indexOf("Orrery"),
      });
    });

    const vizInfo = document.querySelector("#viz-stats .viz-info");
    const seekBar = document.getElementById("viz-seek-bar");
    const vizMeta = vizInfo?.querySelector(".viz-meta");
    expect(seekBar).not.toBeNull();
    expect(vizInfo?.contains(seekBar)).toBe(true);
    expect(seekBar?.nextElementSibling).toBe(vizMeta);
    expect(
      document.getElementById("jukebox-times")?.classList.contains("is-hidden"),
    ).toBe(true);
    expect(h.jukebox.resizeActive).toHaveBeenCalled();
  });

  it("renders accent-grouped 7/8 BPM bar segments, boundary ticks, and scheduled eighth-note pulses", () => {
    vi.useFakeTimers();
    try {
      act(() => {
        useAppStore.setState({
          bpmBarEnabled: true,
          bpmBarStyle: "pulse",
          bpmBarTimeSignatureMode: "custom",
          bpmBarNumerator: 7,
          bpmBarDenominator: 8,
          bpmBarGrouping: "",
          bpmBarBeatOffset: 0,
          vizStatsPulseId: 1,
          vizStatsPulseBeatIndex: 0,
          vizStatsPulseBeat: { which: 0, start: 0, duration: 0.5 },
        });
      });

      render(<VizContainer />);
      const bar = document.getElementById("bpm-bar-segments");
      expect(bar?.classList.contains("has-groups")).toBe(true);

      const groups = document.querySelectorAll("#bpm-bar-segments .bpm-bar-group");
      expect(groups).toHaveLength(3);
      expect((groups[0] as HTMLElement).style.flex).toContain("2");
      expect((groups[1] as HTMLElement).style.flex).toContain("2");
      expect((groups[2] as HTMLElement).style.flex).toContain("3");

      const segments = document.querySelectorAll(
        "#bpm-bar-segments .bpm-bar-segment",
      );
      expect(segments).toHaveLength(7);
      expect(segments[0].classList.contains("is-downbeat")).toBe(true);
      expect(segments[2].classList.contains("is-group-accent")).toBe(true);
      expect(segments[4].classList.contains("is-group-accent")).toBe(true);
      expect(segments[0].classList.contains("is-pulsing")).toBe(true);
      expect(segments[1].classList.contains("is-pulsing")).toBe(false);

      // Advancing 250ms fires the scheduled second eighth-note pulse on segment 2.
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(segments[1].classList.contains("is-pulsing")).toBe(true);

      // Smooth mode marks group boundaries (ticks 2 and 4) with is-group-boundary.
      act(() => {
        useAppStore.setState({ bpmBarStyle: "smooth" });
      });
      const ticks = document.querySelectorAll(
        "#bpm-bar-smooth-ticks .bpm-bar-smooth-tick",
      );
      expect(ticks).toHaveLength(6);
      expect(ticks[1].classList.contains("is-group-boundary")).toBe(true);
      expect(ticks[3].classList.contains("is-group-boundary")).toBe(true);
      expect(ticks[0].classList.contains("is-group-boundary")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("morphs BPM bar segments mid-song across meter sections and shows the HUD meter shift badge", () => {
    const beats = Array.from({ length: 160 }, (_, idx) => ({
      which: idx,
      localWhich: idx,
      start: idx * 0.5,
      duration: 0.5,
      prev: null,
      next: null,
      overlappingSegments: [],
      neighbors: [],
      allNeighbors: [],
    }));
    act(() => {
      useAppStore.setState({
        bpmBarEnabled: true,
        bpmBarStyle: "pulse",
        bpmBarTimeSignatureMode: "auto",
        vizData: {
          beats,
          beatVisits: beats.map(() => 0),
          beatColors: beats.map(() => "#4ac7ff"),
          edges: [],
          lastBranchPoint: -1,
          anchorEdgeId: null,
          userAnchorEdgeId: null,
          putBackAnchorEdgeId: null,
        },
        meterMapSections: [
          { startTimeSec: 0, numerator: 9, denominator: 8, grouping: [2, 3, 4], label: "Intro" },
          { startTimeSec: 67, numerator: 5, denominator: 8, grouping: [2, 3], label: "Bridge" },
        ],
        liveMeterText: "9/8",
        liveMeterGroupingText: "2+3+4",
        liveMeterSectionLabel: "Intro",
        liveMeterChanged: false,
        vizStatsPulseId: 1,
        vizStatsPulseBeatIndex: 0,
        vizStatsPulseBeat: beats[0],
      });
    });

    render(<VizContainer />);
    expect(document.querySelectorAll("#bpm-bar-segments .bpm-bar-segment")).toHaveLength(9);
    const meterBadge = document.getElementById("viz-meter");
    expect(meterBadge?.classList.contains("is-hidden")).toBe(false);
    expect(document.getElementById("viz-meter-value")?.textContent).toBe("9/8");
    expect(meterBadge?.classList.contains("is-meter-changed")).toBe(false);

    // Jumping into beat 134 (67s) morphs the bar from 9 segments (2+3+4) to 5 segments (2+3).
    act(() => {
      useAppStore.setState({
        vizStatsPulseId: 2,
        vizStatsPulseBeatIndex: 134,
        vizStatsPulseBeat: beats[134],
        liveMeterText: "5/8",
        liveMeterGroupingText: "2+3",
        liveMeterSectionLabel: "Bridge",
        liveMeterChanged: true,
      });
    });
    expect(document.querySelectorAll("#bpm-bar-segments .bpm-bar-segment")).toHaveLength(5);
    expect(document.querySelectorAll("#bpm-bar-segments .bpm-bar-group")).toHaveLength(2);
    expect(document.getElementById("viz-meter-value")?.textContent).toBe("5/8");
    expect(meterBadge?.classList.contains("is-meter-changed")).toBe(true);
    expect(meterBadge?.title).toContain("Bridge");
  });
});
