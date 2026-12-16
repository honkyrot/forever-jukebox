import { ANCHOR_HIGHLIGHT_COLOR } from "../constants/visualization";
import type { Edge } from "../engine/types";
import { PITCH_CLASS_LABELS } from "./dataDrivenLayouts";
import type { CustomVizRenderHelpers, VizThemeColors } from "./dataDrivenRenderers";
import { getMultiTrackHue } from "./multiTrackLayouts";
import {
  computeViz3DGeometry,
  projectPoint3D,
  type Camera3D,
  type ProjectedPoint3D,
  type ThreeDVizMode,
  type Vec3,
} from "./viz3dLayouts";

const MAX_3D_EDGES = 450;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function themeHighlightRgba(
  theme: VizThemeColors,
  alpha: number,
  fallback: string,
): string {
  if (!theme.beatHighlightRgb) {
    return fallback;
  }
  const { r, g, b } = theme.beatHighlightRgb;
  return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
}

/**
 * Projects a closed or open polyline of 3D points through `camera` and strokes it,
 * breaking segments cleanly across points behind the camera plane.
 */
function strokeProjectedRing(
  ctx: CanvasRenderingContext2D,
  pts: readonly Vec3[],
  camera: Camera3D,
  width: number,
  height: number,
  closed = true,
): void {
  if (pts.length < 2) {
    return;
  }
  let drawing = false;
  let prevValid = false;
  let firstValid: ProjectedPoint3D | null = null;
  let firstIsStart = false;
  ctx.beginPath();
  for (let i = 0; i < pts.length; i += 1) {
    const p = projectPoint3D(pts[i], camera, width, height);
    if (p.behindCamera) {
      prevValid = false;
      continue;
    }
    if (!firstValid) {
      firstValid = p;
      firstIsStart = i === 0;
    }
    if (!prevValid) {
      ctx.moveTo(p.x, p.y);
    } else {
      ctx.lineTo(p.x, p.y);
    }
    prevValid = true;
    drawing = true;
  }
  if (closed && prevValid && firstValid && firstIsStart) {
    if (typeof ctx.closePath === "function") {
      ctx.closePath();
    } else {
      ctx.lineTo(firstValid.x, firstValid.y);
    }
  }
  if (drawing) {
    ctx.stroke();
  }
}

/**
 * Draws the subtle 3D structural wireframe backdrop for each 3D mode.
 */
