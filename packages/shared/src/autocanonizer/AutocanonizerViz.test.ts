import { beforeEach, describe, expect, it, vi } from "vitest";
import { AutocanonizerViz } from "./AutocanonizerViz";
import { buildAutocanonizerVoiceTimeline } from "./autocanonizerRenderers";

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
    globalAlpha: 1,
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
  (globalThis as any).window = {
    devicePixelRatio: 1,
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
  };
  (globalThis as any).document = {
    documentElement: {},
    createElement: (tag: string) => {
      if (tag === "canvas") {
        return createMockCanvas(ctx);
      }
      return {};
    },
  } as Document;
}

function createContainer() {
  return {
    append: vi.fn(),
    getBoundingClientRect: () => ({ width: 300, height: 300 }),
  } as unknown as HTMLElement;
}

describe("AutocanonizerViz", () => {
  beforeEach(() => {
    setMockDocument();
  });

  it("toggles visibility", () => {
    const container = createContainer();
    const viz = new AutocanonizerViz(container);
    viz.setVisible(false);
    const inner = viz as unknown as { baseCanvas: HTMLCanvasElement; overlayCanvas: HTMLCanvasElement };
    expect(inner.baseCanvas.style.display).toBe("none");
    expect(inner.overlayCanvas.style.display).toBe("none");
  });

  it("accepts layout updates", () => {
    const container = createContainer();
    const viz = new AutocanonizerViz(container);
    const beatA = {
      which: 0,
      start: 0,
      duration: 1,
      volume: 0.5,
      median_volume: 0.5,
      color: "#fff",
      section: 0,
    } as any;
    const beatB = {
      which: 1,
      start: 1,
      duration: 1,
      volume: 0.5,
      median_volume: 0.5,
      color: "#fff",
      section: 1,
    } as any;
    beatA.other = beatB;
    beatA.otherGain = 1;
    beatB.other = beatA;
    beatB.otherGain = 1;
    viz.setData(
      [beatA, beatB],
      2,
      [
        { start: 0, duration: 1 },
        { start: 1, duration: 1 },
      ]
    );
    const inner = viz as unknown as { beats: unknown[] };
    expect(inner.beats.length).toBe(2);
  });

  it("keeps section strips below beats while branches track the cursor line", () => {
    const container = createContainer();
    const viz = new AutocanonizerViz(container);
    viz.setVisible(true);
    const beats = Array.from({ length: 4 }, (_, which) => ({
      which,
      start: which,
      duration: 1,
      volume: 1,
      median_volume: 1,
      color: "rgb(255, 255, 255)",
      section: which,
      otherGain: 1,
    })) as any[];
    beats[0].other = beats[0];
    beats[1].other = beats[3];
    beats[2].other = beats[1];
    beats[3].other = beats[2];
    viz.setData(
      beats,
      4,
      beats.map((beat) => ({ start: beat.start, duration: beat.duration })),
    );
    const inner = viz as unknown as {
      layoutMetrics: { topPad: number; height: number; tileHeight: number; vPad: number };
      layouts: Array<{ y: number; height: number }>;
      connections: Array<{ startY: number; cy: number } | null>;
      baseCtx: CanvasRenderingContext2D;
    };
    const sectionY =
      inner.layoutMetrics.topPad +
      inner.layoutMetrics.tileHeight -
      inner.layoutMetrics.vPad;
    const branchCursorY = sectionY + 16 - 8 / 2;
    const maxBeatBottom = Math.max(
      ...inner.layouts.map((layout) => layout.y + layout.height),
    );
    const branches = inner.connections.filter(
      (c): c is { startY: number; cy: number } => Boolean(c),
    );
    const branch = branches[0];
    const deepestApex = Math.max(
      ...branches.map((c) => 0.5 * (c.startY + c.cy)),
    );
    const bottomY = inner.layoutMetrics.topPad + inner.layoutMetrics.height;
    // The drawn arc at i=1 has |delta|=2 while maxDelta=3 (from skipped i=0).
    const expectedApex = branchCursorY + (2 / 3) * (bottomY - 10 - branchCursorY);
    expect(maxBeatBottom).toBeCloseTo(sectionY, 5);
    expect(branch?.startY).toBeCloseTo(branchCursorY, 5);
    expect(deepestApex).toBeCloseTo(expectedApex, 5);
    expect(deepestApex).toBeLessThan(bottomY - 10);
    expect(inner.baseCtx.fillStyle).toBe("hsl(141, 80%, 55%)");
  });

  it("tracks current index updates", () => {
    const container = createContainer();
    const viz = new AutocanonizerViz(container);
    const beat = {
      which: 0,
      start: 0,
      duration: 1,
      volume: 0.5,
      median_volume: 0.5,
      color: "#fff",
      section: 0,
    } as any;
    beat.other = beat;
    beat.otherGain = 1;
    viz.setData([beat], 1, [{ start: 0, duration: 1 }]);
    viz.setCurrentIndex(0, false);
    const inner = viz as unknown as { currentIndex: number };
    expect(inner.currentIndex).toBe(0);
  });

  it("renders upright top beats and upside-down bottom beats with upward arcs in dual mode", () => {
    const container = createContainer();
    const viz = new AutocanonizerViz(container);
    viz.setVisible(true);

    const otherBeats = Array.from({ length: 4 }, (_, which) => ({
      which,
      start: which * 0.5,
      duration: 0.5,
      volume: 1,
      median_volume: 1,
      color: "rgb(200, 200, 200)",
      section: which,
      otherGain: 1,
    })) as any[];
    otherBeats.forEach((beat) => {
      beat.other = beat;
    });

    const mainBeats = Array.from({ length: 4 }, (_, which) => ({
      which,
      start: which,
      duration: 1,
      volume: 1,
      median_volume: 1,
      color: "rgb(100, 150, 255)",
      section: which,
      otherGain: 1,
    })) as any[];
    mainBeats[0].other = otherBeats[0];
    mainBeats[1].other = otherBeats[3];
    mainBeats[2].other = otherBeats[1];
    mainBeats[3].other = otherBeats[2];

    viz.setDualData(
      mainBeats,
      4,
      mainBeats.map((beat) => ({ start: beat.start, duration: beat.duration })),
      otherBeats,
      2,
      otherBeats.map((beat) => ({ start: beat.start, duration: beat.duration })),
    );

    const inner = viz as unknown as {
      layoutMetrics: { mainSectionY: number; otherSectionY: number; otherBaseY: number };
      layouts: Array<{ y: number; height: number }>;
      otherLayouts: Array<{ x: number; y: number; width: number; height: number }>;
      connections: Array<{ startY: number; cy: number } | null>;
    };

    const { mainSectionY, otherSectionY, otherBaseY } = inner.layoutMetrics;
    expect(otherSectionY).toBeGreaterThan(mainSectionY);
    for (const layout of inner.layouts) {
      expect(layout.y + layout.height).toBeCloseTo(mainSectionY, 5);
    }
    for (const layout of inner.otherLayouts) {
      expect(layout.y).toBeCloseTo(otherBaseY, 5);
      expect(layout.y + layout.height).toBeGreaterThan(otherBaseY);
    }

    const branch = inner.connections.find(Boolean);
    expect(branch).toBeTruthy();
    expect(branch!.startY).toBeGreaterThan(mainSectionY);
    expect(branch!.cy).toBeLessThan(branch!.startY);

    const onSelect = vi.fn();
    viz.setOnSelect(onSelect);
    const clickTarget = inner.otherLayouts[3];
    const clickHandler = (viz as unknown as { handleClick: (event: MouseEvent) => void })
      .handleClick;
    clickHandler({
      clientX: clickTarget.x + clickTarget.width / 2,
      clientY: clickTarget.y + clickTarget.height / 2,
    } as MouseEvent);
    expect(onSelect).toHaveBeenCalledWith(1);
  });

  it("renders downward green arcs and upward gold arcs in 4-voice quad mode", () => {
    const container = createContainer();
    const viz = new AutocanonizerViz(container);
    viz.setVisible(true);

    const otherBeats = Array.from({ length: 4 }, (_, which) => ({
      which,
      start: which,
      duration: 1,
      volume: 1,
      median_volume: 1,
      color: "rgb(255, 191, 79)",
      section: which,
      otherGain: 1,
    })) as any[];
    otherBeats.forEach((beat) => {
      beat.other = beat;
    });

    const mainBeats = Array.from({ length: 4 }, (_, which) => ({
      which,
      start: which,
      duration: 1,
      volume: 1,
      median_volume: 1,
      color: "rgb(79, 143, 255)",
      section: which,
      otherGain: 1,
      pink: otherBeats[which],
      pinkGain: 1,
      gold: otherBeats[(which + 2) % 4],
      goldGain: 1,
    })) as any[];
    mainBeats[0].other = mainBeats[0];
    mainBeats[1].other = mainBeats[3];
    mainBeats[2].other = mainBeats[1];
    mainBeats[3].other = mainBeats[2];
    mainBeats[1].gold = otherBeats[3];
    mainBeats[2].gold = otherBeats[0];

    viz.setDualData(
      mainBeats,
      4,
      mainBeats.map((beat) => ({ start: beat.start, duration: beat.duration })),
      otherBeats,
      4,
      otherBeats.map((beat) => ({ start: beat.start, duration: beat.duration })),
      true,
    );

    const inner = viz as unknown as {
      connections: Array<{ startY: number; cy: number } | null>;
      goldConnections: Array<{ startY: number; cy: number } | null>;
    };
    const greenArc = inner.connections.find(Boolean);
    const goldArc = inner.goldConnections.find(Boolean);
    expect(greenArc).toBeTruthy();
    expect(goldArc).toBeTruthy();
    // Green arcs curve downward from Song 1; Gold arcs curve upward from Song 2.
    expect(greenArc!.cy).toBeGreaterThan(greenArc!.startY);
    expect(goldArc!.cy).toBeLessThan(goldArc!.startY);
  });

  it("scales dual-lane widths proportionally to the longer track duration", () => {
    const container = createContainer();
    const viz = new AutocanonizerViz(container);
    viz.setVisible(true);

    const makeBeats = (count: number, dur: number) =>
      Array.from({ length: count }, (_, which) => ({
        which,
        start: which * dur,
        duration: dur,
        volume: 1,
        median_volume: 1,
        color: "#fff",
        section: 0,
        otherGain: 1,
      })) as any[];

    const mainBeats = makeBeats(4, 1); // 4s total
    const otherBeats = makeBeats(2, 1); // 2s total (half length)
    mainBeats.forEach((b, i) => {
      b.other = otherBeats[i % 2];
    });
    otherBeats.forEach((b) => {
      b.other = b;
    });

    viz.setDualData(
      mainBeats,
      4,
      [{ start: 0, duration: 4 }],
      otherBeats,
      2,
      [{ start: 0, duration: 2 }],
    );

    const inner = viz as unknown as {
      layouts: Array<{ x: number; width: number }>;
      otherLayouts: Array<{ x: number; width: number }>;
    };
    const mainEnd =
      inner.layouts[inner.layouts.length - 1].x +
      inner.layouts[inner.layouts.length - 1].width;
    const otherEnd =
      inner.otherLayouts[inner.otherLayouts.length - 1].x +
      inner.otherLayouts[inner.otherLayouts.length - 1].width;
    const mainSpan = mainEnd - inner.layouts[0].x;
    const otherSpan = otherEnd - inner.otherLayouts[0].x;
    expect(otherSpan / mainSpan).toBeCloseTo(0.5, 2);
  });

  it("renders downward gold arcs and finish-out cursors in single-song 3-voice trio mode", () => {
    const container = createContainer();
    const viz = new AutocanonizerViz(container);
    viz.setVisible(true);

    const beats = Array.from({ length: 4 }, (_, which) => ({
      which,
      start: which,
      duration: 1,
      volume: 1,
      median_volume: 1,
      color: "rgb(255, 255, 255)",
      section: which,
      otherGain: 1,
      goldGain: which === 1 ? 0 : 1,
    })) as any[];
    beats[0].other = beats[0];
    beats[1].other = beats[2];
    beats[2].other = beats[3];
    beats[3].other = beats[1];
    beats[0].gold = beats[2];
    beats[1].gold = beats[1];
    beats[2].gold = beats[0];
    beats[3].gold = beats[2];

    viz.setData(
      beats,
      4,
      beats.map((beat) => ({ start: beat.start, duration: beat.duration })),
      true,
    );

    const inner = viz as unknown as {
      connections: Array<{ startY: number; cy: number } | null>;
      goldConnections: Array<{ startY: number; cy: number } | null>;
      forcedOtherIndex: number | null;
      forcedGoldIndex: number | null;
      inFinishOut: boolean;
    };
    const greenArc = inner.connections.find(Boolean);
    const goldArc = inner.goldConnections.find(Boolean);
    expect(greenArc).toBeTruthy();
    expect(goldArc).toBeTruthy();
    expect(goldArc!.cy).toBeGreaterThan(goldArc!.startY);
    // Muted beat 1 suppresses gold arcs touching it.
    expect(inner.goldConnections[0]).toBeNull();
    expect(inner.goldConnections[1]).toBeNull();

    viz.setFinishOutIndices(2, 3);
    expect(inner.inFinishOut).toBe(true);
    expect(inner.forcedOtherIndex).toBe(2);
    expect(inner.forcedGoldIndex).toBe(3);

    viz.setFinishOutIndices(null, 3);
    expect(inner.forcedOtherIndex).toBeNull();
    expect(inner.forcedGoldIndex).toBe(3);
  });

  it("renders downward pink arcs and finish-out cursors in single-song 4-voice mode", () => {
    const container = createContainer();
    const viz = new AutocanonizerViz(container);
    viz.setVisible(true);

    const beats = Array.from({ length: 4 }, (_, which) => ({
      which,
      start: which,
      duration: 1,
      volume: 1,
      median_volume: 1,
      color: "rgb(255, 255, 255)",
      section: which,
      otherGain: 1,
      goldGain: 1,
      pinkGain: which === 1 ? 0 : 1,
    })) as any[];
    beats[0].other = beats[0];
    beats[1].other = beats[2];
    beats[2].other = beats[3];
    beats[3].other = beats[1];
    beats[0].gold = beats[2];
    beats[1].gold = beats[0];
    beats[2].gold = beats[3];
    beats[3].gold = beats[1];
    beats[0].pink = beats[3];
    beats[1].pink = beats[1];
    beats[2].pink = beats[0];
    beats[3].pink = beats[2];

    viz.setData(
      beats,
      4,
      beats.map((beat) => ({ start: beat.start, duration: beat.duration })),
      4,
    );

    const inner = viz as unknown as {
      goldConnections: Array<{ startY: number; cy: number } | null>;
      pinkConnections: Array<{ startY: number; cy: number } | null>;
      forcedOtherIndex: number | null;
      forcedGoldIndex: number | null;
      forcedPinkIndex: number | null;
      inFinishOut: boolean;
    };
    const pinkArc = inner.pinkConnections.find(Boolean);
    expect(inner.goldConnections.find(Boolean)).toBeTruthy();
    expect(pinkArc).toBeTruthy();
    expect(pinkArc!.cy).toBeGreaterThan(pinkArc!.startY);
    // Muted pink on beat 1 suppresses pink arcs touching beat 1.
    expect(inner.pinkConnections[0]).toBeNull();
    expect(inner.pinkConnections[1]).toBeNull();

    viz.setFinishOutIndices(2, 3, 1);
    expect(inner.inFinishOut).toBe(true);
    expect(inner.forcedOtherIndex).toBe(2);
    expect(inner.forcedGoldIndex).toBe(3);
    expect(inner.forcedPinkIndex).toBe(1);
  });

  it("renders 8-voice octuple arcs on both lanes and clears them when downgrading", () => {
    const container = createContainer();
    const viz = new AutocanonizerViz(container);
    viz.setVisible(true);

    const otherBeats = Array.from({ length: 4 }, (_, which) => ({
      which,
      start: which,
      duration: 1,
      volume: 1,
      median_volume: 1,
      color: "rgb(255, 191, 79)",
      section: which,
      otherGain: 1,
    })) as any[];
    otherBeats.forEach((beat) => {
      beat.other = beat;
    });

    const mainBeats = Array.from({ length: 4 }, (_, which) => ({
      which,
      start: which,
      duration: 1,
      volume: 1,
      median_volume: 1,
      color: "rgb(79, 143, 255)",
      section: which,
      otherGain: 1,
      pink: otherBeats[which],
      pinkGain: 1,
      gold: otherBeats[(which + 2) % 4],
      goldGain: 1,
      violet: undefined as any,
      violetGain: 1,
      aqua: undefined as any,
      aquaGain: 1,
      red: otherBeats[(which * 2 + 1) % 4],
      redGain: 1,
      lime: otherBeats[(which + 1) % 4],
      limeGain: which === 1 ? 0 : 1,
    })) as any[];
    mainBeats[0].other = mainBeats[0];
    mainBeats[1].other = mainBeats[3];
    mainBeats[2].other = mainBeats[1];
    mainBeats[3].other = mainBeats[2];
    mainBeats[0].violet = mainBeats[2];
    mainBeats[1].violet = mainBeats[0];
    mainBeats[2].violet = mainBeats[3];
    mainBeats[3].violet = mainBeats[1];
    mainBeats[0].aqua = mainBeats[3];
    mainBeats[1].aqua = mainBeats[2];
    mainBeats[2].aqua = mainBeats[0];
    mainBeats[3].aqua = mainBeats[1];
    mainBeats[1].red = otherBeats[3];
    mainBeats[2].red = otherBeats[0];
    mainBeats[3].red = otherBeats[2];

    const mainSections = mainBeats.map((b) => ({ start: b.start, duration: b.duration }));
    const otherSections = otherBeats.map((b) => ({ start: b.start, duration: b.duration }));

    viz.setDualData(
      mainBeats,
      4,
      mainSections,
      otherBeats,
      4,
      otherSections,
      8,
    );

    const inner = viz as unknown as {
      dualVoiceCount: number;
      octupleBranches: Array<{
        key: string;
        lane: "main" | "other";
        connections: Array<{ startY: number; cy: number } | null>;
      }>;
      tileColorOverrides: Map<number, string>;
      otherTileColorOverrides: Map<number, string>;
    };
    expect(inner.dualVoiceCount).toBe(8);
    const violet = inner.octupleBranches.find((b) => b.key === "violet")!;
    const aqua = inner.octupleBranches.find((b) => b.key === "aqua")!;
    const red = inner.octupleBranches.find((b) => b.key === "red")!;
    const lime = inner.octupleBranches.find((b) => b.key === "lime")!;
    const violetArc = violet.connections.find(Boolean)!;
    const aquaArc = aqua.connections.find(Boolean)!;
    const redArc = red.connections.find(Boolean)!;
    const limeArc = lime.connections.find(Boolean)!;
    expect(violetArc).toBeTruthy();
    expect(aquaArc).toBeTruthy();
    expect(redArc).toBeTruthy();
    expect(limeArc).toBeTruthy();
    // Song 1 branches curve downward; Song 2 branches curve upward.
    expect(violetArc.cy).toBeGreaterThan(violetArc.startY);
    expect(aquaArc.cy).toBeGreaterThan(aquaArc.startY);
    expect(redArc.cy).toBeLessThan(redArc.startY);
    expect(limeArc.cy).toBeLessThan(limeArc.startY);
    // Muted lime on beat 1 suppresses lime arcs touching beat 1.
    expect(lime.connections[0]).toBeNull();
    expect(lime.connections[1]).toBeNull();

    viz.setCurrentIndex(0, false);
    expect(inner.tileColorOverrides.get(2)).toBe("#934FFF");
    expect(inner.tileColorOverrides.get(3)).toBe("#4FFFEB");
    expect(inner.otherTileColorOverrides.get(1)).toBe("#BBFF4F");
    viz.setCurrentIndex(1, false);
    expect(inner.otherTileColorOverrides.get(3)).toBe("#FF4F63");

    // Downgrading back to 4-voice clears octuple arcs.
    viz.setDualData(mainBeats, 4, mainSections, otherBeats, 4, otherSections, 4);
    expect(inner.dualVoiceCount).toBe(4);
    for (const branch of inner.octupleBranches) {
      expect(branch.connections).toHaveLength(0);
    }
  });

  it("renders downward arcs, tile overrides, and finish-out cursors for solo 8-voice mode", () => {
    const container = createContainer();
    const viz = new AutocanonizerViz(container);
    viz.setVisible(true);

    const beats = Array.from({ length: 4 }, (_, which) => ({
      which,
      start: which,
      duration: 1,
      volume: 1,
      median_volume: 1,
      color: "rgb(255, 255, 255)",
      section: which,
      otherGain: 1,
      goldGain: 1,
      pinkGain: 1,
      violetGain: 1,
      redGain: 1,
      limeGain: which === 1 ? 0 : 1,
      aquaGain: 1,
    })) as any[];
    beats.forEach((b, i) => {
      b.other = beats[(i + 1) % 4];
      b.gold = beats[(i + 2) % 4];
      b.pink = beats[(i + 3) % 4];
      b.violet = beats[(i * 2 + 1) % 4];
      b.red = beats[(3 - i) % 4];
      b.lime = beats[(i + 2) % 4];
      b.aqua = beats[(i * 3 + 1) % 4];
    });
    beats[1].violet = beats[3];
    beats[2].violet = beats[0];
    beats[1].red = beats[3];
    beats[2].red = beats[0];
    beats[1].aqua = beats[3];
    beats[2].aqua = beats[0];

    viz.setData(
      beats,
      4,
      beats.map((beat) => ({ start: beat.start, duration: beat.duration })),
      8,
    );

    const inner = viz as unknown as {
      singleVoiceCount: number;
      octupleBranches: Array<{
        key: string;
        connections: Array<{ startY: number; cy: number } | null>;
        forcedIndex: number | null;
      }>;
      tileColorOverrides: Map<number, string>;
    };
    expect(inner.singleVoiceCount).toBe(8);
    const violet = inner.octupleBranches.find((b) => b.key === "violet")!;
    const red = inner.octupleBranches.find((b) => b.key === "red")!;
    const lime = inner.octupleBranches.find((b) => b.key === "lime")!;
    const aqua = inner.octupleBranches.find((b) => b.key === "aqua")!;
    const violetArc = violet.connections.find(Boolean)!;
    const redArc = red.connections.find(Boolean)!;
    const aquaArc = aqua.connections.find(Boolean)!;
    expect(violetArc.cy).toBeGreaterThan(violetArc.startY);
    expect(redArc.cy).toBeGreaterThan(redArc.startY);
    expect(aquaArc.cy).toBeGreaterThan(aquaArc.startY);
    expect(lime.connections[0]).toBeNull();
    expect(lime.connections[1]).toBeNull();

    viz.setFinishOutIndices(1, 2, 3, {
      violet: 0,
      red: 1,
      lime: null,
      aqua: 2,
    });
    expect(violet.forcedIndex).toBe(0);
    expect(red.forcedIndex).toBe(1);
    expect(lime.forcedIndex).toBeNull();
    expect(aqua.forcedIndex).toBe(2);
    expect(inner.tileColorOverrides.get(0)).toBe("#934FFF");
    expect(inner.tileColorOverrides.get(2)).toBe("#4FFFEB");
  });

  it("renders all 5 visualizer styles across 2-voice, 8-voice single-song, and 4/8-voice dual modes", () => {
    const container = createContainer();
    const viz = new AutocanonizerViz(container);
    viz.setVisible(true);

    expect(viz.getVizCount()).toBe(12);
    expect(viz.getActiveVizIndex()).toBe(0);

    const makeBeats = (count: number) => {
      const list = Array.from({ length: count }, (_, which) => ({
        which,
        start: which * 0.5,
        duration: 0.5,
        volume: 0.8,
        median_volume: 0.75,
        color: "rgb(140, 180, 255)",
        section: Math.floor(which / 2),
        overlappingSegments: [
          {
            start: which * 0.5,
            duration: 0.5,
            confidence: 0.9,
            loudness_start: -10,
            loudness_max: -5,
            loudness_max_time: 0.1,
            pitches: Array.from({ length: 12 }, (_, p) =>
              p === (which * 3) % 12 ? 1 : 0.1,
            ),
            timbre: [0, (which - count / 2) * 12, 0],
            which,
          },
        ],
        otherGain: 1,
        goldGain: 1,
        pinkGain: 1,
        violetGain: 1,
        redGain: 1,
        limeGain: 1,
        aquaGain: 1,
      })) as any[];
      list.forEach((b, i) => {
        b.other = list[(i + 2) % count];
        b.gold = list[(i + 3) % count];
        b.pink = list[(i + 4) % count];
        b.violet = list[(i + 5) % count];
        b.red = list[(i + 1) % count];
        b.lime = list[(i + 6) % count];
        b.aqua = list[(i + 7) % count];
      });
      return list;
    };

    const singleBeats = makeBeats(8);
    const sections = [
      { start: 0, duration: 1 },
      { start: 1, duration: 1 },
      { start: 2, duration: 1 },
      { start: 3, duration: 1 },
    ];

    // Single-song 2-voice and 8-voice modes across all 6 styles.
    for (const voiceCount of [2, 8] as const) {
      viz.setData(singleBeats, 4, sections, voiceCount);
      for (let style = 0; style < viz.getVizCount(); style += 1) {
        viz.setActiveVizIndex(style);
        expect(viz.getActiveVizIndex()).toBe(style);
        viz.setCurrentIndex(3, false);
      }
    }

    // Dual-song 4-voice and 8-voice modes across all 6 styles.
    const song1 = makeBeats(8);
    const song2 = makeBeats(8);
    song1.forEach((b, i) => {
      b.pink = song2[i];
      b.gold = song2[(i + 3) % 8];
      b.red = song2[(i + 5) % 8];
      b.lime = song2[(i + 6) % 8];
    });
    for (const dualCount of [4, 8] as const) {
      viz.setDualData(song1, 4, sections, song2, 4, sections, dualCount);
      for (let style = 0; style < viz.getVizCount(); style += 1) {
        viz.setActiveVizIndex(style);
        viz.setCurrentIndex(2, false);
      }
    }

    // Out-of-range style indices are ignored cleanly.
    viz.setActiveVizIndex(2);
    viz.setActiveVizIndex(-1);
    viz.setActiveVizIndex(99);
    expect(viz.getActiveVizIndex()).toBe(2);
  });

  it("supports click-to-seek and 2D zoom/pan viewport controls on custom styles", () => {
    const listeners = new Map<string, (e: any) => void>();
    const ctx = createMockCtx();
    (ctx as any).translate = vi.fn();
    (ctx as any).scale = vi.fn();
    (ctx as any).fillText = vi.fn();
    (ctx as any).measureText = vi.fn(() => ({ width: 32 }));
    (ctx as any).setLineDash = vi.fn();
    (ctx as any).ellipse = vi.fn();
    (globalThis as any).document = {
      documentElement: {},
      createElement: (tag: string) => {
        if (tag === "canvas") {
          return {
            style: {},
            width: 0,
            height: 0,
            getContext: vi.fn(() => ctx),
            addEventListener: vi.fn((type: string, cb: (e: any) => void) => {
              listeners.set(type, cb);
            }),
            removeEventListener: vi.fn(),
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }),
            remove: vi.fn(),
          } as unknown as HTMLCanvasElement;
        }
        return {};
      },
    } as Document;

    const container = {
      append: vi.fn(),
      getBoundingClientRect: () => ({ width: 400, height: 300 }),
    } as unknown as HTMLElement;

    const viz = new AutocanonizerViz(container);
    viz.setVisible(true);
    const beats = Array.from({ length: 8 }, (_, which) => ({
      which,
      start: which,
      duration: 1,
      volume: 0.9,
      median_volume: 0.9,
      color: "rgb(100, 150, 255)",
      section: Math.floor(which / 2),
      otherGain: 1,
      goldGain: 1,
      pinkGain: 1,
    })) as any[];
    beats.forEach((b, i) => {
      b.other = beats[(i + 2) % 8];
      b.gold = beats[(i + 4) % 8];
      b.pink = beats[(i + 6) % 8];
    });
    viz.setData(
      beats,
      8,
      [
        { start: 0, duration: 4 },
        { start: 4, duration: 4 },
      ],
      4,
    );

    const onSelect = vi.fn();
    viz.setOnSelect(onSelect);
    const onViewportChange = vi.fn();
    viz.setOnViewportChange(onViewportChange);
    viz.setLock2DViewport(false);

    // Click-to-seek in each custom style (1..8).
    const clickHandler = listeners.get("click")!;
    const clickPoints: Array<[number, number, number]> = [
      [1, 240, 50], // Voice Lanes
      [2, 260, 150], // Canon Rings
      [3, 220, 150], // Canon Offset
      [4, 220, 155], // Tape Loop
      [5, 220, 150], // Counterpoint Loom
      [6, 260, 155], // Harmony Mandala
      [7, 220, 180], // Stereo Soundstage
      [8, 220, 150], // Piano Roll
    ];
    for (const [style, clientX, clientY] of clickPoints) {
      onSelect.mockClear();
      viz.setActiveVizIndex(style);
      viz.setCurrentIndex(1, false);
      clickHandler({ clientX, clientY });
      expect(onSelect).toHaveBeenCalledTimes(1);
      const selected = onSelect.mock.calls[0][0];
      expect(selected).toBeGreaterThanOrEqual(0);
      expect(selected).toBeLessThan(beats.length);
    }

    // 3D Manifold (style 10) supports wheel zoom, drag orbit, and Reset View.
    viz.setActiveVizIndex(10);
    viz.setCurrentIndex(2, false);
    onViewportChange.mockClear();
    const wheelHandler = listeners.get("wheel")!;
    wheelHandler({ deltaY: -80, clientX: 220, clientY: 150, preventDefault: vi.fn() });
    expect(onViewportChange).toHaveBeenLastCalledWith(true);
    viz.resetViewport();
    expect(onViewportChange).toHaveBeenLastCalledWith(false);

    // Canon Rings seeks directly by angle to the main beat even when clicking an
    // inner ring whose canon voice never visits that region of the song.
    beats.forEach((b) => {
      b.other = beats[0];
      b.gold = beats[0];
      b.pink = beats[0];
    });
    viz.setData(
      beats,
      8,
      [
        { start: 0, duration: 4 },
        { start: 4, duration: 4 },
      ],
      4,
    );
    viz.setActiveVizIndex(2);
    onSelect.mockClear();
    // Center is (200, 156); clicking straight down (6 o'clock = 50% duration = 4s -> beat 3 or 4).
    clickHandler({ clientX: 200, clientY: 200 });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0]).toBeGreaterThanOrEqual(3);
    expect(onSelect.mock.calls[0][0]).toBeLessThanOrEqual(4);

    // Wheel zoom marks viewport dirty; resetViewport clears it.
    wheelHandler({
      deltaY: -100,
      clientX: 200,
      clientY: 150,
      preventDefault: vi.fn(),
    });
    expect(onViewportChange).toHaveBeenCalledWith(true);

    viz.resetViewport();
    expect(onViewportChange).toHaveBeenLastCalledWith(false);

    // Locking 2D viewport prevents wheel zooming.
    onViewportChange.mockClear();
    viz.setLock2DViewport(true);
    wheelHandler({
      deltaY: -100,
      clientX: 200,
      clientY: 150,
      preventDefault: vi.fn(),
    });
    expect(onViewportChange).not.toHaveBeenCalled();

    // Tape Loop dual-deck clicking on Deck B (bottom half) resolves back to a valid main beat.
    const song2Beats = Array.from({ length: 8 }, (_, which) => ({
      which,
      start: which,
      duration: 1,
      volume: 0.85,
      median_volume: 0.85,
      color: "rgb(255, 100, 200)",
      section: Math.floor(which / 4),
      otherGain: 1,
    })) as any[];
    beats.forEach((b, i) => {
      b.other = song2Beats[(i + 3) % 8];
      b.pink = song2Beats[i];
      b.gold = song2Beats[(i + 4) % 8];
    });
    viz.setDualData(
      beats,
      8,
      [
        { start: 0, duration: 4 },
        { start: 4, duration: 4 },
      ],
      song2Beats,
      8,
      [
        { start: 0, duration: 4 },
        { start: 4, duration: 4 },
      ],
      4,
    );
    viz.setActiveVizIndex(4); // Tape Loop
    viz.setCurrentIndex(2, false);
    onSelect.mockClear();
    clickHandler({ clientX: 220, clientY: 235 });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0]).toBeGreaterThanOrEqual(0);
    expect(onSelect.mock.calls[0][0]).toBeLessThan(beats.length);

    // Counterpoint Loom renders cleanly in dual mode and resolves linear timeline clicks.
    viz.setActiveVizIndex(5); // Counterpoint Loom
    viz.setCurrentIndex(4, false);
    onSelect.mockClear();
    clickHandler({ clientX: 220, clientY: 150 });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0]).toBeGreaterThanOrEqual(0);
    expect(onSelect.mock.calls[0][0]).toBeLessThan(beats.length);

    // Stereo Soundstage responds to live pan/gain mix updates without throwing.
    viz.setActiveVizIndex(7); // Stereo Soundstage
    viz.setVoiceMixState(
      { main: -0.6, other: 0.75, gold: -0.25, pink: 0.5 },
      { main: 1.2, other: 0.85, gold: 1, pink: 1.1 },
    );
    viz.setCurrentIndex(3, false);
    onSelect.mockClear();
    clickHandler({ clientX: 220, clientY: 180 });
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("keeps painted Classic tile overrides aligned with cursors at 4x density and across live density changes", () => {
    const container = createContainer();
    const viz = new AutocanonizerViz(container);
    viz.setVisible(true);
    viz.setVisualPreferences({ visualDensity: 4, subBeatSnap: false });

    const beats = Array.from({ length: 6 }, (_, which) => ({
      which,
      start: which,
      duration: 1,
      volume: 0.8,
      median_volume: 0.8,
      color: "rgb(180, 180, 180)",
      section: 0,
      otherGain: 1,
    })) as any[];
    beats.forEach((b, i) => {
      b.other = beats[(i + 3) % beats.length];
    });
    const visualSubbeats = {
      subdivisions: 4 as const,
      items: Array.from({ length: beats.length * 4 }, (_, idx) => ({
        pitches: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        timbre: [50 + (idx % 4), 10, 0, 0],
        loudness_start: -12,
        loudness_max: -6 - (idx % 4),
      })),
    };

    viz.setData(beats, 6, [{ start: 0, duration: 6 }], 2, visualSubbeats);
    viz.setCurrentIndex(2, false);

    const inner = viz as unknown as {
      currentIndex: number;
      tileColorOverrides: Map<number, string>;
    };
    // Raw beat 2 maps to visual sub-slots 8..11 (and other beat 5 -> 20..23), NOT raw slot 2.
    expect(inner.currentIndex).toBe(8);
    expect(inner.tileColorOverrides.has(2)).toBe(false);
    expect(inner.tileColorOverrides.get(8)).toBe("#4F8FFF");
    expect(inner.tileColorOverrides.get(9)).toBe("#4F8FFF");
    expect(inner.tileColorOverrides.get(10)).toBe("#4F8FFF");
    expect(inner.tileColorOverrides.get(11)).toBe("#4F8FFF");
    expect(inner.tileColorOverrides.get(20)).toBe("#10DF00");
    expect(inner.tileColorOverrides.get(23)).toBe("#10DF00");

    // Switching density live back to 1x remaps painted slots onto raw indices 2 and 5.
    viz.setVisualPreferences({ visualDensity: 1 });
    expect(inner.currentIndex).toBe(2);
    expect(inner.tileColorOverrides.get(2)).toBe("#4F8FFF");
    expect(inner.tileColorOverrides.get(5)).toBe("#10DF00");
    expect(inner.tileColorOverrides.has(8)).toBe(false);
  });

  it("renders Autocanonizer Waveform (style 11) with real AudioBuffer PCM, live voice times, and click-to-seek in solo and dual modes", () => {
    const container = createContainer();
    const viz = new AutocanonizerViz(container);
    viz.setVisible(true);

    const onSelect = vi.fn();
    viz.setOnSelect(onSelect);

    const samples = new Float32Array(10000);
    for (let i = 0; i < samples.length; i += 1) {
      samples[i] = Math.sin(i * 0.2) * 0.75;
    }
    const mockBuffer = {
      duration: 10,
      length: 10000,
      sampleRate: 1000,
      numberOfChannels: 1,
      getChannelData: () => samples,
    } as unknown as AudioBuffer;

    const beats = Array.from({ length: 10 }, (_, which) => ({
      which,
      start: which,
      duration: 1,
      indexInParent: which % 4,
      volume: 0.75,
      median_volume: 0.75,
      color: "rgb(180, 180, 180)",
      section: Math.floor(which / 5),
      otherGain: 1,
      goldGain: 1,
    })) as any[];
    beats.forEach((b, i) => {
      b.other = beats[(i + 4) % beats.length];
      b.gold = beats[(i + 7) % beats.length];
    });

    viz.setAudioBuffers(mockBuffer, null);
    viz.setLiveTimeProvider(() => ({ main: 2.4, other: 6.4, gold: 9.4 }));
    viz.setData(
      beats,
      10,
      [
        { start: 0, duration: 5 },
        { start: 5, duration: 5 },
      ],
      3,
    );
    viz.setActiveVizIndex(11); // Waveform
    viz.setPlaying(true);
    viz.setCurrentIndex(2, false);

    const inner = viz as unknown as {
      baseCtx: { fillRect: ReturnType<typeof vi.fn> };
      overlayCtx: { fillRect: ReturnType<typeof vi.fn> };
      overlayCanvas: { addEventListener: ReturnType<typeof vi.fn> };
    };
    expect(inner.baseCtx.fillRect).toHaveBeenCalled();
    expect(inner.overlayCtx.fillRect).toHaveBeenCalled();

    const clickHandler = inner.overlayCanvas.addEventListener.mock.calls.find(
      (call: any[]) => call[0] === "click",
    )?.[1];
    expect(clickHandler).toBeTypeOf("function");

    // Click top overview strip (around 50% width, y=55).
    onSelect.mockClear();
    clickHandler({ clientX: 150, clientY: 55 });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0]).toBeGreaterThanOrEqual(0);
    expect(onSelect.mock.calls[0][0]).toBeLessThan(beats.length);

    // Click bottom scrolling voice strip (around center-right, y=190).
    onSelect.mockClear();
    clickHandler({ clientX: 210, clientY: 190 });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0]).toBeGreaterThanOrEqual(0);
    expect(onSelect.mock.calls[0][0]).toBeLessThan(beats.length);

    // Dual-song 4-voice quad mode also renders and resolves clicks cleanly.
    const otherBeats = Array.from({ length: 10 }, (_, which) => ({
      which,
      start: which,
      duration: 1,
      indexInParent: which % 4,
      volume: 0.7,
      median_volume: 0.7,
      color: "rgb(200, 150, 220)",
      section: Math.floor(which / 5),
      otherGain: 1,
    })) as any[];
    otherBeats.forEach((b, i) => {
      b.other = otherBeats[(i + 2) % otherBeats.length];
    });
    beats.forEach((b, i) => {
      b.pink = otherBeats[i];
      b.pinkGain = 1;
      b.gold = otherBeats[(i + 3) % otherBeats.length];
      b.goldGain = 1;
    });
    viz.setAudioBuffers(mockBuffer, mockBuffer);
    viz.setDualData(
      beats,
      10,
      [{ start: 0, duration: 10 }],
      otherBeats,
      10,
      [{ start: 0, duration: 10 }],
      4,
    );
    viz.setCurrentIndex(3, false);
    onSelect.mockClear();
    clickHandler({ clientX: 180, clientY: 50 });
    expect(onSelect).toHaveBeenCalledTimes(1);
    viz.setPlaying(false);
    viz.destroy();
  });

  it("splices Autocanonizer Waveform voice strips across silent entries, canon jumps, and cut-outs", () => {
    const beats = Array.from({ length: 20 }, (_, which) => ({
      which,
      start: which,
      duration: 1,
      indexInParent: which % 4,
      volume: 0.7,
      median_volume: 0.7,
      color: "#fff",
      section: Math.floor(which / 5),
      otherGain: 1,
    })) as any[];
    beats.forEach((b) => {
      b.other = b;
    });

    // Gold is silent for beats 0..5, enters at beat 6 playing beats 12..14,
    // jumps at beat 9 to beat 17..18, and mutes at beat 11.
    const goldTarget = (mainIdx: number) => {
      if (mainIdx >= 6 && mainIdx <= 8) return beats[12 + (mainIdx - 6)];
      if (mainIdx >= 9 && mainIdx <= 10) return beats[17 + (mainIdx - 9)];
      return null;
    };
    const goldVoice = {
      key: "gold" as const,
      label: "Gold",
      shortLabel: "G",
      color: "#FFBF4F",
      sourceIndex: 0 as const,
      sourceBeats: beats,
      sourceDuration: 20,
      sourceSections: [{ start: 0, duration: 20 }],
      isMain: false,
      targetAt: goldTarget,
      activeBeatIndex: null,
    };
    const baseState = {
      beats,
      sections: [{ start: 0, duration: 20 }],
      trackDuration: 20,
      otherBeats: [],
      otherSections: [],
      otherDuration: 0,
      isDual: false,
      quadMode: false,
      dualVoiceCount: 2 as const,
      singleVoiceCount: 3 as const,
      voices: [goldVoice],
      currentIndex: 5,
      inFinishOut: false,
      width: 400,
      height: 300,
    };

    // At mainTime=5.2s (0.8s before Gold enters at 6.0s): left of +0.8s is silent,
    // entry seam sits at +0.8s, and canon jump seam sits at +3.8s (beat 9).
    const beforeEntry = buildAutocanonizerVoiceTimeline(
      baseState,
      goldVoice,
      5.2,
      null,
      4,
    );
    expect(beforeEntry.nextEntrySec).toBeCloseTo(0.8, 4);
    expect(beforeEntry.seams.map((s) => s.kind)).toEqual(["enter", "jump"]);
    expect(beforeEntry.seams[0].deckOffsetSec).toBeCloseTo(0.8, 4);
    expect(beforeEntry.seams[0].toTimeSec).toBeCloseTo(12, 4);
    expect(beforeEntry.seams[1].deckOffsetSec).toBeCloseTo(3.8, 4);
    expect(beforeEntry.seams[1].toTimeSec).toBeCloseTo(17, 4);
    expect(beforeEntry.segments).toHaveLength(2);
    expect(beforeEntry.segments[0].deckStartOffset).toBeCloseTo(0.8, 4);
    expect(beforeEntry.segments[0].audioStartSec).toBeCloseTo(12, 4);

    // At mainTime=7.5s (Gold active at 13.5s): entry seam has scrolled to -1.5s,
    // jump seam approaches at +1.5s, and mute seam approaches at +3.5s.
    const duringActive = buildAutocanonizerVoiceTimeline(
      { ...baseState, currentIndex: 7 },
      { ...goldVoice, activeBeatIndex: 13 },
      7.5,
      13.5,
      4,
    );
    expect(duringActive.nextEntrySec).toBeNull();
    expect(duringActive.seams.map((s) => s.kind)).toEqual(["enter", "jump", "mute"]);
    expect(duringActive.seams[0].deckOffsetSec).toBeCloseTo(-1.5, 4);
    expect(duringActive.seams[1].deckOffsetSec).toBeCloseTo(1.5, 4);
    expect(duringActive.seams[2].deckOffsetSec).toBeCloseTo(3.5, 4);

    // Regression: when mainTime ticks slightly past the jump boundary (9.1s) before
    // playBeat fires (so voiceLiveTime is still on the pre-jump section at 15.1s),
    // the post-jump run (starting at 17s) must NOT be hijacked by the stale 15.1s time.
    const acrossJumpJitter = buildAutocanonizerVoiceTimeline(
      { ...baseState, currentIndex: 8 },
      { ...goldVoice, activeBeatIndex: 14 },
      9.1,
      15.1,
      4,
    );
    const postJumpSeg = acrossJumpJitter.segments.find(
      (s) => s.deckStartOffset <= 0 && s.deckEndOffset >= 0,
    );
    expect(postJumpSeg).toBeDefined();
    expect(postJumpSeg!.audioStartSec).toBeCloseTo(17.0, 2);
  });
});
