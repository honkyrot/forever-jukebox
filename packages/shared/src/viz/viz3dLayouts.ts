import type { QuantumBase, TrackSliceMeta } from "../engine/types";
import {
  METRO_LINE_HUES,
  PITCH_CLASS_LABELS,
  computeConstellationData,
  computeHorizonProfile,
  computeTapestryLayout,
  getBeatSegments,
  getSectionRuns,
} from "./dataDrivenLayouts";
import {
  extractBeatFeatureVectors,
  type LayoutEdgeControlPointResolver,
  type LayoutPoint,
  type LayoutPositioner,
} from "./extraLayouts";
import {
  formatShortTrackLabel,
  getMultiTrackHue,
  resolveTrackSlices,
} from "./multiTrackLayouts";

export type ThreeDVizMode =
  | "helix"
  | "globe"
  | "torus"
  | "ridge"
  | "orrery"
  | "manifold"
  | "multi-orrery"
  | "multi-cloud";

export type Vec3 = {
  x: number;
  y: number;
  z: number;
};

export type Camera3D = {
  yaw: number;
  pitch: number;
  fov: number;
  zoom: number;
  panX?: number;
  panY?: number;
  target?: Vec3;
  focusPlanetIndex?: number | null;
};

export type ProjectedPoint3D = {
  x: number;
  y: number;
  z: number;
  scale: number;
  depthNorm: number;
  behindCamera?: boolean;
};

export type FollowTarget3D = {
  yaw: number;
  pitch: number;
  target: Vec3;
  zoom?: number;
  focusPlanetIndex?: number | null;
};

export type RidgeMeshData = {
  cols: number;
  slices: number;
  rows: Vec3[][];
};

export type OrreryPlanetData = {
  center: Vec3;
  orbitRadius: number;
  moonRadius: number;
  inclination: number;
  moonTilt: number;
  azimuth: number;
  startBeat: number;
  endBeat: number;
  hue: number;
  label: string;
};

export type OrreryData = {
  sunPitchClass: number;
  planets: OrreryPlanetData[];
  beatPlanetIndex: Int32Array;
};

export type MultiOrrerySystemData = {
  trackIndex: number;
  label: string;
  hue: number;
  center: Vec3;
  sunPitchClass: number;
  startBeat: number;
  endBeat: number;
};

export type MultiOrreryPlanetData = OrreryPlanetData & {
  trackIndex: number;
  systemCenter: Vec3;
};

export type MultiOrreryData = {
  systems: MultiOrrerySystemData[];
  planets: MultiOrreryPlanetData[];
  beatPlanetIndex: Int32Array;
  beatSystemIndex: Int32Array;
};

export type MultiCloudClusterData = {
  trackIndex: number;
  label: string;
  hue: number;
  center: Vec3;
  radius: number;
};

export type MultiCloudData = {
  clusters: MultiCloudClusterData[];
};

export type ManifoldSectionClusterData = {
  sectionIndex: number;
  label: string;
  hue: number;
  center: Vec3;
  radius: number;
};

export type ManifoldData = {
  clusters: ManifoldSectionClusterData[];
  /** Per-beat relative amplitude alpha in `[0, 1]` (loud peaks = `1.0`, quiet/silent fades toward `0`). */
  amplitudes: Float32Array;
};

export type Viz3DGeometry = {
  points: Vec3[];
  ridgeMesh?: RidgeMeshData;
  orrery?: OrreryData;
  manifold?: ManifoldData;
  multiOrrery?: MultiOrreryData;
  multiCloud?: MultiCloudData;
};

const THREE_D_MODES: ReadonlySet<string> = new Set([
  "helix",
  "globe",
  "torus",
  "ridge",
  "orrery",
  "manifold",
  "multi-orrery",
  "multi-cloud",
]);

const geometryCache = new WeakMap<
  readonly QuantumBase[],
  Partial<Record<ThreeDVizMode, Viz3DGeometry>>
>();

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Type guard checking whether a custom visualizer mode string is a 3D layout.
 */
export function isThreeDVizMode(
  mode: string | null | undefined,
): mode is ThreeDVizMode {
  return typeof mode === "string" && THREE_D_MODES.has(mode);
}

/**
 * Returns the initial perspective camera pose tailored for each 3D visualization.
 */
export function getDefaultCamera3D(mode: ThreeDVizMode): Camera3D {
  switch (mode) {
    case "helix":
      return {
        yaw: 0.55,
        pitch: 0.34,
        fov: 3.4,
        zoom: 1.0,
        panX: 0,
        panY: 0,
        target: { x: 0, y: 0, z: 0 },
        focusPlanetIndex: null,
      };
    case "globe":
      return {
        yaw: 0.4,
        pitch: 0.28,
        fov: 3.3,
        zoom: 1.04,
        panX: 0,
        panY: 0,
        target: { x: 0, y: 0, z: 0 },
        focusPlanetIndex: null,
      };
    case "torus":
      return {
        yaw: 0.35,
        pitch: 0.62,
        fov: 3.3,
        zoom: 1.04,
        panX: 0,
        panY: 0,
        target: { x: 0, y: 0, z: 0 },
        focusPlanetIndex: null,
      };
    case "ridge":
      return {
        yaw: -0.52,
        pitch: 0.48,
        fov: 3.5,
        zoom: 1.02,
        panX: 0,
        panY: 0,
        target: { x: 0, y: 0, z: 0 },
        focusPlanetIndex: null,
      };
    case "orrery":
      return {
        yaw: 0.42,
        pitch: 0.92,
        fov: 3.4,
        zoom: 1.0,
        panX: 0,
        panY: 0,
        target: { x: 0, y: 0, z: 0 },
        focusPlanetIndex: null,
      };
    case "manifold":
      return {
        yaw: 0.62,
        pitch: 0.36,
        fov: 3.3,
        zoom: 1.05,
        panX: 0,
        panY: 0,
        target: { x: 0, y: 0, z: 0 },
        focusPlanetIndex: null,
      };
    case "multi-orrery":
      return {
        yaw: 0.36,
        pitch: 0.88,
        fov: 3.5,
        zoom: 0.96,
        panX: 0,
        panY: 0,
        target: { x: 0, y: 0, z: 0 },
        focusPlanetIndex: null,
      };
    case "multi-cloud":
      return {
        yaw: 0.58,
        pitch: 0.42,
        fov: 3.4,
        zoom: 1.02,
        panX: 0,
        panY: 0,
        target: { x: 0, y: 0, z: 0 },
        focusPlanetIndex: null,
      };
  }
}

/**
 * Computes the target camera pose to focus on a 3D beat (or owning Orrery planet).
 */
