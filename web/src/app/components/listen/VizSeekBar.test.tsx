import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { VISUALIZATION_LABELS } from "../../constants";
import { useAppStore } from "../../store";
import { VizSeekBar } from "./VizSeekBar";

const h = vi.hoisted(() => ({
  handleBeatSelect: vi.fn(),
}));

vi.mock("../../playback-ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../playback-ui")>()),
  handleBeatSelect: h.handleBeatSelect,
}));

function makeBeats(count: number) {
  const secA = { start: 0, duration: count / 2 } as any;
  const secB = { start: count / 2, duration: count / 2 } as any;
  return Array.from({ length: count }, (_, which) => ({
    which,
    start: which * 0.5,
    duration: 0.5,
    prev: null,
    next: null,
    parent: { parent: which < count / 2 ? secA : secB },
    overlappingSegments: [],
    neighbors: [],
    allNeighbors: [],
  }));
}

describe("VizSeekBar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    act(() => {
      useAppStore.setState({
        playMode: "jukebox",
        activeVizIndex: VISUALIZATION_LABELS.indexOf("Soundscape"),
        multiTrackEnabled: false,
        trackDurationSec: 16,
        lastBeatIndex: 0,
        jukeboxCurrentSeconds: 0,
        vizData: {
          beats: makeBeats(32),
          beatVisits: Array(32).fill(0),
          beatColors: Array(32).fill("#4ac7ff"),
          edges: [],
          lastBranchPoint: 24,
          anchorEdgeId: null,
          userAnchorEdgeId: null,
        } as any,
      });
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("renders for non-linear visualizations and hides for linear, multi-track, or non-jukebox modes", () => {
    const { container } = render(<VizSeekBar />);
    expect(container.querySelector("#viz-seek-bar")).not.toBeNull();
    expect(container.querySelectorAll(".viz-seek-section")).toHaveLength(2);
    expect(container.querySelector("#viz-seek-branch-point")).not.toBeNull();
    expect(container.querySelector("#viz-seek-total")?.textContent).toBe("0:16");

    for (const label of ["Orrery", "Highway", "River"] as const) {
      act(() => {
        useAppStore.setState({ activeVizIndex: VISUALIZATION_LABELS.indexOf(label) });
      });
      expect(container.querySelector("#viz-seek-bar")).not.toBeNull();
    }

    for (const label of ["Classic", "Arc", "Metro"] as const) {
      act(() => {
        useAppStore.setState({ activeVizIndex: VISUALIZATION_LABELS.indexOf(label) });
      });
      expect(container.querySelector("#viz-seek-bar")).toBeNull();
    }

    act(() => {
      useAppStore.setState({
        activeVizIndex: VISUALIZATION_LABELS.indexOf("Soundscape"),
        multiTrackEnabled: true,
      });
    });
    expect(container.querySelector("#viz-seek-bar")).toBeNull();

    act(() => {
      useAppStore.setState({
        multiTrackEnabled: false,
        playMode: "autocanonizer",
      });
    });
    expect(container.querySelector("#viz-seek-bar")).toBeNull();
  });

  it("updates fill, thumb, timestamp, and aria-valuenow via transient store updates", () => {
    render(<VizSeekBar />);
    act(() => {
      useAppStore.setState({
        lastBeatIndex: 15,
        jukeboxCurrentSeconds: 7.5,
      });
    });

    const fill = document.getElementById("viz-seek-fill")!;
    const thumb = document.getElementById("viz-seek-thumb")!;
    const current = document.getElementById("viz-seek-current")!;
    const slider = document.getElementById("viz-seek-slider")!;

    const expectedPct = `${((15 / 31) * 100).toFixed(3)}%`;
    expect(fill.style.width).toBe(expectedPct);
    expect(thumb.style.left).toBe(expectedPct);
    expect(current.textContent).toBe("0:07");
    expect(slider.getAttribute("aria-valuenow")).toBe("16");
  });

  it("seeks on click and pointer drag scrub without double-firing on trailing click", () => {
    render(<VizSeekBar />);
    const slider = document.getElementById("viz-seek-slider")!;
    vi.spyOn(slider, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 200,
      height: 20,
      right: 200,
      bottom: 20,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // Direct click at 50% -> beat ~16 (Math.round(0.5 * 31) = 16).
    fireEvent.click(slider, { clientX: 100 });
    expect(h.handleBeatSelect).toHaveBeenCalledTimes(1);
    expect(h.handleBeatSelect).toHaveBeenCalledWith(16);

    h.handleBeatSelect.mockClear();

    // Pointer drag scrub shows preview tooltip and commits once on pointerUp.
    const dispatchPointer = (type: string, clientX: number) => {
      const ev = new MouseEvent(type, { bubbles: true, clientX, button: 0 });
      Object.defineProperty(ev, "pointerId", { value: 1 });
      Object.defineProperty(ev, "pointerType", { value: "mouse" });
      act(() => {
        slider.dispatchEvent(ev);
      });
    };
    dispatchPointer("pointerdown", 50);
    dispatchPointer("pointermove", 150);
    const tip = document.getElementById("viz-seek-tooltip")!;
    expect(tip.classList.contains("is-visible")).toBe(true);
    expect(tip.textContent).toContain("#24");

    dispatchPointer("pointerup", 150);
    fireEvent.click(slider, { clientX: 150 });
    expect(tip.classList.contains("is-visible")).toBe(false);
    expect(h.handleBeatSelect).toHaveBeenCalledTimes(1);
    expect(h.handleBeatSelect).toHaveBeenCalledWith(23);
  });

  it("supports keyboard navigation and stops propagation from global hotkeys", () => {
    const parentKeyDown = vi.fn();
    render(
      <div onKeyDown={parentKeyDown}>
        <VizSeekBar />
      </div>,
    );
    const slider = document.getElementById("viz-seek-slider")!;

    act(() => {
      useAppStore.setState({ lastBeatIndex: 4 });
    });

    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(h.handleBeatSelect).toHaveBeenLastCalledWith(5);
    expect(parentKeyDown).not.toHaveBeenCalled();

    fireEvent.keyDown(slider, { key: "ArrowRight", shiftKey: true });
    expect(h.handleBeatSelect).toHaveBeenLastCalledWith(12);

    fireEvent.keyDown(slider, { key: "End" });
    expect(h.handleBeatSelect).toHaveBeenLastCalledWith(31);

    fireEvent.keyDown(slider, { key: "Home" });
    expect(h.handleBeatSelect).toHaveBeenLastCalledWith(0);
    expect(parentKeyDown).not.toHaveBeenCalled();
  });
});
