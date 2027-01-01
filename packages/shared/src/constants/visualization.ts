export const BEAT_SELECT_RADIUS_PX = 8;
export const EDGE_SELECT_RADIUS_PX = 8;
export const MAX_EDGE_SAMPLES = 300;
export const MAX_EDGES_BASE = 100000;
export const BEAT_AVOID_RADIUS_PX = 6;
export const ANCHOR_HIGHLIGHT_COLOR = "#ff2d2d";
// Custom anchor match quality; poor keeps the anchor red.
export const ANCHOR_MATCH_COLORS = {
  good: "#3ddc84",
  fair: "#ffb020",
  poor: ANCHOR_HIGHLIGHT_COLOR,
} as const;
export const VISUALIZATION_LABELS = [
  "Arc",
  "Classic",
  "Galaxy",
  "Grid",
  "Infinite",
  "Wave",
  "Spiral",
  "Random",
  "Rings",
  "Rose",
  "Matrix",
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
] as const;

export const DEFAULT_VISUALIZATION_INDEX = Math.max(
  0,
  VISUALIZATION_LABELS.indexOf("Classic")
);

type VisualizationLabel = (typeof VISUALIZATION_LABELS)[number];
export type VisualizationDimension = "2D" | "3D";

export const THREE_D_VISUALIZATIONS: ReadonlySet<VisualizationLabel> = new Set([
  "Helix",
  "Globe",
  "Torus",
  "Ridge",
  "Orrery",
  "Manifold",
]);

export const NON_LINEAR_VISUALIZATIONS: ReadonlySet<VisualizationLabel> = new Set([
  "Galaxy",
  "Random",
  "Rose",
  "Soundscape",
  "Constellation",
  "Helix",
  "Globe",
  "Torus",
  "Orrery",
  "Highway",
  "River",
  "Manifold",
]);

export const VISUALIZATION_DESCRIPTIONS: Record<VisualizationLabel, string> = {
  Arc: "Timeline with forward jumps arcing above and backward loops below.",
  Classic: "Circular beat ring where tiles grow taller as beats replay.",
  Galaxy: "Beats scattered along spiral arms radiating from the center.",
  Grid: "Sequential beats wrapped across a uniform rectangular grid.",
  Infinite: "Beats arranged along a continuous figure-eight loop.",
  Wave: "Beats flowing across a multi-cycle sine wave timeline.",
  Spiral: "Beats unwinding outward from the center in an Archimedean spiral.",
  Random: "Beats distributed across a deterministic scatter field.",
  Rings: "Concentric rings grouping each musical section from center outward.",
  Rose: "Beats traced along a five-petal polar rose curve.",
  Matrix: "Self-similarity heatmap with diagonal timeline and off-diagonal jump cells.",
  Soundscape: "2D acoustic map clustering beats by chroma and timbre similarity.",
  Horizon: "Loudness and brightness elevation terrain with sky and reflection arcs.",
  Waveform: "Dual-view PCM waveform with full-track jump arcs above and a 60fps scrolling deck below.",
  Constellation: "Circle-of-Fifths harmonic wheel placing beats by pitch centroid.",
  Tapestry: "Measure-aligned phrase grid stacking downbeats and repeated bars vertically.",
  Metro: "Section transit map with colored lines, ringed interchange stops, and transfer arcs.",
  Helix: "3D loudness-modulated corkscrew tunnel—drag to orbit the camera.",
  Globe: "3D harmonic sphere mapping pitch and energy with orbital jump arcs—drag to orbit.",
  Torus: "3D torus winding bars around the tube and song progress around the ring—drag to orbit.",
  Ridge: "3D isometric energy waterfall with wireframe ridges and elevated jump bridges—drag to orbit.",
  Orrery: "3D harmonic solar system with section planets and moon-ring beats—drag to orbit.",
  Highway: "Perspective rhythm highway scrolling approaching beats and splitting branch forks.",
  River: "Live river delta whose braided channels glow and widen along replayed paths.",
  Manifold:
    "3D birdsong-style acoustic manifold mapping chroma, timbre, and energy as a glowing trajectory—drag to orbit.",
};