export function computeFollowTarget3D(
  mode: ThreeDVizMode,
  point: Vec3,
  fallbackYaw: number,
  geometry?: Viz3DGeometry | null,
  beatIndex?: number,
): FollowTarget3D {
  if (
    mode === "multi-orrery" &&
    geometry?.multiOrrery &&
    beatIndex !== undefined &&
    beatIndex >= 0
  ) {
    const planetIdx = geometry.multiOrrery.beatPlanetIndex[beatIndex] ?? 0;
    const planet = geometry.multiOrrery.planets[planetIdx];
    if (planet) {
      const runLen = Math.max(1, planet.endBeat - planet.startBeat + 1);
      const localAngle =
        ((beatIndex - planet.startBeat) / runLen) * Math.PI * 2 - Math.PI / 2;
      const dx = planet.center.x - planet.systemCenter.x;
      const dz = planet.center.z - planet.systemCenter.z;
      const horiz = Math.hypot(dx, dz);
      const baseYaw =
        horiz > 1e-4 ? Math.atan2(-dx, dz) + 0.52 : fallbackYaw;
      const yawSway = clamp(Math.sin(localAngle) * 0.14, -0.16, 0.16);
      return {
        yaw: baseYaw + yawSway,
        pitch: clamp(0.94 + planet.moonTilt * 0.2, 0.84, 1.12),
        target: {
          x: planet.center.x * 0.9 + point.x * 0.1,
          y: planet.center.y * 0.9 + point.y * 0.1,
          z: planet.center.z * 0.9 + point.z * 0.1,
        },
        zoom: 1.85,
        focusPlanetIndex: planetIdx,
      };
    }
  }
  if (mode === "multi-cloud" || mode === "manifold") {
    const horiz = Math.hypot(point.x, point.z);
    return {
      yaw: horiz > 1e-4 ? Math.atan2(-point.x, point.z) + 0.35 : fallbackYaw,
      pitch: clamp(0.38 + point.y * 0.22, -0.95, 0.95),
      target: {
        x: point.x * 0.55,
        y: point.y * 0.55,
        z: point.z * 0.55,
      },
      zoom: mode === "manifold" ? 1.52 : 1.45,
      focusPlanetIndex: null,
    };
  }
  if (
    mode === "orrery" &&
    geometry?.orrery &&
    beatIndex !== undefined &&
    beatIndex >= 0
  ) {
    const planetIdx = geometry.orrery.beatPlanetIndex[beatIndex] ?? 0;
    const planet = geometry.orrery.planets[planetIdx];
    if (planet) {
      const runLen = Math.max(1, planet.endBeat - planet.startBeat + 1);
      const localAngle =
        ((beatIndex - planet.startBeat) / runLen) * Math.PI * 2 - Math.PI / 2;
      const horiz = Math.hypot(planet.center.x, planet.center.z);
      const baseYaw =
        horiz > 1e-4
          ? Math.atan2(-planet.center.x, planet.center.z) + 0.58
          : fallbackYaw;
      const yawSway = clamp(Math.sin(localAngle) * 0.14, -0.16, 0.16);
      return {
        yaw: baseYaw + yawSway,
        pitch: clamp(0.98 + planet.moonTilt * 0.2, 0.86, 1.15),
        target: {
          x: planet.center.x * 0.9 + point.x * 0.1,
          y: planet.center.y * 0.9 + point.y * 0.1,
          z: planet.center.z * 0.9 + point.z * 0.1,
        },
        zoom: 1.85,
        focusPlanetIndex: planetIdx,
      };
    }
  }
  if (mode === "ridge") {
    return {
      yaw: clamp(-point.x * 0.55, -0.75, 0.75),
      pitch: clamp(0.42 + point.y * 0.18, -1.1, 1.1),
      target: { x: 0, y: 0, z: 0 },
      focusPlanetIndex: null,
    };
  }
  const horiz = Math.hypot(point.x, point.z);
  const yaw = horiz > 1e-4 ? Math.atan2(-point.x, point.z) : fallbackYaw;
  const pitch = clamp(
    Math.atan2(point.y, Math.max(0.35, horiz)) * 0.65,
    -0.95,
    0.95,
  );
  return {
    yaw,
    pitch,
    target: { x: 0, y: 0, z: 0 },
    focusPlanetIndex: null,
  };
}

/**
 * Projects a 3D model-space point around `camera.target` through yaw/pitch rotation
 * and perspective divide onto 2D canvas coordinates, returning depth & behind-camera metadata.
 */
export function projectPoint3D(
  point: Vec3,
  camera: Camera3D,
  width: number,
  height: number,
): ProjectedPoint3D {
  const tx = camera.target?.x ?? 0;
  const ty = camera.target?.y ?? 0;
  const tz = camera.target?.z ?? 0;
  const px = point.x - tx;
  const py = point.y - ty;
  const pz = point.z - tz;

  const cosY = Math.cos(camera.yaw);
  const sinY = Math.sin(camera.yaw);
  const x1 = px * cosY + pz * sinY;
  const z1 = -px * sinY + pz * cosY;

  const cosP = Math.cos(camera.pitch);
  const sinP = Math.sin(camera.pitch);
  const y2 = py * cosP - z1 * sinP;
  const z2 = py * sinP + z1 * cosP;

  const rawDenom = camera.fov - z2;
  const behindCamera = rawDenom < 0.35;
  const persp = camera.fov / Math.max(0.35, rawDenom);
  const scale = persp * camera.zoom;
  const radiusPx = Math.min(width, height) * 0.36;

  return {
    x: width * 0.5 + (camera.panX ?? 0) + x1 * scale * radiusPx,
    y: height * 0.5 + (camera.panY ?? 0) - y2 * scale * radiusPx,
    z: z2,
    scale,
    depthNorm: clamp((z2 + 1.25) / 2.5, 0, 1),
    behindCamera,
  };
}

/**
 * Computes the dominant pitch class (`0..11`) across a slice of beats.
 */
function resolveSlicePitchClass(
  beats: readonly QuantumBase[],
  start: number,
  end: number,
): number {
  const totals = new Float64Array(12);
  let hasPitch = false;
  for (let i = start; i <= end; i += 1) {
    const beat = beats[i];
    if (!beat) continue;
    for (const seg of getBeatSegments(beat)) {
      if (!seg.pitches || seg.pitches.length < 12) continue;
      for (let pc = 0; pc < 12; pc += 1) {
        const val = seg.pitches[pc];
        if (typeof val === "number" && Number.isFinite(val) && val > 0) {
          totals[pc] += val;
          hasPitch = true;
        }
      }
    }
  }
  if (!hasPitch) {
    return PITCH_CLASS_LABELS.length > 0 ? start % PITCH_CLASS_LABELS.length : 0;
  }
  let best = 0;
  let bestVal = -1;
  for (let pc = 0; pc < 12; pc += 1) {
    if (totals[pc] > bestVal) {
      bestVal = totals[pc];
      best = pc;
    }
  }
  return best;
}

/**
 * Extracts a deterministic eigenvector via power iteration on a symmetric `dim x dim` matrix.
 */
function powerIteration3D(
  matrix: Float64Array,
  dim: number,
  seed: Float64Array,
  iterations = 38,
): { vector: Float64Array; eigenvalue: number } {
  const vec = new Float64Array(dim);
  let normSq = 0;
  for (let i = 0; i < dim; i += 1) {
    vec[i] = seed[i];
    normSq += vec[i] * vec[i];
  }
  const initNorm = Math.sqrt(normSq);
  if (initNorm > 1e-12) {
    for (let i = 0; i < dim; i += 1) vec[i] /= initNorm;
  } else {
    vec[0] = 1;
  }

  const next = new Float64Array(dim);
  for (let iter = 0; iter < iterations; iter += 1) {
    for (let r = 0; r < dim; r += 1) {
      let sum = 0;
      const offset = r * dim;
      for (let c = 0; c < dim; c += 1) {
        sum += matrix[offset + c] * vec[c];
      }
      next[r] = sum;
    }
    let nextNormSq = 0;
    for (let i = 0; i < dim; i += 1) {
      nextNormSq += next[i] * next[i];
    }
    const norm = Math.sqrt(nextNormSq);
    if (norm <= 1e-12) break;
    for (let i = 0; i < dim; i += 1) {
      vec[i] = next[i] / norm;
    }
  }

  let eigenvalue = 0;
  let maxAbs = -1;
  let maxSign = 1;
  for (let r = 0; r < dim; r += 1) {
    let mv = 0;
    const offset = r * dim;
    for (let c = 0; c < dim; c += 1) {
      mv += matrix[offset + c] * vec[c];
    }
    eigenvalue += vec[r] * mv;
    const absVal = Math.abs(vec[r]);
    if (absVal > maxAbs) {
      maxAbs = absVal;
      maxSign = vec[r] >= 0 ? 1 : -1;
    }
  }
  if (maxSign < 0) {
    for (let i = 0; i < dim; i += 1) vec[i] = -vec[i];
  }
  return { vector: vec, eigenvalue: Math.max(0, eigenvalue) };
}

/**
 * Computes per-beat relative amplitude alpha in `[0, 1]` from beat segment dB loudness.
 * Loud peaks (>= 98th percentile) resolve to `1.0`, quieter beats scale smoothly by
 * relative linear amplitude (`10^((db - peakDb) / 20)`), and near-silent gaps roll off
 * to `0` to prevent stacked noise-floor haze.
 */
