import type { QuantumBase, Segment } from "../engine/types";

/**
 * Multi-resolution peak, RMS, and brightness envelope extracted from a decoded
 * AudioBuffer (or synthesized from beat/segment loudness as a fallback).
 */
export interface WaveformPeakData {
  duration: number;
  isRealAudio: boolean;
  maxPeak: number;
  overviewCount: number;
  overviewMin: Float32Array;
  overviewMax: Float32Array;
  overviewRms: Float32Array;
  overviewBrightness: Float32Array;
  detailCount: number;
  detailBinsPerSec: number;
  detailMin: Float32Array;
  detailMax: Float32Array;
  detailRms: Float32Array;
  detailBrightness: Float32Array;
}

/**
 * Minimal beat shape accepted by the loudness fallback synthesizer so both
 * Jukebox `QuantumBase` and Autocanonizer `CanonizerBeat` work directly.
 */
export interface WaveformFallbackBeat {
  start: number;
  duration: number;
  median_volume?: number;
  volume?: number;
  overlappingSegments?: readonly Segment[];
  oseg?: Segment | null;
}

/**
 * Downsampled per-column waveform slice ready for canvas rendering.
 */
export interface SampledWaveformColumns {
  count: number;
  min: Float32Array;
  max: Float32Array;
  rms: Float32Array;
  brightness: Float32Array;
  inBounds: Uint8Array;
}

/**
 * Time-locked waveform buckets aligned to fixed audio-sample boundaries so
 * 60fps scrolling decks translate smoothly without pixel-grid shimmer or gaps.
 */
export interface TimeLockedWaveformColumns {
  count: number;
  startSec: Float64Array;
  endSec: Float64Array;
  min: Float32Array;
  max: Float32Array;
  rms: Float32Array;
  brightness: Float32Array;
}

const OVERVIEW_TARGET_BINS = 1600;
const DETAIL_BINS_PER_SEC = 160;
const MAX_DETAIL_BINS = 96000;
const FALLBACK_BINS_PER_SEC = 40;
const MAX_FALLBACK_BINS = 24000;
const MAX_ZCR_FOR_FULL_BRIGHTNESS = 0.22;

const realAudioCache = new WeakMap<AudioBuffer, WaveformPeakData>();
const fallbackBeatCache = new WeakMap<
  readonly WaveformFallbackBeat[],
  { durationKey: number; data: WaveformPeakData }
>();

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Safely validates whether an AudioBuffer exposes readable PCM sample channels.
 */
function hasReadablePcm(
  buffer: AudioBuffer | null | undefined,
): buffer is AudioBuffer {
  if (!buffer) {
    return false;
  }
  if (
    typeof buffer.getChannelData !== "function" ||
    !Number.isFinite(buffer.duration) ||
    buffer.duration <= 0 ||
    !Number.isFinite(buffer.length) ||
    buffer.length <= 0
  ) {
    return false;
  }
  const channels =
    typeof buffer.numberOfChannels === "number" ? buffer.numberOfChannels : 1;
  return channels >= 1;
}

/**
 * Downsamples a high-resolution detail envelope into a compact overview array
 * in O(detailCount) without re-scanning raw PCM samples.
 */
function downsampleDetailToOverview(
  detailMin: Float32Array,
  detailMax: Float32Array,
  detailRms: Float32Array,
  detailBrightness: Float32Array,
  targetBins: number,
): {
  overviewCount: number;
  overviewMin: Float32Array;
  overviewMax: Float32Array;
  overviewRms: Float32Array;
  overviewBrightness: Float32Array;
} {
  const detailCount = detailMax.length;
  const overviewCount = Math.min(detailCount, Math.max(1, targetBins));
  const overviewMin = new Float32Array(overviewCount);
  const overviewMax = new Float32Array(overviewCount);
  const overviewRms = new Float32Array(overviewCount);
  const overviewBrightness = new Float32Array(overviewCount);

  for (let i = 0; i < overviewCount; i += 1) {
    const start = Math.floor((i * detailCount) / overviewCount);
    const end = Math.max(
      start + 1,
      Math.floor(((i + 1) * detailCount) / overviewCount),
    );
    let minVal = 1;
    let maxVal = -1;
    let rmsSqSum = 0;
    let brightSum = 0;
    let count = 0;
    for (let j = start; j < end && j < detailCount; j += 1) {
      if (detailMin[j] < minVal) minVal = detailMin[j];
      if (detailMax[j] > maxVal) maxVal = detailMax[j];
      rmsSqSum += detailRms[j] * detailRms[j];
      brightSum += detailBrightness[j];
      count += 1;
    }
    if (count > 0) {
      overviewMin[i] = minVal;
      overviewMax[i] = maxVal;
      overviewRms[i] = Math.sqrt(rmsSqSum / count);
      overviewBrightness[i] = brightSum / count;
    }
  }

  return {
    overviewCount,
    overviewMin,
    overviewMax,
    overviewRms,
    overviewBrightness,
  };
}

