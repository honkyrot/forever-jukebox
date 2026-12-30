import type { Edge, QuantumBase, Segment } from "../engine/types";
import {
  extractBeatFeatureVectors,
  type LayoutEdgeControlPointResolver,
  type LayoutPositioner,
} from "./extraLayouts";

export type CustomVizMode =
  | "matrix"
  | "soundscape"
  | "horizon"
  | "fingerprint"
  | "constellation"
  | "tapestry"
  | "metro"
  | "helix"
  | "globe"
  | "torus"
  | "ridge"
  | "orrery"
  | "manifold"
  | "highway"
  | "river"
  | "multi-turntables"
  | "multi-chord"
  | "multi-matrix"
  | "multi-highway"
  | "multi-band-highway"
  | "multi-orrery"
  | "multi-cloud";

export type SectionRun = {
  start: number;
  end: number;
};

export type SoundscapeBounds = {
  left: number;
  top: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
};

export type SoundscapeCluster = {
  nx: number;
  ny: number;
  nr: number;
  repBeat: number;
};

export type SoundscapeCache = {
  nx: Float32Array;
  ny: Float32Array;
  densitySize: number;
  densityValues: Float32Array;
  densityRepBeats: Int32Array;
  sectionClusters: SoundscapeCluster[];
};

export type HorizonBounds = {
  left: number;
  top: number;
  width: number;
  height: number;
  baseY: number;
  ridgeH: number;
  reflectH: number;
};

export type HorizonProfile = {
  energy: Float32Array;
  brightness: Float32Array;
  sectionBoundaries: number[];
};

export type FingerprintCache = {
  nx: Float32Array;
  ny: Float32Array;
  knotIntensity: Float32Array;
};

export type ConstellationBounds = {
  cx: number;
  cy: number;
  outerRadius: number;
};

export type ConstellationData = {
  nx: Float32Array;
  ny: Float32Array;
  coherence: Float32Array;
  pitchTotals: Float32Array;
};

export type TapestryBounds = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type TapestryLayout = {
  rowCount: number;
  barsPerRow: number;
  beatsPerBar: number;
  row: Int32Array;
  colFloat: Float32Array;
  isDownbeat: Uint8Array;
  barIndex: Int32Array;
  rowStartBar: Int32Array;
  rowSectionIndex: Int32Array;
};

export type MetroBounds = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type MetroLine = {
  start: number;
  end: number;
  count: number;
  hue: number;
  label: string;
};

export type MetroLayout = {
  lines: MetroLine[];
  maxLineBeats: number;
  beatLine: Int32Array;
  beatPosInLine: Int32Array;
};

export const METRO_LINE_HUES = [
  210, 4, 142, 38, 274, 186, 322, 88, 22, 164,
] as const;

export const PITCH_CLASS_LABELS = [
  "C",
  "G",
  "D",
  "A",
  "E",
  "B",
  "F♯",
  "D♭",
  "A♭",
  "E♭",
  "B♭",
  "F",
] as const;

const SOUNDSCAPE_PADDING_PX = 34;
const SOUNDSCAPE_DENSITY_SIZE = 48;
const HORIZON_PADDING_X_PX = 30;
const HORIZON_PADDING_Y_PX = 28;
const FINGERPRINT_PADDING_PX = 32;
const FINGERPRINT_MAX_EDGES = 600;
const FINGERPRINT_ITERATIONS = 60;
const TAPESTRY_PADDING_X_PX = 38;
const TAPESTRY_PADDING_Y_PX = 28;
const METRO_PADDING_X_PX = 44;
const METRO_PADDING_Y_PX = 30;

const soundscapeCache = new WeakMap<readonly QuantumBase[], SoundscapeCache>();
const horizonCache = new WeakMap<readonly QuantumBase[], HorizonProfile>();
const fingerprintCache = new WeakMap<
  readonly QuantumBase[],
  { signature: string; cache: FingerprintCache }
>();
const constellationCache = new WeakMap<
  readonly QuantumBase[],
  ConstellationData
>();
const tapestryCache = new WeakMap<readonly QuantumBase[], TapestryLayout>();
const metroCache = new WeakMap<readonly QuantumBase[], MetroLayout>();
const highwayCache = new WeakMap<readonly QuantumBase[], HighwayLayout>();
const riverCache = new WeakMap<readonly QuantumBase[], RiverLayout>();

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Returns the audio segments associated with a beat, falling back to `oseg` when
 * `overlappingSegments` is empty or missing.
 */
export function getBeatSegments(beat: QuantumBase): Segment[] {
  if (beat.overlappingSegments && beat.overlappingSegments.length > 0) {
    return beat.overlappingSegments;
  }
  return beat.oseg ? [beat.oseg] : [];
}

/**
 * Groups contiguous beats that share the same musical section into inclusive index ranges.
 */
export function getSectionRuns(beats: readonly QuantumBase[]): SectionRun[] {
  const runs: SectionRun[] = [];
  let prevSection: QuantumBase | null | undefined = undefined;
  let hasSections = false;

  for (let i = 0; i < beats.length; i += 1) {
    const section = beats[i]?.parent?.parent ?? null;
    if (section !== null) {
      hasSections = true;
    }
    if (runs.length === 0 || section !== prevSection) {
      runs.push({ start: i, end: i });
      prevSection = section;
    } else {
      runs[runs.length - 1].end = i;
    }
  }

  return hasSections ? runs : [];
}

/**
 * Computes the centered plot bounds for the 2D Soundscape projection, capping
 * aspect ratio at 1.5:1 so clusters remain balanced on wide viewports.
 */
export function getSoundscapeBounds(
  width: number,
  height: number,
): SoundscapeBounds {
  const usableW = Math.max(0, width - SOUNDSCAPE_PADDING_PX * 2);
  const usableH = Math.max(0, height - SOUNDSCAPE_PADDING_PX * 2);
  const plotW = Math.min(usableW, usableH * 1.5);
  const plotH = Math.min(usableH, usableW * 1.5);
  const left = (width - plotW) / 2;
  const top = (height - plotH) / 2;
  return {
    left,
    top,
    width: plotW,
    height: plotH,
    cx: left + plotW / 2,
    cy: top + plotH / 2,
  };
}

/**
 * Extracts a deterministic top eigenvector from a symmetric matrix via power iteration.
 */
function powerIterationSymmetric(
  matrix: Float64Array,
  dim: number,
  seed: Float64Array,
  iterations = 40,
): { vector: Float64Array; eigenvalue: number } {
  const vec = new Float64Array(dim);
  let initNorm = 0;
  for (let i = 0; i < dim; i += 1) {
    vec[i] = seed[i];
    initNorm += vec[i] * vec[i];
  }
  initNorm = Math.sqrt(initNorm);
  if (initNorm > 0) {
    for (let i = 0; i < dim; i += 1) {
      vec[i] /= initNorm;
    }
  } else {
    vec[0] = 1;
  }

  const next = new Float64Array(dim);
  let eigenvalue = 0;

  for (let iter = 0; iter < iterations; iter += 1) {
    for (let r = 0; r < dim; r += 1) {
      let sum = 0;
      const rowOffset = r * dim;
      for (let c = 0; c < dim; c += 1) {
        sum += matrix[rowOffset + c] * vec[c];
      }
      next[r] = sum;
    }

    let normSq = 0;
    for (let i = 0; i < dim; i += 1) {
      normSq += next[i] * next[i];
    }
    const norm = Math.sqrt(normSq);
    if (norm <= 1e-12) {
      break;
    }
    for (let i = 0; i < dim; i += 1) {
      vec[i] = next[i] / norm;
    }
  }

  // Compute Rayleigh quotient and enforce deterministic sign by largest component.
  let maxAbs = -1;
  let maxSign = 1;
  for (let r = 0; r < dim; r += 1) {
    let mv = 0;
    const rowOffset = r * dim;
    for (let c = 0; c < dim; c += 1) {
      mv += matrix[rowOffset + c] * vec[c];
    }
    eigenvalue += vec[r] * mv;
    const absVal = Math.abs(vec[r]);
    if (absVal > maxAbs) {
      maxAbs = absVal;
      maxSign = vec[r] >= 0 ? 1 : -1;
    }
  }
  if (maxSign < 0) {
    for (let i = 0; i < dim; i += 1) {
      vec[i] = -vec[i];
    }
  }

  return { vector: vec, eigenvalue: Math.max(0, eigenvalue) };
}

