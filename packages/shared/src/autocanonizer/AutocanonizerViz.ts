import {
  AUTOCANONIZER_VISUALIZATION_LABELS,
  DEFAULT_AUTOCANONIZER_VISUALIZATION_INDEX,
  isThreeDAutocanonizerVisualization,
} from "../constants/visualization";
import type { WaveformMeterGridConfig } from "../engine/meterMap";
import type { QuantumBase, VisualSubbeats } from "../engine/types";
import {
  normalizeVisualDensity,
  readStoredVisualPreferences,
  type ThreeDCameraMode,
  type VisualDensity,
  type VisualEffectMode,
  type VisualPreferences,
} from "../viz/JukeboxViz";
import {
  computeFollowTarget3D,
  computeViz3DGeometry,
  getDefaultCamera3D,
  type Camera3D,
} from "../viz/viz3dLayouts";
import { createWebGL3DLayer, type WebGL3DLayer } from "../viz/viz3dWebGL";
import { expandCanonizerBeats } from "./autocanonizerVisualDensity";
import {
  type AutocanonizerRenderState,
  type AutocanonizerVoiceDescriptor,
  type AutocanonizerVoiceKey,
  drawAutocanonizerCustomBase,
  drawAutocanonizerCustomOverlay,
  hitTestAutocanonizerCustomViz,
  resolveCombinedAutocanonizerBeats,
} from "./autocanonizerRenderers";

const DRAG_PAN_THRESHOLD_PX = 5;

export type CanonizerBeat = QuantumBase & {
  other: CanonizerBeat;
  otherGain: number;
  pink?: CanonizerBeat;
  pinkGain?: number;
  gold?: CanonizerBeat;
  goldGain?: number;
  violet?: CanonizerBeat;
  violetGain?: number;
  aqua?: CanonizerBeat;
  aquaGain?: number;
  red?: CanonizerBeat;
  redGain?: number;
  lime?: CanonizerBeat;
  limeGain?: number;
  section: number;
  volume: number;
  median_volume: number;
  color: string;
};

type CanonizerSections = Array<{ start: number; duration: number }>;

type BeatLayout = {
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  otherX: number;
};

type ConnectionPath = {
  fromX: number;
  toX: number;
  cx: number;
  cy: number;
  startY: number;
  samples: Array<{ x: number; y: number; len: number }>;
  totalLength: number;
};

const SECTION_HEIGHT = 16;
const CURSOR_SIZE = 8;
const OTHER_CURSOR_CENTER_OFFSET = SECTION_HEIGHT - CURSOR_SIZE / 2;
const CONNECTION_LINE_WIDTH = 3;

export const AUTOCANONIZER_MAIN_COLOR = "#4F8FFF";
export const AUTOCANONIZER_OTHER_COLOR = "#10DF00";
export const AUTOCANONIZER_PINK_COLOR = "#FF4FE7";
export const AUTOCANONIZER_GOLD_COLOR = "#FFBF4F";
export const AUTOCANONIZER_VIOLET_COLOR = "#934FFF";
export const AUTOCANONIZER_AQUA_COLOR = "#4FFFEB";
export const AUTOCANONIZER_RED_COLOR = "#FF4F63";
export const AUTOCANONIZER_LIME_COLOR = "#BBFF4F";

export type OctupleBranchKey = "violet" | "aqua" | "red" | "lime";

type OctupleBranchState = {
  key: OctupleBranchKey;
  color: string;
  fillRgba: string;
  arcRgba: string;
  lane: "main" | "other";
  singleMinVoices: 5 | 6 | 7 | 8;
  pickTarget: (beat: CanonizerBeat) => CanonizerBeat | undefined;
  pickGain: (beat: CanonizerBeat) => number;
  connections: Array<ConnectionPath | null>;
  anim: {
    path: ConnectionPath;
    start: number;
    duration: number;
  } | null;
  forcedIndex: number | null;
  lastCursor: { x: number; y: number } | null;
  animEndedAt: number | null;
};

function createOctupleBranches(): OctupleBranchState[] {
  return [
    {
      key: "violet",
      color: AUTOCANONIZER_VIOLET_COLOR,
      fillRgba: "rgba(147, 79, 255, 0.45)",
      arcRgba: "rgba(147, 79, 255, 0.5)",
      lane: "main",
      singleMinVoices: 5,
      pickTarget: (beat) => beat.violet,
      pickGain: (beat) => beat.violetGain ?? 0,
      connections: [],
      anim: null,
      forcedIndex: null,
      lastCursor: null,
      animEndedAt: null,
    },
    {
      key: "aqua",
      color: AUTOCANONIZER_AQUA_COLOR,
      fillRgba: "rgba(79, 255, 235, 0.45)",
      arcRgba: "rgba(79, 255, 235, 0.5)",
      lane: "main",
      singleMinVoices: 8,
      pickTarget: (beat) => beat.aqua,
      pickGain: (beat) => beat.aquaGain ?? 0,
      connections: [],
      anim: null,
      forcedIndex: null,
      lastCursor: null,
      animEndedAt: null,
    },
    {
      key: "red",
      color: AUTOCANONIZER_RED_COLOR,
      fillRgba: "rgba(255, 79, 99, 0.45)",
      arcRgba: "rgba(255, 79, 99, 0.5)",
      lane: "other",
      singleMinVoices: 6,
      pickTarget: (beat) => beat.red,
      pickGain: (beat) => beat.redGain ?? 0,
      connections: [],
      anim: null,
      forcedIndex: null,
      lastCursor: null,
      animEndedAt: null,
    },
    {
      key: "lime",
      color: AUTOCANONIZER_LIME_COLOR,
      fillRgba: "rgba(187, 255, 79, 0.45)",
      arcRgba: "rgba(187, 255, 79, 0.5)",
      lane: "other",
      singleMinVoices: 7,
      pickTarget: (beat) => beat.lime,
      pickGain: (beat) => beat.limeGain ?? 0,
      connections: [],
      anim: null,
      forcedIndex: null,
      lastCursor: null,
      animEndedAt: null,
    },
  ];
}

export class AutocanonizerViz {
  private readonly container: HTMLElement;
  private readonly baseCanvas: HTMLCanvasElement;
  private readonly overlayCanvas: HTMLCanvasElement;
  private readonly baseCtx: CanvasRenderingContext2D;
  private readonly overlayCtx: CanvasRenderingContext2D;
  private webgl3D: WebGL3DLayer | null = null;
  private camera3D: Camera3D = getDefaultCamera3D("manifold");
  private threeDCameraMode: ThreeDCameraMode =
    readStoredVisualPreferences().threeDCameraMode ?? "orbit";
  private threeDCameraZoom =
    readStoredVisualPreferences().threeDCameraZoom ?? 1;
  private visualEffectMode: VisualEffectMode =
    readStoredVisualPreferences().visualEffectMode ?? "0";
  private useSquareBeats = Boolean(
    readStoredVisualPreferences().useSquareBeats,
  );
  private camera3DRafId: number | null = null;
  private orbit3DRafId: number | null = null;
  private orbit3DLastMs = 0;
  private waveformRafId: number | null = null;
  private mainAudioBuffer: AudioBuffer | null = null;
  private otherAudioBuffer: AudioBuffer | null = null;
  private meterGrid: WaveformMeterGridConfig | null = null;
  private liveTimeProvider:
    | (() => Partial<Record<AutocanonizerVoiceKey, number | null>> | null)
    | null = null;
  private rawBeats: CanonizerBeat[] = [];
  private beats: CanonizerBeat[] = [];
  private sections: CanonizerSections = [];
  private trackDuration = 0;
  private layouts: BeatLayout[] = [];
  private rawOtherBeats: CanonizerBeat[] = [];
  private otherBeats: CanonizerBeat[] = [];
  private otherSections: CanonizerSections = [];
  private otherDuration = 0;
  private otherLayouts: BeatLayout[] = [];
  private mainVisualSubbeats?: VisualSubbeats;
  private otherVisualSubbeats?: VisualSubbeats;
  private requestedVisualDensity: VisualDensity = normalizeVisualDensity(
    readStoredVisualPreferences().visualDensity,
  );
  private visualDensity: VisualDensity = 1;
  private subBeatSnap = Boolean(readStoredVisualPreferences().subBeatSnap);
  private rawCurrentIndex = -1;
  private currentSubStep = 0;
  private subBeatAnchorMs = 0;
  private subBeatTimerId: number | null = null;
  private playing = false;
  private quadMode = false;
  private dualVoiceCount: 2 | 4 | 8 = 2;
  private singleVoiceCount: 2 | 3 | 4 | 5 | 6 | 7 | 8 = 2;
  private visible = false;
  private currentIndex = -1;
  private maxDelta = 1;
  private onSelect: ((index: number) => void) | null = null;
  private connections: Array<ConnectionPath | null> = [];
  private goldConnections: Array<ConnectionPath | null> = [];
  private pinkConnections: Array<ConnectionPath | null> = [];
  private readonly octupleBranches = createOctupleBranches();
  private readonly tileColorOverrides = new Map<number, string>();
  private readonly otherTileColorOverrides = new Map<number, string>();
  private otherAnim: {
    path: ConnectionPath;
    start: number;
    duration: number;
  } | null = null;
  private goldAnim: {
    path: ConnectionPath;
    start: number;
    duration: number;
  } | null = null;
  private pinkAnim: {
    path: ConnectionPath;
    start: number;
    duration: number;
  } | null = null;
  private inFinishOut = false;
  private forcedOtherIndex: number | null = null;
  private forcedGoldIndex: number | null = null;
  private forcedPinkIndex: number | null = null;
  private lastOtherCursor: { x: number; y: number } | null = null;
  private lastGoldCursor: { x: number; y: number } | null = null;
  private lastPinkCursor: { x: number; y: number } | null = null;
  private otherAnimEndedAt: number | null = null;
  private goldAnimEndedAt: number | null = null;
  private pinkAnimEndedAt: number | null = null;
  private rafId: number | null = null;
  private activeVizIndex = DEFAULT_AUTOCANONIZER_VISUALIZATION_INDEX;
  private voicePans: Record<AutocanonizerVoiceKey, number> = {
    main: 0,
    other: 0,
    gold: 0,
    pink: 0,
    violet: 0,
    aqua: 0,
    red: 0,
    lime: 0,
  };
  private voiceGains: Record<AutocanonizerVoiceKey, number> = {
    main: 1,
    other: 1,
    gold: 1,
    pink: 1,
    violet: 1,
    aqua: 1,
    red: 1,
    lime: 1,
  };
  private viewZoom = 1;
  private viewPanX = 0;
  private viewPanY = 0;
  private lock2DViewport = Boolean(readStoredVisualPreferences().lock2DViewport);
  private viewportDirty = false;
  private onViewportChange: ((dirty: boolean) => void) | null = null;
  private panDrag: {
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  } | null = null;
  private suppressNextClick = false;

  private layoutMetrics = {
    width: 0,
    height: 0,
    fullHeight: 0,
    tileHeight: 0,
    connectionHeight: 0,
    mainSectionY: 0,
    otherSectionY: 0,
    otherBaseY: 0,
    laneHeight: 0,
    arcBandHeight: 0,
    hPad: 20,
    vPad: 12,
    topPad: 0,
    bottomPad: 0,
  };

  constructor(container: HTMLElement) {
    this.container = container;
    this.baseCanvas = document.createElement("canvas");
    this.overlayCanvas = document.createElement("canvas");
    const baseCtx = this.baseCanvas.getContext("2d");
    const overlayCtx = this.overlayCanvas.getContext("2d");
    if (!baseCtx || !overlayCtx) {
      throw new Error("Canvas not supported");
    }
    this.baseCtx = baseCtx;
    this.overlayCtx = overlayCtx;
    this.webgl3D = createWebGL3DLayer();
    this.applyCanvasStyles();
    if (this.webgl3D) {
      this.container.append(
        this.baseCanvas,
        this.webgl3D.canvas,
        this.overlayCanvas,
      );
    } else {
      this.container.append(this.baseCanvas, this.overlayCanvas);
    }
    this.resizeNow();
    this.overlayCanvas.addEventListener("click", this.handleClick);
    this.overlayCanvas.addEventListener("wheel", this.handleWheel, {
      passive: false,
    });
    this.overlayCanvas.addEventListener("pointerdown", this.handlePointerDown);
    this.overlayCanvas.addEventListener("pointermove", this.handlePointerMove);
    this.overlayCanvas.addEventListener("pointerup", this.handlePointerUp);
    this.overlayCanvas.addEventListener(
      "pointercancel",
      this.handlePointerCancel,
    );
    this.overlayCanvas.addEventListener(
      "pointerleave",
      this.handlePointerLeave,
    );
  }

  /**
   * Returns the total number of available Autocanonizer visualization styles.
   */
  getVizCount(): number {
    return AUTOCANONIZER_VISUALIZATION_LABELS.length;
  }

  /**
   * Returns the currently active Autocanonizer visualization style index.
   */
  getActiveVizIndex(): number {
    return this.activeVizIndex;
  }

  private get isThreeDActive(): boolean {
    return isThreeDAutocanonizerVisualization(this.activeVizIndex);
  }

  private get effectiveCamera3D(): Camera3D {
    return {
      ...this.camera3D,
      zoom: this.camera3D.zoom * this.threeDCameraZoom,
    };
  }

  private syncWebGLVisibility(): void {
    if (!this.webgl3D) {
      return;
    }
    const show = this.visible && this.isThreeDActive;
    this.webgl3D.canvas.style.display = show ? "block" : "none";
    if (!show) {
      this.webgl3D.clear();
    }
  }

  private cancelCamera3DRedraw(): void {
    if (this.camera3DRafId !== null) {
      if (
        typeof window !== "undefined" &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(this.camera3DRafId);
      }
      this.camera3DRafId = null;
    }
  }

  private scheduleCamera3DRedraw(): void {
    if (
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function"
    ) {
      if (this.camera3DRafId !== null) {
        return;
      }
      this.camera3DRafId = window.requestAnimationFrame(() => {
        this.camera3DRafId = null;
        if (!this.visible || !this.isThreeDActive) {
          return;
        }
        this.drawBase();
        this.drawOverlay();
      });
      return;
    }
    this.drawBase();
    this.drawOverlay();
  }

  private stopOrbit3DLoop(): void {
    if (this.orbit3DRafId !== null) {
      if (
        typeof window !== "undefined" &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(this.orbit3DRafId);
      }
      this.orbit3DRafId = null;
    }
    this.orbit3DLastMs = 0;
  }

