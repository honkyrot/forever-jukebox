import { computeBeatColors } from "../engine/beatColors";
import type {
  Segment,
  VisualSubbeatFeature,
  VisualSubbeats,
} from "../engine/types";
import {
  resolveEffectiveVisualDensity,
  type VisualDensity,
} from "../viz/visualDensity";
import type { CanonizerBeat } from "./AutocanonizerViz";

export interface ExpandedCanonizerBeats {
  density: VisualDensity;
  beats: CanonizerBeat[];
  otherBeats: CanonizerBeat[];
}

/**
 * Builds a synthetic `Segment` by averaging one or more quarter-beat backend feature samples.
 */
function buildSubbeatSegment(
  items: readonly VisualSubbeatFeature[],
  startIdx: number,
  count: number,
  startTime: number,
  duration: number,
  which: number,
): Segment {
  const pitches = new Array<number>(12).fill(0);
  const timbreLen = Math.max(4, items[startIdx]?.timbre.length ?? 4);
  const timbre = new Array<number>(timbreLen).fill(0);
  let loudnessStart = 0;
  let loudnessMax = Number.NEGATIVE_INFINITY;
  let validCount = 0;

  for (let offset = 0; offset < count; offset += 1) {
    const sample = items[startIdx + offset];
    if (!sample) {
      continue;
    }
    if (validCount === 0) {
      loudnessStart = sample.loudness_start;
    }
    if (sample.loudness_max > loudnessMax) {
      loudnessMax = sample.loudness_max;
    }
    for (let pc = 0; pc < 12; pc += 1) {
      pitches[pc] += sample.pitches[pc] ?? 0;
    }
    for (let t = 0; t < timbreLen; t += 1) {
      timbre[t] += sample.timbre[t] ?? 0;
    }
    validCount += 1;
  }

  if (validCount > 1) {
    let maxPitch = 0;
    for (let pc = 0; pc < 12; pc += 1) {
      pitches[pc] /= validCount;
      if (pitches[pc] > maxPitch) {
        maxPitch = pitches[pc];
      }
    }
    if (maxPitch > 0) {
      for (let pc = 0; pc < 12; pc += 1) {
        pitches[pc] /= maxPitch;
      }
    }
    for (let t = 0; t < timbreLen; t += 1) {
      timbre[t] /= validCount;
    }
  } else if (validCount === 0) {
    loudnessMax = 0;
  }

  return {
    start: startTime,
    duration,
    confidence: 1,
    loudness_start: loudnessStart,
    loudness_max: Number.isFinite(loudnessMax) ? loudnessMax : loudnessStart,
    loudness_max_time: 0,
    pitches,
    timbre,
    which,
  };
}

/**
 * Expands a single track's `CanonizerBeat[]` list into `density`x visual sub-beats
 * from its backend `visualSubbeats` samples.
 */
function expandTrackCanonizerBeats(
  rawBeats: readonly CanonizerBeat[],
  visualSubbeats: VisualSubbeats,
  density: VisualDensity,
): CanonizerBeat[] {
  const rawCount = rawBeats.length;
  if (rawCount === 0) {
    return [];
  }
  const visualCount = rawCount * density;
  const featureStride = visualSubbeats.subdivisions / density;

  const visualBeats: CanonizerBeat[] = new Array(visualCount);
  const allSegments: Segment[] = [];
  const rawLoudness = new Float64Array(visualCount);
  let hasLoudness = false;
  let minLoud = Number.POSITIVE_INFINITY;
  let maxLoud = Number.NEGATIVE_INFINITY;

  for (let b = 0; b < rawCount; b += 1) {
    const rawBeat = rawBeats[b];
    const subDuration = rawBeat.duration / density;

    for (let s = 0; s < density; s += 1) {
      const v = b * density + s;
      const subStart = rawBeat.start + subDuration * s;
      const featureStartIdx =
        b * visualSubbeats.subdivisions + s * featureStride;
      const synthetic = buildSubbeatSegment(
        visualSubbeats.items,
        featureStartIdx,
        featureStride,
        subStart,
        subDuration,
        v,
      );
      const overlappingSegments: Segment[] = [synthetic];
      allSegments.push(synthetic);

      if (Number.isFinite(synthetic.loudness_max)) {
        rawLoudness[v] = synthetic.loudness_max;
        hasLoudness = true;
        if (synthetic.loudness_max < minLoud) minLoud = synthetic.loudness_max;
        if (synthetic.loudness_max > maxLoud) maxLoud = synthetic.loudness_max;
      } else {
        rawLoudness[v] = Number.NaN;
      }

      const visualBeat = {
        start: subStart,
        duration: subDuration,
        confidence: rawBeat.confidence,
        which: v,
        trackIndex: rawBeat.trackIndex,
        localWhich:
          rawBeat.localWhich !== undefined
            ? rawBeat.localWhich * density + s
            : undefined,
        trackBeatCount:
          rawBeat.trackBeatCount !== undefined
            ? rawBeat.trackBeatCount * density
            : undefined,
        prev: null,
        next: null,
        parent: rawBeat.parent,
        indexInParent:
          rawBeat.indexInParent !== undefined
            ? rawBeat.indexInParent * density + s
            : undefined,
        overlappingSegments,
        oseg: overlappingSegments[0] ?? rawBeat.oseg ?? null,
        neighbors: [],
        allNeighbors: [],
        section: rawBeat.section,
        volume: rawBeat.volume,
        median_volume: rawBeat.median_volume,
        color: rawBeat.color,
        otherGain: rawBeat.otherGain,
        pinkGain: rawBeat.pinkGain,
        goldGain: rawBeat.goldGain,
        violetGain: rawBeat.violetGain,
        aquaGain: rawBeat.aquaGain,
        redGain: rawBeat.redGain,
        limeGain: rawBeat.limeGain,
      } as unknown as CanonizerBeat;
      visualBeat.other = visualBeat;
      visualBeats[v] = visualBeat;
    }
  }

  for (let v = 0; v < visualCount; v += 1) {
    visualBeats[v].prev = v > 0 ? visualBeats[v - 1] : null;
    visualBeats[v].next = v < visualCount - 1 ? visualBeats[v + 1] : null;
  }

  // Refine waveform envelope heights from finer sub-beat loudness when available.
  if (hasLoudness && maxLoud > minLoud) {
    const range = maxLoud - minLoud;
    for (let v = 0; v < visualCount; v += 1) {
      const loud = rawLoudness[v];
      if (!Number.isFinite(loud)) {
        continue;
      }
      const norm = Math.max(0, Math.min(1, (loud - minLoud) / range));
      const baseMedian = rawBeats[Math.floor(v / density)].median_volume;
      visualBeats[v].volume = norm;
      // Blend sub-beat loudness with the smoothed beat envelope so peaks sharpen cleanly.
      visualBeats[v].median_volume = 0.65 * norm + 0.35 * baseMedian;
    }
  }

  if (allSegments.length > 0) {
    const colors = computeBeatColors(visualBeats, allSegments);
    for (let v = 0; v < visualCount; v += 1) {
      visualBeats[v].color = colors[v] ?? visualBeats[v].color;
    }
  }

  return visualBeats;
}

