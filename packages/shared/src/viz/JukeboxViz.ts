import type { JukeboxEngine } from "../engine";
import type { WaveformMeterGridConfig } from "../engine/meterMap";
import type {
  Edge,
  PredictedJump,
  QuantumBase,
  TrackSliceMeta,
  VisualSubbeats,
} from "../engine/types";
import {
  DEFAULT_VISUAL_DENSITY,
  VISUAL_DENSITY_OPTIONS,
  expandVisualizationData,
  normalizeVisualDensity,
  resolveEffectiveVisualDensity,
  resolveVisualTrailLength,
  type VisualDensity,
} from "./visualDensity";

export {
  DEFAULT_VISUAL_DENSITY,
  VISUAL_DENSITY_OPTIONS,
  normalizeVisualDensity,
  resolveEffectiveVisualDensity,
  type VisualDensity,
};
import {
  moveCustomAnchorEnd,
  type CustomAnchor,
  type CustomAnchorEnd,
} from "../engine/selection";
import { beatPairMatch } from "../engine/graph";
import { computePitchBeatColors } from "../engine/beatColors";
import {
  ANCHOR_HIGHLIGHT_COLOR,
  ANCHOR_MATCH_COLORS,
  BEAT_AVOID_RADIUS_PX,
  BEAT_SELECT_RADIUS_PX,
  DEFAULT_MULTI_TRACK_VISUALIZATION_INDEX,
  EDGE_SELECT_RADIUS_PX,
  MAX_EDGE_SAMPLES,
  MAX_EDGES_BASE,
} from "../constants/visualization";
import {
  HIGHWAY_AHEAD_BEATS,
  HIGHWAY_BEHIND_BEATS,
  buildWaveformDeckTimeline,
  computeFollowTarget3D,
  computeHighwayLayout,
  computeMatrixSimilarityGrid,
  computeMultiBandHighwayDecks,
  createConstellationControlPointResolver,
  createConstellationPositioner,
  createGlobeControlPointResolver,
  createGlobePositioner,
  createHelixControlPointResolver,
  createHelixPositioner,
  createHighwayControlPointResolver,
  createHighwayPositioner,
  createHorizonControlPointResolver,
  createHorizonPositioner,
  createManifoldControlPointResolver,
  createManifoldPositioner,
  createMatrixControlPointResolver,
  createMatrixPositioner,
  createMetroControlPointResolver,
  createMetroPositioner,
  createMultiBandHighwayControlPointResolver,
  createMultiBandHighwayPositioner,
  createMultiChordControlPointResolver,
  createMultiChordPositioner,
  createMultiCloudControlPointResolver,
  createMultiCloudPositioner,
  createMultiOrreryControlPointResolver,
  createMultiOrreryPositioner,
  createMultiTurntablesControlPointResolver,
  createMultiTurntablesPositioner,
  createOrreryControlPointResolver,
  createOrreryPositioner,
  createRidgeControlPointResolver,
  createRidgePositioner,
  createRingsPositioner,
  createRiverControlPointResolver,
  createRiverPositioner,
  createRosePositioner,
  createSoundscapeControlPointResolver,
  createSoundscapePositioner,
  createTapestryControlPointResolver,
  createTapestryPositioner,
  createTorusControlPointResolver,
  createTorusPositioner,
  createWaveformControlPointResolver,
  createWaveformPositioner,
  findWaveformBeatAtTime,
  formatShortTrackLabel,
  getDefaultCamera3D,
  getHighwayBounds,
  getMatrixBounds,
  getMultiTrackHue,
  getWaveformBounds,
  isThreeDVizMode,
  projectBandHighwayNote,
  projectHighwayNote,
  projectSelectedViz3DIndices,
  projectViz3DBeats,
  resolveBandDeckFocusBeat,
  resolveTrackBeatWindow,
  resolveTrackSlices,
  resolveViz3DControlPoint,
  resolveWaveformDeckTimeAtOffset,
  resolveWaveformTrackDuration,
  type Camera3D,
  type CustomVizMode,
  type MatrixSimilarityGrid,
  type ProjectedPoint3D,
  type ThreeDVizMode,
  type Viz3DGeometry,
  type WaveformJumpEvent,
} from "./extraLayouts";
import {
  drawViz3DBase,
  drawViz3DOverlay,
} from "./viz3dRenderers";
import {
  createWebGL3DLayer,
  webglDrawsCompleteBackdrop,
  type WebGL3DLayer,
} from "./viz3dWebGL";
import {
  drawConstellationBase,
  drawConstellationOverlay,
  drawHighwayBase,
  drawHighwayOverlay,
  drawHorizonBase,
  drawHorizonOverlay,
  drawMetroBase,
  drawMetroOverlay,
  drawRiverBase,
  drawRiverOverlay,
  drawSoundscapeBase,
  drawSoundscapeOverlay,
  drawTapestryBase,
  drawTapestryOverlay,
  drawWaveformBase,
  drawWaveformOverlay,
  type CustomVizRenderHelpers,
} from "./dataDrivenRenderers";
import {
  drawMultiBandHighwayBase,
  drawMultiBandHighwayOverlay,
  drawMultiChordBase,
  drawMultiChordOverlay,
  drawMultiHighwayBase,
  drawMultiHighwayOverlay,
  drawMultiTurntablesBase,
  drawMultiTurntablesOverlay,
} from "./multiTrackRenderers";

type VizData = NonNullable<ReturnType<JukeboxEngine["getVisualizationData"]>>;

type LastUpdate = {
  index: number;
  animate: boolean;
  previousIndex: number | null;
};

type Point = { x: number; y: number };

interface VisualizationData {
  beats: QuantumBase[];
  beatVisits: readonly number[];
  beatColors: readonly string[];
  edges: Edge[];
  lastBranchPoint: number;
  anchorEdgeId: number | null;
  userAnchorEdgeId: number | null;
  tracks?: TrackSliceMeta[];
  visualSubbeats?: VisualSubbeats;
}

const BEAT_DOT_RADIUS_PX = 2;
const BEAT_CURSOR_RADIUS_PX = 10;

// Classic layout proportions, as fractions of min(width, height).
const CLASSIC_RADIUS_RATIO = 0.4;
const TILE_MAX_HEIGHT_RATIO = 0.1;
const TILE_MAX_WIDTH_RATIO = 0.03;
const TILE_MARKER_MIN_WIDTH_PX = 3;
const BEAT_HOVER_ALPHA = 0.6;
const HOVER_BRANCH_LINE_WIDTH_PX = 1.8;
// Canvas drops zero-length lines along with their round caps.
const TILE_MIN_LINE_LENGTH_PX = 0.01;
// A tile with n visits is n + TILE_BASE_STEPS steps long, of TILE_MAX_STEPS at full height.
const TILE_BASE_STEPS = 4;
const TILE_MAX_STEPS = 12;
// The jump line fades in fixed alpha steps, one overlay redraw per step.
const JUMP_FADE_MS = 1000;
const JUMP_FADE_STEPS = 12;
// Fixed per-branch ROYGBIV hues (Red -> Orange -> Yellow -> Green -> Cyan -> Blue -> Violet -> Magenta).
const PREDICTED_JUMP_RAINBOW_HUES = [4, 28, 50, 132, 188, 224, 272, 318] as const;
// Base edges are stroked in this many layers; overlaps across layers build up alpha.
const EDGE_LAYERS = 4;

interface JumpLine {
  from: number;
  to: number;
  at: number;
  control: [number, number] | null;
}

/**
 * Compares two predicted-jump lists by coordinates and edge id so repeated
 * identical syncs do not restart the flowing overlay animation.
 */
function predictedJumpsEqual(
  left: readonly PredictedJump[],
  right: readonly PredictedJump[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  for (let i = 0; i < left.length; i += 1) {
    if (
      left[i].fromIndex !== right[i].fromIndex ||
      left[i].toIndex !== right[i].toIndex ||
      left[i].edgeId !== right[i].edgeId ||
      left[i].sequenceIndex !== right[i].sequenceIndex
    ) {
      return false;
    }
  }
  return true;
}

export type AnchorEditState = CustomAnchor & { active: CustomAnchorEnd };
type AnchorEditHandler = (state: AnchorEditState) => void;

export type VisualEffectMode = "0" | "1" | "2" | "3" | "4";
export type ThreeDCameraMode = "orbit" | "follow" | "still";

export const DEFAULT_FOLLOW_2D_ZOOM = 2.4;
export const MIN_FOLLOW_2D_ZOOM = 1.2;
export const MAX_FOLLOW_2D_ZOOM = 4.5;
export const DEFAULT_THREE_D_CAMERA_ZOOM = 1.0;
export const MIN_THREE_D_CAMERA_ZOOM = 0.5;
export const MAX_THREE_D_CAMERA_ZOOM = 3.2;
const FOLLOW_2D_POS_SPEED = 7.5;
const FOLLOW_2D_ZOOM_SPEED = 6.0;
const FOLLOW_2D_ROT_SPEED = 7.0;
const FOLLOW_2D_SNAP_PX = 0.25;
const FOLLOW_2D_SNAP_ZOOM = 0.002;
const FOLLOW_2D_SNAP_ANGLE = 0.004;

/**
 * Clamps a 2D playhead-follow zoom factor into the supported range.
 */
export function clampFollow2DZoom(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_FOLLOW_2D_ZOOM;
  }
  return Math.max(
    MIN_FOLLOW_2D_ZOOM,
    Math.min(MAX_FOLLOW_2D_ZOOM, Math.round(value * 10) / 10),
  );
}

/**
 * Clamps a 3D camera zoom multiplier into the supported range.
 */
export function clampThreeDCameraZoom(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_THREE_D_CAMERA_ZOOM;
  }
  return Math.max(
    MIN_THREE_D_CAMERA_ZOOM,
    Math.min(MAX_THREE_D_CAMERA_ZOOM, Math.round(value * 10) / 10),
  );
}

/**
 * Wraps an angle in radians into the principal range `[-PI, PI]`.
 */
function normalizeAngle(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

export type PlaybackMotionState = {
  playing: boolean;
  currentTime?: number;
  playbackRate?: number;
};

export type VisualPreferences = {
  visualEffectMode: VisualEffectMode;
  useSquareBeats: boolean;
  useAltSeekShape: boolean;
  visualDensity?: VisualDensity;
  subBeatSnap?: boolean;
  lock2DViewport?: boolean;
  followPlayhead2D?: boolean;
  followPlayhead2DZoom?: number;
  followPlayhead2DOrient?: boolean;
  threeDCameraMode?: ThreeDCameraMode;
  threeDCameraZoom?: number;
};

export function readStoredVisualPreferences(): VisualPreferences {
  if (typeof localStorage === "undefined") {
    return {
      visualEffectMode: "0",
      useSquareBeats: false,
      useAltSeekShape: false,
      visualDensity: DEFAULT_VISUAL_DENSITY,
      subBeatSnap: false,
      lock2DViewport: false,
      followPlayhead2D: false,
      followPlayhead2DZoom: DEFAULT_FOLLOW_2D_ZOOM,
      followPlayhead2DOrient: false,
      threeDCameraMode: "orbit",
      threeDCameraZoom: DEFAULT_THREE_D_CAMERA_ZOOM,
    };
  }
  const rawMode = localStorage.getItem("visualEffectMode");
  const visualEffectMode: VisualEffectMode =
    rawMode === "1" || rawMode === "2" || rawMode === "3" || rawMode === "4"
      ? rawMode
      : "0";
  const rawCam = localStorage.getItem("threeDCameraMode");
  const threeDCameraMode: ThreeDCameraMode =
    rawCam === "follow" || rawCam === "still" ? rawCam : "orbit";
  const rawFollowZoom = localStorage.getItem("followPlayhead2DZoom");
  const parsedFollowZoom =
    rawFollowZoom !== null ? Number.parseFloat(rawFollowZoom) : NaN;
  const rawThreeDZoom = localStorage.getItem("threeDCameraZoom");
  const parsedThreeDZoom =
    rawThreeDZoom !== null ? Number.parseFloat(rawThreeDZoom) : NaN;
  return {
    visualEffectMode,
    useSquareBeats: localStorage.getItem("useSquareBeats") === "true",
    useAltSeekShape: localStorage.getItem("useAltSeekShape") === "true",
    visualDensity: normalizeVisualDensity(
      localStorage.getItem("visualDensity"),
    ),
    subBeatSnap: localStorage.getItem("subBeatSnap") === "true",
    lock2DViewport: localStorage.getItem("lock2DViewport") === "true",
    followPlayhead2D: localStorage.getItem("followPlayhead2D") === "true",
    followPlayhead2DZoom: clampFollow2DZoom(parsedFollowZoom),
    followPlayhead2DOrient:
      localStorage.getItem("followPlayhead2DOrient") === "true",
    threeDCameraMode,
    threeDCameraZoom: clampThreeDCameraZoom(parsedThreeDZoom),
  };
}

/**
 * Persists a partial visual preference update to `localStorage` when available.
 */
export function persistVisualPreferences(
  patch: Partial<VisualPreferences>,
): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  if (patch.visualEffectMode !== undefined) {
    localStorage.setItem("visualEffectMode", patch.visualEffectMode);
  }
  if (patch.useSquareBeats !== undefined) {
    localStorage.setItem("useSquareBeats", String(patch.useSquareBeats));
  }
  if (patch.useAltSeekShape !== undefined) {
    localStorage.setItem("useAltSeekShape", String(patch.useAltSeekShape));
  }
  if (patch.visualDensity !== undefined) {
    localStorage.setItem(
      "visualDensity",
      String(normalizeVisualDensity(patch.visualDensity)),
    );
  }
  if (patch.subBeatSnap !== undefined) {
    localStorage.setItem("subBeatSnap", String(patch.subBeatSnap));
  }
  if (patch.lock2DViewport !== undefined) {
    localStorage.setItem("lock2DViewport", String(patch.lock2DViewport));
  }
  if (patch.followPlayhead2D !== undefined) {
    localStorage.setItem("followPlayhead2D", String(patch.followPlayhead2D));
  }
  if (patch.followPlayhead2DZoom !== undefined) {
    localStorage.setItem(
      "followPlayhead2DZoom",
      String(clampFollow2DZoom(patch.followPlayhead2DZoom)),
    );
  }
  if (patch.followPlayhead2DOrient !== undefined) {
    localStorage.setItem(
      "followPlayhead2DOrient",
      String(patch.followPlayhead2DOrient),
    );
  }
  if (patch.threeDCameraMode !== undefined) {
    localStorage.setItem("threeDCameraMode", patch.threeDCameraMode);
  }
  if (patch.threeDCameraZoom !== undefined) {
    localStorage.setItem(
      "threeDCameraZoom",
      String(clampThreeDCameraZoom(patch.threeDCameraZoom)),
    );
  }
}

const ANCHOR_HANDLE_RADIUS_PX = 7;
const ANCHOR_ACTIVE_RING_RADIUS_PX = 12;
const ANCHOR_ARROW_LENGTH_PX = 11;
const ANCHOR_HANDLE_HIT_MOUSE_PX = 12;
const ANCHOR_HANDLE_HIT_TOUCH_PX = 22;

type Positioner = (
  data: VisualizationData,
  width: number,
  height: number
) => Array<{ x: number; y: number }>;

type EdgeControlPointResolver = (args: {
  edge: Edge | null;
  from: { x: number; y: number };
  to: { x: number; y: number };
  fromIndex: number;
  toIndex: number;
  data: VisualizationData;
  center: { x: number; y: number };
}) => [number, number];

type FollowOrientationMode = "tangent" | "radial";

type CanvasVizOptions = {
  enableInteraction?: boolean;
  forceBendEdges?: boolean;
  edgeControlPointResolver?: EdgeControlPointResolver;
  beatTiles?: boolean;
  customMode?: CustomVizMode;
  followOrientation?: FollowOrientationMode;
  background?: { inner: string; outer: string };
};

type VisualizationDefinition = {
  positioner: Positioner;
  options?: Omit<CanvasVizOptions, "enableInteraction">;
};

class CanvasViz {
  private readonly container: HTMLElement;
  private readonly baseCanvas: HTMLCanvasElement;
  private readonly overlayCanvas: HTMLCanvasElement;
  private readonly baseCtx: CanvasRenderingContext2D;
  private readonly overlayCtx: CanvasRenderingContext2D;
  private readonly tileCanvas: HTMLCanvasElement | null = null;
  private readonly tileCtx: CanvasRenderingContext2D | null = null;

  private size = { width: 0, height: 0 };
  private dpr = 0;
  private rawData: VisualizationData | null = null;
  private data: VisualizationData | null = null;
  private audioBuffer: AudioBuffer | null = null;
  private meterGrid: WaveformMeterGridConfig | null = null;
  private visualDensity: VisualDensity = DEFAULT_VISUAL_DENSITY;
  private rawEdgeByVisualEdge = new Map<Edge, Edge>();
  private visualEdgeByRawEdge = new Map<Edge, Edge>();
  private syncVisualVisits: () => void = () => {};
  private positions: Array<{ x: number; y: number }> = [];
  private center = { x: 0, y: 0 };
  private readonly bendCache = new Map<string, boolean>();

  private rawCurrentIndex = -1;
  private currentSubStep = 0;
  private currentIndex = -1;
  private subBeatTimerId: number | null = null;
  private jumpLine: JumpLine | null = null;
  private rawSelectedEdge: Edge | null = null;
  private selectedEdge: Edge | null = null;
  private rawPredictedJumps: PredictedJump[] = [];
  private predictedJumps: PredictedJump[] = [];
  private predictedJumpControls: Array<[number, number] | null> = [];
  private overlayTimerId: number | null = null;
  private overlayRafId: number | null = null;
  private camera3DRedrawRafId: number | null = null;
  private jumpFadeColors: string[] = [];
  private readonly background: CanvasVizOptions["background"];
  private backgroundFill: CanvasGradient | null = null;
  private paintedVisits: number[] = [];
  private tileScale = 1;
  private hoveredBeat: number | null = null;

  private onSelect: ((index: number) => void) | null = null;
  private onEdgeSelect: ((edge: Edge | null) => void) | null = null;
  // Non-null while the user edits the custom anchor; holds beat indexes, never pixels.
  private rawAnchorEdit: AnchorEditState | null = null;
  private anchorEdit: AnchorEditState | null = null;
  private anchorDrag: { pointerId: number; origin: AnchorEditState } | null = null;
  private onAnchorEditChange: AnchorEditHandler | null = null;
  private onAnchorEditCommit: AnchorEditHandler | null = null;

  private readonly positioner: Positioner;
  private readonly forceBendEdges: boolean;
  private readonly edgeControlPointResolver: EdgeControlPointResolver | null;
  private readonly customMode: CustomVizMode | null;
  private readonly followOrientation: FollowOrientationMode;
  private visible = true;
  private anchorHighlightEnabled = false;
  private visualPreferences: VisualPreferences = readStoredVisualPreferences();
  private pitchColors: Array<string | null> = [];
  private matrixGrid: MatrixSimilarityGrid | null = null;
  private camera3D: Camera3D | null = null;
  private webgl3D: WebGL3DLayer | null = null;
  private baseCanvasNeedsClearForWebGL = true;
  private positions3DStale = false;
  private sampled3DEdgeCache: {
    edgesRef: readonly Edge[];
    anchorKey: string;
    edges: Edge[];
    anchorEdge: Edge | null;
    maxDistance: number;
    endpointIndices: number[];
  } | null = null;
  private projected3D: ProjectedPoint3D[] = [];
  private geometry3D: Viz3DGeometry | null = null;
  private orbitDrag: {
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  } | null = null;
  private suppressNextClick = false;
  private autoOrbitUntil = 0;
  private autoOrbitRafId: number | null = null;
  private lastAutoOrbitAt = 0;
  private viewZoom = 1;
  private viewPanX = 0;
  private viewPanY = 0;
  private viewRotation = 0;
  private follow2DRafId: number | null = null;
  private lastFollow2DAt = 0;
  private follow2DPanOffsetX = 0;
  private follow2DPanOffsetY = 0;
  private userZoomed2DFollow = false;
  private manualFollowZoom2D: number | null = null;
  private follow2DReturning = false;
  private panDrag: {
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  } | null = null;
  private orbitDragMode: "orbit" | "pan" = "orbit";
  private userOrbited3D = false;
  private userZoomed3D = false;
  private suppressNextContextMenu = false;
  private viewportDirty = false;
  private onViewportChange: ((dirty: boolean) => void) | null = null;
  private traversedEdgeCounts = new Map<string, number>();
  private recentTrail: number[] = [];
  private recentWaveformJumps: WaveformJumpEvent[] = [];
  private beatEnteredAt = 0;
  private playbackMotion = {
    playing: false,
    anchoredTime: null as number | null,
    anchoredAt: 0,
    playbackRate: 1,
    updatedAt: 0,
  };

  private edgeGeometry = new WeakMap<
    Edge,
    { bend: boolean; control: [number, number] | null }
  >();
  private readonly theme = {
    edgeStroke: "rgba(74, 199, 255, 0.12)",
    beatFill: "rgba(255, 215, 130, 0.55)",
    edgeSelected: "#ff5b5b",
    beatHighlight: "#ffd46a",
    beatHighlightRgb: null as { r: number; g: number; b: number } | null,
  };

  constructor(
    container: HTMLElement,
    positioner: Positioner,
    options: CanvasVizOptions = {}
  ) {
    this.container = container;
    this.positioner = positioner;
    this.forceBendEdges = options.forceBendEdges ?? false;
    this.edgeControlPointResolver = options.edgeControlPointResolver ?? null;
    this.customMode = options.customMode ?? null;
    this.followOrientation = options.followOrientation ?? "tangent";
    if (isThreeDVizMode(this.customMode)) {
      this.camera3D = getDefaultCamera3D(this.customMode);
      this.camera3D.zoom = this.resolveDesired3DZoom(this.camera3D.zoom);
      this.webgl3D = createWebGL3DLayer();
      if (this.webgl3D) {
        this.webgl3D.canvas.style.pointerEvents = "none";
      }
    }
    this.background = options.background;
    this.baseCanvas = document.createElement("canvas");
    this.overlayCanvas = document.createElement("canvas");
    const baseCtx = this.baseCanvas.getContext("2d", { alpha: !this.background });
    const overlayCtx = this.overlayCanvas.getContext("2d");
    if (!baseCtx || !overlayCtx) {
      throw new Error("Canvas not supported");
    }
    this.baseCtx = baseCtx;
    this.overlayCtx = overlayCtx;
    if (options.beatTiles) {
      this.tileCanvas = document.createElement("canvas");
      const tileCtx = this.tileCanvas.getContext("2d");
      if (!tileCtx) {
        throw new Error("Canvas not supported");
      }
      this.tileCtx = tileCtx;
    }
    this.container.append(...this.canvases);
    this.applyCanvasStyles();
    this.updateTheme();
    this.resize();
    if (options.enableInteraction !== false) {
      this.overlayCanvas.addEventListener("click", this.handleCanvasClick);
      this.overlayCanvas.addEventListener("pointermove", this.handlePointerMove);
      this.overlayCanvas.addEventListener("pointerleave", this.handlePointerLeave);
      this.overlayCanvas.addEventListener("pointerdown", this.handlePointerDown);
      this.overlayCanvas.addEventListener("pointerup", this.handlePointerUp);
      this.overlayCanvas.addEventListener("pointercancel", this.handlePointerCancel);
      this.overlayCanvas.addEventListener("touchstart", this.handleTouchStart, { passive: false });
      this.overlayCanvas.addEventListener("wheel", this.handleWheel, { passive: false });
      this.overlayCanvas.addEventListener("contextmenu", this.handleContextMenu);
    }
  }

  private get isMatrixMode(): boolean {
    return (
      this.customMode === "matrix" || this.customMode === "multi-matrix"
    );
  }

  private get isHighwayMode(): boolean {
    return (
      this.customMode === "highway" ||
      this.customMode === "multi-highway" ||
      this.customMode === "multi-band-highway"
    );
  }

  private get isWaveformMode(): boolean {
    return this.customMode === "waveform";
  }

  private get threeDMode(): ThreeDVizMode | null {
    return isThreeDVizMode(this.customMode) ? this.customMode : null;
  }

  private get threeDCameraMode(): ThreeDCameraMode {
    return this.visualPreferences.threeDCameraMode ?? "orbit";
  }

  /**
   * Scales a 3D base zoom level by the configured 3D camera zoom multiplier,
   * clamped to the supported 3D zoom bounds.
   */
  private resolveDesired3DZoom(baseZoom: number): number {
    const mult = clampThreeDCameraZoom(this.visualPreferences.threeDCameraZoom);
    return Math.max(
      MIN_THREE_D_CAMERA_ZOOM,
      Math.min(MAX_THREE_D_CAMERA_ZOOM, baseZoom * mult),
    );
  }