/**
 * Extracts and caches dual-resolution (overview + high-res scrolling detail)
 * peak, RMS, and zero-crossing brightness envelopes from a decoded AudioBuffer.
 * Returns `null` if the buffer is missing or has no readable channel data.
 */
export function extractWaveformPeaks(
  buffer: AudioBuffer | null | undefined,
): WaveformPeakData | null {
  if (!hasReadablePcm(buffer)) {
    return null;
  }
  const cached = realAudioCache.get(buffer);
  if (cached) {
    return cached;
  }

  let left: Float32Array;
  let right: Float32Array | null = null;
  try {
    left = buffer.getChannelData(0);
    if (buffer.numberOfChannels >= 2) {
      right = buffer.getChannelData(1);
    }
  } catch {
    return null;
  }

  const totalSamples = Math.min(left.length, buffer.length);
  if (totalSamples <= 0) {
    return null;
  }

  const duration = buffer.duration;
  const detailCount = Math.min(
    MAX_DETAIL_BINS,
    Math.max(64, Math.ceil(duration * DETAIL_BINS_PER_SEC)),
  );
  const detailBinsPerSec = detailCount / duration;
  const detailMin = new Float32Array(detailCount);
  const detailMax = new Float32Array(detailCount);
  const detailRms = new Float32Array(detailCount);
  const detailBrightness = new Float32Array(detailCount);

  const samplesPerBin = totalSamples / detailCount;
  // Use a modest stride when each bin holds many samples so extraction stays fast on long tracks.
  const stride = Math.max(1, Math.floor(samplesPerBin / 128));
  let maxPeak = 0;

  for (let b = 0; b < detailCount; b += 1) {
    const start = Math.floor((b * totalSamples) / detailCount);
    const end = Math.max(
      start + 1,
      Math.min(totalSamples, Math.floor(((b + 1) * totalSamples) / detailCount)),
    );
    let minVal = 0;
    let maxVal = 0;
    let sumSq = 0;
    let zeroCrossings = 0;
    let prevSign = 0;
    let sampled = 0;

    for (let s = start; s < end; s += stride) {
      const sample = right ? (left[s] + right[s]) * 0.5 : left[s];
      if (!Number.isFinite(sample)) {
        continue;
      }
      if (sampled === 0) {
        minVal = sample;
        maxVal = sample;
      } else {
        if (sample < minVal) minVal = sample;
        if (sample > maxVal) maxVal = sample;
      }
      sumSq += sample * sample;
      const sign = sample > 0.002 ? 1 : sample < -0.002 ? -1 : 0;
      if (sign !== 0) {
        if (prevSign !== 0 && sign !== prevSign) {
          zeroCrossings += 1;
        }
        prevSign = sign;
      }
      sampled += 1;
    }

    if (sampled > 0) {
      const absMax = Math.max(Math.abs(minVal), Math.abs(maxVal));
      if (absMax > maxPeak) {
        maxPeak = absMax;
      }
      detailMin[b] = clamp(minVal, -1, 1);
      detailMax[b] = clamp(maxVal, -1, 1);
      detailRms[b] = clamp(Math.sqrt(sumSq / sampled), 0, 1);
      // Adjust zero-crossing rate by stride so high-frequency content keeps consistent brightness.
      const zcr =
        sampled > 1 ? (zeroCrossings / (sampled - 1)) / Math.sqrt(stride) : 0;
      detailBrightness[b] = clamp(zcr / MAX_ZCR_FOR_FULL_BRIGHTNESS, 0, 1);
    }
  }

  const overview = downsampleDetailToOverview(
    detailMin,
    detailMax,
    detailRms,
    detailBrightness,
    OVERVIEW_TARGET_BINS,
  );

  const result: WaveformPeakData = {
    duration,
    isRealAudio: true,
    maxPeak: Math.max(1e-4, maxPeak),
    overviewCount: overview.overviewCount,
    overviewMin: overview.overviewMin,
    overviewMax: overview.overviewMax,
    overviewRms: overview.overviewRms,
    overviewBrightness: overview.overviewBrightness,
    detailCount,
    detailBinsPerSec,
    detailMin,
    detailMax,
    detailRms,
    detailBrightness,
  };
  realAudioCache.set(buffer, result);
  return result;
}

