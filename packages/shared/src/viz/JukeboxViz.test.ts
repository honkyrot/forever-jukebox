import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_FOLLOW_2D_ZOOM,
  DEFAULT_THREE_D_CAMERA_ZOOM,
  JukeboxViz,
  clampFollow2DZoom,
  clampThreeDCameraZoom,
  persistVisualPreferences,
  readStoredVisualPreferences,
} from "./JukeboxViz";
import {
  MAX_EDGES_BASE,
  MULTI_TRACK_VISUALIZATION_LABELS,
  NON_LINEAR_VISUALIZATIONS,
  THREE_D_VISUALIZATIONS,
  VISUALIZATION_LABELS,
  getMultiTrackVisualizationDescription,
  getMultiTrackVisualizationDimension,
  getVisualizationDescription,
  getVisualizationDimension,
  isNonLinearVisualization,
  isThreeDMultiTrackVisualization,
  isThreeDVisualization,
  multiTrackVisualizationSeparatesPairedEdges,
  visualizationSeparatesPairedEdges,
} from "../constants/visualization";
import {
  buildWaveformDeckTimeline,
  computeConstellationData,
  computeFollowTarget3D,
  computeHighwayLayout,
  computeHorizonProfile,
  computeMatrixSimilarityGrid,
  computeMetroLayout,
  computeMultiBandHighwayDecks,
  computeRiverLayout,
  computeSoundscapeProjection,
  computeTapestryLayout,
  computeViz3DGeometry,
  createConstellationPositioner,
  createGlobePositioner,
  createHelixPositioner,
  createHighwayPositioner,
  createHorizonControlPointResolver,
  createHorizonPositioner,
  createMatrixPositioner,
  createMetroControlPointResolver,
  createMetroPositioner,
  createOrreryControlPointResolver,
  createOrreryPositioner,
  createRidgeControlPointResolver,
  createRidgePositioner,
  createRingsPositioner,
  createRiverPositioner,
  createRosePositioner,
  createSoundscapePositioner,
  createTapestryControlPointResolver,
  createTapestryPositioner,
  createTorusPositioner,
  createWaveformControlPointResolver,
  createWaveformPositioner,
  getConstellationBounds,
  getDefaultCamera3D,
  getHighwayBounds,
  getHorizonBounds,
  getMatrixBounds,
  getWaveformBounds,
  projectHighwayNote,
  projectBandHighwayNote,
  projectPoint3D,
  resolveBandDeckFocusBeat,
  resolveTrackBeatWindow,
  resolveWaveformDeckTimeAtOffset,
} from "./extraLayouts";
import { computeBeatPitchColor } from "../engine/beatColors";

function createMockCtx() {
  return {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    lineWidth: 0,
    fillStyle: "",
    strokeStyle: "",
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
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 200 }),
    remove: vi.fn(),
  } as unknown as HTMLCanvasElement;
}