/**
 * Normalizes a projected coordinate axis with tanh outlier compression into [-0.92, 0.92],
 * falling back to a gentle chronological spread when variance collapses.
 */
function normalizeProjectionAxis(values: Float64Array, count: number): Float32Array {
  const out = new Float32Array(count);
  if (count === 0) {
    return out;
  }
  if (count === 1) {
    out[0] = 0;
    return out;
  }

  let mean = 0;
  for (let i = 0; i < count; i += 1) {
    mean += values[i];
  }
  mean /= count;

  let varSum = 0;
  for (let i = 0; i < count; i += 1) {
    const d = values[i] - mean;
    varSum += d * d;
  }
  const std = Math.sqrt(varSum / count);

  if (std <= 1e-7) {
    for (let i = 0; i < count; i += 1) {
      out[i] = ((i / (count - 1)) * 2 - 1) * 0.4;
    }
    return out;
  }

  // Softly compress outliers past 2.6 standard deviations via tanh.
  const scaleBound = 2.6 * std;
  let minVal = Infinity;
  let maxVal = -Infinity;
  const compressed = new Float64Array(count);
  for (let i = 0; i < count; i += 1) {
    const centered = values[i] - mean;
    const val = Math.tanh(centered / scaleBound) * scaleBound;
    compressed[i] = val;
    if (val < minVal) minVal = val;
    if (val > maxVal) maxVal = val;
  }

  const span = maxVal - minVal;
  if (span <= 1e-9) {
    return out;
  }
  for (let i = 0; i < count; i += 1) {
    out[i] = (((compressed[i] - minVal) / span) * 2 - 1) * 0.92;
  }
  return out;
}

/**
 * Computes and caches a deterministic 2D PCA projection over 12-dim chroma and 3-dim
 * timbre vectors for all beats, along with a 48x48 Gaussian density grid and section clusters.
 */
export function computeSoundscapeProjection(
  beats: readonly QuantumBase[],
): SoundscapeCache {
  const cached = soundscapeCache.get(beats);
  if (cached) {
    return cached;
  }

  const count = beats.length;
  const densitySize =
    count >= 1200 ? 80 : count >= 600 ? 64 : SOUNDSCAPE_DENSITY_SIZE;
  const densityValues = new Float32Array(densitySize * densitySize);
  const densityRepBeats = new Int32Array(densitySize * densitySize).fill(-1);

  if (count === 0) {
    const empty: SoundscapeCache = {
      nx: new Float32Array(0),
      ny: new Float32Array(0),
      densitySize,
      densityValues,
      densityRepBeats,
      sectionClusters: [],
    };
    soundscapeCache.set(beats, empty);
    return empty;
  }

  const dim = 15;
  const features = new Float64Array(count * dim);
  const hasChroma = new Uint8Array(count);
  const hasTimbre = new Uint8Array(count);
  let anyChroma = false;
  let anyTimbre = false;

  for (let i = 0; i < count; i += 1) {
    const feat = extractBeatFeatureVectors(beats[i]);
    const base = i * dim;
    if (feat.hasChroma) {
      let normSq = 0;
      for (let pc = 0; pc < 12; pc += 1) {
        normSq += feat.chroma[pc] * feat.chroma[pc];
      }
      const norm = Math.sqrt(normSq);
      if (norm > 0) {
        for (let pc = 0; pc < 12; pc += 1) {
          features[base + pc] = feat.chroma[pc] / norm;
        }
        hasChroma[i] = 1;
        anyChroma = true;
      }
    }
    if (feat.hasTimbre) {
      for (let k = 0; k < 3; k += 1) {
        features[base + 12 + k] = feat.timbre[k];
      }
      hasTimbre[i] = 1;
      anyTimbre = true;
    }
  }

  let nx: Float32Array;
  let ny: Float32Array;

  if (!anyChroma && !anyTimbre) {
    // Emit a deterministic Lissajous spiral when segments are absent.
    nx = new Float32Array(count);
    ny = new Float32Array(count);
    if (count > 1) {
      for (let i = 0; i < count; i += 1) {
        const t = i / (count - 1);
        nx[i] = Math.sin(t * Math.PI * 3.0) * 0.82;
        ny[i] = Math.cos(t * Math.PI * 2.0) * 0.82;
      }
    }
  } else {
    // Z-score timbre axes across valid beats and scale to 0.55 relative weight.
    if (anyTimbre) {
      const tMean = [0, 0, 0];
      let tCount = 0;
      for (let i = 0; i < count; i += 1) {
        if (!hasTimbre[i]) continue;
        tCount += 1;
        for (let k = 0; k < 3; k += 1) {
          tMean[k] += features[i * dim + 12 + k];
        }
      }
      if (tCount > 0) {
        for (let k = 0; k < 3; k += 1) {
          tMean[k] /= tCount;
        }
        const tVar = [0, 0, 0];
        for (let i = 0; i < count; i += 1) {
          if (!hasTimbre[i]) continue;
          for (let k = 0; k < 3; k += 1) {
            const d = features[i * dim + 12 + k] - tMean[k];
            tVar[k] += d * d;
          }
        }
        const tStd = tVar.map((v) => {
          const s = Math.sqrt(v / tCount);
          return s > 1e-4 ? s : 1;
        });
        for (let i = 0; i < count; i += 1) {
          if (!hasTimbre[i]) continue;
          for (let k = 0; k < 3; k += 1) {
            const idx = i * dim + 12 + k;
            features[idx] = ((features[idx] - tMean[k]) / tStd[k]) * 0.55;
          }
        }
      }
    }

    // Mean-center all 15 feature dimensions before covariance computation.
    const mean = new Float64Array(dim);
    for (let i = 0; i < count; i += 1) {
      const base = i * dim;
      for (let d = 0; d < dim; d += 1) {
        mean[d] += features[base + d];
      }
    }
    for (let d = 0; d < dim; d += 1) {
      mean[d] /= count;
    }

    const cov = new Float64Array(dim * dim);
    for (let i = 0; i < count; i += 1) {
      const base = i * dim;
      for (let r = 0; r < dim; r += 1) {
        const dr = features[base + r] - mean[r];
        const rowOffset = r * dim;
        for (let c = r; c < dim; c += 1) {
          cov[rowOffset + c] += dr * (features[base + c] - mean[c]);
        }
      }
    }
    for (let r = 0; r < dim; r += 1) {
      for (let c = r; c < dim; c += 1) {
        const v = cov[r * dim + c] / count;
        cov[r * dim + c] = v;
        cov[c * dim + r] = v;
      }
    }

    const seed1 = new Float64Array(dim);
    const seed2 = new Float64Array(dim);
    for (let d = 0; d < dim; d += 1) {
      seed1[d] = 1 + 0.1 * Math.cos(d * 1.3);
      seed2[d] = d % 2 === 0 ? 1 : -1 + 0.1 * Math.sin(d * 1.7);
    }

    const { vector: v1, eigenvalue: lambda1 } = powerIterationSymmetric(
      cov,
      dim,
      seed1,
    );
    const deflated = new Float64Array(cov);
    for (let r = 0; r < dim; r += 1) {
      for (let c = 0; c < dim; c += 1) {
        deflated[r * dim + c] -= lambda1 * v1[r] * v1[c];
      }
    }
    const { vector: v2 } = powerIterationSymmetric(deflated, dim, seed2);

    const rawX = new Float64Array(count);
    const rawY = new Float64Array(count);
    for (let i = 0; i < count; i += 1) {
      const base = i * dim;
      let px = 0;
      let py = 0;
      for (let d = 0; d < dim; d += 1) {
        const centered = features[base + d] - mean[d];
        px += centered * v1[d];
        py += centered * v2[d];
      }
      rawX[i] = px;
      rawY[i] = py;
    }

    nx = normalizeProjectionAxis(rawX, count);
    ny = normalizeProjectionAxis(rawY, count);
  }

  // Splat beats into a 48x48 Gaussian density heatmap.
  const maxContrib = new Float32Array(densitySize * densitySize);
  const kernelRadius = 2;
  const sigmaSq = 1.4;
  for (let i = 0; i < count; i += 1) {
    const gx = ((nx[i] + 1) * 0.5) * (densitySize - 1);
    const gy = ((ny[i] + 1) * 0.5) * (densitySize - 1);
    const cx = Math.round(gx);
    const cy = Math.round(gy);
    for (let dy = -kernelRadius; dy <= kernelRadius; dy += 1) {
      const r = cy + dy;
      if (r < 0 || r >= densitySize) continue;
      for (let dx = -kernelRadius; dx <= kernelRadius; dx += 1) {
        const c = cx + dx;
        if (c < 0 || c >= densitySize) continue;
        const distSq = (gx - c) * (gx - c) + (gy - r) * (gy - r);
        const weight = Math.exp(-distSq / (2 * sigmaSq));
        const idx = r * densitySize + c;
        densityValues[idx] += weight;
        if (weight > maxContrib[idx]) {
          maxContrib[idx] = weight;
          densityRepBeats[idx] = i;
        }
      }
    }
  }

  let maxDensity = 0;
  for (let i = 0; i < densityValues.length; i += 1) {
    if (densityValues[i] > maxDensity) {
      maxDensity = densityValues[i];
    }
  }
  if (maxDensity > 0) {
    for (let i = 0; i < densityValues.length; i += 1) {
      densityValues[i] /= maxDensity;
    }
  }

  // Summarize section centroids when 2..16 contiguous sections exist.
  const sectionRuns = getSectionRuns(beats);
  const sectionClusters: SoundscapeCluster[] = [];
  if (sectionRuns.length >= 2 && sectionRuns.length <= 16) {
    for (const run of sectionRuns) {
      const len = run.end - run.start + 1;
      let sx = 0;
      let sy = 0;
      for (let i = run.start; i <= run.end; i += 1) {
        sx += nx[i];
        sy += ny[i];
      }
      const cx = sx / len;
      const cy = sy / len;
      let distSum = 0;
      for (let i = run.start; i <= run.end; i += 1) {
        distSum += Math.hypot(nx[i] - cx, ny[i] - cy);
      }
      sectionClusters.push({
        nx: cx,
        ny: cy,
        nr: clamp((distSum / len) * 1.15, 0.05, 0.35),
        repBeat: Math.floor((run.start + run.end) / 2),
      });
    }
  }

  const result: SoundscapeCache = {
    nx,
    ny,
    densitySize,
    densityValues,
    densityRepBeats,
    sectionClusters,
  };
  soundscapeCache.set(beats, result);
  return result;
}

