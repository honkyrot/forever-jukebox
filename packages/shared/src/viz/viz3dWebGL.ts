import { ANCHOR_HIGHLIGHT_COLOR } from "../constants/visualization";
import type { Edge, QuantumBase } from "../engine/types";
import type { CustomVizRenderHelpers } from "./dataDrivenRenderers";
import { getMultiTrackHue } from "./multiTrackLayouts";
import {
  computeViz3DControlPoint3D,
  type Camera3D,
  type ThreeDVizMode,
  type Vec3,
  type Viz3DGeometry,
} from "./viz3dLayouts";

const VERTEX_STRIDE_FLOATS = 7; // x, y, z, r, g, b, a
const VERTEX_STRIDE_BYTES = VERTEX_STRIDE_FLOATS * Float32Array.BYTES_PER_ELEMENT;
const EDGE_ARC_SEGMENTS = 10;

const VERTEX_SHADER_SOURCE = `
precision highp float;

attribute vec3 aPos;
attribute vec4 aColor;

uniform vec3 uTarget;
uniform float uCosY;
uniform float uSinY;
uniform float uCosP;
uniform float uSinP;
uniform float uFov;
uniform float uZoom;
uniform vec2 uSize;
uniform vec2 uPan;
uniform float uDpr;
uniform float uPointScale;
uniform float uMinRadius;
uniform float uVertIsPoints;
uniform float uDepthPow;
uniform float uMinAlpha;
uniform float uNoDepthFade;

varying mediump vec4 vColor;

void main() {
  vec3 p = aPos - uTarget;
  float x1 = p.x * uCosY + p.z * uSinY;
  float z1 = -p.x * uSinY + p.z * uCosY;
  float y2 = p.y * uCosP - z1 * uSinP;
  float z2 = p.y * uSinP + z1 * uCosP;

  float rawDenom = uFov - z2;
  if (rawDenom < 0.35) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vColor = vec4(0.0);
    return;
  }

  float persp = uFov / rawDenom;
  float scale = persp * uZoom;
  float radiusPx = min(uSize.x, uSize.y) * 0.36;
  float sx = uSize.x * 0.5 + uPan.x + x1 * scale * radiusPx;
  float sy = uSize.y * 0.5 + uPan.y - y2 * scale * radiusPx;

  float ndcX = (sx / max(1.0, uSize.x)) * 2.0 - 1.0;
  float ndcY = 1.0 - (sy / max(1.0, uSize.y)) * 2.0;
  float depthNorm = clamp((z2 + 1.25) / 2.5, 0.0, 1.0);
  float ndcZ = 1.0 - depthNorm * 1.9;

  gl_Position = vec4(ndcX, ndcY, clamp(ndcZ, -0.99, 0.99), 1.0);

  if (uNoDepthFade > 0.5) {
    vColor = aColor;
  } else {
    float depthCurve = pow(max(0.0001, depthNorm), uDepthPow);
    float depthFade = uVertIsPoints > 0.5
      ? clamp(uMinAlpha + (1.0 - uMinAlpha) * depthCurve, uMinAlpha, 0.98)
      : clamp(0.16 + 0.56 * depthCurve, 0.08, 0.88);
    vColor = vec4(aColor.rgb, aColor.a * depthFade);
  }

  if (uVertIsPoints > 0.5) {
    float baseRadius = clamp(1.4 + depthNorm * 2.2, 1.2, 3.8);
    float radius = clamp(baseRadius * uPointScale, uMinRadius, 3.8);
    gl_PointSize = max(1.5, (radius * 2.0 + 1.0) * uDpr);
  } else {
    gl_PointSize = 1.0;
  }
}
`;

const FRAGMENT_SHADER_SOURCE = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform float uFragIsPoints;
uniform float uSquare;

varying mediump vec4 vColor;

void main() {
  if (vColor.a <= 0.004) {
    discard;
  }
  if (uFragIsPoints > 0.5) {
    if (uSquare < 0.5) {
      vec2 d = gl_PointCoord - vec2(0.5);
      float r = length(d);
      if (r > 0.5) {
        discard;
      }
      float edge = smoothstep(0.5, 0.16, r);
      float core = smoothstep(0.32, 0.0, r) * 0.22;
      vec3 rgb = min(vec3(1.0), vColor.rgb + vec3(core));
      gl_FragColor = vec4(rgb, vColor.a * edge);
    } else {
      gl_FragColor = vColor;
    }
  } else {
    gl_FragColor = vColor;
  }
}
`;

type RgbaTuple = [number, number, number, number];

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function hslToRgb(hDeg: number, sPct: number, lPct: number): [number, number, number] {
  const h = (((hDeg % 360) + 360) % 360) / 360;
  const s = clamp01(sPct / 100);
  const l = clamp01(lPct / 100);
  if (s === 0) {
    return [l, l, l];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (tIn: number): number => {
    let t = tIn;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [hue2rgb(h + 1 / 3), hue2rgb(h), hue2rgb(h - 1 / 3)];
}

/**
 * Parses common CSS color strings (`#rgb`, `#rrggbb`, `rgb()`, `rgba()`, `hsl()`, `hsla()`)
 * into normalized `[r, g, b, a]` floats in `[0, 1]` for GPU vertex buffers.
 */