  private get has2DViewportTransform(): boolean {
    return (
      !this.threeDMode &&
      (this.viewZoom !== 1 ||
        this.viewPanX !== 0 ||
        this.viewPanY !== 0 ||
        Math.abs(this.viewRotation) > 1e-5)
    );
  }

  /**
   * Returns true for 2D layouts that have a spatial beat path suitable for
   * follow-camera zoom/pan tracking (excludes 3D, Highway, and Dual-View Waveform modes).
   */
  private get isFollow2DSupported(): boolean {
    return !this.threeDMode && !this.isHighwayMode && !this.isWaveformMode;
  }

  private get isFollow2DActive(): boolean {
    return this.isFollow2DSupported && Boolean(this.visualPreferences.followPlayhead2D);
  }

  private get desiredFollow2DZoom(): number {
    if (this.userZoomed2DFollow && this.manualFollowZoom2D !== null) {
      return this.manualFollowZoom2D;
    }
    return clampFollow2DZoom(this.visualPreferences.followPlayhead2DZoom);
  }

  setVisible(visible: boolean) {
    if (visible === this.visible) {
      return;
    }
    this.visible = visible;
    const display = visible ? "block" : "none";
    for (const canvas of this.canvases) {
      canvas.style.display = display;
    }
    if (visible && this.data) {
      if (this.isFollow2DActive) {
        this.snapFollow2DToTarget();
      }
      this.drawBase();
      this.drawTiles();
      this.drawOverlay();
    } else if (visible) {
      this.drawBase();
    } else {
      this.clearHoveredBeat();
      this.cancelSubBeatSnap();
      this.cancelOverlayAnimation();
      this.cancelAutoOrbit();
      this.cancelFollow2D();
    }
  }

  /**
   * Maps a raw 1x engine beat index and optional sub-beat step to the expanded visual beat index.
   */
  private toVisualBeatIndex(rawIndex: number, subStep = 0): number {
    if (rawIndex < 0 || !this.data || this.data.beats.length === 0) {
      return -1;
    }
    const clampedSub = Math.max(0, Math.min(this.visualDensity - 1, subStep));
    return Math.min(
      this.data.beats.length - 1,
      rawIndex * this.visualDensity + clampedSub,
    );
  }

  /**
   * Maps a visual beat index back to its underlying 1x engine beat index.
   */
  private toRawBeatIndex(visualIndex: number): number {
    if (visualIndex < 0) {
      return -1;
    }
    return Math.floor(visualIndex / this.visualDensity);
  }

  /**
   * Maps a raw 1x engine edge to its remapped visual edge when density > 1.
   */
  private toVisualEdge(edge: Edge | null): Edge | null {
    if (!edge) {
      return null;
    }
    return this.visualEdgeByRawEdge.get(edge) ?? edge;
  }

  /**
   * Maps a visual edge back to the original 1x engine edge.
   */
  private toRawEdge(edge: Edge | null): Edge | null {
    if (!edge) {
      return null;
    }
    return this.rawEdgeByVisualEdge.get(edge) ?? edge;
  }

  /**
   * Returns true when discrete sub-beat snapping should advance the playhead within each beat.
   */
  private shouldUseSubBeatSnap(): boolean {
    return (
      this.visualDensity > 1 &&
      Boolean(this.visualPreferences.subBeatSnap) &&
      !this.isHighwayMode &&
      !this.prefersReducedMotion()
    );
  }

  /**
   * Cancels any scheduled discrete sub-beat snap timer.
   */
  private cancelSubBeatSnap(): void {
    if (this.subBeatTimerId !== null) {
      window.clearTimeout(this.subBeatTimerId);
      this.subBeatTimerId = null;
    }
  }

  /**
   * Computes the current discrete sub-beat step (`0..density-1`) and milliseconds until the next step.
   */
  private resolveSubBeatTiming(now: number): {
    step: number;
    nextDelayMs: number | null;
  } {
    if (
      !this.rawData ||
      this.rawCurrentIndex < 0 ||
      this.visualDensity <= 1
    ) {
      return { step: 0, nextDelayMs: null };
    }
    const rawBeats = this.rawData.beats;
    const rawBeat = rawBeats[this.rawCurrentIndex];
    const nextRawBeat = rawBeats[this.rawCurrentIndex + 1];
    const durationFromBeat =
      typeof rawBeat?.duration === "number" &&
      Number.isFinite(rawBeat.duration) &&
      rawBeat.duration > 0.02
        ? rawBeat.duration
        : null;
    const durationFromNext =
      nextRawBeat &&
      typeof rawBeat?.start === "number" &&
      typeof nextRawBeat.start === "number" &&
      nextRawBeat.start - rawBeat.start > 0.02
        ? nextRawBeat.start - rawBeat.start
        : null;
    const beatDuration = durationFromBeat ?? durationFromNext ?? 0.5;
    const { playing, anchoredTime, anchoredAt, playbackRate } =
      this.playbackMotion;
    const rate = playbackRate > 0 ? playbackRate : 1;

    let elapsedSec = 0;
    if (
      anchoredTime !== null &&
      typeof rawBeat?.start === "number" &&
      Number.isFinite(rawBeat.start)
    ) {
      const clockElapsed = playing
        ? (Math.max(0, now - anchoredAt) / 1000) * rate
        : 0;
      const fromAnchor = anchoredTime + clockElapsed - rawBeat.start;
      if (
        fromAnchor >= -0.25 * beatDuration &&
        fromAnchor <= 1.25 * beatDuration
      ) {
        elapsedSec = Math.max(0, fromAnchor);
      } else if (playing && this.beatEnteredAt > 0) {
        elapsedSec = (Math.max(0, now - this.beatEnteredAt) / 1000) * rate;
      }
    } else if (playing && this.beatEnteredAt > 0) {
      elapsedSec = (Math.max(0, now - this.beatEnteredAt) / 1000) * rate;
    }

    const density = this.visualDensity;
    const clampedElapsed = Math.max(
      0,
      Math.min(beatDuration * 0.999, elapsedSec),
    );
    const step = Math.max(
      0,
      Math.min(density - 1, Math.floor((clampedElapsed / beatDuration) * density)),
    );
    if (!playing || step >= density - 1) {
      return { step, nextDelayMs: null };
    }
    const nextBoundarySec = ((step + 1) / density) * beatDuration;
    const remainingSec = Math.max(0, nextBoundarySec - clampedElapsed);
    const nextDelayMs = Math.max(
      density >= 32 ? 6 : 8,
      Math.ceil((remainingSec / rate) * 1000),
    );
    return { step, nextDelayMs };
  }

  /**
   * Schedules the next discrete sub-beat snap timer while playing in sub-beat snap mode.
   */
  private scheduleSubBeatSnap(): void {
    this.cancelSubBeatSnap();
    if (
      !this.visible ||
      !this.data ||
      this.rawCurrentIndex < 0 ||
      !this.shouldUseSubBeatSnap() ||
      !this.playbackMotion.playing
    ) {
      return;
    }
    const { nextDelayMs } = this.resolveSubBeatTiming(performance.now());
    if (nextDelayMs === null) {
      return;
    }
    this.subBeatTimerId = window.setTimeout(() => {
      this.subBeatTimerId = null;
      this.handleSubBeatSnapTick();
    }, nextDelayMs);
  }

  /**
   * Advances the playhead to the next discrete sub-beat node without interpolation.
   */
  private handleSubBeatSnapTick(): void {
    if (
      !this.visible ||
      !this.data ||
      this.rawCurrentIndex < 0 ||
      !this.shouldUseSubBeatSnap()
    ) {
      return;
    }
    const { step, nextDelayMs } = this.resolveSubBeatTiming(performance.now());
    if (step !== this.currentSubStep) {
      this.currentSubStep = step;
      this.currentIndex = this.toVisualBeatIndex(this.rawCurrentIndex, step);
      if (this.currentIndex >= 0) {
        this.recentTrail.push(this.currentIndex);
        const maxTrail = Math.max(20, resolveVisualTrailLength(this.visualDensity));
        while (this.recentTrail.length > maxTrail) {
          this.recentTrail.shift();
        }
      }
      if (this.isFollow2DActive && this.visible && this.data) {
        this.follow2DReturning = false;
        this.startFollow2DAnimation();
      }
      this.drawOverlay();
    }
    if (nextDelayMs !== null && this.playbackMotion.playing) {
      this.subBeatTimerId = window.setTimeout(() => {
        this.subBeatTimerId = null;
        this.handleSubBeatSnapTick();
      }, nextDelayMs);
    }
  }

  /**
   * Expands `rawData` using the active visual density, remaps indices/edges, and redraws.
   */
  private applyExpandedData(resetHistory: boolean): void {
    if (!this.rawData) {
      return;
    }
    const density = normalizeVisualDensity(this.visualPreferences.visualDensity);
    const expanded = expandVisualizationData(this.rawData, density);
    this.visualDensity = expanded.density;
    this.data = expanded.data;
    this.rawEdgeByVisualEdge = expanded.rawEdgeByVisualEdge;
    this.visualEdgeByRawEdge = expanded.visualEdgeByRawEdge;
    this.syncVisualVisits = expanded.syncVisits;

    this.pitchColors = computePitchBeatColors(this.data.beats);
    const matrixResolution =
      this.visualDensity === 1
        ? 96
        : this.visualDensity === 2
          ? 160
          : this.visualDensity === 4
            ? 224
            : this.visualDensity === 8
              ? 288
              : 352;
    this.matrixGrid = this.isMatrixMode
      ? computeMatrixSimilarityGrid(this.data.beats, matrixResolution)
      : null;

    this.selectedEdge = this.toVisualEdge(this.rawSelectedEdge);
    this.predictedJumps = this.rawPredictedJumps.map((jump) => ({
      ...jump,
      fromIndex: this.toVisualBeatIndex(jump.fromIndex),
      toIndex: this.toVisualBeatIndex(jump.toIndex),
    }));
    this.anchorEdit = this.rawAnchorEdit
      ? {
          src: this.toVisualBeatIndex(this.rawAnchorEdit.src),
          dest: this.toVisualBeatIndex(this.rawAnchorEdit.dest),
          active: this.rawAnchorEdit.active,
        }
      : null;
    if (this.rawCurrentIndex >= 0) {
      this.currentSubStep = this.shouldUseSubBeatSnap()
        ? this.resolveSubBeatTiming(performance.now()).step
        : 0;
      this.currentIndex = this.toVisualBeatIndex(
        this.rawCurrentIndex,
        this.currentSubStep,
      );
    } else {
      this.currentSubStep = 0;
      this.currentIndex = -1;
    }

    if (resetHistory) {
      this.traversedEdgeCounts.clear();
      this.recentTrail = [];
      this.recentWaveformJumps = [];
    } else {
      this.traversedEdgeCounts.clear();
      this.recentTrail = this.currentIndex >= 0 ? [this.currentIndex] : [];
      this.jumpLine = null;
    }

    this.clearHoveredBeat();
    this.computePositions();
    this.computeEdgeGeometry();
    this.syncPredictedJumpControls();
    if (this.isFollow2DActive) {
      this.cancelFollow2D();
      this.follow2DReturning = false;
      this.snapFollow2DToTarget();
    }
    this.drawBase();
    this.drawTiles();
    this.drawOverlay();
    this.scheduleSubBeatSnap();
  }

  setData(data: VisualizationData) {
    this.rawData = data;
    this.applyExpandedData(true);
  }

  refresh() {
    if (!this.data) {
      return;
    }
    this.updateTheme();
    this.drawBase();
    this.drawTiles();
    this.drawOverlay();
  }

  /**
   * Synchronizes continuous audio playback time and rate for smooth 60fps overlay scrolling.
   */
  setPlaybackMotion(state: PlaybackMotionState) {
    const now = performance.now();
    const prevPlaying = this.playbackMotion.playing;
    const prevRate = this.playbackMotion.playbackRate;
    const nextRate =
      typeof state.playbackRate === "number" &&
      Number.isFinite(state.playbackRate) &&
      state.playbackRate > 0
        ? state.playbackRate
        : prevRate;
    const hasExplicitTime =
      typeof state.currentTime === "number" && Number.isFinite(state.currentTime);
    if (hasExplicitTime) {
      this.playbackMotion.anchoredTime = state.currentTime!;
      this.playbackMotion.anchoredAt = now;
    } else if (
      prevPlaying &&
      !state.playing &&
      this.playbackMotion.anchoredTime !== null
    ) {
      this.playbackMotion.anchoredTime +=
        (Math.max(0, now - this.playbackMotion.anchoredAt) / 1000) * prevRate;
      this.playbackMotion.anchoredAt = now;
    }
    this.playbackMotion.playing = Boolean(state.playing);
    this.playbackMotion.playbackRate = nextRate;
    this.playbackMotion.updatedAt = now;

    if ((this.isHighwayMode || this.isWaveformMode) && this.visible && this.data) {
      if (this.playbackMotion.playing) {
        if (this.overlayRafId === null) {
          this.drawOverlay();
        }
      } else if (prevPlaying) {
        this.drawOverlay();
      }
    } else if (this.shouldUseSubBeatSnap() && this.visible && this.data) {
      if (this.playbackMotion.playing) {
        this.scheduleSubBeatSnap();
      } else if (prevPlaying) {
        this.cancelSubBeatSnap();
      }
    }
  }

  /**
   * Computes the continuous fractional beat index for Rhythm Highway scrolling
   * from the latest audio clock anchor, falling back to elapsed wall time per beat.
   */
  private resolveHighwayFocusBeat(now: number): number {
    if (this.rawCurrentIndex < 0 || !this.data || this.data.beats.length === 0) {
      return 0;
    }
    if (this.prefersReducedMotion()) {
      return this.currentIndex >= 0 ? this.currentIndex : 0;
    }
    const rawBeats = this.rawData?.beats ?? this.data.beats;
    const beat = rawBeats[this.rawCurrentIndex];
    const nextBeat = rawBeats[this.rawCurrentIndex + 1];
    const durationFromBeat =
      typeof beat?.duration === "number" &&
      Number.isFinite(beat.duration) &&
      beat.duration > 0.02
        ? beat.duration
        : null;
    const durationFromNext =
      nextBeat &&
      typeof beat?.start === "number" &&
      typeof nextBeat.start === "number" &&
      nextBeat.start - beat.start > 0.02
        ? nextBeat.start - beat.start
        : null;
    const beatDuration = durationFromBeat ?? durationFromNext ?? 0.5;

    let frac = 0;
    const { playing, anchoredTime, anchoredAt, playbackRate } =
      this.playbackMotion;
    if (
      anchoredTime !== null &&
      typeof beat?.start === "number" &&
      Number.isFinite(beat.start)
    ) {
      const elapsedSec = playing
        ? (Math.max(0, now - anchoredAt) / 1000) * playbackRate
        : 0;
      const rawFrac = (anchoredTime + elapsedSec - beat.start) / beatDuration;
      if (rawFrac >= -0.25 && rawFrac <= 1.25) {
        frac = Math.max(0, Math.min(0.999, rawFrac));
      } else if (playing && this.beatEnteredAt > 0) {
        const wallElapsed =
          (Math.max(0, now - this.beatEnteredAt) / 1000) * playbackRate;
        frac = Math.max(0, Math.min(0.999, wallElapsed / beatDuration));
      }
    } else if (playing && this.beatEnteredAt > 0) {
      const wallElapsed =
        (Math.max(0, now - this.beatEnteredAt) / 1000) * playbackRate;
      frac = Math.max(0, Math.min(0.999, wallElapsed / beatDuration));
    }

    return Math.min(
      Math.max(0, this.data.beats.length - 1),
      (this.rawCurrentIndex + frac) * this.visualDensity,
    );
  }

  /**
   * Attaches the decoded AudioBuffer so Waveform can extract real PCM peaks
   * and redraws immediately when Waveform is active.
   */
  setAudioBuffer(buffer: AudioBuffer | null) {
    if (this.audioBuffer === buffer) {
      return;
    }
    this.audioBuffer = buffer;
    if (this.isWaveformMode && this.visible && this.data) {
      this.drawBase();
      this.drawOverlay();
    }
  }

  /**
   * Updates the active BPM bar / meter-map beatgrid config used by Waveform's
   * Live Deck and redraws immediately when Waveform is visible.
   */
  setMeterGrid(config: WaveformMeterGridConfig | null) {
    this.meterGrid = config;
    if (this.isWaveformMode && this.visible && this.data) {
      this.drawOverlay();
    }
  }

  /**
   * Resolves continuous audio playback time (seconds) for the 60fps zoomed
   * Waveform deck using the latest Web Audio anchor or wall-clock beat elapsed time.
   */
  private resolveContinuousPlaybackTime(now: number): number {
    if (!this.data || this.data.beats.length === 0) {
      return 0;
    }
    const rawBeats = this.rawData?.beats ?? this.data.beats;
    const duration = resolveWaveformTrackDuration(
      rawBeats,
      this.audioBuffer?.duration,
    );
    if (this.rawCurrentIndex < 0) {
      return 0;
    }
    const beat = rawBeats[this.rawCurrentIndex];
    const beatStart =
      typeof beat?.start === "number" && Number.isFinite(beat.start)
        ? beat.start
        : 0;
    const beatDuration =
      typeof beat?.duration === "number" &&
      Number.isFinite(beat.duration) &&
      beat.duration > 0.02
        ? beat.duration
        : 0.5;
    if (this.prefersReducedMotion()) {
      return Math.max(0, Math.min(duration, beatStart));
    }

    const { playing, anchoredTime, anchoredAt, playbackRate } =
      this.playbackMotion;
    if (anchoredTime !== null) {
      const elapsedSec = playing
        ? (Math.max(0, now - anchoredAt) / 1000) * playbackRate
        : 0;
      const candidate = anchoredTime + elapsedSec;
      // Guard against stale anchors after a jump by ensuring candidate stays near the active beat.
      if (
        candidate >= beatStart - 0.35 &&
        candidate <= beatStart + beatDuration * 1.45
      ) {
        return Math.max(0, Math.min(duration, candidate));
      }
    }
    if (playing && this.beatEnteredAt > 0) {
      const wallElapsed =
        (Math.max(0, now - this.beatEnteredAt) / 1000) * playbackRate;
      const clampedOffset = Math.min(beatDuration * 0.99, wallElapsed);
      return Math.max(0, Math.min(duration, beatStart + clampedOffset));
    }
    return Math.max(0, Math.min(duration, beatStart));
  }

  /**
   * Returns true while Waveform's zoomed deck should keep scheduling 60fps frames.
   */
  private shouldAnimateWaveformScroll(now: number): boolean {
    return (
      this.isWaveformMode &&
      this.visible &&
      this.data !== null &&
      this.currentIndex >= 0 &&
      this.playbackMotion.playing &&
      !this.prefersReducedMotion() &&
      now - this.playbackMotion.updatedAt <= 2500
    );
  }

  /**
   * Returns true while Rhythm Highway should keep scheduling 60fps scroll frames.
   */
  private shouldAnimateHighwayScroll(now: number): boolean {
    return (
      this.isHighwayMode &&
      this.visible &&
      this.data !== null &&
      this.currentIndex >= 0 &&
      this.playbackMotion.playing &&
      !this.prefersReducedMotion() &&
      now - this.playbackMotion.updatedAt <= 2500
    );
  }

  update(currentIndex: number, lastJumped: boolean, previousIndex: number | null) {
    this.syncVisualVisits();
    this.syncTiles();
    if (currentIndex === this.rawCurrentIndex && !lastJumped) {
      return;
    }
    this.cancelSubBeatSnap();
    this.beatEnteredAt = performance.now();
    if (!this.playbackMotion.playing) {
      this.playbackMotion.anchoredTime = null;
    }
    if (lastJumped) {
      if (previousIndex === null) {
        // Manual seek resets past splice continuity.
        this.recentWaveformJumps = [];
      } else if (previousIndex !== currentIndex) {
        const rawBeats = this.rawData?.beats ?? this.data?.beats ?? [];
        const fromBeat = rawBeats[previousIndex];
        const toBeat = rawBeats[currentIndex];
        if (fromBeat && toBeat) {
          // Track-end wrap finishes the last beat; branch jumps cut right at `fromBeat.start`.
          const isWrap =
            previousIndex === rawBeats.length - 1 && currentIndex === 0;
          const fromTimeSec = isWrap
            ? fromBeat.start + Math.max(0.02, fromBeat.duration)
            : fromBeat.start;
          const matchedPred = this.rawPredictedJumps.find(
            (j) => j.fromIndex === previousIndex && j.toIndex === currentIndex,
          );
          const nextSeq =
            matchedPred?.sequenceIndex ??
            ((this.recentWaveformJumps[this.recentWaveformJumps.length - 1]
              ?.sequenceIndex ?? -1) +
              1);
          this.recentWaveformJumps.push({
            fromTimeSec,
            toTimeSec: toBeat.start,
            fromIndex: previousIndex,
            toIndex: currentIndex,
            sequenceIndex: nextSeq,
          });
          if (this.recentWaveformJumps.length > 8) {
            this.recentWaveformJumps.shift();
          }
        }
      }
    }
    this.rawCurrentIndex = currentIndex;
    this.currentSubStep = 0;
    const visualIndex = this.toVisualBeatIndex(currentIndex, 0);
    const visualPrev =
      previousIndex !== null ? this.toVisualBeatIndex(previousIndex, 0) : null;
    if (visualPrev !== null && visualPrev !== visualIndex) {
      const key = `${visualPrev}:${visualIndex}`;
      this.traversedEdgeCounts.set(
        key,
        (this.traversedEdgeCounts.get(key) ?? 0) + 1,
      );
    }
    if (visualIndex >= 0) {
      this.recentTrail.push(visualIndex);
      const maxTrail = Math.max(20, resolveVisualTrailLength(this.visualDensity));
      while (this.recentTrail.length > maxTrail) {
        this.recentTrail.shift();
      }
    }
    this.currentIndex = visualIndex;
    if (lastJumped && visualPrev !== null && visualIndex >= 0) {
      this.jumpLine = {
        from: visualPrev,
        to: visualIndex,
        at: performance.now(),
        control: this.resolveJumpControl(visualPrev, visualIndex),
      };
    }
    if (this.threeDMode && this.visible) {
      const camMode = this.threeDCameraMode;
      if (camMode === "orbit" && !this.prefersReducedMotion()) {
        this.autoOrbitUntil = performance.now() + 1200;
        if (this.autoOrbitRafId === null) {
          this.lastAutoOrbitAt = performance.now();
          this.scheduleAutoOrbitFrame();
        }
      } else if (camMode === "follow" && visualIndex >= 0 && this.camera3D && this.geometry3D) {
        if (this.prefersReducedMotion()) {
          const pt3 = this.geometry3D.points[visualIndex];
          if (pt3) {
            const target = computeFollowTarget3D(
              this.threeDMode,
              pt3,
              this.camera3D.yaw,
              this.geometry3D,
              visualIndex,
            );
            this.camera3D.yaw = target.yaw;
            this.camera3D.pitch = target.pitch;
            this.camera3D.target = { ...target.target };
            this.camera3D.focusPlanetIndex = target.focusPlanetIndex ?? null;
            if (!this.userZoomed3D) {
              const baseZoom =
                target.zoom ?? getDefaultCamera3D(this.threeDMode).zoom;
              this.camera3D.zoom = this.resolveDesired3DZoom(baseZoom);
            }
            this.computePositions();
            this.computeEdgeGeometry();
            this.drawBase();
          }
        } else {
          this.autoOrbitUntil = performance.now() + 1800;
          if (this.autoOrbitRafId === null) {
            this.lastAutoOrbitAt = performance.now();
            this.scheduleAutoOrbitFrame();
          }
        }
      }
    } else if (this.isFollow2DActive && this.visible && this.data) {
      this.follow2DReturning = false;
      if (this.prefersReducedMotion()) {
        if (this.snapFollow2DToTarget()) {
          this.drawBase();
          this.drawTiles();
        }
      } else {
        this.startFollow2DAnimation();
      }
    }
    this.drawOverlay();
    this.scheduleSubBeatSnap();
  }

  reset() {
    this.cancelSubBeatSnap();
    this.rawCurrentIndex = -1;
    this.currentSubStep = 0;
    this.currentIndex = -1;
    this.jumpLine = null;
    this.rawSelectedEdge = null;
    this.selectedEdge = null;
    this.rawPredictedJumps = [];
    this.predictedJumps = [];
    this.predictedJumpControls = [];
    this.traversedEdgeCounts.clear();
    this.recentTrail = [];
    this.recentWaveformJumps = [];
    this.beatEnteredAt = 0;
    this.playbackMotion = {
      playing: false,
      anchoredTime: null,
      anchoredAt: 0,
      playbackRate: 1,
      updatedAt: 0,
    };
    this.cancelOverlayAnimation();
    this.cancelAutoOrbit();
    this.cancelFollow2D();
    this.follow2DReturning = false;
    if (this.isFollow2DActive && this.data) {
      this.snapFollow2DToTarget();
      this.drawBase();
      this.drawTiles();
    }
    this.syncVisualVisits();
    this.syncTiles();
    this.drawOverlay();
  }