/**
 * Extracts normalized energy (0..1) and brightness (0..1) for a single beat
 * from its audio segments or Autocanonizer `median_volume`.
 */
function extractBeatLoudnessAndBrightness(beat: WaveformFallbackBeat): {
  energy: number;
  brightness: number;
} {
  const segs: readonly Segment[] =
    beat.overlappingSegments && beat.overlappingSegments.length > 0
      ? beat.overlappingSegments
      : beat.oseg
        ? [beat.oseg]
        : [];

  if (segs.length > 0) {
    let loudMax = -60;
    let brightSum = 0;
    let brightCount = 0;
    for (const seg of segs) {
      const lm =
        typeof seg.loudness_max === "number" && Number.isFinite(seg.loudness_max)
          ? seg.loudness_max
          : typeof seg.loudness_start === "number" &&
              Number.isFinite(seg.loudness_start)
            ? seg.loudness_start
            : -36;
      if (lm > loudMax) {
        loudMax = lm;
      }
      if (seg.timbre && seg.timbre.length >= 2 && Number.isFinite(seg.timbre[1])) {
        brightSum += seg.timbre[1];
        brightCount += 1;
      }
    }
    const energy = clamp((loudMax + 52) / 52, 0.04, 1);
    const brightness =
      brightCount > 0
        ? clamp((brightSum / brightCount + 60) / 160, 0.08, 0.96)
        : 0.45;
    return { energy, brightness };
  }

  if (
    typeof beat.median_volume === "number" &&
    Number.isFinite(beat.median_volume)
  ) {
    const energy = clamp(Math.pow(clamp(beat.median_volume, 0, 1), 1.6), 0.04, 1);
    return { energy, brightness: 0.48 };
  }

  if (typeof beat.volume === "number" && Number.isFinite(beat.volume)) {
    const energy = clamp((beat.volume + 52) / 52, 0.04, 1);
    return { energy, brightness: 0.48 };
  }

  return { energy: 0.35, brightness: 0.45 };
}

/**
 * Synthesizes a mirrored waveform peak envelope from beat/segment loudness
 * when raw decoded PCM is not yet available.
 */
export function buildFallbackWaveformPeaks(
  beats: readonly WaveformFallbackBeat[],
  durationOverride?: number | null,
): WaveformPeakData {
  const lastBeat = beats[beats.length - 1];
  const inferredDuration = lastBeat
    ? Math.max(0.01, lastBeat.start + Math.max(0.05, lastBeat.duration))
    : 1;
  const duration =
    typeof durationOverride === "number" &&
    Number.isFinite(durationOverride) &&
    durationOverride > 0
      ? Math.max(durationOverride, inferredDuration)
      : inferredDuration;
  const durationKey = Math.round(duration * 100);

  const cached = fallbackBeatCache.get(beats);
  if (cached && cached.durationKey === durationKey) {
    return cached.data;
  }

  const detailCount = Math.min(
    MAX_FALLBACK_BINS,
    Math.max(64, Math.ceil(duration * FALLBACK_BINS_PER_SEC)),
  );
  const detailBinsPerSec = detailCount / duration;
  const detailMin = new Float32Array(detailCount);
  const detailMax = new Float32Array(detailCount);
  const detailRms = new Float32Array(detailCount);
  const detailBrightness = new Float32Array(detailCount);

  let maxPeak = 0;

  for (let i = 0; i < beats.length; i += 1) {
    const beat = beats[i];
    const { energy, brightness } = extractBeatLoudnessAndBrightness(beat);
    const startBin = clamp(
      Math.floor((beat.start / duration) * detailCount),
      0,
      detailCount - 1,
    );
    const endBin = clamp(
      Math.ceil(((beat.start + Math.max(0.02, beat.duration)) / duration) * detailCount),
      startBin + 1,
      detailCount,
    );
    const span = Math.max(1, endBin - startBin);
    for (let b = startBin; b < endBin; b += 1) {
      const localT = (b - startBin) / span;
      // Add a natural percussive attack-decay contour within each beat.
      const envelope = 0.62 + 0.38 * Math.exp(-localT * 2.4);
      const ripple = 0.88 + 0.12 * Math.sin((b * 1.9 + i * 0.7) * Math.PI);
      const peak = clamp(energy * envelope * ripple, 0.02, 0.98);
      if (peak > detailMax[b]) {
        detailMax[b] = peak;
        detailMin[b] = -peak;
        detailRms[b] = peak * 0.68;
        detailBrightness[b] = brightness;
        if (peak > maxPeak) {
          maxPeak = peak;
        }
      }
    }
  }

  const overview = downsampleDetailToOverview(
    detailMin,
    detailMax,
    detailRms,
    detailBrightness,
    OVERVIEW_TARGET_BINS,
  );

  const data: WaveformPeakData = {
    duration,
    isRealAudio: false,
    maxPeak: Math.max(1e-4, maxPeak),
    overviewCount: overview.overviewCount,
    overviewMin: overview.overviewMin,
    overviewMax: overview.overviewMax,
    overviewRms: overview.overviewRms,
    overviewBrightness: overview.overviewBrightness,
    detailCount,
    detailBinsPerSec,
    detailMin,
    detailMax,
    detailRms,
    detailBrightness,
  };
  fallbackBeatCache.set(beats, { durationKey, data });
  return data;
}

