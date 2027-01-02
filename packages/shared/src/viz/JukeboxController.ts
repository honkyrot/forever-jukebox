import type { WaveformMeterGridConfig } from "../engine/meterMap";
import type { Edge, PredictedJump } from "../engine/types";
import {
  JukeboxViz,
  type AnchorEditState,
  type PlaybackMotionState,
  type VisualPreferences,
} from "./JukeboxViz";

export class JukeboxController {
  private readonly viz: JukeboxViz;

  constructor(vizLayer: HTMLElement) {
    this.viz = new JukeboxViz(vizLayer);
  }

  getCount() {
    return this.viz.getCount();
  }

  /**
   * Returns the total number of dedicated multi-song visualization layouts.
   */
  getMultiTrackCount() {
    return this.viz.getMultiTrackCount();
  }

  setActiveIndex(index: number) {
    this.viz.setActiveIndex(index);
  }

  /**
   * Selects the active multi-song visualization layout index.
   */
  setActiveMultiTrackIndex(index: number) {
    this.viz.setActiveMultiTrackIndex(index);
  }

  setVisible(visible: boolean) {
    this.viz.setVisible(visible);
  }

  setData(data: Parameters<JukeboxViz["setData"]>[0]) {
    this.viz.setData(data);
  }

  /**
   * Supplies the decoded AudioBuffer for PCM-based visualizations (Waveform).
   */
  setAudioBuffer(buffer: AudioBuffer | null) {
    this.viz.setAudioBuffer(buffer);
  }

  /**
   * Forwards the active BPM bar / meter-map beatgrid configuration to Waveform.
   */
  setMeterGrid(config: WaveformMeterGridConfig | null) {
    this.viz.setMeterGrid(config);
  }

  setAnchorHighlightEnabled(enabled: boolean) {
    this.viz.setAnchorHighlightEnabled(enabled);
  }

  setVisualPreferences(prefs: VisualPreferences) {
    this.viz.setVisualPreferences(prefs);
  }

  refresh() {
    this.viz.refresh();
  }

  resizeNow() {
    this.viz.resizeNow();
  }

  resizeActive() {
    this.viz.resizeActive();
  }

  update(index: number, animate: boolean, previousIndex: number | null) {
    this.viz.update(index, animate, previousIndex);
  }

  /**
   * Forwards continuous audio playback time and rate for smooth overlay scrolling.
   */
  setPlaybackMotion(state: PlaybackMotionState) {
    this.viz.setPlaybackMotion(state);
  }

  reset() {
    this.viz.reset();
  }

  destroy() {
    this.viz.destroy();
  }

  setOnSelect(handler: (index: number) => void) {
    this.viz.setOnSelect(handler);
  }

  setOnEdgeSelect(handler: (edge: Edge | null) => void) {
    this.viz.setOnEdgeSelect(handler);
  }

  setSelectedEdge(edge: Edge | null) {
    this.viz.setSelectedEdge(edge);
  }

  setSelectedEdgeActive(edge: Edge | null) {
    this.viz.setSelectedEdgeActive(edge);
  }

  /**
   * Forwards upcoming predicted jumps to the visualization overlay.
   */
  setPredictedJumps(jumps: readonly PredictedJump[]) {
    this.viz.setPredictedJumps(jumps);
  }

  setAnchorEdit(state: AnchorEditState | null) {
    this.viz.setAnchorEdit(state);
  }

  setOnAnchorEditChange(handler: (state: AnchorEditState) => void) {
    this.viz.setOnAnchorEditChange(handler);
  }

  setOnAnchorEditCommit(handler: (state: AnchorEditState) => void) {
    this.viz.setOnAnchorEditCommit(handler);
  }

  /**
   * Registers a callback notified when the active visualization's viewport is modified or reset.
   */
  setOnViewportChange(handler: ((dirty: boolean) => void) | null) {
    this.viz.setOnViewportChange(handler);
  }

  /**
   * Resets zoom, pan, and 3D camera orientation back to defaults.
   */
  resetViewport() {
    this.viz.resetViewport();
  }
}