export function computeManifoldRelativeAmplitudes(
  beats: readonly QuantumBase[],
): Float32Array {
  const count = beats.length;
  const result = new Float32Array(count);
  if (count === 0) {
    return result;
  }

  const rawDb = new Float64Array(count);
  const valid = new Uint8Array(count);
  const validValues: number[] = [];

  for (let i = 0; i < count; i += 1) {
    const segs = getBeatSegments(beats[i]);
    let sum = 0;
    let weight = 0;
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
            : null;
      if (loud !== null) {
        sum += loud * w;
        weight += w;
      }
    }
    if (weight > 0) {
      const db = sum / weight;
      rawDb[i] = db;
      valid[i] = 1;
      validValues.push(db);
    }
  }

  if (validValues.length === 0) {
    result.fill(1);
    return result;
  }

  validValues.sort((a, b) => a - b);
  const minDb = validValues[0];
  const peakIdx = Math.min(
    validValues.length - 1,
    Math.round((validValues.length - 1) * 0.98),
  );
  const peakDb = validValues[peakIdx];
  if (peakDb - minDb < 1e-3) {
    result.fill(1);
    return result;
  }

  // Noise-floor linear amplitude cutoff (~-36 dB below track peak) so stacked silent beats stay clear.
  const floorAmp = 0.015;
  const invSpan = 1 / (1 - floorAmp);
  for (let i = 0; i < count; i += 1) {
    if (!valid[i]) {
      result[i] = 1;
      continue;
    }
    const dbDelta = Math.min(0, rawDb[i] - peakDb);
    const linearAmp = Math.pow(10, dbDelta / 20);
    if (linearAmp <= floorAmp) {
      result[i] = 0;
    } else {
      result[i] = clamp(Math.pow((linearAmp - floorAmp) * invSpan, 1.25), 0, 1);
    }
  }
  return result;
}

/**
 * Normalizes a 3D PCA coordinate array with soft tanh compression into `[-bound, bound]`,
 * falling back to chronological spread when feature variance collapses.
 */
function normalizeCloudAxis(
  values: Float64Array,
  count: number,
  bound = 0.86,
  phaseOffset = 0,
): Float32Array {
  const out = new Float32Array(count);
  if (count === 0) return out;
  if (count === 1) {
    out[0] = 0;
    return out;
  }
  let mean = 0;
  for (let i = 0; i < count; i += 1) mean += values[i];
  mean /= count;
  let varSum = 0;
  for (let i = 0; i < count; i += 1) {
    const d = values[i] - mean;
    varSum += d * d;
  }
  const std = Math.sqrt(varSum / count);
  if (std <= 1e-7) {
    for (let i = 0; i < count; i += 1) {
      const t = i / (count - 1);
      out[i] =
        phaseOffset === 0
          ? (t * 2 - 1) * bound * 0.45
          : Math.sin(t * Math.PI * 3 + phaseOffset) * bound * 0.4;
    }
    return out;
  }
  const scaleBound = 2.6 * std;
  let minVal = Infinity;
  let maxVal = -Infinity;
  const compressed = new Float64Array(count);
  for (let i = 0; i < count; i += 1) {
    const val = Math.tanh((values[i] - mean) / scaleBound) * scaleBound;
    compressed[i] = val;
    if (val < minVal) minVal = val;
    if (val > maxVal) maxVal = val;
  }
  const span = maxVal - minVal;
  if (span <= 1e-9) return out;
  for (let i = 0; i < count; i += 1) {
    out[i] = (((compressed[i] - minVal) / span) * 2 - 1) * bound;
  }
  return out;
}

/**
 * Computes and caches 3D model-space coordinates (and Ridge/Orrery/Cloud metadata) for `beats`.
 */