  destroy() {
    // An unfinished drag reverts, so a layout switch never leaves an uncommitted pair.
    this.cancelAnchorDrag();
    this.cancelSubBeatSnap();
    this.overlayCanvas.removeEventListener("click", this.handleCanvasClick);
    this.overlayCanvas.removeEventListener("pointermove", this.handlePointerMove);
    this.overlayCanvas.removeEventListener("pointerleave", this.handlePointerLeave);
    this.overlayCanvas.removeEventListener("pointerdown", this.handlePointerDown);
    this.overlayCanvas.removeEventListener("pointerup", this.handlePointerUp);
    this.overlayCanvas.removeEventListener("pointercancel", this.handlePointerCancel);
    this.overlayCanvas.removeEventListener("touchstart", this.handleTouchStart);
    this.overlayCanvas.removeEventListener("wheel", this.handleWheel);
    this.overlayCanvas.removeEventListener("contextmenu", this.handleContextMenu);
    // Removed canvases hold their bitmaps until GC, too long on low-memory devices.
    const canvasesToRemove = this.canvases;
    this.webgl3D?.dispose();
    this.webgl3D = null;
    this.sampled3DEdgeCache = null;
    this.positions3DStale = false;
    for (const canvas of canvasesToRemove) {
      canvas.width = 0;
      canvas.height = 0;
      canvas.remove();
    }
    this.rawData = null;
    this.data = null;
    this.rawEdgeByVisualEdge.clear();
    this.visualEdgeByRawEdge.clear();
    this.syncVisualVisits = () => {};
    this.positions = [];
    this.pitchColors = [];
    this.matrixGrid = null;
    this.projected3D = [];
    this.geometry3D = null;
    this.orbitDrag = null;
    this.panDrag = null;
    this.onViewportChange = null;
    this.rawSelectedEdge = null;
    this.selectedEdge = null;
    this.rawPredictedJumps = [];
    this.predictedJumps = [];
    this.predictedJumpControls = [];
    this.rawAnchorEdit = null;
    this.anchorEdit = null;
    this.traversedEdgeCounts.clear();
    this.recentTrail = [];
    this.recentWaveformJumps = [];
    this.beatEnteredAt = 0;
    this.playbackMotion = {
      playing: false,
      anchoredTime: null,
      anchoredAt: 0,
      playbackRate: 1,
      updatedAt: 0,
    };
    this.edgeGeometry = new WeakMap();
    this.bendCache.clear();
    this.cancelOverlayAnimation();
    this.cancelAutoOrbit();
    this.cancelFollow2D();
  }

  setOnSelect(handler: (index: number) => void) {
    this.onSelect = handler;
  }

  setOnEdgeSelect(handler: (edge: Edge | null) => void) {
    this.onEdgeSelect = handler;
  }

  /**
   * Registers a callback notified whenever the user modifies or resets the viewport.
   */
  setOnViewportChange(handler: ((dirty: boolean) => void) | null) {
    this.onViewportChange = handler;
  }

  /**
   * Resets 2D zoom/pan or 3D camera zoom/pan/orbit back to the layout default.
   */
  resetViewport() {
    this.cancelFollow2D();
    this.follow2DReturning = false;
    this.follow2DPanOffsetX = 0;
    this.follow2DPanOffsetY = 0;
    this.userZoomed2DFollow = false;
    this.manualFollowZoom2D = null;
    this.userOrbited3D = false;
    this.userZoomed3D = false;
    this.panDrag = null;
    this.orbitDrag = null;
    if (this.threeDMode) {
      this.viewZoom = 1;
      this.viewPanX = 0;
      this.viewPanY = 0;
      this.viewRotation = 0;
      this.camera3D = getDefaultCamera3D(this.threeDMode);
      this.camera3D.zoom = this.resolveDesired3DZoom(this.camera3D.zoom);
      if (this.data) {
        this.computePositions();
        this.computeEdgeGeometry();
      }
    } else if (this.isFollow2DActive && this.data) {
      this.snapFollow2DToTarget();
    } else {
      this.viewZoom = 1;
      this.viewPanX = 0;
      this.viewPanY = 0;
      this.viewRotation = 0;
    }
    this.drawBase();
    this.drawTiles();
    this.drawOverlay();
    this.syncViewportDirty();
  }

  private computeViewportDirty(): boolean {
    if (this.threeDMode && this.camera3D) {
      return (
        this.userOrbited3D ||
        this.userZoomed3D ||
        Math.abs(this.camera3D.panX ?? 0) > 0.5 ||
        Math.abs(this.camera3D.panY ?? 0) > 0.5
      );
    }
    if (this.isFollow2DActive) {
      return (
        this.userZoomed2DFollow ||
        Math.abs(this.follow2DPanOffsetX) > 0.5 ||
        Math.abs(this.follow2DPanOffsetY) > 0.5
      );
    }
    return (
      Math.abs(this.viewZoom - 1) > 1e-3 ||
      Math.abs(this.viewPanX) > 0.5 ||
      Math.abs(this.viewPanY) > 0.5 ||
      Math.abs(this.viewRotation) > 1e-3
    );
  }

  private syncViewportDirty(): void {
    const next = this.computeViewportDirty();
    if (next !== this.viewportDirty) {
      this.viewportDirty = next;
      this.onViewportChange?.(next);
    }
  }

  private apply2DViewportTransform(ctx: CanvasRenderingContext2D): void {
    if (
      this.has2DViewportTransform &&
      typeof ctx.translate === "function" &&
      typeof ctx.scale === "function"
    ) {
      ctx.translate(this.viewPanX, this.viewPanY);
      if (
        Math.abs(this.viewRotation) > 1e-5 &&
        typeof ctx.rotate === "function"
      ) {
        ctx.rotate(-this.viewRotation);
      }
      ctx.scale(this.viewZoom, this.viewZoom);
    }
  }

  /**
   * Sets 2D viewport pan, zoom, and rotation so `(worldX, worldY)` maps directly
   * onto screen anchor `(anchorX, anchorY)`.
   */
  private set2DViewFromAnchor(
    worldX: number,
    worldY: number,
    anchorX: number,
    anchorY: number,
    zoom: number,
    rotation: number,
  ): void {
    const c = Math.cos(rotation);
    const s = Math.sin(rotation);
    this.viewZoom = zoom;
    this.viewRotation = rotation;
    this.viewPanX = anchorX - zoom * (worldX * c + worldY * s);
    this.viewPanY = anchorY - zoom * (-worldX * s + worldY * c);
  }

  private screenToWorld(sx: number, sy: number): Point {
    if (!this.has2DViewportTransform) {
      return { x: sx, y: sy };
    }
    const dx = (sx - this.viewPanX) / this.viewZoom;
    const dy = (sy - this.viewPanY) / this.viewZoom;
    if (Math.abs(this.viewRotation) <= 1e-5) {
      return { x: dx, y: dy };
    }
    const c = Math.cos(this.viewRotation);
    const s = Math.sin(this.viewRotation);
    return {
      x: dx * c - dy * s,
      y: dx * s + dy * c,
    };
  }

  setSelectedEdge(edge: Edge | null) {
    this.rawSelectedEdge = edge;
    this.selectedEdge = this.toVisualEdge(edge);
    this.drawOverlay();
  }

  /**
   * Updates the ordered list of upcoming predicted jumps to render on the overlay.
   */
  setPredictedJumps(jumps: readonly PredictedJump[]) {
    if (predictedJumpsEqual(this.rawPredictedJumps, jumps)) {
      return;
    }
    this.rawPredictedJumps = jumps.map((jump) => ({ ...jump }));
    this.predictedJumps = this.rawPredictedJumps.map((jump) => ({
      ...jump,
      fromIndex: this.toVisualBeatIndex(jump.fromIndex),
      toIndex: this.toVisualBeatIndex(jump.toIndex),
    }));
    this.syncPredictedJumpControls();
    this.drawOverlay();
  }

  setAnchorHighlightEnabled(enabled: boolean) {
    if (enabled === this.anchorHighlightEnabled) {
      return;
    }
    this.anchorHighlightEnabled = enabled;
    this.drawBase();
  }

  setOnAnchorEditChange(handler: AnchorEditHandler) {
    this.onAnchorEditChange = handler;
  }

  setOnAnchorEditCommit(handler: AnchorEditHandler) {
    this.onAnchorEditCommit = handler;
  }

  // Apps echo each drag step back here, so hover and cursor reset only when edit mode turns on or off.
  setAnchorEdit(state: AnchorEditState | null) {
    const current = this.rawAnchorEdit;
    if (
      state &&
      current &&
      state.src === current.src &&
      state.dest === current.dest &&
      state.active === current.active
    ) {
      return;
    }
    const modeChanged = (state === null) !== (current === null);
    this.rawAnchorEdit = state ? { ...state } : null;
    this.anchorEdit = state
      ? {
          src: this.toVisualBeatIndex(state.src),
          dest: this.toVisualBeatIndex(state.dest),
          active: state.active,
        }
      : null;
    if (!state) {
      this.anchorDrag = null;
    }
    if (modeChanged) {
      this.clearHoveredBeat();
    }
    this.drawOverlay();
  }

  resizeNow() {
    this.resize();
  }

  // In stacking order, bottom to top.
  private get canvases() {
    if (this.webgl3D) {
      return [this.baseCanvas, this.webgl3D.canvas, this.overlayCanvas];
    }
    return this.tileCanvas
      ? [this.baseCanvas, this.tileCanvas, this.overlayCanvas]
      : [this.baseCanvas, this.overlayCanvas];
  }

  private applyCanvasStyles() {
    for (const canvas of this.canvases) {
      canvas.style.position = "absolute";
      canvas.style.inset = "0";
      canvas.style.width = "100%";
      canvas.style.height = "100%";
    }
  }

  private resize() {
    const rect = this.container.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    if (
      rect.width === this.size.width &&
      rect.height === this.size.height &&
      dpr === this.dpr
    ) {
      return;
    }
    this.dpr = dpr;
    this.size = { width: rect.width, height: rect.height };
    this.baseCanvasNeedsClearForWebGL = true;
    this.clearHoveredBeat();
    for (const canvas of this.canvases) {
      const scale =
        this.webgl3D && canvas === this.webgl3D.canvas
          ? Math.min(2, dpr)
          : dpr;
      canvas.width = Math.max(1, Math.round(rect.width * scale));
      canvas.height = Math.max(1, Math.round(rect.height * scale));
    }
    this.baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.tileCtx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (this.background) {
      const x = rect.width / 2;
      const y = rect.height / 2;
      this.backgroundFill = this.baseCtx.createRadialGradient(x, y, 0, x, y, Math.min(x, y));
      this.backgroundFill.addColorStop(0, this.background.inner);
      this.backgroundFill.addColorStop(1, this.background.outer);
    }
    if (this.data) {
      this.computePositions();
      this.computeEdgeGeometry();
      if (this.isFollow2DActive) {
        this.snapFollow2DToTarget();
      }
      this.drawBase();
      this.drawTiles();
      this.drawOverlay();
    } else {
      this.drawBase();
    }
  }

  private computePositions() {
    if (!this.data) {
      return;
    }
    const { width, height } = this.size;
    if (this.threeDMode && this.camera3D) {
      const result = projectViz3DBeats(
        this.threeDMode,
        this.data.beats,
        this.camera3D,
        width,
        height,
        this.data.tracks,
        this.positions,
        this.projected3D,
      );
      this.positions = result.positions;
      this.projected3D = result.projected;
      this.geometry3D = result.geometry;
      this.positions3DStale = false;
    } else {
      this.positions = this.positioner(this.data, width, height);
      this.projected3D = [];
      this.geometry3D = null;
      this.positions3DStale = false;
    }
    this.center = { x: width / 2, y: height / 2 };
    this.bendCache.clear();
    if (this.jumpLine) {
      this.jumpLine.control = this.resolveJumpControl(this.jumpLine.from, this.jumpLine.to);
    }
    this.syncPredictedJumpControls();
  }

  /**
   * Caches the sampled 3D branch edges (`<= 450`) and their deduplicated endpoint
   * indices so drag/orbit frames never iterate all edges.
   */
  private getSampled3DEdges(): {
    edges: Edge[];
    anchorEdge: Edge | null;
    maxDistance: number;
    endpointIndices: number[];
  } | null {
    if (!this.data || !this.threeDMode) {
      return null;
    }
    const highlightedAnchorEdgeId =
      this.data.userAnchorEdgeId ??
      (this.anchorHighlightEnabled ? this.data.anchorEdgeId : null);
    let deletedCount = 0;
    for (let i = 0; i < this.data.edges.length; i += 1) {
      if (this.data.edges[i].deleted) {
        deletedCount += 1;
      }
    }
    const anchorKey = `${highlightedAnchorEdgeId ?? "none"}|${this.data.edges.length}|${deletedCount}`;
    if (
      this.sampled3DEdgeCache &&
      this.sampled3DEdgeCache.edgesRef === this.data.edges &&
      this.sampled3DEdgeCache.anchorKey === anchorKey
    ) {
      return this.sampled3DEdgeCache;
    }

    const activeEdges: Edge[] = [];
    let maxDistance = 0;
    let anchorEdge: Edge | null = null;
    for (const edge of this.data.edges) {
      if (edge.deleted) continue;
      activeEdges.push(edge);
      if (edge.distance > maxDistance) {
        maxDistance = edge.distance;
      }
      if (highlightedAnchorEdgeId !== null && edge.id === highlightedAnchorEdgeId) {
        anchorEdge = edge;
      }
    }
    const edgeStep =
      activeEdges.length > 450 ? Math.ceil(activeEdges.length / 450) : 1;
    const sampled: Edge[] = [];
    const indexSet = new Set<number>();
    for (let i = 0; i < activeEdges.length; i += edgeStep) {
      const edge = activeEdges[i];
      sampled.push(edge);
      indexSet.add(edge.src.which);
      indexSet.add(edge.dest.which);
    }
    if (anchorEdge) {
      indexSet.add(anchorEdge.src.which);
      indexSet.add(anchorEdge.dest.which);
    }
    const endpointIndices = Array.from(indexSet);
    this.sampled3DEdgeCache = {
      edgesRef: this.data.edges,
      anchorKey,
      edges: sampled,
      anchorEdge,
      maxDistance,
      endpointIndices,
    };
    return this.sampled3DEdgeCache;
  }

  /**
   * Projects only the sparse indices needed by 2D branch edges and the active
   * overlay comet when WebGL is drawing the full 3D point cloud on the GPU.
   */
  private computeCameraMotion3DPositions(): void {
    if (!this.data || !this.threeDMode || !this.camera3D) {
      return;
    }
    if (
      !this.webgl3D ||
      !this.geometry3D ||
      this.positions.length !== this.geometry3D.points.length ||
      this.projected3D.length !== this.geometry3D.points.length ||
      this.positions.length <= 1000
    ) {
      this.computePositions();
      return;
    }
    const indices = new Set<number>();
    if (this.currentIndex >= 0) {
      indices.add(this.currentIndex);
    }
    for (const idx of this.recentTrail) {
      indices.add(idx);
    }
    if (this.hoveredBeat !== null) {
      indices.add(this.hoveredBeat);
    }
    if (this.selectedEdge) {
      indices.add(this.selectedEdge.src.which);
      indices.add(this.selectedEdge.dest.which);
    }
    if (this.jumpLine) {
      indices.add(this.jumpLine.from);
      indices.add(this.jumpLine.to);
    }
    for (const jump of this.predictedJumps) {
      indices.add(jump.fromIndex);
      indices.add(jump.toIndex);
    }
    projectSelectedViz3DIndices(
      this.geometry3D,
      indices,
      this.camera3D,
      this.size.width,
      this.size.height,
      this.positions,
      this.projected3D,
    );
    this.positions3DStale = true;
    this.center = { x: this.size.width / 2, y: this.size.height / 2 };
    if (this.jumpLine) {
      this.jumpLine.control = this.resolveJumpControl(this.jumpLine.from, this.jumpLine.to);
    }
    this.syncPredictedJumpControls();
  }

  private ensureFresh3DPositions(): void {
    if (this.positions3DStale && this.threeDMode && this.camera3D && this.data) {
      this.computePositions();
    }
  }

  private syncPredictedJumpControls() {
    this.predictedJumpControls = this.predictedJumps.map((jump) =>
      this.resolveJumpControl(jump.fromIndex, jump.toIndex),
    );
  }

  private computeEdgeGeometry() {
    if (!this.data) {
      return;
    }
    this.edgeGeometry = new WeakMap();
    // 3D modes lazily compute & cache only the sampled edges actually rendered
    // (<= MAX_3D_EDGES) via `getEdgeGeometry`, avoiding O(E) trig work per camera frame.
    if (this.threeDMode) {
      return;
    }
    for (const edge of this.data.edges) {
      if (edge.deleted) {
        continue;
      }
      const from = this.positions[edge.src.which];
      const to = this.positions[edge.dest.which];
      if (!from || !to) {
        continue;
      }
      this.edgeGeometry.set(
        edge,
        this.resolveEdgeGeometry(edge, from, to, edge.src.which, edge.dest.which)
      );
    }
  }

  private updateTheme() {
    const styles = getComputedStyle(document.documentElement);
    this.theme.edgeStroke =
      styles.getPropertyValue("--edge-stroke").trim() || this.theme.edgeStroke;
    this.theme.beatFill =
      styles.getPropertyValue("--beat-fill").trim() || this.theme.beatFill;
    this.theme.edgeSelected =
      styles.getPropertyValue("--edge-selected").trim() ||
      this.theme.edgeSelected;
    this.theme.beatHighlight =
      styles.getPropertyValue("--beat-highlight").trim() ||
      this.theme.beatHighlight;
    this.theme.beatHighlightRgb = this.parseThemeColor(this.theme.beatHighlight);
    this.jumpFadeColors = Array.from({ length: JUMP_FADE_STEPS }, (_, step) =>
      this.resolveBeatHighlightColor(1 - step / JUMP_FADE_STEPS)
    );
  }