/**
 * Places beats in normalized 2D acoustic space derived from chroma and timbre PCA.
 */
export function createSoundscapePositioner(): LayoutPositioner {
  return (data, width, height) => {
    const count = data.beats.length;
    if (count <= 0) {
      return [];
    }
    if (count === 1) {
      return [{ x: width / 2, y: height / 2 }];
    }
    const bounds = getSoundscapeBounds(width, height);
    const cache = computeSoundscapeProjection(data.beats);
    return Array.from({ length: count }, (_, i) => ({
      x: clamp(bounds.cx + cache.nx[i] * (bounds.width * 0.5), 0, width),
      y: clamp(bounds.cy + cache.ny[i] * (bounds.height * 0.5), 0, height),
    }));
  };
}

/**
 * Applies a subtle signed perpendicular bow to Soundscape edges so paired jumps separate slightly.
 */
export function createSoundscapeControlPointResolver(): LayoutEdgeControlPointResolver {
  return ({ from, to, fromIndex, toIndex }) => {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const chord = Math.hypot(dx, dy);
    const midX = (from.x + to.x) * 0.5;
    const midY = (from.y + to.y) * 0.5;
    if (chord <= 1e-4) {
      return [midX, midY];
    }
    const bow = Math.min(28, chord * 0.22);
    const sign = toIndex >= fromIndex ? -1 : 1;
    return [midX + (-dy / chord) * bow * sign, midY + (dx / chord) * bow * sign];
  };
}

/**
 * Computes plot bounds for the Topographic Energy Horizon layout.
 */
export function getHorizonBounds(width: number, height: number): HorizonBounds {
  const plotW = Math.max(0, width - HORIZON_PADDING_X_PX * 2);
  const plotH = Math.max(0, height - HORIZON_PADDING_Y_PX * 2);
  const left = (width - plotW) / 2;
  const top = (height - plotH) / 2;
  return {
    left,
    top,
    width: plotW,
    height: plotH,
    baseY: top + plotH * 0.64,
    ridgeH: plotH * 0.38,
    reflectH: plotH * 0.22,
  };
}

/**
 * Normalizes a numeric series into [0, 1] using 5th-95th percentile clamping.
 */
function normalizePercentileSeries(
  raw: Float64Array,
  valid: Uint8Array,
  count: number,
  fallback = 0.5,
): Float32Array {
  const validValues: number[] = [];
  for (let i = 0; i < count; i += 1) {
    if (valid[i]) {
      validValues.push(raw[i]);
    }
  }
  const out = new Float32Array(count);
  if (validValues.length === 0) {
    out.fill(fallback);
    return out;
  }
  validValues.sort((a, b) => a - b);
  const loIdx = Math.floor((validValues.length - 1) * 0.05);
  const hiIdx = Math.ceil((validValues.length - 1) * 0.95);
  const lo = validValues[loIdx];
  const hi = validValues[hiIdx];
  const span = hi - lo;

  for (let i = 0; i < count; i += 1) {
    if (!valid[i]) {
      out[i] = fallback;
    } else if (span <= 1e-6) {
      out[i] = fallback;
    } else {
      out[i] = clamp((raw[i] - lo) / span, 0, 1);
    }
  }
  return out;
}

/**
 * Applies three passes of a symmetric box filter to smooth a series in place.
 */
function smoothSeriesBoxFilter(values: Float32Array, radius: number): Float32Array {
  const count = values.length;
  if (count <= 2 || radius <= 0) {
    return values;
  }
  let current = new Float32Array(values);
  let next = new Float32Array(count);
  for (let pass = 0; pass < 3; pass += 1) {
    for (let i = 0; i < count; i += 1) {
      const start = Math.max(0, i - radius);
      const end = Math.min(count - 1, i + radius);
      let sum = 0;
      for (let j = start; j <= end; j += 1) {
        sum += current[j];
      }
      next[i] = sum / (end - start + 1);
    }
    const swap = current;
    current = next;
    next = swap;
  }
  return current;
}

/**
 * Extracts and caches smoothed loudness/brightness elevation curves and section tick indices.
 */
export function computeHorizonProfile(
  beats: readonly QuantumBase[],
): HorizonProfile {
  const cached = horizonCache.get(beats);
  if (cached) {
    return cached;
  }

  const count = beats.length;
  if (count === 0) {
    const empty: HorizonProfile = {
      energy: new Float32Array(0),
      brightness: new Float32Array(0),
      sectionBoundaries: [],
    };
    horizonCache.set(beats, empty);
    return empty;
  }

  const rawLoudness = new Float64Array(count);
  const validLoudness = new Uint8Array(count);
  const rawBrightness = new Float64Array(count);
  const validBrightness = new Uint8Array(count);

  for (let i = 0; i < count; i += 1) {
    const segs = getBeatSegments(beats[i]);
    let loudSum = 0;
    let loudWeight = 0;
    let brightSum = 0;
    let brightWeight = 0;

    for (const seg of segs) {
      const w =
        typeof seg.duration === "number" &&
        Number.isFinite(seg.duration) &&
        seg.duration > 0
          ? seg.duration
          : 1;
      const loud =
        typeof seg.loudness_max === "number" && Number.isFinite(seg.loudness_max)
          ? seg.loudness_max
          : typeof seg.loudness_start === "number" &&
              Number.isFinite(seg.loudness_start)
            ? seg.loudness_start
            : seg.timbre &&
                seg.timbre.length >= 1 &&
                Number.isFinite(seg.timbre[0])
              ? seg.timbre[0]
              : null;
      if (loud !== null) {
        loudSum += loud * w;
        loudWeight += w;
      }
      if (
        seg.timbre &&
        seg.timbre.length >= 2 &&
        Number.isFinite(seg.timbre[1])
      ) {
        brightSum += seg.timbre[1] * w;
        brightWeight += w;
      }
    }

    if (loudWeight > 0) {
      rawLoudness[i] = loudSum / loudWeight;
      validLoudness[i] = 1;
    }
    if (brightWeight > 0) {
      rawBrightness[i] = brightSum / brightWeight;
      validBrightness[i] = 1;
    }
  }

  const normLoud = normalizePercentileSeries(rawLoudness, validLoudness, count);
  const normBright = normalizePercentileSeries(
    rawBrightness,
    validBrightness,
    count,
  );
  const rawEnergy = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    rawEnergy[i] = clamp(0.78 * normLoud[i] + 0.22 * normBright[i], 0, 1);
  }

  const radius = clamp(Math.round(count / 120), 1, 4);
  const energy = smoothSeriesBoxFilter(rawEnergy, radius);
  const brightness = smoothSeriesBoxFilter(normBright, radius);

  const sectionRuns = getSectionRuns(beats);
  const sectionBoundaries = sectionRuns.slice(1).map((run) => run.start);

  const profile: HorizonProfile = {
    energy,
    brightness,
    sectionBoundaries,
  };
  horizonCache.set(beats, profile);
  return profile;
}