/**
 * Expands Autocanonizer main (and optional dual-song secondary) beats into `density`x
 * visual sub-beats only when all active tracks contain backing `visualSubbeats` data.
 */
export function expandCanonizerBeats(
  rawMainBeats: CanonizerBeat[],
  mainSubbeats: VisualSubbeats | undefined,
  rawOtherBeats: CanonizerBeat[],
  otherSubbeats: VisualSubbeats | undefined,
  requestedDensity: VisualDensity,
): ExpandedCanonizerBeats {
  const mainEffective = resolveEffectiveVisualDensity(
    requestedDensity,
    rawMainBeats.length,
    mainSubbeats,
  );
  const effectiveDensity: VisualDensity =
    rawOtherBeats.length > 0
      ? (Math.min(
          mainEffective,
          resolveEffectiveVisualDensity(
            requestedDensity,
            rawOtherBeats.length,
            otherSubbeats,
          ),
        ) as VisualDensity)
      : mainEffective;

  if (effectiveDensity === 1 || rawMainBeats.length === 0 || !mainSubbeats) {
    return {
      density: 1,
      beats: rawMainBeats,
      otherBeats: rawOtherBeats,
    };
  }

  const density = effectiveDensity;
  const mainVisual = expandTrackCanonizerBeats(
    rawMainBeats,
    mainSubbeats,
    density,
  );
  const otherVisual =
    rawOtherBeats.length > 0 && otherSubbeats
      ? expandTrackCanonizerBeats(rawOtherBeats, otherSubbeats, density)
      : [];

  // Map a raw voice target beat onto its corresponding visual sub-beat slot `target.which * D + s`.
  const mapTarget = (
    target: CanonizerBeat | undefined,
    subStep: number,
  ): CanonizerBeat | undefined => {
    if (!target) {
      return undefined;
    }
    const isOtherTrack =
      rawOtherBeats.length > 0 && rawOtherBeats[target.which] === target;
    const pool = isOtherTrack ? otherVisual : mainVisual;
    if (pool.length === 0) {
      return undefined;
    }
    const idx = Math.min(pool.length - 1, target.which * density + subStep);
    return pool[idx];
  };

  for (let b = 0; b < rawMainBeats.length; b += 1) {
    const raw = rawMainBeats[b];
    for (let s = 0; s < density; s += 1) {
      const visual = mainVisual[b * density + s];
      visual.other = mapTarget(raw.other, s) ?? visual;
      visual.gold = mapTarget(raw.gold, s);
      visual.pink = mapTarget(raw.pink, s);
      visual.violet = mapTarget(raw.violet, s);
      visual.aqua = mapTarget(raw.aqua, s);
      visual.red = mapTarget(raw.red, s);
      visual.lime = mapTarget(raw.lime, s);
    }
  }

  return {
    density,
    beats: mainVisual,
    otherBeats: otherVisual,
  };
}