  private parseThemeColor(color: string) {
    const value = color.trim();
    if (value.startsWith("#")) {
      const hex = value.slice(1);
      const normalized =
        hex.length === 3
          ? hex
              .split("")
              .map((ch) => ch + ch)
              .join("")
          : hex.slice(0, 6);
      const r = Number.parseInt(normalized.slice(0, 2), 16);
      const g = Number.parseInt(normalized.slice(2, 4), 16);
      const b = Number.parseInt(normalized.slice(4, 6), 16);
      if (
        Number.isFinite(r) &&
        Number.isFinite(g) &&
        Number.isFinite(b)
      ) {
        return { r, g, b };
      }
    }
    const match = /rgba?\(([^)]+)\)/i.exec(value);
    if (match) {
      const parts = match[1].split(",").map((val) => Number.parseFloat(val));
      if (parts.length >= 3 && parts.every((val) => Number.isFinite(val))) {
        return { r: parts[0], g: parts[1], b: parts[2] };
      }
    }
    return null;
  }

  /**
   * Resolves a beat's color from an external color array, applying optional
   * alpha transparency and falling back when unavailable.
   */
  private resolveColorEntry(
    color: string | null | undefined,
    alpha: number,
    fallback: string
  ): string {
    if (!color) {
      return fallback;
    }
    const normalizedAlpha = Math.min(Math.max(alpha, 0), 1);
    // Return the raw beat color when fully opaque to preserve exact hex values.
    if (normalizedAlpha >= 1) {
      return color;
    }
    const rgb = this.parseThemeColor(color);
    if (!rgb) {
      return color;
    }
    return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${normalizedAlpha})`;
  }

  /**
   * Resolves a beat's upstream timbre-based color from `beatColors`,
   * applying optional alpha transparency and falling back when unavailable.
   */
  private resolveEngineBeatColor(
    beatIndex: number,
    alpha: number,
    fallback: string
  ): string {
    return this.resolveColorEntry(
      this.data?.beatColors?.[beatIndex],
      alpha,
      fallback
    );
  }

  /**
   * Resolves a beat's Circle-of-Fifths pitch color from `pitchColors`,
   * applying optional alpha transparency and falling back when unavailable.
   */
  private resolvePitchBeatColor(
    beatIndex: number,
    alpha: number,
    fallback: string
  ): string {
    return this.resolveColorEntry(
      this.pitchColors[beatIndex],
      alpha,
      fallback
    );
  }

  /**
   * Resolves the Classic layout tile color for a beat, switching to pitch colors
   * when Pitch mode is active.
   */
  private resolveTileColor(index: number): string {
    const engineColor = this.data?.beatColors?.[index] || this.theme.beatFill;
    if (this.visualPreferences.visualEffectMode === "4") {
      return this.resolvePitchBeatColor(index, 1, engineColor);
    }
    return engineColor;
  }

  setVisualPreferences(prefs: VisualPreferences) {
    const prevDensity = normalizeVisualDensity(
      this.visualPreferences.visualDensity,
    );
    const prevSubBeatSnap = Boolean(this.visualPreferences.subBeatSnap);
    const wasFollow2D = this.isFollow2DActive;
    const prevFollowZoom = clampFollow2DZoom(
      this.visualPreferences.followPlayhead2DZoom,
    );
    const prevThreeDZoom = clampThreeDCameraZoom(
      this.visualPreferences.threeDCameraZoom,
    );
    this.visualPreferences = prefs;
    const nextDensity = normalizeVisualDensity(prefs.visualDensity);
    const nextSubBeatSnap = Boolean(prefs.subBeatSnap);
    if (nextDensity !== prevDensity && this.rawData) {
      this.cancelSubBeatSnap();
      this.applyExpandedData(false);
    } else if (nextSubBeatSnap !== prevSubBeatSnap) {
      this.cancelSubBeatSnap();
      if (this.rawCurrentIndex >= 0 && this.data) {
        this.currentSubStep = this.shouldUseSubBeatSnap()
          ? this.resolveSubBeatTiming(performance.now()).step
          : 0;
        this.currentIndex = this.toVisualBeatIndex(
          this.rawCurrentIndex,
          this.currentSubStep,
        );
        this.scheduleSubBeatSnap();
      }
    }
    if (!this.threeDMode && prefs.lock2DViewport) {
      this.panDrag = null;
    }
    if (this.isFollow2DSupported) {
      const nowFollow2D = this.isFollow2DActive;
      const nextFollowZoom = clampFollow2DZoom(prefs.followPlayhead2DZoom);
      if (nextFollowZoom !== prevFollowZoom) {
        // Explicit preference slider changes supersede any prior wheel override.
        this.userZoomed2DFollow = false;
        this.manualFollowZoom2D = null;
      }
      if (nowFollow2D) {
        this.follow2DReturning = false;
        if (this.data) {
          if (this.prefersReducedMotion() || !this.visible) {
            this.cancelFollow2D();
            this.snapFollow2DToTarget();
          } else {
            this.startFollow2DAnimation();
          }
        }
      } else if (wasFollow2D) {
        this.follow2DPanOffsetX = 0;
        this.follow2DPanOffsetY = 0;
        this.userZoomed2DFollow = false;
        this.manualFollowZoom2D = null;
        this.triggerFollow2DReturn();
      }
      this.syncViewportDirty();
    }
    if (this.threeDMode) {
      const camMode = this.threeDCameraMode;
      const nextThreeDZoom = clampThreeDCameraZoom(prefs.threeDCameraZoom);
      if (nextThreeDZoom !== prevThreeDZoom) {
        // Explicit 3D zoom slider changes supersede any prior wheel override.
        this.userZoomed3D = false;
      }
      const focusIndex =
        this.currentIndex >= 0
          ? this.currentIndex
          : this.threeDMode === "orrery" || this.threeDMode === "multi-orrery"
            ? 0
            : -1;
      if (camMode !== "follow" && this.camera3D) {
        this.camera3D.focusPlanetIndex = null;
        this.camera3D.target = { x: 0, y: 0, z: 0 };
        if (!this.userZoomed3D) {
          this.camera3D.zoom = this.resolveDesired3DZoom(
            getDefaultCamera3D(this.threeDMode).zoom,
          );
        }
        if (this.data) {
          this.computePositions();
          this.computeEdgeGeometry();
        }
      }
      if (camMode === "still") {
        this.cancelAutoOrbit();
      } else if (
        camMode === "follow" &&
        focusIndex >= 0 &&
        this.camera3D &&
        this.geometry3D
      ) {
        if (this.prefersReducedMotion()) {
          const pt3 = this.geometry3D.points[focusIndex];
          if (pt3) {
            const target = computeFollowTarget3D(
              this.threeDMode,
              pt3,
              this.camera3D.yaw,
              this.geometry3D,
              focusIndex,
            );
            this.camera3D.yaw = target.yaw;
            this.camera3D.pitch = target.pitch;
            this.camera3D.target = { ...target.target };
            this.camera3D.focusPlanetIndex = target.focusPlanetIndex ?? null;
            if (!this.userZoomed3D) {
              const baseZoom =
                target.zoom ?? getDefaultCamera3D(this.threeDMode).zoom;
              this.camera3D.zoom = this.resolveDesired3DZoom(baseZoom);
            }
            this.computePositions();
            this.computeEdgeGeometry();
          }
        } else if (this.visible) {
          this.autoOrbitUntil = performance.now() + 1800;
          if (this.autoOrbitRafId === null) {
            this.lastAutoOrbitAt = performance.now();
            this.scheduleAutoOrbitFrame();
          }
        }
      } else if (camMode === "follow" && this.camera3D && !this.userZoomed3D) {
        this.camera3D.zoom = this.resolveDesired3DZoom(
          getDefaultCamera3D(this.threeDMode).zoom,
        );
        if (this.data) {
          this.computePositions();
          this.computeEdgeGeometry();
        }
      }
      this.syncViewportDirty();
    }
    this.drawBase();
    this.drawTiles();
    this.drawOverlay();
  }

  // An opaque base starts black, so its background is painted even before data arrives.
  private drawBase() {
    if (!this.visible || (!this.data && !this.backgroundFill)) {
      return;
    }
    const { width, height } = this.size;

    // Fast pure-GPU WebGL path: when WebGL draws backdrop + edges + spine + particles,
    // keep baseCanvas untouched during 180Hz drag/orbit frames so Chromium never re-composites it.
    if (
      this.data &&
      this.threeDMode &&
      this.camera3D &&
      this.webgl3D &&
      webglDrawsCompleteBackdrop(this.threeDMode)
    ) {
      if (this.baseCanvasNeedsClearForWebGL) {
        if (this.backgroundFill) {
          this.baseCtx.fillStyle = this.backgroundFill;
          this.baseCtx.fillRect(0, 0, width, height);
        } else {
          this.baseCtx.clearRect(0, 0, width, height);
        }
        this.baseCanvasNeedsClearForWebGL = false;
      }
      const helpers = this.createCustomRenderHelpers();
      if (helpers) {
        const sampled = this.getSampled3DEdges();
        const usedWebGL = drawViz3DBase(
          this.threeDMode,
          helpers,
          this.camera3D,
          this.projected3D,
          this.webgl3D,
          sampled ?? undefined,
        );
        if (usedWebGL) {
          return;
        }
      }
    }

    this.baseCanvasNeedsClearForWebGL = true;
    if (this.backgroundFill) {
      this.baseCtx.fillStyle = this.backgroundFill;
      this.baseCtx.fillRect(0, 0, width, height);
    } else {
      this.baseCtx.clearRect(0, 0, width, height);
    }
    if (!this.data) {
      this.webgl3D?.clear();
      return;
    }
    this.baseCtx.save();
    this.apply2DViewportTransform(this.baseCtx);
    this.baseCtx.lineWidth = 1;

    const isMultiTrack = (this.data.tracks?.length ?? 0) >= 2;
    if (this.isMatrixMode) {
      this.drawMatrixBase(width, height);
      this.baseCtx.restore();
      return;
    } else if (this.threeDMode && this.camera3D) {
      const helpers = this.createCustomRenderHelpers();
      if (helpers) {
        const sampled = this.getSampled3DEdges();
        drawViz3DBase(
          this.threeDMode,
          helpers,
          this.camera3D,
          this.projected3D,
          this.webgl3D,
          sampled ?? undefined,
        );
        this.baseCtx.restore();
        return;
      }
    } else if (this.customMode !== null) {
      const helpers = this.createCustomRenderHelpers();
      if (helpers) {
        if (this.customMode === "soundscape") {
          drawSoundscapeBase(helpers);
        } else if (this.customMode === "horizon") {
          drawHorizonBase(helpers);
        } else if (this.customMode === "waveform") {
          drawWaveformBase(helpers);
        } else if (this.customMode === "constellation") {
          drawConstellationBase(helpers);
        } else if (this.customMode === "tapestry") {
          drawTapestryBase(helpers);
        } else if (this.customMode === "metro") {
          drawMetroBase(helpers);
        } else if (this.customMode === "highway") {
          drawHighwayBase(helpers);
        } else if (this.customMode === "river") {
          drawRiverBase(helpers);
        } else if (this.customMode === "multi-turntables") {
          drawMultiTurntablesBase(helpers);
        } else if (this.customMode === "multi-chord") {
          drawMultiChordBase(helpers);
        } else if (this.customMode === "multi-highway") {
          drawMultiHighwayBase(helpers);
        } else if (this.customMode === "multi-band-highway") {
          drawMultiBandHighwayBase(helpers);
        }
        this.baseCtx.restore();
        return;
      }
    } else if (isMultiTrack) {
      this.drawMultiTrackLanes();
    }

    const edges = this.data.edges;
    const step =
      edges.length > MAX_EDGES_BASE
        ? Math.ceil(edges.length / MAX_EDGES_BASE)
        : 1;

    const { visualEffectMode, useSquareBeats } = this.visualPreferences;
    let maxDistance = 0;
    if (visualEffectMode === "2") {
      for (const e of edges) {
        if (!e.deleted && e.distance > maxDistance) {
          maxDistance = e.distance;
        }
      }
    }

    if (visualEffectMode === "0") {
      // Edges are split into layers by source beat, one path each, so overlapping edges build up alpha.
      this.baseCtx.strokeStyle = this.theme.edgeStroke;
      for (let layer = 0; layer < EDGE_LAYERS; layer += 1) {
        let drawn = false;
        this.baseCtx.beginPath();
        for (let i = 0; i < edges.length; i += step) {
          const edge = edges[i];
          if (edge.deleted || edge.src.which % EDGE_LAYERS !== layer) {
            continue;
          }
          const from = this.positions[edge.src.which];
          const to = this.positions[edge.dest.which];
          if (!from || !to) {
            continue;
          }
          const geometry = this.getEdgeGeometry(edge);
          this.baseCtx.moveTo(from.x, from.y);
          if (geometry?.bend && geometry.control) {
            this.baseCtx.quadraticCurveTo(
              geometry.control[0],
              geometry.control[1],
              to.x,
              to.y
            );
          } else {
            this.baseCtx.lineTo(to.x, to.y);
          }
          drawn = true;
        }
        if (drawn) {
          this.baseCtx.stroke();
        }
      }
    } else {
      for (let i = 0; i < edges.length; i += step) {
        const edge = edges[i];
        if (edge.deleted) {
          continue;
        }
        const from = this.positions[edge.src.which];
        const to = this.positions[edge.dest.which];
        if (!from || !to) {
          continue;
        }
        if (visualEffectMode === "1") {
          const gradient = this.baseCtx.createLinearGradient(
            from.x,
            from.y,
            to.x,
            to.y
          );
          let hue1 = (edge.src.which / Math.max(1, this.positions.length)) * 360;
          let hue2 = (edge.dest.which / Math.max(1, this.positions.length)) * 360;
          if (Math.abs(hue1 - hue2) > 180) {
            if (hue1 < hue2) {
              hue1 += 360;
            } else {
              hue2 += 360;
            }
          }
          gradient.addColorStop(0, `hsla(${hue1 % 360}, 100%, 65%, 0.6)`);
          gradient.addColorStop(
            0.5,
            `hsla(${((hue1 + hue2) / 2) % 360}, 100%, 65%, 0.6)`
          );
          gradient.addColorStop(1, `hsla(${hue2 % 360}, 100%, 65%, 0.6)`);
          this.baseCtx.strokeStyle = gradient;
        } else if (visualEffectMode === "2") {
          const similarity =
            maxDistance > 0 ? 1 - edge.distance / maxDistance : 1;
          const hue = similarity * 140;
          this.baseCtx.strokeStyle = `hsla(${hue}, 100%, 50%, 0.7)`;
        } else if (visualEffectMode === "3") {
          this.baseCtx.strokeStyle = this.resolveEngineBeatColor(
            edge.src.which,
            0.6,
            this.theme.edgeStroke
          );
        } else {
          this.baseCtx.strokeStyle = this.resolvePitchBeatColor(
            edge.src.which,
            0.6,
            this.theme.edgeStroke
          );
        }
        const geometry = this.getEdgeGeometry(edge);
        this.baseCtx.beginPath();
        this.baseCtx.moveTo(from.x, from.y);
        if (geometry?.bend && geometry.control) {
          this.baseCtx.quadraticCurveTo(
            geometry.control[0],
            geometry.control[1],
            to.x,
            to.y
          );
        } else {
          this.baseCtx.lineTo(to.x, to.y);
        }
        this.baseCtx.stroke();
      }
    }

    const highlightedAnchorEdgeId =
      this.data.userAnchorEdgeId ??
      (this.anchorHighlightEnabled ? this.data.anchorEdgeId : null);
    if (highlightedAnchorEdgeId !== null) {
      for (const edge of edges) {
        if (edge.deleted || edge.id !== highlightedAnchorEdgeId) {
          continue;
        }
        this.drawEdge(this.baseCtx, edge, ANCHOR_HIGHLIGHT_COLOR, 1.8);
        break;
      }
    }

    if (!this.tileCanvas) {
      if (isMultiTrack && visualEffectMode === "0" && !useSquareBeats) {
        for (let i = 0; i < this.positions.length; i += 1) {
          const p = this.positions[i];
          this.baseCtx.fillStyle =
            this.data.beatColors?.[i] || this.theme.beatFill;
          this.baseCtx.beginPath();
          this.baseCtx.arc(p.x, p.y, BEAT_DOT_RADIUS_PX, 0, Math.PI * 2);
          this.baseCtx.fill();
        }
      } else if (visualEffectMode === "0" && !useSquareBeats) {
        this.baseCtx.fillStyle = this.theme.beatFill;
        this.baseCtx.beginPath();
        for (const p of this.positions) {
          this.baseCtx.moveTo(p.x + BEAT_DOT_RADIUS_PX, p.y);
          this.baseCtx.arc(p.x, p.y, BEAT_DOT_RADIUS_PX, 0, Math.PI * 2);
        }
        this.baseCtx.fill();
      } else {
        this.baseCtx.fillStyle = this.theme.beatFill;
        for (let i = 0; i < this.positions.length; i += 1) {
          if (visualEffectMode === "1") {
            this.baseCtx.fillStyle = `hsl(${(i / Math.max(1, this.positions.length)) * 360}, 100%, 65%)`;
          } else if (visualEffectMode === "2") {
            let bestDistance = maxDistance;
            for (const e of edges) {
              if (!e.deleted && e.src.which === i && e.distance < bestDistance) {
                bestDistance = e.distance;
              }
            }
            const similarity =
              maxDistance > 0 ? 1 - bestDistance / maxDistance : 1;
            const hue = similarity * 140;
            this.baseCtx.fillStyle = `hsla(${hue}, 100%, 65%, 0.8)`;
          } else if (visualEffectMode === "3") {
            this.baseCtx.fillStyle = this.resolveEngineBeatColor(
              i,
              1,
              this.theme.beatFill
            );
          } else if (visualEffectMode === "4") {
            this.baseCtx.fillStyle = this.resolvePitchBeatColor(
              i,
              1,
              this.theme.beatFill
            );
          }
          const p = this.positions[i];
          if (useSquareBeats) {
            this.baseCtx.save();
            this.baseCtx.translate(p.x, p.y);
            const angle = Math.atan2(p.y - this.center.y, p.x - this.center.x);
            this.baseCtx.rotate(angle);
            this.baseCtx.fillRect(-2, -2, 4, 4);
            this.baseCtx.restore();
          } else {
            this.baseCtx.beginPath();
            this.baseCtx.arc(p.x, p.y, BEAT_DOT_RADIUS_PX, 0, Math.PI * 2);
            this.baseCtx.fill();
          }
        }
      }
    }
    this.baseCtx.restore();
  }

  private drawTiles() {
    if (!this.tileCtx || !this.data || !this.visible) {
      return;
    }
    const { beatVisits: visits } = this.data;
    this.paintedVisits = [...visits];
    this.tileScale = resolveTileScale(visits.reduce((max, n) => Math.max(max, n), 0));
    this.tileCtx.clearRect(0, 0, this.size.width, this.size.height);
    this.tileCtx.save();
    this.apply2DViewportTransform(this.tileCtx);
    for (let i = 0; i < visits.length; i += 1) {
      this.paintTile(this.tileCtx, i, this.resolveTileColor(i));
    }
    this.tileCtx.restore();
  }

  // Repaints only tiles whose count changed, unless the scale moved, which resizes every tile.
  private syncTiles() {
    if (!this.tileCtx || !this.data || !this.visible) {
      return;
    }
    const { beatVisits: visits } = this.data;
    const changed: number[] = [];
    let maxVisits = 0;
    for (let i = 0; i < visits.length; i += 1) {
      maxVisits = Math.max(maxVisits, visits[i]);
      if (visits[i] !== this.paintedVisits[i]) {
        changed.push(i);
      }
    }
    if (resolveTileScale(maxVisits) !== this.tileScale) {
      this.drawTiles();
      return;
    }
    if (changed.length === 0) {
      return;
    }
    this.tileCtx.save();
    this.apply2DViewportTransform(this.tileCtx);
    for (const index of changed) {
      if (visits[index] < this.paintedVisits[index]) {
        this.eraseTile(this.tileCtx, index);
      }
      this.paintTile(this.tileCtx, index, this.resolveTileColor(index));
      this.paintedVisits[index] = visits[index];
    }
    this.tileCtx.restore();
  }

  private tileLevel(index: number) {
    const visits = this.data?.beatVisits[index] ?? 0;
    if (visits === 0) {
      return 0;
    }
    return ((visits + TILE_BASE_STEPS) * this.tileScale) / TILE_MAX_STEPS;
  }

  private tileHeight(level: number) {
    return Math.min(this.size.width, this.size.height) * TILE_MAX_HEIGHT_RATIO * level;
  }

  private paintTile(ctx: CanvasRenderingContext2D, index: number, color: string) {
    this.strokeTile(ctx, index, this.tileHeight(this.tileLevel(index)), color);
  }

  // A tile that shrinks has to be removed first, since painting only covers its new length.
  private eraseTile(ctx: CanvasRenderingContext2D, index: number) {
    ctx.globalCompositeOperation = "destination-out";
    this.strokeTile(ctx, index, this.tileHeight(1), "#000");
    ctx.globalCompositeOperation = "source-over";
  }

  // Tiles span at least the beat dot's diameter, centered on the ring, or their own width when
  // wider. Round caps extend past the line ends, so the line is inset to stay within that span.
  private strokeTile(
    ctx: CanvasRenderingContext2D,
    index: number,
    height: number,
    color: string,
    minWidthPx = 0,
  ) {
    const count = this.positions.length;
    const slot = (Math.PI * 2) / count;
    const angle = (index / count) * Math.PI * 2 - Math.PI / 2;
    const radius = Math.min(this.size.width, this.size.height) * CLASSIC_RADIUS_RATIO;
    const width = Math.min(
      Math.max(slot * radius, minWidthPx),
      Math.min(this.size.width, this.size.height) * TILE_MAX_WIDTH_RATIO,
    );
    const cap = width / 2;
    const start = Math.min(radius, radius - BEAT_DOT_RADIUS_PX + cap);
    const end = Math.max(
      start + TILE_MIN_LINE_LENGTH_PX,
      radius + Math.max(height, BEAT_DOT_RADIUS_PX) - cap,
    );
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(
      this.center.x + Math.cos(angle) * start,
      this.center.y + Math.sin(angle) * start,
    );
    ctx.lineTo(
      this.center.x + Math.cos(angle) * end,
      this.center.y + Math.sin(angle) * end,
    );
    ctx.stroke();
    ctx.lineCap = "butt";
  }

  // Marks the current or hovered beat on the overlay, so the tile layer only changes on visits.
  private drawTileMarker(index: number, color: string) {
    this.strokeTile(
      this.overlayCtx,
      index,
      this.tileHeight(1),
      color,
      TILE_MARKER_MIN_WIDTH_PX,
    );
  }

  // The band runs from the beat ring to full tile height, so short tiles stay easy to hit.
  private tileIndexAt(x: number, y: number) {
    const count = this.positions.length;
    if (count === 0) {
      return null;
    }
    const radius = Math.min(this.size.width, this.size.height) * CLASSIC_RADIUS_RATIO;
    const distance = Math.hypot(x - this.center.x, y - this.center.y);
    if (
      distance < radius - BEAT_SELECT_RADIUS_PX ||
      distance > radius + this.tileHeight(1)
    ) {
      return null;
    }
    const turn =
      (Math.atan2(y - this.center.y, x - this.center.x) + Math.PI / 2) / (Math.PI * 2);
    return Math.round((turn + 1) * count) % count;
  }

  private beatIndexAt(x: number, y: number) {
    this.ensureFresh3DPositions();
    if (this.tileCanvas) {
      return this.tileIndexAt(x, y);
    }
    if (this.isMatrixMode && this.positions.length > 0) {
      const bounds = getMatrixBounds(this.size.width, this.size.height);
      if (
        bounds.side > 0 &&
        x >= bounds.left &&
        x <= bounds.left + bounds.side &&
        y >= bounds.top &&
        y <= bounds.top + bounds.side
      ) {
        if (this.positions.length === 1) {
          return 0;
        }
        const ratio = (x - bounds.left) / bounds.side;
        return Math.max(
          0,
          Math.min(
            this.positions.length - 1,
            Math.round(ratio * (this.positions.length - 1)),
          ),
        );
      }
    }
    if (this.isWaveformMode && this.data && this.positions.length > 0) {
      const bounds = getWaveformBounds(this.size.width, this.size.height);
      if (
        bounds.width > 0 &&
        x >= bounds.left &&
        x <= bounds.left + bounds.width
      ) {
        const duration = resolveWaveformTrackDuration(
          this.data.beats,
          this.audioBuffer?.duration,
        );
        // Bottom zoomed scrolling deck: map clicked offset through the spliced timeline.
        if (y >= bounds.deckTop && y <= bounds.deckBottom) {
          const focusTime = this.resolveContinuousPlaybackTime(performance.now());
          const deckOffsetSec =
            ((x - bounds.deckCenterX) / bounds.width) * bounds.windowSec;
          const timeline = buildWaveformDeckTimeline({
            beats: this.data.beats,
            duration,
            focusTime,
            halfWindowSec: bounds.windowSec * 0.5,
            predictedJumps: this.predictedJumps,
            recentJumps: this.recentWaveformJumps,
          });
          const clickedTime = resolveWaveformDeckTimeAtOffset(
            timeline,
            deckOffsetSec,
            focusTime,
          );
          return findWaveformBeatAtTime(this.data.beats, clickedTime);
        }
        // Top overview waveform band: snap by time while keeping upper/lower arc zones free for edge selection.
        const bandHalf = Math.max(14, bounds.overviewWaveHalfH + 4);
        if (Math.abs(y - bounds.overviewMidY) <= bandHalf) {
          const clickedTime = ((x - bounds.left) / bounds.width) * duration;
          return findWaveformBeatAtTime(this.data.beats, clickedTime);
        }
      }
      return null;
    }
    if (this.isHighwayMode && this.data && this.positions.length > 0) {
      const layout = computeHighwayLayout(this.data.beats);
      const focusBeat = this.resolveHighwayFocusBeat(performance.now());
      if (this.customMode === "multi-band-highway") {
        const decks = computeMultiBandHighwayDecks(
          this.data.beats,
          this.data.tracks,
          this.size.width,
          this.size.height,
        );
        const activeWindow = resolveTrackBeatWindow(
          this.data.beats,
          this.data.tracks,
          this.currentIndex >= 0 ? this.currentIndex : 0,
          focusBeat,
        );
        if (!activeWindow) return null;
        let bestNote: number | null = null;
        let bestNoteDist = Infinity;
        for (const deck of decks) {
          const deckFocus = resolveBandDeckFocusBeat(
            deck,
            activeWindow.trackIndex,
            focusBeat,
            activeWindow.slice,
            this.data.beats,
            this.predictedJumps,
          );
          const deckEnd = Math.min(
            this.positions.length - 1,
            deck.startBeatIndex + Math.max(0, deck.beatCount - 1),
          );
          const startBeat = Math.max(
            deck.startBeatIndex,
            Math.floor(deckFocus) - HIGHWAY_BEHIND_BEATS,
          );
          const endBeat = Math.min(
            deckEnd,
            Math.ceil(deckFocus) + HIGHWAY_AHEAD_BEATS,
          );
          for (let i = startBeat; i <= endBeat; i += 1) {
            const p = projectBandHighwayNote(
              i - deckFocus,
              layout.lanes[i] ?? 0,
              deck,
            );
            if (!p.visible) continue;
            const d = Math.hypot(p.x - x, p.y - y);
            const hitTol = Math.max(
              BEAT_SELECT_RADIUS_PX * 1.4,
              p.laneWidth * 0.45,
            );
            if (d <= hitTol && d < bestNoteDist) {
              bestNoteDist = d;
              bestNote = i;
            }
          }
        }
        return bestNote;
      }
      const bounds = getHighwayBounds(this.size.width, this.size.height);
      const windowBounds =
        this.customMode === "multi-highway"
          ? resolveTrackBeatWindow(
              this.data.beats,
              this.data.tracks,
              this.currentIndex >= 0 ? this.currentIndex : 0,
              focusBeat,
            )
          : null;
      const startBeat =
        windowBounds?.startBeat ??
        Math.max(0, Math.floor(focusBeat) - HIGHWAY_BEHIND_BEATS);
      const endBeat =
        windowBounds?.endBeat ??
        Math.min(
          this.positions.length - 1,
          Math.ceil(focusBeat) + HIGHWAY_AHEAD_BEATS,
        );
      let bestNote: number | null = null;
      let bestNoteDist = Infinity;
      for (let i = startBeat; i <= endBeat; i += 1) {
        const p = projectHighwayNote(i - focusBeat, layout.lanes[i] ?? 0, bounds);
        if (!p.visible) continue;
        const d = Math.hypot(p.x - x, p.y - y);
        const hitTol = Math.max(BEAT_SELECT_RADIUS_PX * 1.4, p.laneWidth * 0.42);
        if (d <= hitTol && d < bestNoteDist) {
          bestNoteDist = d;
          bestNote = i;
        }
      }
      return bestNote;
    }
    let bestIndex: number | null = null;
    let bestDist = Infinity;
    for (let i = 0; i < this.positions.length; i += 1) {
      const p = this.positions[i];
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bestDist) {
        bestDist = d;
        bestIndex = i;
      }
    }
    const hitRadius = Math.max(3, BEAT_SELECT_RADIUS_PX / Math.max(1, this.viewZoom));
    return bestDist <= hitRadius ? bestIndex : null;
  }

  private resolveCursorColor(beatIndex: number): string {
    if (beatIndex < 0) {
      return this.theme.beatHighlight;
    }
    if (this.visualPreferences.visualEffectMode === "1") {
      const progress = beatIndex / Math.max(1, this.positions.length);
      return `hsl(${progress * 360}, 100%, 70%)`;
    }
    if (
      this.visualPreferences.visualEffectMode === "3" &&
      !this.tileCanvas
    ) {
      // Keep Classic's tile marker in the theme highlight so it stays visible
      // over full-height tiles already painted with the same beat color.
      return this.resolveEngineBeatColor(
        beatIndex,
        1,
        this.theme.beatHighlight
      );
    }
    if (
      this.visualPreferences.visualEffectMode === "4" &&
      !this.tileCanvas
    ) {
      return this.resolvePitchBeatColor(
        beatIndex,
        1,
        this.theme.beatHighlight
      );
    }
    return this.theme.beatHighlight;
  }

  private drawBeatCursor(point: Point, color: string, index?: number) {
    this.overlayCtx.fillStyle = color;
    if (
      this.visualPreferences.useAltSeekShape &&
      index !== undefined &&
      this.positions.length > 0
    ) {
      const nextIndex =
        index + 1 < this.positions.length ? index + 1 : index;
      const next = this.positions[nextIndex];
      const angle = next
        ? Math.atan2(next.y - point.y, next.x - point.x)
        : 0;
      this.overlayCtx.save();
      this.overlayCtx.translate(point.x, point.y);
      this.overlayCtx.rotate(angle);
      this.overlayCtx.fillRect(-2, -10, 4, 20);
      this.overlayCtx.restore();
      return;
    }
    this.overlayCtx.beginPath();
    this.overlayCtx.arc(point.x, point.y, BEAT_CURSOR_RADIUS_PX, 0, Math.PI * 2);
    this.overlayCtx.fill();
  }

  private drawOverlay() {
    const { width, height } = this.size;
    this.cancelOverlayAnimation();
    this.overlayCtx.clearRect(0, 0, width, height);
    if (!this.data || !this.visible) {
      return;
    }
    this.overlayCtx.save();
    this.apply2DViewportTransform(this.overlayCtx);
    try {
      const now = performance.now();
    const hasAnimatedLookahead =
      this.predictedJumps.length > 0 && !this.prefersReducedMotion();
    const customHelpers =
      this.customMode !== null && this.customMode !== "matrix"
        ? this.createCustomRenderHelpers(now)
        : null;

    if (this.isHighwayMode && customHelpers) {
      if (this.anchorEdit) {
        this.drawAnchorEditor(this.anchorEdit);
      }
      const cursorColor = this.resolveCursorColor(
        this.currentIndex >= 0 ? this.currentIndex : 0,
      );
      const focusBeat = this.resolveHighwayFocusBeat(now);
      if (this.customMode === "multi-band-highway") {
        drawMultiBandHighwayOverlay(
          customHelpers,
          this.currentIndex,
          cursorColor,
          this.hoveredBeat,
          focusBeat,
        );
      } else if (this.customMode === "multi-highway") {
        drawMultiHighwayOverlay(
          customHelpers,
          this.currentIndex,
          cursorColor,
          this.hoveredBeat,
          focusBeat,
        );
      } else {
        drawHighwayOverlay(
          customHelpers,
          this.currentIndex,
          cursorColor,
          this.hoveredBeat,
          focusBeat,
        );
      }
      let fadeDelayMs: number | null = null;
      if (this.jumpLine) {
        const age = now - this.jumpLine.at;
        const step = Math.floor((age * JUMP_FADE_STEPS) / JUMP_FADE_MS);
        if (step < JUMP_FADE_STEPS) {
          fadeDelayMs = ((step + 1) * JUMP_FADE_MS) / JUMP_FADE_STEPS - age;
        } else {
          this.jumpLine = null;
        }
      }
      const scheduledRaf =
        hasAnimatedLookahead || this.shouldAnimateHighwayScroll(now)
          ? this.scheduleOverlayFrame()
          : false;
      if (!scheduledRaf && fadeDelayMs !== null) {
        this.requestOverlayAnimation(fadeDelayMs);
      }
      return;
    }

    if (this.predictedJumps.length > 0) {
      this.drawPredictedJumps(now);
    }

    if (this.selectedEdge && !this.selectedEdge.deleted) {
      this.drawEdge(
        this.overlayCtx,
        this.selectedEdge,
        this.theme.edgeSelected,
        2.5
      );
      if (this.isMatrixMode) {
        const cell = this.getMatrixCellPoint(
          this.selectedEdge.src.which,
          this.selectedEdge.dest.which,
        );
        if (cell) {
          this.overlayCtx.fillStyle = this.theme.edgeSelected;
          this.overlayCtx.beginPath();
          this.overlayCtx.arc(cell.x, cell.y, 4.5, 0, Math.PI * 2);
          this.overlayCtx.fill();
        }
      }
    }
    if (this.anchorEdit) {
      this.drawAnchorEditor(this.anchorEdit);
    }
    if (this.hoveredBeat !== null) {
      if (this.isMatrixMode) {
        this.drawMatrixCrosshair(
          this.hoveredBeat,
          this.resolveBeatHighlightColor(0.25),
          this.theme.beatHighlight,
        );
      } else {
        for (const edge of this.data.beats[this.hoveredBeat].neighbors) {
          if (!edge.deleted) {
            this.drawEdge(
              this.overlayCtx,
              edge,
              this.theme.beatHighlight,
              HOVER_BRANCH_LINE_WIDTH_PX,
            );
          }
        }
        if (this.customMode === "horizon" && customHelpers) {
          drawHorizonOverlay(
            customHelpers,
            this.hoveredBeat,
            this.resolveBeatHighlightColor(0.5),
          );
        } else if (this.customMode === "tapestry" && customHelpers) {
          drawTapestryOverlay(
            customHelpers,
            this.hoveredBeat,
            this.resolveBeatHighlightColor(0.5),
          );
        }
      }
      const hoverColor = this.resolveBeatHighlightColor(BEAT_HOVER_ALPHA);
      if (this.tileCanvas) {
        this.drawTileMarker(this.hoveredBeat, hoverColor);
      } else {
        this.drawBeatCursor(this.positions[this.hoveredBeat], hoverColor);
      }
    }
    if (this.currentIndex < 0) {
      if (this.customMode === "river" && customHelpers) {
        drawRiverOverlay(customHelpers, -1, this.theme.beatHighlight);
      } else if (this.customMode === "waveform" && customHelpers) {
        drawWaveformOverlay(
          customHelpers,
          -1,
          this.theme.beatHighlight,
          0,
          this.hoveredBeat,
        );
      }
      if (hasAnimatedLookahead) {
        this.scheduleOverlayFrame();
      }
      return;
    }
    const current = this.positions[this.currentIndex];
    if (current) {
      if (this.isMatrixMode) {
        this.drawMatrixCrosshair(
          this.currentIndex,
          this.resolveBeatHighlightColor(0.35),
          this.theme.beatHighlight,
        );
      }
      const cursorColor = this.resolveCursorColor(this.currentIndex);
      if (customHelpers) {
        if (this.threeDMode && this.camera3D) {
          drawViz3DOverlay(
            this.threeDMode,
            customHelpers,
            this.camera3D,
            this.projected3D,
            this.currentIndex,
            cursorColor,
          );
        } else if (this.customMode === "soundscape") {
          drawSoundscapeOverlay(customHelpers, this.currentIndex);
        } else if (this.customMode === "horizon") {
          drawHorizonOverlay(customHelpers, this.currentIndex, cursorColor);
        } else if (this.customMode === "waveform") {
          const focusTime = this.resolveContinuousPlaybackTime(now);
          drawWaveformOverlay(
            customHelpers,
            this.currentIndex,
            cursorColor,
            focusTime,
            this.hoveredBeat,
          );
        } else if (this.customMode === "constellation") {
          drawConstellationOverlay(customHelpers, this.currentIndex, cursorColor);
        } else if (this.customMode === "tapestry") {
          drawTapestryOverlay(customHelpers, this.currentIndex, cursorColor);
        } else if (this.customMode === "metro") {
          drawMetroOverlay(customHelpers, this.currentIndex, cursorColor);
        } else if (this.customMode === "river") {
          drawRiverOverlay(customHelpers, this.currentIndex, cursorColor);
        } else if (this.customMode === "multi-turntables") {
          drawMultiTurntablesOverlay(customHelpers, this.currentIndex, cursorColor);
        } else if (this.customMode === "multi-chord") {
          drawMultiChordOverlay(customHelpers, this.currentIndex, cursorColor);
        }
      }
      if (this.tileCanvas) {
        this.drawTileMarker(this.currentIndex, cursorColor);
      } else if (this.customMode !== "waveform") {
        this.drawBeatCursor(current, cursorColor, this.currentIndex);
      }
    }
    let fadeDelayMs: number | null = null;
    if (this.jumpLine) {
      const age = now - this.jumpLine.at;
      const step = Math.floor((age * JUMP_FADE_STEPS) / JUMP_FADE_MS);
      if (step < JUMP_FADE_STEPS) {
        const from = this.positions[this.jumpLine.from];
        const to = this.positions[this.jumpLine.to];
        if (from && to) {
          const jumpColor = this.jumpFadeColors[step];
          if (this.isMatrixMode) {
            // Highlight the jump as a crisp L-path through the (to.x, from.y) cell.
            this.overlayCtx.strokeStyle = jumpColor;
            this.overlayCtx.lineWidth = 2;
            this.overlayCtx.beginPath();
            this.overlayCtx.moveTo(from.x, from.y);
            this.overlayCtx.lineTo(to.x, from.y);
            this.overlayCtx.lineTo(to.x, to.y);
            this.overlayCtx.stroke();
            this.overlayCtx.fillStyle = jumpColor;
            this.overlayCtx.beginPath();
            this.overlayCtx.arc(to.x, from.y, 4, 0, Math.PI * 2);
            this.overlayCtx.fill();
          } else if (this.jumpLine.control) {
            this.drawBentLineWithControl(
              this.overlayCtx,
              from,
              to,
              this.jumpLine.control,
              jumpColor,
              2
            );
          } else {
            this.overlayCtx.strokeStyle = jumpColor;
            this.overlayCtx.lineWidth = 2;
            this.overlayCtx.beginPath();
            this.overlayCtx.moveTo(from.x, from.y);
            this.overlayCtx.lineTo(to.x, to.y);
            this.overlayCtx.stroke();
          }
        }
        fadeDelayMs = ((step + 1) * JUMP_FADE_MS) / JUMP_FADE_STEPS - age;
      } else {
        this.jumpLine = null;
      }
    }
    const scheduledRaf =
      hasAnimatedLookahead || this.shouldAnimateWaveformScroll(now)
        ? this.scheduleOverlayFrame()
        : false;
    if (!scheduledRaf && fadeDelayMs !== null) {
      this.requestOverlayAnimation(fadeDelayMs);
    }
    } finally {
      this.overlayCtx.restore();
    }
  }

  /**
   * Renders predicted upcoming jumps back-to-front as soft flowing ROYGBIV pipes
   * (1st = Red, 2nd = Orange, 3rd = Yellow, ...).
   */
  private drawPredictedJumps(now: number) {
    const ctx = this.overlayCtx;
    const isLightTheme =
      typeof document !== "undefined" &&
      Boolean(document.body?.classList?.contains("theme-light"));
    const timeSec = this.prefersReducedMotion() ? 0 : now / 1000;

    const coreWidth = 3.2;
    const glowWidth = coreWidth * 2.8;
    const pulseWidth = coreWidth * 0.48;
    const flowSpeed = 52;

    for (let rank = this.predictedJumps.length - 1; rank >= 0; rank -= 1) {
      const jump = this.predictedJumps[rank];
      const from = this.positions[jump.fromIndex];
      const to = this.positions[jump.toIndex];
      if (!from || !to || (from.x === to.x && from.y === to.y)) {
        continue;
      }
      const control = this.predictedJumpControls[rank] ?? null;
      const colorCount = PREDICTED_JUMP_RAINBOW_HUES.length;
      const rawSequenceIndex = jump.sequenceIndex ?? rank;
      const colorIndex =
        ((rawSequenceIndex % colorCount) + colorCount) % colorCount;
      const hue = PREDICTED_JUMP_RAINBOW_HUES[colorIndex];

      const buildPipeStroke = (
        baseLightness: number,
        lightnessBoost: number,
        saturation: number,
        baseAlpha: number,
      ): string | CanvasGradient => {
        if (typeof ctx.createLinearGradient === "function") {
          const gradient = ctx.createLinearGradient(from.x, from.y, to.x, to.y);
          for (const stop of [0, 0.25, 0.5, 0.75, 1]) {
            // Subtracting time shifts the brightness pulse forward from takeoff to landing.
            const wave =
              0.5 + 0.5 * Math.sin(stop * Math.PI * 2 - timeSec * 4.2);
            const stopLightness = Math.min(
              96,
              baseLightness + wave * lightnessBoost,
            );
            const stopAlpha = Math.min(1, baseAlpha * (0.78 + 0.22 * wave));
            gradient.addColorStop(
              stop,
              `hsla(${hue}, ${saturation}%, ${stopLightness.toFixed(1)}%, ${stopAlpha.toFixed(3)})`,
            );
          }
          return gradient;
        }
        return `hsla(${hue}, ${saturation}%, ${baseLightness}%, ${baseAlpha})`;
      };

      const tracePath = () => {
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        if (control) {
          ctx.quadraticCurveTo(control[0], control[1], to.x, to.y);
        } else {
          ctx.lineTo(to.x, to.y);
        }
      };

      const chordLen = Math.hypot(to.x - from.x, to.y - from.y);
      const approxLen = control
        ? (chordLen +
            Math.hypot(control[0] - from.x, control[1] - from.y) +
            Math.hypot(to.x - control[0], to.y - control[1])) *
          0.5
        : chordLen;

      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      // Pass 1: soft outer halo sleeve in the branch's assigned ROYGBIV hue.
      const glowLightness = isLightTheme ? (hue === 50 ? 46 : 52) : 60;
      ctx.strokeStyle = buildPipeStroke(
        glowLightness,
        8,
        96,
        isLightTheme ? 0.18 : 0.24,
      );
      ctx.lineWidth = glowWidth;
      tracePath();
      ctx.stroke();

      // Pass 2: soft flowing pipe body in the branch's assigned ROYGBIV hue.
      const coreLightness = isLightTheme ? (hue === 50 ? 44 : 48) : 58;
      ctx.strokeStyle = buildPipeStroke(
        coreLightness,
        isLightTheme ? 10 : 14,
        95,
        isLightTheme ? 0.9 : 0.86,
      );
      ctx.lineWidth = coreWidth;
      tracePath();
      ctx.stroke();

      // Pass 3: flowing luminous inner stream gliding from jump source to destination.
      if (typeof ctx.setLineDash === "function") {
        const dashLen = Math.max(10, Math.min(26, approxLen * 0.14));
        const gapLen = dashLen * 1.45;
        const cycle = dashLen + gapLen;
        ctx.setLineDash([dashLen, gapLen]);
        ctx.lineDashOffset = -((timeSec * flowSpeed) % cycle);
        ctx.strokeStyle = buildPipeStroke(
          isLightTheme ? 92 : 86,
          6,
          100,
          isLightTheme ? 0.85 : 0.8,
        );
        ctx.lineWidth = pulseWidth;
        tracePath();
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Endpoint beads clarify takeoff and landing positions in the branch color.
      ctx.fillStyle = `hsla(${hue}, 95%, ${isLightTheme ? 48 : 66}%, ${isLightTheme ? 0.88 : 0.82})`;
      ctx.beginPath();
      ctx.arc(from.x, from.y, coreWidth * 0.8, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = `hsla(${hue}, 100%, ${isLightTheme ? 54 : 78}%, ${isLightTheme ? 0.96 : 0.94})`;
      ctx.beginPath();
      ctx.arc(to.x, to.y, coreWidth * 0.95, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }
  }

  private prefersReducedMotion(): boolean {
    return (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  private scheduleAutoOrbitFrame(): void {
    if (
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function"
    ) {
      this.autoOrbitRafId = window.requestAnimationFrame((frameTime) => {
        this.autoOrbitRafId = null;
        const now = typeof frameTime === "number" ? frameTime : performance.now();
        if (
          !this.visible ||
          !this.data ||
          !this.threeDMode ||
          !this.camera3D ||
          this.orbitDrag?.moved
        ) {
          return;
        }
        const camMode = this.threeDCameraMode;
        if (camMode === "still") {
          return;
        }
        const dt = Math.min(0.05, Math.max(0, (now - this.lastAutoOrbitAt) / 1000));
        this.lastAutoOrbitAt = now;
        let keepRunning = false;
        if (camMode === "orbit") {
          if (now >= this.autoOrbitUntil) {
            return;
          }
          this.camera3D.yaw += dt * 0.16;
          keepRunning = true;
        } else if (camMode === "follow" && this.geometry3D) {
          const focusIndex =
            this.currentIndex >= 0
              ? this.currentIndex
              : this.threeDMode === "orrery" || this.threeDMode === "multi-orrery"
                ? 0
                : -1;
          const pt3 =
            focusIndex >= 0 ? this.geometry3D.points[focusIndex] : undefined;
          if (!pt3) {
            return;
          }
          const target = computeFollowTarget3D(
            this.threeDMode,
            pt3,
            this.camera3D.yaw,
            this.geometry3D,
            focusIndex,
          );
          const diffYaw = Math.atan2(
            Math.sin(target.yaw - this.camera3D.yaw),
            Math.cos(target.yaw - this.camera3D.yaw),
          );
          const diffPitch = target.pitch - this.camera3D.pitch;
          const alpha = 1 - Math.exp(-dt * 4.8);
          this.camera3D.yaw += diffYaw * alpha;
          this.camera3D.pitch += diffPitch * alpha;
          this.camera3D.focusPlanetIndex = target.focusPlanetIndex ?? null;

          const curTarget = this.camera3D.target ?? { x: 0, y: 0, z: 0 };
          const dxT = target.target.x - curTarget.x;
          const dyT = target.target.y - curTarget.y;
          const dzT = target.target.z - curTarget.z;
          this.camera3D.target = {
            x: curTarget.x + dxT * alpha,
            y: curTarget.y + dyT * alpha,
            z: curTarget.z + dzT * alpha,
          };
          const targetDist = Math.hypot(dxT, dyT, dzT);

          let zoomDiff = 0;
          if (!this.userZoomed3D) {
            const baseZoom =
              target.zoom ?? getDefaultCamera3D(this.threeDMode).zoom;
            const desiredZoom = this.resolveDesired3DZoom(baseZoom);
            zoomDiff = desiredZoom - this.camera3D.zoom;
            this.camera3D.zoom += zoomDiff * alpha;
          }

          keepRunning =
            now < this.autoOrbitUntil ||
            Math.abs(diffYaw) > 0.004 ||
            Math.abs(diffPitch) > 0.004 ||
            targetDist > 0.004 ||
            Math.abs(zoomDiff) > 0.008;
        }
        if (!keepRunning) {
          return;
        }
        this.computeCameraMotion3DPositions();
        this.computeEdgeGeometry();
        this.drawBase();
        this.drawOverlay();
        this.scheduleAutoOrbitFrame();
      });
    }
  }

  private cancelAutoOrbit(): void {
    this.cancelCamera3DRedraw();
    if (this.autoOrbitRafId !== null) {
      if (
        typeof window !== "undefined" &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(this.autoOrbitRafId);
      }
      this.autoOrbitRafId = null;
    }
  }

  /**
   * Coalesces high-frequency 3D camera drag/wheel events to at most one full
   * redraw per display vsync frame.
   */
  private scheduleCamera3DRedraw(): void {
    if (this.camera3DRedrawRafId !== null) {
      return;
    }
    if (
      typeof window === "undefined" ||
      typeof window.requestAnimationFrame !== "function"
    ) {
      this.flushCamera3DRedraw();
      return;
    }
    this.camera3DRedrawRafId = window.requestAnimationFrame(() => {
      this.camera3DRedrawRafId = null;
      this.flushCamera3DRedraw();
    });
  }

  private cancelCamera3DRedraw(): void {
    if (this.camera3DRedrawRafId !== null) {
      if (
        typeof window !== "undefined" &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(this.camera3DRedrawRafId);
      }
      this.camera3DRedrawRafId = null;
    }
  }

  private flushCamera3DRedraw(): void {
    this.cancelCamera3DRedraw();
    if (!this.data || !this.visible || !this.threeDMode || !this.camera3D) {
      return;
    }
    this.computeCameraMotion3DPositions();
    this.computeEdgeGeometry();
    this.drawBase();
    this.drawOverlay();
    this.syncViewportDirty();
  }

  /**
   * Computes the target camera heading angle (in radians) for 2D follow orientation.
   * Center-anchored layouts (Constellation, Soundscape, Galaxy, Random)
   * orient radially around the canvas center so the core stays beneath the seek bar;
   * path layouts follow the local beat tangent while guarding against row/ring wraps.
   */
  private resolveFollow2DAngle(focusIndex: number): number {
    if (!this.visualPreferences.followPlayhead2DOrient || !this.data) {
      return 0;
    }
    const pt = this.positions[focusIndex];
    if (!pt) {
      return this.viewRotation;
    }
    if (this.followOrientation === "radial") {
      const dx = pt.x - this.size.width / 2;
      const dy = pt.y - this.size.height / 2;
      if (Math.hypot(dx, dy) < 8) {
        return this.viewRotation;
      }
      // Keep the layout center directly below the seek bar (tangent +90° from radial outward).
      return normalizeAngle(Math.atan2(dy, dx) + Math.PI / 2);
    }

    const beats = this.data.beats;
    const trackIdx = beats[focusIndex]?.trackIndex;
    const prevPt =
      focusIndex > 0 && beats[focusIndex - 1]?.trackIndex === trackIdx
        ? this.positions[focusIndex - 1]
        : undefined;
    const nextPt =
      focusIndex + 1 < this.positions.length &&
      beats[focusIndex + 1]?.trackIndex === trackIdx
        ? this.positions[focusIndex + 1]
        : undefined;

    const dPrev = prevPt ? Math.hypot(pt.x - prevPt.x, pt.y - prevPt.y) : 0;
    const dNext = nextPt ? Math.hypot(nextPt.x - pt.x, nextPt.y - pt.y) : 0;

    if (nextPt && dNext > 1e-3) {
      // Guard against sudden row wraps (Grid) or ring jumps (Rings) by holding incoming tangent.
      if (prevPt && dPrev > 1e-3 && dNext > dPrev * 3.5) {
        return normalizeAngle(Math.atan2(pt.y - prevPt.y, pt.x - prevPt.x));
      }
      return normalizeAngle(Math.atan2(nextPt.y - pt.y, nextPt.x - pt.x));
    }
    if (prevPt && dPrev > 1e-3) {
      return normalizeAngle(Math.atan2(pt.y - prevPt.y, pt.x - prevPt.x));
    }
    return 0;
  }

  /**
   * Resolves the current world point, target zoom, and target heading for 2D playhead follow mode.
   */
  private resolveFollow2DTarget(): {
    x: number;
    y: number;
    zoom: number;
    angle: number;
  } | null {
    if (
      !this.data ||
      this.positions.length === 0 ||
      this.size.width <= 0 ||
      this.size.height <= 0
    ) {
      return null;
    }
    const focusIndex = this.currentIndex >= 0 ? this.currentIndex : 0;
    const pt = this.positions[focusIndex];
    if (!pt) {
      return null;
    }
    return {
      x: pt.x,
      y: pt.y,
      zoom: this.desiredFollow2DZoom,
      angle: this.resolveFollow2DAngle(focusIndex),
    };
  }

  /**
   * Immediately snaps the 2D viewport camera onto the active playhead target.
   */
  private snapFollow2DToTarget(): boolean {
    const target = this.resolveFollow2DTarget();
    if (!target) {
      return false;
    }
    const ax = this.size.width / 2 + this.follow2DPanOffsetX;
    const ay = this.size.height / 2 + this.follow2DPanOffsetY;
    this.set2DViewFromAnchor(
      target.x,
      target.y,
      ax,
      ay,
      target.zoom,
      target.angle,
    );
    return true;
  }

  /**
   * Starts the 60fps 2D camera tween loop if it is not already scheduled.
   */
  private startFollow2DAnimation(): void {
    if (!this.visible) {
      return;
    }
    if (this.follow2DRafId === null) {
      this.lastFollow2DAt = performance.now();
      this.scheduleFollow2DFrame();
    }
  }

  /**
   * Smoothly returns the 2D viewport to the default full framing when follow mode
   * is turned off (or snaps immediately when reduced motion is preferred).
   */
  private triggerFollow2DReturn(): void {
    if (!this.isFollow2DSupported) {
      return;
    }
    if (
      Math.abs(this.viewZoom - 1) < FOLLOW_2D_SNAP_ZOOM &&
      Math.abs(this.viewPanX) < FOLLOW_2D_SNAP_PX &&
      Math.abs(this.viewPanY) < FOLLOW_2D_SNAP_PX &&
      Math.abs(this.viewRotation) < FOLLOW_2D_SNAP_ANGLE
    ) {
      this.viewZoom = 1;
      this.viewPanX = 0;
      this.viewPanY = 0;
      this.viewRotation = 0;
      this.follow2DReturning = false;
      this.cancelFollow2D();
      return;
    }
    if (this.prefersReducedMotion() || !this.visible) {
      this.viewZoom = 1;
      this.viewPanX = 0;
      this.viewPanY = 0;
      this.viewRotation = 0;
      this.follow2DReturning = false;
      this.cancelFollow2D();
      return;
    }
    this.follow2DReturning = true;
    this.startFollow2DAnimation();
  }

  /**
   * Advances the 2D camera tween one frame toward the active seek bar position
   * (or back to default full view when exiting follow mode).
   */
  private scheduleFollow2DFrame(): void {
    if (
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function"
    ) {
      this.follow2DRafId = window.requestAnimationFrame((frameTime) => {
        this.follow2DRafId = null;
        const now = typeof frameTime === "number" ? frameTime : performance.now();
        if (
          !this.visible ||
          !this.data ||
          !this.isFollow2DSupported ||
          this.panDrag?.moved ||
          this.anchorDrag
        ) {
          return;
        }
        const dt = Math.min(0.05, Math.max(0, (now - this.lastFollow2DAt) / 1000));
        this.lastFollow2DAt = now;
        let keepRunning = false;

        if (this.isFollow2DActive) {
          const target = this.resolveFollow2DTarget();
          if (!target) {
            return;
          }
          const ax = this.size.width / 2 + this.follow2DPanOffsetX;
          const ay = this.size.height / 2 + this.follow2DPanOffsetY;
          // Interpolate the focused world point, zoom, and shortest-arc heading separately
          // so the camera glides straight onto the seek bar without curved drift.
          const curWorld = this.screenToWorld(ax, ay);
          const alphaPos = 1 - Math.exp(-dt * FOLLOW_2D_POS_SPEED);
          const alphaZoom = 1 - Math.exp(-dt * FOLLOW_2D_ZOOM_SPEED);
          const alphaRot = 1 - Math.exp(-dt * FOLLOW_2D_ROT_SPEED);
          const nextWorldX = curWorld.x + (target.x - curWorld.x) * alphaPos;
          const nextWorldY = curWorld.y + (target.y - curWorld.y) * alphaPos;
          const nextZoom =
            this.viewZoom + (target.zoom - this.viewZoom) * alphaZoom;
          const diffAngle = normalizeAngle(target.angle - this.viewRotation);
          const nextAngle = normalizeAngle(
            this.viewRotation + diffAngle * alphaRot,
          );

          const screenErrX = Math.abs((target.x - nextWorldX) * nextZoom);
          const screenErrY = Math.abs((target.y - nextWorldY) * nextZoom);
          const zoomErr = Math.abs(target.zoom - nextZoom);
          const angleErr = Math.abs(normalizeAngle(target.angle - nextAngle));
          if (
            dt > 0 &&
            screenErrX < FOLLOW_2D_SNAP_PX &&
            screenErrY < FOLLOW_2D_SNAP_PX &&
            zoomErr < FOLLOW_2D_SNAP_ZOOM &&
            angleErr < FOLLOW_2D_SNAP_ANGLE
          ) {
            this.set2DViewFromAnchor(
              target.x,
              target.y,
              ax,
              ay,
              target.zoom,
              target.angle,
            );
            keepRunning = false;
          } else {
            this.set2DViewFromAnchor(
              nextWorldX,
              nextWorldY,
              ax,
              ay,
              nextZoom,
              nextAngle,
            );
            keepRunning = true;
          }
        } else if (this.follow2DReturning) {
          const cx = this.size.width / 2;
          const cy = this.size.height / 2;
          const curCenter = this.screenToWorld(cx, cy);
          const alpha = 1 - Math.exp(-dt * FOLLOW_2D_ZOOM_SPEED);
          const alphaRot = 1 - Math.exp(-dt * FOLLOW_2D_ROT_SPEED);
          const nextCenterX = curCenter.x + (cx - curCenter.x) * alpha;
          const nextCenterY = curCenter.y + (cy - curCenter.y) * alpha;
          const nextZoom = this.viewZoom + (1 - this.viewZoom) * alpha;
          const diffAngle = normalizeAngle(0 - this.viewRotation);
          const nextAngle = normalizeAngle(
            this.viewRotation + diffAngle * alphaRot,
          );
          this.set2DViewFromAnchor(
            nextCenterX,
            nextCenterY,
            cx,
            cy,
            nextZoom,
            nextAngle,
          );
          if (
            dt > 0 &&
            Math.abs(this.viewZoom - 1) < FOLLOW_2D_SNAP_ZOOM &&
            Math.abs(this.viewPanX) < FOLLOW_2D_SNAP_PX &&
            Math.abs(this.viewPanY) < FOLLOW_2D_SNAP_PX &&
            Math.abs(this.viewRotation) < FOLLOW_2D_SNAP_ANGLE
          ) {
            this.viewZoom = 1;
            this.viewPanX = 0;
            this.viewPanY = 0;
            this.viewRotation = 0;
            this.follow2DReturning = false;
            keepRunning = false;
          } else {
            keepRunning = true;
          }
        } else {
          return;
        }

        this.drawBase();
        this.drawTiles();
        this.drawOverlay();
        if (keepRunning) {
          this.scheduleFollow2DFrame();
        }
      });
    }
  }

  /**
   * Cancels any scheduled 2D follow-camera animation frame.
   */
  private cancelFollow2D(): void {
    if (this.follow2DRafId !== null) {
      if (
        typeof window !== "undefined" &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(this.follow2DRafId);
      }
      this.follow2DRafId = null;
    }
  }

  private scheduleOverlayFrame(): boolean {
    if (
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function"
    ) {
      this.overlayRafId = window.requestAnimationFrame(() => {
        this.overlayRafId = null;
        this.drawOverlay();
      });
      return true;
    }
    return false;
  }

  // Redraws the overlay at the next fade step boundary.
  private requestOverlayAnimation(delayMs: number) {
    this.overlayTimerId = window.setTimeout(() => {
      this.overlayTimerId = null;
      this.drawOverlay();
    }, Math.ceil(delayMs));
  }

  private cancelOverlayAnimation() {
    if (this.overlayTimerId !== null) {
      window.clearTimeout(this.overlayTimerId);
      this.overlayTimerId = null;
    }
    if (this.overlayRafId !== null) {
      if (
        typeof window !== "undefined" &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(this.overlayRafId);
      }
      this.overlayRafId = null;
    }
  }

  private resolveBeatHighlightColor(alpha: number) {
    if (this.theme.beatHighlightRgb) {
      const { r, g, b } = this.theme.beatHighlightRgb;
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
    return this.theme.beatHighlight;
  }

  private drawAnchorEditor(state: AnchorEditState) {
    const from = this.positions[state.src];
    const to = this.positions[state.dest];
    if (!from || !to) {
      return;
    }
    const ctx = this.overlayCtx;
    const rawBeats = this.rawData?.beats ?? this.data?.beats;
    const rawState = this.rawAnchorEdit ?? state;
    const lineColor =
      rawBeats?.[rawState.src] && rawBeats[rawState.dest]
        ? ANCHOR_MATCH_COLORS[
            beatPairMatch(rawBeats[rawState.src], rawBeats[rawState.dest]).quality
          ]
        : ANCHOR_HIGHLIGHT_COLOR;
    const geometry = this.resolveEdgeGeometry(null, from, to, state.src, state.dest);
    if (geometry.bend && geometry.control) {
      this.drawBentLineWithControl(ctx, from, to, geometry.control, lineColor, 3);
    } else {
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
    }
    // The arrowhead marks the landing end, along the curve's final tangent, tip at the handle edge.
    const tail = geometry.control ? { x: geometry.control[0], y: geometry.control[1] } : from;
    const angle = Math.atan2(to.y - tail.y, to.x - tail.x);
    const tipX = to.x - Math.cos(angle) * (ANCHOR_HANDLE_RADIUS_PX + 1);
    const tipY = to.y - Math.sin(angle) * (ANCHOR_HANDLE_RADIUS_PX + 1);
    ctx.fillStyle = lineColor;
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    for (const side of [-1, 1]) {
      ctx.lineTo(
        tipX - Math.cos(angle + side * 0.45) * ANCHOR_ARROW_LENGTH_PX,
        tipY - Math.sin(angle + side * 0.45) * ANCHOR_ARROW_LENGTH_PX,
      );
    }
    ctx.fill();
    const ends: Array<[CustomAnchorEnd, Point, string]> = [
      ["src", from, ANCHOR_HIGHLIGHT_COLOR],
      ["dest", to, this.theme.beatHighlight],
    ];
    for (const [end, point, color] of ends) {
      if (end === state.active) {
        ctx.strokeStyle = this.theme.beatHighlight;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(point.x, point.y, ANCHOR_ACTIVE_RING_RADIUS_PX, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = color;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(point.x, point.y, ANCHOR_HANDLE_RADIUS_PX, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  private screenPointerPosition(event: { clientX: number; clientY: number }): Point {
    const rect = this.overlayCanvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  private pointerPosition(event: { clientX: number; clientY: number }): Point {
    const screen = this.screenPointerPosition(event);
    return this.screenToWorld(screen.x, screen.y);
  }

  private anchorHandleAt(point: Point, pointerType: string): CustomAnchorEnd | null {
    if (!this.anchorEdit) {
      return null;
    }
    const radius =
      pointerType === "mouse" ? ANCHOR_HANDLE_HIT_MOUSE_PX : ANCHOR_HANDLE_HIT_TOUCH_PX;
    let best: CustomAnchorEnd | null = null;
    let bestDist = radius;
    for (const end of ["src", "dest"] as const) {
      const p = this.positions[this.anchorEdit[end]];
      const d = p ? Math.hypot(p.x - point.x, p.y - point.y) : Infinity;
      if (d <= bestDist) {
        bestDist = d;
        best = end;
      }
    }
    return best;
  }

  // Snaps to the nearest beat with no radius limit, so a drag never loses its handle.
  private nearestBeatIndex(point: Point): number | null {
    let bestIndex: number | null = null;
    let bestDist = Infinity;
    for (let i = 0; i < this.positions.length; i += 1) {
      const p = this.positions[i];
      const d = Math.hypot(p.x - point.x, p.y - point.y);
      if (d < bestDist) {
        bestDist = d;
        bestIndex = i;
      }
    }
    return bestIndex;
  }

  private readonly handlePointerDown = (event: PointerEvent) => {
    this.suppressNextClick = false;
    if (!this.data || !this.visible) {
      return;
    }
    if (this.anchorEdit) {
      if (this.anchorDrag) {
        return;
      }
      const end = this.anchorHandleAt(this.pointerPosition(event), event.pointerType);
      if (!end) {
        return;
      }
      event.preventDefault();
      try {
        this.overlayCanvas.setPointerCapture(event.pointerId);
      } catch {
        // Capture is best effort; the drag still works while the pointer stays on the canvas.
      }
      this.anchorDrag = {
        pointerId: event.pointerId,
        origin: { ...(this.rawAnchorEdit ?? this.anchorEdit) },
      };
      this.anchorEdit = { ...this.anchorEdit, active: end };
      if (this.rawAnchorEdit) {
        this.rawAnchorEdit = { ...this.rawAnchorEdit, active: end };
      }
      this.overlayCanvas.style.cursor = "grabbing";
      this.drawOverlay();
      this.onAnchorEditChange?.({ ...(this.rawAnchorEdit ?? this.anchorEdit) });
      return;
    }
    if (this.threeDMode && this.camera3D && !this.orbitDrag) {
      // Use raw clientX/clientY for orbit deltas to avoid getBoundingClientRect()
      // layout reflows on high-frequency 1000Hz mouse input.
      this.orbitDragMode =
        event.shiftKey || event.button === 1 || event.button === 2
          ? "pan"
          : "orbit";
      this.orbitDrag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        moved: false,
      };
      return;
    }
    if (
      !this.threeDMode &&
      !this.visualPreferences.lock2DViewport &&
      !this.panDrag &&
      (event.button === 0 || event.button === undefined)
    ) {
      const pos = this.screenPointerPosition(event);
      this.panDrag = {
        pointerId: event.pointerId,
        startX: pos.x,
        startY: pos.y,
        lastX: pos.x,
        lastY: pos.y,
        moved: false,
      };
    }
  };

  private readonly handleContextMenu = (event: MouseEvent) => {
    if (this.suppressNextContextMenu) {
      this.suppressNextContextMenu = false;
      event.preventDefault();
    }
  };

  private readonly handleWheel = (event: WheelEvent) => {
    if (!this.data || !this.visible || this.anchorEdit) {
      return;
    }
    if (!this.threeDMode && this.visualPreferences.lock2DViewport) {
      return;
    }
    event.preventDefault();
    const clampedDelta = Math.max(-120, Math.min(120, event.deltaY));
    const factor = Math.exp(-clampedDelta * 0.0018);

    if (this.threeDMode && this.camera3D) {
      this.userZoomed3D = true;
      this.camera3D.zoom = Math.max(
        0.5,
        Math.min(3.2, this.camera3D.zoom * factor),
      );
      this.syncViewportDirty();
      this.scheduleCamera3DRedraw();
      return;
    }

    if (this.follow2DReturning) {
      this.follow2DReturning = false;
      this.cancelFollow2D();
    }

    if (this.isFollow2DActive) {
      // Zoom around the active follow anchor so scrolling adjusts magnification
      // without shifting the playhead off-center (preserving any active rotation).
      const nextZoom = Math.max(0.5, Math.min(4.5, this.viewZoom * factor));
      const ax = this.size.width / 2 + this.follow2DPanOffsetX;
      const ay = this.size.height / 2 + this.follow2DPanOffsetY;
      const curWorld = this.screenToWorld(ax, ay);
      this.set2DViewFromAnchor(
        curWorld.x,
        curWorld.y,
        ax,
        ay,
        nextZoom,
        this.viewRotation,
      );
      this.userZoomed2DFollow = true;
      this.manualFollowZoom2D = nextZoom;
      this.drawBase();
      this.drawTiles();
      this.drawOverlay();
      this.syncViewportDirty();
      return;
    }

    const screen = this.screenPointerPosition(event);
    const nextZoom = Math.max(0.5, Math.min(4.5, this.viewZoom * factor));
    const scaleRatio = nextZoom / this.viewZoom;
    this.viewPanX = screen.x - (screen.x - this.viewPanX) * scaleRatio;
    this.viewPanY = screen.y - (screen.y - this.viewPanY) * scaleRatio;
    this.viewZoom = nextZoom;
    if (
      Math.abs(this.viewZoom - 1) < 1e-3 &&
      Math.abs(this.viewPanX) < 0.5 &&
      Math.abs(this.viewPanY) < 0.5
    ) {
      this.viewZoom = 1;
      this.viewPanX = 0;
      this.viewPanY = 0;
    }
    this.drawBase();
    this.drawTiles();
    this.drawOverlay();
    this.syncViewportDirty();
  };

  // A touch on a handle must not scroll the page; a swipe anywhere else still does.
  private readonly handleTouchStart = (event: TouchEvent) => {
    const touch = event.touches[0];
    if (
      this.anchorEdit &&
      this.visible &&
      touch &&
      this.anchorHandleAt(this.pointerPosition(touch), "touch")
    ) {
      event.preventDefault();
    }
  };

  private readonly handlePointerUp = (event: PointerEvent) => {
    if (this.orbitDrag && event.pointerId === this.orbitDrag.pointerId) {
      if (this.orbitDrag.moved) {
        if (this.camera3DRedrawRafId !== null) {
          this.flushCamera3DRedraw();
        }
        this.ensureFresh3DPositions();
        this.suppressNextClick = true;
        if (event.button === 2) {
          this.suppressNextContextMenu = true;
        }
        this.releaseAnchorPointer(event.pointerId);
        this.overlayCanvas.style.cursor = "";
      }
      this.orbitDrag = null;
      return;
    }
    if (this.panDrag && event.pointerId === this.panDrag.pointerId) {
      const wasMoved = this.panDrag.moved;
      if (wasMoved) {
        this.suppressNextClick = true;
        this.releaseAnchorPointer(event.pointerId);
        this.overlayCanvas.style.cursor = "";
      }
      this.panDrag = null;
      if (wasMoved && this.isFollow2DActive && !this.prefersReducedMotion()) {
        this.startFollow2DAnimation();
      }
      return;
    }
    if (event.pointerId !== this.anchorDrag?.pointerId || !this.anchorEdit) {
      return;
    }
    this.releaseAnchorPointer(event.pointerId);
    this.anchorDrag = null;
    this.overlayCanvas.style.cursor = "grab";
    this.onAnchorEditCommit?.({ ...(this.rawAnchorEdit ?? this.anchorEdit) });
  };

  private readonly handlePointerCancel = (event: PointerEvent) => {
    if (this.orbitDrag && event.pointerId === this.orbitDrag.pointerId) {
      if (this.orbitDrag.moved) {
        this.releaseAnchorPointer(event.pointerId);
      }
      this.orbitDrag = null;
      this.overlayCanvas.style.cursor = "";
    }
    if (this.panDrag && event.pointerId === this.panDrag.pointerId) {
      const wasMoved = this.panDrag.moved;
      if (wasMoved) {
        this.releaseAnchorPointer(event.pointerId);
      }
      this.panDrag = null;
      this.overlayCanvas.style.cursor = "";
      if (wasMoved && this.isFollow2DActive && !this.prefersReducedMotion()) {
        this.startFollow2DAnimation();
      }
    }
    if (event.pointerId === this.anchorDrag?.pointerId) {
      this.releaseAnchorPointer(event.pointerId);
      this.cancelAnchorDrag();
    }
  };

  private releaseAnchorPointer(pointerId: number) {
    try {
      this.overlayCanvas.releasePointerCapture(pointerId);
    } catch {
      // Capture may already be gone.
    }
  }

  private cancelAnchorDrag() {
    if (!this.anchorDrag) {
      return;
    }
    const origin = this.anchorDrag.origin;
    this.anchorDrag = null;
    this.rawAnchorEdit = { ...origin };
    this.anchorEdit = {
      src: this.toVisualBeatIndex(origin.src),
      dest: this.toVisualBeatIndex(origin.dest),
      active: origin.active,
    };
    this.overlayCanvas.style.cursor = "";
    this.drawOverlay();
    this.onAnchorEditChange?.({ ...origin });
  }

  private moveAnchorDrag(event: PointerEvent) {
    const state = this.rawAnchorEdit ?? this.anchorEdit;
    if (!state || !this.data) {
      return;
    }
    const index = this.nearestBeatIndex(this.pointerPosition(event));
    if (index === null) {
      return;
    }
    const rawCount = this.rawData?.beats.length ?? this.data.beats.length;
    const rawIndex = this.toRawBeatIndex(index);
    const next = moveCustomAnchorEnd(rawCount, state, state.active, rawIndex);
    if (next.src === state.src && next.dest === state.dest) {
      return;
    }
    this.rawAnchorEdit = { ...next, active: state.active };
    this.anchorEdit = {
      src: this.toVisualBeatIndex(next.src),
      dest: this.toVisualBeatIndex(next.dest),
      active: state.active,
    };
    this.drawOverlay();
    this.onAnchorEditChange?.({ ...this.rawAnchorEdit });
  }

  private readonly handleCanvasClick = (event: MouseEvent) => {
    if (this.suppressNextClick) {
      this.suppressNextClick = false;
      return;
    }
    if (!this.data || !this.visible || this.anchorEdit) {
      return;
    }
    const screen = this.screenPointerPosition(event);
    const { x, y } = this.screenToWorld(screen.x, screen.y);
    // In Matrix mode, clicking an off-diagonal branch cell
    // takes priority over seeking inside the plot area.
    if (this.isMatrixMode && this.onEdgeSelect) {
      const bestCellEdge = this.findNearestEdgeAt(x, y, EDGE_SELECT_RADIUS_PX);
      if (bestCellEdge) {
        const nextEdge = this.selectedEdge === bestCellEdge ? null : bestCellEdge;
        this.onEdgeSelect(this.toRawEdge(nextEdge));
        return;
      }
    }
    if (this.onSelect) {
      const beatIndex = this.beatIndexAt(x, y);
      if (beatIndex !== null) {
        if (this.onEdgeSelect && this.selectedEdge) {
          this.onEdgeSelect(null);
        }
        this.onSelect(this.toRawBeatIndex(beatIndex));
        return;
      }
    }
    if (this.onEdgeSelect) {
      const bestEdge = this.findNearestEdgeAt(x, y, EDGE_SELECT_RADIUS_PX);
      if (bestEdge) {
        const nextEdge = this.selectedEdge === bestEdge ? null : bestEdge;
        this.onEdgeSelect(this.toRawEdge(nextEdge));
        return;
      }
      if (this.selectedEdge) {
        this.onEdgeSelect(null);
      }
    }
  };

  /**
   * Finds the nearest active edge to `(x, y)` within `thresholdPx`, matching
   * off-diagonal branch cells in Matrix mode or edge curves otherwise.
   */
  private findNearestEdgeAt(
    x: number,
    y: number,
    thresholdPx: number,
  ): Edge | null {
    this.ensureFresh3DPositions();
    if (!this.data) {
      return null;
    }
    let bestEdge: Edge | null = null;
    let bestEdgeDist = Infinity;
    for (const edge of this.data.edges) {
      if (edge.deleted) {
        continue;
      }
      const from = this.positions[edge.src.which];
      const to = this.positions[edge.dest.which];
      if (!from || !to) {
        continue;
      }
      let dist: number;
      if (this.isMatrixMode) {
        dist = Math.hypot(x - to.x, y - from.y);
      } else {
        const geometry = this.getEdgeGeometry(edge);
        if (!geometry) {
          continue;
        }
        dist =
          geometry.bend && geometry.control
            ? distanceToQuadratic(
                { x, y },
                from,
                { x: geometry.control[0], y: geometry.control[1] },
                to,
              )
            : distanceToSegment(x, y, from.x, from.y, to.x, to.y);
      }
      if (dist < bestEdgeDist) {
        bestEdgeDist = dist;
        bestEdge = edge;
      }
    }
    const edgeRadius = Math.max(3, thresholdPx / Math.max(1, this.viewZoom));
    return bestEdge && bestEdgeDist <= edgeRadius ? bestEdge : null;
  }

  private readonly handlePointerMove = (event: PointerEvent) => {
    if (!this.data || !this.visible) {
      return;
    }
    if (this.anchorDrag) {
      if (event.pointerId === this.anchorDrag.pointerId) {
        this.moveAnchorDrag(event);
      }
      return;
    }
    if (this.anchorEdit) {
      const over = this.anchorHandleAt(this.pointerPosition(event), event.pointerType);
      this.overlayCanvas.style.cursor = over ? "grab" : "";
      return;
    }
    if (
      this.orbitDrag &&
      event.pointerId === this.orbitDrag.pointerId &&
      this.camera3D
    ) {
      const px = event.clientX;
      const py = event.clientY;
      if (!this.orbitDrag.moved) {
        if (
          Math.hypot(px - this.orbitDrag.startX, py - this.orbitDrag.startY) > 5
        ) {
          this.orbitDrag.moved = true;
          this.clearHoveredBeat();
          this.overlayCanvas.style.cursor = "grabbing";
          try {
            this.overlayCanvas.setPointerCapture(event.pointerId);
          } catch {
            // Capture is best effort.
          }
        } else {
          return;
        }
      }
      const dx = px - this.orbitDrag.lastX;
      const dy = py - this.orbitDrag.lastY;
      this.orbitDrag.lastX = px;
      this.orbitDrag.lastY = py;
      if (this.orbitDragMode === "pan") {
        this.camera3D.panX = (this.camera3D.panX ?? 0) + dx;
        this.camera3D.panY = (this.camera3D.panY ?? 0) + dy;
      } else {
        this.camera3D.yaw += dx * 0.008;
        this.camera3D.pitch = Math.max(
          -1.25,
          Math.min(1.25, this.camera3D.pitch + dy * 0.008),
        );
        this.userOrbited3D = true;
      }
      this.syncViewportDirty();
      this.scheduleCamera3DRedraw();
      return;
    }
    if (this.panDrag && event.pointerId === this.panDrag.pointerId) {
      const pos = this.screenPointerPosition(event);
      if (!this.panDrag.moved) {
        if (
          Math.hypot(pos.x - this.panDrag.startX, pos.y - this.panDrag.startY) > 5
        ) {
          this.panDrag.moved = true;
          this.overlayCanvas.style.cursor = "grabbing";
          try {
            this.overlayCanvas.setPointerCapture(event.pointerId);
          } catch {
            // Capture is best effort.
          }
        } else {
          return;
        }
      }
      const dx = pos.x - this.panDrag.lastX;
      const dy = pos.y - this.panDrag.lastY;
      this.panDrag.lastX = pos.x;
      this.panDrag.lastY = pos.y;
      if (this.follow2DReturning) {
        this.follow2DReturning = false;
        this.cancelFollow2D();
      }
      this.viewPanX += dx;
      this.viewPanY += dy;
      if (this.isFollow2DActive) {
        this.follow2DPanOffsetX += dx;
        this.follow2DPanOffsetY += dy;
      }
      this.drawBase();
      this.drawTiles();
      this.drawOverlay();
      this.syncViewportDirty();
      return;
    }
    if (event.pointerType === "touch") {
      this.setHoveredBeat(null);
      return;
    }
    // Skip expensive O(N) hover hit-testing while 3D camera is actively animating on huge clouds.
    if (
      this.threeDMode &&
      this.positions.length > 2000 &&
      (this.autoOrbitRafId !== null || this.camera3DRedrawRafId !== null)
    ) {
      return;
    }
    const world = this.pointerPosition(event);
    this.setHoveredBeat(this.beatIndexAt(world.x, world.y));
  };

  private readonly handlePointerLeave = () => {
    this.setHoveredBeat(null);
  };

  private clearHoveredBeat() {
    this.hoveredBeat = null;
    this.overlayCanvas.style.cursor = "";
  }

  private setHoveredBeat(index: number | null) {
    if (index === this.hoveredBeat) {
      return;
    }
    this.hoveredBeat = index;
    this.overlayCanvas.style.cursor = index === null ? "" : "pointer";
    this.drawOverlay();
  }

  private drawEdge(
    ctx: CanvasRenderingContext2D,
    edge: Edge,
    color: string,
    lineWidth: number
  ) {
    const from = this.positions[edge.src.which];
    const to = this.positions[edge.dest.which];
    if (!from || !to) {
      return;
    }
    const geometry = this.getEdgeGeometry(edge);
    if (geometry?.bend && geometry.control) {
      this.drawBentLineWithControl(ctx, from, to, geometry.control, color, lineWidth);
      return;
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
  }

  private getEdgeGeometry(
    edge: Edge
  ): { bend: boolean; control: [number, number] | null } | null {
    const cached = this.edgeGeometry.get(edge);
    if (cached) {
      return cached;
    }
    const from = this.positions[edge.src.which];
    const to = this.positions[edge.dest.which];
    if (!from || !to) {
      return null;
    }
    const next = this.resolveEdgeGeometry(
      edge,
      from,
      to,
      edge.src.which,
      edge.dest.which
    );
    this.edgeGeometry.set(edge, next);
    return next;
  }

  private resolveEdgeGeometry(
    edge: Edge | null,
    from: { x: number; y: number },
    to: { x: number; y: number },
    fromIndex: number,
    toIndex: number
  ): { bend: boolean; control: [number, number] | null } {
    if (!this.data) {
      return { bend: false, control: null };
    }
    if (this.threeDMode && this.camera3D && this.geometry3D) {
      return {
        bend: true,
        control: resolveViz3DControlPoint(
          this.threeDMode,
          fromIndex,
          toIndex,
          this.geometry3D,
          this.camera3D,
          this.size.width,
          this.size.height,
        ),
      };
    }
    if (this.edgeControlPointResolver) {
      return {
        bend: true,
        control: this.edgeControlPointResolver({
          edge,
          from,
          to,
          fromIndex,
          toIndex,
          data: this.data,
          center: this.center,
        }),
      };
    }
    const bend = this.shouldBendEdge(from, to, fromIndex, toIndex);
    return {
      bend,
      control: bend ? this.getBendControlPoint(from, to) : null,
    };
  }

  // Control point of the jump line, or null for a straight line.
  private resolveJumpControl(fromIndex: number, toIndex: number) {
    const from = this.positions[fromIndex];
    const to = this.positions[toIndex];
    return from && to ? this.resolveEdgeGeometry(null, from, to, fromIndex, toIndex).control : null;
  }

  private shouldBendEdge(
    from: { x: number; y: number },
    to: { x: number; y: number },
    fromIndex?: number,
    toIndex?: number
  ) {
    if (this.forceBendEdges) {
      return true;
    }
    if (fromIndex !== undefined && toIndex !== undefined) {
      const min = Math.min(fromIndex, toIndex);
      const max = Math.max(fromIndex, toIndex);
      const key = `${min}:${max}`;
      const cached = this.bendCache.get(key);
      if (cached !== undefined) {
        return cached;
      }
      const computed = this.computeShouldBend(from, to);
      this.bendCache.set(key, computed);
      return computed;
    }
    return this.computeShouldBend(from, to);
  }

  private computeShouldBend(from: { x: number; y: number }, to: { x: number; y: number }) {
    const step = Math.max(1, Math.ceil(this.positions.length / MAX_EDGE_SAMPLES));
    for (let i = 0; i < this.positions.length; i += step) {
      const p = this.positions[i];
      if (!p) {
        continue;
      }
      if ((p.x === from.x && p.y === from.y) || (p.x === to.x && p.y === to.y)) {
        continue;
      }
      const dist = distanceToSegment(p.x, p.y, from.x, from.y, to.x, to.y);
      if (dist <= BEAT_AVOID_RADIUS_PX) {
        return true;
      }
    }
    return false;
  }

  private drawBentLineWithControl(
    ctx: CanvasRenderingContext2D,
    from: { x: number; y: number },
    to: { x: number; y: number },
    control: [number, number],
    color: string,
    lineWidth: number
  ) {
    const [cx, cy] = control;
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.quadraticCurveTo(cx, cy, to.x, to.y);
    ctx.stroke();
  }

  private getBendControlPoint(
    from: { x: number; y: number },
    to: { x: number; y: number }
  ): [number, number] {
    const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
    const dirX = this.center.x - mid.x;
    const dirY = this.center.y - mid.y;
    const dirLen = Math.hypot(dirX, dirY);
    if (dirLen === 0) {
      return [mid.x, mid.y];
    }
    const normX = dirX / dirLen;
    const normY = dirY / dirLen;
    const centerDist = Math.hypot(this.center.x - mid.x, this.center.y - mid.y);
    return [
      mid.x + normX * (centerDist * 0.5),
      mid.y + normY * (centerDist * 0.5),
    ];
  }

  /**
   * Renders horizontal timeline rails and song labels for stacked multi-track playback.
   */
  private drawMultiTrackLanes() {
    const tracks = this.data?.tracks;
    if (!tracks || tracks.length < 2) {
      return;
    }
    const ctx = this.baseCtx;
    ctx.save();
    for (const track of tracks) {
      if (track.beatCount <= 0) {
        continue;
      }
      const startPos = this.positions[track.startBeatIndex];
      const endPos =
        this.positions[track.startBeatIndex + track.beatCount - 1];
      if (!startPos || !endPos) {
        continue;
      }
      ctx.strokeStyle = this.theme.edgeStroke;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(startPos.x, startPos.y);
      ctx.lineTo(endPos.x, endPos.y);
      ctx.stroke();

      const labelParts: string[] = [];
      labelParts.push(
        track.title?.trim() || `Track ${track.trackIndex + 1}`,
      );
      if (typeof track.tempo === "number" && Number.isFinite(track.tempo)) {
        labelParts.push(`${Math.round(track.tempo)} BPM`);
      }
      if (typeof ctx.fillText === "function") {
        ctx.fillStyle = this.theme.beatHighlight;
        ctx.font = "600 12px system-ui, sans-serif";
        ctx.textBaseline = "bottom";
        ctx.fillText(labelParts.join(" · "), startPos.x, startPos.y - 12);
      }
    }
    ctx.restore();
  }

  /**
   * Builds the shared helper adapter passed to standalone custom data-driven renderers.
   */
  private createCustomRenderHelpers(
    now = performance.now(),
  ): CustomVizRenderHelpers | null {
    if (!this.data) {
      return null;
    }
    return {
      baseCtx: this.baseCtx,
      overlayCtx: this.overlayCtx,
      size: this.size,
      center: this.center,
      data: this.data,
      positions: this.positions,
      theme: this.theme,
      // Pass effective rendered density so custom renderers match the actual expanded beat count.
      visualPreferences: {
        ...this.visualPreferences,
        visualDensity: this.visualDensity,
        subBeatSnap: this.shouldUseSubBeatSnap(),
      },
      anchorHighlightEnabled: this.anchorHighlightEnabled,
      matrixGrid: this.matrixGrid,
      traversedEdgeCounts: this.traversedEdgeCounts,
      recentTrail: this.recentTrail,
      predictedJumps: this.predictedJumps,
      recentWaveformJumps: this.recentWaveformJumps,
      jumpLine: this.jumpLine,
      audioBuffer: this.audioBuffer,
      rawBeats: this.rawData?.beats ?? null,
      meterGrid: this.meterGrid,
      now,
      resolveModeBeatColor: (beatIndex, alpha, fallback, similarityRatio) =>
        this.resolveModeBeatColor(beatIndex, alpha, fallback, similarityRatio),
      resolveBeatHighlightColor: (alpha) => this.resolveBeatHighlightColor(alpha),
      resolveEngineBeatColor: (beatIndex, alpha, fallback) =>
        this.resolveEngineBeatColor(beatIndex, alpha, fallback),
      resolvePitchBeatColor: (beatIndex, alpha, fallback) =>
        this.resolvePitchBeatColor(beatIndex, alpha, fallback),
      drawEdge: (ctx, edge, color, lineWidth) =>
        this.drawEdge(ctx, edge, color, lineWidth),
      getEdgeGeometry: (edge) => this.getEdgeGeometry(edge),
    };
  }

  /**
   * Resolves the matrix cell coordinate `(colBeat.x, rowBeat.y)` for a pair of beats.
   */
  private getMatrixCellPoint(rowBeat: number, colBeat: number): Point | null {
    const rowPos = this.positions[rowBeat];
    const colPos = this.positions[colBeat];
    if (!rowPos || !colPos) {
      return null;
    }
    return { x: colPos.x, y: rowPos.y };
  }

  /**
   * Resolves the color of a beat or edge under the active `visualEffectMode`.
   */
  private resolveModeBeatColor(
    beatIndex: number,
    alpha: number,
    fallback: string,
    similarityRatio = 1,
  ): string {
    const mode = this.visualPreferences.visualEffectMode;
    if (mode === "1") {
      const hue = (beatIndex / Math.max(1, this.positions.length)) * 360;
      return `hsla(${hue}, 100%, 65%, ${alpha})`;
    }
    if (mode === "2") {
      const hue = similarityRatio * 140;
      return `hsla(${hue}, 100%, 55%, ${alpha})`;
    }
    if (mode === "3") {
      return this.resolveEngineBeatColor(beatIndex, alpha, fallback);
    }
    if (mode === "4") {
      return this.resolvePitchBeatColor(beatIndex, alpha, fallback);
    }
    return fallback;
  }

  /**
   * Draws the Self-Similarity Matrix base layer: frame, similarity heatmap,
   * section gridlines, diagonal beats, and off-diagonal branch dots.
   */
  private drawMatrixBase(width: number, height: number) {
    if (!this.data) {
      return;
    }
    const bounds = getMatrixBounds(width, height);
    if (bounds.side <= 0) {
      return;
    }
    const ctx = this.baseCtx;
    const { left, top, side } = bounds;
    const { visualEffectMode, useSquareBeats } = this.visualPreferences;
    const edges = this.data.edges;
    const count = this.positions.length;

    let maxDistance = 0;
    for (const e of edges) {
      if (!e.deleted && e.distance > maxDistance) {
        maxDistance = e.distance;
      }
    }

    // 1. Heatmap cells from downsampled chroma + timbre self-similarity.
    if (this.matrixGrid && typeof ctx.fillRect === "function") {
      const { size, values, repBeats } = this.matrixGrid;
      const cellSize = side / size;
      const drawSize = Math.max(1, Math.ceil(cellSize));
      const baseRgb = this.theme.beatHighlightRgb;

      for (let r = 0; r < size; r += 1) {
        const repBeat = repBeats[r];
        for (let c = 0; c < size; c += 1) {
          const intensity = values[r * size + c];
          if (intensity <= 0.08) {
            continue;
          }
          const alpha = intensity * (visualEffectMode === "2" ? 0.6 : 0.55);
          if (visualEffectMode === "0") {
            ctx.fillStyle = baseRgb
              ? `rgba(${baseRgb.r}, ${baseRgb.g}, ${baseRgb.b}, ${(intensity * 0.42).toFixed(3)})`
              : `rgba(74, 199, 255, ${(intensity * 0.42).toFixed(3)})`;
          } else {
            const fallback = baseRgb
              ? `rgba(${baseRgb.r}, ${baseRgb.g}, ${baseRgb.b}, ${alpha.toFixed(3)})`
              : `rgba(74, 199, 255, ${alpha.toFixed(3)})`;
            ctx.fillStyle = this.resolveModeBeatColor(
              repBeat,
              alpha,
              fallback,
              intensity,
            );
          }
          ctx.fillRect(
            left + c * cellSize,
            top + r * cellSize,
            drawSize,
            drawSize,
          );
        }
      }
    }

    // 2. Square frame, main diagonal, and faint section boundary hairlines.
    ctx.strokeStyle = this.theme.edgeStroke;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(left, top);
    ctx.lineTo(left + side, top);
    ctx.lineTo(left + side, top + side);
    ctx.lineTo(left, top + side);
    ctx.lineTo(left, top);
    ctx.moveTo(left, top);
    ctx.lineTo(left + side, top + side);

    let prevSection = this.data.beats[0]?.parent?.parent ?? null;
    for (let i = 1; i < count; i += 1) {
      const sec = this.data.beats[i]?.parent?.parent ?? null;
      if (sec !== null && sec !== prevSection) {
        const pos = this.positions[i];
        if (pos) {
          ctx.moveTo(left, pos.y);
          ctx.lineTo(left + side, pos.y);
          ctx.moveTo(pos.x, top);
          ctx.lineTo(pos.x, top + side);
        }
      }
      prevSection = sec;
    }
    ctx.stroke();

    // Track quadrant dividers & header strips in Multi-Song Matrix mode.
    const multiSlices =
      this.customMode === "multi-matrix" || (this.data.tracks?.length ?? 0) >= 2
        ? resolveTrackSlices(this.data.beats, this.data.tracks)
        : [];
    if (multiSlices.length >= 2) {
      ctx.save();
      for (const slice of multiSlices) {
        const startPos = this.positions[slice.startBeatIndex];
        const endBeat = Math.min(
          count - 1,
          slice.startBeatIndex + Math.max(0, slice.beatCount - 1),
        );
        const endPos = this.positions[endBeat];
        if (!startPos || !endPos) continue;
        const hue = getMultiTrackHue(slice.trackIndex);
        if (slice.startBeatIndex > 0) {
          ctx.strokeStyle = "rgba(255, 255, 255, 0.34)";
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(left, startPos.y);
          ctx.lineTo(left + side, startPos.y);
          ctx.moveTo(startPos.x, top);
          ctx.lineTo(startPos.x, top + side);
          ctx.stroke();
        }
        if (typeof ctx.fillRect === "function") {
          const spanX = Math.max(2, endPos.x - startPos.x);
          const spanY = Math.max(2, endPos.y - startPos.y);
          ctx.fillStyle = `hsla(${hue}, 88%, 62%, 0.72)`;
          ctx.fillRect(startPos.x, top - 6, spanX, 4);
          ctx.fillRect(left - 6, startPos.y, 4, spanY);
        }
        if (typeof ctx.fillText === "function") {
          ctx.font = "700 9px system-ui, sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "bottom";
          ctx.fillStyle = `hsla(${hue}, 92%, 78%, 0.9)`;
          ctx.fillText(
            formatShortTrackLabel(slice),
            (startPos.x + endPos.x) * 0.5,
            top - 8,
            Math.max(48, endPos.x - startPos.x - 4),
          );
        }
      }
      ctx.restore();
    }

    // 3. Plot non-deleted branch edges at their off-diagonal cell `(to.x, from.y)`.
    const dotRadius = Math.max(
      1.8,
      Math.min(3.5, (side / Math.max(40, count)) * 1.4),
    );
    const step =
      edges.length > MAX_EDGES_BASE
        ? Math.ceil(edges.length / MAX_EDGES_BASE)
        : 1;
    for (let i = 0; i < edges.length; i += step) {
      const edge = edges[i];
      if (edge.deleted) {
        continue;
      }
      const cell = this.getMatrixCellPoint(edge.src.which, edge.dest.which);
      if (!cell) {
        continue;
      }
      const srcTrack = this.data.beats[edge.src.which]?.trackIndex ?? 0;
      const destTrack = this.data.beats[edge.dest.which]?.trackIndex ?? 0;
      const isCrossTrackDot = multiSlices.length >= 2 && srcTrack !== destTrack;
      const similarity =
        maxDistance > 0 ? 1 - edge.distance / maxDistance : 1;
      const fallback = isCrossTrackDot
        ? `hsla(${getMultiTrackHue(srcTrack)}, 92%, 66%, 0.88)`
        : this.resolveBeatHighlightColor(0.8);
      ctx.fillStyle =
        visualEffectMode === "0"
          ? fallback
          : this.resolveModeBeatColor(edge.src.which, 0.85, fallback, similarity);
      ctx.beginPath();
      ctx.arc(
        cell.x,
        cell.y,
        isCrossTrackDot ? dotRadius + 0.7 : dotRadius,
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }

    // 4. Highlight the pinned/default anchor edge cell.
    const highlightedAnchorEdgeId =
      this.data.userAnchorEdgeId ??
      (this.anchorHighlightEnabled ? this.data.anchorEdgeId : null);
    if (highlightedAnchorEdgeId !== null) {
      for (const edge of edges) {
        if (edge.deleted || edge.id !== highlightedAnchorEdgeId) {
          continue;
        }
        const cell = this.getMatrixCellPoint(edge.src.which, edge.dest.which);
        if (cell) {
          ctx.fillStyle = ANCHOR_HIGHLIGHT_COLOR;
          ctx.beginPath();
          ctx.arc(cell.x, cell.y, dotRadius + 1.5, 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      }
    }

    // 5. Diagonal beat markers.
    for (let i = 0; i < count; i += 1) {
      const p = this.positions[i];
      if (!p) {
        continue;
      }
      let bestDistance = maxDistance;
      if (visualEffectMode === "2") {
        for (const e of edges) {
          if (!e.deleted && e.src.which === i && e.distance < bestDistance) {
            bestDistance = e.distance;
          }
        }
      }
      const similarity =
        maxDistance > 0 ? 1 - bestDistance / maxDistance : 1;
      ctx.fillStyle = this.resolveModeBeatColor(
        i,
        visualEffectMode === "2" ? 0.8 : 1,
        this.theme.beatFill,
        similarity,
      );
      if (useSquareBeats && typeof ctx.fillRect === "function") {
        ctx.fillRect(p.x - 2, p.y - 2, 4, 4);
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, BEAT_DOT_RADIUS_PX, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  /**
   * Draws row/column crosshair lines and highlights outgoing branch cells on
   * the Matrix overlay for a hovered or active beat.
   */
  private drawMatrixCrosshair(
    beatIndex: number,
    lineColor: string,
    cellColor: string,
  ) {
    const pos = this.positions[beatIndex];
    const beat = this.data?.beats[beatIndex];
    if (!pos || !beat) {
      return;
    }
    const bounds = getMatrixBounds(this.size.width, this.size.height);
    if (bounds.side <= 0) {
      return;
    }
    const ctx = this.overlayCtx;
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pos.x, bounds.top);
    ctx.lineTo(pos.x, bounds.top + bounds.side);
    ctx.moveTo(bounds.left, pos.y);
    ctx.lineTo(bounds.left + bounds.side, pos.y);
    ctx.stroke();

    ctx.fillStyle = cellColor;
    for (const edge of beat.neighbors) {
      if (edge.deleted) {
        continue;
      }
      const cell = this.getMatrixCellPoint(beatIndex, edge.dest.which);
      if (!cell) {
        continue;
      }
      ctx.beginPath();
      ctx.arc(cell.x, cell.y, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

// Tiles hold their size as counts rise, halving together when one would pass full height.
function resolveTileScale(maxVisits: number) {
  let scale = 1;
  while ((maxVisits + TILE_BASE_STEPS) * scale > TILE_MAX_STEPS) {
    scale /= 2;
  }
  return scale;
}

function createArcDiagramPositioner(): Positioner {
  return (data: VisualizationData, width: number, height: number) => {
    const count = data.beats.length;
    const paddingX = 30;
    const timelineY = height * 0.5;
    const span = Math.max(0, width - paddingX * 2);
    if (count <= 0) {
      return [];
    }
    if (count === 1) {
      return [{ x: width / 2, y: timelineY }];
    }
    return Array.from({ length: count }, (_, i) => {
      const t = i / (count - 1);
      return {
        x: paddingX + span * t,
        y: timelineY,
      };
    });
  };
}

function createArcDiagramControlPointResolver(): EdgeControlPointResolver {
  return ({ edge, from, to, fromIndex, toIndex, center }) => {
    const midX = (from.x + to.x) / 2;
    const baseY = (from.y + to.y) / 2;
    const span = Math.abs(to.x - from.x);
    const forward =
      edge !== null ? edge.dest.which >= edge.src.which : toIndex >= fromIndex;
    // Gate: forward jumps arc above the timeline, backward jumps arc below.
    const direction = forward ? -1 : 1;
    const canvasHeight = center.y * 2;
    const availableLift =
      direction < 0
        ? baseY + 100
        : canvasHeight - baseY + 100;
    const maxLift = Math.max(4, availableLift);
    const minLift = Math.min(24, maxLift);
    const desiredLift = Math.max(minLift, span * 1.25);
    const lift = Math.min(maxLift, desiredLift);
    return [midX, baseY + direction * lift];
  };
}

/**
 * Computes Bezier control points for stacked multi-track line bridges: cross-song
 * edges curve gently between lanes, while same-song edges arc above/below their lane.
 */
function createMultiTrackLineControlPointResolver(): EdgeControlPointResolver {
  return ({ edge, from, to, fromIndex, toIndex, data }) => {
    const srcTrack = edge?.src.trackIndex ?? data.beats[fromIndex]?.trackIndex ?? 0;
    const destTrack = edge?.dest.trackIndex ?? data.beats[toIndex]?.trackIndex ?? 0;
    const midX = (from.x + to.x) / 2;
    const midY = (from.y + to.y) / 2;
    if (srcTrack !== destTrack) {
      const goingDown = destTrack > srcTrack;
      const offsetX = goingDown ? 18 : -18;
      const offsetY =
        (goingDown ? -1 : 1) * Math.min(32, Math.abs(to.y - from.y) * 0.2);
      return [midX + offsetX, midY + offsetY];
    }
    const direction = toIndex >= fromIndex ? -1 : 1;
    const lift = Math.min(44, Math.max(14, Math.abs(to.x - from.x) * 0.35));
    return [midX, midY + direction * lift];
  };
}

function createGridPositioner(): Positioner {
  return (data: VisualizationData, width: number, height: number) => {
    const count = data.beats.length;
    let beatsPerBar = 4;
    if (count > 0) {
      const counts = new Map<number, number>();
      let totalParents = 0;
      const seenParents = new Set<object>();
      for (const beat of data.beats) {
        const parent = beat.parent;
        if (!parent?.children) {
          continue;
        }
        if (!seenParents.has(parent)) {
          seenParents.add(parent);
          const length = Math.max(1, parent.children.length);
          counts.set(length, (counts.get(length) ?? 0) + 1);
          totalParents += 1;
        }
      }
      if (counts.size > 0) {
        let best = beatsPerBar;
        let bestCount = -1;
        for (const [size, value] of counts.entries()) {
          if (value > bestCount) {
            bestCount = value;
            best = size;
          }
        }
        beatsPerBar = best;
      }
      if (totalParents === 0) {
        beatsPerBar = 4;
      }
    }
    const bars: Array<{ bar: QuantumBase | null; section: QuantumBase | null }> = [];
    const barIndex = new Map<QuantumBase, number>();
    for (const beat of data.beats) {
      const parent = beat.parent ?? null;
      if (parent && !barIndex.has(parent)) {
        barIndex.set(parent, bars.length);
        bars.push({ bar: parent, section: parent.parent ?? null });
      }
    }
    if (bars.length === 0) {
      const totalBars = Math.max(
        1,
        Math.ceil(count / Math.max(1, beatsPerBar))
      );
      for (let i = 0; i < totalBars; i += 1) {
        bars.push({ bar: null, section: null });
      }
    }
    const totalBars = Math.max(1, bars.length);
    const targetBarsPerRow = Math.max(1, Math.ceil(Math.sqrt(totalBars)));
    const rowBars: number[] = [];
    if (bars.some((entry) => entry.section)) {
      let currentSection: QuantumBase | null = bars[0]?.section ?? null;
      let sectionBars = 0;
      const pushSectionRows = () => {
        if (sectionBars <= 0) {
          return;
        }
        let remaining = sectionBars;
        while (remaining > 0) {
          const chunk = Math.min(remaining, targetBarsPerRow);
          rowBars.push(chunk);
          remaining -= chunk;
        }
      };
      for (const entry of bars) {
        if (entry.section !== currentSection) {
          pushSectionRows();
          currentSection = entry.section;
          sectionBars = 0;
        }
        sectionBars += 1;
      }
      pushSectionRows();
    } else {
      let remaining = totalBars;
      while (remaining > 0) {
        const chunk = Math.min(remaining, targetBarsPerRow);
        rowBars.push(chunk);
        remaining -= chunk;
      }
    }
    const rows = Math.max(1, rowBars.length);
    const paddingX = 28;
    const verticalPad = Math.max(18, Math.min(36, height * 0.08));
    const paddingTop = verticalPad;
    const paddingBottom = verticalPad;
    const gridW = width - paddingX * 2;
    const gridH = height - paddingTop - paddingBottom;
    const safeRatio = (index: number, max: number) =>
      max <= 1 ? 0.5 : index / (max - 1);
    const rowStartBar: number[] = [];
    let running = 0;
    for (const barsInRow of rowBars) {
      rowStartBar.push(running);
      running += barsInRow;
    }
    return Array.from({ length: count }, (_, i) => {
      const beat = data.beats[i];
      const parent = beat.parent ?? null;
      const barIdx = parent ? barIndex.get(parent) ?? 0 : Math.floor(i / beatsPerBar);
      let rowIndex = 0;
      for (let r = 0; r < rowBars.length; r += 1) {
        const start = rowStartBar[r] ?? 0;
        const end = start + rowBars[r];
        if (barIdx >= start && barIdx < end) {
          rowIndex = r;
          break;
        }
      }
      const barsInRow = rowBars[rowIndex] ?? 1;
      const rowBarOffset = Math.max(0, barIdx - (rowStartBar[rowIndex] ?? 0));
      let beatInBar = beat.indexInParent ?? -1;
      if (beatInBar < 0 && parent?.children) {
        beatInBar = parent.children.indexOf(beat);
      }
      if (beatInBar < 0) {
        beatInBar = i % Math.max(1, beatsPerBar);
      }
      const cols = Math.max(1, beatsPerBar * barsInRow);
      const col = Math.min(cols - 1, rowBarOffset * beatsPerBar + beatInBar);
      return {
        x: paddingX + safeRatio(col, cols) * gridW,
        y: paddingTop + safeRatio(rowIndex, rows) * gridH,
      };
    });
  };
}

function createWavePositioner(): Positioner {
  return (data: VisualizationData, width: number, height: number) => {
    const count = data.beats.length;
    const padding = 28;
    const amp = Math.min(Math.max(0, height * 0.42), Math.max(0, height / 2 - 18));
    const center = height / 2;
    const span = width - padding * 2;
    const waveTurns = 3;
    return Array.from({ length: count }, (_, i) => {
      const t = i / Math.max(1, count - 1);
      return {
        x: padding + span * t,
        y: center + Math.sin(t * Math.PI * 2 * waveTurns) * amp,
      };
    });
  };
}

function createInfinitePositioner(): Positioner {
  return (data: VisualizationData, width: number, height: number) => {
    const count = data.beats.length;
    const cx = width / 2;
    const cy = height / 2;
    const ampX = width * 0.4;
    const ampY = Math.min(Math.max(0, height * 0.42), Math.max(0, height / 2 - 18));
    return Array.from({ length: count }, (_, i) => {
      const t = (i / count) * Math.PI * 2;
      return {
        x: cx + Math.sin(t) * ampX,
        y: cy + Math.sin(t * 2) * ampY,
      };
    });
  };
}

/**
 * Positions beats along 5 sweeping spoked spiral arms radiating outward from a galactic core.
 */
function createGalaxyPositioner(): Positioner {
  return (data: VisualizationData, width: number, height: number) => {
    const count = data.beats.length;
    const cx = width / 2;
    const cy = height / 2;
    const maxRadius = Math.min(width, height) * 0.48;
    const minRadius = Math.min(width, height) * 0.06;
    const armCount = 5;
    const spiralTurns = 0.72;
    return Array.from({ length: count }, (_, i) => {
      const t = i / Math.max(1, count - 1);
      const arm = i % armCount;
      const baseAngle = (arm / armCount) * Math.PI * 2 - Math.PI / 2;
      const swirlAngle = Math.pow(t, 0.85) * Math.PI * 2 * spiralTurns;
      // Subtle deterministic star dispersion widening gently along each spoked arm.
      const angularSpread =
        (0.05 + 0.14 * t) * Math.sin(i * 12.9898 + arm * 1.7);
      const radialJitter =
        (0.03 + 0.05 * t) * Math.cos(i * 4.1414 + arm * 2.3);
      const angle = baseAngle + swirlAngle + angularSpread;
      const radius =
        (minRadius + (maxRadius - minRadius) * Math.pow(t, 0.72)) *
        (1 + radialJitter);
      return {
        x: cx + Math.cos(angle) * radius,
        y: cy + Math.sin(angle) * radius,
      };
    });
  };
}

function createSpiralPositioner(): Positioner {
  return (data: VisualizationData, width: number, height: number) => {
    const count = data.beats.length;
    const cx = width / 2;
    const cy = height / 2;
    const maxRadius = Math.min(width, height) * 0.44;
    const minRadius = Math.min(width, height) * 0.05;
    const turns = 5;
    return Array.from({ length: count }, (_, i) => {
      const t = i / Math.max(1, count - 1);
      const angle = t * Math.PI * 2 * turns;
      const radius = minRadius + (maxRadius - minRadius) * t;
      return {
        x: cx + Math.cos(angle) * radius,
        y: cy + Math.sin(angle) * radius,
      };
    });
  };
}

function createRandomPositioner(): Positioner {
  return (data: VisualizationData, width: number, height: number) => {
    const count = data.beats.length;
    const padding = 20;
    return Array.from({ length: count }, () => ({
      x: padding + Math.random() * Math.max(0, width - padding * 2),
      y: padding + Math.random() * Math.max(0, height - padding * 2),
    }));
  };
}

function getDefaultVisualizationDefinitions(): VisualizationDefinition[] {
  return [
    {
      positioner: createArcDiagramPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createArcDiagramControlPointResolver(),
      },
    },
    {
      positioner: JukeboxViz.createClassicPositioner(),
      options: { beatTiles: true },
    },
    {
      positioner: createGalaxyPositioner(),
      options: { followOrientation: "radial" },
    },
    { positioner: createGridPositioner() },
    { positioner: createInfinitePositioner() },
    { positioner: createWavePositioner() },
    { positioner: createSpiralPositioner() },
    {
      positioner: createRandomPositioner(),
      options: { followOrientation: "radial" },
    },
    { positioner: createRingsPositioner() },
    { positioner: createRosePositioner() },
    {
      positioner: createMatrixPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createMatrixControlPointResolver(),
        customMode: "matrix",
      },
    },
    {
      positioner: createSoundscapePositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createSoundscapeControlPointResolver(),
        customMode: "soundscape",
        followOrientation: "radial",
      },
    },
    {
      positioner: createHorizonPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createHorizonControlPointResolver(),
        customMode: "horizon",
      },
    },
    {
      positioner: createWaveformPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createWaveformControlPointResolver(),
        customMode: "waveform",
      },
    },
    {
      positioner: createConstellationPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createConstellationControlPointResolver(),
        customMode: "constellation",
        followOrientation: "radial",
      },
    },
    {
      positioner: createTapestryPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createTapestryControlPointResolver(),
        customMode: "tapestry",
      },
    },
    {
      positioner: createMetroPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createMetroControlPointResolver(),
        customMode: "metro",
      },
    },
    {
      positioner: createHelixPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createHelixControlPointResolver(),
        customMode: "helix",
      },
    },
    {
      positioner: createGlobePositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createGlobeControlPointResolver(),
        customMode: "globe",
      },
    },
    {
      positioner: createTorusPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createTorusControlPointResolver(),
        customMode: "torus",
      },
    },
    {
      positioner: createRidgePositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createRidgeControlPointResolver(),
        customMode: "ridge",
      },
    },
    {
      positioner: createOrreryPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createOrreryControlPointResolver(),
        customMode: "orrery",
      },
    },
    {
      positioner: createHighwayPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createHighwayControlPointResolver(),
        customMode: "highway",
      },
    },
    {
      positioner: createRiverPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createRiverControlPointResolver(),
        customMode: "river",
      },
    },
    {
      positioner: createManifoldPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createManifoldControlPointResolver(),
        customMode: "manifold",
      },
    },
  ];
}

function getMultiTrackVisualizationDefinitions(): VisualizationDefinition[] {
  return [
    {
      positioner: JukeboxViz.createMultiTrackLinePositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createMultiTrackLineControlPointResolver(),
      },
    },
    {
      positioner: createMultiTurntablesPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createMultiTurntablesControlPointResolver(),
        customMode: "multi-turntables",
      },
    },
    {
      positioner: createMultiChordPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createMultiChordControlPointResolver(),
        customMode: "multi-chord",
      },
    },
    {
      positioner: createMatrixPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createMatrixControlPointResolver(),
        customMode: "multi-matrix",
      },
    },
    {
      positioner: createHighwayPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createHighwayControlPointResolver(),
        customMode: "multi-highway",
      },
    },
    {
      positioner: createMultiOrreryPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createMultiOrreryControlPointResolver(),
        customMode: "multi-orrery",
      },
    },
    {
      positioner: createMultiCloudPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createMultiCloudControlPointResolver(),
        customMode: "multi-cloud",
      },
    },
    {
      positioner: createMultiBandHighwayPositioner(),
      options: {
        forceBendEdges: true,
        edgeControlPointResolver: createMultiBandHighwayControlPointResolver(),
        customMode: "multi-band-highway",
      },
    },
  ];
}

export class JukeboxViz {
  private readonly vizLayer: HTMLElement;
  private readonly definitions: VisualizationDefinition[];
  private readonly multiTrackDefinitions: VisualizationDefinition[] =
    getMultiTrackVisualizationDefinitions();
  private readonly enableInteraction: boolean;
  private readonly background: CanvasVizOptions["background"];
  private activeViz: CanvasViz | null = null;
  private activeIndex = 0;
  private activeMultiTrackIndex = DEFAULT_MULTI_TRACK_VISUALIZATION_INDEX;
  private multiTrackMode = false;
  private visible = true;
  private data: VizData | null = null;
  private audioBuffer: AudioBuffer | null = null;
  private meterGrid: WaveformMeterGridConfig | null = null;
  private selectedEdge: Edge | null = null;
  private predictedJumps: PredictedJump[] = [];
  private lastUpdate: LastUpdate | null = null;
  private anchorHighlightEnabled = false;
  private visualPreferences: VisualPreferences = readStoredVisualPreferences();
  private onSelectHandler: ((index: number) => void) | null = null;
  private onEdgeSelectHandler: ((edge: Edge | null) => void) | null = null;
  private anchorEdit: AnchorEditState | null = null;
  private onAnchorEditChangeHandler: AnchorEditHandler | null = null;
  private onAnchorEditCommitHandler: AnchorEditHandler | null = null;
  private onViewportChangeHandler: ((dirty: boolean) => void) | null = null;
  private playbackMotion: (PlaybackMotionState & { anchoredAt: number }) | null =
    null;

  static createClassicPositioner(): Positioner {
    return (data: VisualizationData, width: number, height: number) => {
      const count = data.beats.length;
      const radius = Math.min(width, height) * CLASSIC_RADIUS_RATIO;
      const cx = width / 2;
      const cy = height / 2;
      return Array.from({ length: count }, (_, i) => {
        const angle = (i / count) * Math.PI * 2 - Math.PI / 2;
        return {
          x: cx + Math.cos(angle) * radius,
          y: cy + Math.sin(angle) * radius,
        };
      });
    };
  }

  /**
   * Positions each song onto its own horizontal lane stacked vertically across the canvas.
   * Lane widths are scaled proportionally to each track's duration relative to the longest
   * track so differing song lengths (e.g. full vs short covers) remain visually proportional.
   */
  static createMultiTrackLinePositioner(): Positioner {
    return (data: VisualizationData, width: number, height: number) => {
      const beats = data.beats;
      if (beats.length === 0) {
        return [];
      }
      const tracks = data.tracks;
      const trackCount =
        tracks && tracks.length > 0
          ? tracks.length
          : beats.reduce(
              (max, beat) => Math.max(max, (beat.trackIndex ?? 0) + 1),
              1,
            );
      const paddingX = 36;
      const spanX = Math.max(0, width - paddingX * 2);
      const topY = Math.max(48, height * 0.24);
      const bottomY = Math.max(topY, height - Math.max(40, height * 0.2));
      const spanY = Math.max(0, bottomY - topY);

      const maxDuration =
        tracks && tracks.length > 0
          ? tracks.reduce(
              (max, t) =>
                typeof t.duration === "number" && Number.isFinite(t.duration) && t.duration > 0
                  ? Math.max(max, t.duration)
                  : max,
              0,
            )
          : 0;
      const maxBeatCount = beats.reduce((max, beat, idx) => {
        const slice = tracks?.[beat.trackIndex ?? 0];
        const count =
          beat.trackBeatCount ?? slice?.beatCount ?? (tracks ? 0 : beats.length);
        return Math.max(max, count, idx === 0 ? 1 : 0);
      }, 1);

      return beats.map((beat, i) => {
        const trackIndex = beat.trackIndex ?? 0;
        const laneY =
          trackCount <= 1
            ? height * 0.5
            : topY + (trackIndex / (trackCount - 1)) * spanY;
        const trackSlice = tracks?.[trackIndex];
        let x: number;
        if (maxDuration > 0 && trackSlice) {
          const localTime = Math.max(0, beat.start - trackSlice.startTimeOffset);
          x = paddingX + (localTime / maxDuration) * spanX;
        } else {
          const localIdx =
            beat.localWhich ??
            (trackSlice ? i - trackSlice.startBeatIndex : i);
          const denom = Math.max(1, maxBeatCount - 1);
          x =
            maxBeatCount <= 1
              ? paddingX + spanX * 0.5
              : paddingX + (localIdx / denom) * spanX;
        }
        return { x, y: laneY };
      });
    };
  }

  constructor(
    vizLayer: HTMLElement,
    options?: {
      positioners?: Positioner[];
      enableInteraction?: boolean;
      // Paints this radial gradient into an opaque base canvas.
      background?: { inner: string; outer: string };
      initialIndex?: number;
    }
  ) {
    this.vizLayer = vizLayer;
    this.enableInteraction = options?.enableInteraction ?? true;
    this.background = options?.background;
    this.definitions = options?.positioners
      ? options.positioners.map((positioner) => ({ positioner }))
      : getDefaultVisualizationDefinitions();
    const initialIndex = options?.initialIndex ?? 0;
    this.activeIndex = this.definitions[initialIndex] ? initialIndex : 0;
    this.mountActiveVisualization(this.activeIndex);
  }

  getCount() {
    return this.definitions.length;
  }

  /**
   * Returns the total number of dedicated multi-song visualization layouts.
   */
  getMultiTrackCount() {
    return this.multiTrackDefinitions.length;
  }

  private createVisualization(index: number): CanvasViz | null {
    const definition = this.multiTrackMode
      ? (this.multiTrackDefinitions[this.activeMultiTrackIndex] ??
        this.multiTrackDefinitions[0])
      : this.definitions[index];
    if (!definition) {
      return null;
    }
    const viz = new CanvasViz(this.vizLayer, definition.positioner, {
      enableInteraction: this.enableInteraction,
      background: this.background,
      ...definition.options,
    });
    viz.setAnchorHighlightEnabled(this.anchorHighlightEnabled);
    viz.setVisualPreferences(this.visualPreferences);
    viz.setVisible(this.visible);
    if (this.onSelectHandler) {
      viz.setOnSelect(this.onSelectHandler);
    }
    if (this.onEdgeSelectHandler) {
      viz.setOnEdgeSelect(this.onEdgeSelectHandler);
    }
    if (this.onViewportChangeHandler) {
      viz.setOnViewportChange(this.onViewportChangeHandler);
    }
    if (this.data) {
      viz.setData(this.data);
    }
    if (this.audioBuffer) {
      viz.setAudioBuffer(this.audioBuffer);
    }
    if (this.meterGrid) {
      viz.setMeterGrid(this.meterGrid);
    }
    if (this.selectedEdge) {
      viz.setSelectedEdge(this.selectedEdge);
    }
    if (this.predictedJumps.length > 0) {
      viz.setPredictedJumps(this.predictedJumps);
    }
    // The wrapper tracks drag changes, so a layout switch keeps the pair on screen.
    viz.setOnAnchorEditChange((state) => {
      this.anchorEdit = state;
      this.onAnchorEditChangeHandler?.(state);
    });
    viz.setOnAnchorEditCommit((state) => {
      this.anchorEdit = state;
      this.onAnchorEditCommitHandler?.(state);
    });
    viz.setAnchorEdit(this.anchorEdit);
    if (this.lastUpdate) {
      viz.update(
        this.lastUpdate.index,
        this.lastUpdate.animate,
        this.lastUpdate.previousIndex
      );
    }
    if (this.playbackMotion) {
      const now = performance.now();
      const rate = this.playbackMotion.playbackRate ?? 1;
      const elapsedSec =
        this.playbackMotion.playing &&
        typeof this.playbackMotion.currentTime === "number"
          ? (Math.max(0, now - this.playbackMotion.anchoredAt) / 1000) * rate
          : 0;
      viz.setPlaybackMotion({
        playing: this.playbackMotion.playing,
        playbackRate: rate,
        currentTime:
          typeof this.playbackMotion.currentTime === "number"
            ? this.playbackMotion.currentTime + elapsedSec
            : undefined,
      });
    }
    return viz;
  }

  private mountActiveVisualization(index: number) {
    if (this.activeViz) {
      this.activeViz.destroy();
      this.activeViz = null;
    }
    this.activeViz = this.createVisualization(index);
    this.activeViz?.resizeNow();
    this.onViewportChangeHandler?.(false);
  }

  setActiveIndex(index: number) {
    if (index < 0 || index >= this.definitions.length) {
      return;
    }
    if (this.activeViz && index === this.activeIndex) {
      this.activeViz.resizeNow();
      return;
    }
    this.activeIndex = index;
    this.mountActiveVisualization(index);
  }

  /**
   * Selects the active multi-song visualization index and remounts if currently in multi-track mode.
   */
  setActiveMultiTrackIndex(index: number) {
    if (index < 0 || index >= this.multiTrackDefinitions.length) {
      return;
    }
    if (this.activeMultiTrackIndex === index) {
      if (this.multiTrackMode) {
        this.activeViz?.resizeNow();
      }
      return;
    }
    this.activeMultiTrackIndex = index;
    if (this.multiTrackMode) {
      this.mountActiveVisualization(this.activeIndex);
    }
  }

  setVisible(visible: boolean) {
    this.visible = visible;
    this.activeViz?.setVisible(visible);
  }

  setData(data: VizData) {
    const nextMultiTrack = (data.tracks?.length ?? 0) >= 2;
    this.data = data;
    if (nextMultiTrack !== this.multiTrackMode) {
      this.multiTrackMode = nextMultiTrack;
      this.mountActiveVisualization(this.activeIndex);
      return;
    }
    this.activeViz?.setData(data);
  }

  /**
   * Provides the decoded AudioBuffer to the active visualization so PCM-based
   * layouts (Waveform) render true audio peaks.
   */
  setAudioBuffer(buffer: AudioBuffer | null) {
    this.audioBuffer = buffer;
    this.activeViz?.setAudioBuffer(buffer);
  }

  /**
   * Forwards the active BPM bar / meter-map beatgrid configuration so Waveform
   * replicates downbeats, additive group accents, and shifting meter sections.
   */
  setMeterGrid(config: WaveformMeterGridConfig | null) {
    this.meterGrid = config;
    this.activeViz?.setMeterGrid(config);
  }

  setAnchorHighlightEnabled(enabled: boolean) {
    this.anchorHighlightEnabled = enabled;
    this.activeViz?.setAnchorHighlightEnabled(enabled);
  }

  setVisualPreferences(prefs: VisualPreferences) {
    this.visualPreferences = prefs;
    this.activeViz?.setVisualPreferences(prefs);
  }

  refresh() {
    this.activeViz?.refresh();
  }

  resizeNow() {
    this.activeViz?.resizeNow();
  }

  resizeActive() {
    this.activeViz?.resizeNow();
  }

  update(index: number, animate: boolean, previousIndex: number | null) {
    this.lastUpdate = { index, animate, previousIndex };
    this.activeViz?.update(index, animate, previousIndex);
  }

  /**
   * Forwards continuous audio playback time and rate to the active visualization.
   */
  setPlaybackMotion(state: PlaybackMotionState) {
    const now = performance.now();
    const prevRate = this.playbackMotion?.playbackRate ?? 1;
    const prevTime = this.playbackMotion?.currentTime;
    const prevPlaying = this.playbackMotion?.playing ?? false;
    const prevAnchoredAt = this.playbackMotion?.anchoredAt ?? now;
    const nextRate =
      typeof state.playbackRate === "number" &&
      Number.isFinite(state.playbackRate) &&
      state.playbackRate > 0
        ? state.playbackRate
        : prevRate;
    let nextTime =
      typeof state.currentTime === "number" && Number.isFinite(state.currentTime)
        ? state.currentTime
        : prevTime;
    if (
      state.currentTime === undefined &&
      prevPlaying &&
      !state.playing &&
      typeof prevTime === "number"
    ) {
      nextTime =
        prevTime + (Math.max(0, now - prevAnchoredAt) / 1000) * prevRate;
    }
    this.playbackMotion = {
      playing: Boolean(state.playing),
      playbackRate: nextRate,
      currentTime: nextTime,
      anchoredAt: now,
    };
    this.activeViz?.setPlaybackMotion(state);
  }

  reset() {
    this.predictedJumps = [];
    this.playbackMotion = null;
    this.activeViz?.reset();
  }

  destroy() {
    this.activeViz?.destroy();
    this.activeViz = null;
    this.data = null;
    this.audioBuffer = null;
    this.selectedEdge = null;
    this.predictedJumps = [];
    this.lastUpdate = null;
    this.playbackMotion = null;
    this.visible = false;
    this.activeIndex = 0;
    this.activeMultiTrackIndex = DEFAULT_MULTI_TRACK_VISUALIZATION_INDEX;
    this.onSelectHandler = null;
    this.onEdgeSelectHandler = null;
    this.anchorEdit = null;
    this.onAnchorEditChangeHandler = null;
    this.onAnchorEditCommitHandler = null;
    this.onViewportChangeHandler = null;
  }

  /**
   * Registers a callback notified when the active visualization's viewport becomes dirty or clean.
   */
  setOnViewportChange(handler: ((dirty: boolean) => void) | null) {
    this.onViewportChangeHandler = handler;
    this.activeViz?.setOnViewportChange(handler);
  }

  /**
   * Resets zoom, pan, and 3D camera orientation on the active visualization.
   */
  resetViewport() {
    this.activeViz?.resetViewport();
  }

  setOnSelect(handler: (index: number) => void) {
    this.onSelectHandler = handler;
    this.activeViz?.setOnSelect(handler);
  }

  setOnAnchorEditChange(handler: AnchorEditHandler) {
    this.onAnchorEditChangeHandler = handler;
  }

  setOnAnchorEditCommit(handler: AnchorEditHandler) {
    this.onAnchorEditCommitHandler = handler;
  }

  setAnchorEdit(state: AnchorEditState | null) {
    this.anchorEdit = state;
    this.activeViz?.setAnchorEdit(state);
  }

  setOnEdgeSelect(handler: (edge: Edge | null) => void) {
    this.onEdgeSelectHandler = handler;
    this.activeViz?.setOnEdgeSelect(handler);
  }

  setSelectedEdge(edge: Edge | null) {
    this.selectedEdge = edge;
    this.activeViz?.setSelectedEdge(edge);
  }

  setSelectedEdgeActive(edge: Edge | null) {
    this.selectedEdge = edge;
    this.activeViz?.setSelectedEdge(edge);
  }

  /**
   * Stores and renders the upcoming predicted branch jumps on the active layout.
   */
  setPredictedJumps(jumps: readonly PredictedJump[]) {
    this.predictedJumps = jumps.map((jump) => ({ ...jump }));
    this.activeViz?.setPredictedJumps(this.predictedJumps);
  }
}

function distanceToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) {
    return Math.hypot(px - x1, py - y1);
  }
  const t = ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy);
  if (t <= 0) {
    return Math.hypot(px - x1, py - y1);
  }
  if (t >= 1) {
    return Math.hypot(px - x2, py - y2);
  }
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

function distanceToQuadratic(
  point: Point,
  start: Point,
  control: Point,
  end: Point,
) {
  let closest = Infinity;
  const steps = 20;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const it = 1 - t;
    const qx = it * it * start.x + 2 * it * t * control.x + t * t * end.x;
    const qy = it * it * start.y + 2 * it * t * control.y + t * t * end.y;
    const d = Math.hypot(point.x - qx, point.y - qy);
    if (d < closest) {
      closest = d;
    }
  }
  return closest;
}
