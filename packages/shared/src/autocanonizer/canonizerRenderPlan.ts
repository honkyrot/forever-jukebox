import type { CanonizerBeat } from "./AutocanonizerViz";

// Share of the mix given to the main voice; the other voice gets the rest.
export const CANONIZER_MASTER_BLEND = 0.55;
// Equal-power (~0.71 RMS, matching 2-voice loudness) blend weights in 3-voice
// single-song trio mode (Blue + Green + Gold), preserving Main's slight lead.
export const TRIO_MAIN_BLEND = 0.48;
export const TRIO_BRANCH_BLEND = 0.36;
// Equal-power (~0.71 RMS) blend weights in 4-voice single-song quad mode
// (Blue + Green + Gold + Pink), preserving Main's slight lead.
export const SINGLE_QUAD_MAIN_BLEND = 0.44;
export const SINGLE_QUAD_BRANCH_BLEND = 0.32;
// Equal-power (~0.72 RMS) blend weights in 4-voice quad mode
// (Song 1 Blue/Green + Song 2 Pink/Gold), preserving each song's main lead.
export const QUAD_MAIN_BLEND = 0.4;
export const QUAD_BRANCH_BLEND = 0.31;
// Equal-power (~0.71 RMS) blend weights in 8-voice octuple 4+4 mode
// (Song 1 Blue/Green/Violet/Aqua + Song 2 Pink/Gold/Red/Lime).
export const OCTUPLE_MAIN_BLEND = 0.31;
export const OCTUPLE_BRANCH_BLEND = 0.23;
export type SingleSongVoiceCount = 2 | 3 | 4 | 5 | 6 | 7 | 8;

// Equal-power (~0.71 RMS) blend weights for 2..8 single-song voices, preserving Main's lead.
export function getSingleSongBlendWeights(
  voiceCount: SingleSongVoiceCount,
): { main: number; branch: number } {
  switch (voiceCount) {
    case 2:
      return { main: CANONIZER_MASTER_BLEND, branch: 1 - CANONIZER_MASTER_BLEND };
    case 3:
      return { main: TRIO_MAIN_BLEND, branch: TRIO_BRANCH_BLEND };
    case 4:
      return { main: SINGLE_QUAD_MAIN_BLEND, branch: SINGLE_QUAD_BRANCH_BLEND };
    case 5:
      return { main: 0.4, branch: 0.29 };
    case 6:
      return { main: 0.38, branch: 0.27 };
    case 7:
      return { main: 0.35, branch: 0.25 };
    case 8:
      return { main: 0.33, branch: 0.24 };
  }
}
export const CANONIZER_MAX_SKEW_DELTA = 0.05;
// Tighter resync threshold for Song 2's structurally synced Pink stream.
export const QUAD_SYNC_MAX_SKEW_DELTA = 0.025;

export type CanonizerRenderSegment = {
  outputStart: number;
  duration: number;
  // Source position minus output time; constant until the voice restarts.
  sourceOffset: number;
  gain: number;
};

export type CanonizerRenderVoice = {
  pan: number;
  sourceIndex?: 0 | 1;
  segments: CanonizerRenderSegment[];
};

export type CanonizerRenderPlan = {
  durationSeconds: number;
  voices: CanonizerRenderVoice[];
};

export type PlanCanonizerRenderOptions = {
  finishOutSong: boolean;
  mainPan: number;
  otherPan: number;
  mainGain?: number;
  otherGain?: number;
  pinkPan?: number;
  pinkGain?: number;
  goldPan?: number;
  goldGain?: number;
  violetPan?: number;
  violetGain?: number;
  aquaPan?: number;
  aquaGain?: number;
  redPan?: number;
  redGain?: number;
  limePan?: number;
  limeGain?: number;
  isDual?: boolean;
  quadMode?: boolean;
  dualVoiceCount?: 2 | 4 | 8;
  trioMode?: boolean;
  singleVoiceCount?: SingleSongVoiceCount;
  otherBeats?: CanonizerBeat[];
};

