import {
  DEFAULT_SONG_SYNC_VISUALIZATION_INDEX,
  SONG_SYNC_VISUALIZATION_LABELS,
} from "../constants/visualization";
import type { QuantumBase } from "../engine/types";
import type { HighwayLayout, HorizonProfile } from "../viz/dataDrivenLayouts";
import { readStoredVisualPreferences } from "../viz/JukeboxViz";
import {
  type SongSyncRenderState,
  buildSongSyncRenderCaches,
  drawSongSyncCustomBase,
  drawSongSyncCustomOverlay,
  hitTestSongSyncCustomViz,
} from "./songSyncRenderers";

export const SONG_SYNC_TRACK_COLORS = [
  "#4F8FFF",
  "#10DF00",
  "#FF4FE7",
  "#FFBF4F",
  "#934FFF",
  "#FF4F63",
  "#BBFF4F",
  "#4FFFEB",
] as const;

export interface SongSyncVizTrack {
  trackIndex: number;
  title: string;
  duration: number;
  tempo?: number;
  beats: Array<QuantumBase & { color?: string }>;
  color: string;
  isMaster: boolean;
  muted: boolean;
  solo: boolean;
}

export interface SongSyncActiveCursors {
  masterBeatIndex: number;
  beatIndicesByTrack: Array<number | null>;
}

export interface SongSyncPlaybackMotion {
  playing: boolean;
  masterBeatIndex: number;
  beatDurationSec: number;
  anchoredAtMs: number;
}

interface LaneLayout {
  y: number;
  startX: number;
  endX: number;
  beatX: number[];
}

const PADDING_X = 36;
const MIN_LANE_TOP = 44;
const MIN_LANE_BOTTOM = 36;
const CURSOR_RADIUS = 7;
const DRAG_PAN_THRESHOLD_PX = 5;