export function parseCssColorToRgba(
  cssColor: string,
  fallback: RgbaTuple = [0.51, 0.84, 1.0, 1.0],
): RgbaTuple {
  const raw = cssColor.trim();
  if (raw.startsWith("#")) {
    const hex = raw.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = Number.parseInt(hex[0] + hex[0], 16);
      const g = Number.parseInt(hex[1] + hex[1], 16);
      const b = Number.parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? Number.parseInt(hex[3] + hex[3], 16) / 255 : 1;
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return [r / 255, g / 255, b / 255, clamp01(a)];
      }
    } else if (hex.length === 6 || hex.length === 8) {
      const r = Number.parseInt(hex.slice(0, 2), 16);
      const g = Number.parseInt(hex.slice(2, 4), 16);
      const b = Number.parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return [r / 255, g / 255, b / 255, clamp01(a)];
      }
    }
    return fallback;
  }

  const lower = raw.toLowerCase();
  if (lower.startsWith("hsl")) {
    const match = lower.match(
      /^hsla?\(\s*([-+]?\d*\.?\d+)\s*[,\s]\s*([-+]?\d*\.?\d+)%?\s*[,\s]\s*([-+]?\d*\.?\d+)%?(?:\s*[,/]\s*([-+]?\d*\.?\d+))?\s*\)$/,
    );
    if (match) {
      const h = Number.parseFloat(match[1]);
      const s = Number.parseFloat(match[2]);
      const l = Number.parseFloat(match[3]);
      const a = match[4] !== undefined ? Number.parseFloat(match[4]) : 1;
      if (Number.isFinite(h) && Number.isFinite(s) && Number.isFinite(l)) {
        const [r, g, b] = hslToRgb(h, s, l);
        return [r, g, b, clamp01(Number.isFinite(a) ? a : 1)];
      }
    }
    return fallback;
  }

  if (lower.startsWith("rgb")) {
    const match = lower.match(
      /^rgba?\(\s*([-+]?\d*\.?\d+)\s*[,\s]\s*([-+]?\d*\.?\d+)\s*[,\s]\s*([-+]?\d*\.?\d+)(?:\s*[,/]\s*([-+]?\d*\.?\d+))?\s*\)$/,
    );
    if (match) {
      const r = Number.parseFloat(match[1]);
      const g = Number.parseFloat(match[2]);
      const b = Number.parseFloat(match[3]);
      const a = match[4] !== undefined ? Number.parseFloat(match[4]) : 1;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return [
          clamp01(r / 255),
          clamp01(g / 255),
          clamp01(b / 255),
          clamp01(Number.isFinite(a) ? a : 1),
        ];
      }
    }
  }

  return fallback;
}

/**
 * Returns `true` when `WebGL3DLayer` draws the complete backdrop wireframe for `mode`,
 * allowing `baseCanvas` to skip per-frame Canvas2D clears and draws during camera motion.
 */
export function webglDrawsCompleteBackdrop(mode: ThreeDVizMode): boolean {
  return (
    mode === "manifold" ||
    mode === "helix" ||
    mode === "globe" ||
    mode === "torus" ||
    mode === "ridge"
  );
}

/**
 * Appends a polyline of 3D points as GL_LINES pairs into `out`.
 */
function pushPolyline3D(
  out: number[],
  pts: readonly Vec3[],
  r: number,
  g: number,
  b: number,
  a: number,
  closed: boolean,
): void {
  if (pts.length < 2) {
    return;
  }
  const limit = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < limit; i += 1) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % pts.length];
    out.push(p0.x, p0.y, p0.z, r, g, b, a);
    out.push(p1.x, p1.y, p1.z, r, g, b, a);
  }
}

/**
 * Builds model-space GL_LINES backdrop wireframes for 3D visualizers so the GPU
 * renders the full cage/grid without touching Canvas2D.
 */