export function computeViz3DGeometry(
  mode: ThreeDVizMode,
  beats: readonly QuantumBase[],
  tracks?: readonly TrackSliceMeta[],
): Viz3DGeometry {
  let byMode = geometryCache.get(beats);
  if (!byMode) {
    byMode = {};
    geometryCache.set(beats, byMode);
  }
  const cached = byMode[mode];
  if (cached) {
    return cached;
  }

  const count = beats.length;
  if (count === 0) {
    const empty: Viz3DGeometry = { points: [] };
    byMode[mode] = empty;
    return empty;
  }

  const profile = computeHorizonProfile(beats);
  const points: Vec3[] = new Array(count);

  if (mode === "helix") {
    const turns = clamp(count / 36, 2.5, 7);
    for (let i = 0; i < count; i += 1) {
      const t = count > 1 ? i / (count - 1) : 0.5;
      const angle = t * Math.PI * 2 * turns;
      const r = 0.34 + 0.34 * profile.energy[i];
      points[i] = {
        x: Math.cos(angle) * r,
        y: Math.sin(angle) * r,
        z: (t * 2 - 1) * 1.05,
      };
    }
    const result: Viz3DGeometry = { points };
    byMode[mode] = result;
    return result;
  }

  if (mode === "globe") {
    const constellation = computeConstellationData(beats);
    const radius = 0.88;
    for (let i = 0; i < count; i += 1) {
      const t = count > 1 ? i / (count - 1) : 0.5;
      const lon =
        constellation.coherence[i] > 0
          ? Math.atan2(constellation.ny[i], constellation.nx[i])
          : t * Math.PI * 6;
      const lat = clamp(
        (profile.energy[i] * 2 - 1) * 0.92 + (t * 2 - 1) * 0.16,
        -1.25,
        1.25,
      );
      const cosLat = Math.cos(lat);
      points[i] = {
        x: radius * cosLat * Math.cos(lon),
        y: radius * Math.sin(lat),
        z: radius * cosLat * Math.sin(lon),
      };
    }
    const result: Viz3DGeometry = { points };
    byMode[mode] = result;
    return result;
  }

  if (mode === "torus") {
    const tapestry = computeTapestryLayout(beats);
    const majorR = 0.66;
    const minorPeriod = Math.max(1, tapestry.beatsPerBar * 2);
    for (let i = 0; i < count; i += 1) {
      const t = count > 1 ? i / (count - 1) : 0.5;
      const u = t * Math.PI * 2;
      const v = (i / minorPeriod) * Math.PI * 2;
      const minorR = 0.25 + 0.08 * profile.energy[i];
      const ringR = majorR + minorR * Math.cos(v);
      points[i] = {
        x: ringR * Math.cos(u),
        y: minorR * Math.sin(v),
        z: ringR * Math.sin(u),
      };
    }
    const result: Viz3DGeometry = { points };
    byMode[mode] = result;
    return result;
  }

  if (mode === "orrery") {
    const constellation = computeConstellationData(beats);
    let sunPitchClass = 0;
    let bestPitch = -1;
    for (let pc = 0; pc < constellation.pitchTotals.length; pc += 1) {
      if (constellation.pitchTotals[pc] > bestPitch) {
        bestPitch = constellation.pitchTotals[pc];
        sunPitchClass = pc;
      }
    }

    let planetRuns = getSectionRuns(beats);
    if (planetRuns.length === 0 || (planetRuns.length === 1 && count >= 16)) {
      const targetPlanets =
        count < 4 ? 1 : clamp(Math.round(count / 24), planetRuns.length === 1 ? 3 : 2, 6);
      planetRuns = [];
      for (let p = 0; p < targetPlanets; p += 1) {
        const start = Math.floor((p * count) / targetPlanets);
        const end = Math.floor(((p + 1) * count) / targetPlanets) - 1;
        if (end >= start) {
          planetRuns.push({ start, end });
        }
      }
    } else if (planetRuns.length > 10) {
      const merged: Array<{ start: number; end: number }> = [];
      for (let g = 0; g < 10; g += 1) {
        const firstIdx = Math.floor((g * planetRuns.length) / 10);
        const lastIdx = Math.floor(((g + 1) * planetRuns.length) / 10) - 1;
        if (lastIdx >= firstIdx) {
          merged.push({
            start: planetRuns[firstIdx].start,
            end: planetRuns[lastIdx].end,
          });
        }
      }
      planetRuns = merged;
    }

    const planetCount = Math.max(1, planetRuns.length);
    const planets: OrreryPlanetData[] = [];
    const beatPlanetIndex = new Int32Array(count);

    for (let p = 0; p < planetRuns.length; p += 1) {
      const run = planetRuns[p];
      const orbitRadius =
        planetCount === 1 ? 0.54 : 0.30 + (p / (planetCount - 1)) * 0.64;
      const azimuth = p * 2.39996 + 0.4;
      const inclination = (p % 2 === 0 ? 1 : -1) * (0.10 + (p % 3) * 0.07);
      const moonTilt = inclination * 0.8 + 0.22 * (p % 2 === 0 ? 1 : -1);
      const center: Vec3 = {
        x: orbitRadius * Math.cos(azimuth),
        y: orbitRadius * Math.sin(azimuth) * Math.sin(inclination),
        z: orbitRadius * Math.sin(azimuth) * Math.cos(inclination),
      };
      const runLen = Math.max(1, run.end - run.start + 1);
      const baseMoonRadius = clamp(0.11 + Math.min(0.05, runLen * 0.0012), 0.10, 0.17);
      planets.push({
        center,
        orbitRadius,
        moonRadius: baseMoonRadius,
        inclination,
        moonTilt,
        azimuth,
        startBeat: run.start,
        endBeat: run.end,
        hue: METRO_LINE_HUES[p % METRO_LINE_HUES.length],
        label: `S${p + 1}`,
      });

      for (let i = run.start; i <= run.end; i += 1) {
        const localIdx = i - run.start;
        const angle = (localIdx / runLen) * Math.PI * 2 - Math.PI / 2;
        const moonR = clamp(0.10 + 0.06 * (profile.energy[i] ?? 0.5), 0.09, 0.20);
        points[i] = {
          x: center.x + moonR * Math.cos(angle),
          y: center.y + moonR * Math.sin(angle) * Math.sin(moonTilt),
          z: center.z + moonR * Math.sin(angle) * Math.cos(moonTilt),
        };
        beatPlanetIndex[i] = p;
      }
    }

    const result: Viz3DGeometry = {
      points,
      orrery: {
        sunPitchClass,
        planets,
        beatPlanetIndex,
      },
    };
    byMode[mode] = result;
    return result;
  }

  if (mode === "multi-orrery") {
    const slices = resolveTrackSlices(beats, tracks);
    const systemCount = Math.max(1, slices.length);
    const systems: MultiOrrerySystemData[] = [];
    const planets: MultiOrreryPlanetData[] = [];
    const beatPlanetIndex = new Int32Array(count);
    const beatSystemIndex = new Int32Array(count);

    for (let sIdx = 0; sIdx < slices.length; sIdx += 1) {
      const slice = slices[sIdx];
      const sysHue = getMultiTrackHue(slice.trackIndex);
      let sysCenter: Vec3;
      if (systemCount === 1) {
        sysCenter = { x: 0, y: 0, z: 0 };
      } else if (systemCount === 2) {
        sysCenter =
          sIdx === 0
            ? { x: -0.64, y: 0.04, z: 0 }
            : { x: 0.64, y: -0.04, z: 0 };
      } else {
        const theta = (sIdx / systemCount) * Math.PI * 2 - Math.PI / 2;
        const ringR = 0.72;
        sysCenter = {
          x: Math.cos(theta) * ringR,
          y: (sIdx % 2 === 0 ? 1 : -1) * 0.06,
          z: Math.sin(theta) * ringR,
        };
      }

      const sliceStart = clamp(slice.startBeatIndex, 0, Math.max(0, count - 1));
      const sliceEnd = clamp(
        slice.startBeatIndex + Math.max(1, slice.beatCount) - 1,
        sliceStart,
        Math.max(0, count - 1),
      );
      const sliceLen = Math.max(1, sliceEnd - sliceStart + 1);
      const sunPitchClass = resolveSlicePitchClass(beats, sliceStart, sliceEnd);

      systems.push({
        trackIndex: slice.trackIndex,
        label: formatShortTrackLabel(slice),
        hue: sysHue,
        center: sysCenter,
        sunPitchClass,
        startBeat: sliceStart,
        endBeat: sliceEnd,
      });

      // Partition this song's beats into section planets around its own star.
      const sliceBeats = beats.slice(sliceStart, sliceEnd + 1);
      let localRuns = getSectionRuns(sliceBeats).map((r) => ({
        start: sliceStart + r.start,
        end: sliceStart + r.end,
      }));
      if (localRuns.length === 0 || (localRuns.length === 1 && sliceLen >= 10)) {
        const targetP = sliceLen < 4 ? 1 : clamp(Math.round(sliceLen / 22), 2, 5);
        localRuns = [];
        for (let p = 0; p < targetP; p += 1) {
          const rStart = sliceStart + Math.floor((p * sliceLen) / targetP);
          const rEnd =
            sliceStart + Math.floor(((p + 1) * sliceLen) / targetP) - 1;
          if (rEnd >= rStart) {
            localRuns.push({ start: rStart, end: rEnd });
          }
        }
      } else if (localRuns.length > 6) {
        const merged: Array<{ start: number; end: number }> = [];
        for (let g = 0; g < 6; g += 1) {
          const firstIdx = Math.floor((g * localRuns.length) / 6);
          const lastIdx = Math.floor(((g + 1) * localRuns.length) / 6) - 1;
          if (lastIdx >= firstIdx) {
            merged.push({
              start: localRuns[firstIdx].start,
              end: localRuns[lastIdx].end,
            });
          }
        }
        localRuns = merged;
      }

      const planetCount = Math.max(1, localRuns.length);
      for (let p = 0; p < localRuns.length; p += 1) {
        const run = localRuns[p];
        const orbitRadius =
          planetCount === 1 ? 0.28 : 0.17 + (p / (planetCount - 1)) * 0.27;
        const azimuth = p * 2.39996 + sIdx * 0.9 + 0.35;
        const inclination = (p % 2 === 0 ? 1 : -1) * (0.09 + (p % 3) * 0.06);
        const moonTilt = inclination * 0.8 + 0.2 * (p % 2 === 0 ? 1 : -1);
        const pCenter: Vec3 = {
          x: sysCenter.x + orbitRadius * Math.cos(azimuth),
          y: sysCenter.y + orbitRadius * Math.sin(azimuth) * Math.sin(inclination),
          z: sysCenter.z + orbitRadius * Math.sin(azimuth) * Math.cos(inclination),
        };
        const runLen = Math.max(1, run.end - run.start + 1);
        const baseMoonRadius = clamp(0.055 + runLen * 0.0005, 0.05, 0.085);
        const globalPlanetIdx = planets.length;
        planets.push({
          trackIndex: slice.trackIndex,
          systemCenter: sysCenter,
          center: pCenter,
          orbitRadius,
          moonRadius: baseMoonRadius,
          inclination,
          moonTilt,
          azimuth,
          startBeat: run.start,
          endBeat: run.end,
          hue: (sysHue + p * 16) % 360,
          label: `T${slice.trackIndex + 1}·S${p + 1}`,
        });

        for (let i = run.start; i <= run.end; i += 1) {
          const angle =
            ((i - run.start) / runLen) * Math.PI * 2 - Math.PI / 2;
          const moonR = clamp(
            0.05 + 0.03 * (profile.energy[i] ?? 0.5),
            0.048,
            0.095,
          );
          points[i] = {
            x: pCenter.x + moonR * Math.cos(angle),
            y: pCenter.y + moonR * Math.sin(angle) * Math.sin(moonTilt),
            z: pCenter.z + moonR * Math.sin(angle) * Math.cos(moonTilt),
          };
          beatPlanetIndex[i] = globalPlanetIdx;
          beatSystemIndex[i] = sIdx;
        }
      }
    }

    const result: Viz3DGeometry = {
      points,
      multiOrrery: {
        systems,
        planets,
        beatPlanetIndex,
        beatSystemIndex,
      },
    };
    byMode[mode] = result;
    return result;
  }

  if (mode === "manifold") {
    // 16D acoustic embedding: 12 chroma pitches + 3 standardized timbre dims + standardized energy.
    const dim = 16;
    const rawFeatures = beats.map((b) => extractBeatFeatureVectors(b));
    const timbreMean = [0, 0, 0];
    let timbreCount = 0;
    for (const f of rawFeatures) {
      if (!f.hasTimbre) continue;
      timbreCount += 1;
      for (let k = 0; k < 3; k += 1) timbreMean[k] += f.timbre[k];
    }
    const timbreStd = [1, 1, 1];
    if (timbreCount > 0) {
      for (let k = 0; k < 3; k += 1) timbreMean[k] /= timbreCount;
      const varT = [0, 0, 0];
      for (const f of rawFeatures) {
        if (!f.hasTimbre) continue;
        for (let k = 0; k < 3; k += 1) {
          const d = f.timbre[k] - timbreMean[k];
          varT[k] += d * d;
        }
      }
      for (let k = 0; k < 3; k += 1) {
        const s = Math.sqrt(varT[k] / timbreCount);
        timbreStd[k] = s > 1e-4 ? s : 1;
      }
    }

    let energyMean = 0;
    for (let i = 0; i < count; i += 1) energyMean += profile.energy[i] ?? 0.5;
    energyMean /= count;
    let energyVar = 0;
    for (let i = 0; i < count; i += 1) {
      const d = (profile.energy[i] ?? 0.5) - energyMean;
      energyVar += d * d;
    }
    const energyStd = Math.sqrt(energyVar / count);
    const safeEnergyStd = energyStd > 1e-4 ? energyStd : 1;

    const vecs = Array.from({ length: count }, () => new Float64Array(dim));
    const mean = new Float64Array(dim);
    for (let i = 0; i < count; i += 1) {
      const f = rawFeatures[i];
      for (let pc = 0; pc < 12; pc += 1) {
        vecs[i][pc] = f.chroma[pc];
      }
      if (f.hasTimbre) {
        for (let k = 0; k < 3; k += 1) {
          // Slightly emphasize timbre axes so vocal/percussive textures sculpt distinct lobes.
          vecs[i][12 + k] = ((f.timbre[k] - timbreMean[k]) / timbreStd[k]) * 1.15;
        }
      }
      vecs[i][15] = (((profile.energy[i] ?? 0.5) - energyMean) / safeEnergyStd) * 0.9;
      for (let d = 0; d < dim; d += 1) mean[d] += vecs[i][d];
    }
    for (let d = 0; d < dim; d += 1) mean[d] /= count;

    const cov = new Float64Array(dim * dim);
    for (let i = 0; i < count; i += 1) {
      for (let r = 0; r < dim; r += 1) {
        const dr = vecs[i][r] - mean[r];
        const rowOffset = r * dim;
        for (let c = r; c < dim; c += 1) {
          cov[rowOffset + c] += dr * (vecs[i][c] - mean[c]);
        }
      }
    }
    for (let r = 0; r < dim; r += 1) {
      for (let c = 0; c < r; c += 1) {
        cov[r * dim + c] = cov[c * dim + r];
      }
    }

    const seed1 = Float64Array.from({ length: dim }, (_, i) => (i + 1) * 0.13);
    const pc1 = powerIteration3D(cov, dim, seed1);
    const cov2 = new Float64Array(cov);
    for (let r = 0; r < dim; r += 1) {
      for (let c = 0; c < dim; c += 1) {
        cov2[r * dim + c] -= pc1.eigenvalue * pc1.vector[r] * pc1.vector[c];
      }
    }
    const seed2 = Float64Array.from({ length: dim }, (_, i) =>
      Math.cos((i + 1) * 1.1),
    );
    const pc2 = powerIteration3D(cov2, dim, seed2);
    const cov3 = new Float64Array(cov2);
    for (let r = 0; r < dim; r += 1) {
      for (let c = 0; c < dim; c += 1) {
        cov3[r * dim + c] -= pc2.eigenvalue * pc2.vector[r] * pc2.vector[c];
      }
    }
    const seed3 = Float64Array.from({ length: dim }, (_, i) =>
      Math.sin((i + 1) * 1.7),
    );
    const pc3 = powerIteration3D(cov3, dim, seed3);

    const rawX = new Float64Array(count);
    const rawY = new Float64Array(count);
    const rawZ = new Float64Array(count);
    for (let i = 0; i < count; i += 1) {
      let px = 0;
      let py = 0;
      let pz = 0;
      for (let d = 0; d < dim; d += 1) {
        const diff = vecs[i][d] - mean[d];
        px += diff * pc1.vector[d];
        py += diff * pc2.vector[d];
        pz += diff * pc3.vector[d];
      }
      rawX[i] = px;
      rawY[i] = py;
      rawZ[i] = pz;
    }

    // Light 3-point smoothing on high-density sub-beat streams sculpts continuous birdsong-style arcs.
    if (count >= 600) {
      const smoothAxis = (src: Float64Array): Float64Array => {
        const dst = new Float64Array(count);
        dst[0] = src[0];
        dst[count - 1] = src[count - 1];
        for (let i = 1; i < count - 1; i += 1) {
          dst[i] = src[i - 1] * 0.18 + src[i] * 0.64 + src[i + 1] * 0.18;
        }
        return dst;
      };
      const passes = count >= 4000 ? 2 : 1;
      for (let pass = 0; pass < passes; pass += 1) {
        const sx = smoothAxis(rawX);
        const sy = smoothAxis(rawY);
        const sz = smoothAxis(rawZ);
        rawX.set(sx);
        rawY.set(sy);
        rawZ.set(sz);
      }
    }

    const nx = normalizeCloudAxis(rawX, count, 0.92, 0);
    const ny = normalizeCloudAxis(rawY, count, 0.92, 1.1);
    const nz = normalizeCloudAxis(rawZ, count, 0.92, 2.3);
    for (let i = 0; i < count; i += 1) {
      points[i] = { x: nx[i], y: ny[i], z: nz[i] };
    }

    // Compute per-section 3D centroids and spreads for soft background nebula glows.
    const runs = getSectionRuns(beats);
    const clusters: ManifoldSectionClusterData[] = runs.map((run, sectionIndex) => {
      const sStart = clamp(run.start, 0, Math.max(0, count - 1));
      const sEnd = clamp(run.end, sStart, Math.max(0, count - 1));
      let sx = 0;
      let sy = 0;
      let sz = 0;
      const n = Math.max(1, sEnd - sStart + 1);
      for (let i = sStart; i <= sEnd; i += 1) {
        sx += points[i].x;
        sy += points[i].y;
        sz += points[i].z;
      }
      const center: Vec3 = { x: sx / n, y: sy / n, z: sz / n };
      let distSq = 0;
      for (let i = sStart; i <= sEnd; i += 1) {
        const dx = points[i].x - center.x;
        const dy = points[i].y - center.y;
        const dz = points[i].z - center.z;
        distSq += dx * dx + dy * dy + dz * dz;
      }
      return {
        sectionIndex,
        label: `S${sectionIndex + 1}`,
        hue: METRO_LINE_HUES[sectionIndex % METRO_LINE_HUES.length],
        center,
        radius: clamp(Math.sqrt(distSq / n) * 1.15, 0.14, 0.62),
      };
    });

    const amplitudes = computeManifoldRelativeAmplitudes(beats);
    const result: Viz3DGeometry = {
      points,
      manifold: { clusters, amplitudes },
    };
    byMode[mode] = result;
    return result;
  }

  if (mode === "multi-cloud") {
    const dim = 15;
    const rawFeatures = beats.map((b) => extractBeatFeatureVectors(b));
    const timbreMean = [0, 0, 0];
    let timbreCount = 0;
    for (const f of rawFeatures) {
      if (!f.hasTimbre) continue;
      timbreCount += 1;
      for (let k = 0; k < 3; k += 1) timbreMean[k] += f.timbre[k];
    }
    const timbreStd = [1, 1, 1];
    if (timbreCount > 0) {
      for (let k = 0; k < 3; k += 1) timbreMean[k] /= timbreCount;
      const varT = [0, 0, 0];
      for (const f of rawFeatures) {
        if (!f.hasTimbre) continue;
        for (let k = 0; k < 3; k += 1) {
          const d = f.timbre[k] - timbreMean[k];
          varT[k] += d * d;
        }
      }
      for (let k = 0; k < 3; k += 1) {
        const s = Math.sqrt(varT[k] / timbreCount);
        timbreStd[k] = s > 1e-4 ? s : 1;
      }
    }

    const vecs = Array.from({ length: count }, () => new Float64Array(dim));
    const mean = new Float64Array(dim);
    for (let i = 0; i < count; i += 1) {
      const f = rawFeatures[i];
      for (let pc = 0; pc < 12; pc += 1) {
        vecs[i][pc] = f.chroma[pc];
      }
      if (f.hasTimbre) {
        for (let k = 0; k < 3; k += 1) {
          vecs[i][12 + k] = (f.timbre[k] - timbreMean[k]) / timbreStd[k];
        }
      }
      for (let d = 0; d < dim; d += 1) mean[d] += vecs[i][d];
    }
    for (let d = 0; d < dim; d += 1) mean[d] /= count;

    const cov = new Float64Array(dim * dim);
    for (let i = 0; i < count; i += 1) {
      for (let r = 0; r < dim; r += 1) {
        const dr = vecs[i][r] - mean[r];
        const rowOffset = r * dim;
        for (let c = r; c < dim; c += 1) {
          cov[rowOffset + c] += dr * (vecs[i][c] - mean[c]);
        }
      }
    }
    for (let r = 0; r < dim; r += 1) {
      for (let c = 0; c < r; c += 1) {
        cov[r * dim + c] = cov[c * dim + r];
      }
    }

    const seed1 = Float64Array.from({ length: dim }, (_, i) => (i + 1) * 0.13);
    const pc1 = powerIteration3D(cov, dim, seed1);
    const cov2 = new Float64Array(cov);
    for (let r = 0; r < dim; r += 1) {
      for (let c = 0; c < dim; c += 1) {
        cov2[r * dim + c] -= pc1.eigenvalue * pc1.vector[r] * pc1.vector[c];
      }
    }
    const seed2 = Float64Array.from({ length: dim }, (_, i) =>
      Math.cos((i + 1) * 1.1),
    );
    const pc2 = powerIteration3D(cov2, dim, seed2);
    const cov3 = new Float64Array(cov2);
    for (let r = 0; r < dim; r += 1) {
      for (let c = 0; c < dim; c += 1) {
        cov3[r * dim + c] -= pc2.eigenvalue * pc2.vector[r] * pc2.vector[c];
      }
    }
    const seed3 = Float64Array.from({ length: dim }, (_, i) =>
      Math.sin((i + 1) * 1.7),
    );
    const pc3 = powerIteration3D(cov3, dim, seed3);

    const rawX = new Float64Array(count);
    const rawY = new Float64Array(count);
    const rawZ = new Float64Array(count);
    for (let i = 0; i < count; i += 1) {
      let px = 0;
      let py = 0;
      let pz = 0;
      for (let d = 0; d < dim; d += 1) {
        const diff = vecs[i][d] - mean[d];
        px += diff * pc1.vector[d];
        py += diff * pc2.vector[d];
        pz += diff * pc3.vector[d];
      }
      rawX[i] = px;
      rawY[i] = py;
      rawZ[i] = pz;
    }

    const nx = normalizeCloudAxis(rawX, count, 0.86, 0);
    const ny = normalizeCloudAxis(rawY, count, 0.86, 1.1);
    const nz = normalizeCloudAxis(rawZ, count, 0.86, 2.3);
    for (let i = 0; i < count; i += 1) {
      points[i] = { x: nx[i], y: ny[i], z: nz[i] };
    }

    const slices = resolveTrackSlices(beats, tracks);
    const clusters: MultiCloudClusterData[] = slices.map((slice) => {
      const sStart = clamp(slice.startBeatIndex, 0, Math.max(0, count - 1));
      const sEnd = clamp(
        slice.startBeatIndex + Math.max(1, slice.beatCount) - 1,
        sStart,
        Math.max(0, count - 1),
      );
      let sx = 0;
      let sy = 0;
      let sz = 0;
      const n = Math.max(1, sEnd - sStart + 1);
      for (let i = sStart; i <= sEnd; i += 1) {
        sx += points[i].x;
        sy += points[i].y;
        sz += points[i].z;
      }
      const center: Vec3 = { x: sx / n, y: sy / n, z: sz / n };
      let distSq = 0;
      for (let i = sStart; i <= sEnd; i += 1) {
        const dx = points[i].x - center.x;
        const dy = points[i].y - center.y;
        const dz = points[i].z - center.z;
        distSq += dx * dx + dy * dy + dz * dz;
      }
      return {
        trackIndex: slice.trackIndex,
        label: formatShortTrackLabel(slice),
        hue: getMultiTrackHue(slice.trackIndex),
        center,
        radius: clamp(Math.sqrt(distSq / n) * 1.1, 0.16, 0.72),
      };
    });

    const result: Viz3DGeometry = {
      points,
      multiCloud: { clusters },
    };
    byMode[mode] = result;
    return result;
  }

  // Isometric Ridge: central spine at z = 0 plus 7 cross-sectional wireframe ribbons.
  for (let i = 0; i < count; i += 1) {
    const t = count > 1 ? i / (count - 1) : 0.5;
    points[i] = {
      x: (t * 2 - 1) * 1.12,
      y: -0.32 + profile.energy[i] * 0.84,
      z: 0,
    };
  }

  const slices = 7;
  const cols = Math.min(48, Math.max(8, count));
  const rows: Vec3[][] = [];
  for (let s = 0; s < slices; s += 1) {
    const z = ((s / (slices - 1)) * 2 - 1) * 0.72;
    const zFalloff = 0.45 + 0.55 * Math.cos((z / 0.72) * (Math.PI * 0.42));
    const row: Vec3[] = [];
    for (let c = 0; c < cols; c += 1) {
      const t = cols > 1 ? c / (cols - 1) : 0.5;
      const beatIdx = Math.min(count - 1, Math.round(t * (count - 1)));
      const energy = profile.energy[beatIdx] ?? 0.5;
      const bright = profile.brightness[beatIdx] ?? 0.5;
      const wave =
        s === 3
          ? 0
          : Math.sin(t * Math.PI * 3 + s * 0.9) * 0.08 * (0.5 + bright);
      const y = clamp(-0.32 + energy * 0.84 * zFalloff + wave, -0.45, 0.72);
      row.push({
        x: (t * 2 - 1) * 1.12,
        y,
        z,
      });
    }
    rows.push(row);
  }

  const result: Viz3DGeometry = {
    points,
    ridgeMesh: { cols, slices, rows },
  };
  byMode[mode] = result;
  return result;
}

