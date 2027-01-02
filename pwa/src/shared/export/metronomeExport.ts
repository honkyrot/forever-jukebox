import type { AnalysisOutput } from "@/shared/analysis-schema/schema";
import {
  buildGroupStartIndices,
  clampTimeSignatureTrackOffset,
  normalizeAnalysis,
  resolveMeterAtBeat,
  resolveTimeSignatureAccentTier,
  type MeterSection,
} from "@forever-jukebox/shared";
import {
  BASE_METRONOME_GAIN,
  DEFAULT_METRONOME_BEAT_OFFSET,
  DEFAULT_METRONOME_VOLUME_PCT,
  HI_TICK_GAIN,
  LO_TICK_GAIN,
  MID_TICK_GAIN,
  clampMetronomeVolumePct,
  createMetronomeTickBuffers,
  detectTrackBeatsPerBar,
  isMetronomeDownbeat,
} from "@forever-jukebox/shared/audio/MetronomeOverlayService";
import type { PlannedJukeboxSegment } from "./plan";
import type { CowbellRenderEvent } from "./render";

export type PlanMetronomeExportEventsOptions = {
  analysis: AnalysisOutput;
  segments: PlannedJukeboxSegment[];
  sampleRate: number;
  volume: number;
  metronomeVolumePct?: number;
  metronomeBeatsPerBar?: number | null;
  metronomeBeatOffset?: number;
  metronomeSubdivisionsPerBeat?: number;
  metronomeGrouping?: readonly number[] | null;
  metronomeMeterSections?: readonly MeterSection[] | null;
};

/**
 * Computes a non-negative remainder modulo `modulus`.
 */
function positiveMod(value: number, modulus: number): number {
  return ((value % modulus) + modulus) % modulus;
}

/**
 * Plans centered 3-tier (hi/mid/lo) metronome click render events across all
 * scheduled jukebox export segments, supporting /8 and /16 subdivision stepping
 * and additive accent groupings when configured.
 */
