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
  "Time-Lag",
  "Horizon",
  "Fingerprint",
  "Constellation",
  "Tapestry",
  "Metro",
] as const;

export const DEFAULT_VISUALIZATION_INDEX = Math.max(
  0,
  VISUALIZATION_LABELS.indexOf("Classic")
);

type VisualizationLabel = (typeof VISUALIZATION_LABELS)[number];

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
  "Time-Lag": "Recurrence ribbon plotting song time against signed jump lag.",
  Horizon: "Loudness and brightness elevation terrain with sky and reflection arcs.",
  Fingerprint: "Spring-folded timeline pulled together at matching jump points—green starts, red ends.",
  Constellation: "Circle-of-Fifths harmonic wheel placing beats by pitch centroid.",
  Tapestry: "Measure-aligned phrase grid stacking downbeats and repeated bars vertically.",
  Metro: "Section transit map with colored lines, ringed interchange stops, and transfer arcs.",
};

export const MULTI_TRACK_VISUALIZATION_DESCRIPTION =
  "Stacked song lanes showing cross-track jump bridges.";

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
  "Time-Lag",
  "Horizon",
  "Tapestry",
  "Metro",
]);

export function visualizationSeparatesPairedEdges(index: number): boolean {
  const label = VISUALIZATION_LABELS[index];
  return label !== undefined && SEPARATES_PAIRED_EDGES.has(label);
}