/**
 * Projects all beats for a 3D layout through `camera`, clamping 2D beat coordinates
 * within `[0, width] x [0, height]` while retaining full depth metadata.
 */
export function projectViz3DBeats(
  mode: ThreeDVizMode,
  beats: readonly QuantumBase[],
  camera: Camera3D,
  width: number,
  height: number,
  tracks?: readonly TrackSliceMeta[],
  outPositions?: LayoutPoint[],
  outProjected?: ProjectedPoint3D[],
): {
  positions: LayoutPoint[];
  projected: ProjectedPoint3D[];
  geometry: Viz3DGeometry;
} {
  const geometry = computeViz3DGeometry(mode, beats, tracks);
  const pts = geometry.points;
  const count = pts.length;

  const tx = camera.target?.x ?? 0;
  const ty = camera.target?.y ?? 0;
  const tz = camera.target?.z ?? 0;
  const cosY = Math.cos(camera.yaw);
  const sinY = Math.sin(camera.yaw);
  const cosP = Math.cos(camera.pitch);
  const sinP = Math.sin(camera.pitch);
  const fov = camera.fov;
  const zoom = camera.zoom;
  const panX = camera.panX ?? 0;
  const panY = camera.panY ?? 0;
  const halfW = width * 0.5 + panX;
  const halfH = height * 0.5 + panY;
  const radiusPx = Math.min(width, height) * 0.36;

  const hasOffsetTarget =
    camera.target !== undefined &&
    (Math.abs(tx) > 1e-4 || Math.abs(ty) > 1e-4 || Math.abs(tz) > 1e-4);
  const shouldClamp = !hasOffsetTarget && zoom <= 1.05;

  // Reuse caller-provided arrays in place during camera orbit/focus to avoid
  // allocating 2*N objects per 180Hz frame at 32x/64x visual densities.
  const reusePositions = outPositions && outPositions.length === count;
  const reuseProjected = outProjected && outProjected.length === count;
  const positions: LayoutPoint[] = reusePositions
    ? outPositions
    : new Array(count);
  const projected: ProjectedPoint3D[] = reuseProjected
    ? outProjected
    : new Array(count);

  for (let i = 0; i < count; i += 1) {
    const pt = pts[i];
    const px = pt.x - tx;
    const py = pt.y - ty;
    const pz = pt.z - tz;

    const x1 = px * cosY + pz * sinY;
    const z1 = -px * sinY + pz * cosY;
    const y2 = py * cosP - z1 * sinP;
    const z2 = py * sinP + z1 * cosP;

    const rawDenom = fov - z2;
    const behindCamera = rawDenom < 0.35;
    const scale = (fov / (rawDenom < 0.35 ? 0.35 : rawDenom)) * zoom;
    const sx = halfW + x1 * scale * radiusPx;
    const sy = halfH - y2 * scale * radiusPx;
    const depthNorm = clamp((z2 + 1.25) / 2.5, 0, 1);

    if (reuseProjected) {
      const dst = projected[i];
      dst.x = sx;
      dst.y = sy;
      dst.z = z2;
      dst.scale = scale;
      dst.depthNorm = depthNorm;
      dst.behindCamera = behindCamera;
    } else {
      projected[i] = { x: sx, y: sy, z: z2, scale, depthNorm, behindCamera };
    }

    const cx = shouldClamp ? clamp(sx, 0, width) : sx;
    const cy = shouldClamp ? clamp(sy, 0, height) : sy;
    if (reusePositions) {
      const dst = positions[i];
      dst.x = cx;
      dst.y = cy;
    } else {
      positions[i] = { x: cx, y: cy };
    }
  }

  return { positions, projected, geometry };
}