export const MULTI_TRACK_VISUALIZATION_DESCRIPTION =
  "Stacked song lanes showing cross-track jump bridges.";

export const SONG_SYNC_VISUALIZATION_LABELS = [
  "Lanes",
  "Multi-Highway",
  "Sync Rings",
  "DTW Warp",
  "Energy Horizons",
] as const;

export const DEFAULT_SONG_SYNC_VISUALIZATION_INDEX = 0;

type SongSyncVisualizationLabel =
  (typeof SONG_SYNC_VISUALIZATION_LABELS)[number];

export const SONG_SYNC_VISUALIZATION_DESCRIPTIONS: Record<
  SongSyncVisualizationLabel,
  string
> = {
  Lanes:
    "Proportional horizontal timelines with DTW alignment guides and live sync connectors.",
  "Multi-Highway":
    "Rock Band-style side-by-side highways scrolling smoothly so every active song hits in sync.",
  "Sync Rings":
    "Concentric circular track rings with sweeping cursors and glowing radial sync tethers.",
  "DTW Warp":
    "Dynamic Time Warping alignment map showing tempo drift, skipped sections, and live warp progress.",
  "Energy Horizons":
    "Layered loudness and brightness terrain silhouettes pulsing live across synced tracks.",
};

/**
 * Returns the concise UI description for the Song Sync visualization at `index`,
 * or `null` when out of range.
 */
export function getSongSyncVisualizationDescription(
  index: number,
): string | null {
  const label = SONG_SYNC_VISUALIZATION_LABELS[index];
  return label !== undefined ? SONG_SYNC_VISUALIZATION_DESCRIPTIONS[label] : null;
}

export const AUTOCANONIZER_VISUALIZATION_LABELS = [
  "Classic",
  "Voice Lanes",
  "Canon Rings",
  "Canon Offset",
  "Tape Loop",
  "Counterpoint Loom",
  "Harmony Mandala",
  "Stereo Soundstage",
  "Piano Roll",
  "Soundscape",
  "Manifold",
  "Waveform",
] as const;

export const DEFAULT_AUTOCANONIZER_VISUALIZATION_INDEX = 0;

type AutocanonizerVisualizationLabel =
  (typeof AUTOCANONIZER_VISUALIZATION_LABELS)[number];

export const AUTOCANONIZER_THREE_D_VISUALIZATIONS: ReadonlySet<AutocanonizerVisualizationLabel> =
  new Set(["Manifold"]);

export const AUTOCANONIZER_VISUALIZATION_DESCRIPTIONS: Record<
  AutocanonizerVisualizationLabel,
  string
> = {
  Classic:
    "Original loudness waveform and section strip with colored canon jump arcs.",
  "Voice Lanes":
    "Stacked horizontal lanes per active voice (2–8) with individual waveforms, jump arcs, and live sync beams.",
  "Canon Rings":
    "Concentric circular tracks per voice with sweeping playheads, radial harmony tethers, and jump arcs.",
  "Canon Offset":
    "Flat Blue baseline (0s) with canon voices plotted above (+s ahead) and below (-s behind) over playback time.",
  "Tape Loop":
    "Minimal magnetic tape bar with 2–8 glowing playheads, jump snaps, and unison lock highlights.",
  "Counterpoint Loom":
    "Melodic pitch-register weave where each voice flows as a loudness-sculpted silk ribbon with harmonic crossover glows.",
  "Harmony Mandala":
    "Circle-of-Fifths chroma radar plotting each voice's live pitch profile and glowing white where chords lock in.",
  "Stereo Soundstage":
    "Live spatial concert stage positioning active voices by stereo L/R pan, mix gain, and canon offset.",
  "Piano Roll":
    "Scrolling DAW-style chromatic score highlighting each active voice's strongest chroma notes in real time.",
  Soundscape:
    "2D acoustic map clustering beats by chroma and timbre with color-coded multi-voice comet trails.",
  Manifold:
    "3D birdsong-style acoustic manifold with color-coded multi-voice comet ribbons—drag to orbit.",
  Waveform:
    "Full-track PCM overview with canon jump arcs above and stacked live-scrolling voice strips below.",
};