/**
 * Places beats along the smoothed energy ridge crest in the Horizon layout.
 */
export function createHorizonPositioner(): LayoutPositioner {
  return (data, width, height) => {
    const count = data.beats.length;
    if (count <= 0) {
      return [];
    }
    const bounds = getHorizonBounds(width, height);
    if (count === 1) {
      return [{ x: bounds.left + bounds.width / 2, y: bounds.baseY }];
    }
    const profile = computeHorizonProfile(data.beats);
    return Array.from({ length: count }, (_, i) => {
      const t = i / (count - 1);
      return {
        x: bounds.left + t * bounds.width,
        y: clamp(
          bounds.baseY - (0.08 + 0.92 * profile.energy[i]) * bounds.ridgeH,
          0,
          height,
        ),
      };
    });
  };
}

/**
 * Routes forward Horizon branches above the terrain ridge and backward branches
 * beneath the horizon baseline through the reflection.
 */
export function createHorizonControlPointResolver(): LayoutEdgeControlPointResolver {
  return ({ edge, from, to, fromIndex, toIndex, center }) => {
    const width = center.x * 2;
    const height = center.y * 2;
    const bounds = getHorizonBounds(width, height);
    const midX = (from.x + to.x) * 0.5;
    const span = Math.abs(to.x - from.x);
    const forward =
      edge !== null ? edge.dest.which >= edge.src.which : toIndex >= fromIndex;

    if (forward) {
      const highestY = Math.min(from.y, to.y);
      const lift = Math.min(
        Math.max(4, highestY - 8),
        Math.max(22, span * 0.38),
      );
      return [midX, Math.max(6, highestY - lift)];
    }

    const lowestY = Math.max(bounds.baseY, from.y, to.y);
    const dip = Math.min(
      Math.max(4, height - 8 - lowestY),
      Math.max(24, span * 0.38),
    );
    return [midX, Math.min(Math.max(6, height - 6), lowestY + dip)];
  };
}

/**
 * Builds a compact signature of active loop edges so Fingerprint caches resize calls
 * while re-folding when thresholds or edge deletions change.
 */
function buildFingerprintEdgeSignature(edges: readonly Edge[]): string {
  let activeCount = 0;
  let hash = 2166136261;
  for (let i = 0; i < edges.length; i += 1) {
    const edge = edges[i];
    if (edge.deleted) {
      continue;
    }
    activeCount += 1;
    hash ^= edge.id;
    hash = Math.imul(hash, 16777619);
    hash ^= edge.src.which;
    hash = Math.imul(hash, 16777619);
    hash ^= edge.dest.which;
    hash = Math.imul(hash, 16777619);
  }
  return `${activeCount}:${hash >>> 0}`;
}

/**
 * Computes a deterministic spring-embedded loop topology where the sequential beat spine
 * folds along active branch edges.
 */
export function computeFingerprintLayout(
  beats: readonly QuantumBase[],
  edges: readonly Edge[],
): FingerprintCache {
  const signature = buildFingerprintEdgeSignature(edges);
  const existing = fingerprintCache.get(beats);
  if (existing && existing.signature === signature) {
    return existing.cache;
  }

  const count = beats.length;
  if (count === 0) {
    const empty: FingerprintCache = {
      nx: new Float32Array(0),
      ny: new Float32Array(0),
      knotIntensity: new Float32Array(0),
    };
    fingerprintCache.set(beats, { signature, cache: empty });
    return empty;
  }
  if (count === 1) {
    const single: FingerprintCache = {
      nx: new Float32Array([0]),
      ny: new Float32Array([0]),
      knotIntensity: new Float32Array([0]),
    };
    fingerprintCache.set(beats, { signature, cache: single });
    return single;
  }
  if (count === 2) {
    const pair: FingerprintCache = {
      nx: new Float32Array([-0.6, 0.6]),
      ny: new Float32Array([0, 0]),
      knotIntensity: new Float32Array([0, 0]),
    };
    fingerprintCache.set(beats, { signature, cache: pair });
    return pair;
  }

  const px = new Float64Array(count);
  const py = new Float64Array(count);
  for (let i = 0; i < count; i += 1) {
    const angle = (i / count) * Math.PI * 2 - Math.PI / 2;
    px[i] = Math.cos(angle);
    py[i] = Math.sin(angle);
  }

  // Collect active non-adjacent edges ordered by lowest distance, capped for speed.
  const activeEdges: Edge[] = [];
  let maxDist = 0;
  for (const edge of edges) {
    if (edge.deleted) {
      continue;
    }
    const src = edge.src.which;
    const dest = edge.dest.which;
    if (
      src < 0 ||
      src >= count ||
      dest < 0 ||
      dest >= count ||
      Math.abs(dest - src) <= 2
    ) {
      continue;
    }
    activeEdges.push(edge);
    if (edge.distance > maxDist) {
      maxDist = edge.distance;
    }
  }
  activeEdges.sort((a, b) => a.distance - b.distance || a.id - b.id);
  const usedEdges =
    activeEdges.length > FINGERPRINT_MAX_EDGES
      ? activeEdges.slice(0, FINGERPRINT_MAX_EDGES)
      : activeEdges;

  const degrees = new Float64Array(count);
  for (const edge of usedEdges) {
    degrees[edge.src.which] += 1;
    degrees[edge.dest.which] += 1;
  }

  const lSeq = ((2 * Math.PI) / count) * 1.15;
  const lEdge = Math.max(0.06, lSeq * 2.5);
  const kSeq = 0.65;
  const kBend = 0.18;
  const fx = new Float64Array(count);
  const fy = new Float64Array(count);
  const cellSize = 0.32;
  const repStrength = 0.012 / Math.sqrt(count);
  const globalStep = Math.max(1, Math.ceil(count / 48));

  for (let iter = 0; iter < FINGERPRINT_ITERATIONS; iter += 1) {
    fx.fill(0);
    fy.fill(0);

    // 1. Sequential elastic backbone + 2-hop bending stiffness.
    for (let i = 0; i < count - 1; i += 1) {
      const dx = px[i + 1] - px[i];
      const dy = py[i + 1] - py[i];
      const dist = Math.hypot(dx, dy) || 1e-6;
      const f = (kSeq * (dist - lSeq)) / dist;
      fx[i] += dx * f;
      fy[i] += dy * f;
      fx[i + 1] -= dx * f;
      fy[i + 1] -= dy * f;

      if (i + 2 < count) {
        const bdx = px[i + 2] - px[i];
        const bdy = py[i + 2] - py[i];
        const bdist = Math.hypot(bdx, bdy) || 1e-6;
        const bf = (kBend * (bdist - lSeq * 2)) / bdist;
        fx[i] += bdx * bf;
        fy[i] += bdy * bf;
        fx[i + 2] -= bdx * bf;
        fy[i + 2] -= bdy * bf;
      }
    }

    // 2. Branch attraction springs pull similar sections into folds/loops.
    for (const edge of usedEdges) {
      const a = edge.src.which;
      const b = edge.dest.which;
      const dx = px[b] - px[a];
      const dy = py[b] - py[a];
      const dist = Math.hypot(dx, dy) || 1e-6;
      const sim = maxDist > 0 ? 1 - edge.distance / maxDist : 1;
      const maxDeg = Math.max(1, degrees[a], degrees[b]);
      const kEdge = (0.2 * (0.4 + 0.6 * sim)) / Math.sqrt(maxDeg);
      const f = (kEdge * (dist - lEdge)) / dist;
      fx[a] += dx * f;
      fy[a] += dy * f;
      fx[b] -= dx * f;
      fy[b] -= dy * f;
    }

    // 3. Repulsion (exact for small tracks, spatial hash + global stride for large tracks).
    if (count <= 180) {
      for (let i = 0; i < count; i += 1) {
        for (let j = i + 1; j < count; j += 1) {
          const dx = px[i] - px[j];
          const dy = py[i] - py[j];
          const distSq = dx * dx + dy * dy + 1e-4;
          const f = repStrength / distSq;
          const rx = dx * f;
          const ry = dy * f;
          fx[i] += rx;
          fy[i] += ry;
          fx[j] -= rx;
          fy[j] -= ry;
        }
      }
    } else {
      const grid = new Map<string, number[]>();
      for (let i = 0; i < count; i += 1) {
        const gx = Math.floor(px[i] / cellSize);
        const gy = Math.floor(py[i] / cellSize);
        const key = `${gx},${gy}`;
        let bucket = grid.get(key);
        if (!bucket) {
          bucket = [];
          grid.set(key, bucket);
        }
        bucket.push(i);
      }

      for (let i = 0; i < count; i += 1) {
        const gx = Math.floor(px[i] / cellSize);
        const gy = Math.floor(py[i] / cellSize);
        for (let ox = -1; ox <= 1; ox += 1) {
          for (let oy = -1; oy <= 1; oy += 1) {
            const bucket = grid.get(`${gx + ox},${gy + oy}`);
            if (!bucket) continue;
            for (const j of bucket) {
              if (j <= i) continue;
              const dx = px[i] - px[j];
              const dy = py[i] - py[j];
              const distSq = dx * dx + dy * dy + 1e-4;
              const f = repStrength / distSq;
              fx[i] += dx * f;
              fy[i] += dy * f;
              fx[j] -= dx * f;
              fy[j] -= dy * f;
            }
          }
        }
        for (let j = i % globalStep; j < count; j += globalStep) {
          if (j === i) continue;
          const dx = px[i] - px[j];
          const dy = py[i] - py[j];
          const distSq = dx * dx + dy * dy + 0.04;
          const f = (repStrength * globalStep * 0.35) / distSq;
          fx[i] += dx * f;
          fy[i] += dy * f;
        }
      }
    }

    // 4. Centering gravity + cooled displacement clamp.
    const step = 0.16 * (1 - iter / 70);
    const maxDisp = 0.12 * (1 - iter / 75);
    for (let i = 0; i < count; i += 1) {
      fx[i] -= px[i] * 0.012;
      fy[i] -= py[i] * 0.012;
      let dx = fx[i] * step;
      let dy = fy[i] * step;
      const disp = Math.hypot(dx, dy);
      if (disp > maxDisp && disp > 0) {
        const scale = maxDisp / disp;
        dx *= scale;
        dy *= scale;
      }
      px[i] += dx;
      py[i] += dy;
    }
  }

  // Center and uniformly normalize into [-0.92, 0.92] preserving aspect ratio.
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < count; i += 1) {
    if (px[i] < minX) minX = px[i];
    if (px[i] > maxX) maxX = px[i];
    if (py[i] < minY) minY = py[i];
    if (py[i] > maxY) maxY = py[i];
  }
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const halfSpan = Math.max(maxX - minX, maxY - minY, 1e-6) * 0.5;

  const nx = new Float32Array(count);
  const ny = new Float32Array(count);
  let maxDeg = 0;
  for (let i = 0; i < count; i += 1) {
    nx[i] = ((px[i] - cx) / halfSpan) * 0.92;
    ny[i] = ((py[i] - cy) / halfSpan) * 0.92;
    if (degrees[i] > maxDeg) maxDeg = degrees[i];
  }

  const knotIntensity = new Float32Array(count);
  if (maxDeg > 0) {
    for (let i = 0; i < count; i += 1) {
      knotIntensity[i] = degrees[i] / maxDeg;
    }
  }

  const result: FingerprintCache = { nx, ny, knotIntensity };
  fingerprintCache.set(beats, { signature, cache: result });
  return result;
}