/**
 * Projects only a sparse set of beat indices in place into `positions` and `projected`
 * when GPU WebGL handles the full point cloud during active camera dragging/orbiting.
 */
export function projectSelectedViz3DIndices(
  geometry: Viz3DGeometry,
  indices: Iterable<number>,
  camera: Camera3D,
  width: number,
  height: number,
  positions: LayoutPoint[],
  projected: ProjectedPoint3D[],
): void {
  const pts = geometry.points;
  const count = pts.length;
  if (count === 0 || positions.length !== count || projected.length !== count) {
    return;
  }

  const tx = camera.target?.x ?? 0;
  const ty = camera.target?.y ?? 0;
  const tz = camera.target?.z ?? 0;
  const cosY = Math.cos(camera.yaw);
  const sinY = Math.sin(camera.yaw);
  const cosP = Math.cos(camera.pitch);
  const sinP = Math.sin(camera.pitch);
  const fov = camera.fov;
  const zoom = camera.zoom;
  const panX = camera.panX ?? 0;
  const panY = camera.panY ?? 0;
  const halfW = width * 0.5 + panX;
  const halfH = height * 0.5 + panY;
  const radiusPx = Math.min(width, height) * 0.36;

  const hasOffsetTarget =
    camera.target !== undefined &&
    (Math.abs(tx) > 1e-4 || Math.abs(ty) > 1e-4 || Math.abs(tz) > 1e-4);
  const shouldClamp = !hasOffsetTarget && zoom <= 1.05;

  for (const i of indices) {
    if (i < 0 || i >= count) {
      continue;
    }
    const pt = pts[i];
    const px = pt.x - tx;
    const py = pt.y - ty;
    const pz = pt.z - tz;

    const x1 = px * cosY + pz * sinY;
    const z1 = -px * sinY + pz * cosY;
    const y2 = py * cosP - z1 * sinP;
    const z2 = py * sinP + z1 * cosP;

    const rawDenom = fov - z2;
    const behindCamera = rawDenom < 0.35;
    const scale = (fov / (rawDenom < 0.35 ? 0.35 : rawDenom)) * zoom;
    const sx = halfW + x1 * scale * radiusPx;
    const sy = halfH - y2 * scale * radiusPx;
    const depthNorm = clamp((z2 + 1.25) / 2.5, 0, 1);

    const dstProj = projected[i];
    dstProj.x = sx;
    dstProj.y = sy;
    dstProj.z = z2;
    dstProj.scale = scale;
    dstProj.depthNorm = depthNorm;
    dstProj.behindCamera = behindCamera;

    const dstPos = positions[i];
    dstPos.x = shouldClamp ? clamp(sx, 0, width) : sx;
    dstPos.y = shouldClamp ? clamp(sy, 0, height) : sy;
  }
}