function buildBackdropLines(
  mode: ThreeDVizMode,
  geometry: Viz3DGeometry,
  themeRgb: [number, number, number],
): Float32Array {
  const out: number[] = [];
  const [tr, tg, tb] = themeRgb;

  if (mode === "manifold" || mode === "multi-cloud") {
    const axisSpan = mode === "manifold" ? 0.96 : 0.92;
    const axisA = mode === "manifold" ? 0.16 : 0.18;
    pushPolyline3D(
      out,
      [{ x: -axisSpan, y: 0, z: 0 }, { x: axisSpan, y: 0, z: 0 }],
      tr, tg, tb, axisA, false,
    );
    pushPolyline3D(
      out,
      [{ x: 0, y: -axisSpan, z: 0 }, { x: 0, y: axisSpan, z: 0 }],
      tr, tg, tb, axisA, false,
    );
    pushPolyline3D(
      out,
      [{ x: 0, y: 0, z: -axisSpan }, { x: 0, y: 0, z: axisSpan }],
      tr, tg, tb, axisA, false,
    );
    const eq: Vec3[] = [];
    for (let s = 0; s < 40; s += 1) {
      const a = (s / 40) * Math.PI * 2;
      eq.push({ x: Math.cos(a) * axisSpan, y: 0, z: Math.sin(a) * axisSpan });
    }
    pushPolyline3D(out, eq, tr, tg, tb, 0.12, true);
  } else if (mode === "helix") {
    pushPolyline3D(
      out,
      [{ x: 0, y: 0, z: -1.1 }, { x: 0, y: 0, z: 1.1 }],
      tr, tg, tb, 0.2, false,
    );
    for (let k = 0; k < 5; k += 1) {
      const z = -1.0 + (k / 4) * 2.0;
      const ring: Vec3[] = [];
      for (let s = 0; s < 28; s += 1) {
        const a = (s / 28) * Math.PI * 2;
        ring.push({ x: Math.cos(a) * 0.68, y: Math.sin(a) * 0.68, z });
      }
      pushPolyline3D(out, ring, tr, tg, tb, 0.16, true);
    }
  } else if (mode === "globe") {
    const r = 0.88;
    for (const lat of [-Math.PI / 4, 0, Math.PI / 4]) {
      const cr = Math.cos(lat) * r;
      const y = Math.sin(lat) * r;
      const ring: Vec3[] = [];
      for (let s = 0; s < 36; s += 1) {
        const a = (s / 36) * Math.PI * 2;
        ring.push({ x: cr * Math.cos(a), y, z: cr * Math.sin(a) });
      }
      pushPolyline3D(out, ring, tr, tg, tb, lat === 0 ? 0.22 : 0.13, true);
    }
    for (let m = 0; m < 6; m += 1) {
      const lon = (m / 6) * Math.PI;
      const ring: Vec3[] = [];
      for (let s = 0; s < 32; s += 1) {
        const a = (s / 32) * Math.PI * 2;
        ring.push({
          x: Math.cos(a) * Math.cos(lon) * r,
          y: Math.sin(a) * r,
          z: Math.cos(a) * Math.sin(lon) * r,
        });
      }
      pushPolyline3D(out, ring, tr, tg, tb, 0.12, true);
    }
  } else if (mode === "torus") {
    const R = 0.66;
    const r = 0.27;
    for (let m = 0; m < 12; m += 1) {
      const u = (m / 12) * Math.PI * 2;
      const ring: Vec3[] = [];
      for (let s = 0; s < 18; s += 1) {
        const v = (s / 18) * Math.PI * 2;
        const radial = R + r * Math.cos(v);
        ring.push({
          x: radial * Math.cos(u),
          y: r * Math.sin(v),
          z: radial * Math.sin(u),
        });
      }
      pushPolyline3D(out, ring, tr, tg, tb, 0.14, true);
    }
    for (let k = 0; k < 4; k += 1) {
      const v = (k / 4) * Math.PI * 2;
      const radial = R + r * Math.cos(v);
      const y = r * Math.sin(v);
      const ring: Vec3[] = [];
      for (let s = 0; s < 40; s += 1) {
        const u = (s / 40) * Math.PI * 2;
        ring.push({ x: radial * Math.cos(u), y, z: radial * Math.sin(u) });
      }
      pushPolyline3D(out, ring, tr, tg, tb, 0.14, true);
    }
  } else if (mode === "ridge" && geometry.ridgeMesh) {
    const mesh = geometry.ridgeMesh;
    for (let s = 0; s < mesh.rows.length; s += 1) {
      const isCenter = s === Math.floor(mesh.slices / 2);
      pushPolyline3D(out, mesh.rows[s], tr, tg, tb, isCenter ? 0.42 : 0.16, false);
    }
  }

  return new Float32Array(out);
}

type UniformLocations = {
  uTarget: WebGLUniformLocation | null;
  uCosY: WebGLUniformLocation | null;
  uSinY: WebGLUniformLocation | null;
  uCosP: WebGLUniformLocation | null;
  uSinP: WebGLUniformLocation | null;
  uFov: WebGLUniformLocation | null;
  uZoom: WebGLUniformLocation | null;
  uSize: WebGLUniformLocation | null;
  uPan: WebGLUniformLocation | null;
  uDpr: WebGLUniformLocation | null;
  uPointScale: WebGLUniformLocation | null;
  uMinRadius: WebGLUniformLocation | null;
  uVertIsPoints: WebGLUniformLocation | null;
  uFragIsPoints: WebGLUniformLocation | null;
  uSquare: WebGLUniformLocation | null;
  uDepthPow: WebGLUniformLocation | null;
  uMinAlpha: WebGLUniformLocation | null;
  uNoDepthFade: WebGLUniformLocation | null;
};

/**
 * Hardware-composited WebGL layer for all 3D visualizers. Draws backdrop wireframes,
 * pre-tessellated 3D branch arcs, spine trajectories, and glowing particles directly
 * on the GPU so `baseCanvas` stays completely idle during 180Hz camera dragging.
 */