function drawBackdrop3D(
  mode: ThreeDVizMode,
  helpers: CustomVizRenderHelpers,
  camera: Camera3D,
): void {
  const { baseCtx: ctx, size, data, theme } = helpers;
  const { width, height } = size;

  if (mode === "helix") {
    ctx.strokeStyle = themeHighlightRgba(theme, 0.14, "rgba(74, 199, 255, 0.14)");
    ctx.lineWidth = 1;
    const segments = 28;
    const ringRadius = 0.68;
    for (const z of [-1.0, -0.5, 0, 0.5, 1.0]) {
      const ring: Vec3[] = [];
      for (let s = 0; s < segments; s += 1) {
        const a = (s / segments) * Math.PI * 2;
        ring.push({ x: Math.cos(a) * ringRadius, y: Math.sin(a) * ringRadius, z });
      }
      strokeProjectedRing(ctx, ring, camera, width, height, true);
    }
    strokeProjectedRing(
      ctx,
      [
        { x: 0, y: 0, z: -1.1 },
        { x: 0, y: 0, z: 1.1 },
      ],
      camera,
      width,
      height,
      false,
    );
    return;
  }

  if (mode === "globe") {
    const sphereR = 0.88;
    const steps = 32;
    ctx.lineWidth = 1;
    // 5 latitude rings.
    for (const deg of [-60, -30, 0, 30, 60]) {
      const lat = (deg * Math.PI) / 180;
      const r = sphereR * Math.cos(lat);
      const y = sphereR * Math.sin(lat);
      const ring: Vec3[] = [];
      let avgDepth = 0;
      for (let s = 0; s < steps; s += 1) {
        const lon = (s / steps) * Math.PI * 2;
        const pt = { x: Math.cos(lon) * r, y, z: Math.sin(lon) * r };
        avgDepth += projectPoint3D(pt, camera, width, height).depthNorm;
        ring.push(pt);
      }
      avgDepth /= steps;
      ctx.strokeStyle = themeHighlightRgba(
        theme,
        0.08 + avgDepth * 0.12,
        `rgba(74, 199, 255, ${(0.08 + avgDepth * 0.12).toFixed(3)})`,
      );
      strokeProjectedRing(ctx, ring, camera, width, height, true);
    }
    // 6 longitude meridians.
    for (let m = 0; m < 6; m += 1) {
      const lon = (m / 6) * Math.PI;
      const ring: Vec3[] = [];
      for (let s = 0; s < steps; s += 1) {
        const lat = (s / steps) * Math.PI * 2;
        ring.push({
          x: sphereR * Math.cos(lat) * Math.cos(lon),
          y: sphereR * Math.sin(lat),
          z: sphereR * Math.cos(lat) * Math.sin(lon),
        });
      }
      ctx.strokeStyle = themeHighlightRgba(theme, 0.11, "rgba(74, 199, 255, 0.11)");
      strokeProjectedRing(ctx, ring, camera, width, height, true);
    }
    return;
  }

  if (mode === "torus") {
    const majorR = 0.66;
    const minorR = 0.29;
    ctx.strokeStyle = themeHighlightRgba(theme, 0.12, "rgba(74, 199, 255, 0.12)");
    ctx.lineWidth = 1;
    // 4 longitudinal rings around the torus tube.
    for (let k = 0; k < 4; k += 1) {
      const v = (k / 4) * Math.PI * 2;
      const r = majorR + minorR * Math.cos(v);
      const y = minorR * Math.sin(v);
      const ring: Vec3[] = [];
      for (let s = 0; s < 32; s += 1) {
        const u = (s / 32) * Math.PI * 2;
        ring.push({ x: r * Math.cos(u), y, z: r * Math.sin(u) });
      }
      strokeProjectedRing(ctx, ring, camera, width, height, true);
    }
    // 12 cross-section ribs around the donut.
    for (let uIdx = 0; uIdx < 12; uIdx += 1) {
      const u = (uIdx / 12) * Math.PI * 2;
      const cosU = Math.cos(u);
      const sinU = Math.sin(u);
      const ring: Vec3[] = [];
      for (let s = 0; s < 16; s += 1) {
        const v = (s / 16) * Math.PI * 2;
        const r = majorR + minorR * Math.cos(v);
        ring.push({ x: r * cosU, y: minorR * Math.sin(v), z: r * sinU });
      }
      strokeProjectedRing(ctx, ring, camera, width, height, true);
    }
    return;
  }

  if (mode === "orrery") {
    const geometry = computeViz3DGeometry("orrery", data.beats, data.tracks);
    const orrery = geometry.orrery;
    if (!orrery) {
      return;
    }

    // Heliocentric orbital rings around the harmonic sun.
    const orbitSteps = 36;
    ctx.lineWidth = 1;
    for (const planet of orrery.planets) {
      const ring: Vec3[] = [];
      let avgDepth = 0;
      const sinInc = Math.sin(planet.inclination);
      const cosInc = Math.cos(planet.inclination);
      for (let s = 0; s < orbitSteps; s += 1) {
        const theta = (s / orbitSteps) * Math.PI * 2;
        const pt: Vec3 = {
          x: planet.orbitRadius * Math.cos(theta),
          y: planet.orbitRadius * Math.sin(theta) * sinInc,
          z: planet.orbitRadius * Math.sin(theta) * cosInc,
        };
        avgDepth += projectPoint3D(pt, camera, width, height).depthNorm;
        ring.push(pt);
      }
      avgDepth /= orbitSteps;
      ctx.strokeStyle = `hsla(${planet.hue}, 78%, 62%, ${(0.14 + Math.pow(avgDepth, 1.3) * 0.22).toFixed(3)})`;
      strokeProjectedRing(ctx, ring, camera, width, height, true);
    }

    // Depth-sort the sun and planets so nearer bodies paint cleanly over distant ones.
    type OrreryBody =
      | { kind: "sun"; proj: ProjectedPoint3D }
      | { kind: "planet"; planetIdx: number; proj: ProjectedPoint3D };
    const bodies: OrreryBody[] = [
      { kind: "sun", proj: projectPoint3D({ x: 0, y: 0, z: 0 }, camera, width, height) },
      ...orrery.planets.map((planet, planetIdx) => ({
        kind: "planet" as const,
        planetIdx,
        proj: projectPoint3D(planet.center, camera, width, height),
      })),
    ];
    bodies.sort((a, b) => a.proj.z - b.proj.z);

    for (const body of bodies) {
      if (body.proj.behindCamera) {
        continue;
      }
      if (body.kind === "sun") {
        const { x, y, scale } = body.proj;
        const sunR = clamp(12 * scale, 8, 22);
        const auraR = sunR * 2.4;
        ctx.save();
        if (typeof ctx.createRadialGradient === "function") {
          const grad = ctx.createRadialGradient(x, y, sunR * 0.15, x, y, auraR);
          grad.addColorStop(0, "rgba(255, 244, 196, 0.96)");
          grad.addColorStop(0.38, "rgba(255, 196, 72, 0.78)");
          grad.addColorStop(1, "rgba(255, 140, 24, 0)");
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(x, y, auraR, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = "rgba(255, 196, 72, 0.85)";
          ctx.beginPath();
          ctx.arc(x, y, sunR, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = "rgba(255, 248, 220, 0.95)";
        ctx.beginPath();
        ctx.arc(x, y, sunR * 0.58, 0, Math.PI * 2);
        ctx.fill();
        if (typeof ctx.fillText === "function") {
          ctx.font = "700 10px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = "rgba(38, 24, 6, 0.92)";
          const label = PITCH_CLASS_LABELS[orrery.sunPitchClass] ?? "C";
          ctx.fillText(label, x, y + 0.5);
        }
        ctx.restore();
      } else {
        const planet = orrery.planets[body.planetIdx];
        const { x, y, scale, depthNorm } = body.proj;
        // Moon orbit wireframe around this planet's core.
        const moonRing: Vec3[] = [];
        const sinM = Math.sin(planet.moonTilt);
        const cosM = Math.cos(planet.moonTilt);
        for (let s = 0; s < 20; s += 1) {
          const a = (s / 20) * Math.PI * 2;
          moonRing.push({
            x: planet.center.x + planet.moonRadius * Math.cos(a),
            y: planet.center.y + planet.moonRadius * Math.sin(a) * sinM,
            z: planet.center.z + planet.moonRadius * Math.sin(a) * cosM,
          });
        }
        const moonAlpha = 0.18 + Math.pow(depthNorm, 1.3) * 0.26;
        ctx.strokeStyle = `hsla(${planet.hue}, 82%, 68%, ${moonAlpha.toFixed(3)})`;
        ctx.lineWidth = 0.9;
        strokeProjectedRing(ctx, moonRing, camera, width, height, true);

        const pRadius = clamp((4.2 + depthNorm * 3.5) * Math.sqrt(scale), 3.4, 11);
        ctx.save();
        if (typeof ctx.createRadialGradient === "function") {
          const grad = ctx.createRadialGradient(
            x - pRadius * 0.25,
            y - pRadius * 0.25,
            pRadius * 0.1,
            x,
            y,
            pRadius * 1.4,
          );
          grad.addColorStop(0, `hsla(${planet.hue}, 96%, 82%, 0.96)`);
          grad.addColorStop(0.65, `hsla(${planet.hue}, 86%, 56%, 0.88)`);
          grad.addColorStop(1, `hsla(${planet.hue}, 86%, 42%, 0)`);
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(x, y, pRadius * 1.4, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = `hsla(${planet.hue}, 86%, 60%, 0.9)`;
          ctx.beginPath();
          ctx.arc(x, y, pRadius, 0, Math.PI * 2);
          ctx.fill();
        }
        if (typeof ctx.fillText === "function") {
          ctx.font = "600 9px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "bottom";
          const labelAlpha = 0.55 + depthNorm * 0.4;
          ctx.fillStyle = `hsla(${planet.hue}, 92%, 78%, ${labelAlpha.toFixed(3)})`;
          ctx.fillText(planet.label, x, y - pRadius - 2);
        }
        ctx.restore();
      }
    }
    return;
  }

  if (mode === "multi-orrery") {
    const geometry = computeViz3DGeometry("multi-orrery", data.beats, data.tracks);
    const mo = geometry.multiOrrery;
    if (!mo) return;

    // Orbital rings around each song's own solar system star.
    const orbitSteps = 30;
    ctx.lineWidth = 0.9;
    for (const planet of mo.planets) {
      const ring: Vec3[] = [];
      let avgDepth = 0;
      const sinInc = Math.sin(planet.inclination);
      const cosInc = Math.cos(planet.inclination);
      for (let s = 0; s < orbitSteps; s += 1) {
        const theta = (s / orbitSteps) * Math.PI * 2;
        const pt: Vec3 = {
          x: planet.systemCenter.x + planet.orbitRadius * Math.cos(theta),
          y: planet.systemCenter.y + planet.orbitRadius * Math.sin(theta) * sinInc,
          z: planet.systemCenter.z + planet.orbitRadius * Math.sin(theta) * cosInc,
        };
        avgDepth += projectPoint3D(pt, camera, width, height).depthNorm;
        ring.push(pt);
      }
      avgDepth /= orbitSteps;
      ctx.strokeStyle = `hsla(${planet.hue}, 80%, 64%, ${(0.14 + Math.pow(avgDepth, 1.3) * 0.24).toFixed(3)})`;
      strokeProjectedRing(ctx, ring, camera, width, height, true);
    }

    type MultiBody =
      | { kind: "star"; sysIdx: number; proj: ProjectedPoint3D }
      | { kind: "planet"; planetIdx: number; proj: ProjectedPoint3D };
    const bodies: MultiBody[] = [
      ...mo.systems.map((sys, sysIdx) => ({
        kind: "star" as const,
        sysIdx,
        proj: projectPoint3D(sys.center, camera, width, height),
      })),
      ...mo.planets.map((planet, planetIdx) => ({
        kind: "planet" as const,
        planetIdx,
        proj: projectPoint3D(planet.center, camera, width, height),
      })),
    ];
    bodies.sort((a, b) => a.proj.z - b.proj.z);

    for (const body of bodies) {
      if (body.proj.behindCamera) continue;
      if (body.kind === "star") {
        const sys = mo.systems[body.sysIdx];
        const { x, y, scale, depthNorm } = body.proj;
        const sunR = clamp(10.5 * scale, 7, 20);
        const auraR = sunR * 2.4;
        ctx.save();
        if (typeof ctx.createRadialGradient === "function") {
          const grad = ctx.createRadialGradient(x, y, sunR * 0.15, x, y, auraR);
          grad.addColorStop(0, `hsla(${sys.hue}, 100%, 88%, 0.96)`);
          grad.addColorStop(0.42, `hsla(${sys.hue}, 92%, 62%, 0.72)`);
          grad.addColorStop(1, `hsla(${sys.hue}, 90%, 45%, 0)`);
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(x, y, auraR, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = `hsla(${sys.hue}, 90%, 66%, 0.9)`;
          ctx.beginPath();
          ctx.arc(x, y, sunR, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = `hsla(${sys.hue}, 100%, 92%, 0.95)`;
        ctx.beginPath();
        ctx.arc(x, y, sunR * 0.56, 0, Math.PI * 2);
        ctx.fill();
        if (typeof ctx.fillText === "function") {
          ctx.font = "700 9px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = "rgba(18, 20, 28, 0.92)";
          ctx.fillText(PITCH_CLASS_LABELS[sys.sunPitchClass] ?? "C", x, y + 0.5);

          ctx.font = "700 10px system-ui, sans-serif";
          ctx.textBaseline = "bottom";
          ctx.fillStyle = `hsla(${sys.hue}, 94%, 82%, ${(0.65 + depthNorm * 0.35).toFixed(3)})`;
          ctx.fillText(sys.label, x, y - sunR - 4);
        }
        ctx.restore();
      } else {
        const planet = mo.planets[body.planetIdx];
        const { x, y, scale, depthNorm } = body.proj;
        const moonRing: Vec3[] = [];
        const sinM = Math.sin(planet.moonTilt);
        const cosM = Math.cos(planet.moonTilt);
        for (let s = 0; s < 16; s += 1) {
          const a = (s / 16) * Math.PI * 2;
          moonRing.push({
            x: planet.center.x + planet.moonRadius * Math.cos(a),
            y: planet.center.y + planet.moonRadius * Math.sin(a) * sinM,
            z: planet.center.z + planet.moonRadius * Math.sin(a) * cosM,
          });
        }
        ctx.strokeStyle = `hsla(${planet.hue}, 82%, 68%, ${(0.18 + Math.pow(depthNorm, 1.3) * 0.26).toFixed(3)})`;
        ctx.lineWidth = 0.85;
        strokeProjectedRing(ctx, moonRing, camera, width, height, true);

        const pRadius = clamp((3.4 + depthNorm * 2.8) * Math.sqrt(scale), 2.8, 9);
        ctx.save();
        if (typeof ctx.createRadialGradient === "function") {
          const grad = ctx.createRadialGradient(
            x - pRadius * 0.25,
            y - pRadius * 0.25,
            pRadius * 0.1,
            x,
            y,
            pRadius * 1.4,
          );
          grad.addColorStop(0, `hsla(${planet.hue}, 96%, 82%, 0.94)`);
          grad.addColorStop(0.65, `hsla(${planet.hue}, 86%, 56%, 0.86)`);
          grad.addColorStop(1, `hsla(${planet.hue}, 86%, 42%, 0)`);
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(x, y, pRadius * 1.4, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = `hsla(${planet.hue}, 86%, 60%, 0.88)`;
          ctx.beginPath();
          ctx.arc(x, y, pRadius, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }
    return;
  }

  if (mode === "multi-cloud") {
    const geometry = computeViz3DGeometry("multi-cloud", data.beats, data.tracks);
    const cloud = geometry.multiCloud;
    const axisSpan = 0.92;
    ctx.strokeStyle = themeHighlightRgba(theme, 0.16, "rgba(148, 163, 184, 0.16)");
    ctx.lineWidth = 1;
    for (const seg of [
      [{ x: -axisSpan, y: 0, z: 0 }, { x: axisSpan, y: 0, z: 0 }],
      [{ x: 0, y: -axisSpan, z: 0 }, { x: 0, y: axisSpan, z: 0 }],
      [{ x: 0, y: 0, z: -axisSpan }, { x: 0, y: 0, z: axisSpan }],
    ] as const) {
      strokeProjectedRing(ctx, seg, camera, width, height, false);
    }

    const equator: Vec3[] = [];
    for (let s = 0; s < 32; s += 1) {
      const a = (s / 32) * Math.PI * 2;
      equator.push({ x: Math.cos(a) * axisSpan, y: 0, z: Math.sin(a) * axisSpan });
    }
    ctx.strokeStyle = themeHighlightRgba(theme, 0.12, "rgba(148, 163, 184, 0.12)");
    strokeProjectedRing(ctx, equator, camera, width, height, true);

    if (cloud && cloud.clusters.length > 0) {
      const sorted = cloud.clusters
        .map((c) => ({ cluster: c, proj: projectPoint3D(c.center, camera, width, height) }))
        .sort((a, b) => a.proj.z - b.proj.z);
      for (const { cluster, proj } of sorted) {
        if (proj.behindCamera) continue;
        const rPx = clamp(
          cluster.radius * proj.scale * Math.min(width, height) * 0.28,
          18,
          Math.min(width, height) * 0.28,
        );
        ctx.save();
        if (typeof ctx.createRadialGradient === "function") {
          const grad = ctx.createRadialGradient(
            proj.x,
            proj.y,
            rPx * 0.1,
            proj.x,
            proj.y,
            rPx,
          );
          grad.addColorStop(0, `hsla(${cluster.hue}, 92%, 66%, 0.22)`);
          grad.addColorStop(1, `hsla(${cluster.hue}, 92%, 52%, 0)`);
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(proj.x, proj.y, rPx, 0, Math.PI * 2);
          ctx.fill();
        }
        if (typeof ctx.fillText === "function") {
          ctx.font = "700 10px system-ui, sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = `hsla(${cluster.hue}, 94%, 78%, 0.9)`;
          ctx.fillText(cluster.label, proj.x, proj.y);
        }
        ctx.restore();
      }
    }
    return;
  }

  // Ridge wireframe mesh sorted back-to-front across Z slices.
  const geometry = computeViz3DGeometry("ridge", data.beats);
  const mesh = geometry.ridgeMesh;
  if (!mesh || mesh.rows.length === 0) {
    return;
  }
  const sortedSlices = mesh.rows
    .map((row, idx) => {
      let zSum = 0;
      const proj = row.map((pt) => {
        const p = projectPoint3D(pt, camera, width, height);
        zSum += p.z;
        return p;
      });
      return { idx, avgZ: zSum / row.length, proj };
    })
    .sort((a, b) => a.avgZ - b.avgZ);

  ctx.lineWidth = 1;
  for (const slice of sortedSlices) {
    const isCenter = slice.idx === Math.floor(mesh.slices / 2);
    const alpha = isCenter ? 0.42 : 0.16;
    ctx.strokeStyle = themeHighlightRgba(
      theme,
      alpha,
      `rgba(74, 199, 255, ${alpha.toFixed(3)})`,
    );
    ctx.beginPath();
    for (let c = 0; c < slice.proj.length; c += 1) {
      const p = slice.proj[c];
      if (c === 0) {
        ctx.moveTo(p.x, p.y);
      } else {
        ctx.lineTo(p.x, p.y);
      }
    }
    ctx.stroke();
  }
}

/**
 * Draws a depth-sorted 3D Canvas2D scene: wireframe backdrop, chronological spine,
 * depth-fogged branch edges, anchor highlight, and perspective-scaled beat dots.
 */
export function drawViz3DBase(
  mode: ThreeDVizMode,
  helpers: CustomVizRenderHelpers,
  camera: Camera3D,
  projected: readonly ProjectedPoint3D[],
): void {
  const { baseCtx: ctx, data, positions, theme, visualPreferences } = helpers;
  if (positions.length === 0) {
    return;
  }

  // 1. Structural wireframe backdrop.
  drawBackdrop3D(mode, helpers, camera);

  const isMultiTrackSpace = mode === "multi-orrery" || mode === "multi-cloud";

  // 2. Depth-modulated chronological spine connecting sequential beats.
  if (positions.length > 1) {
    ctx.lineWidth = 1.1;
    for (let i = 0; i < positions.length - 1; i += 1) {
      if (
        isMultiTrackSpace &&
        (data.beats[i]?.trackIndex ?? 0) !== (data.beats[i + 1]?.trackIndex ?? 0)
      ) {
        continue;
      }
      const pFrom = projected[i];
      const pTo = projected[i + 1];
      if (pFrom?.behindCamera || pTo?.behindCamera) continue;
      const from = positions[i];
      const to = positions[i + 1];
      const depth =
        ((pFrom?.depthNorm ?? 0.5) + (pTo?.depthNorm ?? 0.5)) * 0.5;
      const alpha =
        mode === "orrery" || mode === "multi-orrery"
          ? 0.1 + 0.36 * Math.pow(depth, 1.5)
          : 0.12 + 0.32 * depth;
      if (isMultiTrackSpace && visualPreferences.visualEffectMode === "0") {
        const trackHue = getMultiTrackHue(data.beats[i]?.trackIndex ?? 0);
        ctx.strokeStyle = `hsla(${trackHue}, 82%, 66%, ${alpha.toFixed(3)})`;
      } else {
        ctx.strokeStyle = themeHighlightRgba(
          theme,
          alpha,
          `rgba(255, 255, 255, ${alpha.toFixed(3)})`,
        );
      }
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
    }
  }

  // 3. Collect and depth-sort active branch edges (sampled up to MAX_3D_EDGES).
  const activeEdges: Edge[] = [];
  let maxDistance = 0;
  for (const edge of data.edges) {
    if (edge.deleted) continue;
    activeEdges.push(edge);
    if (edge.distance > maxDistance) {
      maxDistance = edge.distance;
    }
  }
  const edgeStep =
    activeEdges.length > MAX_3D_EDGES
      ? Math.ceil(activeEdges.length / MAX_3D_EDGES)
      : 1;
  const sampledEdges: Array<{ edge: Edge; avgZ: number; avgDepth: number }> = [];
  for (let i = 0; i < activeEdges.length; i += edgeStep) {
    const edge = activeEdges[i];
    const pFrom = projected[edge.src.which];
    const pTo = projected[edge.dest.which];
    if (!pFrom || !pTo || pFrom.behindCamera || pTo.behindCamera) continue;
    sampledEdges.push({
      edge,
      avgZ: (pFrom.z + pTo.z) * 0.5,
      avgDepth: (pFrom.depthNorm + pTo.depthNorm) * 0.5,
    });
  }
  sampledEdges.sort((a, b) => a.avgZ - b.avgZ);

  const effectMode = visualPreferences.visualEffectMode;
  ctx.lineWidth = 1.05;
  for (const item of sampledEdges) {
    const { edge, avgDepth } = item;
    const from = positions[edge.src.which];
    const to = positions[edge.dest.which];
    if (!from || !to) continue;

    const srcTrack = data.beats[edge.src.which]?.trackIndex ?? 0;
    const destTrack = data.beats[edge.dest.which]?.trackIndex ?? 0;
    const isCrossTrack = isMultiTrackSpace && srcTrack !== destTrack;

    const alpha =
      mode === "orrery" || mode === "multi-orrery"
        ? clamp(0.14 + 0.72 * Math.pow(avgDepth, 1.5), 0.1, 0.88)
        : clamp(0.22 + 0.65 * avgDepth, 0.12, 0.92);
    ctx.lineWidth = isCrossTrack ? 1.4 : isMultiTrackSpace ? 0.9 : 1.05;

    if (effectMode === "0") {
      if (isMultiTrackSpace) {
        const edgeHue = getMultiTrackHue(srcTrack);
        const edgeAlpha = isCrossTrack
          ? clamp(alpha * 0.78, 0.25, 0.85)
          : alpha * 0.28;
        ctx.strokeStyle = `hsla(${edgeHue}, 88%, 64%, ${edgeAlpha.toFixed(3)})`;
      } else {
        ctx.strokeStyle = themeHighlightRgba(
          theme,
          alpha * 0.45,
          `rgba(74, 199, 255, ${(alpha * 0.45).toFixed(3)})`,
        );
      }
    } else if (effectMode === "1") {
      const hue = (edge.src.which / Math.max(1, positions.length)) * 360;
      ctx.strokeStyle = `hsla(${hue}, 100%, 65%, ${(alpha * 0.72).toFixed(3)})`;
    } else if (effectMode === "2") {
      const similarity = maxDistance > 0 ? 1 - edge.distance / maxDistance : 1;
      ctx.strokeStyle = `hsla(${similarity * 140}, 100%, 55%, ${(alpha * 0.78).toFixed(3)})`;
    } else if (effectMode === "3") {
      ctx.strokeStyle = helpers.resolveEngineBeatColor(
        edge.src.which,
        alpha * 0.75,
        theme.edgeStroke,
      );
    } else {
      ctx.strokeStyle = helpers.resolvePitchBeatColor(
        edge.src.which,
        alpha * 0.75,
        theme.edgeStroke,
      );
    }

    const geometry = helpers.getEdgeGeometry(edge);
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    if (geometry?.bend && geometry.control) {
      ctx.quadraticCurveTo(
        geometry.control[0],
        geometry.control[1],
        to.x,
        to.y,
      );
    } else {
      ctx.lineTo(to.x, to.y);
    }
    ctx.stroke();
  }

  // Highlight pinned/default anchor edge above regular edges.
  const highlightedAnchorEdgeId =
    data.userAnchorEdgeId ??
    (helpers.anchorHighlightEnabled ? data.anchorEdgeId : null);
  if (highlightedAnchorEdgeId !== null) {
    for (const edge of activeEdges) {
      if (edge.id === highlightedAnchorEdgeId) {
        helpers.drawEdge(ctx, edge, ANCHOR_HIGHLIGHT_COLOR, 1.9);
        break;
      }
    }
  }

  // 4. Depth-sorted perspective-scaled beat markers.
  const beatOrder = Array.from({ length: positions.length }, (_, i) => i).sort(
    (a, b) => (projected[a]?.z ?? 0) - (projected[b]?.z ?? 0),
  );
  const useSquare = visualPreferences.useSquareBeats;
  const canTransform =
    typeof ctx.translate === "function" &&
    typeof ctx.rotate === "function" &&
    typeof ctx.fillRect === "function";

  for (const i of beatOrder) {
    const pos = positions[i];
    const proj = projected[i];
    if (!pos || !proj || proj.behindCamera) continue;

    const depth = proj.depthNorm;
    const alpha =
      mode === "orrery" || mode === "multi-orrery"
        ? clamp(0.24 + 0.76 * Math.pow(depth, 1.4), 0.2, 1)
        : clamp(0.35 + 0.65 * depth, 0.25, 1);
    const radius = clamp(1.4 + depth * 2.2, 1.2, 3.8);

    let fill = isMultiTrackSpace
      ? `hsla(${getMultiTrackHue(data.beats[i]?.trackIndex ?? 0)}, 88%, 66%, ${alpha.toFixed(3)})`
      : themeHighlightRgba(
          theme,
          alpha,
          `rgba(255, 215, 130, ${alpha.toFixed(3)})`,
        );
    if (effectMode === "1") {
      fill = `hsla(${(i / Math.max(1, positions.length)) * 360}, 100%, 65%, ${alpha.toFixed(3)})`;
    } else if (effectMode === "2") {
      let bestDistance = maxDistance;
      for (const e of activeEdges) {
        if (e.src.which === i && e.distance < bestDistance) {
          bestDistance = e.distance;
        }
      }
      const similarity = maxDistance > 0 ? 1 - bestDistance / maxDistance : 1;
      fill = `hsla(${similarity * 140}, 100%, 62%, ${alpha.toFixed(3)})`;
    } else if (effectMode === "3") {
      fill = helpers.resolveEngineBeatColor(i, alpha, theme.beatFill);
    } else if (effectMode === "4") {
      fill = helpers.resolvePitchBeatColor(i, alpha, theme.beatFill);
    }

    ctx.fillStyle = fill;
    if (useSquare && canTransform) {
      ctx.save();
      ctx.translate(pos.x, pos.y);
      ctx.rotate(
        Math.atan2(pos.y - helpers.center.y, pos.x - helpers.center.x),
      );
      ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
      ctx.restore();
    } else if (useSquare && typeof ctx.fillRect === "function") {
      ctx.fillRect(pos.x - radius, pos.y - radius, radius * 2, radius * 2);
    } else {
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

/**
 * Draws a depth-scaled halo ring and 3D anchor tether for the active beat on the overlay.
 */
export function drawViz3DOverlay(
  mode: ThreeDVizMode,
  helpers: CustomVizRenderHelpers,
  camera: Camera3D,
  projected: readonly ProjectedPoint3D[],
  beatIndex: number,
  color: string,
): void {
  const { overlayCtx: ctx, size, data, positions } = helpers;
  const pos = positions[beatIndex];
  const proj = projected[beatIndex];
  if (!pos || !proj || proj.behindCamera) {
    return;
  }
  const geometry = computeViz3DGeometry(mode, data.beats, data.tracks);
  const pt3 = geometry.points[beatIndex];
  if (!pt3) {
    return;
  }

  let anchor3: Vec3;
  let highlightPlanetCenter: Vec3 | null = null;
  if (mode === "globe") {
    anchor3 = { x: 0, y: 0, z: 0 };
  } else if (mode === "helix") {
    anchor3 = { x: 0, y: 0, z: pt3.z };
  } else if (mode === "ridge") {
    anchor3 = { x: pt3.x, y: -0.35, z: 0 };
  } else if (mode === "orrery") {
    const planetIdx = geometry.orrery?.beatPlanetIndex[beatIndex] ?? 0;
    const planet = geometry.orrery?.planets[planetIdx];
    anchor3 = planet ? planet.center : { x: 0, y: 0, z: 0 };
    highlightPlanetCenter = anchor3;
  } else if (mode === "multi-orrery") {
    const planetIdx = geometry.multiOrrery?.beatPlanetIndex[beatIndex] ?? 0;
    const planet = geometry.multiOrrery?.planets[planetIdx];
    anchor3 = planet ? planet.center : { x: 0, y: 0, z: 0 };
    highlightPlanetCenter = anchor3;
  } else if (mode === "multi-cloud") {
    const trackIdx = data.beats[beatIndex]?.trackIndex ?? 0;
    const cluster = geometry.multiCloud?.clusters.find(
      (c) => c.trackIndex === trackIdx,
    );
    anchor3 = cluster ? cluster.center : { x: 0, y: 0, z: 0 };
  } else {
    const t = data.beats.length > 1 ? beatIndex / (data.beats.length - 1) : 0.5;
    const u = t * Math.PI * 2;
    anchor3 = { x: 0.66 * Math.cos(u), y: 0, z: 0.66 * Math.sin(u) };
  }

  const anchorProj = projectPoint3D(anchor3, camera, size.width, size.height);
  const haloRadius =
    mode === "orrery" || mode === "multi-orrery"
      ? clamp((9 + proj.depthNorm * 5) * Math.min(1.35, Math.sqrt(proj.scale)), 9, 18)
      : 10 + proj.depthNorm * 5;

  ctx.save();
  if (!anchorProj.behindCamera) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    ctx.globalAlpha = 0.45;
    ctx.beginPath();
    ctx.moveTo(anchorProj.x, anchorProj.y);
    ctx.lineTo(pos.x, pos.y);
    ctx.stroke();

    if (highlightPlanetCenter) {
      const pRadius = clamp(
        (4.2 + anchorProj.depthNorm * 3.5) * Math.sqrt(anchorProj.scale),
        3.4,
        11,
      );
      ctx.globalAlpha = 0.72;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(anchorProj.x, anchorProj.y, pRadius + 3.5, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  ctx.globalAlpha = 0.9;
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, haloRadius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}