export const AUTOCANONIZER_NON_LINEAR_VISUALIZATIONS: ReadonlySet<AutocanonizerVisualizationLabel> =
  new Set([
    "Canon Rings",
    "Harmony Mandala",
    "Stereo Soundstage",
    "Piano Roll",
    "Soundscape",
    "Manifold",
  ]);

/**
 * Returns `true` when the Autocanonizer visualization at `index` is a 3D view.
 */
export function isThreeDAutocanonizerVisualization(index: number): boolean {
  const label = AUTOCANONIZER_VISUALIZATION_LABELS[index];
  return (
    label !== undefined && AUTOCANONIZER_THREE_D_VISUALIZATIONS.has(label)
  );
}

/**
 * Returns the UI dimension grouping (`"2D"` or `"3D"`) for the Autocanonizer visualization at `index`.
 */
export function getAutocanonizerVisualizationDimension(
  index: number,
): VisualizationDimension {
  return isThreeDAutocanonizerVisualization(index) ? "3D" : "2D";
}

/**
 * Returns `true` when the Autocanonizer visualization at `index` uses a
 * non-linear layout that benefits from an inline linear timeline seek bar.
 */
export function isNonLinearAutocanonizerVisualization(index: number): boolean {
  const label = AUTOCANONIZER_VISUALIZATION_LABELS[index];
  return (
    label !== undefined && AUTOCANONIZER_NON_LINEAR_VISUALIZATIONS.has(label)
  );
}

/**
 * Returns the concise UI description for the Autocanonizer visualization at `index`,
 * or `null` when out of range.
 */
export function getAutocanonizerVisualizationDescription(
  index: number,
): string | null {
  const label = AUTOCANONIZER_VISUALIZATION_LABELS[index];
  return label !== undefined
    ? AUTOCANONIZER_VISUALIZATION_DESCRIPTIONS[label]
    : null;
}

export const MULTI_TRACK_VISUALIZATION_LABELS = [
  "Lanes",
  "Turntables",
  "Chord Wheel",
  "Matrix",
  "Highway",
  "Orrery",
  "Acoustic Cloud",
  "Multi-Highway",
] as const;

export const DEFAULT_MULTI_TRACK_VISUALIZATION_INDEX = 0;

type MultiTrackVisualizationLabel =
  (typeof MULTI_TRACK_VISUALIZATION_LABELS)[number];

export const MULTI_TRACK_THREE_D_VISUALIZATIONS: ReadonlySet<MultiTrackVisualizationLabel> =
  new Set(["Orrery", "Acoustic Cloud"]);

export const MULTI_TRACK_NON_LINEAR_VISUALIZATIONS: ReadonlySet<MultiTrackVisualizationLabel> =
  new Set([
    "Turntables",
    "Chord Wheel",
    "Highway",
    "Orrery",
    "Acoustic Cloud",
    "Multi-Highway",
  ]);

export const MULTI_TRACK_VISUALIZATION_DESCRIPTIONS: Record<
  MultiTrackVisualizationLabel,
  string
> = {
  Lanes: MULTI_TRACK_VISUALIZATION_DESCRIPTION,
  Turntables:
    "Clean concentric-ring vinyl platters per song with internal loops and cross-deck jump bridges.",
  "Chord Wheel":
    "Circos ring partitioning each song into an arc slice with cross-track interior chords.",
  Matrix:
    "Cross-song self-similarity heatmap highlighting matching off-diagonal quadrants.",
  Highway:
    "Smooth scrolling rhythm highway shifting colors per song with tagged cross-song forks.",
  Orrery:
    "3D multi-star galaxy where each song is its own solar system linked by hyperspace jumps—drag to orbit.",
  "Acoustic Cloud":
    "3D shared chroma and timbre space showing where mixed songs acoustically overlap—drag to orbit.",
  "Multi-Highway":
    "Rock Band-style side-by-side song highways scrolling in parallel with cross-deck jump bridges.",
};