export class WebGL3DLayer {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext;
  private program: WebGLProgram;
  private aPosLoc: number;
  private aColorLoc: number;
  private uniforms: UniformLocations;
  private backdropBuffer: WebGLBuffer | null = null;
  private edgeBuffer: WebGLBuffer | null = null;
  private pointBuffer: WebGLBuffer | null = null;
  private lineBuffer: WebGLBuffer | null = null;
  private backdropVertexCount = 0;
  private edgeVertexCount = 0;
  private pointCount = 0;
  private lineVertexCount = 0;
  private cachedBeatsRef: readonly QuantumBase[] | null = null;
  private cachedStyleKey = "";
  private contextLost = false;

  constructor(canvas: HTMLCanvasElement, gl: WebGLRenderingContext) {
    this.canvas = canvas;
    this.gl = gl;

    const vShader = this.compileShader(gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
    const fShader = this.compileShader(gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);
    const program = gl.createProgram();
    if (!program) {
      throw new Error("Failed to allocate WebGL program");
    }
    gl.attachShader(program, vShader);
    gl.attachShader(program, fShader);
    gl.linkProgram(program);
    gl.deleteShader(vShader);
    gl.deleteShader(fShader);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const info = gl.getProgramInfoLog(program) || "WebGL program link failed";
      gl.deleteProgram(program);
      throw new Error(info);
    }

    this.program = program;
    this.aPosLoc = gl.getAttribLocation(program, "aPos");
    this.aColorLoc = gl.getAttribLocation(program, "aColor");
    this.uniforms = {
      uTarget: gl.getUniformLocation(program, "uTarget"),
      uCosY: gl.getUniformLocation(program, "uCosY"),
      uSinY: gl.getUniformLocation(program, "uSinY"),
      uCosP: gl.getUniformLocation(program, "uCosP"),
      uSinP: gl.getUniformLocation(program, "uSinP"),
      uFov: gl.getUniformLocation(program, "uFov"),
      uZoom: gl.getUniformLocation(program, "uZoom"),
      uSize: gl.getUniformLocation(program, "uSize"),
      uPan: gl.getUniformLocation(program, "uPan"),
      uDpr: gl.getUniformLocation(program, "uDpr"),
      uPointScale: gl.getUniformLocation(program, "uPointScale"),
      uMinRadius: gl.getUniformLocation(program, "uMinRadius"),
      uVertIsPoints: gl.getUniformLocation(program, "uVertIsPoints"),
      uFragIsPoints: gl.getUniformLocation(program, "uFragIsPoints"),
      uSquare: gl.getUniformLocation(program, "uSquare"),
      uDepthPow: gl.getUniformLocation(program, "uDepthPow"),
      uMinAlpha: gl.getUniformLocation(program, "uMinAlpha"),
      uNoDepthFade: gl.getUniformLocation(program, "uNoDepthFade"),
    };

    canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      this.contextLost = true;
      this.cachedBeatsRef = null;
      this.cachedStyleKey = "";
    });
    canvas.addEventListener("webglcontextrestored", () => {
      this.contextLost = false;
      this.cachedBeatsRef = null;
      this.cachedStyleKey = "";
    });
  }

  private compileShader(type: number, source: string): WebGLShader {
    const { gl } = this;
    const shader = gl.createShader(type);
    if (!shader) {
      throw new Error("Failed to allocate WebGL shader");
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const info = gl.getShaderInfoLog(shader) || "WebGL shader compile failed";
      gl.deleteShader(shader);
      throw new Error(info);
    }
    return shader;
  }

  /**
   * Clears the WebGL framebuffer cleanly when no track data is loaded.
   */
  clear(): void {
    if (this.contextLost || this.gl.isContextLost()) {
      return;
    }
    const { gl } = this;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  }

  /**
   * Releases GPU buffers and shader program when the owning visualization is destroyed.
   */
  dispose(): void {
    const { gl } = this;
    if (!gl.isContextLost()) {
      if (this.backdropBuffer) gl.deleteBuffer(this.backdropBuffer);
      if (this.edgeBuffer) gl.deleteBuffer(this.edgeBuffer);
      if (this.pointBuffer) gl.deleteBuffer(this.pointBuffer);
      if (this.lineBuffer) gl.deleteBuffer(this.lineBuffer);
      gl.deleteProgram(this.program);
    }
    this.backdropBuffer = null;
    this.edgeBuffer = null;
    this.pointBuffer = null;
    this.lineBuffer = null;
    this.cachedBeatsRef = null;
    this.cachedStyleKey = "";
    this.backdropVertexCount = 0;
    this.edgeVertexCount = 0;
    this.pointCount = 0;
    this.lineVertexCount = 0;
  }

  /**
   * Uploads backdrop, curved branch edges, spine trajectories, and particles to GPU VRAM
   * once whenever the mode, track geometry, coloring mode, density, or anchor edge changes.
   */
  private ensureBuffers(
    mode: ThreeDVizMode,
    geometry: Viz3DGeometry,
    helpers: CustomVizRenderHelpers,
    sampledEdges: readonly Edge[],
    anchorEdge: Edge | null,
    allEdges: readonly Edge[],
    maxDistance: number,
  ): void {
    const { data, theme, visualPreferences } = helpers;
    const points = geometry.points;
    const density = visualPreferences.visualDensity ?? 1;
    const effectMode = visualPreferences.visualEffectMode;
    const anchorId = anchorEdge?.id ?? -1;
    const styleKey = `${mode}|${points.length}|${effectMode}|${density}|${theme.beatHighlight}|${theme.beatFill}|${sampledEdges.length}|${anchorId}`;

    if (this.cachedBeatsRef === data.beats && this.cachedStyleKey === styleKey) {
      return;
    }

    const count = points.length;
    const isManifold = mode === "manifold";
    const manifoldAmps = isManifold ? geometry.manifold?.amplitudes : undefined;
    const isMultiTrackSpace = mode === "multi-orrery" || mode === "multi-cloud";
    const pointData = new Float32Array(count * VERTEX_STRIDE_FLOATS);

    let bestDistanceByBeat: Float64Array | null = null;
    if (effectMode === "2") {
      bestDistanceByBeat = new Float64Array(count).fill(maxDistance);
      for (const e of allEdges) {
        if (e.deleted) continue;
        const srcIdx = e.src.which;
        if (srcIdx >= 0 && srcIdx < count && e.distance < bestDistanceByBeat[srcIdx]) {
          bestDistanceByBeat[srcIdx] = e.distance;
        }
      }
    }

    const highlightRgb: [number, number, number] = theme.beatHighlightRgb
      ? [
          theme.beatHighlightRgb.r / 255,
          theme.beatHighlightRgb.g / 255,
          theme.beatHighlightRgb.b / 255,
        ]
      : isManifold
        ? [0.51, 0.84, 1.0]
        : [1.0, 0.84, 0.51];
    const highlightRgba: RgbaTuple = [...highlightRgb, 1];
    const spineFallbackRgba: RgbaTuple = theme.beatHighlightRgb
      ? highlightRgba
      : [1.0, 1.0, 1.0, 1.0];

    for (let i = 0; i < count; i += 1) {
      let rgba: RgbaTuple = highlightRgba;
      if (effectMode === "0") {
        if (isMultiTrackSpace) {
          const [r, g, b] = hslToRgb(getMultiTrackHue(data.beats[i]?.trackIndex ?? 0), 88, 66);
          rgba = [r, g, b, 1];
        } else if (isManifold) {
          rgba = parseCssColorToRgba(
            helpers.resolvePitchBeatColor(i, 1, theme.beatFill),
            highlightRgba,
          );
        }
      } else if (effectMode === "1") {
        const [r, g, b] = hslToRgb((i / Math.max(1, count)) * 360, 100, 65);
        rgba = [r, g, b, 1];
      } else if (effectMode === "2") {
        const bestDist = bestDistanceByBeat ? bestDistanceByBeat[i] : maxDistance;
        const sim = maxDistance > 0 ? 1 - bestDist / maxDistance : 1;
        const [r, g, b] = hslToRgb(sim * 140, 100, 62);
        rgba = [r, g, b, 1];
      } else if (effectMode === "3") {
        rgba = parseCssColorToRgba(
          helpers.resolveEngineBeatColor(i, 1, theme.beatFill),
          highlightRgba,
        );
      } else {
        rgba = parseCssColorToRgba(
          helpers.resolvePitchBeatColor(i, 1, theme.beatFill),
          highlightRgba,
        );
      }

      const off = i * VERTEX_STRIDE_FLOATS;
      pointData[off] = points[i].x;
      pointData[off + 1] = points[i].y;
      pointData[off + 2] = points[i].z;
      pointData[off + 3] = rgba[0];
      pointData[off + 4] = rgba[1];
      pointData[off + 5] = rgba[2];
      // Modulate Manifold vertex alpha by per-beat relative amplitude (loud = 1.0, quiet fades out).
      pointData[off + 6] = manifoldAmps ? (manifoldAmps[i] ?? 1.0) : 1.0;
    }

    // Build chronological spine / hop-filtered birdsong trajectory line buffer.
    const hopLimit = isManifold
      ? density >= 128
        ? 0.22
        : density >= 32
          ? 0.28
          : density >= 8
            ? 0.42
            : density >= 4
              ? 0.55
              : 0.72
      : Number.POSITIVE_INFINITY;
    const hopLimitSq = hopLimit * hopLimit;
    const lineAlphaScale = isManifold
      ? density >= 128
        ? 0.26
        : density >= 64
          ? 0.34
          : density >= 32
            ? 0.44
            : density >= 16
              ? 0.55
              : density >= 8
                ? 0.68
                : density >= 4
                  ? 0.82
                  : 1.0
      : density >= 32
        ? 0.48
        : density >= 8
          ? 0.68
          : 0.9;

    let segCount = 0;
    for (let i = 0; i < count - 1; i += 1) {
      if (
        isMultiTrackSpace &&
        (data.beats[i]?.trackIndex ?? 0) !== (data.beats[i + 1]?.trackIndex ?? 0)
      ) {
        continue;
      }
      if (isManifold) {
        if (
          manifoldAmps &&
          (manifoldAmps[i] ?? 1) < 0.012 &&
          (manifoldAmps[i + 1] ?? 1) < 0.012
        ) {
          continue;
        }
        const a = points[i];
        const b = points[i + 1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dz = b.z - a.z;
        if (dx * dx + dy * dy + dz * dz > hopLimitSq) {
          continue;
        }
      }
      segCount += 1;
    }

    const lineData = new Float32Array(segCount * 2 * VERTEX_STRIDE_FLOATS);
    let writeOff = 0;
    for (let i = 0; i < count - 1; i += 1) {
      if (
        isMultiTrackSpace &&
        (data.beats[i]?.trackIndex ?? 0) !== (data.beats[i + 1]?.trackIndex ?? 0)
      ) {
        continue;
      }
      const a = points[i];
      const b = points[i + 1];
      const ampA = manifoldAmps ? (manifoldAmps[i] ?? 1) : 1;
      const ampB = manifoldAmps ? (manifoldAmps[i + 1] ?? 1) : 1;
      if (isManifold) {
        if (ampA < 0.012 && ampB < 0.012) {
          continue;
        }
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dz = b.z - a.z;
        if (dx * dx + dy * dy + dz * dz > hopLimitSq) {
          continue;
        }
      }
      const pOffA = i * VERTEX_STRIDE_FLOATS;
      const pOffB = (i + 1) * VERTEX_STRIDE_FLOATS;
      const usePointColor = isManifold || (isMultiTrackSpace && effectMode === "0");

      lineData[writeOff] = a.x;
      lineData[writeOff + 1] = a.y;
      lineData[writeOff + 2] = a.z;
      lineData[writeOff + 3] = usePointColor ? pointData[pOffA + 3] : spineFallbackRgba[0];
      lineData[writeOff + 4] = usePointColor ? pointData[pOffA + 4] : spineFallbackRgba[1];
      lineData[writeOff + 5] = usePointColor ? pointData[pOffA + 5] : spineFallbackRgba[2];
      lineData[writeOff + 6] = lineAlphaScale * ampA;
      writeOff += VERTEX_STRIDE_FLOATS;

      lineData[writeOff] = b.x;
      lineData[writeOff + 1] = b.y;
      lineData[writeOff + 2] = b.z;
      lineData[writeOff + 3] = usePointColor ? pointData[pOffB + 3] : spineFallbackRgba[0];
      lineData[writeOff + 4] = usePointColor ? pointData[pOffB + 4] : spineFallbackRgba[1];
      lineData[writeOff + 5] = usePointColor ? pointData[pOffB + 5] : spineFallbackRgba[2];
      lineData[writeOff + 6] = lineAlphaScale * ampB;
      writeOff += VERTEX_STRIDE_FLOATS;
    }

    // Pre-tessellate sampled 3D quadratic Bezier branch arcs + anchor arc into GPU lines.
    const edgeVerts: number[] = [];
    const pushQuadraticArc = (
      fromIdx: number,
      toIdx: number,
      r: number,
      g: number,
      b: number,
      a: number,
    ) => {
      const p0 = points[fromIdx];
      const p2 = points[toIdx];
      if (!p0 || !p2) return;
      const ctrl = computeViz3DControlPoint3D(mode, fromIdx, toIdx, geometry);
      if (!ctrl) {
        edgeVerts.push(p0.x, p0.y, p0.z, r, g, b, a);
        edgeVerts.push(p2.x, p2.y, p2.z, r, g, b, a);
        return;
      }
      let prevX = p0.x;
      let prevY = p0.y;
      let prevZ = p0.z;
      for (let s = 1; s <= EDGE_ARC_SEGMENTS; s += 1) {
        const t = s / EDGE_ARC_SEGMENTS;
        const omt = 1 - t;
        const nx = omt * omt * p0.x + 2 * omt * t * ctrl.x + t * t * p2.x;
        const ny = omt * omt * p0.y + 2 * omt * t * ctrl.y + t * t * p2.y;
        const nz = omt * omt * p0.z + 2 * omt * t * ctrl.z + t * t * p2.z;
        edgeVerts.push(prevX, prevY, prevZ, r, g, b, a);
        edgeVerts.push(nx, ny, nz, r, g, b, a);
        prevX = nx;
        prevY = ny;
        prevZ = nz;
      }
    };

    const edgeAlphaBase = isManifold ? 0.32 : 0.56;
    for (let i = 0; i < sampledEdges.length; i += 1) {
      const edge = sampledEdges[i];
      const srcIdx = edge.src.which;
      const destIdx = edge.dest.which;
      if (srcIdx < 0 || srcIdx >= count || destIdx < 0 || destIdx >= count) continue;

      const srcTrack = data.beats[srcIdx]?.trackIndex ?? 0;
      const destTrack = data.beats[destIdx]?.trackIndex ?? 0;
      const isCrossTrack = isMultiTrackSpace && srcTrack !== destTrack;

      let er = highlightRgb[0];
      let eg = highlightRgb[1];
      let eb = highlightRgb[2];
      let ea = edgeAlphaBase;

      if (effectMode === "0") {
        if (isMultiTrackSpace) {
          [er, eg, eb] = hslToRgb(getMultiTrackHue(srcTrack), 88, 64);
          ea = isCrossTrack ? 0.72 : 0.26;
        } else {
          ea = edgeAlphaBase * 0.65;
        }
      } else if (effectMode === "1") {
        [er, eg, eb] = hslToRgb((srcIdx / Math.max(1, count)) * 360, 100, 65);
        ea = edgeAlphaBase * 0.9;
      } else if (effectMode === "2") {
        const sim = maxDistance > 0 ? 1 - edge.distance / maxDistance : 1;
        [er, eg, eb] = hslToRgb(sim * 140, 100, 55);
        ea = edgeAlphaBase * 0.95;
      } else if (effectMode === "3") {
        const c = parseCssColorToRgba(
          helpers.resolveEngineBeatColor(srcIdx, 1, theme.edgeStroke),
          highlightRgba,
        );
        er = c[0];
        eg = c[1];
        eb = c[2];
        ea = edgeAlphaBase * 0.9;
      } else {
        const c = parseCssColorToRgba(
          helpers.resolvePitchBeatColor(srcIdx, 1, theme.edgeStroke),
          highlightRgba,
        );
        er = c[0];
        eg = c[1];
        eb = c[2];
        ea = edgeAlphaBase * 0.9;
      }

      pushQuadraticArc(srcIdx, destIdx, er, eg, eb, ea);
    }

    if (anchorEdge) {
      const ac = parseCssColorToRgba(ANCHOR_HIGHLIGHT_COLOR, [1, 0.18, 0.18, 1]);
      pushQuadraticArc(
        anchorEdge.src.which,
        anchorEdge.dest.which,
        ac[0],
        ac[1],
        ac[2],
        0.95,
      );
    }

    const edgeData = new Float32Array(edgeVerts);
    const backdropData = buildBackdropLines(mode, geometry, highlightRgb);

    const { gl } = this;
    if (!this.backdropBuffer) this.backdropBuffer = gl.createBuffer();
    if (!this.edgeBuffer) this.edgeBuffer = gl.createBuffer();
    if (!this.pointBuffer) this.pointBuffer = gl.createBuffer();
    if (!this.lineBuffer) this.lineBuffer = gl.createBuffer();

    gl.bindBuffer(gl.ARRAY_BUFFER, this.backdropBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, backdropData, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.edgeBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, edgeData, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pointBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, pointData, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, lineData, gl.STATIC_DRAW);

    this.backdropVertexCount = backdropData.length / VERTEX_STRIDE_FLOATS;
    this.edgeVertexCount = edgeData.length / VERTEX_STRIDE_FLOATS;
    this.pointCount = count;
    this.lineVertexCount = segCount * 2;
    this.cachedBeatsRef = data.beats;
    this.cachedStyleKey = styleKey;
  }

  /**
   * Renders backdrop wireframes, branch arcs, spine trajectories, and particles
   * directly into the hardware-composited WebGL canvas for `camera`.
   */
  render(
    mode: ThreeDVizMode,
    geometry: Viz3DGeometry,
    camera: Camera3D,
    helpers: CustomVizRenderHelpers,
    sampledEdges: readonly Edge[],
    anchorEdge: Edge | null,
    allEdges: readonly Edge[],
    maxDistance: number,
  ): boolean {
    if (this.contextLost || this.gl.isContextLost()) {
      return false;
    }
    const { size, visualPreferences } = helpers;
    if (size.width <= 0 || size.height <= 0) {
      return false;
    }

    this.ensureBuffers(
      mode,
      geometry,
      helpers,
      sampledEdges,
      anchorEdge,
      allEdges,
      maxDistance,
    );

    const pixelW = Math.max(1, this.canvas.width);
    const pixelH = Math.max(1, this.canvas.height);
    const dpr = Math.max(1, pixelW / Math.max(1, size.width));

    const { gl } = this;
    gl.viewport(0, 0, pixelW, pixelH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(
      gl.SRC_ALPHA,
      gl.ONE_MINUS_SRC_ALPHA,
      gl.ONE,
      gl.ONE_MINUS_SRC_ALPHA,
    );
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);

    gl.useProgram(this.program);
    gl.uniform3f(
      this.uniforms.uTarget,
      camera.target?.x ?? 0,
      camera.target?.y ?? 0,
      camera.target?.z ?? 0,
    );
    gl.uniform1f(this.uniforms.uCosY, Math.cos(camera.yaw));
    gl.uniform1f(this.uniforms.uSinY, Math.sin(camera.yaw));
    gl.uniform1f(this.uniforms.uCosP, Math.cos(camera.pitch));
    gl.uniform1f(this.uniforms.uSinP, Math.sin(camera.pitch));
    gl.uniform1f(this.uniforms.uFov, camera.fov);
    gl.uniform1f(this.uniforms.uZoom, camera.zoom);
    gl.uniform2f(this.uniforms.uSize, size.width, size.height);
    gl.uniform2f(this.uniforms.uPan, camera.panX ?? 0, camera.panY ?? 0);
    gl.uniform1f(this.uniforms.uDpr, dpr);

    const density = visualPreferences.visualDensity ?? 1;
    const isManifold = mode === "manifold";
    const isOrrery = mode === "orrery" || mode === "multi-orrery";
    const pointScale = isManifold
      ? density >= 128
        ? 0.22
        : density >= 64
          ? 0.28
          : density >= 32
            ? 0.35
            : density >= 16
              ? 0.44
              : density >= 8
                ? 0.56
                : density >= 4
                  ? 0.68
                  : density === 2
                    ? 0.84
                    : 1.0
      : density >= 32
        ? 0.45
        : density >= 8
          ? 0.65
          : density >= 4
            ? 0.8
            : 1.0;

    gl.uniform1f(this.uniforms.uPointScale, pointScale);
    gl.uniform1f(this.uniforms.uMinRadius, isManifold ? 0.55 : 0.7);
    gl.uniform1f(this.uniforms.uSquare, visualPreferences.useSquareBeats ? 1.0 : 0.0);
    gl.uniform1f(this.uniforms.uDepthPow, isOrrery ? 1.4 : isManifold ? 1.3 : 1.0);
    gl.uniform1f(this.uniforms.uMinAlpha, isOrrery ? 0.24 : isManifold ? 0.28 : 0.35);

    const bindInterleaved = (buffer: WebGLBuffer | null) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(this.aPosLoc);
      gl.vertexAttribPointer(
        this.aPosLoc,
        3,
        gl.FLOAT,
        false,
        VERTEX_STRIDE_BYTES,
        0,
      );
      gl.enableVertexAttribArray(this.aColorLoc);
      gl.vertexAttribPointer(
        this.aColorLoc,
        4,
        gl.FLOAT,
        false,
        VERTEX_STRIDE_BYTES,
        3 * Float32Array.BYTES_PER_ELEMENT,
      );
    };

    // 1. Backdrop wireframe cage.
    if (this.backdropVertexCount > 0 && this.backdropBuffer) {
      gl.uniform1f(this.uniforms.uVertIsPoints, 0.0);
      gl.uniform1f(this.uniforms.uFragIsPoints, 0.0);
      gl.uniform1f(this.uniforms.uNoDepthFade, 1.0);
      bindInterleaved(this.backdropBuffer);
      gl.drawArrays(gl.LINES, 0, this.backdropVertexCount);
    }

    // 2. Chronological spine / birdsong trajectory arcs.
    if (this.lineVertexCount > 0 && this.lineBuffer) {
      gl.uniform1f(this.uniforms.uVertIsPoints, 0.0);
      gl.uniform1f(this.uniforms.uFragIsPoints, 0.0);
      gl.uniform1f(this.uniforms.uNoDepthFade, 0.0);
      bindInterleaved(this.lineBuffer);
      gl.drawArrays(gl.LINES, 0, this.lineVertexCount);
    }

    // 3. Curved 3D branch arcs + red anchor highlight.
    if (this.edgeVertexCount > 0 && this.edgeBuffer) {
      gl.uniform1f(this.uniforms.uVertIsPoints, 0.0);
      gl.uniform1f(this.uniforms.uFragIsPoints, 0.0);
      gl.uniform1f(this.uniforms.uNoDepthFade, 0.0);
      bindInterleaved(this.edgeBuffer);
      gl.drawArrays(gl.LINES, 0, this.edgeVertexCount);
    }

    // 4. Depth-buffered glowing particle cloud.
    if (this.pointCount > 0 && this.pointBuffer) {
      gl.uniform1f(this.uniforms.uVertIsPoints, 1.0);
      gl.uniform1f(this.uniforms.uFragIsPoints, 1.0);
      gl.uniform1f(this.uniforms.uNoDepthFade, 0.0);
      bindInterleaved(this.pointBuffer);
      gl.drawArrays(gl.POINTS, 0, this.pointCount);
    }

    gl.depthMask(true);
    return true;
  }
}

/**
 * Attempts to create a dedicated native WebGL canvas layer for a 3D visualization.
 * Returns `null` when WebGL is unavailable (e.g., headless tests), triggering Canvas2D fallback.
 */
export function createWebGL3DLayer(): WebGL3DLayer | null {
  if (typeof document === "undefined") {
    return null;
  }
  try {
    const canvas = document.createElement("canvas");
    const attrs: WebGLContextAttributes = {
      alpha: true,
      antialias: true,
      depth: true,
      premultipliedAlpha: false,
      powerPreference: "high-performance",
    };
    const gl =
      (canvas.getContext("webgl", attrs) as WebGLRenderingContext | null) ??
      (canvas.getContext("experimental-webgl", attrs) as WebGLRenderingContext | null);
    if (!gl || typeof gl.createShader !== "function") {
      return null;
    }
    return new WebGL3DLayer(canvas, gl);
  } catch (err) {
    console.warn("WebGL3DLayer initialization failed; falling back to Canvas2D:", err);
    return null;
  }
}