/**
 * Places beats along the folded loop topology in a centered square bounding box.
 */
export function createFingerprintPositioner(): LayoutPositioner {
  return (data, width, height) => {
    const count = data.beats.length;
    if (count <= 0) {
      return [];
    }
    if (count === 1) {
      return [{ x: width / 2, y: height / 2 }];
    }
    const side = Math.max(0, Math.min(width, height) - FINGERPRINT_PADDING_PX * 2);
    const halfSide = side * 0.5;
    const cx = width * 0.5;
    const cy = height * 0.5;
    const cache = computeFingerprintLayout(data.beats, data.edges);
    return Array.from({ length: count }, (_, i) => ({
      x: clamp(cx + cache.nx[i] * halfSide, 0, width),
      y: clamp(cy + cache.ny[i] * halfSide, 0, height),
    }));
  };
}

/**
 * Applies a gentle perpendicular bow to Fingerprint edges to avoid overlapping the folded spine.
 */
export function createFingerprintControlPointResolver(): LayoutEdgeControlPointResolver {
  return ({ from, to, fromIndex, toIndex }) => {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const chord = Math.hypot(dx, dy);
    const midX = (from.x + to.x) * 0.5;
    const midY = (from.y + to.y) * 0.5;
    if (chord <= 1e-4) {
      return [midX, midY];
    }
    const bow = Math.min(26, chord * 0.18);
    const sign = toIndex >= fromIndex ? 1 : -1;
    return [midX + (-dy / chord) * bow * sign, midY + (dx / chord) * bow * sign];
  };
}

/**
 * Computes the centered circular radar bounds for the Harmonic Constellation layout.
 */
export function getConstellationBounds(
  width: number,
  height: number,
): ConstellationBounds {
  return {
    cx: width * 0.5,
    cy: height * 0.5,
    outerRadius: Math.max(0, Math.min(width, height) * 0.42 - 14),
  };
}

/**
 * Maps each beat onto the Circle-of-Fifths wheel by squared chroma centroid and coherence,
 * accumulating normalized total presence for each of the 12 pitch classes.
 */
export function computeConstellationData(
  beats: readonly QuantumBase[],
): ConstellationData {
  const cached = constellationCache.get(beats);
  if (cached) {
    return cached;
  }

  const count = beats.length;
  const pitchTotals = new Float32Array(12);
  if (count === 0) {
    const empty: ConstellationData = {
      nx: new Float32Array(0),
      ny: new Float32Array(0),
      coherence: new Float32Array(0),
      pitchTotals,
    };
    constellationCache.set(beats, empty);
    return empty;
  }

  const nx = new Float32Array(count);
  const ny = new Float32Array(count);
  const coherenceArr = new Float32Array(count);

  for (let i = 0; i < count; i += 1) {
    const segs = getBeatSegments(beats[i]);
    const chroma = new Float64Array(12);
    let hasChroma = false;

    for (const seg of segs) {
      if (!seg.pitches || seg.pitches.length < 12) {
        continue;
      }
      const w =
        typeof seg.duration === "number" &&
        Number.isFinite(seg.duration) &&
        seg.duration > 0
          ? seg.duration
          : 1;
      for (let pc = 0; pc < 12; pc += 1) {
        const val = seg.pitches[pc];
        if (typeof val === "number" && Number.isFinite(val) && val > 0) {
          chroma[pc] += val * w;
          hasChroma = true;
        }
      }
    }

    const timeRatio = count > 1 ? i / (count - 1) : 0.5;
    let vx = 0;
    let vy = 0;
    let wSum = 0;

    if (hasChroma) {
      for (let pc = 0; pc < 12; pc += 1) {
        const val = chroma[pc];
        if (val <= 0) continue;
        const fifthsPos = (pc * 7) % 12;
        pitchTotals[fifthsPos] += val;
        const w = val * val;
        const angle = (fifthsPos / 12) * Math.PI * 2 - Math.PI / 2;
        vx += w * Math.cos(angle);
        vy += w * Math.sin(angle);
        wSum += w;
      }
    }

    if (wSum > 0) {
      const coherence = clamp(Math.hypot(vx, vy) / wSum, 0, 1);
      const angle = Math.atan2(vy, vx);
      const rNorm = clamp(0.14 + 0.5 * coherence + 0.28 * timeRatio, 0.1, 0.92);
      nx[i] = Math.cos(angle) * rNorm;
      ny[i] = Math.sin(angle) * rNorm;
      coherenceArr[i] = coherence;
    } else {
      const angle = (i / Math.max(1, count)) * Math.PI * 2 - Math.PI / 2;
      const rNorm = 0.22 + 0.58 * timeRatio;
      nx[i] = Math.cos(angle) * rNorm;
      ny[i] = Math.sin(angle) * rNorm;
      coherenceArr[i] = 0;
    }
  }

  let maxPitch = 0;
  for (let k = 0; k < 12; k += 1) {
    if (pitchTotals[k] > maxPitch) {
      maxPitch = pitchTotals[k];
    }
  }
  if (maxPitch > 0) {
    for (let k = 0; k < 12; k += 1) {
      pitchTotals[k] /= maxPitch;
    }
  }

  const result: ConstellationData = {
    nx,
    ny,
    coherence: coherenceArr,
    pitchTotals,
  };
  constellationCache.set(beats, result);
  return result;
}