/**
 * Returns `true` when the multi-song visualization at `index` is a 3D perspective layout.
 */
export function isThreeDMultiTrackVisualization(index: number): boolean {
  const label = MULTI_TRACK_VISUALIZATION_LABELS[index];
  return label !== undefined && MULTI_TRACK_THREE_D_VISUALIZATIONS.has(label);
}

/**
 * Returns `"3D"` for 3D multi-song visualizations or `"2D"` otherwise.
 */
export function getMultiTrackVisualizationDimension(
  index: number,
): VisualizationDimension {
  return isThreeDMultiTrackVisualization(index) ? "3D" : "2D";
}

/**
 * Returns the concise UI description for the multi-song visualization at `index`,
 * or `null` when out of range.
 */
export function getMultiTrackVisualizationDescription(
  index: number,
): string | null {
  const label = MULTI_TRACK_VISUALIZATION_LABELS[index];
  return label !== undefined
    ? MULTI_TRACK_VISUALIZATION_DESCRIPTIONS[label]
    : null;
}

const MULTI_TRACK_SEPARATES_PAIRED_EDGES: ReadonlySet<MultiTrackVisualizationLabel> =
  new Set(["Matrix", "Lanes"]);

/**
 * Returns `true` when the multi-song visualization draws forward and backward
 * branches between the same beats apart.
 */
export function multiTrackVisualizationSeparatesPairedEdges(
  index: number,
): boolean {
  const label = MULTI_TRACK_VISUALIZATION_LABELS[index];
  return (
    label !== undefined && MULTI_TRACK_SEPARATES_PAIRED_EDGES.has(label)
  );
}

/**
 * Returns `true` when the visualization at `index` is a 3D perspective layout.
 */
export function isThreeDVisualization(index: number): boolean {
  const label = VISUALIZATION_LABELS[index];
  return label !== undefined && THREE_D_VISUALIZATIONS.has(label);
}

/**
 * Returns `true` when the visualization at `index` has a non-linear beat layout
 * that benefits from a linear timeline seek bar.
 */
export function isNonLinearVisualization(index: number): boolean {
  const label = VISUALIZATION_LABELS[index];
  return label !== undefined && NON_LINEAR_VISUALIZATIONS.has(label);
}

/**
 * Returns `"3D"` for 3D visualizations or `"2D"` for all 2D/fallback layouts.
 */
export function getVisualizationDimension(
  index: number,
): VisualizationDimension {
  return isThreeDVisualization(index) ? "3D" : "2D";
}

/**
 * Returns the concise UI description for the visualization at `index`, or `null` when out of range.
 */
export function getVisualizationDescription(index: number): string | null {
  const label = VISUALIZATION_LABELS[index];
  return label !== undefined ? VISUALIZATION_DESCRIPTIONS[label] : null;
}

// Layouts that draw a forward and a backward branch between the same beats
// apart, so a forward selection there is deliberate. The label type makes a
// rename in VISUALIZATION_LABELS a compile error here instead of a silently
// lost capability.
const SEPARATES_PAIRED_EDGES: ReadonlySet<VisualizationLabel> = new Set([
  "Arc",
  "Matrix",
  "Horizon",
  "Waveform",
  "Tapestry",
  "Metro",
  "Ridge",
]);

export function visualizationSeparatesPairedEdges(index: number): boolean {
  const label = VISUALIZATION_LABELS[index];
  return label !== undefined && SEPARATES_PAIRED_EDGES.has(label);
}