type OptionalVoiceStepState = {
  offset: number;
  skew: number;
  wasActive: boolean;
  segments: CanonizerRenderSegment[];
};

/**
 * Advances one optional canon branch stream by one main beat, muting cleanly
 * when inactive and resyncing `sourceOffset` across discontinuous jumps or skew.
 */
function stepPlannedOptionalVoice(
  state: OptionalVoiceStepState,
  target: CanonizerBeat | undefined,
  prevTarget: CanonizerBeat | undefined,
  rawBeatGain: number | undefined,
  beatDuration: number,
  outputStart: number,
  duration: number,
  streamWeight: number,
  streamGainScale: number,
  maxSkew: number,
): void {
  const beatGain = clamp01(rawBeatGain, 0);
  if (!target || beatGain === 0) {
    state.skew = 0;
    state.wasActive = false;
    state.segments.push({
      outputStart,
      duration,
      sourceOffset: 0,
      gain: 0,
    });
    return;
  }
  if (
    !state.wasActive ||
    prevTarget?.next !== target ||
    Math.abs(state.skew) > maxSkew
  ) {
    state.skew = 0;
    state.offset = target.start - outputStart;
  }
  state.skew += beatDuration - target.duration;
  state.wasActive = true;
  state.segments.push({
    outputStart,
    duration,
    sourceOffset: state.offset,
    gain: streamWeight * streamGainScale * beatGain,
  });
}

function clamp01(value: number | undefined, fallback = 1): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.min(1, value));
}

function clampStreamGain(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return 1;
  }
  return Math.max(0, Math.min(2, value));
}