/**
 * Positions beats on the Circle-of-Fifths wheel according to their harmonic centroid.
 */
export function createConstellationPositioner(): LayoutPositioner {
  return (data, width, height) => {
    const count = data.beats.length;
    if (count <= 0) {
      return [];
    }
    const bounds = getConstellationBounds(width, height);
    if (count === 1) {
      return [{ x: bounds.cx, y: bounds.cy }];
    }
    const cache = computeConstellationData(data.beats);
    return Array.from({ length: count }, (_, i) => ({
      x: clamp(bounds.cx + cache.nx[i] * bounds.outerRadius, 0, width),
      y: clamp(bounds.cy + cache.ny[i] * bounds.outerRadius, 0, height),
    }));
  };
}

/**
 * Curves Constellation branch arcs inward toward the wheel center with a light perpendicular offset.
 */
export function createConstellationControlPointResolver(): LayoutEdgeControlPointResolver {
  return ({ from, to, fromIndex, toIndex, center }) => {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const chord = Math.hypot(dx, dy);
    const midX = (from.x + to.x) * 0.5;
    const midY = (from.y + to.y) * 0.5;
    const pulledX = midX + (center.x - midX) * 0.35;
    const pulledY = midY + (center.y - midY) * 0.35;
    if (chord <= 1e-4) {
      return [pulledX, pulledY];
    }
    const bow = Math.min(20, chord * 0.14);
    const sign = toIndex >= fromIndex ? 1 : -1;
    return [
      pulledX + (-dy / chord) * bow * sign,
      pulledY + (dx / chord) * bow * sign,
    ];
  };
}

/**
 * Computes plot bounds for the measure-aligned Phrase Tapestry grid, reserving left
 * margin space for bar index labels.
 */
export function getTapestryBounds(
  width: number,
  height: number,
): TapestryBounds {
  const plotW = Math.max(0, width - TAPESTRY_PADDING_X_PX * 2);
  const plotH = Math.max(0, height - TAPESTRY_PADDING_Y_PX * 2);
  return {
    left: (width - plotW) * 0.5,
    top: (height - plotH) * 0.5,
    width: plotW,
    height: plotH,
  };
}

/**
 * Groups beats into measure-aligned phrase rows (`TapestryLayout`), inferring meter
 * from real `beat.parent` bars when present or falling back to 4-beat measures.
 */
export function computeTapestryLayout(
  beats: readonly QuantumBase[],
): TapestryLayout {
  const cached = tapestryCache.get(beats);
  if (cached) {
    return cached;
  }

  const count = beats.length;
  if (count === 0) {
    const empty: TapestryLayout = {
      rowCount: 0,
      barsPerRow: 1,
      beatsPerBar: 4,
      row: new Int32Array(0),
      colFloat: new Float32Array(0),
      isDownbeat: new Uint8Array(0),
      barIndex: new Int32Array(0),
      rowStartBar: new Int32Array(0),
      rowSectionIndex: new Int32Array(0),
    };
    tapestryCache.set(beats, empty);
    return empty;
  }

  // Group contiguous beats that share a bar parent.
  const barRuns: Array<{ start: number; len: number }> = [];
  let prevBar: QuantumBase | null | undefined = undefined;
  let hasBars = false;
  for (let i = 0; i < count; i += 1) {
    const bar = beats[i]?.parent ?? null;
    if (bar !== null) {
      hasBars = true;
    }
    if (barRuns.length === 0 || bar !== prevBar) {
      barRuns.push({ start: i, len: 1 });
      prevBar = bar;
    } else {
      barRuns[barRuns.length - 1].len += 1;
    }
  }

  const useRealBars =
    hasBars && (barRuns.length >= 2 || barRuns[0].len <= 12);

  let beatsPerBar = 4;
  let bars: Array<{ start: number; len: number }>;

  if (useRealBars) {
    bars = barRuns;
    const validLengths = barRuns
      .map((b) => b.len)
      .filter((len) => len >= 2 && len <= 12)
      .sort((a, b) => a - b);
    if (validLengths.length >= 2) {
      const median = validLengths[Math.floor(validLengths.length / 2)];
      beatsPerBar = clamp(median, 2, 8);
    }
  } else {
    bars = [];
    for (let i = 0; i < count; i += beatsPerBar) {
      bars.push({ start: i, len: Math.min(beatsPerBar, count - i) });
    }
  }

  const totalBars = bars.length;
  const barsPerRow =
    totalBars <= 4
      ? Math.max(1, totalBars)
      : totalBars <= 32
        ? 4
        : totalBars <= 96
          ? 8
          : 16;
  const rowCount = Math.max(1, Math.ceil(totalBars / barsPerRow));

  const row = new Int32Array(count);
  const colFloat = new Float32Array(count);
  const isDownbeat = new Uint8Array(count);
  const barIndex = new Int32Array(count);
  const rowStartBar = new Int32Array(rowCount);
  const rowSectionIndex = new Int32Array(rowCount);

  for (let b = 0; b < totalBars; b += 1) {
    const r = Math.floor(b / barsPerRow);
    const barInRow = b % barsPerRow;
    const { start, len } = bars[b];
    if (barInRow === 0) {
      rowStartBar[r] = b + 1;
    }
    for (let k = 0; k < len; k += 1) {
      const idx = start + k;
      row[idx] = r;
      colFloat[idx] = useRealBars
        ? barInRow + k / Math.max(1, len)
        : barInRow + k / beatsPerBar;
      isDownbeat[idx] = k === 0 ? 1 : 0;
      barIndex[idx] = b;
    }
  }

  // Track section index per row so alternating bands reflect phrase/section blocks.
  const sectionRuns = getSectionRuns(beats);
  const beatSection = new Int32Array(count);
  for (let s = 0; s < sectionRuns.length; s += 1) {
    const run = sectionRuns[s];
    for (let i = run.start; i <= run.end; i += 1) {
      beatSection[i] = s;
    }
  }
  for (let r = 0; r < rowCount; r += 1) {
    const firstBar = r * barsPerRow;
    const firstBeat = bars[firstBar]?.start ?? 0;
    rowSectionIndex[r] = sectionRuns.length > 0 ? beatSection[firstBeat] : r;
  }

  const layout: TapestryLayout = {
    rowCount,
    barsPerRow,
    beatsPerBar,
    row,
    colFloat,
    isDownbeat,
    barIndex,
    rowStartBar,
    rowSectionIndex,
  };
  tapestryCache.set(beats, layout);
  return layout;
}

/**
 * Places beats onto vertically aligned measure columns across stacked phrase rows.
 */
export function createTapestryPositioner(): LayoutPositioner {
  return (data, width, height) => {
    const count = data.beats.length;
    if (count <= 0) {
      return [];
    }
    const bounds = getTapestryBounds(width, height);
    const layout = computeTapestryLayout(data.beats);
    const barW = bounds.width / Math.max(1, layout.barsPerRow);
    const slotOffset = barW / (layout.beatsPerBar * 2);
    const rowH = bounds.height / Math.max(1, layout.rowCount);

    return Array.from({ length: count }, (_, i) => ({
      x: clamp(bounds.left + layout.colFloat[i] * barW + slotOffset, 0, width),
      y: clamp(bounds.top + (layout.row[i] + 0.5) * rowH, 0, height),
    }));
  };
}

/**
 * Separates forward and backward Tapestry branch curves: same-row jumps arc above
 * or below their staff, while cross-row jumps bow right or left.
 */
export function createTapestryControlPointResolver(): LayoutEdgeControlPointResolver {
  return ({ from, to, fromIndex, toIndex }) => {
    const midX = (from.x + to.x) * 0.5;
    const midY = (from.y + to.y) * 0.5;
    const forward = toIndex >= fromIndex;
    if (Math.abs(from.y - to.y) < 2) {
      const lift = Math.min(26, Math.max(12, Math.abs(to.x - from.x) * 0.25));
      return [midX, midY + (forward ? -lift : lift)];
    }
    const offsetX = Math.min(32, Math.max(14, Math.abs(to.y - from.y) * 0.22));
    return [midX + (forward ? offsetX : -offsetX), midY];
  };
}