export function planMetronomeExportEvents(
  options: PlanMetronomeExportEventsOptions,
): CowbellRenderEvent[] {
  const decodeContext = createDecodeContext(options.sampleRate);
  const buffers = createMetronomeTickBuffers(decodeContext);
  if (!buffers) {
    return [];
  }

  // Normalize analysis so beats carry parent bar references and indexInParent.
  const normalized = normalizeAnalysis(options.analysis);
  const beatsPerBar = detectTrackBeatsPerBar(
    normalized.beats,
    options.analysis.track?.time_signature,
  );
  const beatsPerBarOverride = options.metronomeBeatsPerBar ?? null;
  const beatOffset = clampTimeSignatureTrackOffset(
    options.metronomeBeatOffset ?? DEFAULT_METRONOME_BEAT_OFFSET,
  );
  const subdivisionsPerBeat =
    typeof options.metronomeSubdivisionsPerBeat === "number" &&
    Number.isInteger(options.metronomeSubdivisionsPerBeat) &&
    options.metronomeSubdivisionsPerBeat > 1
      ? options.metronomeSubdivisionsPerBeat
      : 1;
  const groupStartIndices = buildGroupStartIndices(options.metronomeGrouping);
  const metronomeGainScale =
    clampMetronomeVolumePct(
      options.metronomeVolumePct ?? DEFAULT_METRONOME_VOLUME_PCT,
    ) / 100;
  const volume = clamp01(options.volume);
  const events: CowbellRenderEvent[] = [];

  for (const segment of options.segments) {
    const beat = normalized.beats[segment.beatIndex];
    const localIndex =
      typeof beat?.localWhich === "number" && Number.isInteger(beat.localWhich)
        ? beat.localWhich
        : segment.beatIndex;
    const cycle = beatsPerBarOverride ?? beatsPerBar;

    // Follow dynamic per-section meter timelines when provided and active on this beat.
    if (options.metronomeMeterSections && options.metronomeMeterSections.length > 0 && beat) {
      const firstMeter = resolveMeterAtBeat(
        options.metronomeMeterSections,
        segment.beatIndex,
        beat,
        normalized.beats,
        beatOffset,
        0,
      );
      if (firstMeter) {
        const subs = firstMeter.sectionSubdivisionsPerBeat;
        const segDur = Math.max(0, segment.duration);
        const tatumChildren =
          beat.children && beat.children.length === subs ? beat.children : null;
        for (let sub = 0; sub < subs; sub += 1) {
          const resolved =
            sub === 0
              ? firstMeter
              : resolveMeterAtBeat(
                  options.metronomeMeterSections,
                  segment.beatIndex,
                  beat,
                  normalized.beats,
                  beatOffset,
                  sub,
                );
          if (!resolved || !resolved.firesTick) {
            continue;
          }
          let subOffset = (segDur * sub) / subs;
          if (tatumChildren && beat.duration > 0) {
            const rawDelta = tatumChildren[sub].start - beat.start;
            if (rawDelta >= 0 && rawDelta < beat.duration) {
              subOffset = (rawDelta / beat.duration) * segDur;
            }
          }
          const buffer =
            resolved.accentTier === "downbeat"
              ? buffers.hi
              : resolved.accentTier === "group"
                ? buffers.mid
                : buffers.lo;
          const tickGain =
            resolved.accentTier === "downbeat"
              ? HI_TICK_GAIN
              : resolved.accentTier === "group"
                ? MID_TICK_GAIN
                : LO_TICK_GAIN;
          events.push({
            outputStart: segment.outputStart + subOffset,
            buffer,
            gain: tickGain * BASE_METRONOME_GAIN * volume * metronomeGainScale,
            pan: 0,
          });
        }
        continue;
      }
    }

    if (subdivisionsPerBeat > 1 || groupStartIndices.size > 0) {
      const segDur = Math.max(0, segment.duration);
      const tatumChildren =
        beat?.children && beat.children.length === subdivisionsPerBeat
          ? beat.children
          : null;
      for (let sub = 0; sub < subdivisionsPerBeat; sub += 1) {
        let subOffset = (segDur * sub) / subdivisionsPerBeat;
        if (tatumChildren && beat && beat.duration > 0) {
          const rawDelta = tatumChildren[sub].start - beat.start;
          if (rawDelta >= 0 && rawDelta < beat.duration) {
            subOffset = (rawDelta / beat.duration) * segDur;
          }
        }
        const pos = positiveMod(
          (localIndex - beatOffset) * subdivisionsPerBeat + sub,
          Math.max(1, cycle),
        );
        const accent = resolveTimeSignatureAccentTier(pos, groupStartIndices);
        const buffer =
          accent === "downbeat"
            ? buffers.hi
            : accent === "group"
              ? buffers.mid
              : buffers.lo;
        const tickGain =
          accent === "downbeat"
            ? HI_TICK_GAIN
            : accent === "group"
              ? MID_TICK_GAIN
              : LO_TICK_GAIN;
        events.push({
          outputStart: segment.outputStart + subOffset,
          buffer,
          gain: tickGain * BASE_METRONOME_GAIN * volume * metronomeGainScale,
          pan: 0,
        });
      }
      continue;
    }

    const downbeat = isMetronomeDownbeat(segment.beatIndex, beat, {
      beatsPerBar,
      beatsPerBarOverride,
      beatOffset,
    });
    const buffer = downbeat ? buffers.hi : buffers.lo;
    const tickGain = downbeat ? HI_TICK_GAIN : LO_TICK_GAIN;
    events.push({
      outputStart: segment.outputStart,
      buffer,
      gain: tickGain * BASE_METRONOME_GAIN * volume * metronomeGainScale,
      pan: 0,
    });
  }

  return events;
}

/**
 * Creates a lightweight 1-frame offline audio context for buffer synthesis.
 */
function createDecodeContext(sampleRate: number): BaseAudioContext {
  const safeRate = Math.max(8000, Math.round(sampleRate));
  try {
    return new OfflineAudioContext({
      numberOfChannels: 1,
      length: 1,
      sampleRate: safeRate,
    });
  } catch {
    return new OfflineAudioContext(1, 1, safeRate);
  }
}

/**
 * Clamps a numeric gain value into [0, 1], defaulting non-finite values to 1.
 */
function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 1;
  }
  return Math.max(0, Math.min(1, value));
}