// One pass of the canon from the first beat, timed as playback on an exact clock.
export function planCanonizerRender(
  beats: CanonizerBeat[],
  options: PlanCanonizerRenderOptions,
): CanonizerRenderPlan | null {
  if (!beats.length) {
    return null;
  }
  const finalIndex = beats.length - 1;
  const mainOffset = beats[0].start;
  const isDual = Boolean(options.isDual);
  const dualVoiceCount: 2 | 4 | 8 =
    options.dualVoiceCount ?? (options.quadMode ? 4 : 2);
  const quadMode = dualVoiceCount >= 4;
  const isOctuple = dualVoiceCount === 8;
  const singleVoiceCount: SingleSongVoiceCount =
    quadMode || isDual
      ? 2
      : (options.singleVoiceCount ?? (options.trioMode ? 3 : 2));
  const isSingleMultiVoice = singleVoiceCount >= 3;
  const mainGainScale = clampStreamGain(options.mainGain);
  const otherGainScale = clampStreamGain(options.otherGain);
  const pinkGainScale = clampStreamGain(options.pinkGain);
  const goldGainScale = clampStreamGain(options.goldGain);
  const violetGainScale = clampStreamGain(options.violetGain);
  const aquaGainScale = clampStreamGain(options.aquaGain);
  const redGainScale = clampStreamGain(options.redGain);
  const limeGainScale = clampStreamGain(options.limeGain);

  const singleWeights = getSingleSongBlendWeights(singleVoiceCount);
  const mainWeight = isOctuple
    ? OCTUPLE_MAIN_BLEND
    : quadMode
      ? QUAD_MAIN_BLEND
      : singleWeights.main;
  const otherWeight = isOctuple
    ? OCTUPLE_BRANCH_BLEND
    : quadMode
      ? QUAD_BRANCH_BLEND
      : singleWeights.branch;
  const goldWeight = isOctuple
    ? OCTUPLE_BRANCH_BLEND
    : quadMode
      ? QUAD_BRANCH_BLEND
      : singleWeights.branch;
  const pinkWeight = isOctuple
    ? OCTUPLE_MAIN_BLEND
    : quadMode
      ? QUAD_MAIN_BLEND
      : singleWeights.branch;

  const other: CanonizerRenderSegment[] = [];
  const pink: CanonizerRenderSegment[] = [];
  const gold: CanonizerRenderSegment[] = [];
  const violetState: OptionalVoiceStepState = {
    offset: 0,
    skew: 0,
    wasActive: false,
    segments: [],
  };
  const aquaState: OptionalVoiceStepState = {
    offset: 0,
    skew: 0,
    wasActive: false,
    segments: [],
  };
  const redState: OptionalVoiceStepState = {
    offset: 0,
    skew: 0,
    wasActive: false,
    segments: [],
  };
  const limeState: OptionalVoiceStepState = {
    offset: 0,
    skew: 0,
    wasActive: false,
    segments: [],
  };
  const otherGain = (beat: CanonizerBeat) =>
    otherWeight * otherGainScale * clamp01(beat.otherGain);
  const pinkGain = (beat: CanonizerBeat) =>
    pinkWeight * pinkGainScale * clamp01(beat.pinkGain);
  const goldGain = (beat: CanonizerBeat) =>
    goldWeight * goldGainScale * clamp01(beat.goldGain);

  let time = 0;
  let otherOffset = 0;
  let pinkOffset = 0;
  let goldOffset = 0;
  let skew = 0;
  let pinkSkew = 0;
  let goldSkew = 0;
  let pinkWasActive = false;
  let goldWasActive = false;
  let previous: CanonizerBeat | null = null;

  for (let index = 0; index <= finalIndex; index += 1) {
    // Finishing out stops the main voice (and Song 2 quad streams) as the final beat begins.
    if (options.finishOutSong && index === finalIndex) {
      break;
    }
    const beat = beats[index];
    if (
      previous?.other.next !== beat.other ||
      Math.abs(skew) > CANONIZER_MAX_SKEW_DELTA
    ) {
      skew = 0;
      otherOffset = beat.other.start - time;
    }
    skew += beat.duration - beat.other.duration;
    const duration = Math.max(
      0,
      beat.start + beat.duration - (time + mainOffset),
    );
    other.push({
      outputStart: time,
      duration,
      sourceOffset: otherOffset,
      gain: otherGain(beat),
    });

    if (quadMode && beat.pink && beat.gold) {
      if (
        previous?.pink?.next !== beat.pink ||
        Math.abs(pinkSkew) > QUAD_SYNC_MAX_SKEW_DELTA
      ) {
        pinkSkew = 0;
        pinkOffset = beat.pink.start - time;
      }
      pinkSkew += beat.duration - beat.pink.duration;
      pink.push({
        outputStart: time,
        duration,
        sourceOffset: pinkOffset,
        gain: pinkGain(beat),
      });

      if (
        previous?.gold?.next !== beat.gold ||
        Math.abs(goldSkew) > CANONIZER_MAX_SKEW_DELTA
      ) {
        goldSkew = 0;
        goldOffset = beat.gold.start - time;
      }
      goldSkew += beat.duration - beat.gold.duration;
      gold.push({
        outputStart: time,
        duration,
        sourceOffset: goldOffset,
        gain: goldGain(beat),
      });

      if (isOctuple) {
        stepPlannedOptionalVoice(
          violetState,
          beat.violet,
          previous?.violet,
          beat.violetGain,
          beat.duration,
          time,
          duration,
          OCTUPLE_BRANCH_BLEND,
          violetGainScale,
          CANONIZER_MAX_SKEW_DELTA,
        );
        stepPlannedOptionalVoice(
          aquaState,
          beat.aqua,
          previous?.aqua,
          beat.aquaGain,
          beat.duration,
          time,
          duration,
          OCTUPLE_BRANCH_BLEND,
          aquaGainScale,
          CANONIZER_MAX_SKEW_DELTA,
        );
        stepPlannedOptionalVoice(
          redState,
          beat.red,
          previous?.red,
          beat.redGain,
          beat.duration,
          time,
          duration,
          OCTUPLE_BRANCH_BLEND,
          redGainScale,
          CANONIZER_MAX_SKEW_DELTA,
        );
        stepPlannedOptionalVoice(
          limeState,
          beat.lime,
          previous?.lime,
          beat.limeGain,
          beat.duration,
          time,
          duration,
          OCTUPLE_BRANCH_BLEND,
          limeGainScale,
          CANONIZER_MAX_SKEW_DELTA,
        );
      }
    } else if (isSingleMultiVoice) {
      const beatGoldGain = clamp01(beat.goldGain, 0);
      if (!beat.gold || beatGoldGain === 0) {
        goldSkew = 0;
        goldWasActive = false;
        gold.push({
          outputStart: time,
          duration,
          sourceOffset: 0,
          gain: 0,
        });
      } else {
        if (
          !goldWasActive ||
          previous?.gold?.next !== beat.gold ||
          Math.abs(goldSkew) > CANONIZER_MAX_SKEW_DELTA
        ) {
          goldSkew = 0;
          goldOffset = beat.gold.start - time;
        }
        goldSkew += beat.duration - beat.gold.duration;
        goldWasActive = true;
        gold.push({
          outputStart: time,
          duration,
          sourceOffset: goldOffset,
          gain: goldGain(beat),
        });
      }

      if (singleVoiceCount >= 4) {
        const beatPinkGain = clamp01(beat.pinkGain, 0);
        if (!beat.pink || beatPinkGain === 0) {
          pinkSkew = 0;
          pinkWasActive = false;
          pink.push({
            outputStart: time,
            duration,
            sourceOffset: 0,
            gain: 0,
          });
        } else {
          if (
            !pinkWasActive ||
            previous?.pink?.next !== beat.pink ||
            Math.abs(pinkSkew) > CANONIZER_MAX_SKEW_DELTA
          ) {
            pinkSkew = 0;
            pinkOffset = beat.pink.start - time;
          }
          pinkSkew += beat.duration - beat.pink.duration;
          pinkWasActive = true;
          pink.push({
            outputStart: time,
            duration,
            sourceOffset: pinkOffset,
            gain: pinkGain(beat),
          });
        }
      }
      if (singleVoiceCount >= 5) {
        stepPlannedOptionalVoice(
          violetState,
          beat.violet,
          previous?.violet,
          beat.violetGain,
          beat.duration,
          time,
          duration,
          singleWeights.branch,
          violetGainScale,
          CANONIZER_MAX_SKEW_DELTA,
        );
      }
      if (singleVoiceCount >= 6) {
        stepPlannedOptionalVoice(
          redState,
          beat.red,
          previous?.red,
          beat.redGain,
          beat.duration,
          time,
          duration,
          singleWeights.branch,
          redGainScale,
          CANONIZER_MAX_SKEW_DELTA,
        );
      }
      if (singleVoiceCount >= 7) {
        stepPlannedOptionalVoice(
          limeState,
          beat.lime,
          previous?.lime,
          beat.limeGain,
          beat.duration,
          time,
          duration,
          singleWeights.branch,
          limeGainScale,
          CANONIZER_MAX_SKEW_DELTA,
        );
      }
      if (singleVoiceCount >= 8) {
        stepPlannedOptionalVoice(
          aquaState,
          beat.aqua,
          previous?.aqua,
          beat.aquaGain,
          beat.duration,
          time,
          duration,
          singleWeights.branch,
          aquaGainScale,
          CANONIZER_MAX_SKEW_DELTA,
        );
      }
    }

    time += duration;
    previous = beat;
  }

  const main: CanonizerRenderSegment[] = [
    {
      outputStart: 0,
      duration: time,
      sourceOffset: mainOffset,
      gain: mainWeight * mainGainScale,
    },
  ];

  if (options.finishOutSong) {
    if (isSingleMultiVoice) {
      const finalBeat = beats[finalIndex];
      const rawOtherIdx = finalBeat?.other ? finalBeat.other.which : 0;
      const validIndex = (raw: number | null | undefined): number | null =>
        raw !== null && raw !== undefined && raw >= 0 && raw < beats.length
          ? raw
          : null;
      type FinishOutStream = {
        idx: number | null;
        prevBeat: CanonizerBeat | undefined;
        offset: number;
        skew: number;
        segments: CanonizerRenderSegment[];
        weight: number;
        gainScale: number;
        useBeatOtherGain?: boolean;
      };
      const streams: FinishOutStream[] = [
        {
          idx: validIndex(rawOtherIdx),
          prevBeat: previous?.other,
          offset: otherOffset,
          skew: 0,
          segments: other,
          weight: otherWeight,
          gainScale: otherGainScale,
          useBeatOtherGain: true,
        },
        {
          idx: validIndex(
            finalBeat?.gold && clamp01(finalBeat.goldGain, 0) > 0
              ? finalBeat.gold.which
              : null,
          ),
          prevBeat: goldWasActive ? previous?.gold : undefined,
          offset: goldOffset,
          skew: goldSkew,
          segments: gold,
          weight: goldWeight,
          gainScale: goldGainScale,
        },
      ];
      if (singleVoiceCount >= 4) {
        streams.push({
          idx: validIndex(
            finalBeat?.pink && clamp01(finalBeat.pinkGain, 0) > 0
              ? finalBeat.pink.which
              : null,
          ),
          prevBeat: pinkWasActive ? previous?.pink : undefined,
          offset: pinkOffset,
          skew: pinkSkew,
          segments: pink,
          weight: pinkWeight,
          gainScale: pinkGainScale,
        });
      }
      const extraSpecs: Array<{
        minVoices: SingleSongVoiceCount;
        target: CanonizerBeat | undefined;
        rawGain: number | undefined;
        prev: CanonizerBeat | undefined;
        state: OptionalVoiceStepState;
        gainScale: number;
      }> = [
        {
          minVoices: 5,
          target: finalBeat?.violet,
          rawGain: finalBeat?.violetGain,
          prev: previous?.violet,
          state: violetState,
          gainScale: violetGainScale,
        },
        {
          minVoices: 6,
          target: finalBeat?.red,
          rawGain: finalBeat?.redGain,
          prev: previous?.red,
          state: redState,
          gainScale: redGainScale,
        },
        {
          minVoices: 7,
          target: finalBeat?.lime,
          rawGain: finalBeat?.limeGain,
          prev: previous?.lime,
          state: limeState,
          gainScale: limeGainScale,
        },
        {
          minVoices: 8,
          target: finalBeat?.aqua,
          rawGain: finalBeat?.aquaGain,
          prev: previous?.aqua,
          state: aquaState,
          gainScale: aquaGainScale,
        },
      ];
      for (const spec of extraSpecs) {
        if (singleVoiceCount >= spec.minVoices) {
          streams.push({
            idx: validIndex(
              spec.target && clamp01(spec.rawGain, 0) > 0
                ? spec.target.which
                : null,
            ),
            prevBeat: spec.state.wasActive ? spec.prev : undefined,
            offset: spec.state.offset,
            skew: spec.state.skew,
            segments: spec.state.segments,
            weight: singleWeights.branch,
            gainScale: spec.gainScale,
          });
        }
      }

      // Play all active canon branches out to the end of the track.
      while (streams.some((s) => s.idx !== null)) {
        const clockStream = streams.find((s) => s.idx !== null);
        if (!clockStream || clockStream.idx === null) {
          break;
        }
        const clockBeat = beats[clockStream.idx];
        if (!clockBeat) {
          break;
        }
        if (clockStream.prevBeat?.next !== clockBeat) {
          clockStream.offset = clockBeat.start - time;
        }
        const duration = Math.max(
          0,
          clockBeat.start + clockBeat.duration - (time + clockStream.offset),
        );

        for (const stream of streams) {
          if (stream.idx === null) {
            continue;
          }
          const streamBeat = beats[stream.idx];
          if (!streamBeat) {
            stream.idx = null;
            continue;
          }
          if (stream !== clockStream) {
            if (
              stream.prevBeat?.next !== streamBeat ||
              Math.abs(stream.skew) > CANONIZER_MAX_SKEW_DELTA
            ) {
              stream.skew = 0;
              stream.offset = streamBeat.start - time;
            }
            stream.skew += clockBeat.duration - streamBeat.duration;
          }
          stream.segments.push({
            outputStart: time,
            duration,
            sourceOffset: stream.offset,
            gain: stream.useBeatOtherGain
              ? stream.weight * stream.gainScale * clamp01(streamBeat.otherGain)
              : stream.weight * stream.gainScale,
          });
          stream.prevBeat = streamBeat;
          stream.idx = stream.idx + 1 < beats.length ? stream.idx + 1 : null;
        }
        time += duration;
      }
    } else {
      // The other voice alone plays on from the final beat's partner to the end.
      const secondaryBeats =
        !quadMode && isDual && options.otherBeats?.length
          ? options.otherBeats
          : beats;
      let current: CanonizerBeat | undefined = beats[finalIndex];
      const startIndex = current?.other?.which ?? 0;
      for (let index = startIndex; index < secondaryBeats.length; index += 1) {
        const beat = secondaryBeats[index];
        if (current?.other?.next !== beat) {
          otherOffset = beat.start - time;
        }
        const duration = Math.max(
          0,
          beat.start + beat.duration - (time + otherOffset),
        );
        other.push({
          outputStart: time,
          duration,
          sourceOffset: otherOffset,
          gain: otherGain(beat),
        });
        time += duration;
        current = beat;
      }
    }
  }

  const voices: CanonizerRenderVoice[] = [
    { pan: options.mainPan, sourceIndex: 0, segments: main },
    {
      pan: options.otherPan,
      sourceIndex: !quadMode && isDual ? 1 : 0,
      segments: other,
    },
  ];

  if (quadMode) {
    voices.push(
      { pan: options.pinkPan ?? 0, sourceIndex: 1, segments: pink },
      { pan: options.goldPan ?? 0, sourceIndex: 1, segments: gold },
    );
    if (isOctuple) {
      voices.push(
        { pan: options.violetPan ?? 0, sourceIndex: 0, segments: violetState.segments },
        { pan: options.aquaPan ?? 0, sourceIndex: 0, segments: aquaState.segments },
        { pan: options.redPan ?? 0, sourceIndex: 1, segments: redState.segments },
        { pan: options.limePan ?? 0, sourceIndex: 1, segments: limeState.segments },
      );
    }
  } else if (isSingleMultiVoice) {
    voices.push({ pan: options.goldPan ?? 0, sourceIndex: 0, segments: gold });
    if (singleVoiceCount >= 4) {
      voices.push({ pan: options.pinkPan ?? 0, sourceIndex: 0, segments: pink });
    }
    if (singleVoiceCount >= 5) {
      voices.push({
        pan: options.violetPan ?? 0,
        sourceIndex: 0,
        segments: violetState.segments,
      });
    }
    if (singleVoiceCount >= 6) {
      voices.push({
        pan: options.redPan ?? 0,
        sourceIndex: 0,
        segments: redState.segments,
      });
    }
    if (singleVoiceCount >= 7) {
      voices.push({
        pan: options.limePan ?? 0,
        sourceIndex: 0,
        segments: limeState.segments,
      });
    }
    if (singleVoiceCount >= 8) {
      voices.push({
        pan: options.aquaPan ?? 0,
        sourceIndex: 0,
        segments: aquaState.segments,
      });
    }
  }

  return {
    durationSeconds: time,
    voices,
  };
}