/**
 * Computes plot bounds for the Section Metro Map, reserving left margin space for
 * transit line badges.
 */
export function getMetroBounds(width: number, height: number): MetroBounds {
  const plotW = Math.max(0, width - METRO_PADDING_X_PX * 2);
  const plotH = Math.max(0, height - METRO_PADDING_Y_PX * 2);
  return {
    left: (width - plotW) * 0.5,
    top: (height - plotH) * 0.5,
    width: plotW,
    height: plotH,
  };
}

/**
 * Groups beats into colored section transit lines (`MetroLayout`), merging excessive
 * sections into 8 lines or chunking unsegmented tracks evenly.
 */
export function computeMetroLayout(
  beats: readonly QuantumBase[],
): MetroLayout {
  const cached = metroCache.get(beats);
  if (cached) {
    return cached;
  }

  const count = beats.length;
  if (count === 0) {
    const empty: MetroLayout = {
      lines: [],
      maxLineBeats: 0,
      beatLine: new Int32Array(0),
      beatPosInLine: new Int32Array(0),
    };
    metroCache.set(beats, empty);
    return empty;
  }

  const sectionRuns = getSectionRuns(beats);
  let ranges: SectionRun[];

  if (sectionRuns.length >= 2 && sectionRuns.length <= 10) {
    ranges = sectionRuns;
  } else if (sectionRuns.length > 10) {
    // Merge consecutive sections evenly into 8 legible transit lines.
    const targetLines = 8;
    const grouped: SectionRun[] = [];
    for (let s = 0; s < sectionRuns.length; s += 1) {
      const lineIdx = Math.min(
        targetLines - 1,
        Math.floor((s / sectionRuns.length) * targetLines),
      );
      if (!grouped[lineIdx]) {
        grouped[lineIdx] = {
          start: sectionRuns[s].start,
          end: sectionRuns[s].end,
        };
      } else {
        grouped[lineIdx].end = sectionRuns[s].end;
      }
    }
    ranges = grouped.filter(Boolean);
  } else {
    const lineCount =
      count < 6 ? 1 : Math.max(2, Math.min(6, Math.ceil(count / 32)));
    ranges = [];
    for (let l = 0; l < lineCount; l += 1) {
      const start = Math.floor((l * count) / lineCount);
      const end = Math.floor(((l + 1) * count) / lineCount) - 1;
      if (end >= start) {
        ranges.push({ start, end });
      }
    }
  }

  const beatLine = new Int32Array(count);
  const beatPosInLine = new Int32Array(count);
  let maxLineBeats = 0;

  const lines: MetroLine[] = ranges.map((range, idx) => {
    const lineLen = range.end - range.start + 1;
    if (lineLen > maxLineBeats) {
      maxLineBeats = lineLen;
    }
    for (let i = range.start; i <= range.end; i += 1) {
      beatLine[i] = idx;
      beatPosInLine[i] = i - range.start;
    }
    return {
      start: range.start,
      end: range.end,
      count: lineLen,
      hue: METRO_LINE_HUES[idx % METRO_LINE_HUES.length],
      label: `S${idx + 1}`,
    };
  });

  const layout: MetroLayout = {
    lines,
    maxLineBeats,
    beatLine,
    beatPosInLine,
  };
  metroCache.set(beats, layout);
  return layout;
}

/**
 * Positions beats horizontally along their section's proportional transit rail.
 */
export function createMetroPositioner(): LayoutPositioner {
  return (data, width, height) => {
    const count = data.beats.length;
    if (count <= 0) {
      return [];
    }
    const bounds = getMetroBounds(width, height);
    const layout = computeMetroLayout(data.beats);
    const lineCount = layout.lines.length;
    const maxBeats = Math.max(1, layout.maxLineBeats);

    return Array.from({ length: count }, (_, i) => {
      const lineIdx = layout.beatLine[i];
      const line = layout.lines[lineIdx];
      const posInLine = layout.beatPosInLine[i];
      const y =
        lineCount <= 1
          ? bounds.top + bounds.height * 0.5
          : bounds.top + (lineIdx / (lineCount - 1)) * bounds.height;
      const spanRatio = Math.max(0.35, line.count / maxBeats);
      const lineSpan = spanRatio * bounds.width;
      const x =
        line.count <= 1
          ? bounds.left + lineSpan * 0.5
          : bounds.left + (posInLine / (line.count - 1)) * lineSpan;
      return {
        x: clamp(x, 0, width),
        y: clamp(y, 0, height),
      };
    });
  };
}

/**
 * Separates forward and backward Metro transfer curves: same-line branches arc
 * above or below the rail, while cross-line transfers bow right or left.
 */
export function createMetroControlPointResolver(): LayoutEdgeControlPointResolver {
  return ({ from, to, fromIndex, toIndex }) => {
    const midX = (from.x + to.x) * 0.5;
    const midY = (from.y + to.y) * 0.5;
    const forward = toIndex >= fromIndex;
    if (Math.abs(from.y - to.y) < 2) {
      const lift = Math.min(34, Math.max(14, Math.abs(to.x - from.x) * 0.28));
      return [midX, midY + (forward ? -lift : lift)];
    }
    const offsetX = Math.min(36, Math.max(14, Math.abs(to.y - from.y) * 0.25));
    return [midX + (forward ? offsetX : -offsetX), midY];
  };
}

// ============================================================================
// Rhythm Highway
// ============================================================================

export const HIGHWAY_LANE_COUNT = 6;
export const HIGHWAY_BEHIND_BEATS = 3;
export const HIGHWAY_AHEAD_BEATS = 24;
export const HIGHWAY_LANE_LABELS = [
  "C/G",
  "D/A",
  "E/B",
  "F♯/D♭",
  "A♭/E♭",
  "B♭/F",
] as const;
export const HIGHWAY_LANE_HUES = [194, 146, 46, 12, 316, 266] as const;

export type HighwayBounds = {
  cx: number;
  topY: number;
  hitY: number;
  bottomY: number;
  topHalfW: number;
  bottomHalfW: number;
};

export type HighwayLayout = {
  lanes: Uint8Array;
  energy: Float32Array;
  isDownbeat: Uint8Array;
};

export type HighwayProjectedNote = {
  x: number;
  y: number;
  scale: number;
  laneWidth: number;
  depth: number;
  visible: boolean;
};

/**
 * Computes perspective trapezoid bounds for the Rhythm Highway deck.
 */
export function getHighwayBounds(width: number, height: number): HighwayBounds {
  const topY = Math.min(Math.max(36, height * 0.14), Math.max(36, height - 80));
  const bottomY = Math.max(topY + 40, height - 28);
  const hitY = topY + (bottomY - topY) * 0.84;
  const bottomHalfW = Math.max(48, Math.min(width * 0.41, 290));
  const topHalfW = Math.max(24, bottomHalfW * 0.23);
  return {
    cx: width * 0.5,
    topY,
    hitY,
    bottomY,
    topHalfW,
    bottomHalfW,
  };
}

/**
 * Assigns each beat to one of 6 harmonic Circle-of-Fifths lanes plus energy and downbeat flags.
 */
export function computeHighwayLayout(
  beats: readonly QuantumBase[],
): HighwayLayout {
  const cached = highwayCache.get(beats);
  if (cached) {
    return cached;
  }

  const count = beats.length;
  const lanes = new Uint8Array(count);
  const profile = computeHorizonProfile(beats);
  const tapestry = computeTapestryLayout(beats);

  for (let i = 0; i < count; i += 1) {
    const segs = getBeatSegments(beats[i]);
    const chroma = new Float64Array(12);
    let hasChroma = false;

    for (const seg of segs) {
      if (!seg.pitches || seg.pitches.length < 12) {
        continue;
      }
      const w =
        typeof seg.duration === "number" &&
        Number.isFinite(seg.duration) &&
        seg.duration > 0
          ? seg.duration
          : 1;
      for (let pc = 0; pc < 12; pc += 1) {
        const val = seg.pitches[pc];
        if (typeof val === "number" && Number.isFinite(val) && val > 0) {
          chroma[pc] += val * w;
          hasChroma = true;
        }
      }
    }

    if (hasChroma) {
      let bestPc = 0;
      let bestVal = -1;
      for (let pc = 0; pc < 12; pc += 1) {
        if (chroma[pc] > bestVal) {
          bestVal = chroma[pc];
          bestPc = pc;
        }
      }
      const fifthsPos = (bestPc * 7) % 12;
      lanes[i] = Math.floor(fifthsPos / 2) % HIGHWAY_LANE_COUNT;
    } else {
      lanes[i] = i % HIGHWAY_LANE_COUNT;
    }
  }

  const layout: HighwayLayout = {
    lanes,
    energy: profile.energy,
    isDownbeat: tapestry.isDownbeat,
  };
  highwayCache.set(beats, layout);
  return layout;
}