  private syncOrbit3DLoop(): void {
    const shouldRun =
      this.visible &&
      this.playing &&
      this.isThreeDActive &&
      this.beats.length > 0 &&
      this.threeDCameraMode !== "still" &&
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function";
    if (!shouldRun) {
      this.stopOrbit3DLoop();
      return;
    }
    if (this.orbit3DRafId !== null) {
      return;
    }
    this.orbit3DLastMs = performance.now();
    const step = (now: number) => {
      this.orbit3DRafId = null;
      if (
        !this.visible ||
        !this.playing ||
        !this.isThreeDActive ||
        this.threeDCameraMode === "still" ||
        !this.beats.length
      ) {
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - this.orbit3DLastMs) / 1000));
      this.orbit3DLastMs = now;
      if (!this.panDrag) {
        if (this.threeDCameraMode === "orbit") {
          this.camera3D.yaw += dt * 0.24;
        } else if (
          this.threeDCameraMode === "follow" &&
          this.currentIndex >= 0
        ) {
          // Reuse the WeakMap-cached combined beat list so dual-song Focus mode
          // hits computeViz3DGeometry's cache instead of recomputing PCA every frame.
          const { combined } = resolveCombinedAutocanonizerBeats(
            this.beats,
            this.otherBeats,
            this.isDualMode(),
          );
          const geom = computeViz3DGeometry("manifold", combined);
          const pt3 = geom.points[this.currentIndex];
          if (pt3) {
            const targetPose = computeFollowTarget3D(
              "manifold",
              pt3,
              this.camera3D.yaw,
              geom,
              this.currentIndex,
            );
            const lerp = 1 - Math.exp(-dt * 4.5);
            const dyaw = Math.atan2(
              Math.sin(targetPose.yaw - this.camera3D.yaw),
              Math.cos(targetPose.yaw - this.camera3D.yaw),
            );
            this.camera3D.yaw += dyaw * lerp;
            this.camera3D.pitch +=
              (targetPose.pitch - this.camera3D.pitch) * lerp;
            const curT = this.camera3D.target ?? { x: 0, y: 0, z: 0 };
            this.camera3D.target = {
              x: curT.x + (targetPose.target.x - curT.x) * lerp,
              y: curT.y + (targetPose.target.y - curT.y) * lerp,
              z: curT.z + (targetPose.target.z - curT.z) * lerp,
            };
            if (targetPose.zoom !== undefined) {
              this.camera3D.zoom += (targetPose.zoom - this.camera3D.zoom) * lerp;
            }
          }
        }
        this.drawBase();
        this.drawOverlay();
      }
      this.orbit3DRafId = window.requestAnimationFrame(step);
    };
    this.orbit3DRafId = window.requestAnimationFrame(step);
  }

  private get isWaveformActive(): boolean {
    return AUTOCANONIZER_VISUALIZATION_LABELS[this.activeVizIndex] === "Waveform";
  }

  private stopWaveformLoop(): void {
    if (
      this.waveformRafId !== null &&
      typeof window !== "undefined" &&
      typeof window.cancelAnimationFrame === "function"
    ) {
      window.cancelAnimationFrame(this.waveformRafId);
    }
    this.waveformRafId = null;
  }

  /**
   * Starts or stops the 60fps overlay animation loop while Autocanonizer
   * Waveform is visible and actively playing.
   */
  private syncWaveformLoop(): void {
    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const shouldRun =
      this.visible &&
      this.playing &&
      this.isWaveformActive &&
      !prefersReducedMotion &&
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function";
    if (!shouldRun) {
      this.stopWaveformLoop();
      return;
    }
    if (this.waveformRafId !== null) {
      return;
    }
    let scheduling = false;
    const step = () => {
      this.waveformRafId = null;
      if (!this.visible || !this.playing || !this.isWaveformActive) {
        return;
      }
      if (this.beats.length > 0) {
        this.drawOverlay();
      }
      // Guard against synchronous test rAF stubs triggering infinite recursion.
      if (!scheduling) {
        scheduling = true;
        this.waveformRafId = window.requestAnimationFrame(step);
        scheduling = false;
      }
    };
    scheduling = true;
    this.waveformRafId = window.requestAnimationFrame(step);
    scheduling = false;
  }

  /**
   * Attaches the decoded main (and optional secondary) AudioBuffers so the
   * Autocanonizer Waveform style renders true PCM peaks.
   */
  setAudioBuffers(
    mainBuffer: AudioBuffer | null,
    otherBuffer: AudioBuffer | null,
  ): void {
    if (
      this.mainAudioBuffer === mainBuffer &&
      this.otherAudioBuffer === otherBuffer
    ) {
      return;
    }
    this.mainAudioBuffer = mainBuffer;
    this.otherAudioBuffer = otherBuffer;
    if (this.isWaveformActive && this.visible && this.beats.length > 0) {
      this.drawBase();
      this.drawOverlay();
    }
  }

  /**
   * Updates the active BPM bar / meter-map beatgrid config used by Autocanonizer
   * Waveform voice strips and redraws immediately when Waveform is visible.
   */
  setMeterGrid(config: WaveformMeterGridConfig | null): void {
    this.meterGrid = config;
    if (this.isWaveformActive && this.visible && this.beats.length > 0) {
      this.drawOverlay();
    }
  }

  /**
   * Registers a callback queried each animation frame for continuous
   * AudioContext-anchored per-voice playback timestamps (seconds).
   */
  setLiveTimeProvider(
    provider:
      | (() => Partial<Record<AutocanonizerVoiceKey, number | null>> | null)
      | null,
  ): void {
    this.liveTimeProvider = provider;
  }

  /**
   * Switches the active Autocanonizer visualization style, resets the viewport
   * or 3D camera, and redraws all canvas layers.
   */
  setActiveVizIndex(index: number): void {
    if (
      !Number.isFinite(index) ||
      index < 0 ||
      index >= AUTOCANONIZER_VISUALIZATION_LABELS.length
    ) {
      return;
    }
    if (index === this.activeVizIndex) {
      return;
    }
    this.activeVizIndex = index;
    this.viewZoom = 1;
    this.viewPanX = 0;
    this.viewPanY = 0;
    this.camera3D = getDefaultCamera3D("manifold");
    this.panDrag = null;
    this.overlayCanvas.style.cursor = "";
    this.cancelCamera3DRedraw();
    this.clearCanvas(this.baseCtx);
    this.syncWebGLVisibility();
    this.syncViewportDirty();
    this.drawBase();
    this.drawOverlay();
    this.syncOrbit3DLoop();
    this.syncWaveformLoop();
  }

  /**
   * Updates the per-voice stereo pan (`-1..1`) and linear gain (`0..2`) trims
   * used by spatial Autocanonizer visualizers and refreshes the overlay live.
   */
  setVoiceMixState(
    pans: Partial<Record<AutocanonizerVoiceKey, number>>,
    gains: Partial<Record<AutocanonizerVoiceKey, number>>,
  ): void {
    let changed = false;
    const keys: AutocanonizerVoiceKey[] = [
      "main",
      "other",
      "gold",
      "pink",
      "violet",
      "aqua",
      "red",
      "lime",
    ];
    for (const key of keys) {
      const nextPan = pans[key];
      if (
        typeof nextPan === "number" &&
        Number.isFinite(nextPan) &&
        Math.abs(nextPan - this.voicePans[key]) > 1e-4
      ) {
        this.voicePans[key] = Math.max(-1, Math.min(1, nextPan));
        changed = true;
      }
      const nextGain = gains[key];
      if (
        typeof nextGain === "number" &&
        Number.isFinite(nextGain) &&
        Math.abs(nextGain - this.voiceGains[key]) > 1e-4
      ) {
        this.voiceGains[key] = Math.max(0, Math.min(2, nextGain));
        changed = true;
      }
    }
    if (changed && this.visible && this.activeVizIndex !== 0) {
      this.drawOverlay();
    }
  }

  /**
   * Locks or unlocks 2D wheel zoom and drag panning.
   */
  setLock2DViewport(locked: boolean): void {
    this.lock2DViewport = Boolean(locked);
    if (this.lock2DViewport) {
      this.panDrag = null;
      this.overlayCanvas.style.cursor = "";
    }
  }

  /**
   * Applies shared visual preferences (`lock2DViewport`, `visualDensity`, `subBeatSnap`)
   * and re-expands rendered beats live when density changes.
   */
  setVisualPreferences(prefs: Partial<VisualPreferences>): void {
    if (prefs.lock2DViewport !== undefined) {
      this.setLock2DViewport(prefs.lock2DViewport);
    }
    let visualStyleChanged = false;
    if (
      prefs.visualEffectMode !== undefined &&
      prefs.visualEffectMode !== this.visualEffectMode
    ) {
      this.visualEffectMode = prefs.visualEffectMode;
      visualStyleChanged = true;
    }
    if (
      prefs.useSquareBeats !== undefined &&
      Boolean(prefs.useSquareBeats) !== this.useSquareBeats
    ) {
      this.useSquareBeats = Boolean(prefs.useSquareBeats);
      visualStyleChanged = true;
    }
    if (
      prefs.threeDCameraMode !== undefined &&
      prefs.threeDCameraMode !== this.threeDCameraMode
    ) {
      this.threeDCameraMode = prefs.threeDCameraMode;
      if (this.threeDCameraMode !== "follow") {
        this.camera3D.target = { x: 0, y: 0, z: 0 };
      }
      this.syncOrbit3DLoop();
      visualStyleChanged = true;
    }
    if (
      typeof prefs.threeDCameraZoom === "number" &&
      Number.isFinite(prefs.threeDCameraZoom) &&
      Math.abs(prefs.threeDCameraZoom - this.threeDCameraZoom) > 1e-4
    ) {
      this.threeDCameraZoom = Math.max(0.5, Math.min(3.2, prefs.threeDCameraZoom));
      visualStyleChanged = true;
    }
    const nextDensity =
      prefs.visualDensity !== undefined
        ? normalizeVisualDensity(prefs.visualDensity)
        : this.requestedVisualDensity;
    const nextSubBeatSnap =
      prefs.subBeatSnap !== undefined
        ? Boolean(prefs.subBeatSnap)
        : this.subBeatSnap;
    const densityChanged = nextDensity !== this.requestedVisualDensity;
    const subSnapChanged = nextSubBeatSnap !== this.subBeatSnap;
    this.requestedVisualDensity = nextDensity;
    this.subBeatSnap = nextSubBeatSnap;

    if (densityChanged && this.rawBeats.length > 0) {
      this.cancelSubBeatSnap();
      const prevDensity = this.visualDensity;
      this.applyExpandedBeats();
      if (this.visualDensity !== prevDensity) {
        this.remapTileColorOverrides(
          this.tileColorOverrides,
          prevDensity,
          this.visualDensity,
          this.beats.length,
        );
        this.remapTileColorOverrides(
          this.otherTileColorOverrides,
          prevDensity,
          this.visualDensity,
          this.otherBeats.length,
        );
      }
      if (this.rawCurrentIndex >= 0) {
        this.currentSubStep = 0;
        this.currentIndex = this.toVisualIndex(this.rawCurrentIndex, 0);
      }
      this.computeLayout();
      this.drawBase();
      this.drawOverlay();
      this.scheduleSubBeatSnap();
    } else if (subSnapChanged || visualStyleChanged) {
      if (subSnapChanged) {
        this.cancelSubBeatSnap();
        if (this.rawCurrentIndex >= 0 && this.beats.length > 0) {
          if (!this.subBeatSnap || this.visualDensity <= 1) {
            this.currentSubStep = 0;
            this.currentIndex = this.toVisualIndex(this.rawCurrentIndex, 0);
          }
          this.scheduleSubBeatSnap();
        }
      }
      if (visualStyleChanged && this.beats.length > 0) {
        this.drawBase();
      }
      this.drawOverlay();
    }
  }

  /**
   * Notifies the visualization whether Autocanonizer playback is currently running
   * so discrete sub-beat snap timers and 3D camera orbit only tick during active playback.
   */
  setPlaying(playing: boolean): void {
    this.playing = Boolean(playing);
    if (!this.playing) {
      this.cancelSubBeatSnap();
    } else {
      this.scheduleSubBeatSnap();
    }
    this.syncOrbit3DLoop();
    this.syncWaveformLoop();
  }

  private toVisualIndex(rawIndex: number, subStep = 0): number {
    if (rawIndex < 0 || this.beats.length === 0) {
      return -1;
    }
    const clampedSub = Math.max(0, Math.min(this.visualDensity - 1, subStep));
    return Math.min(
      this.beats.length - 1,
      rawIndex * this.visualDensity + clampedSub,
    );
  }

  private toRawIndex(visualIndex: number): number {
    if (visualIndex < 0) {
      return -1;
    }
    return Math.floor(visualIndex / this.visualDensity);
  }

  private cancelSubBeatSnap(): void {
    if (this.subBeatTimerId !== null) {
      window.clearTimeout(this.subBeatTimerId);
      this.subBeatTimerId = null;
    }
  }

  private scheduleSubBeatSnap(): void {
    this.cancelSubBeatSnap();
    if (
      !this.visible ||
      !this.playing ||
      !this.subBeatSnap ||
      this.visualDensity <= 1 ||
      this.inFinishOut ||
      this.rawCurrentIndex < 0
    ) {
      return;
    }
    if (this.currentSubStep >= this.visualDensity - 1) {
      return;
    }
    const rawBeat = this.rawBeats[this.rawCurrentIndex];
    const beatDuration =
      typeof rawBeat?.duration === "number" &&
      Number.isFinite(rawBeat.duration) &&
      rawBeat.duration > 0.02
        ? rawBeat.duration
        : 0.5;
    const now = performance.now();
    if (this.subBeatAnchorMs <= 0) {
      this.subBeatAnchorMs = now;
    }
    const nextBoundaryMs =
      this.subBeatAnchorMs +
      ((this.currentSubStep + 1) * beatDuration * 1000) / this.visualDensity;
    const stepMs = Math.max(8, Math.round(nextBoundaryMs - now));
    this.subBeatTimerId = window.setTimeout(() => {
      this.subBeatTimerId = null;
      if (
        !this.visible ||
        !this.playing ||
        !this.subBeatSnap ||
        this.visualDensity <= 1 ||
        this.inFinishOut ||
        this.rawCurrentIndex < 0
      ) {
        return;
      }
      if (this.currentSubStep + 1 < this.visualDensity) {
        this.currentSubStep += 1;
        this.currentIndex = this.toVisualIndex(
          this.rawCurrentIndex,
          this.currentSubStep,
        );
        this.paintVisualSlots(this.currentIndex, 1);
        this.drawOverlay();
        this.scheduleSubBeatSnap();
      }
    }, stepMs);
  }

  private applyExpandedBeats(): void {
    const expanded = expandCanonizerBeats(
      this.rawBeats,
      this.mainVisualSubbeats,
      this.rawOtherBeats,
      this.otherVisualSubbeats,
      this.requestedVisualDensity,
    );
    this.visualDensity = expanded.density;
    this.beats = expanded.beats;
    this.otherBeats = expanded.otherBeats;
  }

  /**
   * Resets 2D viewport zoom/pan or 3D camera orbit back to default framing.
   */
  resetViewport(): void {
    this.viewZoom = 1;
    this.viewPanX = 0;
    this.viewPanY = 0;
    this.camera3D = getDefaultCamera3D("manifold");
    this.panDrag = null;
    this.overlayCanvas.style.cursor = "";
    this.drawBase();
    this.drawOverlay();
    this.syncViewportDirty();
  }

  /**
   * Registers a listener notified when the 2D viewport moves away from or returns to default.
   */
  setOnViewportChange(handler: ((dirty: boolean) => void) | null): void {
    this.onViewportChange = handler;
  }

  setVisible(visible: boolean) {
    this.visible = visible;
    const display = visible ? "block" : "none";
    this.baseCanvas.style.display = display;
    this.overlayCanvas.style.display = display;
    this.syncWebGLVisibility();
    if (visible) {
      this.drawBase();
      this.drawOverlay();
      this.scheduleSubBeatSnap();
      this.syncOrbit3DLoop();
      this.syncWaveformLoop();
    } else {
      this.cancelSubBeatSnap();
      this.cancelCamera3DRedraw();
      this.stopOrbit3DLoop();
      this.stopWaveformLoop();
    }
  }

  /**
   * Loads single-song beat, duration, and section data into the visualization
   * and clears any previous dual-song mix layout state.
   */
  setData(
    beats: CanonizerBeat[],
    trackDuration: number,
    sections: CanonizerSections,
    voiceCountOrTrio: boolean | 2 | 3 | 4 | 5 | 6 | 7 | 8 = 2,
    visualSubbeats?: VisualSubbeats,
  ) {
    const resolvedVoiceCount: 2 | 3 | 4 | 5 | 6 | 7 | 8 =
      typeof voiceCountOrTrio === "boolean"
        ? voiceCountOrTrio
          ? 3
          : 2
        : voiceCountOrTrio;
    this.cancelSubBeatSnap();
    this.rawBeats = beats;
    this.rawOtherBeats = [];
    this.mainVisualSubbeats = visualSubbeats;
    this.otherVisualSubbeats = undefined;
    this.applyExpandedBeats();
    this.trackDuration = trackDuration;
    this.sections = sections;
    this.otherSections = [];
    this.otherDuration = 0;
    this.otherLayouts = [];
    this.quadMode = false;
    this.dualVoiceCount = 2;
    this.singleVoiceCount = resolvedVoiceCount;
    this.goldConnections = [];
    this.pinkConnections = [];
    this.clearOctupleBranches(true);
    this.tileColorOverrides.clear();
    this.otherTileColorOverrides.clear();
    this.otherAnim = null;
    this.goldAnim = null;
    this.pinkAnim = null;
    this.inFinishOut = false;
    this.forcedOtherIndex = null;
    this.forcedGoldIndex = null;
    this.forcedPinkIndex = null;
    this.lastOtherCursor = null;
    this.lastGoldCursor = null;
    this.lastPinkCursor = null;
    this.otherAnimEndedAt = null;
    this.goldAnimEndedAt = null;
    this.pinkAnimEndedAt = null;
    this.computeLayout();
    this.syncWebGLVisibility();
    this.drawBase();
    this.drawOverlay();
    this.syncOrbit3DLoop();
  }

  /**
   * Loads two songs for mirrored dual-lane Autocanonizer mix visualization:
   * Song 1 sits upright on top and Song 2 sits upside-down below, with jump
   * arcs routed between their section bars. When `quadMode` is enabled, Song 1
   * renders its own downward Green canon arcs while Song 2 renders upward Gold
   * canon arcs.
   */
  setDualData(
    mainBeats: CanonizerBeat[],
    mainDuration: number,
    mainSections: CanonizerSections,
    otherBeats: CanonizerBeat[],
    otherDuration: number,
    otherSections: CanonizerSections,
    quadModeOrVoiceCount: boolean | 2 | 4 | 8 = false,
    mainVisualSubbeats?: VisualSubbeats,
    otherVisualSubbeats?: VisualSubbeats,
  ) {
    const resolvedDualVoiceCount: 2 | 4 | 8 =
      typeof quadModeOrVoiceCount === "boolean"
        ? quadModeOrVoiceCount
          ? 4
          : 2
        : quadModeOrVoiceCount;
    this.cancelSubBeatSnap();
    this.rawBeats = mainBeats;
    this.rawOtherBeats = otherBeats;
    this.mainVisualSubbeats = mainVisualSubbeats;
    this.otherVisualSubbeats = otherVisualSubbeats;
    this.applyExpandedBeats();
    this.trackDuration = mainDuration;
    this.sections = mainSections;
    this.otherDuration = otherDuration;
    this.otherSections = otherSections;
    this.dualVoiceCount = resolvedDualVoiceCount;
    this.quadMode = resolvedDualVoiceCount >= 4;
    this.singleVoiceCount = 2;
    this.pinkConnections = [];
    this.clearOctupleBranches(true);
    this.tileColorOverrides.clear();
    this.otherTileColorOverrides.clear();
    this.otherAnim = null;
    this.goldAnim = null;
    this.pinkAnim = null;
    this.inFinishOut = false;
    this.forcedOtherIndex = null;
    this.forcedGoldIndex = null;
    this.forcedPinkIndex = null;
    this.lastOtherCursor = null;
    this.lastGoldCursor = null;
    this.lastPinkCursor = null;
    this.otherAnimEndedAt = null;
    this.goldAnimEndedAt = null;
    this.pinkAnimEndedAt = null;
    this.computeLayout();
    this.syncWebGLVisibility();
    this.drawBase();
    this.drawOverlay();
    this.syncOrbit3DLoop();
  }

  reset() {
    this.cancelSubBeatSnap();
    this.rawCurrentIndex = -1;
    this.currentSubStep = 0;
    this.currentIndex = -1;
    this.inFinishOut = false;
    this.forcedOtherIndex = null;
    this.forcedGoldIndex = null;
    this.forcedPinkIndex = null;
    this.otherAnim = null;
    this.goldAnim = null;
    this.pinkAnim = null;
    this.lastOtherCursor = null;
    this.lastGoldCursor = null;
    this.lastPinkCursor = null;
    this.otherAnimEndedAt = null;
    this.goldAnimEndedAt = null;
    this.pinkAnimEndedAt = null;
    this.clearOctupleBranches(false);
    this.tileColorOverrides.clear();
    this.otherTileColorOverrides.clear();
    this.clearCanvas(this.overlayCtx);
  }

  update(index: number) {
    this.setCurrentIndex(index, true);
  }

  resizeNow() {
    const rect = this.container.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    this.baseCanvas.width = rect.width * dpr;
    this.baseCanvas.height = rect.height * dpr;
    this.overlayCanvas.width = rect.width * dpr;
    this.overlayCanvas.height = rect.height * dpr;
    this.baseCanvas.style.width = `${rect.width}px`;
    this.baseCanvas.style.height = `${rect.height}px`;
    this.overlayCanvas.style.width = `${rect.width}px`;
    this.overlayCanvas.style.height = `${rect.height}px`;
    if (this.webgl3D) {
      this.webgl3D.canvas.width = Math.max(1, Math.round(rect.width * dpr));
      this.webgl3D.canvas.height = Math.max(1, Math.round(rect.height * dpr));
      this.webgl3D.canvas.style.width = `${rect.width}px`;
      this.webgl3D.canvas.style.height = `${rect.height}px`;
    }
    this.baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.computeLayout();
    this.drawBase();
    this.drawOverlay();
  }

  destroy() {
    this.cancelSubBeatSnap();
    this.cancelCamera3DRedraw();
    this.stopOrbit3DLoop();
    this.stopWaveformLoop();
    this.mainAudioBuffer = null;
    this.otherAudioBuffer = null;
    this.liveTimeProvider = null;
    this.overlayCanvas.removeEventListener("click", this.handleClick);
    this.overlayCanvas.removeEventListener("wheel", this.handleWheel);
    this.overlayCanvas.removeEventListener(
      "pointerdown",
      this.handlePointerDown,
    );
    this.overlayCanvas.removeEventListener(
      "pointermove",
      this.handlePointerMove,
    );
    this.overlayCanvas.removeEventListener("pointerup", this.handlePointerUp);
    this.overlayCanvas.removeEventListener(
      "pointercancel",
      this.handlePointerCancel,
    );
    this.overlayCanvas.removeEventListener(
      "pointerleave",
      this.handlePointerLeave,
    );
    this.baseCanvas.remove();
    if (this.webgl3D) {
      this.webgl3D.dispose();
      this.webgl3D.canvas.remove();
      this.webgl3D = null;
    }
    this.overlayCanvas.remove();
    this.rawBeats = [];
    this.beats = [];
    this.sections = [];
    this.layouts = [];
    this.rawOtherBeats = [];
    this.otherBeats = [];
    this.mainVisualSubbeats = undefined;
    this.otherVisualSubbeats = undefined;
    this.otherSections = [];
    this.otherLayouts = [];
    this.goldConnections = [];
    this.pinkConnections = [];
    this.clearOctupleBranches(true);
    this.quadMode = false;
    this.dualVoiceCount = 2;
    this.singleVoiceCount = 2;
    this.inFinishOut = false;
    this.forcedOtherIndex = null;
    this.forcedGoldIndex = null;
    this.forcedPinkIndex = null;
    this.panDrag = null;
  }

  setOnSelect(handler: ((index: number) => void) | null) {
    this.onSelect = handler;
  }

  private isDualMode() {
    return this.otherBeats.length > 0 && this.otherDuration > 0;
  }

  private applyCanvasStyles() {
    this.baseCanvas.style.position = "absolute";
    this.baseCanvas.style.inset = "0";
    if (this.webgl3D) {
      this.webgl3D.canvas.style.position = "absolute";
      this.webgl3D.canvas.style.inset = "0";
      this.webgl3D.canvas.style.pointerEvents = "none";
      this.webgl3D.canvas.style.display = "none";
    }
    this.overlayCanvas.style.position = "absolute";
    this.overlayCanvas.style.inset = "0";
  }

  private clearCanvas(ctx: CanvasRenderingContext2D) {
    const { width, fullHeight } = this.layoutMetrics;
    ctx.clearRect(0, 0, width, fullHeight);
  }

  private computeLayout() {
    const rect = this.container.getBoundingClientRect();
    if (!rect.width || !rect.height || !this.trackDuration) {
      this.layouts = [];
      this.otherLayouts = [];
      return;
    }
    const availableHeight = Math.max(
      0,
      rect.height - this.layoutMetrics.bottomPad - this.layoutMetrics.topPad,
    );
    const hPad = 20;
    const vPad = 12;
    const topPad = this.layoutMetrics.topPad;
    const bottomPad = this.layoutMetrics.bottomPad;
    const spanWidth = Math.max(1, rect.width - hPad * 2);

    if (this.isDualMode()) {
      // Split height into an upright top lane, a shared middle arc band between
      // the two section bars, and a mirrored upside-down bottom lane.
      const contentHeight = Math.max(
        120,
        availableHeight - vPad * 2 - SECTION_HEIGHT * 2,
      );
      const laneRatio =
        this.dualVoiceCount === 8 ? 0.3 : this.quadMode ? 0.34 : 0.38;
      const laneHeight = Math.floor(contentHeight * laneRatio);
      const arcBandHeight = Math.max(36, contentHeight - laneHeight * 2);
      const mainSectionY = topPad + vPad + laneHeight;
      const otherSectionY = mainSectionY + SECTION_HEIGHT + arcBandHeight;
      const otherBaseY = otherSectionY + SECTION_HEIGHT;
      this.layoutMetrics = {
        width: rect.width,
        height: availableHeight,
        fullHeight: rect.height,
        tileHeight: laneHeight + vPad,
        connectionHeight: arcBandHeight,
        mainSectionY,
        otherSectionY,
        otherBaseY,
        laneHeight,
        arcBandHeight,
        hPad,
        vPad,
        topPad,
        bottomPad,
      };
      const sharedDuration = Math.max(this.trackDuration, this.otherDuration);
      this.layouts = this.beats.map((beat) => {
        const beatWidth = (spanWidth * beat.duration) / sharedDuration;
        const x = hPad + (spanWidth * beat.start) / sharedDuration;
        const height =
          laneHeight * Math.pow(Math.max(0, beat.median_volume), 4) * 0.92;
        const clampedHeight = Math.max(2, height);
        const y = mainSectionY - clampedHeight;
        const otherX =
          hPad +
          (spanWidth * (beat.other ? beat.other.start : 0)) / sharedDuration;
        return {
          x,
          y,
          width: Math.max(1, beatWidth),
          height: clampedHeight,
          color: beat.color,
          otherX,
        };
      });
      this.otherLayouts = this.otherBeats.map((beat) => {
        const beatWidth = (spanWidth * beat.duration) / sharedDuration;
        const x = hPad + (spanWidth * beat.start) / sharedDuration;
        const height =
          laneHeight * Math.pow(Math.max(0, beat.median_volume), 4) * 0.92;
        const clampedHeight = Math.max(2, height);
        return {
          x,
          y: otherBaseY,
          width: Math.max(1, beatWidth),
          height: clampedHeight,
          color: beat.color,
          otherX: x,
        };
      });
      this.maxDelta = this.computeMaxDelta();
      this.connections = this.computeConnections();
      this.goldConnections = this.quadMode ? this.computeGoldConnections() : [];
      this.pinkConnections = [];
      for (const branch of this.octupleBranches) {
        branch.connections =
          this.dualVoiceCount === 8
            ? this.computeDualBranchConnections(
                branch.pickTarget,
                branch.pickGain,
                branch.lane === "main" ? "downward" : "upward",
              )
            : [];
      }
      return;
    }

    const tileHeight = Math.max(120, availableHeight * 0.72);
    const connectionHeight = Math.max(60, availableHeight - tileHeight - 6);
    const sectionY = topPad + tileHeight - vPad;
    this.layoutMetrics = {
      width: rect.width,
      height: availableHeight,
      fullHeight: rect.height,
      tileHeight,
      connectionHeight,
      mainSectionY: sectionY,
      otherSectionY: sectionY,
      otherBaseY: sectionY,
      laneHeight: tileHeight - vPad,
      arcBandHeight: connectionHeight,
      hPad,
      vPad,
      topPad,
      bottomPad,
    };
    const baseY = sectionY;
    this.layouts = this.beats.map((beat) => {
      const beatWidth = (spanWidth * beat.duration) / this.trackDuration;
      const x = hPad + (spanWidth * beat.start) / this.trackDuration;
      const height =
        (tileHeight - vPad) *
        Math.pow(Math.max(0, beat.median_volume), 4) *
        0.9;
      const y = baseY - height;
      const otherX =
        hPad +
        (spanWidth * (beat.other ? beat.other.start : beat.start)) /
          this.trackDuration;
      return {
        x,
        y,
        width: Math.max(1, beatWidth),
        height: Math.max(2, height),
        color: beat.color,
        otherX,
      };
    });
    this.otherLayouts = [];
    this.maxDelta = this.computeMaxDelta();
    this.connections = this.computeConnections();
    this.goldConnections =
      this.singleVoiceCount >= 3 ? this.computeGoldConnections() : [];
    this.pinkConnections =
      this.singleVoiceCount >= 4 ? this.computePinkConnections() : [];
    for (const branch of this.octupleBranches) {
      branch.connections =
        this.singleVoiceCount >= branch.singleMinVoices && this.trackDuration
          ? this.computeSingleDownwardConnections(
              branch.pickTarget,
              branch.pickGain,
            )
          : [];
    }
  }

  private computeMaxDelta(
    pickTarget: (beat: CanonizerBeat) => CanonizerBeat | undefined = (beat) =>
      beat.other,
  ) {
    let maxDelta = 1;
    for (let i = 0; i < this.beats.length - 1; i += 1) {
      const current = pickTarget(this.beats[i]);
      const next = pickTarget(this.beats[i + 1]);
      if (!current || !next) {
        continue;
      }
      const delta = Math.abs(next.which - current.which);
      if (delta > maxDelta) {
        maxDelta = delta;
      }
    }
    return maxDelta;
  }

  private computeConnections() {
    const {
      width,
      height,
      tileHeight,
      mainSectionY,
      otherSectionY,
      hPad,
      topPad,
      vPad,
    } = this.layoutMetrics;
    const spanWidth = Math.max(1, width - hPad * 2);
    const maxDelta = this.maxDelta || 1;
    const isDual = this.isDualMode();
    const isQuad = isDual && this.quadMode;
    const otherDuration = isDual
      ? Math.max(this.trackDuration, this.otherDuration)
      : this.trackDuration;
    const sectionY = topPad + tileHeight - vPad;
    // In 2-voice dual mode, arcs curve upward from Song 2's section bar.
    // In 4-voice quad mode, `connections` represents Song 1's Green branch
    // curving downward from Song 1's section bar into the middle channel.
    const startY = isQuad
      ? mainSectionY + OTHER_CURSOR_CENTER_OFFSET
      : isDual
        ? otherSectionY + CURSOR_SIZE / 2
        : sectionY + OTHER_CURSOR_CENTER_OFFSET;
    const maxApexY = isQuad
      ? otherSectionY - 6
      : isDual
        ? mainSectionY + SECTION_HEIGHT + 6
        : topPad + height - 10;
    const maxApexSpan = isQuad || !isDual
      ? Math.max(12, maxApexY - startY)
      : Math.max(12, startY - maxApexY);
    return this.beats.map((beat, i) => {
      const next = this.beats[i + 1];
      if (!beat?.other || !next?.other) {
        return null;
      }
      const delta = next.other.which - beat.other.which;
      if (i === 0 || delta === 1) {
        return null;
      }
      const fromX = hPad + (spanWidth * beat.other.start) / otherDuration;
      const toX = hPad + (spanWidth * next.other.start) / otherDuration;
      const cx = (toX - fromX) / 2 + fromX;
      let cy: number;
      if (isDual && !isQuad) {
        // Quadratic Bezier apex sits at 0.5 * (startY + cy), so pull cy up by
        // twice the desired apex rise to fill the middle band cleanly.
        const apexRise = Math.max(
          Math.min(18, maxApexSpan),
          (Math.abs(delta) / maxDelta) * maxApexSpan,
        );
        cy = startY - apexRise * 2;
      } else {
        cy = computeDownwardArcControlY(delta, maxDelta, startY, maxApexSpan);
      }
      const samples = sampleQuadraticPath(
        fromX,
        startY,
        cx,
        cy,
        toX,
        startY,
        80,
      );
      const totalLength = samples.length ? samples[samples.length - 1].len : 0;
      return { fromX, toX, cx, cy, startY, samples, totalLength };
    });
  }

  /**
   * Computes connection arcs for the Gold voice:
   * - In 4-voice quad mode: upward arcs inside the shared middle channel for Song 2.
   * - In 3-voice single-song trio mode: downward arcs inside the lower channel.
   */
  private computeGoldConnections(): Array<ConnectionPath | null> {
    if (this.isDualMode() && this.quadMode && this.otherDuration) {
      const { width, mainSectionY, otherSectionY, hPad } = this.layoutMetrics;
      const spanWidth = Math.max(1, width - hPad * 2);
      const sharedDuration = Math.max(this.trackDuration, this.otherDuration);
      const maxDelta = this.computeMaxDelta((beat) => beat.gold) || 1;
      const startY = otherSectionY + CURSOR_SIZE / 2;
      const maxApexY = mainSectionY + SECTION_HEIGHT + 6;
      const maxApexRise = Math.max(12, startY - maxApexY);
      return this.beats.map((beat, i) => {
        const next = this.beats[i + 1];
        if (
          !beat?.gold ||
          !next?.gold ||
          (beat.goldGain ?? 1) === 0 ||
          (next.goldGain ?? 1) === 0
        ) {
          return null;
        }
        const delta = next.gold.which - beat.gold.which;
        if (i === 0 || delta === 1) {
          return null;
        }
        const fromX = hPad + (spanWidth * beat.gold.start) / sharedDuration;
        const toX = hPad + (spanWidth * next.gold.start) / sharedDuration;
        const cx = (toX - fromX) / 2 + fromX;
        const apexRise = Math.max(
          Math.min(18, maxApexRise),
          (Math.abs(delta) / maxDelta) * maxApexRise,
        );
        const cy = startY - apexRise * 2;
        const samples = sampleQuadraticPath(
          fromX,
          startY,
          cx,
          cy,
          toX,
          startY,
          80,
        );
        const totalLength = samples.length
          ? samples[samples.length - 1].len
          : 0;
        return { fromX, toX, cx, cy, startY, samples, totalLength };
      });
    }

    if (!this.isDualMode() && this.singleVoiceCount >= 3 && this.trackDuration) {
      return this.computeSingleDownwardConnections(
        (beat) => beat.gold,
        (beat) => beat.goldGain ?? 0,
      );
    }

    return [];
  }

  /**
   * Computes downward connection arcs for the Pink voice in 4-voice single-song mode.
   */
  private computePinkConnections(): Array<ConnectionPath | null> {
    if (!this.isDualMode() && this.singleVoiceCount >= 4 && this.trackDuration) {
      return this.computeSingleDownwardConnections(
        (beat) => beat.pink,
        (beat) => beat.pinkGain ?? 0,
      );
    }
    return [];
  }

  /**
   * Computes downward quadratic Bezier jump arcs for a single-song canon branch
   * (`gold` or `pink`), skipping muted beats.
   */
  private computeSingleDownwardConnections(
    pickTarget: (beat: CanonizerBeat) => CanonizerBeat | undefined,
    pickGain: (beat: CanonizerBeat) => number,
  ): Array<ConnectionPath | null> {
    const { width, height, tileHeight, hPad, topPad, vPad } =
      this.layoutMetrics;
    const spanWidth = Math.max(1, width - hPad * 2);
    const maxDelta = this.computeMaxDelta(pickTarget) || 1;
    const sectionY = topPad + tileHeight - vPad;
    const startY = sectionY + OTHER_CURSOR_CENTER_OFFSET;
    const maxApexY = topPad + height - 10;
    const maxApexDrop = Math.max(12, maxApexY - startY);
    return this.beats.map((beat, i) => {
      const next = this.beats[i + 1];
      const target = pickTarget(beat);
      const nextTarget = next ? pickTarget(next) : undefined;
      if (
        !target ||
        !nextTarget ||
        pickGain(beat) === 0 ||
        pickGain(next) === 0
      ) {
        return null;
      }
      const delta = nextTarget.which - target.which;
      if (i === 0 || delta === 1) {
        return null;
      }
      const fromX = hPad + (spanWidth * target.start) / this.trackDuration;
      const toX = hPad + (spanWidth * nextTarget.start) / this.trackDuration;
      const cx = (toX - fromX) / 2 + fromX;
      const cy = computeDownwardArcControlY(
        delta,
        maxDelta,
        startY,
        maxApexDrop,
      );
      const samples = sampleQuadraticPath(
        fromX,
        startY,
        cx,
        cy,
        toX,
        startY,
        80,
      );
      const totalLength = samples.length
        ? samples[samples.length - 1].len
        : 0;
      return { fromX, toX, cx, cy, startY, samples, totalLength };
    });
  }

  private drawSectionBar(
    sections: CanonizerSections,
    duration: number,
    y: number,
    hPad: number,
    spanWidth: number,
  ) {
    if (!sections.length || !duration) {
      return;
    }
    this.baseCtx.save();
    for (let i = 0; i < sections.length; i += 1) {
      const section = sections[i];
      const sectionX = hPad + (spanWidth * section.start) / duration;
      const sectionWidth = (spanWidth * section.duration) / duration;
      this.baseCtx.fillStyle = sectionColor(i);
      this.baseCtx.fillRect(sectionX, y, sectionWidth, SECTION_HEIGHT);
    }
    this.baseCtx.restore();
  }

  private drawBase() {
    if (!this.visible) {
      return;
    }
    const {
      width,
      fullHeight,
      tileHeight,
      connectionHeight,
      mainSectionY,
      otherSectionY,
      otherBaseY,
      hPad,
      topPad,
      vPad,
    } = this.layoutMetrics;
    if (this.isThreeDActive && this.webgl3D) {
      if (!this.beats.length || !this.trackDuration) {
        this.webgl3D.clear();
        return;
      }
      // Keep baseCanvas idle during 180Hz WebGL 3D renders.
      drawAutocanonizerCustomBase(
        this.activeVizIndex,
        this.baseCtx,
        this.buildRenderState(),
      );
      return;
    }
    this.baseCtx.clearRect(0, 0, width, fullHeight);
    if (!this.beats.length || !this.trackDuration) {
      return;
    }
    if (this.activeVizIndex !== 0) {
      this.baseCtx.save();
      if (!this.isThreeDActive) {
        this.applyViewportTransform(this.baseCtx);
      }
      drawAutocanonizerCustomBase(
        this.activeVizIndex,
        this.baseCtx,
        this.buildRenderState(),
      );
      this.baseCtx.restore();
      return;
    }
    const transformed = this.hasViewportTransform;
    if (transformed) {
      this.baseCtx.save();
      this.applyViewportTransform(this.baseCtx);
    }
    const spanWidth = Math.max(1, width - hPad * 2);
    const isDual = this.isDualMode();
    this.drawConnections();
    this.baseCtx.save();
    for (let i = 0; i < this.layouts.length; i += 1) {
      const layout = this.layouts[i];
      const next = this.layouts[i + 1] ?? null;
      const override = this.tileColorOverrides.get(i);
      const fillColor = override ?? layout.color;
      const x = layout.x;
      const y = layout.y;
      const w = layout.width;
      const h = layout.height;
      const nextTop = next ? Math.min(next.y, y + h) : y;
      const topRightX = next ? Math.max(next.x, x + w) : x + w;
      this.baseCtx.fillStyle = fillColor;
      this.baseCtx.strokeStyle = fillColor;
      this.baseCtx.beginPath();
      this.baseCtx.moveTo(x, y);
      this.baseCtx.lineTo(topRightX, nextTop);
      this.baseCtx.lineTo(topRightX, y + h);
      this.baseCtx.lineTo(x, y + h);
      this.baseCtx.closePath();
      this.baseCtx.fill();
      this.baseCtx.stroke();
    }
    this.baseCtx.restore();

    if (isDual) {
      const sharedDuration = Math.max(this.trackDuration, this.otherDuration);
      this.drawSectionBar(
        this.sections,
        sharedDuration,
        mainSectionY,
        hPad,
        spanWidth,
      );
      this.baseCtx.save();
      this.baseCtx.strokeStyle = "rgba(255, 255, 255, 0.08)";
      this.baseCtx.beginPath();
      this.baseCtx.moveTo(hPad, mainSectionY + SECTION_HEIGHT);
      this.baseCtx.lineTo(width - hPad, mainSectionY + SECTION_HEIGHT);
      this.baseCtx.moveTo(hPad, otherSectionY);
      this.baseCtx.lineTo(width - hPad, otherSectionY);
      this.baseCtx.stroke();
      this.baseCtx.restore();

      this.drawSectionBar(
        this.otherSections,
        sharedDuration,
        otherSectionY,
        hPad,
        spanWidth,
      );

      // Draw Song 2's beat blocks hanging downward from its section strip.
      this.baseCtx.save();
      for (let i = 0; i < this.otherLayouts.length; i += 1) {
        const layout = this.otherLayouts[i];
        const next = this.otherLayouts[i + 1] ?? null;
        const override = this.otherTileColorOverrides.get(i);
        const fillColor = override ?? layout.color;
        const x = layout.x;
        const w = layout.width;
        const h = layout.height;
        const bottomY = otherBaseY + h;
        const nextBottom = next
          ? Math.max(next.y + next.height, otherBaseY)
          : bottomY;
        const topRightX = next ? Math.max(next.x, x + w) : x + w;
        this.baseCtx.fillStyle = fillColor;
        this.baseCtx.strokeStyle = fillColor;
        this.baseCtx.beginPath();
        this.baseCtx.moveTo(x, otherBaseY);
        this.baseCtx.lineTo(topRightX, otherBaseY);
        this.baseCtx.lineTo(topRightX, nextBottom);
        this.baseCtx.lineTo(x, bottomY);
        this.baseCtx.closePath();
        this.baseCtx.fill();
        this.baseCtx.stroke();
      }
      this.baseCtx.restore();
      if (transformed) {
        this.baseCtx.restore();
      }
      return;
    }

    this.drawSectionBar(
      this.sections,
      this.trackDuration,
      topPad + tileHeight - vPad,
      hPad,
      spanWidth,
    );
    if (connectionHeight > 0) {
      this.baseCtx.save();
      this.baseCtx.strokeStyle = "rgba(255, 255, 255, 0.08)";
      this.baseCtx.beginPath();
      this.baseCtx.moveTo(hPad, topPad + tileHeight - vPad + SECTION_HEIGHT);
      this.baseCtx.lineTo(
        width - hPad,
        topPad + tileHeight - vPad + SECTION_HEIGHT,
      );
      this.baseCtx.stroke();
      this.baseCtx.restore();
    }
    if (transformed) {
      this.baseCtx.restore();
    }
  }

  private drawConnections() {
    if (!this.layouts.length) {
      return;
    }
    this.baseCtx.save();
    this.baseCtx.lineWidth =
      this.dualVoiceCount === 8 ||
      (!this.isDualMode() && this.singleVoiceCount >= 5)
        ? 2
        : CONNECTION_LINE_WIDTH;
    for (let i = 0; i < this.beats.length - 1; i += 1) {
      const beat = this.beats[i];
      const path = this.connections[i];
      if (!beat?.other || !path) {
        continue;
      }
      this.baseCtx.strokeStyle = withAlpha(beat.other.color, 0.6);
      this.baseCtx.beginPath();
      this.baseCtx.moveTo(path.fromX, path.startY);
      this.baseCtx.quadraticCurveTo(path.cx, path.cy, path.toX, path.startY);
      this.baseCtx.stroke();
    }
    const isQuad = this.isDualMode() && this.quadMode;
    const isSingleMulti = !this.isDualMode() && this.singleVoiceCount >= 3;
    const isSingleQuad = !this.isDualMode() && this.singleVoiceCount >= 4;
    if (isQuad || isSingleMulti) {
      for (let i = 0; i < this.beats.length - 1; i += 1) {
        const beat = this.beats[i];
        const path = this.goldConnections[i];
        if (!beat?.gold || !path) {
          continue;
        }
        this.baseCtx.strokeStyle = isSingleMulti
          ? "rgba(255, 191, 79, 0.55)"
          : withAlpha(beat.gold.color, 0.6);
        this.baseCtx.beginPath();
        this.baseCtx.moveTo(path.fromX, path.startY);
        this.baseCtx.quadraticCurveTo(path.cx, path.cy, path.toX, path.startY);
        this.baseCtx.stroke();
      }
    }
    if (isSingleQuad) {
      for (let i = 0; i < this.beats.length - 1; i += 1) {
        const beat = this.beats[i];
        const path = this.pinkConnections[i];
        if (!beat?.pink || !path) {
          continue;
        }
        this.baseCtx.strokeStyle = "rgba(255, 79, 231, 0.55)";
        this.baseCtx.beginPath();
        this.baseCtx.moveTo(path.fromX, path.startY);
        this.baseCtx.quadraticCurveTo(path.cx, path.cy, path.toX, path.startY);
        this.baseCtx.stroke();
      }
    }
    if (
      (this.isDualMode() && this.dualVoiceCount === 8) ||
      (!this.isDualMode() && this.singleVoiceCount >= 5)
    ) {
      const isSingleMode = !this.isDualMode();
      for (const branch of this.octupleBranches) {
        if (isSingleMode && this.singleVoiceCount < branch.singleMinVoices) {
          continue;
        }
        this.baseCtx.strokeStyle = branch.arcRgba;
        for (let i = 0; i < this.beats.length - 1; i += 1) {
          const path = branch.connections[i];
          if (!path) {
            continue;
          }
          this.baseCtx.beginPath();
          this.baseCtx.moveTo(path.fromX, path.startY);
          this.baseCtx.quadraticCurveTo(path.cx, path.cy, path.toX, path.startY);
          this.baseCtx.stroke();
        }
      }
    }
    this.baseCtx.restore();
  }

  private drawOverlay() {
    if (!this.visible) {
      return;
    }
    const {
      width,
      fullHeight,
      tileHeight,
      mainSectionY,
      otherSectionY,
      topPad,
      vPad,
    } = this.layoutMetrics;
    this.overlayCtx.clearRect(0, 0, width, fullHeight);
    if (this.activeVizIndex !== 0) {
      if (!this.beats.length || !this.trackDuration) {
        return;
      }
      this.overlayCtx.save();
      if (!this.isThreeDActive) {
        this.applyViewportTransform(this.overlayCtx);
      }
      drawAutocanonizerCustomOverlay(
        this.activeVizIndex,
        this.overlayCtx,
        this.buildRenderState(),
      );
      this.overlayCtx.restore();
      return;
    }
    if (!this.layouts.length || this.currentIndex < 0) {
      return;
    }
    const current = this.layouts[this.currentIndex];
    const beat = this.beats[this.currentIndex];
    if (!current || !beat?.other) {
      return;
    }
    const transformed = this.hasViewportTransform;
    if (transformed) {
      this.overlayCtx.save();
      this.applyViewportTransform(this.overlayCtx);
    }
    const isDual = this.isDualMode();
    const isQuad = isDual && this.quadMode;
    const isSingleMulti = !isDual && this.singleVoiceCount >= 3;
    const isSingleQuad = !isDual && this.singleVoiceCount >= 4;
    const otherIndex = this.inFinishOut
      ? this.forcedOtherIndex
      : beat.otherGain > 0
        ? beat.other.which
        : null;
    const otherActive = otherIndex !== null;
    const otherLayout =
      otherIndex !== null
        ? (isDual && !isQuad ? this.otherLayouts : this.layouts)[otherIndex]
        : undefined;
    const cursorWidth = CURSOR_SIZE;
    const cursorHeight = CURSOR_SIZE;
    const sectionY = isDual ? mainSectionY : topPad + tileHeight - vPad;
    const otherCursorCenterY = isQuad
      ? mainSectionY + OTHER_CURSOR_CENTER_OFFSET
      : isDual
        ? otherSectionY + CURSOR_SIZE / 2
        : sectionY + OTHER_CURSOR_CENTER_OFFSET;
    this.overlayCtx.save();
    this.overlayCtx.fillStyle = "rgba(79, 143, 255, 0.65)";
    this.overlayCtx.fillRect(
      current.x,
      current.y,
      current.width,
      current.height,
    );
    if (otherLayout) {
      this.overlayCtx.fillStyle = "rgba(16, 223, 0, 0.5)";
      this.overlayCtx.fillRect(
        otherLayout.x,
        otherLayout.y,
        otherLayout.width,
        otherLayout.height,
      );
    }
    this.overlayCtx.fillStyle = AUTOCANONIZER_MAIN_COLOR;
    this.overlayCtx.fillRect(
      current.x - cursorWidth / 2,
      sectionY + 0,
      cursorWidth,
      cursorHeight,
    );

    const resolveAnimatedOrFollowCursor = (
      animCursor: { x: number; y: number } | null,
      lastCursor: { x: number; y: number } | null,
      endedAt: number | null,
      targetLayout: BeatLayout | undefined,
      centerY: number,
      forcedIndex: number | null,
    ): { cursor: { x: number; y: number } | null; nextLast: { x: number; y: number } | null } => {
      if (forcedIndex !== null && targetLayout) {
        const pos = { x: targetLayout.x, y: centerY };
        return { cursor: pos, nextLast: pos };
      }
      if (animCursor) {
        return { cursor: animCursor, nextLast: animCursor };
      }
      if (lastCursor) {
        if (endedAt !== null) {
          return { cursor: lastCursor, nextLast: lastCursor };
        }
        if (targetLayout) {
          const follow = { x: targetLayout.x, y: centerY };
          return { cursor: follow, nextLast: follow };
        }
        return { cursor: lastCursor, nextLast: lastCursor };
      }
      if (targetLayout) {
        const fallback = { x: targetLayout.x, y: centerY };
        return { cursor: fallback, nextLast: fallback };
      }
      return { cursor: null, nextLast: null };
    };

    const otherAnimCursor =
      this.inFinishOut || this.forcedOtherIndex !== null || !otherActive
        ? null
        : this.getAnimatedOtherCursor();
    const otherResolved = otherActive
      ? resolveAnimatedOrFollowCursor(
          otherAnimCursor,
          this.lastOtherCursor,
          this.otherAnimEndedAt,
          otherLayout,
          otherCursorCenterY,
          this.forcedOtherIndex,
        )
      : { cursor: null, nextLast: null };
    this.lastOtherCursor = otherResolved.nextLast;
    if (otherResolved.cursor) {
      this.overlayCtx.fillStyle = AUTOCANONIZER_OTHER_COLOR;
      this.drawCenteredCursor(
        otherResolved.cursor.x,
        otherResolved.cursor.y,
        cursorWidth,
        cursorHeight,
      );
    }

    if (isSingleMulti) {
      const goldIndex = this.inFinishOut
        ? this.forcedGoldIndex
        : beat.gold && (beat.goldGain ?? 0) > 0
          ? beat.gold.which
          : null;
      const goldActive = goldIndex !== null;
      const goldLayout =
        goldIndex !== null ? this.layouts[goldIndex] : undefined;
      if (goldLayout) {
        this.overlayCtx.fillStyle = "rgba(255, 191, 79, 0.45)";
        this.overlayCtx.fillRect(
          goldLayout.x,
          goldLayout.y,
          goldLayout.width,
          goldLayout.height,
        );
      }
      const goldCursorCenterY = sectionY + OTHER_CURSOR_CENTER_OFFSET;
      const goldAnimCursor =
        this.inFinishOut || !goldActive ? null : this.getAnimatedGoldCursor();
      const goldResolved = goldActive
        ? resolveAnimatedOrFollowCursor(
            goldAnimCursor,
            this.lastGoldCursor,
            this.goldAnimEndedAt,
            goldLayout,
            goldCursorCenterY,
            this.forcedGoldIndex,
          )
        : { cursor: null, nextLast: null };
      this.lastGoldCursor = goldResolved.nextLast;
      if (goldResolved.cursor) {
        this.overlayCtx.fillStyle = AUTOCANONIZER_GOLD_COLOR;
        this.drawCenteredCursor(
          goldResolved.cursor.x,
          goldResolved.cursor.y,
          cursorWidth,
          cursorHeight,
        );
      }

      if (isSingleQuad) {
        const pinkIndex = this.inFinishOut
          ? this.forcedPinkIndex
          : beat.pink && (beat.pinkGain ?? 0) > 0
            ? beat.pink.which
            : null;
        const pinkActive = pinkIndex !== null;
        const pinkLayout =
          pinkIndex !== null ? this.layouts[pinkIndex] : undefined;
        if (pinkLayout) {
          this.overlayCtx.fillStyle = "rgba(255, 79, 231, 0.45)";
          this.overlayCtx.fillRect(
            pinkLayout.x,
            pinkLayout.y,
            pinkLayout.width,
            pinkLayout.height,
          );
        }
        const pinkCursorCenterY = sectionY + OTHER_CURSOR_CENTER_OFFSET;
        const pinkAnimCursor =
          this.inFinishOut || !pinkActive ? null : this.getAnimatedPinkCursor();
        const pinkResolved = pinkActive
          ? resolveAnimatedOrFollowCursor(
              pinkAnimCursor,
              this.lastPinkCursor,
              this.pinkAnimEndedAt,
              pinkLayout,
              pinkCursorCenterY,
              this.forcedPinkIndex,
            )
          : { cursor: null, nextLast: null };
        this.lastPinkCursor = pinkResolved.nextLast;
        if (pinkResolved.cursor) {
          this.overlayCtx.fillStyle = AUTOCANONIZER_PINK_COLOR;
          this.drawCenteredCursor(
            pinkResolved.cursor.x,
            pinkResolved.cursor.y,
            cursorWidth,
            cursorHeight,
          );
        }
        if (this.singleVoiceCount >= 5) {
          const soloCursorCenterY = sectionY + OTHER_CURSOR_CENTER_OFFSET;
          for (const branch of this.octupleBranches) {
            if (this.singleVoiceCount < branch.singleMinVoices) {
              continue;
            }
            const target = branch.pickTarget(beat);
            const branchIndex = this.inFinishOut
              ? branch.forcedIndex
              : target && branch.pickGain(beat) > 0
                ? target.which
                : null;
            const branchActive = branchIndex !== null;
            const branchLayout =
              branchIndex !== null ? this.layouts[branchIndex] : undefined;
            if (branchLayout) {
              this.overlayCtx.fillStyle = branch.fillRgba;
              this.overlayCtx.fillRect(
                branchLayout.x,
                branchLayout.y,
                branchLayout.width,
                branchLayout.height,
              );
            }
            const animCursor =
              this.inFinishOut || !branchActive
                ? null
                : this.getAnimatedBranchCursor(branch);
            const resolved = branchActive
              ? resolveAnimatedOrFollowCursor(
                  animCursor,
                  branch.lastCursor,
                  branch.animEndedAt,
                  branchLayout,
                  soloCursorCenterY,
                  branch.forcedIndex,
                )
              : { cursor: null, nextLast: null };
            branch.lastCursor = resolved.nextLast;
            if (resolved.cursor) {
              this.overlayCtx.fillStyle = branch.color;
              this.drawCenteredCursor(
                resolved.cursor.x,
                resolved.cursor.y,
                cursorWidth,
                cursorHeight,
              );
            }
          }
        }
      }
    } else if (isQuad) {
      // Draw Song 2's Pink (synced) and Gold (branching) highlights & cursors.
      const pinkActive = (beat.pinkGain ?? 1) > 0;
      const goldActive = (beat.goldGain ?? 1) > 0;
      const pinkLayout =
        pinkActive && beat.pink ? this.otherLayouts[beat.pink.which] : undefined;
      const goldLayout =
        goldActive && beat.gold ? this.otherLayouts[beat.gold.which] : undefined;
      if (pinkLayout) {
        this.overlayCtx.fillStyle = "rgba(255, 79, 231, 0.6)";
        this.overlayCtx.fillRect(
          pinkLayout.x,
          pinkLayout.y,
          pinkLayout.width,
          pinkLayout.height,
        );
      }
      if (goldLayout) {
        this.overlayCtx.fillStyle = "rgba(255, 191, 79, 0.5)";
        this.overlayCtx.fillRect(
          goldLayout.x,
          goldLayout.y,
          goldLayout.width,
          goldLayout.height,
        );
      }
      const pinkCursorTopY = otherSectionY + SECTION_HEIGHT - cursorHeight;
      if (pinkLayout) {
        this.overlayCtx.fillStyle = AUTOCANONIZER_PINK_COLOR;
        this.overlayCtx.fillRect(
          pinkLayout.x - cursorWidth / 2,
          pinkCursorTopY,
          cursorWidth,
          cursorHeight,
        );
        // Connect Blue (Song 1 main) to Pink (Song 2 synced) across the channel.
        this.overlayCtx.strokeStyle = "rgba(255, 255, 255, 0.22)";
        this.overlayCtx.lineWidth = 1.5;
        this.overlayCtx.beginPath();
        this.overlayCtx.moveTo(current.x, sectionY + cursorHeight);
        this.overlayCtx.lineTo(pinkLayout.x, pinkCursorTopY);
        this.overlayCtx.stroke();
      }
      const goldCursorCenterY = otherSectionY + CURSOR_SIZE / 2;
      const goldAnimCursor = goldActive ? this.getAnimatedGoldCursor() : null;
      const goldResolved = goldActive
        ? resolveAnimatedOrFollowCursor(
            goldAnimCursor,
            this.lastGoldCursor,
            this.goldAnimEndedAt,
            goldLayout,
            goldCursorCenterY,
            null,
          )
        : { cursor: null, nextLast: null };
      this.lastGoldCursor = goldResolved.nextLast;
      if (goldResolved.cursor) {
        this.overlayCtx.fillStyle = AUTOCANONIZER_GOLD_COLOR;
        this.drawCenteredCursor(
          goldResolved.cursor.x,
          goldResolved.cursor.y,
          cursorWidth,
          cursorHeight,
        );
      }
      if (this.dualVoiceCount === 8) {
        for (const branch of this.octupleBranches) {
          const target = branch.pickTarget(beat);
          const active = Boolean(target) && branch.pickGain(beat) > 0;
          const targetLayouts =
            branch.lane === "main" ? this.layouts : this.otherLayouts;
          const targetLayout =
            active && target ? targetLayouts[target.which] : undefined;
          if (targetLayout) {
            this.overlayCtx.fillStyle = branch.fillRgba;
            this.overlayCtx.fillRect(
              targetLayout.x,
              targetLayout.y,
              targetLayout.width,
              targetLayout.height,
            );
          }
          const centerY =
            branch.lane === "main"
              ? mainSectionY + OTHER_CURSOR_CENTER_OFFSET
              : otherSectionY + CURSOR_SIZE / 2;
          const animCursor = active ? this.getAnimatedBranchCursor(branch) : null;
          const resolved = active
            ? resolveAnimatedOrFollowCursor(
                animCursor,
                branch.lastCursor,
                branch.animEndedAt,
                targetLayout,
                centerY,
                null,
              )
            : { cursor: null, nextLast: null };
          branch.lastCursor = resolved.nextLast;
          if (resolved.cursor) {
            this.overlayCtx.fillStyle = branch.color;
            this.drawCenteredCursor(
              resolved.cursor.x,
              resolved.cursor.y,
              cursorWidth,
              cursorHeight,
            );
          }
        }
      }
    } else if (isDual && otherResolved.cursor) {
      // Draw a faint vertical-band pairing connector between Song 1 and Song 2 cursors.
      this.overlayCtx.strokeStyle = "rgba(255, 255, 255, 0.28)";
      this.overlayCtx.lineWidth = 1.5;
      this.overlayCtx.beginPath();
      this.overlayCtx.moveTo(current.x, sectionY + cursorHeight);
      this.overlayCtx.lineTo(otherResolved.cursor.x, otherResolved.cursor.y);
      this.overlayCtx.stroke();
    }
    this.overlayCtx.restore();
    if (transformed) {
      this.overlayCtx.restore();
    }
  }

  private drawCenteredCursor(
    centerX: number,
    centerY: number,
    width: number,
    height: number,
  ) {
    this.overlayCtx.fillRect(
      centerX - width / 2,
      centerY - height / 2,
      width,
      height,
    );
  }

  private getAnimatedOtherCursor() {
    if (!this.otherAnim) {
      return null;
    }
    const now = performance.now();
    const elapsed = now - this.otherAnim.start;
    if (elapsed >= this.otherAnim.duration) {
      const endPath = this.otherAnim.path;
      this.lastOtherCursor = { x: endPath.toX, y: endPath.startY };
      this.otherAnim = null;
      this.otherAnimEndedAt = now;
      return null;
    }
    const t = elapsed / this.otherAnim.duration;
    const { path } = this.otherAnim;
    const progress = path.totalLength * t;
    const point = pointAtLength(path, progress);
    this.requestAnimation();
    return { x: point.x, y: point.y };
  }

  private getAnimatedGoldCursor() {
    if (!this.goldAnim) {
      return null;
    }
    const now = performance.now();
    const elapsed = now - this.goldAnim.start;
    if (elapsed >= this.goldAnim.duration) {
      const endPath = this.goldAnim.path;
      this.lastGoldCursor = { x: endPath.toX, y: endPath.startY };
      this.goldAnim = null;
      this.goldAnimEndedAt = now;
      return null;
    }
    const t = elapsed / this.goldAnim.duration;
    const { path } = this.goldAnim;
    const progress = path.totalLength * t;
    const point = pointAtLength(path, progress);
    this.requestAnimation();
    return { x: point.x, y: point.y };
  }

  private getAnimatedPinkCursor() {
    if (!this.pinkAnim) {
      return null;
    }
    const now = performance.now();
    const elapsed = now - this.pinkAnim.start;
    if (elapsed >= this.pinkAnim.duration) {
      const endPath = this.pinkAnim.path;
      this.lastPinkCursor = { x: endPath.toX, y: endPath.startY };
      this.pinkAnim = null;
      this.pinkAnimEndedAt = now;
      return null;
    }
    const t = elapsed / this.pinkAnim.duration;
    const { path } = this.pinkAnim;
    const progress = path.totalLength * t;
    const point = pointAtLength(path, progress);
    this.requestAnimation();
    return { x: point.x, y: point.y };
  }

  private getAnimatedBranchCursor(branch: OctupleBranchState) {
    if (!branch.anim) {
      return null;
    }
    const now = performance.now();
    const elapsed = now - branch.anim.start;
    if (elapsed >= branch.anim.duration) {
      const endPath = branch.anim.path;
      branch.lastCursor = { x: endPath.toX, y: endPath.startY };
      branch.anim = null;
      branch.animEndedAt = now;
      return null;
    }
    const t = elapsed / branch.anim.duration;
    const { path } = branch.anim;
    const progress = path.totalLength * t;
    const point = pointAtLength(path, progress);
    this.requestAnimation();
    return { x: point.x, y: point.y };
  }

  /**
   * Computes upward or downward Bezier jump arcs inside the shared middle channel
   * for an octuple 2-song branch (`violet`, `aqua`, `red`, or `lime`).
   */
  private computeDualBranchConnections(
    pickTarget: (beat: CanonizerBeat) => CanonizerBeat | undefined,
    pickGain: (beat: CanonizerBeat) => number,
    direction: "downward" | "upward",
  ): Array<ConnectionPath | null> {
    if (!this.isDualMode() || !this.otherDuration) {
      return [];
    }
    const { width, mainSectionY, otherSectionY, hPad } = this.layoutMetrics;
    const spanWidth = Math.max(1, width - hPad * 2);
    const sharedDuration = Math.max(this.trackDuration, this.otherDuration);
    const maxDelta = this.computeMaxDelta(pickTarget) || 1;
    const startY =
      direction === "downward"
        ? mainSectionY + OTHER_CURSOR_CENTER_OFFSET
        : otherSectionY + CURSOR_SIZE / 2;
    const maxApexSpan =
      direction === "downward"
        ? Math.max(12, otherSectionY - 6 - startY)
        : Math.max(12, startY - (mainSectionY + SECTION_HEIGHT + 6));
    return this.beats.map((beat, i) => {
      const next = this.beats[i + 1];
      const target = pickTarget(beat);
      const nextTarget = next ? pickTarget(next) : undefined;
      if (
        !target ||
        !nextTarget ||
        pickGain(beat) === 0 ||
        pickGain(next) === 0
      ) {
        return null;
      }
      const delta = nextTarget.which - target.which;
      if (i === 0 || delta === 1) {
        return null;
      }
      const fromX = hPad + (spanWidth * target.start) / sharedDuration;
      const toX = hPad + (spanWidth * nextTarget.start) / sharedDuration;
      const cx = (toX - fromX) / 2 + fromX;
      let cy: number;
      if (direction === "downward") {
        cy = computeDownwardArcControlY(delta, maxDelta, startY, maxApexSpan);
      } else {
        const apexRise = Math.max(
          Math.min(18, maxApexSpan),
          (Math.abs(delta) / maxDelta) * maxApexSpan,
        );
        cy = startY - apexRise * 2;
      }
      const samples = sampleQuadraticPath(
        fromX,
        startY,
        cx,
        cy,
        toX,
        startY,
        80,
      );
      const totalLength = samples.length
        ? samples[samples.length - 1].len
        : 0;
      return { fromX, toX, cx, cy, startY, samples, totalLength };
    });
  }

  private clearOctupleBranches(clearConnections: boolean) {
    for (const branch of this.octupleBranches) {
      if (clearConnections) {
        branch.connections = [];
      }
      branch.anim = null;
      branch.forcedIndex = null;
      branch.lastCursor = null;
      branch.animEndedAt = null;
    }
  }

  private requestAnimation() {
    if (this.rafId !== null) {
      return;
    }
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = null;
      this.drawOverlay();
    });
  }

  setCurrentIndex(index: number, animate: boolean) {
    this.cancelSubBeatSnap();
    const prevRawIndex = this.rawCurrentIndex;
    const prevSubStep = this.currentSubStep;
    this.rawCurrentIndex = index;
    this.currentSubStep = 0;
    this.subBeatAnchorMs = performance.now();
    const visualIndex = this.toVisualIndex(index, 0);
    // In expanded mode (2x/4x), jump arcs live on the last sub-beat of each real beat.
    const jumpSlotIndex =
      visualIndex >= 0
        ? Math.min(this.beats.length - 1, visualIndex + this.visualDensity - 1)
        : -1;
    const rawBeat = this.rawBeats[index];
    this.currentIndex = visualIndex;
    this.inFinishOut = false;
    this.forcedOtherIndex = null;
    this.forcedGoldIndex = null;
    this.forcedPinkIndex = null;
    this.otherAnim = null;
    this.goldAnim = null;
    this.pinkAnim = null;
    this.otherAnimEndedAt = null;
    this.goldAnimEndedAt = null;
    this.pinkAnimEndedAt = null;
    for (const branch of this.octupleBranches) {
      branch.anim = null;
      branch.forcedIndex = null;
      branch.animEndedAt = null;
    }
    const isDual = this.isDualMode();
    const isQuad = isDual && this.quadMode;
    const isOctuple = isDual && this.dualVoiceCount === 8;
    const isSingleMulti = !isDual && this.singleVoiceCount >= 3;
    const isSingleQuad = !isDual && this.singleVoiceCount >= 4;
    const isSingleExtended = !isDual && this.singleVoiceCount >= 5;
    if (animate && jumpSlotIndex >= 0) {
      const path = this.connections[jumpSlotIndex];
      if (path) {
        const beat = rawBeat ?? this.beats[jumpSlotIndex];
        const duration = Math.max(0, beat.other.duration * 0.75) * 1000;
        this.otherAnim = {
          path,
          start: performance.now(),
          duration,
        };
        this.requestAnimation();
      }
      if (isQuad || isSingleMulti) {
        const goldPath = this.goldConnections[jumpSlotIndex];
        if (goldPath) {
          const beat = rawBeat ?? this.beats[jumpSlotIndex];
          const goldDur = beat.gold?.duration ?? beat.other.duration;
          this.goldAnim = {
            path: goldPath,
            start: performance.now(),
            duration: Math.max(0, goldDur * 0.75) * 1000,
          };
          this.requestAnimation();
        }
      }
      if (isSingleQuad) {
        const pinkPath = this.pinkConnections[jumpSlotIndex];
        if (pinkPath) {
          const beat = rawBeat ?? this.beats[jumpSlotIndex];
          const pinkDur = beat.pink?.duration ?? beat.other.duration;
          this.pinkAnim = {
            path: pinkPath,
            start: performance.now(),
            duration: Math.max(0, pinkDur * 0.75) * 1000,
          };
          this.requestAnimation();
        }
      }
      if (isOctuple || isSingleExtended) {
        const beat = rawBeat ?? this.beats[jumpSlotIndex];
        for (const branch of this.octupleBranches) {
          if (isSingleExtended && this.singleVoiceCount < branch.singleMinVoices) {
            continue;
          }
          const branchPath = branch.connections[jumpSlotIndex];
          if (branchPath) {
            const targetDur =
              branch.pickTarget(beat)?.duration ?? beat.other.duration;
            branch.anim = {
              path: branchPath,
              start: performance.now(),
              duration: Math.max(0, targetDur * 0.75) * 1000,
            };
            this.requestAnimation();
          }
        }
      }
    }
    // When stepping sequentially with sub-beat snap enabled, fill any remaining
    // sub-tiles of the previous beat if the audio beat ticked before the last timer.
    const changedMain: number[] = [];
    const changedOther: number[] = [];
    if (
      this.subBeatSnap &&
      this.visualDensity > 1 &&
      prevRawIndex >= 0 &&
      index === prevRawIndex + 1 &&
      prevSubStep + 1 < this.visualDensity
    ) {
      const prevStart = this.toVisualIndex(prevRawIndex, prevSubStep + 1);
      const remaining = this.visualDensity - (prevSubStep + 1);
      if (prevStart >= 0 && remaining > 0) {
        this.recordVisualSlotsOverrides(
          prevStart,
          remaining,
          changedMain,
          changedOther,
        );
      }
    }
    if (visualIndex >= 0) {
      // With sub-beat snap off, paint all sub-tiles of the active beat together so
      // painted waveform bars advance in lockstep with the playhead cursors.
      const subCount =
        this.subBeatSnap && this.visualDensity > 1 ? 1 : this.visualDensity;
      this.recordVisualSlotsOverrides(
        visualIndex,
        subCount,
        changedMain,
        changedOther,
      );
    }
    this.drawIncrementalClassicTiles(changedMain, changedOther);
    this.drawOverlay();
    this.scheduleSubBeatSnap();
  }

  setOtherIndex(index: number) {
    const usesOtherLayouts = this.isDualMode() && !this.quadMode;
    const targetLayouts = usesOtherLayouts ? this.otherLayouts : this.layouts;
    if (!targetLayouts[index * this.visualDensity]) {
      return;
    }
    this.setFinishOutIndices(index, null, null);
  }

  /**
   * Updates the forced Green, Gold, Pink, and optional extra branch beat
   * indices while finishing out the track in single-song multi-voice mode.
   */
  setFinishOutIndices(
    otherIndex: number | null,
    goldIndex: number | null,
    pinkIndex: number | null = null,
    extraIndices?: Partial<Record<OctupleBranchKey, number | null>>,
  ) {
    this.cancelSubBeatSnap();
    const usesOtherLayouts = this.isDualMode() && !this.quadMode;
    const targetLayouts = usesOtherLayouts ? this.otherLayouts : this.layouts;
    const scaleIdx = (raw: number | null, len: number): number | null => {
      if (raw === null) {
        return null;
      }
      const scaled = raw * this.visualDensity;
      return scaled >= 0 && scaled < len ? scaled : null;
    };
    const validOther = scaleIdx(otherIndex, targetLayouts.length);
    const validGold = scaleIdx(goldIndex, this.layouts.length);
    const validPink = scaleIdx(pinkIndex, this.layouts.length);
    const validExtras = this.octupleBranches.map((branch) => {
      const idx = extraIndices?.[branch.key] ?? null;
      return scaleIdx(idx, this.layouts.length);
    });
    if (
      validOther === null &&
      validGold === null &&
      validPink === null &&
      validExtras.every((idx) => idx === null)
    ) {
      return;
    }
    this.inFinishOut = true;
    this.forcedOtherIndex = validOther;
    this.forcedGoldIndex = validGold;
    this.forcedPinkIndex = validPink;
    this.otherAnim = null;
    this.goldAnim = null;
    this.pinkAnim = null;
    this.otherAnimEndedAt = null;
    this.goldAnimEndedAt = null;
    this.pinkAnimEndedAt = null;
    this.octupleBranches.forEach((branch, idx) => {
      branch.forcedIndex = validExtras[idx];
      branch.anim = null;
      branch.animEndedAt = null;
    });
    const changedMain: number[] = [];
    const changedOther: number[] = [];
    const paintSpan = (
      startIndex: number | null,
      color: string,
      useOtherLane: boolean,
    ) => {
      if (startIndex === null) {
        return;
      }
      for (let s = 0; s < this.visualDensity; s += 1) {
        const slot = startIndex + s;
        if (useOtherLane) {
          if (this.setOtherTileOverride(slot, color)) {
            changedOther.push(slot);
          }
        } else if (this.setTileOverride(slot, color)) {
          changedMain.push(slot);
        }
      }
    };
    paintSpan(validOther, AUTOCANONIZER_OTHER_COLOR, usesOtherLayouts);
    paintSpan(validGold, AUTOCANONIZER_GOLD_COLOR, false);
    paintSpan(validPink, AUTOCANONIZER_PINK_COLOR, false);
    this.octupleBranches.forEach((branch, idx) => {
      paintSpan(validExtras[idx], branch.color, false);
    });
    this.drawIncrementalClassicTiles(changedMain, changedOther);
    this.drawOverlay();
  }

  /**
   * Remaps painted tile override indices when visual density changes mid-track
   * so already-played bars stay aligned with the expanded/contracted beat grid.
   */
  private remapTileColorOverrides(
    overrides: Map<number, string>,
    prevDensity: VisualDensity,
    nextDensity: VisualDensity,
    maxLength: number,
  ): void {
    if (overrides.size === 0 || prevDensity === nextDensity) {
      return;
    }
    const next = new Map<number, string>();
    if (nextDensity > prevDensity) {
      const ratio = nextDensity / prevDensity;
      for (const [oldIdx, color] of overrides.entries()) {
        const base = oldIdx * ratio;
        for (let s = 0; s < ratio; s += 1) {
          const idx = base + s;
          if (idx >= 0 && idx < maxLength) {
            next.set(idx, color);
          }
        }
      }
    } else {
      const ratio = prevDensity / nextDensity;
      for (const [oldIdx, color] of overrides.entries()) {
        const idx = Math.floor(oldIdx / ratio);
        if (idx >= 0 && idx < maxLength) {
          next.set(idx, color);
        }
      }
    }
    overrides.clear();
    for (const [idx, color] of next.entries()) {
      overrides.set(idx, color);
    }
  }

  /**
   * Records tile color overrides for `count` visual sub-slots starting at `startVisualIndex`
   * across all active voices and appends changed tile indices for incremental painting.
   */
  private recordVisualSlotsOverrides(
    startVisualIndex: number,
    count: number,
    changedMain: number[],
    changedOther: number[],
  ): void {
    const isDual = this.isDualMode();
    const isQuad = isDual && this.quadMode;
    const isOctuple = isDual && this.dualVoiceCount === 8;
    const isSingleMulti = !isDual && this.singleVoiceCount >= 3;
    const isSingleQuad = !isDual && this.singleVoiceCount >= 4;
    const isSingleExtended = !isDual && this.singleVoiceCount >= 5;

    const markMain = (idx: number, color: string) => {
      if (this.setTileOverride(idx, color)) {
        changedMain.push(idx);
      }
    };
    const markOther = (idx: number, color: string) => {
      if (this.setOtherTileOverride(idx, color)) {
        changedOther.push(idx);
      }
    };

    for (let s = 0; s < count; s += 1) {
      const slot = startVisualIndex + s;
      const beat = this.beats[slot];
      if (!beat) {
        break;
      }
      markMain(slot, AUTOCANONIZER_MAIN_COLOR);
      if (isQuad) {
        if (beat.other && beat.otherGain > 0) {
          markMain(beat.other.which, AUTOCANONIZER_OTHER_COLOR);
        }
        if (beat.pink && (beat.pinkGain ?? 1) > 0) {
          markOther(beat.pink.which, AUTOCANONIZER_PINK_COLOR);
        }
        if (beat.gold && (beat.goldGain ?? 1) > 0) {
          markOther(beat.gold.which, AUTOCANONIZER_GOLD_COLOR);
        }
        if (isOctuple) {
          for (const branch of this.octupleBranches) {
            const target = branch.pickTarget(beat);
            if (target && branch.pickGain(beat) > 0) {
              if (branch.lane === "main") {
                markMain(target.which, branch.color);
              } else {
                markOther(target.which, branch.color);
              }
            }
          }
        }
      } else if (beat.other) {
        if (isDual) {
          if (beat.otherGain > 0) {
            markOther(beat.other.which, AUTOCANONIZER_OTHER_COLOR);
          }
        } else {
          if (beat.otherGain > 0) {
            markMain(beat.other.which, AUTOCANONIZER_OTHER_COLOR);
          }
          if (isSingleMulti && beat.gold && (beat.goldGain ?? 0) > 0) {
            markMain(beat.gold.which, AUTOCANONIZER_GOLD_COLOR);
          }
          if (isSingleQuad && beat.pink && (beat.pinkGain ?? 0) > 0) {
            markMain(beat.pink.which, AUTOCANONIZER_PINK_COLOR);
          }
          if (isSingleExtended) {
            for (const branch of this.octupleBranches) {
              if (this.singleVoiceCount < branch.singleMinVoices) {
                continue;
              }
              const target = branch.pickTarget(beat);
              if (target && branch.pickGain(beat) > 0) {
                markMain(target.which, branch.color);
              }
            }
          }
        }
      }
    }
  }

  /**
   * Incrementally paints only the newly overridden Classic waveform tiles onto
   * `baseCanvas` so high-density (8x/16x) sub-beat updates stay O(1) per tick.
   */
  private drawIncrementalClassicTiles(
    mainIndices: readonly number[],
    otherIndices: readonly number[],
  ): void {
    if (
      !this.visible ||
      this.activeVizIndex !== 0 ||
      (mainIndices.length === 0 && otherIndices.length === 0)
    ) {
      return;
    }
    const transformed = this.hasViewportTransform;
    if (transformed) {
      this.baseCtx.save();
      this.applyViewportTransform(this.baseCtx);
    }
    if (mainIndices.length > 0) {
      this.baseCtx.save();
      for (const i of mainIndices) {
        const layout = this.layouts[i];
        if (!layout) {
          continue;
        }
        const next = this.layouts[i + 1] ?? null;
        const fillColor = this.tileColorOverrides.get(i) ?? layout.color;
        const x = layout.x;
        const y = layout.y;
        const w = layout.width;
        const h = layout.height;
        const nextTop = next ? Math.min(next.y, y + h) : y;
        const topRightX = next ? Math.max(next.x, x + w) : x + w;
        this.baseCtx.fillStyle = fillColor;
        this.baseCtx.strokeStyle = fillColor;
        this.baseCtx.beginPath();
        this.baseCtx.moveTo(x, y);
        this.baseCtx.lineTo(topRightX, nextTop);
        this.baseCtx.lineTo(topRightX, y + h);
        this.baseCtx.lineTo(x, y + h);
        this.baseCtx.closePath();
        this.baseCtx.fill();
        this.baseCtx.stroke();
      }
      this.baseCtx.restore();
    }
    if (otherIndices.length > 0 && this.isDualMode()) {
      const { otherBaseY } = this.layoutMetrics;
      this.baseCtx.save();
      for (const i of otherIndices) {
        const layout = this.otherLayouts[i];
        if (!layout) {
          continue;
        }
        const next = this.otherLayouts[i + 1] ?? null;
        const fillColor = this.otherTileColorOverrides.get(i) ?? layout.color;
        const x = layout.x;
        const w = layout.width;
        const h = layout.height;
        const bottomY = otherBaseY + h;
        const nextBottom = next
          ? Math.max(next.y + next.height, otherBaseY)
          : bottomY;
        const topRightX = next ? Math.max(next.x, x + w) : x + w;
        this.baseCtx.fillStyle = fillColor;
        this.baseCtx.strokeStyle = fillColor;
        this.baseCtx.beginPath();
        this.baseCtx.moveTo(x, otherBaseY);
        this.baseCtx.lineTo(topRightX, otherBaseY);
        this.baseCtx.lineTo(topRightX, nextBottom);
        this.baseCtx.lineTo(x, bottomY);
        this.baseCtx.closePath();
        this.baseCtx.fill();
        this.baseCtx.stroke();
      }
      this.baseCtx.restore();
    }
    if (transformed) {
      this.baseCtx.restore();
    }
  }

  /**
   * Paints `count` visual sub-slots starting at `startVisualIndex` and updates
   * only the changed Classic tiles on `baseCanvas`.
   */
  private paintVisualSlots(startVisualIndex: number, count: number): void {
    const changedMain: number[] = [];
    const changedOther: number[] = [];
    this.recordVisualSlotsOverrides(
      startVisualIndex,
      count,
      changedMain,
      changedOther,
    );
    this.drawIncrementalClassicTiles(changedMain, changedOther);
  }

  private setTileOverride(index: number, color: string): boolean {
    if (!this.layouts[index]) {
      return false;
    }
    if (this.tileColorOverrides.get(index) === color) {
      return false;
    }
    this.tileColorOverrides.set(index, color);
    return true;
  }

  private setOtherTileOverride(index: number, color: string): boolean {
    if (!this.otherLayouts[index]) {
      return false;
    }
    if (this.otherTileColorOverrides.get(index) === color) {
      return false;
    }
    this.otherTileColorOverrides.set(index, color);
    return true;
  }

  private get hasViewportTransform(): boolean {
    if (this.isThreeDActive) {
      const def = getDefaultCamera3D("manifold");
      const tgt = this.camera3D.target;
      return (
        Math.abs(this.camera3D.yaw - def.yaw) > 1e-3 ||
        Math.abs(this.camera3D.pitch - def.pitch) > 1e-3 ||
        Math.abs(this.camera3D.zoom - def.zoom) > 1e-3 ||
        (tgt !== undefined &&
          (Math.abs(tgt.x) > 1e-3 ||
            Math.abs(tgt.y) > 1e-3 ||
            Math.abs(tgt.z) > 1e-3))
      );
    }
    return (
      Math.abs(this.viewZoom - 1) > 1e-3 ||
      Math.abs(this.viewPanX) > 0.5 ||
      Math.abs(this.viewPanY) > 0.5
    );
  }

  private applyViewportTransform(ctx: CanvasRenderingContext2D): void {
    if (
      !this.isThreeDActive &&
      this.hasViewportTransform &&
      typeof ctx.translate === "function" &&
      typeof ctx.scale === "function"
    ) {
      ctx.translate(this.viewPanX, this.viewPanY);
      ctx.scale(this.viewZoom, this.viewZoom);
    }
  }

  private screenToWorld(sx: number, sy: number): { x: number; y: number } {
    if (this.isThreeDActive || !this.hasViewportTransform) {
      return { x: sx, y: sy };
    }
    return {
      x: (sx - this.viewPanX) / this.viewZoom,
      y: (sy - this.viewPanY) / this.viewZoom,
    };
  }

  private screenPointerPosition(event: {
    clientX: number;
    clientY: number;
  }): { x: number; y: number } {
    const rect = this.overlayCanvas.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  }

  private syncViewportDirty(): void {
    const next = this.hasViewportTransform;
    if (next !== this.viewportDirty) {
      this.viewportDirty = next;
      this.onViewportChange?.(next);
    }
  }

  /**
   * Builds the ordered list of active voice descriptors for the current single-song
   * (2–8 voices) or dual-song mix (2, 4, or 8 voices) configuration.
   */
  private buildActiveVoices(): AutocanonizerVoiceDescriptor[] {
    const isDual = this.isDualMode();
    const isQuad = isDual && this.quadMode;
    const isOctuple = isDual && this.dualVoiceCount === 8;
    const currentBeat =
      this.currentIndex >= 0 ? this.beats[this.currentIndex] : undefined;
    const voices: AutocanonizerVoiceDescriptor[] = [];

    const mainActiveIndex =
      this.currentIndex >= 0 && !this.inFinishOut ? this.currentIndex : null;

    const branchByKey = (key: OctupleBranchKey) =>
      this.octupleBranches.find((b) => b.key === key);

    const resolveActiveBranchIndex = (
      branch: OctupleBranchState | undefined,
    ): number | null => {
      if (!branch || this.currentIndex < 0) {
        return null;
      }
      if (this.inFinishOut) {
        return branch.forcedIndex;
      }
      if (!currentBeat) {
        return null;
      }
      const target = branch.pickTarget(currentBeat);
      return target && branch.pickGain(currentBeat) > 0 ? target.which : null;
    };

    if (isDual) {
      // Song 1 voices (Blue + optional Green, Violet, Aqua).
      voices.push({
        key: "main",
        label: isQuad ? "S1 · Blue" : "Song 1 · Blue",
        shortLabel: "S1 Blue",
        color: AUTOCANONIZER_MAIN_COLOR,
        sourceIndex: 0,
        sourceBeats: this.beats,
        sourceDuration: this.trackDuration,
        sourceSections: this.sections,
        isMain: true,
        targetAt: (i) => this.beats[i] ?? null,
        activeBeatIndex: mainActiveIndex,
      });

      const otherActiveIdx =
        this.currentIndex < 0
          ? null
          : this.inFinishOut
            ? this.forcedOtherIndex
            : currentBeat?.other && currentBeat.otherGain > 0
              ? currentBeat.other.which
              : null;

      if (!isQuad) {
        // 2-voice dual mode: Green plays Song 2.
        voices.push({
          key: "other",
          label: "Song 2 · Green",
          shortLabel: "S2 Green",
          color: AUTOCANONIZER_OTHER_COLOR,
          sourceIndex: 1,
          sourceBeats: this.otherBeats,
          sourceDuration: this.otherDuration,
          sourceSections: this.otherSections,
          isMain: false,
          targetAt: (i) => {
            const b = this.beats[i];
            return b?.other && b.otherGain > 0 ? b.other : null;
          },
          activeBeatIndex: otherActiveIdx,
        });
        return voices;
      }

      // 4-voice or 8-voice dual mode: Song 1's Green branch.
      voices.push({
        key: "other",
        label: "S1 · Green",
        shortLabel: "S1 Green",
        color: AUTOCANONIZER_OTHER_COLOR,
        sourceIndex: 0,
        sourceBeats: this.beats,
        sourceDuration: this.trackDuration,
        sourceSections: this.sections,
        isMain: false,
        targetAt: (i) => {
          const b = this.beats[i];
          return b?.other && b.otherGain > 0 ? b.other : null;
        },
        activeBeatIndex: otherActiveIdx,
      });

      if (isOctuple) {
        const violetBranch = branchByKey("violet");
        const aquaBranch = branchByKey("aqua");
        voices.push({
          key: "violet",
          label: "S1 · Violet",
          shortLabel: "S1 Vio",
          color: AUTOCANONIZER_VIOLET_COLOR,
          sourceIndex: 0,
          sourceBeats: this.beats,
          sourceDuration: this.trackDuration,
          sourceSections: this.sections,
          isMain: false,
          targetAt: (i) => {
            const b = this.beats[i];
            return b?.violet && (b.violetGain ?? 0) > 0 ? b.violet : null;
          },
          activeBeatIndex: resolveActiveBranchIndex(violetBranch),
        });
        voices.push({
          key: "aqua",
          label: "S1 · Aqua",
          shortLabel: "S1 Aqua",
          color: AUTOCANONIZER_AQUA_COLOR,
          sourceIndex: 0,
          sourceBeats: this.beats,
          sourceDuration: this.trackDuration,
          sourceSections: this.sections,
          isMain: false,
          targetAt: (i) => {
            const b = this.beats[i];
            return b?.aqua && (b.aquaGain ?? 0) > 0 ? b.aqua : null;
          },
          activeBeatIndex: resolveActiveBranchIndex(aquaBranch),
        });
      }

      // Song 2 voices: Pink (synced) + Gold (+ Red, Lime in 8-voice mode).
      const pinkActiveIdx =
        this.currentIndex < 0 || this.inFinishOut
          ? null
          : currentBeat?.pink && (currentBeat.pinkGain ?? 1) > 0
            ? currentBeat.pink.which
            : null;
      const goldActiveIdx =
        this.currentIndex < 0 || this.inFinishOut
          ? null
          : currentBeat?.gold && (currentBeat.goldGain ?? 1) > 0
            ? currentBeat.gold.which
            : null;

      voices.push({
        key: "pink",
        label: "S2 · Pink",
        shortLabel: "S2 Pink",
        color: AUTOCANONIZER_PINK_COLOR,
        sourceIndex: 1,
        sourceBeats: this.otherBeats,
        sourceDuration: this.otherDuration,
        sourceSections: this.otherSections,
        isMain: false,
        targetAt: (i) => {
          const b = this.beats[i];
          return b?.pink && (b.pinkGain ?? 1) > 0 ? b.pink : null;
        },
        activeBeatIndex: pinkActiveIdx,
      });
      voices.push({
        key: "gold",
        label: "S2 · Gold",
        shortLabel: "S2 Gold",
        color: AUTOCANONIZER_GOLD_COLOR,
        sourceIndex: 1,
        sourceBeats: this.otherBeats,
        sourceDuration: this.otherDuration,
        sourceSections: this.otherSections,
        isMain: false,
        targetAt: (i) => {
          const b = this.beats[i];
          return b?.gold && (b.goldGain ?? 1) > 0 ? b.gold : null;
        },
        activeBeatIndex: goldActiveIdx,
      });

      if (isOctuple) {
        const redBranch = branchByKey("red");
        const limeBranch = branchByKey("lime");
        voices.push({
          key: "red",
          label: "S2 · Red",
          shortLabel: "S2 Red",
          color: AUTOCANONIZER_RED_COLOR,
          sourceIndex: 1,
          sourceBeats: this.otherBeats,
          sourceDuration: this.otherDuration,
          sourceSections: this.otherSections,
          isMain: false,
          targetAt: (i) => {
            const b = this.beats[i];
            return b?.red && (b.redGain ?? 0) > 0 ? b.red : null;
          },
          activeBeatIndex: resolveActiveBranchIndex(redBranch),
        });
        voices.push({
          key: "lime",
          label: "S2 · Lime",
          shortLabel: "S2 Lime",
          color: AUTOCANONIZER_LIME_COLOR,
          sourceIndex: 1,
          sourceBeats: this.otherBeats,
          sourceDuration: this.otherDuration,
          sourceSections: this.otherSections,
          isMain: false,
          targetAt: (i) => {
            const b = this.beats[i];
            return b?.lime && (b.limeGain ?? 0) > 0 ? b.lime : null;
          },
          activeBeatIndex: resolveActiveBranchIndex(limeBranch),
        });
      }
      return voices;
    }

    // Single-song mode (2..8 voices).
    voices.push({
      key: "main",
      label: "Blue",
      shortLabel: "Blue",
      color: AUTOCANONIZER_MAIN_COLOR,
      sourceIndex: 0,
      sourceBeats: this.beats,
      sourceDuration: this.trackDuration,
      sourceSections: this.sections,
      isMain: true,
      targetAt: (i) => this.beats[i] ?? null,
      activeBeatIndex: mainActiveIndex,
    });

    const otherActiveIdx =
      this.currentIndex < 0
        ? null
        : this.inFinishOut
          ? this.forcedOtherIndex
          : currentBeat?.other && currentBeat.otherGain > 0
            ? currentBeat.other.which
            : null;
    voices.push({
      key: "other",
      label: "Green",
      shortLabel: "Green",
      color: AUTOCANONIZER_OTHER_COLOR,
      sourceIndex: 0,
      sourceBeats: this.beats,
      sourceDuration: this.trackDuration,
      sourceSections: this.sections,
      isMain: false,
      targetAt: (i) => {
        const b = this.beats[i];
        return b?.other && b.otherGain > 0 ? b.other : null;
      },
      activeBeatIndex: otherActiveIdx,
    });

    if (this.singleVoiceCount >= 3) {
      const goldActiveIdx =
        this.currentIndex < 0
          ? null
          : this.inFinishOut
            ? this.forcedGoldIndex
            : currentBeat?.gold && (currentBeat.goldGain ?? 0) > 0
              ? currentBeat.gold.which
              : null;
      voices.push({
        key: "gold",
        label: "Gold",
        shortLabel: "Gold",
        color: AUTOCANONIZER_GOLD_COLOR,
        sourceIndex: 0,
        sourceBeats: this.beats,
        sourceDuration: this.trackDuration,
        sourceSections: this.sections,
        isMain: false,
        targetAt: (i) => {
          const b = this.beats[i];
          return b?.gold && (b.goldGain ?? 0) > 0 ? b.gold : null;
        },
        activeBeatIndex: goldActiveIdx,
      });
    }

    if (this.singleVoiceCount >= 4) {
      const pinkActiveIdx =
        this.currentIndex < 0
          ? null
          : this.inFinishOut
            ? this.forcedPinkIndex
            : currentBeat?.pink && (currentBeat.pinkGain ?? 0) > 0
              ? currentBeat.pink.which
              : null;
      voices.push({
        key: "pink",
        label: "Pink",
        shortLabel: "Pink",
        color: AUTOCANONIZER_PINK_COLOR,
        sourceIndex: 0,
        sourceBeats: this.beats,
        sourceDuration: this.trackDuration,
        sourceSections: this.sections,
        isMain: false,
        targetAt: (i) => {
          const b = this.beats[i];
          return b?.pink && (b.pinkGain ?? 0) > 0 ? b.pink : null;
        },
        activeBeatIndex: pinkActiveIdx,
      });
    }

    const singleExtraOrder: ReadonlyArray<{
      key: OctupleBranchKey;
      minVoices: 5 | 6 | 7 | 8;
      label: string;
      shortLabel: string;
      color: string;
    }> = [
      {
        key: "violet",
        minVoices: 5,
        label: "Violet",
        shortLabel: "Violet",
        color: AUTOCANONIZER_VIOLET_COLOR,
      },
      {
        key: "red",
        minVoices: 6,
        label: "Red",
        shortLabel: "Red",
        color: AUTOCANONIZER_RED_COLOR,
      },
      {
        key: "lime",
        minVoices: 7,
        label: "Lime",
        shortLabel: "Lime",
        color: AUTOCANONIZER_LIME_COLOR,
      },
      {
        key: "aqua",
        minVoices: 8,
        label: "Aqua",
        shortLabel: "Aqua",
        color: AUTOCANONIZER_AQUA_COLOR,
      },
    ];

    for (const spec of singleExtraOrder) {
      if (this.singleVoiceCount < spec.minVoices) {
        continue;
      }
      const branch = branchByKey(spec.key);
      voices.push({
        key: spec.key,
        label: spec.label,
        shortLabel: spec.shortLabel,
        color: spec.color,
        sourceIndex: 0,
        sourceBeats: this.beats,
        sourceDuration: this.trackDuration,
        sourceSections: this.sections,
        isMain: false,
        targetAt: (i) => {
          const b = this.beats[i];
          if (!b || !branch) return null;
          const target = branch.pickTarget(b);
          return target && branch.pickGain(b) > 0 ? target : null;
        },
        activeBeatIndex: resolveActiveBranchIndex(branch),
      });
    }

    return voices;
  }

  private buildRenderState(): AutocanonizerRenderState {
    const voices = this.buildActiveVoices().map((voice) => ({
      ...voice,
      pan: this.voicePans[voice.key] ?? 0,
      gain: this.voiceGains[voice.key] ?? 1,
    }));
    return {
      beats: this.beats,
      sections: this.sections,
      trackDuration: this.trackDuration,
      otherBeats: this.otherBeats,
      otherSections: this.otherSections,
      otherDuration: this.otherDuration,
      isDual: this.isDualMode(),
      quadMode: this.quadMode,
      dualVoiceCount: this.dualVoiceCount,
      singleVoiceCount: this.singleVoiceCount,
      voices,
      currentIndex: this.currentIndex,
      inFinishOut: this.inFinishOut,
      width: this.layoutMetrics.width,
      height: this.layoutMetrics.fullHeight,
      visualDensity: this.visualDensity,
      visualEffectMode: this.visualEffectMode,
      useSquareBeats: this.useSquareBeats,
      camera3D: this.effectiveCamera3D,
      webgl3D: this.isThreeDActive ? this.webgl3D : null,
      mainAudioBuffer: this.mainAudioBuffer,
      otherAudioBuffer: this.otherAudioBuffer,
      rawMainBeats: this.rawBeats,
      meterGrid: this.meterGrid,
      liveVoiceTimes: this.isWaveformActive
        ? (this.liveTimeProvider?.() ?? null)
        : null,
    };
  }

  private readonly handleWheel = (event: WheelEvent) => {
    if (!this.visible || !this.beats.length) {
      return;
    }
    if (this.isThreeDActive) {
      event.preventDefault();
      const clampedDelta = Math.max(-120, Math.min(120, event.deltaY));
      const factor = Math.exp(-clampedDelta * 0.0018);
      this.camera3D.zoom = Math.max(
        0.45,
        Math.min(4.0, this.camera3D.zoom * factor),
      );
      this.syncViewportDirty();
      this.scheduleCamera3DRedraw();
      return;
    }
    if (this.lock2DViewport) {
      return;
    }
    event.preventDefault();
    const clampedDelta = Math.max(-120, Math.min(120, event.deltaY));
    const factor = Math.exp(-clampedDelta * 0.0018);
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
    this.drawOverlay();
    this.syncViewportDirty();
  };

  private readonly handlePointerDown = (event: PointerEvent) => {
    if (!this.visible || !this.beats.length || this.panDrag) {
      return;
    }
    if (!this.isThreeDActive && this.lock2DViewport) {
      return;
    }
    if (event.button !== undefined && event.button !== 0) {
      return;
    }
    // Use raw client coordinates during 3D orbit so 180Hz dragging avoids layout reflows.
    const pos = this.isThreeDActive
      ? { x: event.clientX, y: event.clientY }
      : this.screenPointerPosition(event);
    this.panDrag = {
      pointerId: event.pointerId,
      startX: pos.x,
      startY: pos.y,
      lastX: pos.x,
      lastY: pos.y,
      moved: false,
    };
  };

  private readonly handlePointerMove = (event: PointerEvent) => {
    if (
      !this.visible ||
      (!this.isThreeDActive && this.lock2DViewport) ||
      !this.panDrag ||
      event.pointerId !== this.panDrag.pointerId
    ) {
      return;
    }
    const pos = this.isThreeDActive
      ? { x: event.clientX, y: event.clientY }
      : this.screenPointerPosition(event);
    const dx = pos.x - this.panDrag.lastX;
    const dy = pos.y - this.panDrag.lastY;
    this.panDrag.lastX = pos.x;
    this.panDrag.lastY = pos.y;
    if (
      !this.panDrag.moved &&
      Math.hypot(pos.x - this.panDrag.startX, pos.y - this.panDrag.startY) >=
        DRAG_PAN_THRESHOLD_PX
    ) {
      this.panDrag.moved = true;
      this.overlayCanvas.style.cursor = "grabbing";
      if (typeof this.overlayCanvas.setPointerCapture === "function") {
        try {
          this.overlayCanvas.setPointerCapture(event.pointerId);
        } catch {
          // Pointer capture is best effort.
        }
      }
    }
    if (this.panDrag.moved) {
      if (this.isThreeDActive) {
        this.camera3D.yaw += dx * 0.0085;
        this.camera3D.pitch = Math.max(
          -1.32,
          Math.min(1.32, this.camera3D.pitch + dy * 0.007),
        );
        this.syncViewportDirty();
        this.scheduleCamera3DRedraw();
      } else {
        this.viewPanX += dx;
        this.viewPanY += dy;
        this.drawBase();
        this.drawOverlay();
        this.syncViewportDirty();
      }
    }
  };

  private readonly handlePointerUp = (event: PointerEvent) => {
    if (!this.panDrag || event.pointerId !== this.panDrag.pointerId) {
      return;
    }
    if (this.panDrag.moved) {
      this.suppressNextClick = true;
      this.overlayCanvas.style.cursor = "";
      if (typeof this.overlayCanvas.releasePointerCapture === "function") {
        try {
          this.overlayCanvas.releasePointerCapture(event.pointerId);
        } catch {
          // Ignore release failures when capture was not held.
        }
      }
    }
    this.panDrag = null;
  };

  private readonly handlePointerCancel = (event: PointerEvent) => {
    if (this.panDrag && event.pointerId === this.panDrag.pointerId) {
      this.panDrag = null;
      this.overlayCanvas.style.cursor = "";
    }
  };

  private readonly handlePointerLeave = () => {
    if (!this.panDrag?.moved) {
      this.overlayCanvas.style.cursor = "";
    }
  };

  private readonly handleClick = (event: MouseEvent) => {
    if (this.suppressNextClick) {
      this.suppressNextClick = false;
      return;
    }
    if (!this.visible || !this.onSelect || !this.beats.length) {
      return;
    }
    const screen = this.screenPointerPosition(event);
    const { x, y } = this.screenToWorld(screen.x, screen.y);
    if (this.activeVizIndex !== 0) {
      const hitIndex = hitTestAutocanonizerCustomViz(
        this.activeVizIndex,
        x,
        y,
        this.buildRenderState(),
      );
      if (hitIndex !== null) {
        this.onSelect(this.toRawIndex(hitIndex));
      }
      return;
    }
    if (!this.layouts.length) {
      return;
    }
    for (let i = 0; i < this.layouts.length; i += 1) {
      const layout = this.layouts[i];
      if (
        x >= layout.x &&
        x <= layout.x + layout.width &&
        y >= layout.y &&
        y <= layout.y + layout.height
      ) {
        this.onSelect(this.toRawIndex(i));
        return;
      }
    }
    if (!this.isDualMode()) {
      return;
    }
    // Clicking a beat on Song 2's upside-down lane jumps Song 1 to the beat
    // paired closest to that Song 2 beat.
    for (let j = 0; j < this.otherLayouts.length; j += 1) {
      const layout = this.otherLayouts[j];
      if (
        x >= layout.x &&
        x <= layout.x + layout.width &&
        y >= layout.y &&
        y <= layout.y + layout.height
      ) {
        let bestMainIndex = 0;
        let bestDist = Number.POSITIVE_INFINITY;
        for (let i = 0; i < this.beats.length; i += 1) {
          const beat = this.beats[i];
          const pairedWhich = this.quadMode
            ? (beat?.pink?.which ?? beat?.gold?.which)
            : beat?.other?.which;
          if (pairedWhich === undefined) {
            continue;
          }
          const dist = Math.abs(pairedWhich - j);
          if (dist < bestDist) {
            bestDist = dist;
            bestMainIndex = i;
            if (dist === 0) {
              break;
            }
          }
        }
        this.onSelect(this.toRawIndex(bestMainIndex));
        return;
      }
    }
  };
}