/**
 * Computes a true 3D model-space Bezier control point for a jump edge between
 * `fromIndex` and `toIndex`, shared by both Canvas2D projection and GPU WebGL tessellation.
 */
export function computeViz3DControlPoint3D(
  mode: ThreeDVizMode,
  fromIndex: number,
  toIndex: number,
  geometry: Viz3DGeometry,
): Vec3 | null {
  const from3 = geometry.points[fromIndex];
  const to3 = geometry.points[toIndex];
  if (!from3 || !to3) {
    return null;
  }

  const mid: Vec3 = {
    x: (from3.x + to3.x) * 0.5,
    y: (from3.y + to3.y) * 0.5,
    z: (from3.z + to3.z) * 0.5,
  };
  const chord3D = Math.hypot(
    to3.x - from3.x,
    to3.y - from3.y,
    to3.z - from3.z,
  );
  const forward = toIndex >= fromIndex;

  if (mode === "helix") {
    const radialScale = forward ? 0.25 : 1.28;
    return {
      x: mid.x * radialScale,
      y: mid.y * radialScale,
      z: mid.z,
    };
  }
  if (mode === "globe") {
    const len = Math.hypot(mid.x, mid.y, mid.z);
    const dir =
      len > 1e-4
        ? { x: mid.x / len, y: mid.y / len, z: mid.z / len }
        : { x: 0, y: 1, z: 0 };
    const orbitR = 0.88 + 0.18 + chord3D * 0.28;
    return {
      x: dir.x * orbitR,
      y: dir.y * orbitR,
      z: dir.z * orbitR,
    };
  }
  if (mode === "torus") {
    if (forward) {
      return {
        x: mid.x * 1.12,
        y: mid.y + 0.34,
        z: mid.z * 1.12,
      };
    }
    return {
      x: mid.x * 0.45,
      y: mid.y - 0.24,
      z: mid.z * 0.45,
    };
  }
  if (mode === "orrery") {
    const orrery = geometry.orrery;
    const fromPlanet = orrery?.beatPlanetIndex[fromIndex] ?? 0;
    const toPlanet = orrery?.beatPlanetIndex[toIndex] ?? 0;
    if (fromPlanet !== toPlanet || !orrery?.planets[fromPlanet]) {
      return {
        x: mid.x * 0.72,
        y: mid.y + (forward ? 0.34 : -0.34) + chord3D * 0.2,
        z: mid.z * 0.72,
      };
    }
    const planetCenter = orrery.planets[fromPlanet].center;
    const dx = mid.x - planetCenter.x;
    const dy = mid.y - planetCenter.y;
    const dz = mid.z - planetCenter.z;
    const len = Math.hypot(dx, dy, dz);
    const lift = 0.08 + chord3D * 0.22;
    return len > 1e-4
      ? {
          x: mid.x + (dx / len) * lift,
          y: mid.y + (dy / len) * lift,
          z: mid.z + (dz / len) * lift,
        }
      : { x: mid.x, y: mid.y + lift, z: mid.z };
  }
  if (mode === "multi-orrery") {
    const mo = geometry.multiOrrery;
    const fromSys = mo?.beatSystemIndex[fromIndex] ?? 0;
    const toSys = mo?.beatSystemIndex[toIndex] ?? 0;
    const fromPlanet = mo?.beatPlanetIndex[fromIndex] ?? 0;
    const toPlanet = mo?.beatPlanetIndex[toIndex] ?? 0;
    if (fromSys !== toSys) {
      return {
        x: mid.x,
        y: mid.y + (forward ? 0.44 : -0.38) + chord3D * 0.2,
        z: mid.z,
      };
    }
    if (fromPlanet !== toPlanet || !mo?.planets[fromPlanet]) {
      return {
        x: mid.x * 0.8 + (mo?.systems[fromSys]?.center.x ?? 0) * 0.2,
        y: mid.y + (forward ? 0.24 : -0.24) + chord3D * 0.16,
        z: mid.z * 0.8 + (mo?.systems[fromSys]?.center.z ?? 0) * 0.2,
      };
    }
    const planetCenter = mo.planets[fromPlanet].center;
    const dx = mid.x - planetCenter.x;
    const dy = mid.y - planetCenter.y;
    const dz = mid.z - planetCenter.z;
    const len = Math.hypot(dx, dy, dz);
    const lift = 0.06 + chord3D * 0.2;
    return len > 1e-4
      ? {
          x: mid.x + (dx / len) * lift,
          y: mid.y + (dy / len) * lift,
          z: mid.z + (dz / len) * lift,
        }
      : { x: mid.x, y: mid.y + lift, z: mid.z };
  }
  if (mode === "multi-cloud" || mode === "manifold") {
    const dx = to3.x - from3.x;
    const dz = to3.z - from3.z;
    const horizLen = Math.hypot(dx, dz);
    const bow = Math.min(0.32, 0.08 + chord3D * 0.22) * (forward ? 1 : -1);
    return horizLen > 1e-4
      ? {
          x: mid.x + (-dz / horizLen) * bow * 0.5,
          y: mid.y + bow,
          z: mid.z + (dx / horizLen) * bow * 0.5,
        }
      : { x: mid.x, y: mid.y + bow, z: mid.z };
  }
  // Ridge separates forward vaults above the peaks from backward loops below the floor.
  if (forward) {
    return {
      x: mid.x,
      y: Math.max(from3.y, to3.y) + 0.28 + chord3D * 0.26,
      z: 0.12,
    };
  }
  return {
    x: mid.x,
    y: -0.58 - chord3D * 0.18,
    z: -0.18,
  };
}