function formatDurationLabel(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function prefersReducedMotion(): boolean {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return false;
  }
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/**
 * Dual-canvas visualizer for Song Sync mode: supports 5 synchronized views
 * (`Lanes`, `Multi-Highway`, `Sync Rings`, `DTW Warp`, `Energy Horizons`),
 * smooth 60fps highway scrolling, 2D wheel-zoom and drag-pan viewport controls,
 * and world-space click-to-seek across tracks.
 */
export class SongSyncViz {
  private readonly container: HTMLElement;
  private readonly baseCanvas: HTMLCanvasElement;
  private readonly overlayCanvas: HTMLCanvasElement;
  private readonly baseCtx: CanvasRenderingContext2D;
  private readonly overlayCtx: CanvasRenderingContext2D;
  private tracks: SongSyncVizTrack[] = [];
  private masterTrackIndex = 0;
  private alignedMaps: Array<Array<number | null>> = [];
  private activeCursors: SongSyncActiveCursors | null = null;
  private visible = false;
  private width = 0;
  private height = 0;
  private maxDuration = 1;
  private laneLayouts: LaneLayout[] = [];
  private highwayLayouts: HighwayLayout[] = [];
  private horizonProfiles: HorizonProfile[] = [];
  private activeVizIndex = DEFAULT_SONG_SYNC_VISUALIZATION_INDEX;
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
  private playbackMotion: SongSyncPlaybackMotion | null = null;
  private highwayRafId: number | null = null;
  private onSelect: ((trackIndex: number, beatIndex: number) => void) | null =
    null;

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
    this.applyCanvasStyles();
    this.container.append(this.baseCanvas, this.overlayCanvas);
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
   * Returns the total number of available Song Sync visualizations.
   */
  getVizCount(): number {
    return SONG_SYNC_VISUALIZATION_LABELS.length;
  }

  /**
   * Returns the currently selected Song Sync visualization index.
   */
  getActiveVizIndex(): number {
    return this.activeVizIndex;
  }

  /**
   * Switches the active Song Sync visualization mode, resets the 2D viewport,
   * and redraws both canvas layers.
   */
  setActiveVizIndex(index: number): void {
    if (
      !Number.isFinite(index) ||
      index < 0 ||
      index >= SONG_SYNC_VISUALIZATION_LABELS.length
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
    this.panDrag = null;
    this.overlayCanvas.style.cursor = "";
    this.syncViewportDirty();
    this.syncHighwayAnimation();
    this.drawBase();
    this.drawOverlay();
  }

  /**
   * Shows or hides the Song Sync canvas layers and pauses any background scroll loop.
   */
  setVisible(visible: boolean) {
    this.visible = visible;
    const display = visible ? "block" : "none";
    this.baseCanvas.style.display = display;
    this.overlayCanvas.style.display = display;
    if (visible) {
      if (this.width === 0 || this.height === 0) {
        this.resizeNow();
        this.syncHighwayAnimation();
        return;
      }
      this.drawBase();
      this.drawOverlay();
      this.syncHighwayAnimation();
    } else {
      this.cancelHighwayAnimation();
    }
  }

  /**
   * Loads track data and master-to-secondary DTW alignment maps into the renderer.
   */
  setData(
    tracks: SongSyncVizTrack[],
    masterTrackIndex: number,
    alignedMaps: Array<Array<number | null>>,
  ) {
    this.tracks = tracks;
    this.masterTrackIndex = masterTrackIndex;
    this.alignedMaps = alignedMaps;
    this.activeCursors = null;
    const caches = buildSongSyncRenderCaches(tracks);
    this.highwayLayouts = caches.highwayLayouts;
    this.horizonProfiles = caches.horizonProfiles;
    if (this.visible && (this.width === 0 || this.height === 0)) {
      this.resizeNow();
      return;
    }
    this.computeLayout();
    this.drawBase();
    this.drawOverlay();
  }

  /**
   * Updates live playback timing so `Multi-Highway` scrolls smoothly between beat ticks.
   */
  setPlaybackMotion(motion: SongSyncPlaybackMotion | null): void {
    this.playbackMotion = motion;
    this.syncHighwayAnimation();
    if (this.visible && this.activeVizIndex === 1) {
      this.drawOverlay();
    }
  }

  /**
   * Updates the active cursor indices across all tracks and redraws the overlay.
   */
  update(cursors: SongSyncActiveCursors) {
    this.activeCursors = cursors;
    this.drawOverlay();
  }

  /**
   * Clears active cursors and stops smooth scrolling on the overlay canvas.
   */
  reset() {
    this.activeCursors = null;
    this.playbackMotion = null;
    this.cancelHighwayAnimation();
    this.overlayCtx.clearRect(0, 0, this.width, this.height);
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
   * Resets 2D viewport zoom and pan back to the default framing.
   */
  resetViewport(): void {
    this.viewZoom = 1;
    this.viewPanX = 0;
    this.viewPanY = 0;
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

  /**
   * Re-measures the host container and redraws both canvases.
   */
  resizeNow() {
    const rect = this.container.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    this.width = rect.width;
    this.height = rect.height;
    this.baseCanvas.width = rect.width * dpr;
    this.baseCanvas.height = rect.height * dpr;
    this.overlayCanvas.width = rect.width * dpr;
    this.overlayCanvas.height = rect.height * dpr;
    this.baseCanvas.style.width = `${rect.width}px`;
    this.baseCanvas.style.height = `${rect.height}px`;
    this.overlayCanvas.style.width = `${rect.width}px`;
    this.overlayCanvas.style.height = `${rect.height}px`;
    this.baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.computeLayout();
    this.drawBase();
    this.drawOverlay();
  }

  /**
   * Registers a click-to-seek callback receiving `(trackIndex, localBeatIndex)`.
   */
  setOnSelect(
    handler: ((trackIndex: number, beatIndex: number) => void) | null,
  ) {
    this.onSelect = handler;
  }

  /**
   * Detaches event listeners, cancels any running animation loop, and removes canvas elements.
   */
  destroy() {
    this.cancelHighwayAnimation();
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
    this.overlayCanvas.remove();
    this.tracks = [];
    this.alignedMaps = [];
    this.laneLayouts = [];
    this.highwayLayouts = [];
    this.horizonProfiles = [];
    this.activeCursors = null;
    this.playbackMotion = null;
    this.panDrag = null;
  }

  private get hasViewportTransform(): boolean {
    return (
      Math.abs(this.viewZoom - 1) > 1e-3 ||
      Math.abs(this.viewPanX) > 0.5 ||
      Math.abs(this.viewPanY) > 0.5
    );
  }

  private applyCanvasStyles() {
    this.baseCanvas.style.position = "absolute";
    this.baseCanvas.style.inset = "0";
    this.overlayCanvas.style.position = "absolute";
    this.overlayCanvas.style.inset = "0";
  }

  private applyViewportTransform(ctx: CanvasRenderingContext2D): void {
    if (
      this.hasViewportTransform &&
      typeof ctx.translate === "function" &&
      typeof ctx.scale === "function"
    ) {
      ctx.translate(this.viewPanX, this.viewPanY);
      ctx.scale(this.viewZoom, this.viewZoom);
    }
  }

  private screenToWorld(sx: number, sy: number): { x: number; y: number } {
    if (!this.hasViewportTransform) {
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

  private resolveFocusMasterBeat(): number {
    if (
      this.playbackMotion &&
      this.playbackMotion.playing &&
      this.playbackMotion.beatDurationSec > 0
    ) {
      const nowMs =
        typeof performance !== "undefined" ? performance.now() : Date.now();
      const elapsedSec = Math.max(
        0,
        (nowMs - this.playbackMotion.anchoredAtMs) / 1000,
      );
      const frac = Math.min(
        0.999,
        elapsedSec / Math.max(0.05, this.playbackMotion.beatDurationSec),
      );
      return this.playbackMotion.masterBeatIndex + frac;
    }
    return this.activeCursors?.masterBeatIndex ?? 0;
  }

  private buildRenderState(): SongSyncRenderState {
    return {
      tracks: this.tracks,
      masterTrackIndex: this.masterTrackIndex,
      alignedMaps: this.alignedMaps,
      activeCursors: this.activeCursors,
      width: this.width,
      height: this.height,
      maxDuration: this.maxDuration,
      focusMasterBeat: this.resolveFocusMasterBeat(),
      highwayLayouts: this.highwayLayouts,
      horizonProfiles: this.horizonProfiles,
    };
  }

  private syncHighwayAnimation(): void {
    const shouldAnimate =
      this.visible &&
      this.activeVizIndex === 1 &&
      Boolean(this.playbackMotion?.playing) &&
      !prefersReducedMotion() &&
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function";
    if (!shouldAnimate) {
      this.cancelHighwayAnimation();
      return;
    }
    if (this.highwayRafId !== null) {
      return;
    }
    const tick = () => {
      this.highwayRafId = null;
      if (
        !this.visible ||
        this.activeVizIndex !== 1 ||
        !this.playbackMotion?.playing
      ) {
        return;
      }
      this.drawOverlay();
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        this.highwayRafId = window.requestAnimationFrame(tick);
      }
    };
    this.highwayRafId = window.requestAnimationFrame(tick);
  }

  private cancelHighwayAnimation(): void {
    if (
      this.highwayRafId !== null &&
      typeof window !== "undefined" &&
      typeof window.cancelAnimationFrame === "function"
    ) {
      window.cancelAnimationFrame(this.highwayRafId);
    }
    this.highwayRafId = null;
  }

  private computeLayout() {
    if (!this.width || !this.height || this.tracks.length === 0) {
      this.laneLayouts = [];
      return;
    }

    const spanX = Math.max(1, this.width - PADDING_X * 2);
    this.maxDuration = Math.max(
      0.001,
      ...this.tracks.map((t) =>
        Number.isFinite(t.duration) && t.duration > 0 ? t.duration : 0.001,
      ),
    );

    const topY = Math.max(MIN_LANE_TOP, this.height * 0.2);
    const bottomY = Math.max(
      topY,
      this.height - Math.max(MIN_LANE_BOTTOM, this.height * 0.16),
    );
    const spanY = Math.max(0, bottomY - topY);
    const trackCount = this.tracks.length;

    this.laneLayouts = this.tracks.map((track, idx) => {
      const y =
        trackCount <= 1
          ? this.height * 0.5
          : topY + (idx / (trackCount - 1)) * spanY;
      const endX = PADDING_X + (track.duration / this.maxDuration) * spanX;
      const beatX = track.beats.map(
        (beat) => PADDING_X + (beat.start / this.maxDuration) * spanX,
      );
      return {
        y,
        startX: PADDING_X,
        endX,
        beatX,
      };
    });
  }

  private drawBase() {
    if (!this.visible) {
      return;
    }
    this.baseCtx.clearRect(0, 0, this.width, this.height);
    if (this.tracks.length === 0 || this.laneLayouts.length === 0) {
      return;
    }

    const ctx = this.baseCtx;
    ctx.save();
    this.applyViewportTransform(ctx);

    if (this.activeVizIndex !== 0) {
      drawSongSyncCustomBase(this.activeVizIndex, ctx, this.buildRenderState());
      ctx.restore();
      return;
    }

    // Draw subtle structural sync guides every 8+ beats between the master track
    // and each secondary track so aligned vs solo sections are readable at a glance.
    const masterTrack = this.tracks[this.masterTrackIndex];
    const masterLayout = this.laneLayouts[this.masterTrackIndex];
    if (masterTrack && masterLayout) {
      const stride = Math.max(4, Math.ceil(masterTrack.beats.length / 48));
      ctx.strokeStyle = "rgba(255, 255, 255, 0.09)";
      ctx.lineWidth = 1;
      for (let t = 0; t < this.tracks.length; t += 1) {
        if (t === this.masterTrackIndex) {
          continue;
        }
        const map = this.alignedMaps[t];
        const otherLayout = this.laneLayouts[t];
        if (!map || !otherLayout) {
          continue;
        }
        ctx.beginPath();
        for (let i = 0; i < masterTrack.beats.length; i += stride) {
          const targetIdx = map[i];
          if (targetIdx === null || targetIdx === undefined) {
            continue;
          }
          const x1 = masterLayout.beatX[i];
          const x2 = otherLayout.beatX[targetIdx];
          if (x1 === undefined || x2 === undefined) {
            continue;
          }
          ctx.moveTo(x1, masterLayout.y);
          ctx.lineTo(x2, otherLayout.y);
        }
        ctx.stroke();
      }
    }

    const anySolo = this.tracks.some((t) => t.solo);
    for (let t = 0; t < this.tracks.length; t += 1) {
      const track = this.tracks[t];
      const layout = this.laneLayouts[t];
      if (!layout) {
        continue;
      }
      const dimmed = track.muted || (anySolo && !track.solo);

      // Draw proportional rail line.
      ctx.strokeStyle = dimmed
        ? "rgba(255, 255, 255, 0.16)"
        : "rgba(255, 255, 255, 0.35)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(layout.startX, layout.y);
      ctx.lineTo(Math.max(layout.startX + 1, layout.endX), layout.y);
      ctx.stroke();

      // Draw colored beat ticks along the rail.
      for (let i = 0; i < track.beats.length; i += 1) {
        const beat = track.beats[i];
        const x1 = layout.beatX[i];
        const nextBeat = track.beats[i + 1];
        const x2 = nextBeat
          ? layout.beatX[i + 1]
          : PADDING_X +
            ((beat.start + beat.duration) / this.maxDuration) *
              Math.max(1, this.width - PADDING_X * 2);
        ctx.strokeStyle = dimmed
          ? "rgba(180, 190, 210, 0.22)"
          : (beat.color ?? track.color);
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(x1, layout.y);
        ctx.lineTo(Math.max(x1 + 1, x2 - 0.5), layout.y);
        ctx.stroke();
      }

      // Draw full-title track label above the rail.
      if (typeof ctx.fillText === "function") {
        const parts: string[] = [track.title || `Track ${t + 1}`];
        if (typeof track.tempo === "number" && Number.isFinite(track.tempo)) {
          parts.push(`${Math.round(track.tempo)} BPM`);
        }
        parts.push(formatDurationLabel(track.duration));
        if (track.isMaster) {
          parts.push("Master");
        }
        if (track.muted) {
          parts.push("Muted");
        } else if (track.solo) {
          parts.push("Solo");
        }
        ctx.fillStyle = dimmed ? "rgba(255, 255, 255, 0.45)" : track.color;
        ctx.font = "600 12px system-ui, sans-serif";
        ctx.textBaseline = "bottom";
        ctx.fillText(parts.join(" · "), layout.startX, layout.y - 10);
      }
    }
    ctx.restore();
  }

  private drawOverlay() {
    if (!this.visible) {
      return;
    }
    this.overlayCtx.clearRect(0, 0, this.width, this.height);
    if (this.tracks.length === 0 || this.laneLayouts.length === 0) {
      return;
    }
    // Custom Multi-Highway still draws the scrolling approach deck even before cursor start.
    if (!this.activeCursors && this.activeVizIndex !== 1) {
      return;
    }

    const ctx = this.overlayCtx;
    ctx.save();
    this.applyViewportTransform(ctx);

    if (this.activeVizIndex !== 0) {
      drawSongSyncCustomOverlay(this.activeVizIndex, ctx, this.buildRenderState());
      ctx.restore();
      return;
    }

    if (!this.activeCursors) {
      ctx.restore();
      return;
    }

    const masterTrack = this.tracks[this.masterTrackIndex];
    const masterLayout = this.laneLayouts[this.masterTrackIndex];
    const masterBeatIdx = this.activeCursors.masterBeatIndex;
    const masterX = masterLayout?.beatX[masterBeatIdx];
    if (!masterTrack || !masterLayout || masterX === undefined) {
      ctx.restore();
      return;
    }

    const anySolo = this.tracks.some((t) => t.solo);
    const activePoints: Array<{
      x: number;
      y: number;
      color: string;
      muted: boolean;
    }> = [];

    for (let t = 0; t < this.tracks.length; t += 1) {
      if (t === this.masterTrackIndex) {
        continue;
      }
      const track = this.tracks[t];
      const layout = this.laneLayouts[t];
      const beatIdx = this.activeCursors.beatIndicesByTrack[t];
      if (!layout || beatIdx === null || beatIdx === undefined) {
        continue;
      }
      const targetX = layout.beatX[beatIdx];
      if (targetX === undefined) {
        continue;
      }
      const isMuted = track.muted || (anySolo && !track.solo);
      activePoints.push({
        x: targetX,
        y: layout.y,
        color: track.color,
        muted: isMuted,
      });

      // Draw sync connector line between the master cursor and this synced track's cursor.
      ctx.save();
      ctx.strokeStyle = isMuted
        ? "rgba(255, 255, 255, 0.25)"
        : "rgba(255, 255, 255, 0.72)";
      ctx.lineWidth = isMuted ? 1 : 2;
      if (isMuted && typeof ctx.setLineDash === "function") {
        ctx.setLineDash([4, 4]);
      }
      ctx.beginPath();
      ctx.moveTo(masterX, masterLayout.y);
      ctx.lineTo(targetX, layout.y);
      ctx.stroke();
      ctx.restore();
    }

    // Draw cursor dots on secondary synced lanes.
    for (const pt of activePoints) {
      ctx.fillStyle = pt.muted ? "rgba(200, 200, 200, 0.5)" : pt.color;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, CURSOR_RADIUS, 0, Math.PI * 2);
      ctx.fill();
    }

    // Draw master cursor dot on top.
    const masterMuted = masterTrack.muted || (anySolo && !masterTrack.solo);
    ctx.fillStyle = masterMuted
      ? "rgba(200, 200, 200, 0.6)"
      : masterTrack.color;
    ctx.beginPath();
    ctx.arc(masterX, masterLayout.y, CURSOR_RADIUS + 1, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  private readonly handleWheel = (event: WheelEvent) => {
    if (!this.visible || this.tracks.length === 0 || this.lock2DViewport) {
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
    if (
      !this.visible ||
      this.tracks.length === 0 ||
      this.lock2DViewport ||
      this.panDrag
    ) {
      return;
    }
    if (event.button !== undefined && event.button !== 0) {
      return;
    }
    const pos = this.screenPointerPosition(event);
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
      this.lock2DViewport ||
      !this.panDrag ||
      event.pointerId !== this.panDrag.pointerId
    ) {
      return;
    }
    const pos = this.screenPointerPosition(event);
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
      this.viewPanX += dx;
      this.viewPanY += dy;
      this.drawBase();
      this.drawOverlay();
      this.syncViewportDirty();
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
    if (
      !this.visible ||
      !this.onSelect ||
      this.tracks.length === 0 ||
      this.laneLayouts.length === 0
    ) {
      return;
    }
    const screen = this.screenPointerPosition(event);
    const { x, y } = this.screenToWorld(screen.x, screen.y);

    if (this.activeVizIndex !== 0) {
      const hit = hitTestSongSyncCustomViz(
        this.activeVizIndex,
        x,
        y,
        this.buildRenderState(),
      );
      if (hit) {
        this.onSelect(hit.trackIndex, hit.beatIndex);
      }
      return;
    }

    // Pick the lane closest vertically to the click.
    let bestTrackIdx = 0;
    let bestLaneDist = Number.POSITIVE_INFINITY;
    for (let t = 0; t < this.laneLayouts.length; t += 1) {
      const dist = Math.abs(this.laneLayouts[t].y - y);
      if (dist < bestLaneDist) {
        bestLaneDist = dist;
        bestTrackIdx = t;
      }
    }

    const layout = this.laneLayouts[bestTrackIdx];
    const track = this.tracks[bestTrackIdx];
    if (!layout || !track || track.beats.length === 0) {
      return;
    }

    let bestBeatIdx = 0;
    let bestBeatDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < layout.beatX.length; i += 1) {
      const dist = Math.abs(layout.beatX[i] - x);
      if (dist < bestBeatDist) {
        bestBeatDist = dist;
        bestBeatIdx = i;
      }
    }

    this.onSelect(bestTrackIdx, bestBeatIdx);
  };
}
