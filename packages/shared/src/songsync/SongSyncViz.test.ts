import { beforeEach, describe, expect, it, vi } from "vitest";
import { SongSyncViz, SONG_SYNC_TRACK_COLORS } from "./SongSyncViz";

function createMockCtx() {
  return {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    arc: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    setLineDash: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    lineWidth: 0,
    fillStyle: "",
    strokeStyle: "",
    font: "",
    textAlign: "",
    textBaseline: "",
  } as unknown as CanvasRenderingContext2D;
}

function createMockCanvas(ctx: CanvasRenderingContext2D) {
  return {
    style: {},
    width: 0,
    height: 0,
    getContext: vi.fn(() => ctx),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 300 }),
    setPointerCapture: vi.fn(),
    releasePointerCapture: vi.fn(),
    remove: vi.fn(),
  } as unknown as HTMLCanvasElement;
}

describe("SongSyncViz", () => {
  beforeEach(() => {
    const ctx = createMockCtx();
    (globalThis as any).window = { devicePixelRatio: 1 };
    (globalThis as any).document = {
      documentElement: {},
      createElement: () => createMockCanvas(ctx),
    };
  });

  it("scales lane widths proportionally to track durations and supports click-to-seek", () => {
    const container = {
      append: vi.fn(),
      getBoundingClientRect: () => ({ width: 600, height: 300 }),
    } as unknown as HTMLElement;
    const viz = new SongSyncViz(container);
    viz.setVisible(true);

    const makeBeats = (count: number) =>
      Array.from({ length: count }, (_, which) => ({
        which,
        start: which,
        duration: 1,
        prev: null,
        next: null,
        overlappingSegments: [],
        neighbors: [],
        allNeighbors: [],
        color: "#88f",
      }));

    viz.setData(
      [
        {
          trackIndex: 0,
          title: "JP Full",
          duration: 4,
          tempo: 170,
          beats: makeBeats(4),
          color: SONG_SYNC_TRACK_COLORS[0],
          isMaster: true,
          muted: false,
          solo: false,
        },
        {
          trackIndex: 1,
          title: "EN Short",
          duration: 2,
          tempo: 170,
          beats: makeBeats(2),
          color: SONG_SYNC_TRACK_COLORS[1],
          isMaster: false,
          muted: false,
          solo: false,
        },
      ],
      0,
      [
        [0, 1, 2, 3],
        [0, 1, null, null],
      ],
    );

    const inner = viz as unknown as {
      laneLayouts: Array<{ startX: number; endX: number; y: number; beatX: number[] }>;
      handleClick: (event: MouseEvent) => void;
    };
    const longSpan = inner.laneLayouts[0].endX - inner.laneLayouts[0].startX;
    const shortSpan = inner.laneLayouts[1].endX - inner.laneLayouts[1].startX;
    expect(shortSpan / longSpan).toBeCloseTo(0.5, 2);

    const onSelect = vi.fn();
    viz.setOnSelect(onSelect);
    inner.handleClick({
      clientX: inner.laneLayouts[1].beatX[1],
      clientY: inner.laneLayouts[1].y,
    } as MouseEvent);
    expect(onSelect).toHaveBeenCalledWith(1, 1);

    viz.update({
      masterBeatIndex: 2,
      beatIndicesByTrack: [2, null],
    });
    viz.destroy();
  });

  it("renders all 5 Song Sync visualization modes including Multi-Highway, Sync Rings, DTW Warp, and Energy Horizons", () => {
    const rafCallbacks: Array<() => void> = [];
    (globalThis as any).window = {
      devicePixelRatio: 1,
      matchMedia: vi.fn(() => ({ matches: false })),
      requestAnimationFrame: vi.fn((cb: () => void) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      }),
      cancelAnimationFrame: vi.fn(),
    };
    const container = {
      append: vi.fn(),
      getBoundingClientRect: () => ({ width: 600, height: 300 }),
    } as unknown as HTMLElement;
    const viz = new SongSyncViz(container);
    viz.setVisible(true);
    expect(viz.getVizCount()).toBe(5);

    const makeRichBeats = (count: number, offset = 0) =>
      Array.from({ length: count }, (_, which) => ({
        which,
        start: which + offset,
        duration: 1,
        prev: null,
        next: null,
        overlappingSegments: [
          {
            which,
            start: which + offset,
            duration: 1,
            confidence: 1,
            loudness_start: -14 + (which % 3) * 3,
            loudness_max: -6 + (which % 2) * 2,
            loudness_max_time: 0.2,
            pitches: Array.from({ length: 12 }, (_, p) => (p === which % 12 ? 1 : 0.1)),
            timbre: new Array(12).fill(0),
            prev: null,
            next: null,
          },
        ],
        neighbors: [],
        allNeighbors: [],
        color: "#88f",
      }));

    viz.setData(
      [
        {
          trackIndex: 0,
          title: "Track One Full Name Uncut",
          duration: 6,
          tempo: 140,
          beats: makeRichBeats(6),
          color: SONG_SYNC_TRACK_COLORS[0],
          isMaster: true,
          muted: false,
          solo: false,
        },
        {
          trackIndex: 1,
          title: "Track Two Cover Version Uncut",
          duration: 5,
          tempo: 140,
          beats: makeRichBeats(5, 0.2),
          color: SONG_SYNC_TRACK_COLORS[1],
          isMaster: false,
          muted: false,
          solo: false,
        },
        {
          trackIndex: 2,
          title: "Track Three Instrumental Uncut",
          duration: 5,
          tempo: 140,
          beats: makeRichBeats(5),
          color: SONG_SYNC_TRACK_COLORS[2],
          isMaster: false,
          muted: true,
          solo: false,
        },
      ],
      0,
      [
        [0, 1, 2, 3, 4, 5],
        [0, 1, null, 2, 3, 4],
        [0, 1, 2, 3, 4, null],
      ],
    );
    viz.update({ masterBeatIndex: 1, beatIndicesByTrack: [1, 1, 1] });

    const onSelect = vi.fn();
    viz.setOnSelect(onSelect);
    const inner = viz as unknown as { handleClick: (event: MouseEvent) => void };

    for (const modeIdx of [1, 2, 3, 4]) {
      viz.setActiveVizIndex(modeIdx);
      expect(viz.getActiveVizIndex()).toBe(modeIdx);
      inner.handleClick({ clientX: 300, clientY: 160 } as MouseEvent);
    }
    expect(onSelect).toHaveBeenCalledTimes(4);

    // Multi-Highway schedules smooth RAF motion when playing and cancels on destroy.
    viz.setActiveVizIndex(1);
    viz.setPlaybackMotion({
      playing: true,
      masterBeatIndex: 1,
      beatDurationSec: 0.5,
      anchoredAtMs: 0,
    });
    expect(rafCallbacks.length).toBeGreaterThan(0);

    viz.destroy();
    expect((globalThis as any).window.cancelAnimationFrame).toHaveBeenCalled();
  });

  it("supports 2D wheel zoom, drag panning, viewport locking, and resetViewport", () => {
    const container = {
      append: vi.fn(),
      getBoundingClientRect: () => ({ width: 600, height: 300 }),
    } as unknown as HTMLElement;
    const viz = new SongSyncViz(container);
    viz.setVisible(true);

    const makeBeats = (count: number) =>
      Array.from({ length: count }, (_, which) => ({
        which,
        start: which,
        duration: 1,
        prev: null,
        next: null,
        overlappingSegments: [],
        neighbors: [],
        allNeighbors: [],
        color: "#88f",
      }));

    viz.setData(
      [
        {
          trackIndex: 0,
          title: "Song A",
          duration: 4,
          beats: makeBeats(4),
          color: SONG_SYNC_TRACK_COLORS[0],
          isMaster: true,
          muted: false,
          solo: false,
        },
        {
          trackIndex: 1,
          title: "Song B",
          duration: 4,
          beats: makeBeats(4),
          color: SONG_SYNC_TRACK_COLORS[1],
          isMaster: false,
          muted: false,
          solo: false,
        },
      ],
      0,
      [
        [0, 1, 2, 3],
        [0, 1, 2, 3],
      ],
    );

    const dirtyEvents: boolean[] = [];
    viz.setOnViewportChange((dirty) => dirtyEvents.push(dirty));
    const onSelect = vi.fn();
    viz.setOnSelect(onSelect);

    const inner = viz as unknown as {
      viewZoom: number;
      viewPanX: number;
      viewPanY: number;
      handleWheel: (event: WheelEvent) => void;
      handlePointerDown: (event: PointerEvent) => void;
      handlePointerMove: (event: PointerEvent) => void;
      handlePointerUp: (event: PointerEvent) => void;
      handleClick: (event: MouseEvent) => void;
    };

    inner.handleWheel({
      deltaY: -120,
      clientX: 300,
      clientY: 150,
      preventDefault: vi.fn(),
    } as unknown as WheelEvent);
    expect(inner.viewZoom).toBeGreaterThan(1);
    expect(dirtyEvents).toEqual([true]);

    // Drag pan (>5px threshold) pans viewport and suppresses click.
    inner.handlePointerDown({ pointerId: 1, button: 0, clientX: 200, clientY: 100 } as PointerEvent);
    inner.handlePointerMove({ pointerId: 1, clientX: 240, clientY: 120 } as PointerEvent);
    inner.handlePointerUp({ pointerId: 1 } as PointerEvent);
    inner.handleClick({ clientX: 240, clientY: 120 } as MouseEvent);
    expect(onSelect).not.toHaveBeenCalled();

    // Reset restores identity zoom/pan and clears dirty state.
    viz.resetViewport();
    expect(inner.viewZoom).toBe(1);
    expect(inner.viewPanX).toBe(0);
    expect(inner.viewPanY).toBe(0);
    expect(dirtyEvents[dirtyEvents.length - 1]).toBe(false);

    // Locking 2D viewport blocks wheel zoom and drag pan.
    viz.setLock2DViewport(true);
    inner.handleWheel({
      deltaY: -120,
      clientX: 300,
      clientY: 150,
      preventDefault: vi.fn(),
    } as unknown as WheelEvent);
    expect(inner.viewZoom).toBe(1);

    viz.destroy();
  });
});