/**
 * Computes and projects a true 3D Bezier control point for a jump edge between `fromIndex`
 * and `toIndex`, so edge arcs orbit consistently with the camera.
 */
export function resolveViz3DControlPoint(
  mode: ThreeDVizMode,
  fromIndex: number,
  toIndex: number,
  geometry: Viz3DGeometry,
  camera: Camera3D,
  width: number,
  height: number,
): [number, number] {
  const ctrl3 = computeViz3DControlPoint3D(mode, fromIndex, toIndex, geometry);
  if (!ctrl3) {
    return [width * 0.5, height * 0.5];
  }
  const projected = projectPoint3D(ctrl3, camera, width, height);
  return [projected.x, projected.y];
}

function createPositioner3D(mode: ThreeDVizMode): LayoutPositioner {
  const camera = getDefaultCamera3D(mode);
  return (data, width, height) =>
    projectViz3DBeats(mode, data.beats, camera, width, height, data.tracks)
      .positions;
}

function createControlPointResolver3D(
  mode: ThreeDVizMode,
): LayoutEdgeControlPointResolver {
  const camera = getDefaultCamera3D(mode);
  return ({ fromIndex, toIndex, data, center }) => {
    const geometry = computeViz3DGeometry(mode, data.beats, data.tracks);
    return resolveViz3DControlPoint(
      mode,
      fromIndex,
      toIndex,
      geometry,
      camera,
      center.x * 2,
      center.y * 2,
    );
  };
}

/**
 * Creates a default-camera positioner for the 3D Helix Tunnel visualization.
 */
export function createHelixPositioner(): LayoutPositioner {
  return createPositioner3D("helix");
}

/**
 * Creates a default-camera edge control point resolver for the 3D Helix Tunnel visualization.
 */
export function createHelixControlPointResolver(): LayoutEdgeControlPointResolver {
  return createControlPointResolver3D("helix");
}

/**
 * Creates a default-camera positioner for the 3D Harmonic Globe visualization.
 */
export function createGlobePositioner(): LayoutPositioner {
  return createPositioner3D("globe");
}

/**
 * Creates a default-camera edge control point resolver for the 3D Harmonic Globe visualization.
 */
export function createGlobeControlPointResolver(): LayoutEdgeControlPointResolver {
  return createControlPointResolver3D("globe");
}

/**
 * Creates a default-camera positioner for the 3D Torus Knot visualization.
 */
export function createTorusPositioner(): LayoutPositioner {
  return createPositioner3D("torus");
}

/**
 * Creates a default-camera edge control point resolver for the 3D Torus Knot visualization.
 */
export function createTorusControlPointResolver(): LayoutEdgeControlPointResolver {
  return createControlPointResolver3D("torus");
}

/**
 * Creates a default-camera positioner for the 3D Isometric Ridge visualization.
 */
export function createRidgePositioner(): LayoutPositioner {
  return createPositioner3D("ridge");
}

/**
 * Creates a default-camera edge control point resolver for the 3D Isometric Ridge visualization.
 */
export function createRidgeControlPointResolver(): LayoutEdgeControlPointResolver {
  return createControlPointResolver3D("ridge");
}

/**
 * Creates a default-camera positioner for the 3D Harmonic Orrery visualization.
 */
export function createOrreryPositioner(): LayoutPositioner {
  return createPositioner3D("orrery");
}

/**
 * Creates a default-camera edge control point resolver for the 3D Harmonic Orrery visualization.
 */
export function createOrreryControlPointResolver(): LayoutEdgeControlPointResolver {
  return createControlPointResolver3D("orrery");
}

/**
 * Creates a default-camera positioner for the 3D Acoustic Manifold visualization.
 */
export function createManifoldPositioner(): LayoutPositioner {
  return createPositioner3D("manifold");
}

/**
 * Creates a default-camera edge control point resolver for the 3D Acoustic Manifold visualization.
 */
export function createManifoldControlPointResolver(): LayoutEdgeControlPointResolver {
  return createControlPointResolver3D("manifold");
}

/**
 * Creates a default-camera positioner for the 3D Multi-System Orrery visualization.
 */
export function createMultiOrreryPositioner(): LayoutPositioner {
  return createPositioner3D("multi-orrery");
}

/**
 * Creates a default-camera edge control point resolver for the 3D Multi-System Orrery visualization.
 */
export function createMultiOrreryControlPointResolver(): LayoutEdgeControlPointResolver {
  return createControlPointResolver3D("multi-orrery");
}

/**
 * Creates a default-camera positioner for the 3D Shared Acoustic Cloud visualization.
 */
export function createMultiCloudPositioner(): LayoutPositioner {
  return createPositioner3D("multi-cloud");
}

/**
 * Creates a default-camera edge control point resolver for the 3D Shared Acoustic Cloud visualization.
 */
export function createMultiCloudControlPointResolver(): LayoutEdgeControlPointResolver {
  return createControlPointResolver3D("multi-cloud");
}