/**
 * Projects a beat offset (`deltaBeats = beatIndex - focusBeat`) onto the Rhythm Highway deck
 * along a single continuous perspective curve (`deltaBeats === 0` lands at `bounds.hitY`).
 */
export function projectHighwayNote(
  deltaBeats: number,
  laneIndex: number,
  bounds: HighwayBounds,
): HighwayProjectedNote {
  const rawMax = 1 / (1 + HIGHWAY_AHEAD_BEATS * 0.15);
  // Keep denominator strictly positive while extending smoothly past the hit bar toward bottomY.
  const safeDelta = Math.max(-5, deltaBeats);
  const raw = 1 / (1 + safeDelta * 0.15);
  const depth = (raw - rawMax) / (1 - rawMax);
  const maxDepth =
    1 + (bounds.bottomY - bounds.hitY) / Math.max(1, bounds.hitY - bounds.topY);
  const visible =
    deltaBeats >= -HIGHWAY_BEHIND_BEATS &&
    deltaBeats <= HIGHWAY_AHEAD_BEATS &&
    depth >= 0 &&
    depth <= maxDepth;
  const clampedDepth = clamp(depth, 0, maxDepth);

  const hitFrac = 0.84;
  const hitHalfW =
    bounds.topHalfW + hitFrac * (bounds.bottomHalfW - bounds.topHalfW);
  const y = bounds.topY + clampedDepth * (bounds.hitY - bounds.topY);
  const halfW = bounds.topHalfW + clampedDepth * (hitHalfW - bounds.topHalfW);
  const laneWidth = (halfW * 2) / HIGHWAY_LANE_COUNT;
  const clampedLane = clamp(laneIndex, 0, HIGHWAY_LANE_COUNT - 1);
  const x = bounds.cx - halfW + (clampedLane + 0.5) * laneWidth;
  const scale = clamp(0.32 + 0.68 * clampedDepth, 0.25, 1.28);

  return { x, y, scale, laneWidth, depth: clampedDepth, visible };
}

/**
 * Positions beats deterministically across the Rhythm Highway deck for base edge/hover lookup.
 */
export function createHighwayPositioner(): LayoutPositioner {
  return (data, width, height) => {
    const count = data.beats.length;
    if (count <= 0) {
      return [];
    }
    const bounds = getHighwayBounds(width, height);
    const layout = computeHighwayLayout(data.beats);
    const hitHalfW =
      bounds.topHalfW + 0.84 * (bounds.bottomHalfW - bounds.topHalfW);

    return Array.from({ length: count }, (_, i) => {
      const t = count > 1 ? i / (count - 1) : 1;
      const y = bounds.topY + t * (bounds.hitY - bounds.topY);
      const halfW = bounds.topHalfW + t * (hitHalfW - bounds.topHalfW);
      const laneWidth = (halfW * 2) / HIGHWAY_LANE_COUNT;
      const lane = layout.lanes[i] ?? i % HIGHWAY_LANE_COUNT;
      return {
        x: clamp(bounds.cx - halfW + (lane + 0.5) * laneWidth, 0, width),
        y: clamp(y, 0, height),
      };
    });
  };
}

/**
 * Bows Rhythm Highway branch curves right for forward jumps and left for backward loops.
 */
export function createHighwayControlPointResolver(): LayoutEdgeControlPointResolver {
  return ({ from, to, fromIndex, toIndex }) => {
    const midX = (from.x + to.x) * 0.5;
    const midY = (from.y + to.y) * 0.5;
    const forward = toIndex >= fromIndex;
    const offset = Math.min(48, Math.max(18, Math.abs(to.y - from.y) * 0.25));
    return [midX + (forward ? offset : -offset), midY];
  };
}

// ============================================================================
// Live River Delta
// ============================================================================

export type RiverBounds = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type RiverLayout = {
  nx: Float32Array;
  ny: Float32Array;
  sectionIndex: Int32Array;
  sectionCount: number;
};

const RIVER_PADDING_X_PX = 34;
const RIVER_PADDING_Y_PX = 30;

/**
 * Computes padded plot bounds for the Live River Delta visualization.
 */
export function getRiverBounds(width: number, height: number): RiverBounds {
  const plotW = Math.max(0, width - RIVER_PADDING_X_PX * 2);
  const plotH = Math.max(0, height - RIVER_PADDING_Y_PX * 2);
  return {
    left: RIVER_PADDING_X_PX,
    top: RIVER_PADDING_Y_PX,
    width: plotW,
    height: plotH,
  };
}

/**
 * Computes braided river-delta coordinates fanning left-to-right from headwaters
 * into section tributaries at the delta mouth.
 */
export function computeRiverLayout(
  beats: readonly QuantumBase[],
): RiverLayout {
  const cached = riverCache.get(beats);
  if (cached) {
    return cached;
  }

  const count = beats.length;
  const nx = new Float32Array(count);
  const ny = new Float32Array(count);
  const sectionIndex = new Int32Array(count);
  if (count === 0) {
    const empty: RiverLayout = { nx, ny, sectionIndex, sectionCount: 0 };
    riverCache.set(beats, empty);
    return empty;
  }

  const profile = computeHorizonProfile(beats);
  let runs = getSectionRuns(beats);
  if (runs.length === 0) {
    const chunkCount =
      count < 8 ? 1 : clamp(Math.round(count / 24), 2, 6);
    runs = [];
    for (let c = 0; c < chunkCount; c += 1) {
      const start = Math.floor((c * count) / chunkCount);
      const end = Math.floor(((c + 1) * count) / chunkCount) - 1;
      if (end >= start) {
        runs.push({ start, end });
      }
    }
  }

  const sectionCount = Math.max(1, runs.length);
  for (let s = 0; s < runs.length; s += 1) {
    const run = runs[s];
    const parityOffset =
      sectionCount <= 1
        ? 0
        : (s % 2 === 0 ? 1 : -1) *
          (0.28 + 0.72 * (Math.floor(s / 2) / Math.max(1, Math.ceil(sectionCount / 2) - 1)));
    for (let i = run.start; i <= run.end; i += 1) {
      sectionIndex[i] = s;
      const t = count > 1 ? i / (count - 1) : 0.5;
      nx[i] = 0.05 + 0.9 * t;
      const spread = 0.14 + 0.34 * Math.pow(t, 0.72);
      const meander = 0.14 * Math.sin(t * Math.PI * 5 + s * 1.3);
      const bright = ((profile.brightness[i] ?? 0.5) - 0.5) * 0.18;
      ny[i] = clamp(
        0.5 + (parityOffset * 0.72 + meander + bright) * spread,
        0.06,
        0.94,
      );
    }
  }

  const layout: RiverLayout = { nx, ny, sectionIndex, sectionCount };
  riverCache.set(beats, layout);
  return layout;
}

/**
 * Positions beats along the braided headwaters-to-delta riverbed.
 */
export function createRiverPositioner(): LayoutPositioner {
  return (data, width, height) => {
    const count = data.beats.length;
    if (count <= 0) {
      return [];
    }
    const bounds = getRiverBounds(width, height);
    const layout = computeRiverLayout(data.beats);
    return Array.from({ length: count }, (_, i) => ({
      x: clamp(bounds.left + layout.nx[i] * bounds.width, 0, width),
      y: clamp(bounds.top + layout.ny[i] * bounds.height, 0, height),
    }));
  };
}

/**
 * Curves Live River Delta distributary jumps softly perpendicular to the channel chord.
 */
export function createRiverControlPointResolver(): LayoutEdgeControlPointResolver {
  return ({ from, to, fromIndex, toIndex }) => {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const chord = Math.hypot(dx, dy);
    const midX = (from.x + to.x) * 0.5;
    const midY = (from.y + to.y) * 0.5;
    if (chord <= 1e-4) {
      return [midX, midY];
    }
    const bow = Math.min(36, Math.max(10, chord * 0.18));
    const sign = toIndex >= fromIndex ? -1 : 1;
    return [
      midX + (-dy / chord) * bow * sign,
      midY + (dx / chord) * bow * sign,
    ];
  };
}