/**
 * Computes the quadratic Bezier control-point Y for a downward arc whose true
 * apex (`0.5 * (startY + cy)`) reaches up to `startY + maxApexDrop`.
 */
function computeDownwardArcControlY(
  delta: number,
  maxDelta: number,
  startY: number,
  maxApexDrop: number,
): number {
  const apexDrop = Math.max(
    Math.min(18, maxApexDrop),
    (Math.abs(delta) / maxDelta) * maxApexDrop,
  );
  return startY + apexDrop * 2;
}

function withAlpha(color: string, alpha: number) {
  if (color.startsWith("rgb(")) {
    return color.replace("rgb(", "rgba(").replace(")", `, ${alpha})`);
  }
  return color;
}

function sectionColor(index: number) {
  const hue = (index * 47) % 360;
  return `hsl(${hue}, 80%, 55%)`;
}

function quadraticPoint(p0: number, p1: number, p2: number, t: number) {
  const mt = 1 - t;
  return mt * mt * p0 + 2 * mt * t * p1 + t * t * p2;
}

function sampleQuadraticPath(
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
  steps: number,
) {
  const samples: Array<{ x: number; y: number; len: number }> = [];
  let prevX = x0;
  let prevY = y0;
  let total = 0;
  samples.push({ x: x0, y: y0, len: 0 });
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const x = quadraticPoint(x0, cx, x1, t);
    const y = quadraticPoint(y0, cy, y1, t);
    const dx = x - prevX;
    const dy = y - prevY;
    total += Math.hypot(dx, dy);
    samples.push({ x, y, len: total });
    prevX = x;
    prevY = y;
  }
  return samples;
}

function pointAtLength(path: ConnectionPath, length: number) {
  if (!path.samples.length) {
    return { x: path.fromX, y: path.startY };
  }
  const clamped = Math.max(0, Math.min(length, path.totalLength));
  const samples = path.samples;
  let idx = 0;
  while (idx < samples.length && samples[idx].len < clamped) {
    idx += 1;
  }
  if (idx === 0) {
    return { x: samples[0].x, y: samples[0].y };
  }
  const prev = samples[idx - 1];
  const cur = samples[Math.min(idx, samples.length - 1)];
  const span = cur.len - prev.len;
  const t = span === 0 ? 0 : (clamped - prev.len) / span;
  const x = prev.x + (cur.x - prev.x) * t;
  const y = prev.y + (cur.y - prev.y) * t;
  return { x, y };
}