/**
 * Resolves the best available waveform peak data: real PCM peaks from `buffer`
 * when readable, otherwise a beat-loudness fallback envelope.
 */
export function resolveWaveformPeaks(
  buffer: AudioBuffer | null | undefined,
  beats: readonly (QuantumBase | WaveformFallbackBeat)[],
  durationOverride?: number | null,
): WaveformPeakData {
  return (
    extractWaveformPeaks(buffer) ??
    buildFallbackWaveformPeaks(beats, durationOverride)
  );
}

/**
 * Samples a `[startSec, endSec]` slice of `peaks` into `columnCount` evenly
 * spaced columns for overview or 60fps zoomed-deck rendering.
 */
export function sampleWaveformWindow(
  peaks: WaveformPeakData,
  startSec: number,
  endSec: number,
  columnCount: number,
  useDetail = true,
): SampledWaveformColumns {
  const count = Math.max(1, Math.floor(columnCount));
  const min = new Float32Array(count);
  const max = new Float32Array(count);
  const rms = new Float32Array(count);
  const brightness = new Float32Array(count);
  const inBounds = new Uint8Array(count);

  const spanSec = endSec - startSec;
  if (spanSec <= 0 || peaks.duration <= 0) {
    return { count, min, max, rms, brightness, inBounds };
  }

  const srcMin = useDetail ? peaks.detailMin : peaks.overviewMin;
  const srcMax = useDetail ? peaks.detailMax : peaks.overviewMax;
  const srcRms = useDetail ? peaks.detailRms : peaks.overviewRms;
  const srcBright = useDetail ? peaks.detailBrightness : peaks.overviewBrightness;
  const srcLen = srcMax.length;
  if (srcLen === 0) {
    return { count, min, max, rms, brightness, inBounds };
  }

  const binsPerSec = srcLen / peaks.duration;
  const normScale = peaks.maxPeak < 0.75 ? Math.min(2.2, 0.9 / peaks.maxPeak) : 1;

  for (let col = 0; col < count; col += 1) {
    const t0 = startSec + (col / count) * spanSec;
    const t1 = startSec + ((col + 1) / count) * spanSec;
    if (t1 < 0 || t0 > peaks.duration) {
      continue;
    }
    inBounds[col] = 1;
    const b0 = clamp(Math.floor(t0 * binsPerSec), 0, srcLen - 1);
    const b1 = clamp(Math.ceil(t1 * binsPerSec), b0 + 1, srcLen);
    let colMin = 0;
    let colMax = 0;
    let rmsSqSum = 0;
    let brightSum = 0;
    let n = 0;
    for (let b = b0; b < b1; b += 1) {
      if (n === 0) {
        colMin = srcMin[b];
        colMax = srcMax[b];
      } else {
        if (srcMin[b] < colMin) colMin = srcMin[b];
        if (srcMax[b] > colMax) colMax = srcMax[b];
      }
      rmsSqSum += srcRms[b] * srcRms[b];
      brightSum += srcBright[b];
      n += 1;
    }
    if (n > 0) {
      min[col] = clamp(colMin * normScale, -1, 1);
      max[col] = clamp(colMax * normScale, -1, 1);
      rms[col] = clamp(Math.sqrt(rmsSqSum / n) * normScale, 0, 1);
      brightness[col] = clamp(brightSum / n, 0, 1);
    }
  }

  return { count, min, max, rms, brightness, inBounds };
}

/**
 * Computes a single uniform integer bin stride for an entire scrolling deck
 * `(windowSec, deckWidthPx)` so every voice strip and spliced segment renders
 * at identical crisp resolution regardless of individual segment length.
 */