function setMockDocument() {
  const ctx = createMockCtx();
  const canvases: HTMLCanvasElement[] = [];
  (globalThis as any).window = {
    devicePixelRatio: 1,
    setTimeout: (cb: () => void, ms: number) => setTimeout(cb, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  };
  (globalThis as any).document = {
    documentElement: {},
    createElement: (tag: string) => {
      if (tag === "canvas") {
        const canvas = createMockCanvas(ctx);
        canvases.push(canvas);
        return canvas;
      }
      return {};
    },
  } as Document;
  (globalThis as any).getComputedStyle = () => ({
    getPropertyValue: () => "",
  });
  return canvases;
}

function createContainer() {
  return {
    append: vi.fn(),
    getBoundingClientRect: () => ({ width: 300, height: 300 }),
  } as unknown as HTMLElement;
}

describe("JukeboxViz", () => {
  let canvases: HTMLCanvasElement[];

  beforeEach(() => {
    canvases = setMockDocument();
  });

  it("tracks available visualization layouts but mounts one active viz", () => {
    const container = createContainer();
    const viz = new JukeboxViz(container);
    expect(viz.getCount()).toBe(VISUALIZATION_LABELS.length);
    expect(canvases.length).toBe(2);
  });

  it("toggles visibility on the active visualization canvases", () => {
    const container = createContainer();
    const viz = new JukeboxViz(container);
    viz.setVisible(false);
    const inner = viz as unknown as { activeViz: any };
    const first = inner.activeViz;
    const baseCanvas = first.baseCanvas as HTMLCanvasElement;
    const overlayCanvas = first.overlayCanvas as HTMLCanvasElement;
    expect(baseCanvas.style.display).toBe("none");
    expect(overlayCanvas.style.display).toBe("none");
  });

  it("creates a classic positioner", () => {
    const positioner = JukeboxViz.createClassicPositioner();
    const points = positioner(
      {
        beats: [
          { which: 0, start: 0, duration: 1 },
          { which: 1, start: 1, duration: 1 },
          { which: 2, start: 2, duration: 1 },
          { which: 3, start: 3, duration: 1 },
        ],
        edges: [],
      } as any,
      100,
      100
    );
    expect(points.length).toBe(4);
  });

  describe("beat tiles", () => {
    const CLASSIC_INDEX = 1;

    function mountClassic(beatVisits: number[]) {
      const viz = new JukeboxViz(createContainer());
      viz.setActiveIndex(CLASSIC_INDEX);
      viz.setData({
        beats: beatVisits.map((_, which) => ({
          which,
          start: which,
          duration: 1,
          neighbors: [],
        })),
        beatVisits,
        beatColors: beatVisits.map(() => "#123456"),
        edges: [],
      } as any);
      const ctx = canvases[0].getContext("2d") as unknown as {
        stroke: ReturnType<typeof vi.fn>;
        clearRect: ReturnType<typeof vi.fn>;
      };
      ctx.stroke.mockClear();
      ctx.clearRect.mockClear();
      return { viz, ctx };
    }

    it("draws unplayed beats as fixed dots instead of beat dots", () => {
      const { ctx } = mountClassic(new Array<number>(1024).fill(0));
      const mock = ctx as unknown as {
        arc: ReturnType<typeof vi.fn>;
        moveTo: ReturnType<typeof vi.fn>;
        lineTo: ReturnType<typeof vi.fn>;
        lineWidth: number;
      };
      expect(mock.arc).not.toHaveBeenCalled();
      const [startX, startY] = mock.moveTo.mock.calls.at(-1) as [number, number];
      const [endX, endY] = mock.lineTo.mock.calls.at(-1) as [number, number];
      const cap = mock.lineWidth / 2;
      expect(Math.hypot(startX - 150, startY - 150) - cap).toBeCloseTo(118);
      expect(Math.hypot(endX - 150, endY - 150) + cap).toBeCloseTo(122);
    });

    it("keeps unplayed tiles drawable and centered when wider than a dot", () => {
      const { ctx } = mountClassic(new Array<number>(64).fill(0));
      const mock = ctx as unknown as {
        moveTo: ReturnType<typeof vi.fn>;
        lineTo: ReturnType<typeof vi.fn>;
      };
      const [startX, startY] = mock.moveTo.mock.calls.at(-1) as [number, number];
      const [endX, endY] = mock.lineTo.mock.calls.at(-1) as [number, number];
      expect(Math.hypot(startX - 150, startY - 150)).toBeCloseTo(120);
      expect(Math.hypot(endX - startX, endY - startY)).toBeGreaterThan(0);
    });

    it("caps tile width on very short tracks", () => {
      const { ctx } = mountClassic(new Array<number>(10).fill(0));
      const { lineWidth } = ctx as unknown as { lineWidth: number };
      expect(lineWidth).toBeCloseTo(9);
    });

    it("throws when the tile canvas has no context", () => {
      const viz = new JukeboxViz(createContainer());
      const createElement = document.createElement.bind(document);
      let created = 0;
      (document as any).createElement = (tag: string) => {
        const element = createElement(tag) as HTMLCanvasElement;
        created += 1;
        if (created === 3) {
          element.getContext = vi.fn(() => null) as any;
        }
        return element;
      };
      expect(() => viz.setActiveIndex(CLASSIC_INDEX)).toThrow("Canvas not supported");
    });

    it("adds a tile canvas only to the classic layout", () => {
      const viz = new JukeboxViz(createContainer());
      expect(canvases.length).toBe(2);
      viz.setActiveIndex(CLASSIC_INDEX);
      expect(canvases.length).toBe(5);
    });

    it("repaints only the changed tile while the scale is unchanged", () => {
      const beatVisits = [2, 0, 0, 0];
      const { viz, ctx } = mountClassic(beatVisits);
      beatVisits[1] = 1;
      viz.update(1, false, null);
      // The changed tile, then the overlay's current tile.
      expect(ctx.stroke).toHaveBeenCalledTimes(2);
      // The overlay clear only.
      expect(ctx.clearRect).toHaveBeenCalledTimes(1);
    });

    it("repaints every tile when the scale halves", () => {
      const beatVisits = [8, 1, 0, 0];
      const { viz, ctx } = mountClassic(beatVisits);
      beatVisits[0] = 9;
      viz.update(0, false, null);
      // All four tiles, then the overlay's current tile.
      expect(ctx.stroke).toHaveBeenCalledTimes(5);
      expect(ctx.clearRect).toHaveBeenCalledTimes(2);
    });

    it("grows tiles per play and halves them at the threshold", () => {
      const beatVisits = [8, 2, 0, 0];
      const { viz } = mountClassic(beatVisits);
      const active = (viz as any).activeViz;
      const levels = () => [active.tileLevel(0), active.tileLevel(1)];

      expect(levels()).toEqual([1, 6 / 12]);

      beatVisits[0] = 9;
      viz.update(0, false, null);
      expect(levels()).toEqual([6.5 / 12, 3 / 12]);

      beatVisits[0] = 20;
      viz.update(0, false, null);
      expect(levels()).toEqual([1, 3 / 12]);

      beatVisits[0] = 21;
      viz.update(0, false, null);
      expect(levels()).toEqual([6.25 / 12, 1.5 / 12]);

      beatVisits.fill(0);
      viz.reset();
      expect(levels()).toEqual([0, 0]);
    });

    it("colors tiles by beat, and keeps markers in the theme color", () => {
      const beatVisits = [8, 0];
      const viz = new JukeboxViz(createContainer());
      viz.setActiveIndex(CLASSIC_INDEX);
      const ctx = canvases[0].getContext("2d") as unknown as {
        stroke: ReturnType<typeof vi.fn>;
        strokeStyle: string;
      };
      const styles: string[] = [];
      ctx.stroke.mockImplementation(() => {
        styles.push(ctx.strokeStyle);
      });
      viz.setData({
        beats: beatVisits.map((_, which) => ({ which, start: which, duration: 1 })),
        beatVisits,
        beatColors: ["#112233", "#445566"],
        edges: [],
      } as any);
      expect(styles.slice(0, 2)).toEqual(["#112233", "#445566"]);

      viz.update(0, true, null);
      expect(styles.at(-1)).toBe("#ffd46a");
    });

    it("skips drawing when nothing changed", () => {
      const beatVisits = [1, 0, 0, 0];
      const { viz, ctx } = mountClassic(beatVisits);
      viz.update(0, false, null);
      ctx.stroke.mockClear();
      ctx.clearRect.mockClear();
      viz.update(0, false, null);
      expect(ctx.stroke).not.toHaveBeenCalled();
      expect(ctx.clearRect).not.toHaveBeenCalled();
    });

    it("clears tiles on reset", () => {
      const beatVisits = [3, 1, 0, 0];
      const { viz, ctx } = mountClassic(beatVisits);
      beatVisits.fill(0);
      viz.reset();
      // Erases the two played tiles and paints them back as dots.
      expect(ctx.stroke).toHaveBeenCalledTimes(4);
    });

    it("marks the current beat with a tile instead of the cursor dot", () => {
      const { viz, ctx } = mountClassic([1, 0, 0, 0]);
      const arc = (ctx as unknown as { arc: ReturnType<typeof vi.fn> }).arc;
      arc.mockClear();
      viz.update(0, true, null);
      expect(arc).not.toHaveBeenCalled();
      expect(ctx.stroke).toHaveBeenCalledTimes(1);
    });

    it("draws tiles with round caps from the beat dot to their height", () => {
      const beatVisits = new Array<number>(256).fill(0);
      beatVisits[0] = 1;
      const { viz, ctx } = mountClassic(beatVisits);
      const mock = ctx as unknown as {
        moveTo: ReturnType<typeof vi.fn>;
        lineTo: ReturnType<typeof vi.fn>;
        lineCap: string;
        lineWidth: number;
      };
      let strokeCap = "";
      ctx.stroke.mockImplementation(() => {
        strokeCap = mock.lineCap;
      });
      viz.update(0, true, null);
      expect(strokeCap).toBe("round");
      expect(mock.lineCap).toBe("butt");
      const [x, y] = mock.lineTo.mock.calls.at(-1) as [number, number];
      expect(Math.hypot(x - 150, y - 150)).toBeLessThan(150);
      // The inner cap reaches the far side of the 2px beat dot on the 120 ring.
      const [startX, startY] = mock.moveTo.mock.calls.at(-1) as [number, number];
      const innerTip = Math.hypot(startX - 150, startY - 150) - mock.lineWidth / 2;
      expect(innerTip).toBeCloseTo(118);
    });

    describe("markers", () => {
      function mountMarkers(firstBeatVisits: number) {
        const beatVisits = new Array<number>(64).fill(0);
        beatVisits[0] = firstBeatVisits;
        const { viz, ctx } = mountClassic(beatVisits);
        const lineTo = (ctx as unknown as { lineTo: ReturnType<typeof vi.fn> }).lineTo;
        const markerEnd = () => {
          const [x, y] = lineTo.mock.calls.at(-1) as [number, number];
          return Math.hypot(x - 150, y - 150);
        };
        return { viz, markerEnd };
      }

      it("draws current and hovered markers at a fixed length", () => {
        const { viz, markerEnd } = mountMarkers(2);
        viz.update(0, true, null);
        const played = markerEnd();
        viz.update(2, true, null);
        const unplayed = markerEnd();
        viz.update(-1, false, null);
        (viz as any).activeViz.handlePointerMove({
          pointerType: "mouse",
          clientX: 290,
          clientY: 150,
        });
        const hovered = markerEnd();

        expect(played).toBeGreaterThan(140);
        expect(played).toBeLessThan(150);
        expect(unplayed).toBeCloseTo(played);
        expect(hovered).toBeCloseTo(played);
      });

      it("lets a played tile reach the marker's length but not pass it", () => {
        const { viz, ctx } = mountClassic(new Array<number>(64).fill(8));
        const lineTo = (ctx as unknown as { lineTo: ReturnType<typeof vi.fn> }).lineTo;
        const end = () => {
          const [x, y] = lineTo.mock.calls.at(-1) as [number, number];
          return Math.hypot(x - 150, y - 150);
        };
        const fullTile = end();
        viz.update(0, true, null);
        expect(end()).toBeCloseTo(fullTile);
      });
    });

    it("highlights the hovered beat's remaining branches and clears hover on new data", () => {
      const { viz } = mountClassic([1, 0, 0, 0]);
      const active = (viz as any).activeViz;
      const beats = active.data.beats;
      const kept = { src: beats[1], dest: beats[3], deleted: false };
      const deleted = { src: beats[1], dest: beats[2], deleted: true };
      beats[1].neighbors = [kept, deleted];
      const drawEdge = vi.spyOn(active, "drawEdge");

      active.handlePointerMove({ pointerType: "mouse", clientX: 290, clientY: 150 });

      expect(drawEdge).toHaveBeenCalledTimes(1);
      expect(drawEdge.mock.calls[0][1]).toBe(kept);

      viz.setData(active.data);
      expect(active.hoveredBeat).toBeNull();
      expect(active.overlayCanvas.style.cursor).toBe("");
    });

    it("selects the beat under a clicked tile, including unplayed ones", () => {
      const { viz } = mountClassic([1, 0, 0, 0]);
      const onSelect = vi.fn();
      viz.setOnSelect(onSelect);
      const active = (viz as any).activeViz;
      // Container is 300x300, so the band runs from the ring at 120 out to the edge.
      active.handleCanvasClick({ clientX: 290, clientY: 150 });
      expect(onSelect).toHaveBeenLastCalledWith(1);
      active.handleCanvasClick({ clientX: 150, clientY: 10 });
      expect(onSelect).toHaveBeenLastCalledWith(0);
      onSelect.mockClear();
      active.handleCanvasClick({ clientX: 150, clientY: 150 });
      expect(onSelect).not.toHaveBeenCalled();
    });

    it("highlights the hovered tile for mouse pointers only", () => {
      const { viz, ctx } = mountClassic([1, 0, 0, 0]);
      const active = (viz as any).activeViz;
      const overlay = active.overlayCanvas as HTMLCanvasElement;
      active.handlePointerMove({ pointerType: "touch", clientX: 290, clientY: 150 });
      expect(ctx.stroke).not.toHaveBeenCalled();

      active.handlePointerMove({ pointerType: "mouse", clientX: 290, clientY: 150 });
      expect(ctx.stroke).toHaveBeenCalledTimes(1);
      expect(overlay.style.cursor).toBe("pointer");

      active.handlePointerMove({ pointerType: "mouse", clientX: 291, clientY: 150 });
      expect(ctx.stroke).toHaveBeenCalledTimes(1);

      active.handlePointerLeave();
      expect(overlay.style.cursor).toBe("");
      expect(active.hoveredBeat).toBeNull();
    });
  });

  describe("beat hover on layouts without tiles", () => {
    function mountLayout() {
      const viz = new JukeboxViz(createContainer(), {
        positioners: [
          () => [
            { x: 50, y: 50 },
            { x: 250, y: 50 },
            { x: 150, y: 250 },
          ],
        ],
      });
      const beats = [0, 1, 2].map((which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [] as unknown[],
      }));
      const kept = { src: beats[0], dest: beats[1], deleted: false };
      const deleted = { src: beats[0], dest: beats[2], deleted: true };
      beats[0].neighbors = [kept, deleted];
      const data = { beats, beatVisits: [0, 0, 0], beatColors: [], edges: [kept] };
      viz.setData(data as any);
      const active = (viz as any).activeViz;
      const ctx = canvases[0].getContext("2d") as unknown as {
        arc: ReturnType<typeof vi.fn>;
        fillStyle: string;
      };
      ctx.arc.mockClear();
      return { viz, active, ctx, kept, data };
    }

    it("shows a translucent cursor dot, branches and pointer on a nearby beat", () => {
      const { active, ctx, kept } = mountLayout();
      const drawEdge = vi.spyOn(active, "drawEdge");

      active.handlePointerMove({ pointerType: "mouse", clientX: 55, clientY: 53 });

      expect(ctx.arc).toHaveBeenCalledTimes(1);
      expect(ctx.arc.mock.calls[0].slice(0, 3)).toEqual([50, 50, 10]);
      expect(ctx.fillStyle).toBe("rgba(255, 212, 106, 0.6)");
      expect(drawEdge).toHaveBeenCalledTimes(1);
      expect(drawEdge.mock.calls[0][1]).toBe(kept);
      expect(active.overlayCanvas.style.cursor).toBe("pointer");
    });

    it("clears on resize, hiding and touch", () => {
      const { viz, active } = mountLayout();
      const hover = () =>
        active.handlePointerMove({ pointerType: "mouse", clientX: 50, clientY: 50 });

      hover();
      active.container.getBoundingClientRect = () => ({ width: 200, height: 200 });
      viz.resizeNow();
      expect(active.hoveredBeat).toBeNull();
      expect(active.overlayCanvas.style.cursor).toBe("");

      hover();
      viz.setVisible(false);
      expect(active.hoveredBeat).toBeNull();
      viz.setVisible(true);

      hover();
      active.handlePointerMove({ pointerType: "touch", clientX: 50, clientY: 50 });
      expect(active.hoveredBeat).toBeNull();
    });

    it("clears on moving away, leaving and new data", () => {
      const { viz, active, data } = mountLayout();
      const hover = () =>
        active.handlePointerMove({ pointerType: "mouse", clientX: 50, clientY: 50 });

      hover();
      expect(active.hoveredBeat).toBe(0);
      active.handlePointerMove({ pointerType: "mouse", clientX: 150, clientY: 150 });
      expect(active.hoveredBeat).toBeNull();
      expect(active.overlayCanvas.style.cursor).toBe("");

      hover();
      active.handlePointerLeave();
      expect(active.hoveredBeat).toBeNull();

      hover();
      viz.setData(data as any);
      expect(active.hoveredBeat).toBeNull();
    });

    it("ignores touch pointers", () => {
      const { active, ctx } = mountLayout();
      active.handlePointerMove({ pointerType: "touch", clientX: 50, clientY: 50 });
      expect(active.hoveredBeat).toBeNull();
      expect(ctx.arc).not.toHaveBeenCalled();
    });

    it("selects the hovered beat on click and otherwise falls through to edges", () => {
      const { viz, active, kept } = mountLayout();
      const onSelect = vi.fn();
      const onEdgeSelect = vi.fn();
      viz.setOnSelect(onSelect);
      viz.setOnEdgeSelect(onEdgeSelect);

      active.handleCanvasClick({ clientX: 55, clientY: 53 });
      expect(onSelect).toHaveBeenCalledWith(0);
      expect(onEdgeSelect).not.toHaveBeenCalled();

      onSelect.mockClear();
      active.handleCanvasClick({ clientX: 150, clientY: 52 });
      expect(onSelect).not.toHaveBeenCalled();
      expect(onEdgeSelect).toHaveBeenCalledWith(kept);
    });
  });

  describe("layout switching cost", () => {
    function mountWithEdge() {
      const viz = new JukeboxViz(createContainer());
      const beats = [0, 1].map((which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [] as unknown[],
      }));
      const edge = { src: beats[0], dest: beats[1], deleted: false, id: 1 };
      viz.setData({
        beats,
        beatVisits: [0, 0],
        beatColors: ["#111111", "#222222"],
        edges: [edge],
      } as any);
      const ctx = canvases[0].getContext("2d") as unknown as {
        stroke: ReturnType<typeof vi.fn>;
      };
      ctx.stroke.mockClear();
      return { viz, ctx };
    }

    it("draws the new layout's edges once across a full switch", () => {
      const { viz, ctx } = mountWithEdge();
      const GALAXY_INDEX = 2;
      const widthSets = () => canvases.slice(2).map((canvas) => canvas.width);

      viz.setActiveIndex(GALAXY_INDEX);
      viz.setVisible(true);
      viz.resizeNow();
      viz.setActiveIndex(GALAXY_INDEX);
      viz.setAnchorHighlightEnabled(false);

      expect(ctx.stroke).toHaveBeenCalledTimes(1);
      expect(widthSets()).toEqual([300, 300]);
    });

    function drawEdges(edgeCount: number) {
      const { viz, ctx } = mountWithEdge();
      const beats = Array.from({ length: 9 }, (_, which) => ({ which, start: which, duration: 1 }));
      const edges = Array.from({ length: edgeCount }, (_, i) => ({
        src: beats[i % 9],
        dest: beats[i % 9 === 8 ? 0 : 8],
        deleted: false,
        id: i,
      }));
      const mock = ctx as unknown as Record<string, ReturnType<typeof vi.fn>>;
      mock.lineTo.mockClear();
      mock.quadraticCurveTo.mockClear();
      viz.setData({ beats, beatVisits: beats.map(() => 0), beatColors: [], edges } as any);
      return {
        strokes: ctx.stroke.mock.calls.length,
        segments: mock.lineTo.mock.calls.length + mock.quadraticCurveTo.mock.calls.length,
      };
    }

    it("draws each edge once, in one stroke per source-beat layer", () => {
      expect(drawEdges(9)).toEqual({ strokes: 4, segments: 9 });
    });

    it("draws each sampled edge once above the edge cap", () => {
      expect(drawEdges(MAX_EDGES_BASE + 1)).toEqual({
        strokes: 4,
        segments: Math.ceil((MAX_EDGES_BASE + 1) / 2),
      });
    });

    it("releases the previous layout's canvas bitmaps", () => {
      const { viz } = mountWithEdge();
      const [firstBase, firstOverlay] = canvases;
      expect(firstBase.width).toBe(300);

      viz.setActiveIndex(1);

      expect(firstBase.width).toBe(0);
      expect(firstBase.height).toBe(0);
      expect(firstOverlay.width).toBe(0);
    });

    it("still redraws when the size really changes", () => {
      const { viz, ctx } = mountWithEdge();
      const active = (viz as any).activeViz;
      active.container.getBoundingClientRect = () => ({ width: 200, height: 200 });
      viz.resizeNow();
      expect(ctx.stroke).toHaveBeenCalledTimes(1);
      expect(canvases[0].width).toBe(200);
    });

    it("redraws when shown again after being hidden", () => {
      const { viz, ctx } = mountWithEdge();
      viz.setVisible(false);
      viz.setVisible(true);
      expect(ctx.stroke).toHaveBeenCalledTimes(1);
    });
  });

  it("tracks jump line updates", () => {
    const container = createContainer();
    const viz = new JukeboxViz(container);
    const inner = viz as unknown as {
      activeViz: {
        update: (index: number, jumped: boolean, prev: number | null) => void;
        jumpLine: { from: number; to: number; at: number } | null;
      } | null;
    };
    const data = {
      beats: [
        { which: 0, start: 0, duration: 1 },
        { which: 1, start: 1, duration: 1 },
      ],
      edges: [],
    };
    viz.setData(data as any);
    viz.update(1, true, 0);
    const jumpLine = inner.activeViz?.jumpLine;
    expect(jumpLine?.from).toBe(0);
    expect(jumpLine?.to).toBe(1);
  });

  it("stores selected edge", () => {
    const container = createContainer();
    const viz = new JukeboxViz(container);
    const edge = {
      src: { which: 0 },
      dest: { which: 1 },
      deleted: false,
    };
    viz.setSelectedEdge(edge as any);
    const inner = viz as unknown as { selectedEdge: unknown };
    expect(inner.selectedEdge).toBe(edge);
  });

  it("clears selected edge when clicking empty visualization space", () => {
    const container = createContainer();
    const viz = new JukeboxViz(container);
    const edge = {
      id: 7,
      src: { which: 0 },
      dest: { which: 1 },
      deleted: false,
    };
    viz.setData(
      {
        beats: [
          { which: 0, start: 0, duration: 1 },
          { which: 1, start: 1, duration: 1 },
        ],
        edges: [edge],
        lastBranchPoint: 0,
        anchorEdgeId: null,
      } as any
    );
    viz.setSelectedEdge(edge as any);
    const onEdgeSelect = vi.fn();
    viz.setOnEdgeSelect(onEdgeSelect);
    const active = (viz as any).activeViz;

    active.handleCanvasClick({
      clientX: -100,
      clientY: -100,
    } as MouseEvent);

    expect(onEdgeSelect).toHaveBeenCalledWith(null);
  });

  it("draws user-selected anchor highlight even when anchor highlighting is disabled", () => {
    const container = createContainer();
    const viz = new JukeboxViz(container);
    const edge = {
      id: 7,
      src: { which: 0 },
      dest: { which: 1 },
      deleted: false,
    };
    viz.setData(
      {
        beats: [
          { which: 0, start: 0, duration: 1 },
          { which: 1, start: 1, duration: 1 },
        ],
        edges: [edge],
        lastBranchPoint: 0,
        anchorEdgeId: 7,
        userAnchorEdgeId: 7,
      } as any
    );
    const active = (viz as any).activeViz;
    const drawEdge = vi.spyOn(active, "drawEdge");

    active.drawBase();

    expect(drawEdge).toHaveBeenCalledWith(
      expect.anything(),
      edge,
      "#ff2d2d",
      1.8,
    );
  });

  it("does not draw an anchor highlight for a deleted anchor edge", () => {
    const container = createContainer();
    const viz = new JukeboxViz(container);
    const edge = {
      id: 7,
      src: { which: 0 },
      dest: { which: 1 },
      deleted: true,
    };
    viz.setAnchorHighlightEnabled(true);
    viz.setData(
      {
        beats: [
          { which: 0, start: 0, duration: 1 },
          { which: 1, start: 1, duration: 1 },
        ],
        edges: [edge],
        lastBranchPoint: 0,
        anchorEdgeId: 7,
        userAnchorEdgeId: null,
      } as any
    );
    const active = (viz as any).activeViz;
    const drawEdge = vi.spyOn(active, "drawEdge");

    active.drawBase();

    expect(drawEdge).not.toHaveBeenCalled();
  });

  it("swaps visualization instances when active index changes", () => {
    const container = createContainer();
    const viz = new JukeboxViz(container);
    expect(canvases.length).toBe(2);
    const firstBase = canvases[0] as any;
    const firstOverlay = canvases[1] as any;

    viz.setActiveIndex(1);

    expect(firstBase.remove).toHaveBeenCalledTimes(1);
    expect(firstOverlay.remove).toHaveBeenCalledTimes(1);
    // Two from the first layout, plus base, overlay and tiles for classic.
    expect(canvases.length).toBe(5);
  });

  it("does not remount when active index is unchanged", () => {
    const container = createContainer();
    const viz = new JukeboxViz(container);
    const firstBase = canvases[0] as any;
    const firstOverlay = canvases[1] as any;

    viz.setActiveIndex(0);

    expect(firstBase.remove).not.toHaveBeenCalled();
    expect(firstOverlay.remove).not.toHaveBeenCalled();
    expect(canvases.length).toBe(2);
  });

  it("rehydrates stored state after switching visualizations", () => {
    const container = createContainer();
    const viz = new JukeboxViz(container);
    const edge = {
      id: 7,
      src: { which: 0 },
      dest: { which: 1 },
      deleted: false,
    };
    const data = {
      beats: [
        { which: 0, start: 0, duration: 1 },
        { which: 1, start: 1, duration: 1 },
      ],
      edges: [edge],
      lastBranchPoint: 0,
      anchorEdgeId: 7,
    };

    viz.setVisible(false);
    viz.setAnchorHighlightEnabled(true);
    viz.setSelectedEdge(edge as any);
    viz.setData(data as any);
    viz.update(1, true, 0);
    viz.setActiveIndex(1);

    const inner = viz as unknown as { activeViz: any };
    const active = inner.activeViz;
    expect(active).not.toBeNull();
    expect(active.data).toBe(data);
    expect(active.selectedEdge).toBe(edge);
    expect(active.currentIndex).toBe(1);
    expect(active.anchorHighlightEnabled).toBe(true);
    expect((active.baseCanvas as HTMLCanvasElement).style.display).toBe("none");
    expect((active.overlayCanvas as HTMLCanvasElement).style.display).toBe("none");
  });

  it("ignores invalid visualization indexes", () => {
    const container = createContainer();
    const viz = new JukeboxViz(container);

    viz.setActiveIndex(-1);
    viz.setActiveIndex(99);

    expect(canvases.length).toBe(2);
  });

  describe("custom anchor editing", () => {
    // Arc layout on a 300px canvas: beat i sits at x = 30 + 10 * i, y = 150.
    const beatX = (index: number) => 30 + 10 * index;

    function mountEditor() {
      const viz = new JukeboxViz(createContainer());
      viz.setData({
        beats: Array.from({ length: 25 }, (_, which) => ({
          which,
          start: which,
          duration: 1,
          neighbors: [],
          overlappingSegments: [],
        })),
        beatVisits: [],
        beatColors: [],
        edges: [],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);
      const onChange = vi.fn();
      const onCommit = vi.fn();
      viz.setOnAnchorEditChange(onChange);
      viz.setOnAnchorEditCommit(onCommit);
      viz.setAnchorEdit({ src: 20, dest: 5, active: "dest" });
      return { viz, active: (viz as any).activeViz, onChange, onCommit };
    }

    function pointer(x: number, pointerType = "mouse") {
      return { pointerId: 1, pointerType, clientX: x, clientY: 150, preventDefault: vi.fn() };
    }

    it("drags an end to the nearest beat and commits on release", () => {
      const { active, onChange, onCommit } = mountEditor();
      active.handlePointerDown(pointer(beatX(20)));
      active.handlePointerMove(pointer(beatX(22) + 3));
      active.handlePointerUp(pointer(beatX(22) + 3));
      expect(onChange).toHaveBeenLastCalledWith({ src: 22, dest: 5, active: "src" });
      expect(onCommit).toHaveBeenCalledWith({ src: 22, dest: 5, active: "src" });
    });

    it("stops a dragged end at the minimum gap", () => {
      const { active, onCommit } = mountEditor();
      active.handlePointerDown(pointer(beatX(20)));
      active.handlePointerMove(pointer(beatX(2)));
      active.handlePointerUp(pointer(beatX(2)));
      expect(onCommit).toHaveBeenCalledWith({ src: 9, dest: 5, active: "src" });
    });

    it("reverts the pair when the pointer is cancelled", () => {
      const { active, onChange, onCommit } = mountEditor();
      active.handlePointerDown(pointer(beatX(5), "touch"));
      active.handlePointerMove(pointer(beatX(0), "touch"));
      active.handlePointerCancel(pointer(beatX(0), "touch"));
      expect(onChange).toHaveBeenLastCalledWith({ src: 20, dest: 5, active: "dest" });
      expect(onCommit).not.toHaveBeenCalled();
    });

    it("ignores a press away from both handles", () => {
      const { active, onChange } = mountEditor();
      active.handlePointerDown(pointer(beatX(12)));
      expect(onChange).not.toHaveBeenCalled();
      expect(active.anchorDrag).toBeNull();
    });

    it("blocks page scroll only for a touch that starts on a handle", () => {
      const { active } = mountEditor();
      const onHandle = { touches: [{ clientX: beatX(20), clientY: 150 }], preventDefault: vi.fn() };
      const offHandle = { touches: [{ clientX: beatX(12), clientY: 150 }], preventDefault: vi.fn() };
      active.handleTouchStart(onHandle);
      active.handleTouchStart(offHandle);
      expect(onHandle.preventDefault).toHaveBeenCalled();
      expect(offHandle.preventDefault).not.toHaveBeenCalled();
    });

    it("ignores an echo of the pair it already shows", () => {
      const { viz, active } = mountEditor();
      const draw = vi.spyOn(active, "drawOverlay");
      viz.setAnchorEdit({ src: 20, dest: 5, active: "dest" });
      expect(draw).not.toHaveBeenCalled();
      viz.setAnchorEdit({ src: 21, dest: 5, active: "dest" });
      expect(draw).toHaveBeenCalledTimes(1);
    });

    it("suppresses click-to-seek while editing", () => {
      const { viz, active } = mountEditor();
      const onSelect = vi.fn();
      viz.setOnSelect(onSelect);
      active.handleCanvasClick({ clientX: beatX(12), clientY: 150 } as MouseEvent);
      expect(onSelect).not.toHaveBeenCalled();
    });

    it("reverts an unfinished drag on a layout switch and keeps editing", () => {
      const { viz, active, onChange } = mountEditor();
      active.handlePointerDown(pointer(beatX(20)));
      active.handlePointerMove(pointer(beatX(23)));
      viz.setActiveIndex(2);
      expect(onChange).toHaveBeenLastCalledWith({ src: 20, dest: 5, active: "dest" });
      expect((viz as any).activeViz.anchorEdit).toEqual({ src: 20, dest: 5, active: "dest" });
    });
  });

  describe("multi-track line visualization", () => {
    it("switches to stacked horizontal lanes for 2+ tracks and reverts for 1 track", () => {
      const viz = new JukeboxViz(createContainer(), { initialIndex: 1 });
      const beats = Array.from({ length: 6 }, (_, i) => {
        const trackIndex = i < 3 ? 0 : 1;
        return {
          which: i,
          trackIndex,
          localWhich: i % 3,
          trackBeatCount: 3,
          start: i,
          duration: 1,
          prev: null,
          next: null,
          overlappingSegments: [],
          neighbors: [],
          allNeighbors: [],
        };
      });
      viz.setData({
        beats: beats as any,
        beatVisits: new Array(6).fill(0),
        beatColors: new Array(6).fill("#fff"),
        edges: [],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
        putBackAnchorEdgeId: null,
        tracks: [
          {
            trackIndex: 0,
            title: "Song A",
            duration: 3,
            tempo: 120,
            tempoRatio: 1,
            startTimeOffset: 0,
            startBeatIndex: 0,
            beatCount: 3,
          },
          {
            trackIndex: 1,
            title: "Song B",
            duration: 3,
            tempo: 120,
            tempoRatio: 1,
            startTimeOffset: 3,
            startBeatIndex: 3,
            beatCount: 3,
          },
        ],
      });

      const positions = (viz as any).activeViz.positions as Array<{
        x: number;
        y: number;
      }>;
      expect((viz as any).multiTrackMode).toBe(true);
      expect(positions).toHaveLength(6);
      expect(positions[0].y).toBe(positions[1].y);
      expect(positions[3].y).toBe(positions[4].y);
      expect(positions[3].y).toBeGreaterThan(positions[0].y);
      expect(positions[1].x).toBeGreaterThan(positions[0].x);
      expect(positions[2].x).toBeGreaterThan(positions[1].x);

      viz.setData({
        beats: beats.slice(0, 3) as any,
        beatVisits: [0, 0, 0],
        beatColors: ["#fff", "#fff", "#fff"],
        edges: [],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
        putBackAnchorEdgeId: null,
      });
      expect((viz as any).multiTrackMode).toBe(false);
    });

    it("positions multi-track beats proportionally to track duration", () => {
      const container = {
        append: vi.fn(),
        getBoundingClientRect: () => ({ width: 600, height: 400 }),
      } as unknown as HTMLElement;
      const viz = new JukeboxViz(container);
      const beats = [
        // Track 0: 4s (0, 1, 2, 3)
        ...Array.from({ length: 4 }, (_, i) => ({
          which: i,
          localWhich: i,
          trackIndex: 0,
          trackBeatCount: 4,
          start: i,
          duration: 1,
          overlappingSegments: [],
          neighbors: [],
          allNeighbors: [],
          prev: null,
          next: null,
        })),
        // Track 1: 2s (startTimeOffset 4 -> local 0, 1)
        ...Array.from({ length: 2 }, (_, i) => ({
          which: 4 + i,
          localWhich: i,
          trackIndex: 1,
          trackBeatCount: 2,
          start: 4 + i,
          duration: 1,
          overlappingSegments: [],
          neighbors: [],
          allNeighbors: [],
          prev: null,
          next: null,
        })),
      ];
      viz.setData({
        beats: beats as any,
        beatVisits: beats.map(() => 0),
        beatColors: beats.map(() => "#fff"),
        edges: [],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
        putBackAnchorEdgeId: null,
        tracks: [
          {
            trackIndex: 0,
            title: "Long",
            duration: 4,
            tempo: 60,
            tempoRatio: 1,
            startTimeOffset: 0,
            startBeatIndex: 0,
            beatCount: 4,
          },
          {
            trackIndex: 1,
            title: "Short",
            duration: 2,
            tempo: 60,
            tempoRatio: 1,
            startTimeOffset: 4,
            startBeatIndex: 4,
            beatCount: 2,
          },
        ],
      });
      const positions = (viz as any).activeViz.positions as Array<{
        x: number;
        y: number;
      }>;
      const longSpan = positions[3].x - positions[0].x;
      const shortSpan = positions[5].x - positions[4].x;
      // Track 0 last beat starts at t=3/4, Track 1 last beat starts at t=1/4 -> ratio 1/3.
      expect(shortSpan / longSpan).toBeCloseTo(1 / 3, 2);
    });
  });

  describe("engine-based coloring", () => {
    const ENGINE_MODE_PREFS = {
      visualEffectMode: "3" as const,
      useSquareBeats: false,
      useAltSeekShape: false,
    };

    function createColorMockCtx() {
      const ctx = canvases[0].getContext("2d") as unknown as {
        stroke: ReturnType<typeof vi.fn>;
        fill: ReturnType<typeof vi.fn>;
        strokeStyle: string;
        fillStyle: string;
      };
      const strokes: string[] = [];
      const fills: string[] = [];
      ctx.stroke.mockImplementation(() => {
        strokes.push(ctx.strokeStyle);
      });
      ctx.fill.mockImplementation(() => {
        fills.push(ctx.fillStyle);
      });
      return { strokes, fills };
    }

    it("uses beatColors on edges, beat dots, and cursor in non-Classic layouts", () => {
      const viz = new JukeboxViz(createContainer());
      viz.setVisualPreferences(ENGINE_MODE_PREFS);
      const { strokes, fills } = createColorMockCtx();

      const beats = [0, 1].map((which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [],
      }));
      const edge = { src: beats[0], dest: beats[1], deleted: false, id: 1 };

      viz.setData({
        beats,
        beatVisits: [0, 0],
        beatColors: ["#112233", "#445566"],
        edges: [edge],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);

      expect(strokes).toEqual(["rgba(17, 34, 51, 0.6)"]);
      expect(fills).toEqual(["#112233", "#445566"]);

      fills.length = 0;
      viz.update(1, false, null);
      expect(fills).toEqual(["#445566"]);
    });

    it("uses beatColors for edges and tiles in Classic layout while keeping tile markers in theme highlight", () => {
      const viz = new JukeboxViz(createContainer(), { initialIndex: 1 });
      viz.setVisualPreferences(ENGINE_MODE_PREFS);
      const { strokes } = createColorMockCtx();

      const beats = [0, 1].map((which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [],
      }));
      const edge = { src: beats[0], dest: beats[1], deleted: false, id: 1 };

      viz.setData({
        beats,
        beatVisits: [1, 0],
        beatColors: ["#112233", "#445566"],
        edges: [edge],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);

      // Base edge stroke followed by the two Classic beat tiles.
      expect(strokes).toEqual(["rgba(17, 34, 51, 0.6)", "#112233", "#445566"]);

      strokes.length = 0;
      viz.update(0, true, null);
      expect(strokes).toEqual(["#ffd46a"]);
    });

    it("falls back to theme colors when beatColors is empty even if oseg timbre is present", () => {
      const viz = new JukeboxViz(createContainer());
      viz.setVisualPreferences(ENGINE_MODE_PREFS);
      const { strokes, fills } = createColorMockCtx();

      const beats = [0, 1].map((which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [],
        oseg: {
          timbre: [10, 20, 30, 40, 0, 0, 0, 0, 0, 0, 0, 0],
          loudness_max: -5,
        },
      }));
      const edge = { src: beats[0], dest: beats[1], deleted: false, id: 1 };

      viz.setData({
        beats,
        beatVisits: [0, 0],
        beatColors: [],
        edges: [edge],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);

      expect(strokes).toEqual(["rgba(74, 199, 255, 0.12)"]);
      expect(fills).toEqual([
        "rgba(255, 215, 130, 0.55)",
        "rgba(255, 215, 130, 0.55)",
      ]);

      fills.length = 0;
      viz.update(0, false, null);
      expect(fills).toEqual(["#ffd46a"]);
    });
  });

  describe("predicted jump lookahead", () => {
    function mountLookaheadViz() {
      const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
      let nextRafId = 1;
      const cancelAnimationFrame = vi.fn();
      (globalThis as any).window.requestAnimationFrame = vi.fn(
        (cb: FrameRequestCallback) => {
          const id = nextRafId;
          nextRafId += 1;
          rafCallbacks.push({ id, cb });
          return id;
        },
      );
      (globalThis as any).window.cancelAnimationFrame = cancelAnimationFrame;

      const viz = new JukeboxViz(createContainer());
      const beats = [0, 1, 2, 3].map((which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [],
      }));
      viz.setData({
        beats,
        beatVisits: [0, 0, 0, 0],
        beatColors: ["#111", "#222", "#333", "#444"],
        edges: [],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);

      const ctx = canvases[0].getContext("2d") as unknown as {
        stroke: ReturnType<typeof vi.fn>;
        arc: ReturnType<typeof vi.fn>;
        clearRect: ReturnType<typeof vi.fn>;
        lineWidth: number;
        createLinearGradient?: ReturnType<typeof vi.fn>;
        setLineDash?: ReturnType<typeof vi.fn>;
      };
      ctx.stroke.mockClear();
      ctx.arc.mockClear();
      ctx.clearRect.mockClear();
      return { viz, ctx, rafCallbacks, cancelAnimationFrame };
    }

    it("draws predicted jumps even when stopped and skips identical updates", () => {
      const { viz, ctx, rafCallbacks, cancelAnimationFrame } =
        mountLookaheadViz();
      const jumps = [
        { fromIndex: 0, toIndex: 2, edgeId: 10 },
        { fromIndex: 2, toIndex: 1, edgeId: 11 },
      ];

      viz.setPredictedJumps(jumps);
      expect(ctx.stroke).toHaveBeenCalledTimes(4);
      expect(ctx.arc).toHaveBeenCalledTimes(4);
      expect(rafCallbacks).toHaveLength(1);

      // Equal predictions do not clear/redraw or restart the animation loop.
      viz.setPredictedJumps(jumps.map((j) => ({ ...j })));
      expect(ctx.stroke).toHaveBeenCalledTimes(4);
      expect(rafCallbacks).toHaveLength(1);

      viz.setPredictedJumps([]);
      expect(cancelAnimationFrame).toHaveBeenCalledWith(1);
    });

    it("rehydrates predicted jumps on layout switches and cancels animation on hide/destroy", () => {
      const { viz, cancelAnimationFrame } = mountLookaheadViz();
      const jumps = [{ fromIndex: 0, toIndex: 3, edgeId: 7 }];

      viz.setPredictedJumps(jumps);
      viz.setActiveIndex(1);
      expect((viz as any).activeViz.predictedJumps).toEqual(jumps);

      viz.setVisible(false);
      expect(cancelAnimationFrame).toHaveBeenCalled();

      viz.setVisible(true);
      viz.destroy();
      expect(cancelAnimationFrame.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    it("assigns ROYGBIV hues per branch rank with uniform width and alpha across ranks", () => {
      const { viz, ctx } = mountLookaheadViz();
      const addColorStop = vi.fn();
      ctx.createLinearGradient = vi.fn(() => ({ addColorStop }) as any);
      ctx.setLineDash = vi.fn();
      const lineWidths: number[] = [];
      ctx.stroke.mockImplementation(() => {
        lineWidths.push(ctx.lineWidth);
      });

      viz.setPredictedJumps([
        { fromIndex: 0, toIndex: 2, edgeId: 5 },
        { fromIndex: 2, toIndex: 1, edgeId: 6 },
        { fromIndex: 1, toIndex: 3, edgeId: 7 },
      ]);

      expect(ctx.createLinearGradient).toHaveBeenCalledTimes(9);
      expect(addColorStop).toHaveBeenCalledTimes(45);
      expect(ctx.setLineDash).toHaveBeenCalledTimes(6);
      expect(ctx.setLineDash.mock.calls.at(-1)?.[0]).toEqual([]);
      expect(ctx.stroke).toHaveBeenCalledTimes(9);

      // Drawn back-to-front: rank 2 (Yellow=50) -> rank 1 (Orange=28) -> rank 0 (Red=4).
      const stopColors = addColorStop.mock.calls.map(([, color]) => String(color));
      expect(stopColors[0]).toMatch(/^hsla\(50,/);
      expect(stopColors[15]).toMatch(/^hsla\(28,/);
      expect(stopColors[30]).toMatch(/^hsla\(4,/);

      // Verify no width or opacity falloff between 3rd branch (rank 2) and 1st branch (rank 0).
      expect(lineWidths.slice(0, 3)).toEqual(lineWidths.slice(6, 9));
      const alphaAt = (idx: number) =>
        stopColors[idx].match(/,\s*([^,]+)\)$/)?.[1];
      expect(alphaAt(0)).toBe(alphaAt(30));
      expect(alphaAt(5)).toBe(alphaAt(35));
      expect(alphaAt(10)).toBe(alphaAt(40));
    });

    it("preserves each branch color via sequenceIndex across sliding updates and wraps after 8", () => {
      const { viz, ctx } = mountLookaheadViz();
      const addColorStop = vi.fn();
      ctx.createLinearGradient = vi.fn(() => ({ addColorStop }) as any);
      ctx.setLineDash = vi.fn();

      // Simulate after 1st (Red) jump completes: upcoming branches have sequenceIndex 1, 2, 3
      // and wrap around at 8 back to Red (4).
      viz.setPredictedJumps([
        { fromIndex: 0, toIndex: 2, edgeId: 6, sequenceIndex: 1 },
        { fromIndex: 2, toIndex: 1, edgeId: 7, sequenceIndex: 2 },
        { fromIndex: 1, toIndex: 3, edgeId: 8, sequenceIndex: 8 },
      ]);

      const stopColors = addColorStop.mock.calls.map(([, color]) => String(color));
      // Drawn back-to-front: sequenceIndex 8 (Red=4) -> sequenceIndex 2 (Yellow=50) -> sequenceIndex 1 (Orange=28).
      expect(stopColors[0]).toMatch(/^hsla\(4,/);
      expect(stopColors[15]).toMatch(/^hsla\(50,/);
      expect(stopColors[30]).toMatch(/^hsla\(28,/);
    });
  });

  describe("pitch-based coloring", () => {
    const PITCH_MODE_PREFS = {
      visualEffectMode: "4" as const,
      useSquareBeats: false,
      useAltSeekShape: false,
    };

    function createColorMockCtx() {
      const ctx = canvases[0].getContext("2d") as unknown as {
        stroke: ReturnType<typeof vi.fn>;
        fill: ReturnType<typeof vi.fn>;
        strokeStyle: string;
        fillStyle: string;
      };
      const strokes: string[] = [];
      const fills: string[] = [];
      ctx.stroke.mockImplementation(() => {
        strokes.push(ctx.strokeStyle);
      });
      ctx.fill.mockImplementation(() => {
        fills.push(ctx.fillStyle);
      });
      return { strokes, fills };
    }

    it("reads stored visualEffectMode '4' from localStorage", () => {
      const prevStorage = (globalThis as any).localStorage;
      (globalThis as any).localStorage = {
        getItem: (key: string) => (key === "visualEffectMode" ? "4" : null),
      };
      try {
        expect(readStoredVisualPreferences().visualEffectMode).toBe("4");
      } finally {
        (globalThis as any).localStorage = prevStorage;
      }
    });

    it("uses pitch colors on edges, beat dots, and cursor in non-Classic layouts", () => {
      const viz = new JukeboxViz(createContainer());
      viz.setVisualPreferences(PITCH_MODE_PREFS);
      const { strokes, fills } = createColorMockCtx();

      const beats = [
        {
          which: 0,
          start: 0,
          duration: 1,
          neighbors: [],
          overlappingSegments: [
            { pitches: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], duration: 1 },
          ],
        },
        {
          which: 1,
          start: 1,
          duration: 1,
          neighbors: [],
          overlappingSegments: [
            { pitches: [0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0], duration: 1 },
          ],
        },
      ];
      const expected0 = computeBeatPitchColor(beats[0] as any)!;
      const expected1 = computeBeatPitchColor(beats[1] as any)!;
      const edge = { src: beats[0], dest: beats[1], deleted: false, id: 1 };

      viz.setData({
        beats,
        beatVisits: [0, 0],
        beatColors: ["#112233", "#445566"],
        edges: [edge],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);

      expect(strokes[0]).toMatch(/^rgba\(/);
      expect(fills).toEqual([expected0, expected1]);

      fills.length = 0;
      viz.update(1, false, null);
      expect(fills).toEqual([expected1]);
    });

    it("recolors Classic beat tiles to pitch colors on preference change and reverts back", () => {
      const viz = new JukeboxViz(createContainer(), { initialIndex: 1 });
      const { strokes } = createColorMockCtx();

      const beats = [
        {
          which: 0,
          start: 0,
          duration: 1,
          neighbors: [],
          overlappingSegments: [
            { pitches: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], duration: 1 },
          ],
        },
        {
          which: 1,
          start: 1,
          duration: 1,
          neighbors: [],
          overlappingSegments: [
            { pitches: [0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0], duration: 1 },
          ],
        },
      ];
      const expected0 = computeBeatPitchColor(beats[0] as any)!;
      const expected1 = computeBeatPitchColor(beats[1] as any)!;
      const edge = { src: beats[0], dest: beats[1], deleted: false, id: 1 };

      viz.setData({
        beats,
        beatVisits: [1, 0],
        beatColors: ["#112233", "#445566"],
        edges: [edge],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);

      strokes.length = 0;
      viz.setVisualPreferences(PITCH_MODE_PREFS);
      expect(strokes.slice(1, 3)).toEqual([expected0, expected1]);

      // Classic cursor marker stays in theme highlight for contrast.
      strokes.length = 0;
      viz.update(0, false, null);
      expect(strokes).toEqual(["#ffd46a"]);

      // Switching back to Default restores timbre beatColors on tiles.
      strokes.length = 0;
      viz.setVisualPreferences({
        visualEffectMode: "0",
        useSquareBeats: false,
        useAltSeekShape: false,
      });
      expect(strokes.slice(1, 3)).toEqual(["#112233", "#445566"]);
    });

    it("falls back to theme colors when pitch data is missing", () => {
      const viz = new JukeboxViz(createContainer());
      viz.setVisualPreferences(PITCH_MODE_PREFS);
      const { strokes, fills } = createColorMockCtx();

      const beats = [0, 1].map((which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [] as any[],
        overlappingSegments: [],
      }));
      const edge = { src: beats[0], dest: beats[1], deleted: false, id: 1 };

      viz.setData({
        beats,
        beatVisits: [0, 0],
        beatColors: [],
        edges: [edge],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);

      expect(strokes).toEqual(["rgba(74, 199, 255, 0.12)"]);
      expect(fills).toEqual([
        "rgba(255, 215, 130, 0.55)",
        "rgba(255, 215, 130, 0.55)",
      ]);
    });
  });

  describe("extra visualization layouts", () => {
    it("produces finite in-bounds positions for Rings, Rose, Matrix, and data-driven layouts across sizes", () => {
      const positioners = [
        createRingsPositioner(),
        createRosePositioner(),
        createMatrixPositioner(),
        createSoundscapePositioner(),
        createHorizonPositioner(),
        createWaveformPositioner(),
        createConstellationPositioner(),
        createTapestryPositioner(),
        createMetroPositioner(),
        createHelixPositioner(),
        createGlobePositioner(),
        createTorusPositioner(),
        createRidgePositioner(),
      ];
      const sec0 = { which: 0 };
      const sec1 = { which: 1 };
      const makeBeats = (n: number, withSegments: boolean) =>
        Array.from({ length: n }, (_, which) => ({
          which,
          start: which,
          duration: 1,
          neighbors: [],
          parent: { parent: which < n / 2 ? sec0 : sec1 },
          overlappingSegments: withSegments
            ? [
                {
                  duration: 1,
                  loudness_max: -20 + (which % 5) * 4,
                  pitches: Array.from({ length: 12 }, (_, pc) =>
                    pc === which % 12 ? 1 : 0.1,
                  ),
                  timbre: [0, which * 2 - 10, (which % 3) * 15, (which % 4) * -5],
                },
              ]
            : [],
        }));

      for (const pos of positioners) {
        for (const withSegments of [false, true]) {
          for (const count of [0, 1, 2, 16]) {
            const beats = makeBeats(count, withSegments);
            const edges =
              count >= 4
                ? [
                    {
                      id: 1,
                      src: beats[0],
                      dest: beats[count - 1],
                      distance: 5,
                      deleted: false,
                    },
                  ]
                : [];
            const pts = pos({ beats: beats as any, edges: edges as any }, 300, 300);
            expect(pts).toHaveLength(count);
            for (const p of pts) {
              expect(Number.isFinite(p.x)).toBe(true);
              expect(Number.isFinite(p.y)).toBe(true);
              expect(p.x).toBeGreaterThanOrEqual(0);
              expect(p.x).toBeLessThanOrEqual(300);
              expect(p.y).toBeGreaterThanOrEqual(0);
              expect(p.y).toBeLessThanOrEqual(300);
            }
          }
        }
      }
    });

    it("registers indices 11..23, marks 2D/3D, non-linear, and paired-edge separation, and provides descriptions", () => {
      expect(VISUALIZATION_LABELS.slice(11)).toEqual([
        "Soundscape",
        "Horizon",
        "Waveform",
        "Constellation",
        "Tapestry",
        "Metro",
        "Helix",
        "Globe",
        "Torus",
        "Ridge",
        "Orrery",
        "Highway",
        "River",
        "Manifold",
      ]);
      expect(visualizationSeparatesPairedEdges(VISUALIZATION_LABELS.indexOf("Arc"))).toBe(true);
      expect(visualizationSeparatesPairedEdges(VISUALIZATION_LABELS.indexOf("Matrix"))).toBe(true);
      expect(visualizationSeparatesPairedEdges(VISUALIZATION_LABELS.indexOf("Horizon"))).toBe(true);
      expect(visualizationSeparatesPairedEdges(VISUALIZATION_LABELS.indexOf("Tapestry"))).toBe(true);
      expect(visualizationSeparatesPairedEdges(VISUALIZATION_LABELS.indexOf("Metro"))).toBe(true);
      expect(visualizationSeparatesPairedEdges(VISUALIZATION_LABELS.indexOf("Ridge"))).toBe(true);
      expect(visualizationSeparatesPairedEdges(VISUALIZATION_LABELS.indexOf("Soundscape"))).toBe(false);
      expect(visualizationSeparatesPairedEdges(VISUALIZATION_LABELS.indexOf("Waveform"))).toBe(true);
      expect(visualizationSeparatesPairedEdges(VISUALIZATION_LABELS.indexOf("Constellation"))).toBe(false);

      for (let i = 0; i < VISUALIZATION_LABELS.length; i += 1) {
        const label = VISUALIZATION_LABELS[i];
        const desc = getVisualizationDescription(i);
        expect(typeof desc).toBe("string");
        expect(desc!.length).toBeGreaterThan(10);
        const expected3D = THREE_D_VISUALIZATIONS.has(label);
        expect(getVisualizationDimension(i)).toBe(expected3D ? "3D" : "2D");
        expect(isThreeDVisualization(i)).toBe(expected3D);
        expect(isNonLinearVisualization(i)).toBe(NON_LINEAR_VISUALIZATIONS.has(label));
      }
      expect(isNonLinearVisualization(VISUALIZATION_LABELS.indexOf("Classic"))).toBe(false);
      expect(isNonLinearVisualization(VISUALIZATION_LABELS.indexOf("Arc"))).toBe(false);
      expect(isNonLinearVisualization(VISUALIZATION_LABELS.indexOf("Orrery"))).toBe(true);
      expect(isNonLinearVisualization(VISUALIZATION_LABELS.indexOf("Highway"))).toBe(true);
      expect(isNonLinearVisualization(VISUALIZATION_LABELS.indexOf("River"))).toBe(true);
      expect(isNonLinearVisualization(VISUALIZATION_LABELS.indexOf("Manifold"))).toBe(true);
      expect(isThreeDVisualization(VISUALIZATION_LABELS.indexOf("Manifold"))).toBe(true);
      expect(isNonLinearVisualization(-1)).toBe(false);
      expect(isNonLinearVisualization(VISUALIZATION_LABELS.length)).toBe(false);
      expect(getVisualizationDimension(-1)).toBe("2D");
      expect(isThreeDVisualization(-1)).toBe(false);
      expect(getVisualizationDescription(-1)).toBeNull();
      expect(getVisualizationDescription(VISUALIZATION_LABELS.length)).toBeNull();
    });

    it("clusters acoustically similar beats in Soundscape PCA and renders comet overlay", () => {
      const soundscapeIndex = VISUALIZATION_LABELS.indexOf("Soundscape");
      expect(soundscapeIndex).toBe(11);

      const beats = [0, 1, 2, 3].map((which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [] as any[],
        overlappingSegments: [
          {
            duration: 1,
            pitches:
              which === 0 || which === 2
                ? [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
                : [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
            timbre:
              which === 0 || which === 2
                ? [0, 20, -10, 5]
                : [0, -25, 30, -15],
          },
        ],
      }));
      const cache = computeSoundscapeProjection(beats as any);
      const distSimilar = Math.hypot(
        cache.nx[0] - cache.nx[2],
        cache.ny[0] - cache.ny[2],
      );
      const distDifferent = Math.hypot(
        cache.nx[0] - cache.nx[1],
        cache.ny[0] - cache.ny[1],
      );
      expect(distSimilar).toBeLessThan(distDifferent);

      const viz = new JukeboxViz(createContainer(), { initialIndex: soundscapeIndex });
      const ctx = canvases[0].getContext("2d") as unknown as {
        fillRect: ReturnType<typeof vi.fn>;
        stroke: ReturnType<typeof vi.fn>;
      };
      ctx.fillRect = vi.fn();
      viz.setData({
        beats,
        beatVisits: [0, 0, 0, 0],
        beatColors: ["#111", "#222", "#333", "#444"],
        edges: [{ id: 1, src: beats[0], dest: beats[2], distance: 2, deleted: false }],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);
      expect(ctx.fillRect).toHaveBeenCalled();

      ctx.stroke.mockClear();
      viz.update(3, false, 2);
      expect(ctx.stroke).toHaveBeenCalled();
    });

    it("suppresses long cross-cloud Soundscape trajectory lines so dense clusters keep the heatmap visible", () => {
      const soundscapeIndex = VISUALIZATION_LABELS.indexOf("Soundscape");
      const beats = Array.from({ length: 8 }, (_, which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [] as any[],
        allNeighbors: [] as any[],
        overlappingSegments: [
          {
            start: which,
            duration: 1,
            pitches:
              which % 2 === 0
                ? [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
                : [0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0],
            timbre: which % 2 === 0 ? [90, 90, 90, 90] : [-90, -90, -90, -90],
            loudness_max: which % 2 === 0 ? -4 : -24,
            loudness_start: -12,
          },
        ],
      }));
      const viz = new JukeboxViz(createContainer(), { initialIndex: soundscapeIndex });
      const baseCtx = canvases[0].getContext("2d") as unknown as {
        fillRect: ReturnType<typeof vi.fn>;
        lineTo: ReturnType<typeof vi.fn>;
      };
      baseCtx.fillRect = vi.fn();
      baseCtx.lineTo = vi.fn();
      viz.setVisualPreferences({
        visualEffectMode: "0",
        useSquareBeats: false,
        useAltSeekShape: false,
        visualDensity: 4,
      });
      viz.setData({
        beats,
        beatVisits: beats.map(() => 0),
        beatColors: beats.map(() => "#4ac7ff"),
        edges: [],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);

      // Heatmap cells render while alternating cross-cloud trajectory hops are skipped
      // (only the 2 coordinate crosshair lines call lineTo when there are no branch edges).
      expect(baseCtx.fillRect).toHaveBeenCalled();
      expect(baseCtx.lineTo).toHaveBeenCalledTimes(2);
    });

    it("plots Horizon loudness elevation and separates forward/backward arc directions", () => {
      const horizonIndex = VISUALIZATION_LABELS.indexOf("Horizon");
      expect(horizonIndex).toBe(12);
      expect(visualizationSeparatesPairedEdges(horizonIndex)).toBe(true);

      const beats = Array.from({ length: 6 }, (_, which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [] as any[],
        overlappingSegments: [
          {
            duration: 1,
            loudness_max: which < 3 ? -30 : -2,
            timbre: [0, which < 3 ? -20 : 40, 0, 0],
          },
        ],
      }));
      const profile = computeHorizonProfile(beats as any);
      expect(profile.energy[5]).toBeGreaterThan(profile.energy[0]);

      const pos = createHorizonPositioner();
      const pts = pos({ beats: beats as any, edges: [] }, 300, 300);
      expect(pts[5].y).toBeLessThan(pts[0].y);

      const bounds = getHorizonBounds(300, 300);
      const resolver = createHorizonControlPointResolver();
      const fwdCtrl = resolver({
        edge: { id: 1, src: beats[0], dest: beats[5], distance: 1, deleted: false } as any,
        from: pts[0],
        to: pts[5],
        fromIndex: 0,
        toIndex: 5,
        data: { beats: beats as any, edges: [] },
        center: { x: 150, y: 150 },
      });
      const bwdCtrl = resolver({
        edge: { id: 2, src: beats[5], dest: beats[0], distance: 1, deleted: false } as any,
        from: pts[5],
        to: pts[0],
        fromIndex: 5,
        toIndex: 0,
        data: { beats: beats as any, edges: [] },
        center: { x: 150, y: 150 },
      });
      expect(fwdCtrl[1]).toBeLessThan(Math.min(pts[0].y, pts[5].y));
      expect(bwdCtrl[1]).toBeGreaterThan(bounds.baseY);

      const viz = new JukeboxViz(createContainer(), { initialIndex: horizonIndex });
      const ctx = canvases[0].getContext("2d") as unknown as {
        fillRect: ReturnType<typeof vi.fn>;
        stroke: ReturnType<typeof vi.fn>;
      };
      ctx.fillRect = vi.fn();
      viz.setData({
        beats,
        beatVisits: Array(6).fill(0),
        beatColors: Array(6).fill("#4ac7ff"),
        edges: [{ id: 1, src: beats[0], dest: beats[5], distance: 1, deleted: false }],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);
      expect(ctx.fillRect).toHaveBeenCalled();
      ctx.stroke.mockClear();
      viz.update(2, false, 1);
      expect(ctx.stroke).toHaveBeenCalled();
    });

    it("renders dual-view Waveform with real AudioBuffer PCM, separated jump arcs, and click-to-seek on overview and scrolling deck", () => {
      const waveformIndex = VISUALIZATION_LABELS.indexOf("Waveform");
      expect(waveformIndex).toBe(13);
      expect(isNonLinearVisualization(waveformIndex)).toBe(false);

      const beats = Array.from({ length: 12 }, (_, which) => ({
        which,
        start: which,
        duration: 1,
        indexInParent: which % 4,
        neighbors: [] as any[],
      }));
      const fwdEdge = { id: 1, src: beats[1], dest: beats[8], distance: 2, deleted: false };
      const bwdEdge = { id: 2, src: beats[8], dest: beats[1], distance: 2, deleted: false };
      beats[1].neighbors = [fwdEdge];
      beats[8].neighbors = [bwdEdge];

      const resolver = createWaveformControlPointResolver();
      const bounds = getWaveformBounds(400, 300);
      const fromPt = { x: bounds.left + 40, y: bounds.overviewMidY };
      const toPt = { x: bounds.left + 260, y: bounds.overviewMidY };
      const fwdCtrl = resolver({
        edge: fwdEdge as any,
        from: fromPt,
        to: toPt,
        fromIndex: 1,
        toIndex: 8,
        data: { beats: beats as any, edges: [fwdEdge as any, bwdEdge as any] },
        center: { x: 200, y: 150 },
      });
      const bwdCtrl = resolver({
        edge: bwdEdge as any,
        from: toPt,
        to: fromPt,
        fromIndex: 8,
        toIndex: 1,
        data: { beats: beats as any, edges: [fwdEdge as any, bwdEdge as any] },
        center: { x: 200, y: 150 },
      });
      // Forward arcs curve above overviewMidY; backward arcs curve below it.
      expect(fwdCtrl[1]).toBeLessThan(bounds.overviewMidY);
      expect(bwdCtrl[1]).toBeGreaterThan(bounds.overviewMidY);

      const samples = new Float32Array(12000);
      for (let i = 0; i < samples.length; i += 1) {
        samples[i] = Math.sin(i * 0.25) * 0.7;
      }
      const mockBuffer = {
        duration: 12,
        length: 12000,
        sampleRate: 1000,
        numberOfChannels: 1,
        getChannelData: () => samples,
      } as unknown as AudioBuffer;

      const viz = new JukeboxViz(createContainer(), { initialIndex: waveformIndex });
      const baseCtx = canvases[0].getContext("2d") as unknown as {
        fillRect: ReturnType<typeof vi.fn>;
      };
      const overlayCtx = canvases[1].getContext("2d") as unknown as {
        fillRect: ReturnType<typeof vi.fn>;
      };
      viz.setAudioBuffer(mockBuffer);
      viz.setData({
        beats,
        beatVisits: Array(12).fill(0),
        beatColors: Array(12).fill("#4ac7ff"),
        edges: [fwdEdge, bwdEdge],
        lastBranchPoint: 8,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);
      expect(baseCtx.fillRect).toHaveBeenCalled();

      overlayCtx.fillRect.mockClear();
      viz.setPlaybackMotion({ playing: true, currentTime: 4.5, playbackRate: 1 });
      viz.update(4, false, 3);
      expect(overlayCtx.fillRect).toHaveBeenCalled();

      // Click-to-seek works on both the top overview waveform band and bottom zoomed deck.
      const onSelect = vi.fn();
      viz.setOnSelect(onSelect);
      const overlayCanvas = canvases[1] as any;
      const b300 = getWaveformBounds(300, 300);
      const clickHandler = overlayCanvas.addEventListener.mock.calls.find(
        (call: any[]) => call[0] === "click",
      )?.[1];
      expect(clickHandler).toBeTypeOf("function");

      clickHandler({ clientX: b300.left + b300.width * 0.75, clientY: b300.overviewMidY });
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onSelect.mock.calls[0][0]).toBeGreaterThanOrEqual(8);

      onSelect.mockClear();
      clickHandler({ clientX: b300.deckCenterX + b300.width * 0.25, clientY: b300.deckMidY });
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onSelect.mock.calls[0][0]).toBeGreaterThanOrEqual(6);
    });

    it("splices upcoming predicted jumps and past jump history seamlessly in the Waveform Live Deck", () => {
      const waveformIndex = VISUALIZATION_LABELS.indexOf("Waveform");
      const beats = Array.from({ length: 120 }, (_, which) => ({
        which,
        start: which,
        duration: 1,
        indexInParent: which % 4,
        neighbors: [] as any[],
      }));

      // 1. Upcoming jump at t=47s -> t=112s when focusTime is 46.5s (+0.5s ahead).
      const preJump = buildWaveformDeckTimeline({
        beats: beats as any,
        duration: 120,
        focusTime: 46.5,
        halfWindowSec: 5,
        predictedJumps: [{ fromIndex: 47, toIndex: 112, edgeId: 1, sequenceIndex: 0 }],
        recentJumps: [],
      });
      expect(preJump.splices).toHaveLength(1);
      expect(preJump.splices[0].deckOffsetSec).toBeCloseTo(0.5, 4);
      expect(preJump.splices[0].isPast).toBe(false);
      // Clicking +2.0s right of playhead lands inside the spliced destination waveform (112 + 1.5 = 113.5s).
      expect(resolveWaveformDeckTimeAtOffset(preJump, 2.0, 46.5)).toBeCloseTo(113.5, 4);
      // Clicking -1.0s left of playhead stays on the pre-jump source waveform (45.5s).
      expect(resolveWaveformDeckTimeAtOffset(preJump, -1.0, 46.5)).toBeCloseTo(45.5, 4);

      // 2. Right after the jump fires (focusTime=112.5s), the past splice scrolls to -0.5s and
      // keeps the just-played pre-jump waveform (42..47s) seamlessly on the left.
      const postJump = buildWaveformDeckTimeline({
        beats: beats as any,
        duration: 120,
        focusTime: 112.5,
        halfWindowSec: 5,
        predictedJumps: [],
        recentJumps: [
          { fromTimeSec: 47, toTimeSec: 112, fromIndex: 47, toIndex: 112, sequenceIndex: 0 },
        ],
      });
      expect(postJump.splices).toHaveLength(1);
      expect(postJump.splices[0].deckOffsetSec).toBeCloseTo(-0.5, 4);
      expect(postJump.splices[0].isPast).toBe(true);
      expect(resolveWaveformDeckTimeAtOffset(postJump, -2.0, 112.5)).toBeCloseTo(45.5, 4);
      expect(resolveWaveformDeckTimeAtOffset(postJump, 1.0, 112.5)).toBeCloseTo(113.5, 4);

      // 3. End-to-end JukeboxViz click on the spliced future deck seeks into the destination region.
      const viz = new JukeboxViz(createContainer(), { initialIndex: waveformIndex });
      viz.setData({
        beats,
        beatVisits: Array(120).fill(0),
        beatColors: Array(120).fill("#4ac7ff"),
        edges: [],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);
      viz.setPredictedJumps([{ fromIndex: 47, toIndex: 112, edgeId: 1, sequenceIndex: 0 }]);
      viz.setPlaybackMotion({ playing: false, currentTime: 46.5, playbackRate: 1 });
      viz.update(46, false, 45);

      const onSelect = vi.fn();
      viz.setOnSelect(onSelect);
      const overlayCanvas = canvases[1] as any;
      const b300 = getWaveformBounds(300, 300);
      const clickHandler = overlayCanvas.addEventListener.mock.calls.find(
        (call: any[]) => call[0] === "click",
      )?.[1];
      // Click +2.5s right of center playhead -> should seek into the ~114s destination waveform!
      clickHandler({ clientX: b300.deckCenterX + b300.width * 0.25, clientY: b300.deckMidY });
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onSelect.mock.calls[0][0]).toBeGreaterThanOrEqual(112);

      // Firing the jump records it in recentWaveformJumps so past audio stays spliced on the left.
      viz.setPlaybackMotion({ playing: false, currentTime: 112.5, playbackRate: 1 });
      viz.update(112, true, 47);
      viz.setPredictedJumps([]);
      onSelect.mockClear();
      // Click -2.5s left of center playhead -> should resolve back to the pre-jump ~45s audio!
      clickHandler({ clientX: b300.deckCenterX - b300.width * 0.25, clientY: b300.deckMidY });
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onSelect.mock.calls[0][0]).toBeGreaterThanOrEqual(43);
      expect(onSelect.mock.calls[0][0]).toBeLessThanOrEqual(47);
    });

    it("maps Constellation beats onto the Circle of Fifths and renders anchors", () => {
      const constellationIndex = VISUALIZATION_LABELS.indexOf("Constellation");
      expect(constellationIndex).toBe(14);

      const beats = [
        {
          which: 0,
          start: 0,
          duration: 1,
          neighbors: [],
          overlappingSegments: [
            { duration: 1, pitches: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
          ],
        },
        {
          which: 1,
          start: 1,
          duration: 1,
          neighbors: [],
          overlappingSegments: [
            { duration: 1, pitches: [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0] },
          ],
        },
      ];
      const data = computeConstellationData(beats as any);
      // C (pc=0) maps to fifthsPos=0 (12 o'clock) and G (pc=7) maps to fifthsPos=1 (1 o'clock).
      expect(data.pitchTotals[0]).toBeGreaterThan(0);
      expect(data.pitchTotals[1]).toBeGreaterThan(0);

      const pos = createConstellationPositioner();
      const pts = pos({ beats: beats as any, edges: [] }, 300, 300);
      const bounds = getConstellationBounds(300, 300);
      expect(Math.abs(pts[0].x - bounds.cx)).toBeLessThan(1e-3);
      expect(pts[0].y).toBeLessThan(bounds.cy);
      expect(pts[1].x).toBeGreaterThan(bounds.cx);
      expect(pts[1].y).toBeLessThan(bounds.cy);

      const viz = new JukeboxViz(createContainer(), { initialIndex: constellationIndex });
      const ctx = canvases[0].getContext("2d") as unknown as {
        fillText: ReturnType<typeof vi.fn>;
        lineTo: ReturnType<typeof vi.fn>;
      };
      ctx.fillText = vi.fn();
      viz.setData({
        beats,
        beatVisits: [0, 0],
        beatColors: ["#111", "#222"],
        edges: [{ id: 1, src: beats[0], dest: beats[1], distance: 3, deleted: false }],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);
      expect(ctx.fillText).toHaveBeenCalledWith("C", expect.any(Number), expect.any(Number));
      ctx.lineTo.mockClear();
      viz.update(1, false, 0);
      expect(ctx.lineTo).toHaveBeenCalled();
    });

    it("aligns downbeats vertically in Tapestry and separates cross-row branches", () => {
      const tapestryIndex = VISUALIZATION_LABELS.indexOf("Tapestry");
      expect(tapestryIndex).toBe(15);
      expect(visualizationSeparatesPairedEdges(tapestryIndex)).toBe(true);

      // 8 bars of 4 beats = 32 beats -> 4 barsPerRow across 2 stacked rows.
      const bars = Array.from({ length: 8 }, (_, b) => ({ which: b }));
      const beats = Array.from({ length: 32 }, (_, which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [],
        parent: bars[Math.floor(which / 4)],
      }));
      const layout = computeTapestryLayout(beats as any);
      expect(layout.beatsPerBar).toBe(4);
      expect(layout.barsPerRow).toBe(4);
      expect(layout.rowCount).toBe(2);

      const pos = createTapestryPositioner();
      const pts = pos({ beats: beats as any, edges: [] }, 400, 300);
      // Beat 0 (row 0, bar 0 downbeat) and Beat 16 (row 1, bar 4 downbeat) align on X.
      expect(Math.abs(pts[0].x - pts[16].x)).toBeLessThan(1e-6);
      expect(pts[16].y).toBeGreaterThan(pts[0].y);

      const resolver = createTapestryControlPointResolver();
      const fwdCtrl = resolver({
        edge: { id: 1, src: beats[0], dest: beats[16], distance: 1, deleted: false } as any,
        from: pts[0],
        to: pts[16],
        fromIndex: 0,
        toIndex: 16,
        data: { beats: beats as any, edges: [] },
        center: { x: 200, y: 150 },
      });
      const bwdCtrl = resolver({
        edge: { id: 2, src: beats[16], dest: beats[0], distance: 1, deleted: false } as any,
        from: pts[16],
        to: pts[0],
        fromIndex: 16,
        toIndex: 0,
        data: { beats: beats as any, edges: [] },
        center: { x: 200, y: 150 },
      });
      expect(fwdCtrl[0]).toBeGreaterThan(pts[0].x);
      expect(bwdCtrl[0]).toBeLessThan(pts[0].x);

      const viz = new JukeboxViz(createContainer(), { initialIndex: tapestryIndex });
      const ctx = canvases[0].getContext("2d") as unknown as {
        fillRect: ReturnType<typeof vi.fn>;
        fillText: ReturnType<typeof vi.fn>;
        stroke: ReturnType<typeof vi.fn>;
      };
      ctx.fillRect = vi.fn();
      ctx.fillText = vi.fn();
      viz.setData({
        beats,
        beatVisits: Array(32).fill(0),
        beatColors: Array(32).fill("#4ac7ff"),
        edges: [{ id: 1, src: beats[0], dest: beats[16], distance: 1, deleted: false }],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);
      expect(ctx.fillText).toHaveBeenCalledWith("B1", expect.any(Number), expect.any(Number));
      ctx.stroke.mockClear();
      viz.update(16, false, 15);
      expect(ctx.stroke).toHaveBeenCalled();
    });

    it("maps Metro sections onto distinct horizontal rails with interchange rings", () => {
      const metroIndex = VISUALIZATION_LABELS.indexOf("Metro");
      expect(metroIndex).toBe(16);
      expect(visualizationSeparatesPairedEdges(metroIndex)).toBe(true);

      const sec0 = { which: 0 };
      const sec1 = { which: 1 };
      const beats = Array.from({ length: 8 }, (_, which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [],
        parent: { parent: which < 4 ? sec0 : sec1 },
      }));
      const layout = computeMetroLayout(beats as any);
      expect(layout.lines).toHaveLength(2);
      expect(layout.lines[0].label).toBe("S1");
      expect(layout.lines[1].label).toBe("S2");

      const pos = createMetroPositioner();
      const pts = pos({ beats: beats as any, edges: [] }, 400, 300);
      expect(pts[0].y).toBeLessThan(pts[4].y);
      expect(pts[0].y).toBe(pts[3].y);
      expect(pts[4].y).toBe(pts[7].y);

      const resolver = createMetroControlPointResolver();
      const fwdCtrl = resolver({
        edge: { id: 1, src: beats[1], dest: beats[5], distance: 1, deleted: false } as any,
        from: pts[1],
        to: pts[5],
        fromIndex: 1,
        toIndex: 5,
        data: { beats: beats as any, edges: [] },
        center: { x: 200, y: 150 },
      });
      const bwdCtrl = resolver({
        edge: { id: 2, src: beats[5], dest: beats[1], distance: 1, deleted: false } as any,
        from: pts[5],
        to: pts[1],
        fromIndex: 5,
        toIndex: 1,
        data: { beats: beats as any, edges: [] },
        center: { x: 200, y: 150 },
      });
      expect(fwdCtrl[0]).toBeGreaterThan((pts[1].x + pts[5].x) * 0.5);
      expect(bwdCtrl[0]).toBeLessThan((pts[1].x + pts[5].x) * 0.5);

      const viz = new JukeboxViz(createContainer(), { initialIndex: metroIndex });
      const ctx = canvases[0].getContext("2d") as unknown as {
        fillText: ReturnType<typeof vi.fn>;
        arc: ReturnType<typeof vi.fn>;
      };
      ctx.fillText = vi.fn();
      viz.setData({
        beats,
        beatVisits: Array(8).fill(0),
        beatColors: Array(8).fill("#4ac7ff"),
        edges: [{ id: 1, src: beats[1], dest: beats[5], distance: 1, deleted: false }],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);
      expect(ctx.fillText).toHaveBeenCalledWith("S1", expect.any(Number), expect.any(Number));
      expect(ctx.fillText).toHaveBeenCalledWith("S2", expect.any(Number), expect.any(Number));
      ctx.arc.mockClear();
      viz.update(5, false, 4);
      expect(ctx.arc).toHaveBeenCalled();
    });

    it("supports Matrix similarity grid, crosshair, L-jump, edge cell click, and square seek", () => {
      const matrixIndex = VISUALIZATION_LABELS.indexOf("Matrix");
      expect(matrixIndex).toBe(10);
      expect(visualizationSeparatesPairedEdges(matrixIndex)).toBe(true);

      const viz = new JukeboxViz(createContainer(), { initialIndex: matrixIndex });
      const ctx = canvases[0].getContext("2d") as unknown as {
        fillRect: ReturnType<typeof vi.fn>;
        stroke: ReturnType<typeof vi.fn>;
        moveTo: ReturnType<typeof vi.fn>;
        lineTo: ReturnType<typeof vi.fn>;
        arc: ReturnType<typeof vi.fn>;
      };
      ctx.fillRect = vi.fn();
      const beats = Array.from({ length: 4 }, (_, which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [] as any[],
        overlappingSegments: [
          {
            pitches:
              which % 2 === 0
                ? [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
                : [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0],
            timbre: [0, which * 10, 0, 0],
            duration: 1,
          },
        ],
      }));
      const edge = { id: 10, src: beats[0], dest: beats[3], distance: 4, deleted: false };
      beats[0].neighbors = [edge];

      const grid = computeMatrixSimilarityGrid(beats as any);
      expect(grid).not.toBeNull();
      expect(grid!.size).toBe(4);
      // Beat 0 and beat 2 share the same chroma vector so their similarity > beat 0 vs beat 1.
      expect(grid!.values[0 * 4 + 2]).toBeGreaterThan(grid!.values[0 * 4 + 1]);

      const onSelect = vi.fn();
      const onEdgeSelect = vi.fn();
      viz.setOnSelect(onSelect);
      viz.setOnEdgeSelect(onEdgeSelect);

      viz.setData({
        beats,
        beatVisits: [0, 0, 0, 0],
        beatColors: ["#111", "#222", "#333", "#444"],
        edges: [edge],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);

      expect(ctx.fillRect).toHaveBeenCalled();

      // Update with a jump from beat 0 to beat 3; Matrix draws crosshair + L-path.
      ctx.moveTo.mockClear();
      ctx.lineTo.mockClear();
      viz.update(3, true, 0);
      const bounds = getMatrixBounds(300, 300);
      const fromX = bounds.left;
      const fromY = bounds.top;
      const toX = bounds.left + bounds.side;
      const toY = bounds.top + bounds.side;
      expect(ctx.moveTo).toHaveBeenCalledWith(fromX, fromY);
      expect(ctx.lineTo).toHaveBeenCalledWith(toX, fromY);
      expect(ctx.lineTo).toHaveBeenCalledWith(toX, toY);

      // Clicking the off-diagonal cell `(toX, fromY)` selects the branch edge rather than seeking.
      const inner = (viz as any).activeViz;
      inner.handleCanvasClick({ clientX: toX, clientY: fromY } as MouseEvent);
      expect(onEdgeSelect).toHaveBeenCalledWith(edge);
      expect(onSelect).not.toHaveBeenCalled();

      // Clicking elsewhere inside the matrix square seeks to the corresponding beat.
      onEdgeSelect.mockClear();
      const midX = bounds.left + bounds.side / 3;
      const midY = bounds.top + bounds.side * 0.75;
      inner.handleCanvasClick({ clientX: midX, clientY: midY } as MouseEvent);
      expect(onSelect).toHaveBeenCalledWith(1);
    });

    it("renders 3D layouts (Helix, Globe, Torus, Ridge), supports drag-to-orbit vs click, and cancels auto-orbit", () => {
      const beats = Array.from({ length: 8 }, (_, which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [] as any[],
        overlappingSegments: [
          {
            duration: 1,
            loudness_max: -20 + which * 2,
            pitches: Array.from({ length: 12 }, (_, pc) =>
              pc === which % 12 ? 1 : 0.1,
            ),
            timbre: [0, which * 3, 0, 0],
          },
        ],
      }));
      const edges = [
        { id: 1, src: beats[0], dest: beats[6], distance: 2, deleted: false },
        { id: 2, src: beats[6], dest: beats[0], distance: 2, deleted: false },
      ];

      for (const label of ["Helix", "Globe", "Torus", "Ridge"] as const) {
        const idx = VISUALIZATION_LABELS.indexOf(label);
        expect(idx).toBeGreaterThanOrEqual(17);
        const viz = new JukeboxViz(createContainer(), { initialIndex: idx });
        viz.setData({
          beats,
          beatVisits: Array(8).fill(0),
          beatColors: Array(8).fill("#4ac7ff"),
          edges,
          lastBranchPoint: -1,
          anchorEdgeId: null,
          userAnchorEdgeId: null,
        } as any);
        viz.update(2, true, 0);
        viz.destroy();
      }

      // Ridge separates forward (above) and backward (below) control points.
      const ridgePts = createRidgePositioner()(
        { beats: beats as any, edges: edges as any },
        300,
        300,
      );
      const ridgeResolver = createRidgeControlPointResolver();
      const fwdCtrl = ridgeResolver({
        edge: edges[0] as any,
        from: ridgePts[0],
        to: ridgePts[6],
        fromIndex: 0,
        toIndex: 6,
        data: { beats: beats as any, edges: edges as any },
        center: { x: 150, y: 150 },
      });
      const bwdCtrl = ridgeResolver({
        edge: edges[1] as any,
        from: ridgePts[6],
        to: ridgePts[0],
        fromIndex: 6,
        toIndex: 0,
        data: { beats: beats as any, edges: edges as any },
        center: { x: 150, y: 150 },
      });
      expect(fwdCtrl[1]).toBeLessThan(bwdCtrl[1]);

      // Dragging >5px rotates camera3D and suppresses the trailing click; short click seeks.
      const cancelRaf = vi.fn();
      let nextRafId = 1;
      (globalThis as any).window.requestAnimationFrame = vi.fn(() => nextRafId++);
      (globalThis as any).window.cancelAnimationFrame = cancelRaf;

      const helixViz = new JukeboxViz(createContainer(), {
        initialIndex: VISUALIZATION_LABELS.indexOf("Helix"),
      });
      const onSelect = vi.fn();
      helixViz.setOnSelect(onSelect);
      helixViz.setData({
        beats,
        beatVisits: Array(8).fill(0),
        beatColors: Array(8).fill("#4ac7ff"),
        edges,
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);

      const inner = (helixViz as any).activeViz;
      const initialYaw = inner.camera3D.yaw;
      const initialPitch = inner.camera3D.pitch;

      inner.handlePointerDown({
        pointerId: 1,
        clientX: 100,
        clientY: 100,
        pointerType: "mouse",
      } as PointerEvent);
      inner.handlePointerMove({
        pointerId: 1,
        clientX: 130,
        clientY: 120,
        pointerType: "mouse",
      } as PointerEvent);
      inner.handlePointerUp({
        pointerId: 1,
        clientX: 130,
        clientY: 120,
        pointerType: "mouse",
      } as PointerEvent);

      expect(inner.camera3D.yaw).not.toBe(initialYaw);
      expect(inner.camera3D.pitch).not.toBe(initialPitch);

      // Trailing click after orbit drag is suppressed.
      const pos0 = inner.positions[0];
      inner.handleCanvasClick({ clientX: pos0.x, clientY: pos0.y } as MouseEvent);
      expect(onSelect).not.toHaveBeenCalled();

      // A direct click without drag seeks to the beat.
      inner.handlePointerDown({
        pointerId: 2,
        clientX: pos0.x,
        clientY: pos0.y,
        pointerType: "mouse",
      } as PointerEvent);
      inner.handlePointerUp({
        pointerId: 2,
        clientX: pos0.x,
        clientY: pos0.y,
        pointerType: "mouse",
      } as PointerEvent);
      inner.handleCanvasClick({ clientX: pos0.x, clientY: pos0.y } as MouseEvent);
      expect(onSelect).toHaveBeenCalledWith(0);

      // Update schedules auto-orbit frame and destroy cancels it cleanly.
      helixViz.update(3, false, 2);
      expect((globalThis as any).window.requestAnimationFrame).toHaveBeenCalled();
      helixViz.destroy();
      expect(cancelRaf).toHaveBeenCalled();
    });

    it("supports 2D wheel zoom, drag pan, Reset View dirty callbacks, and lock2DViewport", () => {
      const arcIdx = VISUALIZATION_LABELS.indexOf("Arc");
      const viz = new JukeboxViz(createContainer(), { initialIndex: arcIdx });
      const ctx = canvases[0].getContext("2d") as unknown as {
        translate: ReturnType<typeof vi.fn>;
        scale: ReturnType<typeof vi.fn>;
      };
      ctx.translate = vi.fn();
      ctx.scale = vi.fn();

      const onViewportChange = vi.fn();
      viz.setOnViewportChange(onViewportChange);

      const beats = Array.from({ length: 4 }, (_, which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [],
      }));
      viz.setData({
        beats,
        beatVisits: [0, 0, 0, 0],
        beatColors: ["#111", "#222", "#333", "#444"],
        edges: [],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);

      const inner = (viz as any).activeViz;
      const wheelEvent = {
        deltaY: -100,
        clientX: 150,
        clientY: 150,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent;
      inner.handleWheel(wheelEvent);
      expect(wheelEvent.preventDefault).toHaveBeenCalled();
      expect(onViewportChange).toHaveBeenLastCalledWith(true);
      expect(inner.viewZoom).toBeGreaterThan(1);
      expect(ctx.scale).toHaveBeenCalled();

      // Drag pan shifts 2D viewport.
      const panBeforeX = inner.viewPanX;
      inner.handlePointerDown({
        pointerId: 1,
        button: 0,
        clientX: 100,
        clientY: 100,
        pointerType: "mouse",
      } as PointerEvent);
      inner.handlePointerMove({
        pointerId: 1,
        clientX: 130,
        clientY: 120,
        pointerType: "mouse",
      } as PointerEvent);
      inner.handlePointerUp({
        pointerId: 1,
        clientX: 130,
        clientY: 120,
        pointerType: "mouse",
      } as PointerEvent);
      expect(inner.viewPanX).toBeGreaterThan(panBeforeX);

      // Reset View clears zoom/pan and notifies clean state.
      viz.resetViewport();
      expect(inner.viewZoom).toBe(1);
      expect(inner.viewPanX).toBe(0);
      expect(inner.viewPanY).toBe(0);
      expect(onViewportChange).toHaveBeenLastCalledWith(false);

      // Locking 2D viewport blocks wheel zoom and drag pan.
      viz.setVisualPreferences({
        visualEffectMode: "0",
        useSquareBeats: false,
        useAltSeekShape: false,
        lock2DViewport: true,
        threeDCameraMode: "orbit",
      });
      const lockedWheel = {
        deltaY: -100,
        clientX: 150,
        clientY: 150,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent;
      inner.handleWheel(lockedWheel);
      expect(lockedWheel.preventDefault).not.toHaveBeenCalled();
      expect(inner.viewZoom).toBe(1);

      inner.handlePointerDown({
        pointerId: 2,
        button: 0,
        clientX: 100,
        clientY: 100,
        pointerType: "mouse",
      } as PointerEvent);
      inner.handlePointerMove({
        pointerId: 2,
        clientX: 140,
        clientY: 140,
        pointerType: "mouse",
      } as PointerEvent);
      expect(inner.viewPanX).toBe(0);
    });

    it("supports 3D camera modes (still, follow, orbit), 3D pan/zoom, and Reset View", () => {
      const cancelRaf = vi.fn();
      let rafCb: ((t: number) => void) | undefined;
      (globalThis as any).window.requestAnimationFrame = vi.fn((cb: (t: number) => void) => {
        rafCb = cb;
        return 1;
      });
      (globalThis as any).window.cancelAnimationFrame = cancelRaf;

      const helixIdx = VISUALIZATION_LABELS.indexOf("Helix");
      const viz = new JukeboxViz(createContainer(), { initialIndex: helixIdx });
      const onViewportChange = vi.fn();
      viz.setOnViewportChange(onViewportChange);

      const beats = Array.from({ length: 8 }, (_, which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [],
      }));
      viz.setData({
        beats,
        beatVisits: Array(8).fill(0),
        beatColors: Array(8).fill("#4ac7ff"),
        edges: [],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);

      // "still" mode does not schedule auto-orbit frames.
      viz.setVisualPreferences({
        visualEffectMode: "0",
        useSquareBeats: false,
        useAltSeekShape: false,
        lock2DViewport: false,
        threeDCameraMode: "still",
      });
      (globalThis as any).window.requestAnimationFrame.mockClear();
      viz.update(2, false, 1);
      expect((globalThis as any).window.requestAnimationFrame).not.toHaveBeenCalled();

      // "follow" mode glides camera toward target without marking viewport dirty.
      const inner = (viz as any).activeViz;
      const yawBeforeFollow = inner.camera3D.yaw;
      viz.setVisualPreferences({
        visualEffectMode: "0",
        useSquareBeats: false,
        useAltSeekShape: false,
        lock2DViewport: false,
        threeDCameraMode: "follow",
      });
      viz.update(5, false, 4);
      expect((globalThis as any).window.requestAnimationFrame).toHaveBeenCalled();
      (rafCb as ((t: number) => void) | undefined)?.(performance.now() + 20);
      expect(inner.camera3D.yaw).not.toBe(yawBeforeFollow);
      expect(onViewportChange).not.toHaveBeenCalledWith(true);

      // 3D wheel zoom and Shift+drag pan mark viewport dirty and reset cleanly.
      inner.handleWheel({
        deltaY: -100,
        clientX: 150,
        clientY: 150,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
      expect(onViewportChange).toHaveBeenLastCalledWith(true);

      inner.handlePointerDown({
        pointerId: 3,
        button: 0,
        shiftKey: true,
        clientX: 100,
        clientY: 100,
        pointerType: "mouse",
      } as PointerEvent);
      inner.handlePointerMove({
        pointerId: 3,
        shiftKey: true,
        clientX: 125,
        clientY: 115,
        pointerType: "mouse",
      } as PointerEvent);
      inner.handlePointerUp({
        pointerId: 3,
        shiftKey: true,
        clientX: 125,
        clientY: 115,
        pointerType: "mouse",
      } as PointerEvent);
      expect(inner.camera3D.panX).toBe(25);
      expect(inner.camera3D.panY).toBe(15);

      viz.resetViewport();
      expect(inner.camera3D.panX).toBe(0);
      expect(inner.camera3D.panY).toBe(0);
      expect(onViewportChange).toHaveBeenLastCalledWith(false);
    });

    it("zooms in and smoothly tweens the 2D camera to follow the seek bar across updates, wheel/pan offsets, Reset View, and exit", () => {
      const cancelRaf = vi.fn();
      let rafCb: ((t: number) => void) | undefined;
      const takeRaf = (): ((t: number) => void) | undefined => {
        const cb = rafCb;
        rafCb = undefined;
        return cb;
      };
      let rafId = 0;
      (globalThis as any).window.requestAnimationFrame = vi.fn(
        (cb: (t: number) => void) => {
          rafCb = cb;
          rafId += 1;
          return rafId;
        },
      );
      (globalThis as any).window.cancelAnimationFrame = cancelRaf;

      const arcIdx = VISUALIZATION_LABELS.indexOf("Arc");
      const viz = new JukeboxViz(createContainer(), { initialIndex: arcIdx });
      const onViewportChange = vi.fn();
      viz.setOnViewportChange(onViewportChange);

      const beats = Array.from({ length: 12 }, (_, which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [],
      }));
      viz.setData({
        beats,
        beatVisits: Array(12).fill(0),
        beatColors: Array(12).fill("#4ac7ff"),
        edges: [],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);

      const inner = (viz as any).activeViz;
      expect(inner.viewZoom).toBe(1);

      // Enabling 2D follow schedules a smooth tween toward the seek bar without marking viewport dirty.
      viz.setVisualPreferences({
        visualEffectMode: "0",
        useSquareBeats: false,
        useAltSeekShape: false,
        lock2DViewport: false,
        followPlayhead2D: true,
        followPlayhead2DZoom: 2.6,
        threeDCameraMode: "orbit",
      });
      viz.update(9, true, 1);
      expect((globalThis as any).window.requestAnimationFrame).toHaveBeenCalled();

      let now = performance.now();
      for (let step = 0; step < 60; step += 1) {
        const cb = takeRaf();
        if (!cb) {
          break;
        }
        now += 32;
        cb(now);
      }

      const targetBeat = inner.positions[9];
      expect(inner.viewZoom).toBeCloseTo(2.6, 2);
      // World point targetBeat maps to canvas center (width/2, height/2).
      expect(targetBeat.x * inner.viewZoom + inner.viewPanX).toBeCloseTo(
        inner.size.width / 2,
        0,
      );
      expect(targetBeat.y * inner.viewZoom + inner.viewPanY).toBeCloseTo(
        inner.size.height / 2,
        0,
      );
      expect(onViewportChange).not.toHaveBeenCalledWith(true);

      // Moving to a different beat tweens the camera smoothly toward the new beat.
      const panBeforeJump = inner.viewPanX;
      viz.update(2, true, 9);
      const firstJumpCb = takeRaf();
      expect(firstJumpCb).toBeDefined();
      now += 20;
      firstJumpCb!(now);
      // Single short frame moves partway rather than teleporting.
      expect(inner.viewPanX).not.toBe(panBeforeJump);
      const jumpTarget = inner.positions[2];
      const expectedSettledPanX = inner.size.width / 2 - jumpTarget.x * 2.6;
      expect(Math.abs(inner.viewPanX - expectedSettledPanX)).toBeLessThan(
        Math.abs(panBeforeJump - expectedSettledPanX),
      );
      expect(Math.abs(inner.viewPanX - expectedSettledPanX)).toBeGreaterThan(1);

      // Wheel zoom and drag pan while following mark viewport dirty and preserve offsets until Reset View.
      inner.handleWheel({
        deltaY: -100,
        clientX: 150,
        clientY: 150,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
      expect(onViewportChange).toHaveBeenLastCalledWith(true);
      expect(inner.viewZoom).toBeGreaterThan(2.6);

      inner.handlePointerDown({
        pointerId: 7,
        button: 0,
        clientX: 100,
        clientY: 100,
        pointerType: "mouse",
      } as PointerEvent);
      inner.handlePointerMove({
        pointerId: 7,
        clientX: 120,
        clientY: 112,
        pointerType: "mouse",
      } as PointerEvent);
      inner.handlePointerUp({
        pointerId: 7,
        clientX: 120,
        clientY: 112,
        pointerType: "mouse",
      } as PointerEvent);
      expect(inner.follow2DPanOffsetX).toBe(20);
      expect(inner.follow2DPanOffsetY).toBe(12);

      // Reset View restores the configured follow zoom and clears manual pan offsets.
      viz.resetViewport();
      expect(inner.viewZoom).toBeCloseTo(2.6, 2);
      expect(inner.follow2DPanOffsetX).toBe(0);
      expect(inner.follow2DPanOffsetY).toBe(0);
      expect(onViewportChange).toHaveBeenLastCalledWith(false);

      // Disabling follow smoothly tweens back to default 1x framing.
      takeRaf();
      viz.setVisualPreferences({
        visualEffectMode: "0",
        useSquareBeats: false,
        useAltSeekShape: false,
        lock2DViewport: false,
        followPlayhead2D: false,
        followPlayhead2DZoom: 2.6,
        threeDCameraMode: "orbit",
      });
      for (let step = 0; step < 60; step += 1) {
        const cb = takeRaf();
        if (!cb) {
          break;
        }
        now += 32;
        cb(now);
      }
      expect(inner.viewZoom).toBe(1);
      expect(inner.viewPanX).toBe(0);
      expect(inner.viewPanY).toBe(0);

      viz.destroy();
      expect(cancelRaf).toHaveBeenCalled();
    });

    it("snaps 2D follow camera under reduced motion, skips Highway mode, and persists follow preferences", () => {
      const storage = new Map<string, string>();
      vi.stubGlobal("localStorage", {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
      });
      persistVisualPreferences({
        followPlayhead2D: true,
        followPlayhead2DZoom: 99,
      });
      const stored = readStoredVisualPreferences();
      expect(stored.followPlayhead2D).toBe(true);
      expect(stored.followPlayhead2DZoom).toBe(4.5);
      expect(clampFollow2DZoom(undefined)).toBe(DEFAULT_FOLLOW_2D_ZOOM);
      vi.unstubAllGlobals();

      // Reduced motion snaps without scheduling follow RAF.
      const prevMatchMedia = (globalThis as any).window.matchMedia;
      (globalThis as any).window.matchMedia = vi.fn(() => ({ matches: true }));
      const rafSpy = vi.fn(() => 1);
      (globalThis as any).window.requestAnimationFrame = rafSpy;

      const arcIdx = VISUALIZATION_LABELS.indexOf("Arc");
      const viz = new JukeboxViz(createContainer(), { initialIndex: arcIdx });
      const beats = Array.from({ length: 8 }, (_, which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [],
      }));
      viz.setData({
        beats,
        beatVisits: Array(8).fill(0),
        beatColors: Array(8).fill("#4ac7ff"),
        edges: [],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);
      viz.setVisualPreferences({
        visualEffectMode: "0",
        useSquareBeats: false,
        useAltSeekShape: false,
        lock2DViewport: true,
        followPlayhead2D: true,
        followPlayhead2DZoom: 2.2,
        threeDCameraMode: "orbit",
      });
      rafSpy.mockClear();
      viz.update(5, false, 4);
      const inner = (viz as any).activeViz;
      expect(rafSpy).not.toHaveBeenCalled();
      expect(inner.viewZoom).toBeCloseTo(2.2, 2);
      const beat5 = inner.positions[5];
      expect(beat5.x * inner.viewZoom + inner.viewPanX).toBeCloseTo(
        inner.size.width / 2,
        1,
      );

      // Highway mode ignores 2D follow zoom so the fixed strike line stays intact.
      const highwayIdx = VISUALIZATION_LABELS.indexOf("Highway");
      viz.setActiveIndex(highwayIdx);
      viz.update(3, false, 2);
      const highwayInner = (viz as any).activeViz;
      expect(highwayInner.viewZoom).toBe(1);
      expect(highwayInner.viewPanX).toBe(0);
      expect(highwayInner.viewPanY).toBe(0);

      (globalThis as any).window.matchMedia = prevMatchMedia;
      viz.destroy();
    });

    it("supports opt-in 2D follow orientation (tangent on Classic, radial center-point on Constellation) and 3D camera zoom", () => {
      const storage = new Map<string, string>();
      vi.stubGlobal("localStorage", {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
      });
      persistVisualPreferences({
        followPlayhead2DOrient: true,
        threeDCameraZoom: 1.9,
      });
      const stored = readStoredVisualPreferences();
      expect(stored.followPlayhead2DOrient).toBe(true);
      expect(stored.threeDCameraZoom).toBe(1.9);
      expect(clampThreeDCameraZoom(undefined)).toBe(DEFAULT_THREE_D_CAMERA_ZOOM);
      expect(clampThreeDCameraZoom(99)).toBe(3.2);
      vi.unstubAllGlobals();

      // Use reduced motion for deterministic snap checks.
      const prevMatchMedia = (globalThis as any).window.matchMedia;
      (globalThis as any).window.matchMedia = vi.fn(() => ({ matches: true }));

      const beats = Array.from({ length: 16 }, (_, which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [],
        overlappingSegments: [
          {
            start: which,
            duration: 1,
            confidence: 1,
            loudness_start: -12,
            loudness_max: -8,
            loudness_max_time: 0.2,
            pitches: Array.from({ length: 12 }, (_, p) =>
              p === which % 12 ? 1 : 0.1,
            ),
            timbre: [which * 2, 10 - which, (which % 4) * 5],
            which,
          },
        ],
      }));
      const data = {
        beats,
        beatVisits: Array(16).fill(0),
        beatColors: Array(16).fill("#4ac7ff"),
        edges: [],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any;

      // 1. Classic layout follows local ring tangent and screenToWorld inverts rotation cleanly.
      const classicIdx = VISUALIZATION_LABELS.indexOf("Classic");
      const classicViz = new JukeboxViz(createContainer(), {
        initialIndex: classicIdx,
      });
      classicViz.setData(data);
      classicViz.setVisualPreferences({
        visualEffectMode: "0",
        useSquareBeats: false,
        useAltSeekShape: false,
        lock2DViewport: false,
        followPlayhead2D: true,
        followPlayhead2DZoom: 2.4,
        followPlayhead2DOrient: true,
        threeDCameraMode: "orbit",
        threeDCameraZoom: 1.0,
      });
      classicViz.update(4, false, 3);
      const classicInner = (classicViz as any).activeViz;
      const p4 = classicInner.positions[4];
      const p5 = classicInner.positions[5];
      const expectedTangent = Math.atan2(p5.y - p4.y, p5.x - p4.x);
      expect(classicInner.viewRotation).toBeCloseTo(expectedTangent, 3);
      // Center of screen must invert right back to p4 even while rotated.
      const inverted = classicInner.screenToWorld(
        classicInner.size.width / 2,
        classicInner.size.height / 2,
      );
      expect(inverted.x).toBeCloseTo(p4.x, 1);
      expect(inverted.y).toBeCloseTo(p4.y, 1);

      // Disabling orientation resets rotation to 0 while keeping follow zoom active.
      classicViz.setVisualPreferences({
        visualEffectMode: "0",
        useSquareBeats: false,
        useAltSeekShape: false,
        lock2DViewport: false,
        followPlayhead2D: true,
        followPlayhead2DZoom: 2.4,
        followPlayhead2DOrient: false,
        threeDCameraMode: "orbit",
        threeDCameraZoom: 1.0,
      });
      expect(classicInner.viewRotation).toBe(0);
      expect(classicInner.viewZoom).toBeCloseTo(2.4, 2);
      classicViz.destroy();

      // 2. Constellation uses radial center-point orientation rather than beat-to-beat chord angle.
      const constIdx = VISUALIZATION_LABELS.indexOf("Constellation");
      const constViz = new JukeboxViz(createContainer(), {
        initialIndex: constIdx,
      });
      constViz.setData(data);
      constViz.setVisualPreferences({
        visualEffectMode: "0",
        useSquareBeats: false,
        useAltSeekShape: false,
        lock2DViewport: false,
        followPlayhead2D: true,
        followPlayhead2DZoom: 2.4,
        followPlayhead2DOrient: true,
        threeDCameraMode: "orbit",
        threeDCameraZoom: 1.0,
      });
      const constInner = (constViz as any).activeViz;
      // Pick a beat clearly away from the canvas center.
      const radialIdx = constInner.positions.findIndex(
        (p: { x: number; y: number }) =>
          Math.hypot(
            p.x - constInner.size.width / 2,
            p.y - constInner.size.height / 2,
          ) >= 12,
      );
      expect(radialIdx).toBeGreaterThanOrEqual(0);
      constViz.update(radialIdx, false, null);
      const rp = constInner.positions[radialIdx];
      const expectedRadial = Math.atan2(
        Math.sin(
          Math.atan2(
            rp.y - constInner.size.height / 2,
            rp.x - constInner.size.width / 2,
          ) +
            Math.PI / 2,
        ),
        Math.cos(
          Math.atan2(
            rp.y - constInner.size.height / 2,
            rp.x - constInner.size.width / 2,
          ) +
            Math.PI / 2,
        ),
      );
      expect(constInner.viewRotation).toBeCloseTo(expectedRadial, 3);
      constViz.destroy();

      // 3. 3D camera zoom scales 3D camera zoom and survives Reset View.
      const helixIdx = VISUALIZATION_LABELS.indexOf("Helix");
      const helixViz = new JukeboxViz(createContainer(), {
        initialIndex: helixIdx,
      });
      helixViz.setData(data);
      helixViz.setVisualPreferences({
        visualEffectMode: "0",
        useSquareBeats: false,
        useAltSeekShape: false,
        lock2DViewport: false,
        followPlayhead2D: false,
        threeDCameraMode: "orbit",
        threeDCameraZoom: 2.1,
      });
      const helixInner = (helixViz as any).activeViz;
      expect(helixInner.camera3D.zoom).toBeCloseTo(2.1, 2);

      // Wheel zoom overrides until Reset View restores the configured 3D zoom.
      helixInner.handleWheel({
        deltaY: -100,
        clientX: 150,
        clientY: 150,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
      expect(helixInner.camera3D.zoom).not.toBeCloseTo(2.1, 2);
      helixViz.resetViewport();
      expect(helixInner.camera3D.zoom).toBeCloseTo(2.1, 2);

      (globalThis as any).window.matchMedia = prevMatchMedia;
      helixViz.destroy();
    });

    it("builds Harmonic Orrery section planets, comet transfer arcs, and supports 3D camera orbit", () => {
      const orreryIdx = VISUALIZATION_LABELS.indexOf("Orrery");
      expect(orreryIdx).toBe(21);
      expect(isThreeDVisualization(orreryIdx)).toBe(true);

      const secA = { start: 0, duration: 4 } as any;
      const secB = { start: 4, duration: 4 } as any;
      const beats = Array.from({ length: 8 }, (_, which) => ({
        which,
        start: which,
        duration: 1,
        parent: { parent: which < 4 ? secA : secB },
        neighbors: [],
        overlappingSegments: [
          {
            start: which,
            duration: 1,
            confidence: 1,
            loudness_start: -14,
            loudness_max: which % 2 === 0 ? -6 : -12,
            loudness_max_time: 0.2,
            pitches: Array.from({ length: 12 }, (_, p) => (p === 0 ? 1 : 0.1)),
            timbre: [0, 0, 0],
            which,
          },
        ],
      }));
      const edges = [
        { id: 0, src: beats[1], dest: beats[6], distance: 4, deleted: false },
        { id: 1, src: beats[6], dest: beats[1], distance: 4, deleted: false },
      ];

      const geometry = computeViz3DGeometry("orrery", beats as any);
      expect(geometry.orrery?.planets).toHaveLength(2);
      expect(geometry.orrery?.sunPitchClass).toBe(0);
      expect(geometry.orrery?.beatPlanetIndex[0]).toBe(0);
      expect(geometry.orrery?.beatPlanetIndex[6]).toBe(1);

      const pts = createOrreryPositioner()(
        { beats: beats as any, edges: edges as any },
        300,
        300,
      );
      expect(pts).toHaveLength(8);
      for (const p of pts) {
        expect(Number.isFinite(p.x)).toBe(true);
        expect(Number.isFinite(p.y)).toBe(true);
      }

      const resolver = createOrreryControlPointResolver();
      const fwdCtrl = resolver({
        edge: edges[0] as any,
        from: pts[1],
        to: pts[6],
        fromIndex: 1,
        toIndex: 6,
        data: { beats: beats as any, edges: edges as any },
        center: { x: 150, y: 150 },
      });
      const bwdCtrl = resolver({
        edge: edges[1] as any,
        from: pts[6],
        to: pts[1],
        fromIndex: 6,
        toIndex: 1,
        data: { beats: beats as any, edges: edges as any },
        center: { x: 150, y: 150 },
      });
      expect(fwdCtrl).not.toEqual(bwdCtrl);

      const viz = new JukeboxViz(createContainer(), { initialIndex: orreryIdx });
      viz.setData({
        beats,
        beatVisits: Array(8).fill(0),
        beatColors: Array(8).fill("#4ac7ff"),
        edges,
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);
      viz.update(2, true, 0);
      const inner = (viz as any).activeViz;
      expect(inner.camera3D).toEqual(getDefaultCamera3D("orrery"));

      // projectPoint3D centers a point matching camera.target and flags points behind the camera.
      const planet1 = geometry.orrery!.planets[1];
      const centeredProj = projectPoint3D(
        planet1.center,
        { ...getDefaultCamera3D("orrery"), target: planet1.center },
        400,
        300,
      );
      expect(centeredProj.x).toBeCloseTo(200, 4);
      expect(centeredProj.y).toBeCloseTo(150, 4);
      expect(centeredProj.behindCamera).toBe(false);

      const behindProj = projectPoint3D(
        { x: 0, y: 0, z: 4 },
        { yaw: 0, pitch: 0, fov: 3.4, zoom: 1 },
        400,
        300,
      );
      expect(behindProj.behindCamera).toBe(true);

      // computeFollowTarget3D targets the beat's owning planet instead of the Sun.
      const followBeat6 = computeFollowTarget3D(
        "orrery",
        geometry.points[6],
        0,
        geometry,
        6,
      );
      expect(followBeat6.focusPlanetIndex).toBe(1);
      expect(followBeat6.zoom).toBeGreaterThan(1.5);
      expect(
        Math.hypot(
          followBeat6.target.x - planet1.center.x,
          followBeat6.target.y - planet1.center.y,
          followBeat6.target.z - planet1.center.z,
        ),
      ).toBeLessThan(0.05);

      // Switching to follow mode glides camera3D.target & zoom without marking viewport dirty.
      const cancelRaf = vi.fn();
      let rafCb: ((t: number) => void) | undefined;
      (globalThis as any).window.requestAnimationFrame = vi.fn((cb: (t: number) => void) => {
        rafCb = cb;
        return 1;
      });
      (globalThis as any).window.cancelAnimationFrame = cancelRaf;
      const onViewportChange = vi.fn();
      viz.setOnViewportChange(onViewportChange);

      viz.setVisualPreferences({
        visualEffectMode: "0",
        useSquareBeats: false,
        useAltSeekShape: false,
        lock2DViewport: false,
        threeDCameraMode: "follow",
      });
      viz.update(6, true, 2);
      (rafCb as ((t: number) => void) | undefined)?.(performance.now() + 25);
      expect(inner.camera3D.focusPlanetIndex).toBe(1);
      expect(inner.camera3D.zoom).toBeGreaterThan(1.0);
      expect(
        Math.hypot(
          inner.camera3D.target.x,
          inner.camera3D.target.y,
          inner.camera3D.target.z,
        ),
      ).toBeGreaterThan(0.01);
      expect(onViewportChange).not.toHaveBeenCalledWith(true);

      // Switching back to a beat on planet 0 shifts focusPlanetIndex cleanly.
      viz.update(1, true, 6);
      (rafCb as ((t: number) => void) | undefined)?.(performance.now() + 50);
      expect(inner.camera3D.focusPlanetIndex).toBe(0);

      // Leaving follow mode restores wide solar-system framing at origin.
      viz.setVisualPreferences({
        visualEffectMode: "0",
        useSquareBeats: false,
        useAltSeekShape: false,
        lock2DViewport: false,
        threeDCameraMode: "orbit",
      });
      expect(inner.camera3D.focusPlanetIndex).toBeNull();
      expect(inner.camera3D.target).toEqual({ x: 0, y: 0, z: 0 });
      expect(inner.camera3D.zoom).toBe(getDefaultCamera3D("orrery").zoom);
      viz.destroy();
    });

    it("projects Rhythm Highway notes, renders idle/predicted forks, and seeks approaching beats on click", () => {
      const highwayIdx = VISUALIZATION_LABELS.indexOf("Highway");
      expect(highwayIdx).toBe(22);

      const beats = Array.from({ length: 12 }, (_, which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [] as any[],
        overlappingSegments: [
          {
            start: which,
            duration: 1,
            confidence: 1,
            loudness_start: -14,
            loudness_max: -8,
            loudness_max_time: 0.2,
            pitches: Array.from({ length: 12 }, (_, p) => (p === which % 12 ? 1 : 0.05)),
            timbre: [0, 0, 0],
            which,
          },
        ],
      }));
      const edges = [
        { id: 0, src: beats[2], dest: beats[8], distance: 3, deleted: false },
      ];
      beats[2].neighbors = [edges[0] as any];

      const bounds = getHighwayBounds(400, 320);
      const hitNote = projectHighwayNote(0, 2, bounds);
      const aheadNote = projectHighwayNote(10, 2, bounds);
      const qBefore = projectHighwayNote(0.25, 2, bounds);
      const qAfter = projectHighwayNote(-0.25, 2, bounds);
      expect(hitNote.visible).toBe(true);
      expect(hitNote.y).toBeCloseTo(bounds.hitY, 4);
      expect(aheadNote.y).toBeLessThan(hitNote.y);
      expect(qBefore.y).toBeLessThan(hitNote.y);
      expect(qAfter.y).toBeGreaterThan(hitNote.y);
      expect(projectHighwayNote(-1.5, 2, bounds).visible).toBe(false);
      expect(projectHighwayNote(30, 0, bounds).visible).toBe(false);

      const layout = computeHighwayLayout(beats as any);
      expect(layout.lanes).toHaveLength(12);
      const pts = createHighwayPositioner()(
        { beats: beats as any, edges: edges as any },
        400,
        320,
      );
      expect(pts).toHaveLength(12);

      const viz = new JukeboxViz(createContainer(), { initialIndex: highwayIdx });
      const onSelect = vi.fn();
      viz.setOnSelect(onSelect);
      viz.setData({
        beats,
        beatVisits: Array(12).fill(0),
        beatColors: Array(12).fill("#4ac7ff"),
        edges,
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);
      // Idle preview draws beat 0..24 even before update(); predictedJumps renders fork.
      viz.setPredictedJumps([{ fromIndex: 2, toIndex: 8, edgeId: 0 }]);
      viz.update(1, true, 0);

      const inner = (viz as any).activeViz;
      const targetNote = projectHighwayNote(4, layout.lanes[5], getHighwayBounds(300, 300));
      inner.handleCanvasClick({
        clientX: targetNote.x,
        clientY: targetNote.y,
        shiftKey: false,
      } as MouseEvent);
      expect(onSelect).toHaveBeenCalledWith(5);
      viz.destroy();
    });

    it("scrolls Rhythm Highway smoothly with audio time, freezes on pause, and respects reduced motion", () => {
      const highwayIdx = VISUALIZATION_LABELS.indexOf("Highway");
      const classicIdx = VISUALIZATION_LABELS.indexOf("Classic");
      const beats = Array.from({ length: 12 }, (_, which) => ({
        which,
        start: which,
        duration: 1,
        neighbors: [] as any[],
        overlappingSegments: [],
      }));
      const layout = computeHighwayLayout(beats as any);

      const win = (globalThis as any).window;
      const origRaf = win.requestAnimationFrame;
      const origCancelRaf = win.cancelAnimationFrame;
      const origMatchMedia = win.matchMedia;
      let nextRafId = 1;
      const rafMock = vi.fn(() => nextRafId++);
      const cancelRafMock = vi.fn();
      let reducedMotion = false;

      win.requestAnimationFrame = rafMock;
      win.cancelAnimationFrame = cancelRafMock;
      win.matchMedia = vi.fn(() => ({ matches: reducedMotion }));

      try {
        const viz = new JukeboxViz(createContainer(), { initialIndex: classicIdx });
        const onSelect = vi.fn();
        viz.setOnSelect(onSelect);
        viz.setData({
          beats,
          beatVisits: Array(12).fill(0),
          beatColors: Array(12).fill("#4ac7ff"),
          edges: [],
          lastBranchPoint: -1,
          anchorEdgeId: null,
          userAnchorEdgeId: null,
        } as any);
        viz.update(1, false, 0);
        viz.setPlaybackMotion({ playing: true, currentTime: 1.5, playbackRate: 1 });

        // Switching into Highway while playing carries over playbackMotion and starts RAF scroll.
        rafMock.mockClear();
        viz.setActiveIndex(highwayIdx);
        expect(rafMock).toHaveBeenCalled();

        const inner = (viz as any).activeViz;
        const focusBeat = inner.resolveHighwayFocusBeat(performance.now());
        expect(focusBeat).toBeGreaterThanOrEqual(1.49);
        expect(focusBeat).toBeLessThan(1.7);

        // Hit-testing follows the fractionally shifted position (delta = 5 - focusBeat).
        const shiftedNote = projectHighwayNote(
          5 - focusBeat,
          layout.lanes[5],
          getHighwayBounds(300, 300),
        );
        inner.handleCanvasClick({
          clientX: shiftedNote.x,
          clientY: shiftedNote.y,
          shiftKey: false,
        } as MouseEvent);
        expect(onSelect).toHaveBeenCalledWith(5);

        // Pausing freezes at the anchored time and stops scheduling Highway scroll RAF.
        rafMock.mockClear();
        viz.setPlaybackMotion({ playing: false, currentTime: 1.5, playbackRate: 1 });
        expect(inner.resolveHighwayFocusBeat(performance.now() + 500)).toBeCloseTo(1.5, 4);
        expect(rafMock).not.toHaveBeenCalled();

        // Reduced motion snaps to integer currentIndex and does not schedule scroll RAF.
        reducedMotion = true;
        rafMock.mockClear();
        viz.setPlaybackMotion({ playing: true, currentTime: 1.5, playbackRate: 1 });
        expect(inner.resolveHighwayFocusBeat(performance.now())).toBe(1);
        expect(rafMock).not.toHaveBeenCalled();

        viz.destroy();
      } finally {
        win.requestAnimationFrame = origRaf;
        win.cancelAnimationFrame = origCancelRaf;
        win.matchMedia = origMatchMedia;
      }
    });

    it("tracks live edge traversals in River Delta and clears them on reset", () => {
      const riverIdx = VISUALIZATION_LABELS.indexOf("River");
      expect(riverIdx).toBe(23);

      const secA = { start: 0, duration: 4 } as any;
      const secB = { start: 4, duration: 4 } as any;
      const beats = Array.from({ length: 8 }, (_, which) => ({
        which,
        start: which,
        duration: 1,
        parent: { parent: which < 4 ? secA : secB },
        neighbors: [],
        overlappingSegments: [],
      }));
      const edges = [
        { id: 0, src: beats[2], dest: beats[6], distance: 4, deleted: false },
      ];

      const riverLayout = computeRiverLayout(beats as any);
      expect(riverLayout.sectionCount).toBe(2);
      expect(riverLayout.nx[0]).toBeLessThan(riverLayout.nx[7]);
      const pts = createRiverPositioner()(
        { beats: beats as any, edges: edges as any },
        400,
        300,
      );
      expect(pts).toHaveLength(8);

      const viz = new JukeboxViz(createContainer(), { initialIndex: riverIdx });
      const visits = Array(8).fill(0);
      viz.setData({
        beats,
        beatVisits: visits,
        beatColors: Array(8).fill("#4ac7ff"),
        edges,
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
      } as any);

      visits[0] = 1;
      viz.update(0, false, null);
      visits[1] = 1;
      viz.update(1, false, 0);
      visits[6] = 1;
      viz.update(6, true, 1);

      const inner = (viz as any).activeViz;
      expect(inner.traversedEdgeCounts.get("1:6")).toBe(1);
      expect(inner.recentTrail).toEqual([0, 1, 6]);

      viz.reset();
      expect(inner.traversedEdgeCounts.size).toBe(0);
      expect(inner.recentTrail).toEqual([]);
      viz.destroy();
    });

    it("supports all 8 multi-song visualizers, separates 3D Focus/window behavior, and preserves single-song activeIndex", () => {
      expect(MULTI_TRACK_VISUALIZATION_LABELS).toEqual([
        "Lanes",
        "Turntables",
        "Chord Wheel",
        "Matrix",
        "Highway",
        "Orrery",
        "Acoustic Cloud",
        "Multi-Highway",
      ]);
      expect(getMultiTrackVisualizationDimension(0)).toBe("2D");
      expect(isThreeDMultiTrackVisualization(5)).toBe(true);
      expect(isThreeDMultiTrackVisualization(6)).toBe(true);
      expect(multiTrackVisualizationSeparatesPairedEdges(0)).toBe(true);
      expect(multiTrackVisualizationSeparatesPairedEdges(3)).toBe(true);
      expect(getMultiTrackVisualizationDescription(1)).toBeTruthy();

      const beats = Array.from({ length: 12 }, (_, which) => {
        const trackIndex = which < 6 ? 0 : 1;
        const localWhich = which < 6 ? which : which - 6;
        return {
          which,
          localWhich,
          trackIndex,
          trackBeatCount: 6,
          start: which,
          duration: 1,
          neighbors: [] as any[],
          overlappingSegments: [
            {
              start: which,
              duration: 1,
              confidence: 1,
              loudness_start: -14,
              loudness_max: -8,
              loudness_max_time: 0.2,
              pitches: Array.from({ length: 12 }, (_, p) =>
                p === (trackIndex * 4 + localWhich) % 12 ? 1 : 0.05,
              ),
              timbre: [trackIndex * 10, localWhich * 2, 0],
              which,
            },
          ],
        };
      });
      const edges = [
        { id: 0, src: beats[1], dest: beats[4], distance: 2, deleted: false },
        { id: 1, src: beats[2], dest: beats[8], distance: 3, deleted: false },
      ];
      beats[2].neighbors = [edges[1] as any];
      const tracks = [
        {
          trackIndex: 0,
          title: "Mischievous Function Extended Mix",
          duration: 6,
          tempo: 120,
          tempoRatio: 1,
          startTimeOffset: 0,
          startBeatIndex: 0,
          beatCount: 6,
        },
        {
          trackIndex: 1,
          title: "Song Beta",
          duration: 6,
          tempo: 124,
          tempoRatio: 1,
          startTimeOffset: 6,
          startBeatIndex: 6,
          beatCount: 6,
        },
      ];

      const viz = new JukeboxViz(createContainer(), { initialIndex: 1 });
      expect(viz.getMultiTrackCount()).toBe(8);
      viz.setData({
        beats: beats as any,
        beatVisits: Array(12).fill(1),
        beatColors: Array(12).fill("#4ac7ff"),
        edges: edges as any,
        lastBranchPoint: -1,
        anchorEdgeId: 1,
        userAnchorEdgeId: null,
        putBackAnchorEdgeId: null,
        tracks,
      });
      viz.setPredictedJumps([{ fromIndex: 2, toIndex: 8, edgeId: 1 }]);
      viz.update(2, true, 1);

      // Cycle cleanly through every multi-song mode (2D + 3D).
      for (let mIdx = 0; mIdx < viz.getMultiTrackCount(); mIdx += 1) {
        viz.setActiveMultiTrackIndex(mIdx);
        expect((viz as any).activeViz).not.toBeNull();
      }

      // Multi-Highway renders Rock Band-style side-by-side angled decks, syncs standby
      // decks toward predicted jump landings, and seeks across any deck on click.
      const bandMultiIdx = MULTI_TRACK_VISUALIZATION_LABELS.indexOf("Multi-Highway");
      const bandLayout = computeHighwayLayout(beats as any);
      const bandDecks = computeMultiBandHighwayDecks(beats as any, tracks, 600, 320);
      expect(bandDecks).toHaveLength(2);
      expect(bandDecks[0].botCx).toBeLessThan(bandDecks[1].botCx);
      expect(bandDecks[0].topCx).toBeGreaterThan(bandDecks[0].botCx);
      expect(bandDecks[1].topCx).toBeLessThan(bandDecks[1].botCx);
      const bandHit = projectBandHighwayNote(0, bandLayout.lanes[8], bandDecks[1]);
      expect(bandHit.y).toBeCloseTo(bandDecks[1].hitY, 4);

      const syncedFocus = resolveBandDeckFocusBeat(
        bandDecks[1],
        0,
        2,
        tracks[0],
        beats as any,
        [{ fromIndex: 2, toIndex: 8, edgeId: 1 }],
      );
      expect(syncedFocus).toBeCloseTo(8, 4);

      const onSelectBand = vi.fn();
      viz.setOnSelect(onSelectBand);
      viz.setActiveMultiTrackIndex(bandMultiIdx);
      const bandInner = (viz as any).activeViz;
      const innerDecks = computeMultiBandHighwayDecks(beats as any, tracks, 300, 300);
      const deck2Note = projectBandHighwayNote(1, bandLayout.lanes[9], innerDecks[1]);
      bandInner.handleCanvasClick({
        clientX: deck2Note.x,
        clientY: deck2Note.y,
        shiftKey: false,
      } as MouseEvent);
      expect(onSelectBand).toHaveBeenCalledWith(9);

      // Multi-song Highway clamps the beat window to the active track's slice.
      const highwayMultiIdx = MULTI_TRACK_VISUALIZATION_LABELS.indexOf("Highway");
      viz.setActiveMultiTrackIndex(highwayMultiIdx);
      const win = resolveTrackBeatWindow(beats as any, tracks, 2, 2.5);
      expect(win?.trackIndex).toBe(0);
      expect(win?.endBeat).toBe(5);

      // Multi-song 3D Orrery and Acoustic Cloud compute valid geometry and Follow targets.
      const orreryGeo = computeViz3DGeometry("multi-orrery", beats as any, tracks);
      expect(orreryGeo.multiOrrery?.systems).toHaveLength(2);
      expect(orreryGeo.multiOrrery?.systems[0].label).toBe(
        "Mischievous Function Extended Mix",
      );
      expect(orreryGeo.multiOrrery?.planets.length).toBeGreaterThanOrEqual(2);
      const cloudGeo = computeViz3DGeometry("multi-cloud", beats as any, tracks);
      expect(cloudGeo.multiCloud?.clusters).toHaveLength(2);
      expect(cloudGeo.multiCloud?.clusters[0].label).toBe(
        "Mischievous Function Extended Mix",
      );
      expect(Number.isFinite(cloudGeo.points[0].x)).toBe(true);

      const moFollow = computeFollowTarget3D(
        "multi-orrery",
        orreryGeo.points[8],
        0,
        orreryGeo,
        8,
      );
      expect(moFollow.zoom).toBeGreaterThan(1.5);
      const mcFollow = computeFollowTarget3D(
        "multi-cloud",
        cloudGeo.points[8],
        0,
        cloudGeo,
        8,
      );
      expect(mcFollow.zoom).toBeGreaterThan(1.1);

      // Exiting multi-track mode restores single-song activeIndex (`1`).
      viz.setData({
        beats: beats.slice(0, 6) as any,
        beatVisits: Array(6).fill(0),
        beatColors: Array(6).fill("#4ac7ff"),
        edges: [edges[0] as any],
        lastBranchPoint: -1,
        anchorEdgeId: null,
        userAnchorEdgeId: null,
        putBackAnchorEdgeId: null,
      });
      expect((viz as any).multiTrackMode).toBe(false);
      expect((viz as any).activeIndex).toBe(1);
      viz.destroy();
    });

    it("expands rendered beat count at 2x/4x visualDensity, maps clicks back to 1x beats, and toggles sub-beat snap", () => {
      const galaxyIdx = VISUALIZATION_LABELS.indexOf("Galaxy");
      const viz = new JukeboxViz(createContainer(), { initialIndex: galaxyIdx });
      const onSelect = vi.fn();
      viz.setOnSelect(onSelect);

      const beats = Array.from({ length: 10 }, (_, which) => ({
        which,
        start: which * 0.5,
        duration: 0.5,
        overlappingSegments: [],
        neighbors: [],
        allNeighbors: [],
      }));
      const edge = {
        id: 7,
        src: beats[6],
        dest: beats[2],
        distance: 10,
        deleted: false,
      };
      (beats[6].neighbors as any[]).push(edge);
      (beats[6].allNeighbors as any[]).push(edge);

      viz.setData({
        beats: beats as any,
        beatVisits: Array(10).fill(0),
        beatColors: Array(10).fill("#4ac7ff"),
        edges: [edge as any],
        lastBranchPoint: 6,
        anchorEdgeId: 7,
        userAnchorEdgeId: null,
        putBackAnchorEdgeId: null,
        visualSubbeats: {
          subdivisions: 4,
          items: Array.from({ length: 40 }, (_, idx) => {
            const pitches = Array(12).fill(0);
            pitches[idx % 12] = 1;
            return {
              loudness_start: -20,
              loudness_max: -12,
              pitches,
              timbre: [10, 5, -2, 1],
            };
          }),
        },
      });

      const inner = (viz as any).activeViz;
      expect(inner.positions).toHaveLength(10);

      // Switching live to 4x expands visual positions to 40 while keeping raw beat count 10.
      viz.setVisualPreferences({
        visualEffectMode: "0",
        useSquareBeats: false,
        useAltSeekShape: false,
        visualDensity: 4,
        subBeatSnap: false,
      });
      expect(inner.positions).toHaveLength(40);
      expect(inner.data.edges[0].src.which).toBe(24);
      expect(inner.data.edges[0].dest.which).toBe(8);

      // Update with raw beat 3 snaps to visual index 12 (3 * 4) when subBeatSnap is off.
      viz.update(3, false, 2);
      expect(inner.currentIndex).toBe(12);

      // Clicking visual beat 14 (inside raw beat 3) selects raw beat 3.
      const pt = inner.positions[14];
      inner.handleCanvasClick({
        clientX: pt.x,
        clientY: pt.y,
      } as MouseEvent);
      expect(onSelect).toHaveBeenCalledWith(3);

      // Enabling subBeatSnap while mid-beat snaps to the corresponding discrete sub-beat slot.
      viz.setPlaybackMotion({
        playing: true,
        currentTime: 3 * 0.5 + 0.3, // 60% into beat 3 -> sub-step 2 of 4 -> visual index 14
        playbackRate: 1,
      });
      viz.setVisualPreferences({
        visualEffectMode: "0",
        useSquareBeats: false,
        useAltSeekShape: false,
        visualDensity: 4,
        subBeatSnap: true,
      });
      expect(inner.currentIndex).toBe(14);

      // Disabling subBeatSnap returns playhead cleanly to primary 1x beat slot (12).
      viz.setVisualPreferences({
        visualEffectMode: "0",
        useSquareBeats: false,
        useAltSeekShape: false,
        visualDensity: 4,
        subBeatSnap: false,
      });
      expect(inner.currentIndex).toBe(12);

      viz.destroy();
    });

    it("computes 3D Acoustic Manifold PCA geometry, section clusters, and renders birdsong comet overlay", () => {
      const manifoldIdx = VISUALIZATION_LABELS.indexOf("Manifold");
      expect(manifoldIdx).toBeGreaterThanOrEqual(24);
      expect(isThreeDVisualization(manifoldIdx)).toBe(true);

      const secA = { start: 0, duration: 2 } as any;
      const secB = { start: 2, duration: 2 } as any;
      const secC = { start: 4, duration: 2 } as any;
      const sections = [secA, secB, secC];

      const beats = Array.from({ length: 12 }, (_, which) => {
        const pitches = new Array<number>(12).fill(0);
        pitches[(which * 3) % 12] = 1;
        return {
          which,
          start: which * 0.5,
          duration: 0.5,
          confidence: 0.9,
          parent: { parent: sections[Math.floor(which / 4)] },
          overlappingSegments: [
            {
              start: which * 0.5,
              duration: 0.5,
              loudness_max: -24 + (which % 4) * 5,
              loudness_start: -26 + (which % 4) * 5,
              pitches,
              timbre: [which * 4 - 20, Math.sin(which) * 15, Math.cos(which) * 10, 0],
            },
          ],
          neighbors: [],
          allNeighbors: [],
        };
      });

      const geometry = computeViz3DGeometry("manifold", beats as any);
      expect(geometry.points).toHaveLength(12);
      expect(geometry.manifold?.clusters).toHaveLength(3);
      for (const pt of geometry.points) {
        expect(Number.isFinite(pt.x)).toBe(true);
        expect(Number.isFinite(pt.y)).toBe(true);
        expect(Number.isFinite(pt.z)).toBe(true);
      }

      const follow = computeFollowTarget3D(
        "manifold",
        geometry.points[4],
        0.5,
        geometry,
        4,
      );
      expect(follow.zoom).toBeCloseTo(1.52);

      const edge = {
        id: 1,
        src: beats[10],
        dest: beats[2],
        distance: 8,
        deleted: false,
      };
      (beats[10].neighbors as any[]).push(edge);

      const viz = new JukeboxViz(createContainer(), { initialIndex: manifoldIdx });
      viz.setData({
        beats: beats as any,
        edges: [edge as any],
        lastBranchPoint: 10,
        anchorEdgeId: 1,
        userAnchorEdgeId: null,
        putBackAnchorEdgeId: null,
        beatVisits: new Array(12).fill(0),
        beatColors: new Array(12).fill("#4ac7ff"),
      });
      viz.setVisible(true);
      viz.update(0, false, null);
      viz.update(1, false, null);
      viz.update(2, false, null);
      viz.update(3, true, edge as any);
      expect(viz.getCount()).toBe(VISUALIZATION_LABELS.length);
      viz.destroy();
    });
  });
});