export function resolveTimeLockedBinsPerBucket(
  peaks: WaveformPeakData,
  windowSec: number,
  deckWidthPx: number,
): number {
  const srcLen = peaks.detailMax.length;
  if (
    windowSec <= 0 ||
    peaks.duration <= 0 ||
    srcLen === 0 ||
    deckWidthPx <= 0
  ) {
    return 1;
  }
  const binsPerSec = srcLen / peaks.duration;
  const totalVisibleBins = windowSec * binsPerSec;
  const targetCols = Math.max(64, Math.min(2400, Math.floor(deckWidthPx)));
  return Math.max(1, Math.round(totalVisibleBins / targetCols));
}

/**
 * Samples `[startSec, endSec]` into contiguous buckets anchored strictly to
 * fixed audio bin boundaries (independent of `startSec` sub-pixel phase) so
 * scrolling waveforms translate as a solid continuous ribbon without shimmer.
 */
export function sampleTimeLockedWaveformWindow(
  peaks: WaveformPeakData,
  startSec: number,
  endSec: number,
  maxColumns: number,
  binsPerBucketOverride?: number,
): TimeLockedWaveformColumns {
  const spanSec = endSec - startSec;
  const srcLen = peaks.detailMax.length;
  if (spanSec <= 0 || peaks.duration <= 0 || srcLen === 0 || maxColumns <= 0) {
    return {
      count: 0,
      startSec: new Float64Array(0),
      endSec: new Float64Array(0),
      min: new Float32Array(0),
      max: new Float32Array(0),
      rms: new Float32Array(0),
      brightness: new Float32Array(0),
    };
  }

  const binsPerSec = srcLen / peaks.duration;
  const visibleBins = spanSec * binsPerSec;
  // Choose a fixed integer bin stride for this zoom window so bucket boundaries never drift.
  const binsPerBucket =
    typeof binsPerBucketOverride === "number" &&
    Number.isFinite(binsPerBucketOverride) &&
    binsPerBucketOverride >= 1
      ? Math.floor(binsPerBucketOverride)
      : Math.max(1, Math.round(visibleBins / Math.max(1, maxColumns)));
  const totalBuckets = Math.ceil(srcLen / binsPerBucket);
  const firstBucket = clamp(
    Math.floor((startSec * binsPerSec) / binsPerBucket),
    0,
    Math.max(0, totalBuckets - 1),
  );
  const lastBucket = clamp(
    Math.floor((endSec * binsPerSec) / binsPerBucket),
    0,
    Math.max(0, totalBuckets - 1),
  );
  if (endSec <= 0 || startSec >= peaks.duration || lastBucket < firstBucket) {
    return {
      count: 0,
      startSec: new Float64Array(0),
      endSec: new Float64Array(0),
      min: new Float32Array(0),
      max: new Float32Array(0),
      rms: new Float32Array(0),
      brightness: new Float32Array(0),
    };
  }

  const count = lastBucket - firstBucket + 1;
  const outStart = new Float64Array(count);
  const outEnd = new Float64Array(count);
  const min = new Float32Array(count);
  const max = new Float32Array(count);
  const rms = new Float32Array(count);
  const brightness = new Float32Array(count);
  const normScale = peaks.maxPeak < 0.75 ? Math.min(2.2, 0.9 / peaks.maxPeak) : 1;

  for (let idx = 0; idx < count; idx += 1) {
    const bucket = firstBucket + idx;
    const b0 = bucket * binsPerBucket;
    const b1 = Math.min(srcLen, b0 + binsPerBucket);
    outStart[idx] = b0 / binsPerSec;
    outEnd[idx] = b1 / binsPerSec;

    let colMin = 0;
    let colMax = 0;
    let rmsSqSum = 0;
    let brightSum = 0;
    let n = 0;
    for (let b = b0; b < b1; b += 1) {
      if (n === 0) {
        colMin = peaks.detailMin[b];
        colMax = peaks.detailMax[b];
      } else {
        if (peaks.detailMin[b] < colMin) colMin = peaks.detailMin[b];
        if (peaks.detailMax[b] > colMax) colMax = peaks.detailMax[b];
      }
      rmsSqSum += peaks.detailRms[b] * peaks.detailRms[b];
      brightSum += peaks.detailBrightness[b];
      n += 1;
    }
    if (n > 0) {
      min[idx] = clamp(colMin * normScale, -1, 1);
      max[idx] = clamp(colMax * normScale, -1, 1);
      rms[idx] = clamp(Math.sqrt(rmsSqSum / n) * normScale, 0, 1);
      brightness[idx] = clamp(brightSum / n, 0, 1);
    }
  }

  return {
    count,
    startSec: outStart,
    endSec: outEnd,
    min,
    max,
    rms,
    brightness,
  };
}
