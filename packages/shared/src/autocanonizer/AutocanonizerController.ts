import type {
  QuantumBase,
  Segment,
  TrackAnalysis,
  VisualSubbeats,
} from "../engine/types";
import type { WaveformMeterGridConfig } from "../engine/meterMap";
import type { VisualPreferences } from "../viz/JukeboxViz";
import { normalizeAnalysis } from "../engine/analysis";
import { AutocanonizerViz, type CanonizerBeat } from "./AutocanonizerViz";
import type { AutocanonizerVoiceKey } from "./autocanonizerRenderers";
import {
  backgroundClearTimeout,
  backgroundSetTimeout,
} from "../background/backgroundTimer";
import {
  CANONIZER_MASTER_BLEND,
  CANONIZER_MAX_SKEW_DELTA,
  OCTUPLE_BRANCH_BLEND,
  OCTUPLE_MAIN_BLEND,
  QUAD_BRANCH_BLEND,
  QUAD_MAIN_BLEND,
  QUAD_SYNC_MAX_SKEW_DELTA,
  getSingleSongBlendWeights,
  planCanonizerRender,
  type CanonizerRenderPlan,
} from "./canonizerRenderPlan";
import { computeBeatColors } from "../engine/beatColors";
import {
  alignTrackPairMultiSectionDtw,
  computeCoverBeatDistance,
  extractTrackBeatFeatures,
} from "../engine/coverSync";
import { clampVolume } from "../audio/volume";
import {
  POST_MIX_MAKEUP_GAIN,
  createPostMixNormalizer,
  createSafetyLimiter,
} from "../audio/audioModes";
import { getStereoAnalysisTap } from "../audio/stereoAnalysisTap";

type BeatWithSim = CanonizerBeat & {
  sim?: CanonizerBeat;
  simDistance?: number;
};

export type AutocanonizerMixAlignmentMode = "cover-sync" | "section-fold";
export type AutocanonizerQuadBranchMode = "synced" | "independent";
export type AutocanonizerDualVoiceCount = 2 | 4 | 8;
export type AutocanonizerSingleVoiceCount = 2 | 3 | 4 | 5 | 6 | 7 | 8;
export type AutocanonizerOctupleExtraKey = "violet" | "aqua" | "red" | "lime";
export type AutocanonizerPhraseGridBars = 1 | 2 | 4 | 8;
export type AutocanonizerRoundStepBars = 1 | 2 | 4 | 8;

export type AutocanonizerBarLockOptions = {
  barLockEnabled: boolean;
  phraseMatchEnabled: boolean;
  beatsPerBar?: number;
  phraseBars?: AutocanonizerPhraseGridBars;
  localQualityGateEnabled?: boolean;
  tempoSpreadEnabled?: boolean;
  staggeredRoundEnabled?: boolean;
  roundStepBars?: AutocanonizerRoundStepBars;
};

export type AutocanonizerAlignmentTuning = {
  barLockEnabled: boolean;
  phraseMatchEnabled: boolean;
  beatsPerBar: number;
  phraseBars: AutocanonizerPhraseGridBars;
  localQualityGateEnabled: boolean;
  tempoSpreadEnabled: boolean;
  staggeredRoundEnabled: boolean;
  roundStepBars: AutocanonizerRoundStepBars;
};

const DEFAULT_ALIGNMENT_TUNING: AutocanonizerAlignmentTuning = {
  barLockEnabled: false,
  phraseMatchEnabled: false,
  beatsPerBar: 4,
  phraseBars: 4,
  localQualityGateEnabled: false,
  tempoSpreadEnabled: false,
  staggeredRoundEnabled: false,
  roundStepBars: 4,
};

export type AutocanonizerDualAnalysisOptions = {
  mainDuration?: number | null;
  otherDuration?: number | null;
  otherTempoRatio?: number;
  alignmentMode?: AutocanonizerMixAlignmentMode;
  quadMode?: boolean;
  dualVoiceCount?: AutocanonizerDualVoiceCount;
  quadBranchMode?: AutocanonizerQuadBranchMode;
};

const TIMBRE_WEIGHT = 1;
const PITCH_WEIGHT = 10;
const LOUD_START_WEIGHT = 1;
const LOUD_MAX_WEIGHT = 1;
const DURATION_WEIGHT = 100;
const CONFIDENCE_WEIGHT = 1;
const VOLUME_WINDOW = 20;
const MIN_STREAM_GAIN = 0;
const MAX_STREAM_GAIN = 2;
const SECTION_FOLD_BAR_MISMATCH_PENALTY = 15;

export type AutocanonizerCursorTimes = {
  mainSeconds: number;
  otherSeconds: number;
  pinkSeconds?: number | null;
  goldSeconds?: number | null;
  violetSeconds?: number | null;
  aquaSeconds?: number | null;
  redSeconds?: number | null;
  limeSeconds?: number | null;
};

/**
 * Flags indicating whether each optional Autocanonizer voice (3–8) appears on
 * at least one beat of the current alignment. A `false` entry means the voice
 * never plays anywhere in the track (distinct from a voice that is merely
 * silent on the current beat).
 */
export type AutocanonizerVoicePresence = {
  gold: boolean;
  pink: boolean;
  violet: boolean;
  aqua: boolean;
  red: boolean;
  lime: boolean;
};

export const DEFAULT_AUTOCANONIZER_VOICE_PRESENCE: AutocanonizerVoicePresence = {
  gold: true,
  pink: true,
  violet: true,
  aqua: true,
  red: true,
  lime: true,
};

type OctuplePlayerChannel = {
  key: AutocanonizerOctupleExtraKey;
  lane: "main" | "other";
  singleMinVoices: 5 | 6 | 7 | 8;
  gainNode: GainNode;
  panner: StereoPannerNode | null;
  source: AudioBufferSourceNode | null;
  lastFinishOut: CanonizerBeat | null;
  deltaTime: number;
  skewDelta: number;
  streamPan: number;
  streamGain: number;
  beatGain: number;
};

export type AutocanonizerLiveCursorTimes = {
  mainSeconds: number | null;
  otherSeconds: number | null;
  pinkSeconds?: number | null;
  goldSeconds?: number | null;
  violetSeconds?: number | null;
  aquaSeconds?: number | null;
  redSeconds?: number | null;
  limeSeconds?: number | null;
  inUnison: boolean;
};

/**
 * Lookahead info for a currently silent Autocanonizer voice that is scheduled
 * to enter within the upcoming preview window.
 */
export type AutocanonizerUpcomingVoiceEntry = {
  audioTimeSec: number;
  secondsUntil: number;
};

class AutocanonizerPlayer {
  private readonly context: AudioContext;
  private buffer: AudioBuffer;
  private otherBuffer: AudioBuffer | null = null;
  private readonly mainGain: GainNode;
  private readonly otherGain: GainNode;
  private readonly pinkGain: GainNode;
  private readonly goldGain: GainNode;
  private readonly mainPanner: StereoPannerNode | null;
  private readonly otherPanner: StereoPannerNode | null;
  private readonly pinkPanner: StereoPannerNode | null;
  private readonly goldPanner: StereoPannerNode | null;
  private readonly limiter: DynamicsCompressorNode | null;
  private normalizerCompressor: DynamicsCompressorNode | null = null;
  private normalizerMakeupGain: GainNode | null = null;
  private audioNormalizationEnabled = false;
  private quadMode = false;
  private dualVoiceCount: AutocanonizerDualVoiceCount = 2;
  private singleVoiceCount: AutocanonizerSingleVoiceCount = 2;
  private readonly octupleChannels: OctuplePlayerChannel[];
  private baseVolume = 1;
  private mainStreamPan = 0;
  private otherStreamPan = 0;
  private pinkStreamPan = 0;
  private goldStreamPan = 0;
  private mainStreamGain = 1;
  private otherStreamGain = 1;
  private pinkStreamGain = 1;
  private goldStreamGain = 1;
  private otherBeatGain = 1;
  private pinkBeatGain = 1;
  private goldBeatGain = 1;

  private currentBeat: CanonizerBeat | null = null;
  private lastFinishOutOther: CanonizerBeat | null = null;
  private lastFinishOutGold: CanonizerBeat | null = null;
  private lastFinishOutPink: CanonizerBeat | null = null;
  private mainSource: AudioBufferSourceNode | null = null;
  private otherSource: AudioBufferSourceNode | null = null;
  private pinkSource: AudioBufferSourceNode | null = null;
  private goldSource: AudioBufferSourceNode | null = null;
  private deltaTime = 0;
  private otherDeltaTime = 0;
  private pinkDeltaTime = 0;
  private goldDeltaTime = 0;
  private skewDelta = 0;
  private pinkSkewDelta = 0;
  private goldSkewDelta = 0;
  private readonly maxSkewDelta = CANONIZER_MAX_SKEW_DELTA;

  constructor(
    context: AudioContext,
    buffer: AudioBuffer,
    _masterBlend = CANONIZER_MASTER_BLEND,
  ) {
    this.context = context;
    this.buffer = buffer;
    // Keep mainGain and otherGain first so single-song callers/tests see indices 0 and 1.
    this.mainGain = this.context.createGain();
    this.otherGain = this.context.createGain();
    this.pinkGain = this.context.createGain();
    this.goldGain = this.context.createGain();
    const createPanner = () =>
      typeof this.context.createStereoPanner === "function"
        ? this.context.createStereoPanner()
        : null;
    this.mainPanner = createPanner();
    this.otherPanner = createPanner();
    this.pinkPanner = createPanner();
    this.goldPanner = createPanner();
    this.mainPanner?.connect(this.mainGain);
    this.otherPanner?.connect(this.otherGain);
    this.pinkPanner?.connect(this.pinkGain);
    this.goldPanner?.connect(this.goldGain);
    // Route all four voices through a 0 dBFS safety limiter when supported so
    // equal-power 3/4-voice blends never clip on in-phase peaks.
    this.limiter = createSafetyLimiter(this.context);
    const output: AudioNode = this.limiter ?? this.context.destination;
    if (this.limiter) {
      this.limiter.connect(this.context.destination);
    }
    this.mainGain.connect(output);
    this.otherGain.connect(output);
    this.pinkGain.connect(output);
    this.goldGain.connect(output);
    // Construct octuple channels after indices 0..3 so existing tests keep
    // observing main, other, pink, gold at gains[0..3] and panners[0..3].
    this.octupleChannels = (
      [
        { key: "violet", lane: "main", singleMinVoices: 5 },
        { key: "aqua", lane: "main", singleMinVoices: 8 },
        { key: "red", lane: "other", singleMinVoices: 6 },
        { key: "lime", lane: "other", singleMinVoices: 7 },
      ] as const
    ).map(({ key, lane, singleMinVoices }) => {
      const gainNode = this.context.createGain();
      const panner = createPanner();
      panner?.connect(gainNode);
      gainNode.connect(output);
      return {
        key,
        lane,
        singleMinVoices,
        gainNode,
        panner,
        source: null,
        lastFinishOut: null,
        deltaTime: 0,
        skewDelta: 0,
        streamPan: 0,
        streamGain: 1,
        beatGain: 1,
      };
    });
    // Feed the shared stereo analysis tap (background audio visualizer) from
    // the limiter, or from each voice gain when no limiter is available.
    const analysisTap = getStereoAnalysisTap(this.context);
    if (analysisTap) {
      if (this.limiter) {
        this.limiter.connect(analysisTap.input);
      } else {
        for (const gainNode of [
          this.mainGain,
          this.otherGain,
          this.pinkGain,
          this.goldGain,
          ...this.octupleChannels.map((channel) => channel.gainNode),
        ]) {
          gainNode.connect(analysisTap.input);
        }
      }
    }
    this.applyGains();
    this.applyPans();
  }

  /**
   * Sets the dual-song Autocanonizer voice count (2, 4, or 8) and stops
   * any inactive secondary sources immediately.
   */
  setDualVoiceCount(count: AutocanonizerDualVoiceCount) {
    this.dualVoiceCount = count;
    this.quadMode = count >= 4;
    if (count < 8) {
      for (const channel of this.octupleChannels) {
        if (this.quadMode || this.singleVoiceCount < channel.singleMinVoices) {
          this.stopSource(channel.source);
          channel.source = null;
          channel.skewDelta = 0;
        }
      }
    }
    if (!this.quadMode) {
      if (this.singleVoiceCount < 4) {
        this.stopSource(this.pinkSource);
        this.pinkSource = null;
        this.pinkSkewDelta = 0;
      }
      if (this.singleVoiceCount < 3) {
        this.stopSource(this.goldSource);
        this.goldSource = null;
        this.goldSkewDelta = 0;
      }
    }
    this.applyGains();
  }

  /**
   * Enables or disables 4-voice quad playback, stopping secondary Song 2
   * sources when returning to 2-voice mode.
   */
  setQuadMode(enabled: boolean) {
    this.setDualVoiceCount(enabled ? 4 : 2);
  }

  /**
   * Sets the single-song Autocanonizer voice count (2–8), stopping inactive
   * branch sources when voices are disabled (unless dual quad/octuple owns them).
   */
  setSingleSongVoiceCount(count: AutocanonizerSingleVoiceCount) {
    this.singleVoiceCount = count;
    if (!this.quadMode) {
      if (count < 3) {
        this.stopSource(this.goldSource);
        this.goldSource = null;
        this.goldSkewDelta = 0;
      }
      if (count < 4) {
        this.stopSource(this.pinkSource);
        this.pinkSource = null;
        this.pinkSkewDelta = 0;
      }
      for (const channel of this.octupleChannels) {
        if (count < channel.singleMinVoices) {
          this.stopSource(channel.source);
          channel.source = null;
          channel.skewDelta = 0;
        }
      }
    }
    this.applyGains();
  }

  /**
   * Enables or disables 3-voice single-song trio playback, stopping Gold when
   * returning to 2-voice mode (unless 4-voice quad mode owns Gold).
   */
  setTrioMode(enabled: boolean) {
    this.setSingleSongVoiceCount(enabled ? 3 : 2);
  }

  setBuffer(buffer: AudioBuffer) {
    this.buffer = buffer;
    this.otherBuffer = null;
  }

  /**
   * Assigns distinct main and secondary AudioBuffers for dual-song mix playback.
   */
  setBuffers(mainBuffer: AudioBuffer, otherBuffer: AudioBuffer | null) {
    this.buffer = mainBuffer;
    this.otherBuffer = otherBuffer;
  }

  /**
   * Returns the main and optional secondary AudioBuffers currently assigned to the player.
   */
  getBuffers(): { mainBuffer: AudioBuffer; otherBuffer: AudioBuffer | null } {
    return {
      mainBuffer: this.buffer,
      otherBuffer: this.otherBuffer,
    };
  }

  setVolume(volume: number) {
    this.baseVolume = clampVolume(volume, this.baseVolume);
    this.applyGains();
  }

  /**
   * Toggles live broadcast-style dynamics normalization (matching multi-track
   * Jukebox post-mix leveling) ahead of the safety limiter without interrupting playback.
   */
  setAudioNormalization(enabled: boolean) {
    const next = Boolean(enabled);
    if (next === this.audioNormalizationEnabled) {
      return;
    }
    this.audioNormalizationEnabled = next;
    const voiceGains: GainNode[] = [
      this.mainGain,
      this.otherGain,
      this.pinkGain,
      this.goldGain,
      ...this.octupleChannels.map((channel) => channel.gainNode),
    ];
    for (const gainNode of voiceGains) {
      try {
        gainNode.disconnect();
      } catch {
        // no-op
      }
    }
    if (this.normalizerCompressor) {
      try {
        this.normalizerCompressor.disconnect();
      } catch {
        // no-op
      }
    }
    if (this.normalizerMakeupGain) {
      try {
        this.normalizerMakeupGain.disconnect();
      } catch {
        // no-op
      }
    }

    const finalOut: AudioNode = this.limiter ?? this.context.destination;
    let target: AudioNode = finalOut;
    if (next) {
      this.normalizerCompressor ??= createPostMixNormalizer(this.context);
      if (this.normalizerCompressor && !this.normalizerMakeupGain) {
        this.normalizerMakeupGain = this.context.createGain();
        this.normalizerMakeupGain.gain.value = POST_MIX_MAKEUP_GAIN;
      }
      if (this.normalizerCompressor && this.normalizerMakeupGain) {
        this.normalizerCompressor.connect(this.normalizerMakeupGain);
        this.normalizerMakeupGain.connect(finalOut);
        target = this.normalizerCompressor;
      }
    }

    for (const gainNode of voiceGains) {
      gainNode.connect(target);
    }
    // Restore per-voice analysis tap connections when there is no shared limiter node.
    if (!this.limiter) {
      const analysisTap = getStereoAnalysisTap(this.context);
      if (analysisTap) {
        for (const gainNode of voiceGains) {
          gainNode.connect(analysisTap.input);
        }
      }
    }
  }

  setStreamPans(main: number, other: number) {
    this.mainStreamPan = clampPan(main);
    this.otherStreamPan = clampPan(other);
    this.applyPans();
  }

  /**
   * Sets L/R stereo pans (-1 to 1) for Song 2's Pink and Gold voices in quad mode.
   */
  setQuadStreamPans(pink: number, gold: number) {
    this.pinkStreamPan = clampPan(pink);
    this.goldStreamPan = clampPan(gold);
    this.applyPans();
  }

  /**
   * Sets per-stream linear volume trim multipliers (0–2) for the main and
   * secondary autocanonizer voices independently of master volume.
   */
  setStreamGains(main: number, other: number) {
    this.mainStreamGain = clampStreamGain(main, this.mainStreamGain);
    this.otherStreamGain = clampStreamGain(other, this.otherStreamGain);
    this.applyGains();
  }

  /**
   * Sets per-stream linear volume trim multipliers (0–2) for Song 2's Pink and
   * Gold voices in quad mode.
   */
  setQuadStreamGains(pink: number, gold: number) {
    this.pinkStreamGain = clampStreamGain(pink, this.pinkStreamGain);
    this.goldStreamGain = clampStreamGain(gold, this.goldStreamGain);
    this.applyGains();
  }

  /**
   * Sets L/R stereo pans (-1 to 1) for the 4 extra voices (Violet, Aqua, Red,
   * Lime) in 8-voice octuple mode.
   */
  setOctupleStreamPans(
    violet: number,
    aqua: number,
    red: number,
    lime: number,
  ) {
    const pans = [violet, aqua, red, lime];
    this.octupleChannels.forEach((channel, idx) => {
      channel.streamPan = clampPan(pans[idx] ?? 0);
    });
    this.applyPans();
  }

  /**
   * Sets per-stream linear volume trim multipliers (0–2) for the 4 extra voices
   * (Violet, Aqua, Red, Lime) in 8-voice octuple mode.
   */
  setOctupleStreamGains(
    violet: number,
    aqua: number,
    red: number,
    lime: number,
  ) {
    const gains = [violet, aqua, red, lime];
    this.octupleChannels.forEach((channel, idx) => {
      channel.streamGain = clampStreamGain(gains[idx] ?? 1, channel.streamGain);
    });
    this.applyGains();
  }

  reset() {
    this.stop();
    this.currentBeat = null;
    this.lastFinishOutOther = null;
    this.lastFinishOutGold = null;
    this.lastFinishOutPink = null;
    this.deltaTime = 0;
    this.otherDeltaTime = 0;
    this.pinkDeltaTime = 0;
    this.goldDeltaTime = 0;
    this.skewDelta = 0;
    this.pinkSkewDelta = 0;
    this.goldSkewDelta = 0;
    for (const channel of this.octupleChannels) {
      channel.lastFinishOut = null;
      channel.deltaTime = 0;
      channel.skewDelta = 0;
    }
  }

  private stopSource(source: AudioBufferSourceNode | null) {
    if (!source) {
      return;
    }
    try {
      source.stop(0);
    } catch {
      // no-op
    }
    source.disconnect();
  }

  stop() {
    this.lastFinishOutOther = null;
    this.lastFinishOutGold = null;
    this.lastFinishOutPink = null;
    this.stopSource(this.mainSource);
    this.mainSource = null;
    this.stopSource(this.otherSource);
    this.otherSource = null;
    this.stopSource(this.pinkSource);
    this.pinkSource = null;
    this.stopSource(this.goldSource);
    this.goldSource = null;
    for (const channel of this.octupleChannels) {
      channel.lastFinishOut = null;
      this.stopSource(channel.source);
      channel.source = null;
    }
  }

  stopMain(
    keepGold = false,
    keepPink = false,
    keepExtraKeys?: ReadonlySet<AutocanonizerOctupleExtraKey>,
  ) {
    this.stopSource(this.mainSource);
    this.mainSource = null;
    if (!keepPink) {
      this.stopSource(this.pinkSource);
      this.pinkSource = null;
    }
    if (!keepGold) {
      this.stopSource(this.goldSource);
      this.goldSource = null;
    }
    for (const channel of this.octupleChannels) {
      if (keepExtraKeys?.has(channel.key)) {
        continue;
      }
      this.stopSource(channel.source);
      channel.source = null;
    }
  }

  /**
   * Computes continuous AudioContext-anchored playback times (seconds) for the
   * Blue (main), Green (canon/other), Gold, Pink, and optional solo voices 5–8.
   */
  getLiveCursorTimes(secondaryOnly: boolean): AutocanonizerLiveCursorTimes {
    if (!this.currentBeat) {
      return { mainSeconds: null, otherSeconds: null, inUnison: false };
    }
    const now = this.context.currentTime;
    const clampTime = (val: number, maxDur: number) =>
      Math.max(0, Number.isFinite(maxDur) && maxDur > 0 ? Math.min(maxDur, val) : val);
    const otherBuf = this.quadMode
      ? this.buffer
      : (this.otherBuffer ?? this.buffer);
    const mainSeconds =
      !secondaryOnly && this.mainSource
        ? clampTime(now - this.deltaTime, this.buffer.duration)
        : null;
    const otherSeconds =
      this.otherSource && this.otherBeatGain > 0
        ? clampTime(now - this.otherDeltaTime, otherBuf.duration)
        : null;
    const inUnison =
      !secondaryOnly &&
      this.currentBeat.other === this.currentBeat &&
      otherSeconds !== null;
    if (!this.quadMode && this.singleVoiceCount >= 3) {
      const goldSeconds =
        this.goldSource && this.goldBeatGain > 0
          ? clampTime(now - this.goldDeltaTime, this.buffer.duration)
          : null;
      if (this.singleVoiceCount >= 4) {
        const pinkSeconds =
          this.pinkSource && this.pinkBeatGain > 0
            ? clampTime(now - this.pinkDeltaTime, this.buffer.duration)
            : null;
        const result: AutocanonizerLiveCursorTimes = {
          mainSeconds,
          otherSeconds,
          goldSeconds,
          pinkSeconds,
          inUnison,
        };
        if (this.singleVoiceCount >= 5) {
          for (const channel of this.octupleChannels) {
            if (this.singleVoiceCount < channel.singleMinVoices) {
              continue;
            }
            const sec =
              channel.source && channel.beatGain > 0
                ? clampTime(now - channel.deltaTime, this.buffer.duration)
                : null;
            if (channel.key === "violet") {
              result.violetSeconds = sec;
            } else if (channel.key === "red") {
              result.redSeconds = sec;
            } else if (channel.key === "lime") {
              result.limeSeconds = sec;
            } else if (channel.key === "aqua") {
              result.aquaSeconds = sec;
            }
          }
        }
        return result;
      }
      return { mainSeconds, otherSeconds, goldSeconds, inUnison };
    }
    return { mainSeconds, otherSeconds, inUnison };
  }

  /**
   * Computes continuous AudioContext-anchored playback times (seconds) for every
   * active voice key (`main`, `other`, `gold`, `pink`, `violet`, `aqua`, `red`,
   * `lime`) across both single-song (2–8) and dual-song (2/4/8) modes.
   */
  getAllLiveVoiceTimes(
    secondaryOnly: boolean,
  ): Partial<Record<AutocanonizerVoiceKey, number | null>> {
    if (!this.currentBeat) {
      return {};
    }
    const now = this.context.currentTime;
    const clampTime = (val: number, maxDur: number) =>
      Math.max(
        0,
        Number.isFinite(maxDur) && maxDur > 0 ? Math.min(maxDur, val) : val,
      );
    const otherBuf = this.quadMode
      ? this.buffer
      : (this.otherBuffer ?? this.buffer);
    const song2Buf = this.otherBuffer ?? this.buffer;

    const times: Partial<Record<AutocanonizerVoiceKey, number | null>> = {
      main:
        !secondaryOnly && this.mainSource
          ? clampTime(now - this.deltaTime, this.buffer.duration)
          : null,
      other:
        this.otherSource && this.otherBeatGain > 0
          ? clampTime(now - this.otherDeltaTime, otherBuf.duration)
          : null,
    };

    if (this.quadMode) {
      times.pink =
        this.pinkSource && this.pinkBeatGain > 0
          ? clampTime(now - this.pinkDeltaTime, song2Buf.duration)
          : null;
      times.gold =
        this.goldSource && this.goldBeatGain > 0
          ? clampTime(now - this.goldDeltaTime, song2Buf.duration)
          : null;
      if (this.dualVoiceCount === 8) {
        for (const channel of this.octupleChannels) {
          const buf = channel.lane === "main" ? this.buffer : song2Buf;
          times[channel.key] =
            channel.source && channel.beatGain > 0
              ? clampTime(now - channel.deltaTime, buf.duration)
              : null;
        }
      }
    } else {
      if (this.singleVoiceCount >= 3) {
        times.gold =
          this.goldSource && this.goldBeatGain > 0
            ? clampTime(now - this.goldDeltaTime, this.buffer.duration)
            : null;
      }
      if (this.singleVoiceCount >= 4) {
        times.pink =
          this.pinkSource && this.pinkBeatGain > 0
            ? clampTime(now - this.pinkDeltaTime, this.buffer.duration)
            : null;
      }
      if (this.singleVoiceCount >= 5) {
        for (const channel of this.octupleChannels) {
          if (this.singleVoiceCount < channel.singleMinVoices) {
            continue;
          }
          times[channel.key] =
            channel.source && channel.beatGain > 0
              ? clampTime(now - channel.deltaTime, this.buffer.duration)
              : null;
        }
      }
    }
    return times;
  }

  playBeat(beat: CanonizerBeat) {
    if (this.context.state === "suspended") {
      void this.context.resume();
    }
    this.lastFinishOutOther = null;
    this.lastFinishOutGold = null;
    this.lastFinishOutPink = null;
    for (const channel of this.octupleChannels) {
      channel.lastFinishOut = null;
    }
    if (this.currentBeat?.next !== beat) {
      if (this.mainSource) {
        this.mainSource.stop();
      }
      const duration = this.buffer.duration - beat.start;
      this.mainSource = this.playBuffer(
        this.buffer,
        beat.start,
        duration,
        this.mainPanner ?? this.mainGain,
      );
      this.deltaTime = this.context.currentTime - beat.start;
    }

    const now = this.context.currentTime - this.deltaTime;
    const delta = now - beat.start;
    const clampedOtherGain = Math.max(0, Math.min(1, beat.otherGain));

    this.otherBeatGain = clampedOtherGain;
    this.applyOtherGain();
    // In quad mode, Green (other) is Song 1's own canon branch; otherwise it plays Song 2.
    const otherBuf = this.quadMode
      ? this.buffer
      : (this.otherBuffer ?? this.buffer);
    if (clampedOtherGain === 0) {
      // Stop silent voice during unmatched solo sections so its last beat does not repeat.
      this.stopSource(this.otherSource);
      this.otherSource = null;
      this.skewDelta = 0;
    } else if (
      !this.otherSource ||
      this.currentBeat?.otherGain === 0 ||
      this.currentBeat?.other.next !== beat.other ||
      Math.abs(this.skewDelta) > this.maxSkewDelta
    ) {
      this.skewDelta = 0;
      if (this.otherSource) {
        this.otherSource.stop();
      }
      const duration = otherBuf.duration - beat.other.start;
      this.otherSource = this.playBuffer(
        otherBuf,
        beat.other.start,
        duration,
        this.otherPanner ?? this.otherGain,
      );
      this.otherDeltaTime = this.context.currentTime - beat.other.start;
    }
    if (clampedOtherGain > 0) {
      this.skewDelta += beat.duration - beat.other.duration;
    }

    if (this.quadMode && beat.pink && beat.gold) {
      const song2Buf = this.otherBuffer ?? this.buffer;
      this.stepPinkVoice(
        beat,
        song2Buf,
        beat.pinkGain ?? 1,
        QUAD_SYNC_MAX_SKEW_DELTA,
      );
      this.stepGoldVoice(beat, song2Buf, beat.goldGain ?? 1);
      if (this.dualVoiceCount === 8) {
        for (const channel of this.octupleChannels) {
          this.stepOctupleChannel(
            channel,
            beat,
            channel.lane === "main" ? this.buffer : song2Buf,
          );
        }
      }
    } else if (!this.quadMode && this.singleVoiceCount >= 3) {
      this.stepGoldVoice(beat, this.buffer, beat.goldGain ?? 0);
      if (this.singleVoiceCount >= 4) {
        this.stepPinkVoice(
          beat,
          this.buffer,
          beat.pinkGain ?? 0,
          this.maxSkewDelta,
        );
      }
      if (this.singleVoiceCount >= 5) {
        for (const channel of this.octupleChannels) {
          if (this.singleVoiceCount >= channel.singleMinVoices) {
            this.stepOctupleChannel(channel, beat, this.buffer);
          }
        }
      }
    }

    this.currentBeat = beat;
    return beat.duration - delta;
  }

  private stepPinkVoice(
    beat: CanonizerBeat,
    pinkBuf: AudioBuffer,
    rawPinkGain: number,
    maxSkew: number,
  ) {
    if (!beat.pink) {
      this.pinkBeatGain = 0;
      this.applyPinkGain();
      this.stopSource(this.pinkSource);
      this.pinkSource = null;
      this.pinkSkewDelta = 0;
      return;
    }
    this.pinkBeatGain = Math.max(0, Math.min(1, rawPinkGain));
    this.applyPinkGain();
    if (this.pinkBeatGain === 0) {
      this.stopSource(this.pinkSource);
      this.pinkSource = null;
      this.pinkSkewDelta = 0;
      return;
    }
    if (
      !this.pinkSource ||
      (this.currentBeat?.pinkGain ?? 0) === 0 ||
      this.currentBeat?.pink?.next !== beat.pink ||
      Math.abs(this.pinkSkewDelta) > maxSkew
    ) {
      this.pinkSkewDelta = 0;
      if (this.pinkSource) {
        this.pinkSource.stop();
      }
      const pinkDur = pinkBuf.duration - beat.pink.start;
      this.pinkSource = this.playBuffer(
        pinkBuf,
        beat.pink.start,
        pinkDur,
        this.pinkPanner ?? this.pinkGain,
      );
      this.pinkDeltaTime = this.context.currentTime - beat.pink.start;
    }
    this.pinkSkewDelta += beat.duration - beat.pink.duration;
  }

  private stepGoldVoice(
    beat: CanonizerBeat,
    goldBuf: AudioBuffer,
    rawGoldGain: number,
  ) {
    if (!beat.gold) {
      this.goldBeatGain = 0;
      this.applyGoldGain();
      this.stopSource(this.goldSource);
      this.goldSource = null;
      this.goldSkewDelta = 0;
      return;
    }
    this.goldBeatGain = Math.max(0, Math.min(1, rawGoldGain));
    this.applyGoldGain();
    if (this.goldBeatGain === 0) {
      this.stopSource(this.goldSource);
      this.goldSource = null;
      this.goldSkewDelta = 0;
      return;
    }
    if (
      !this.goldSource ||
      (this.currentBeat?.goldGain ?? 0) === 0 ||
      this.currentBeat?.gold?.next !== beat.gold ||
      Math.abs(this.goldSkewDelta) > this.maxSkewDelta
    ) {
      this.goldSkewDelta = 0;
      if (this.goldSource) {
        this.goldSource.stop();
      }
      const goldDur = goldBuf.duration - beat.gold.start;
      this.goldSource = this.playBuffer(
        goldBuf,
        beat.gold.start,
        goldDur,
        this.goldPanner ?? this.goldGain,
      );
      this.goldDeltaTime = this.context.currentTime - beat.gold.start;
    }
    this.goldSkewDelta += beat.duration - beat.gold.duration;
  }

  /**
   * Advances one octuple extra voice (`violet`, `aqua`, `red`, or `lime`),
   * stopping its source when muted and resyncing across discontinuities.
   */
  private stepOctupleChannel(
    channel: OctuplePlayerChannel,
    beat: CanonizerBeat,
    buf: AudioBuffer,
  ) {
    const target = beat[channel.key];
    const rawGain =
      channel.key === "violet"
        ? beat.violetGain
        : channel.key === "aqua"
          ? beat.aquaGain
          : channel.key === "red"
            ? beat.redGain
            : beat.limeGain;
    if (!target) {
      channel.beatGain = 0;
      this.applyOctupleChannelGain(channel);
      this.stopSource(channel.source);
      channel.source = null;
      channel.skewDelta = 0;
      return;
    }
    channel.beatGain = Math.max(0, Math.min(1, rawGain ?? 0));
    this.applyOctupleChannelGain(channel);
    if (channel.beatGain === 0) {
      this.stopSource(channel.source);
      channel.source = null;
      channel.skewDelta = 0;
      return;
    }
    const prevTarget = this.currentBeat?.[channel.key];
    const prevGain =
      channel.key === "violet"
        ? (this.currentBeat?.violetGain ?? 0)
        : channel.key === "aqua"
          ? (this.currentBeat?.aquaGain ?? 0)
          : channel.key === "red"
            ? (this.currentBeat?.redGain ?? 0)
            : (this.currentBeat?.limeGain ?? 0);
    if (
      !channel.source ||
      prevGain === 0 ||
      prevTarget?.next !== target ||
      Math.abs(channel.skewDelta) > this.maxSkewDelta
    ) {
      channel.skewDelta = 0;
      if (channel.source) {
        channel.source.stop();
      }
      const dur = buf.duration - target.start;
      channel.source = this.playBuffer(
        buf,
        target.start,
        dur,
        channel.panner ?? channel.gainNode,
      );
      channel.deltaTime = this.context.currentTime - target.start;
    }
    channel.skewDelta += beat.duration - target.duration;
  }

  playOtherOnly(beat: CanonizerBeat) {
    if (this.context.state === "suspended") {
      void this.context.resume();
    }
    const clampedOtherGain = Math.max(0, Math.min(1, beat.otherGain));
    this.otherBeatGain = clampedOtherGain;
    this.applyOtherGain();
    const otherBuf = this.quadMode
      ? this.buffer
      : (this.otherBuffer ?? this.buffer);
    if (this.currentBeat?.other.next !== beat) {
      if (this.otherSource) {
        this.otherSource.stop();
      }
      const duration = otherBuf.duration - beat.start;
      this.otherSource = this.playBuffer(
        otherBuf,
        beat.start,
        duration,
        this.otherPanner ?? this.otherGain,
      );
      this.otherDeltaTime = this.context.currentTime - beat.start;
    }
    const now = this.context.currentTime - this.otherDeltaTime;
    const delta = now - beat.start;
    this.currentBeat = beat;
    return beat.duration - delta;
  }

  /**
   * Advances active canon branches (Green, Gold, Pink, and optional solo voices
   * 5–8) during single-song finish-out until all active streams reach the end.
   */
  playFinishOutBeat(
    otherBeat: CanonizerBeat | null,
    goldBeat: CanonizerBeat | null,
    pinkBeat: CanonizerBeat | null = null,
    extraBeats?: Partial<Record<AutocanonizerOctupleExtraKey, CanonizerBeat | null>>,
  ): number {
    if (this.context.state === "suspended") {
      void this.context.resume();
    }
    const soloExtraChannels: OctuplePlayerChannel[] = [
      this.octupleChannels[0], // violet (5)
      this.octupleChannels[2], // red (6)
      this.octupleChannels[3], // lime (7)
      this.octupleChannels[1], // aqua (8)
    ];
    let firstExtraBeat: CanonizerBeat | null = null;
    for (const channel of soloExtraChannels) {
      const candidate = extraBeats?.[channel.key] ?? null;
      if (candidate) {
        firstExtraBeat = candidate;
        break;
      }
    }
    const clockBeat = otherBeat ?? goldBeat ?? pinkBeat ?? firstExtraBeat;
    if (otherBeat) {
      this.otherBeatGain = Math.max(0, Math.min(1, otherBeat.otherGain));
      this.applyOtherGain();
      if (!this.otherSource || this.lastFinishOutOther?.next !== otherBeat) {
        if (this.otherSource) {
          this.otherSource.stop();
        }
        const duration = this.buffer.duration - otherBeat.start;
        this.otherSource = this.playBuffer(
          this.buffer,
          otherBeat.start,
          duration,
          this.otherPanner ?? this.otherGain,
        );
        this.otherDeltaTime = this.context.currentTime - otherBeat.start;
      }
    } else {
      this.stopSource(this.otherSource);
      this.otherSource = null;
      this.otherBeatGain = 0;
      this.applyOtherGain();
    }

    if (goldBeat) {
      this.goldBeatGain = 1;
      this.applyGoldGain();
      const isClock = !otherBeat;
      const needsResync = isClock
        ? !this.goldSource || this.lastFinishOutGold?.next !== goldBeat
        : !this.goldSource ||
          this.lastFinishOutGold?.next !== goldBeat ||
          Math.abs(this.goldSkewDelta) > this.maxSkewDelta;
      if (needsResync) {
        this.goldSkewDelta = 0;
        if (this.goldSource) {
          this.goldSource.stop();
        }
        const goldDur = this.buffer.duration - goldBeat.start;
        this.goldSource = this.playBuffer(
          this.buffer,
          goldBeat.start,
          goldDur,
          this.goldPanner ?? this.goldGain,
        );
        this.goldDeltaTime = this.context.currentTime - goldBeat.start;
      }
      if (!isClock && clockBeat) {
        this.goldSkewDelta += clockBeat.duration - goldBeat.duration;
      }
    } else {
      this.stopSource(this.goldSource);
      this.goldSource = null;
      this.goldBeatGain = 0;
      this.goldSkewDelta = 0;
      this.applyGoldGain();
    }

    if (pinkBeat) {
      this.pinkBeatGain = 1;
      this.applyPinkGain();
      const isClock = !otherBeat && !goldBeat;
      const needsResync = isClock
        ? !this.pinkSource || this.lastFinishOutPink?.next !== pinkBeat
        : !this.pinkSource ||
          this.lastFinishOutPink?.next !== pinkBeat ||
          Math.abs(this.pinkSkewDelta) > this.maxSkewDelta;
      if (needsResync) {
        this.pinkSkewDelta = 0;
        if (this.pinkSource) {
          this.pinkSource.stop();
        }
        const pinkDur = this.buffer.duration - pinkBeat.start;
        this.pinkSource = this.playBuffer(
          this.buffer,
          pinkBeat.start,
          pinkDur,
          this.pinkPanner ?? this.pinkGain,
        );
        this.pinkDeltaTime = this.context.currentTime - pinkBeat.start;
      }
      if (!isClock && clockBeat) {
        this.pinkSkewDelta += clockBeat.duration - pinkBeat.duration;
      }
    } else {
      this.stopSource(this.pinkSource);
      this.pinkSource = null;
      this.pinkBeatGain = 0;
      this.pinkSkewDelta = 0;
      this.applyPinkGain();
    }

    let priorActive = Boolean(otherBeat || goldBeat || pinkBeat);
    let clockChannel: OctuplePlayerChannel | null = null;
    for (const channel of soloExtraChannels) {
      const chBeat = extraBeats?.[channel.key] ?? null;
      if (chBeat) {
        channel.beatGain = 1;
        this.applyOctupleChannelGain(channel);
        const isClock = !priorActive;
        if (isClock) {
          clockChannel = channel;
        }
        const needsResync = isClock
          ? !channel.source || channel.lastFinishOut?.next !== chBeat
          : !channel.source ||
            channel.lastFinishOut?.next !== chBeat ||
            Math.abs(channel.skewDelta) > this.maxSkewDelta;
        if (needsResync) {
          channel.skewDelta = 0;
          if (channel.source) {
            channel.source.stop();
          }
          const dur = this.buffer.duration - chBeat.start;
          channel.source = this.playBuffer(
            this.buffer,
            chBeat.start,
            dur,
            channel.panner ?? channel.gainNode,
          );
          channel.deltaTime = this.context.currentTime - chBeat.start;
        }
        if (!isClock && clockBeat) {
          channel.skewDelta += clockBeat.duration - chBeat.duration;
        }
        priorActive = true;
      } else {
        this.stopSource(channel.source);
        channel.source = null;
        channel.beatGain = 0;
        channel.skewDelta = 0;
        this.applyOctupleChannelGain(channel);
      }
      channel.lastFinishOut = chBeat;
    }

    this.lastFinishOutOther = otherBeat;
    this.lastFinishOutGold = goldBeat;
    this.lastFinishOutPink = pinkBeat;

    if (otherBeat) {
      const now = this.context.currentTime - this.otherDeltaTime;
      const delta = now - otherBeat.start;
      return otherBeat.duration - delta;
    }
    if (goldBeat) {
      const now = this.context.currentTime - this.goldDeltaTime;
      const delta = now - goldBeat.start;
      return goldBeat.duration - delta;
    }
    if (pinkBeat) {
      const now = this.context.currentTime - this.pinkDeltaTime;
      const delta = now - pinkBeat.start;
      return pinkBeat.duration - delta;
    }
    if (clockChannel && firstExtraBeat) {
      const now = this.context.currentTime - clockChannel.deltaTime;
      const delta = now - firstExtraBeat.start;
      return firstExtraBeat.duration - delta;
    }
    return 0;
  }

  private playBuffer(
    buffer: AudioBuffer,
    start: number,
    duration: number,
    destination: AudioNode,
  ) {
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(destination);
    source.start(0, start, Math.max(0, duration));
    return source;
  }

  private applyGains() {
    const isOctuple = this.dualVoiceCount === 8;
    const mainWeight = isOctuple
      ? OCTUPLE_MAIN_BLEND
      : this.quadMode
        ? QUAD_MAIN_BLEND
        : getSingleSongBlendWeights(this.singleVoiceCount).main;
    this.mainGain.gain.value =
      this.baseVolume * mainWeight * this.mainStreamGain;
    this.applyOtherGain();
    this.applyPinkGain();
    this.applyGoldGain();
    for (const channel of this.octupleChannels) {
      this.applyOctupleChannelGain(channel);
    }
  }

  private applyOtherGain() {
    const otherWeight =
      this.dualVoiceCount === 8
        ? OCTUPLE_BRANCH_BLEND
        : this.quadMode
          ? QUAD_BRANCH_BLEND
          : getSingleSongBlendWeights(this.singleVoiceCount).branch;
    this.otherGain.gain.value =
      this.baseVolume * otherWeight * this.otherStreamGain * this.otherBeatGain;
  }

  private applyPinkGain() {
    const pinkWeight =
      this.dualVoiceCount === 8
        ? OCTUPLE_MAIN_BLEND
        : this.quadMode
          ? QUAD_MAIN_BLEND
          : this.singleVoiceCount >= 4
            ? getSingleSongBlendWeights(this.singleVoiceCount).branch
            : 0;
    this.pinkGain.gain.value =
      pinkWeight > 0
        ? this.baseVolume * pinkWeight * this.pinkStreamGain * this.pinkBeatGain
        : 0;
  }

  private applyGoldGain() {
    const goldWeight =
      this.dualVoiceCount === 8
        ? OCTUPLE_BRANCH_BLEND
        : this.quadMode
          ? QUAD_BRANCH_BLEND
          : this.singleVoiceCount >= 3
            ? getSingleSongBlendWeights(this.singleVoiceCount).branch
            : 0;
    this.goldGain.gain.value =
      goldWeight > 0
        ? this.baseVolume * goldWeight * this.goldStreamGain * this.goldBeatGain
        : 0;
  }

  private applyOctupleChannelGain(channel: OctuplePlayerChannel) {
    const weight =
      this.dualVoiceCount === 8
        ? OCTUPLE_BRANCH_BLEND
        : !this.quadMode && this.singleVoiceCount >= channel.singleMinVoices
          ? getSingleSongBlendWeights(this.singleVoiceCount).branch
          : 0;
    channel.gainNode.gain.value =
      weight > 0
        ? this.baseVolume * weight * channel.streamGain * channel.beatGain
        : 0;
  }

  private applyPans() {
    if (this.mainPanner) {
      this.mainPanner.pan.value = this.mainStreamPan;
    }
    if (this.otherPanner) {
      this.otherPanner.pan.value = this.otherStreamPan;
    }
    if (this.pinkPanner) {
      this.pinkPanner.pan.value = this.pinkStreamPan;
    }
    if (this.goldPanner) {
      this.goldPanner.pan.value = this.goldStreamPan;
    }
    for (const channel of this.octupleChannels) {
      if (channel.panner) {
        channel.panner.pan.value = channel.streamPan;
      }
    }
  }
}

export class AutocanonizerController {
  private readonly viz: AutocanonizerViz;
  private beats: BeatWithSim[] = [];
  private otherBeats: BeatWithSim[] = [];
  private mainSections: Array<{ start: number; duration: number }> = [];
  private otherSections: Array<{ start: number; duration: number }> = [];
  private mainVisualSubbeats?: VisualSubbeats;
  private otherVisualSubbeats?: VisualSubbeats;
  private mainDuration = 0;
  private otherDuration = 0;
  private dualAlignmentMode: AutocanonizerMixAlignmentMode = "cover-sync";
  private quadMode = false;
  private dualVoiceCount: AutocanonizerDualVoiceCount = 2;
  private quadBranchMode: AutocanonizerQuadBranchMode = "synced";
  private singleVoiceCount: AutocanonizerSingleVoiceCount = 2;
  private barLockEnabled = false;
  private phraseMatchEnabled = false;
  private barLockBeatsPerBar = 4;
  private phraseMatchBars: AutocanonizerPhraseGridBars = 4;
  private localQualityGateEnabled = false;
  private tempoSpreadEnabled = false;
  private staggeredRoundEnabled = false;
  private roundStepBars: AutocanonizerRoundStepBars = 4;
  private mainDistMatrix: Float64Array | null = null;
  private player: AutocanonizerPlayer | null = null;
  private running = false;
  private timerId: number | null = null;
  private secondaryOnly = false;
  private secondaryIndex = 0;
  private tertiaryIndex: number | null = null;
  private quaternaryIndex: number | null = null;
  private extraFinishOutIndices: Record<AutocanonizerOctupleExtraKey, number | null> = {
    violet: null,
    red: null,
    lime: null,
    aqua: null,
  };
  private finishOutSong = false;
  private currentIndex = 0;
  private mainStreamPan = 0;
  private otherStreamPan = 0;
  private pinkStreamPan = 0;
  private goldStreamPan = 0;
  private violetStreamPan = 0;
  private aquaStreamPan = 0;
  private redStreamPan = 0;
  private limeStreamPan = 0;
  private mainStreamGain = 1;
  private otherStreamGain = 1;
  private pinkStreamGain = 1;
  private goldStreamGain = 1;
  private violetStreamGain = 1;
  private aquaStreamGain = 1;
  private redStreamGain = 1;
  private limeStreamGain = 1;
  private volume = 1;
  private audioNormalizationEnabled = false;
  private onBeat:
    | ((
        index: number,
        beat: CanonizerBeat,
        cursorTimes: AutocanonizerCursorTimes,
      ) => void)
    | null = null;
  private onVoicePresenceChange:
    | ((presence: AutocanonizerVoicePresence) => void)
    | null = null;
  private voicePresence: AutocanonizerVoicePresence = {
    ...DEFAULT_AUTOCANONIZER_VOICE_PRESENCE,
  };
  private onEnded: (() => void) | null = null;
  private onSelect: ((index: number) => void) | null = null;

  constructor(container: HTMLElement) {
    this.viz = new AutocanonizerViz(container);
    this.viz.setOnSelect((index) => {
      this.onSelect?.(index);
      this.selectIndex(index, true);
    });
    this.viz.setLiveTimeProvider?.(() => this.getAllLiveVoiceTimes());
    this.syncVizMixState();
  }

  /**
   * Pushes the current per-voice stereo pan and gain trims into the
   * visualization layer so spatial styles (such as Stereo Soundstage) update live.
   */
  private syncVizMixState(): void {
    this.viz.setVoiceMixState?.(
      {
        main: this.mainStreamPan,
        other: this.otherStreamPan,
        pink: this.pinkStreamPan,
        gold: this.goldStreamPan,
        violet: this.violetStreamPan,
        aqua: this.aquaStreamPan,
        red: this.redStreamPan,
        lime: this.limeStreamPan,
      },
      {
        main: this.mainStreamGain,
        other: this.otherStreamGain,
        pink: this.pinkStreamGain,
        gold: this.goldStreamGain,
        violet: this.violetStreamGain,
        aqua: this.aquaStreamGain,
        red: this.redStreamGain,
        lime: this.limeStreamGain,
      },
    );
  }

  setVisible(visible: boolean) {
    this.viz.setVisible(visible);
  }

  resizeNow() {
    this.viz.resizeNow();
  }

  /**
   * Returns the total number of available Autocanonizer visualization styles.
   */
  getVizCount(): number {
    return this.viz.getVizCount?.() ?? 1;
  }

  /**
   * Returns the currently selected Autocanonizer visualization style index.
   */
  getActiveVizIndex(): number {
    return this.viz.getActiveVizIndex?.() ?? 0;
  }

  /**
   * Switches the active Autocanonizer visualization style.
   */
  setActiveVizIndex(index: number): void {
    this.viz.setActiveVizIndex?.(index);
  }

  /**
   * Locks or unlocks 2D wheel zoom and drag panning on the Autocanonizer canvas.
   */
  setLock2DViewport(locked: boolean): void {
    this.viz.setLock2DViewport?.(locked);
  }

  /**
   * Forwards shared visual preferences (`lock2DViewport`, `visualDensity`, `subBeatSnap`)
   * to the Autocanonizer visualization.
   */
  setVisualPreferences(prefs: Partial<VisualPreferences>): void {
    this.viz.setVisualPreferences?.(prefs);
  }

  /**
   * Forwards the active BPM bar / meter-map beatgrid configuration to
   * Autocanonizer Waveform strips.
   */
  setMeterGrid(config: WaveformMeterGridConfig | null): void {
    this.viz.setMeterGrid?.(config);
  }

  /**
   * Resets 2D viewport zoom and pan back to the default framing.
   */
  resetViewport(): void {
    this.viz.resetViewport?.();
  }

  /**
   * Registers a callback notified whenever the 2D viewport moves off or returns to default.
   */
  setOnViewportChange(handler: ((dirty: boolean) => void) | null): void {
    this.viz.setOnViewportChange?.(handler);
  }

  setOnBeat(
    handler:
      | ((
          index: number,
          beat: CanonizerBeat,
          cursorTimes: AutocanonizerCursorTimes,
        ) => void)
      | null,
  ) {
    this.onBeat = handler;
  }

  /**
   * Registers a callback invoked whenever an alignment pass changes which
   * optional voices (3–8) appear anywhere in the active canon.
   */
  setOnVoicePresenceChange(
    handler: ((presence: AutocanonizerVoicePresence) => void) | null,
  ) {
    this.onVoicePresenceChange = handler;
  }

  /**
   * Returns a snapshot of which optional voices (3–8) are present on at least
   * one beat in the current alignment.
   */
  getVoicePresence(): AutocanonizerVoicePresence {
    return { ...this.voicePresence };
  }

  /**
   * Recomputes track-wide presence for optional voices (3–8) from the aligned
   * beats and notifies listeners when any flag changes.
   */
  private refreshVoicePresence() {
    let next: AutocanonizerVoicePresence;
    if (this.beats.length === 0) {
      next = { ...DEFAULT_AUTOCANONIZER_VOICE_PRESENCE };
    } else if (this.otherBeats.length > 0) {
      // 2-song mix: Pink/Gold are Song 2's quad voices; Violet/Aqua/Red/Lime
      // are the octuple extra lanes across Song 1 and Song 2.
      next = {
        pink: !this.quadMode || this.beats.some((b) => Boolean(b.pink)),
        gold: !this.quadMode || this.beats.some((b) => Boolean(b.gold)),
        violet:
          this.dualVoiceCount < 8 ||
          this.beats.some((b) => Boolean(b.violet) && (b.violetGain ?? 0) > 0),
        aqua:
          this.dualVoiceCount < 8 ||
          this.beats.some((b) => Boolean(b.aqua) && (b.aquaGain ?? 0) > 0),
        red:
          this.dualVoiceCount < 8 ||
          this.beats.some((b) => Boolean(b.red) && (b.redGain ?? 0) > 0),
        lime:
          this.dualVoiceCount < 8 ||
          this.beats.some((b) => Boolean(b.lime) && (b.limeGain ?? 0) > 0),
      };
    } else {
      // Single-song multi-voice canon: voices 3–8 map to Gold, Pink, Violet,
      // Red, Lime, Aqua in that order.
      next = {
        gold:
          this.singleVoiceCount < 3 ||
          this.beats.some((b) => Boolean(b.gold) && (b.goldGain ?? 0) > 0),
        pink:
          this.singleVoiceCount < 4 ||
          this.beats.some((b) => Boolean(b.pink) && (b.pinkGain ?? 0) > 0),
        violet:
          this.singleVoiceCount < 5 ||
          this.beats.some((b) => Boolean(b.violet) && (b.violetGain ?? 0) > 0),
        red:
          this.singleVoiceCount < 6 ||
          this.beats.some((b) => Boolean(b.red) && (b.redGain ?? 0) > 0),
        lime:
          this.singleVoiceCount < 7 ||
          this.beats.some((b) => Boolean(b.lime) && (b.limeGain ?? 0) > 0),
        aqua:
          this.singleVoiceCount < 8 ||
          this.beats.some((b) => Boolean(b.aqua) && (b.aquaGain ?? 0) > 0),
      };
    }
    const prev = this.voicePresence;
    if (
      prev.gold === next.gold &&
      prev.pink === next.pink &&
      prev.violet === next.violet &&
      prev.aqua === next.aqua &&
      prev.red === next.red &&
      prev.lime === next.lime
    ) {
      return;
    }
    this.voicePresence = next;
    this.onVoicePresenceChange?.({ ...next });
  }

  setOnEnded(handler: (() => void) | null) {
    this.onEnded = handler;
  }

  setOnSelect(handler: ((index: number) => void) | null) {
    this.onSelect = handler;
  }

  // When enabled, the main cursor stops at the final beat and the trailing
  // other cursor plays out to the end. When disabled (the default), the track
  // loops back to the first beat and repeats.
  setFinishOutSong(enabled: boolean) {
    this.finishOutSong = enabled;
  }

  setVolume(volume: number) {
    this.volume = clampVolume(volume, this.volume);
    this.player?.setVolume(this.volume);
  }

  /**
   * Toggles live broadcast-style dynamics normalization on the Autocanonizer output chain.
   */
  setAudioNormalization(enabled: boolean) {
    this.audioNormalizationEnabled = Boolean(enabled);
    this.player?.setAudioNormalization(this.audioNormalizationEnabled);
  }

  setStreamPans(main: number, other: number) {
    this.mainStreamPan = clampPan(main);
    this.otherStreamPan = clampPan(other);
    this.player?.setStreamPans(this.mainStreamPan, this.otherStreamPan);
    this.syncVizMixState();
  }

  /**
   * Sets per-stream linear volume trim multipliers (0–2) for the main and
   * secondary voices, persisting across subsequent audio attachments.
   */
  setStreamGains(main: number, other: number) {
    this.mainStreamGain = clampStreamGain(main, this.mainStreamGain);
    this.otherStreamGain = clampStreamGain(other, this.otherStreamGain);
    this.player?.setStreamGains(this.mainStreamGain, this.otherStreamGain);
    this.syncVizMixState();
  }

  /**
   * Sets L/R stereo pans (-1 to 1) for Song 2's Pink and Gold voices in quad mode.
   */
  setQuadStreamPans(pink: number, gold: number) {
    this.pinkStreamPan = clampPan(pink);
    this.goldStreamPan = clampPan(gold);
    this.player?.setQuadStreamPans(this.pinkStreamPan, this.goldStreamPan);
    this.syncVizMixState();
  }

  /**
   * Sets per-stream linear volume trim multipliers (0–2) for Song 2's Pink and
   * Gold voices in quad mode.
   */
  setQuadStreamGains(pink: number, gold: number) {
    this.pinkStreamGain = clampStreamGain(pink, this.pinkStreamGain);
    this.goldStreamGain = clampStreamGain(gold, this.goldStreamGain);
    this.player?.setQuadStreamGains(this.pinkStreamGain, this.goldStreamGain);
    this.syncVizMixState();
  }

  /**
   * Sets L/R stereo pans (-1 to 1) for the 4 extra octuple voices (Violet,
   * Aqua, Red, Lime) in 8-voice mode.
   */
  setOctupleStreamPans(
    violet: number,
    aqua: number,
    red: number,
    lime: number,
  ) {
    this.violetStreamPan = clampPan(violet);
    this.aquaStreamPan = clampPan(aqua);
    this.redStreamPan = clampPan(red);
    this.limeStreamPan = clampPan(lime);
    this.player?.setOctupleStreamPans(
      this.violetStreamPan,
      this.aquaStreamPan,
      this.redStreamPan,
      this.limeStreamPan,
    );
    this.syncVizMixState();
  }

  /**
   * Sets per-stream linear volume trim multipliers (0–2) for the 4 extra
   * octuple voices (Violet, Aqua, Red, Lime) in 8-voice mode.
   */
  setOctupleStreamGains(
    violet: number,
    aqua: number,
    red: number,
    lime: number,
  ) {
    this.violetStreamGain = clampStreamGain(violet, this.violetStreamGain);
    this.aquaStreamGain = clampStreamGain(aqua, this.aquaStreamGain);
    this.redStreamGain = clampStreamGain(red, this.redStreamGain);
    this.limeStreamGain = clampStreamGain(lime, this.limeStreamGain);
    this.player?.setOctupleStreamGains(
      this.violetStreamGain,
      this.aquaStreamGain,
      this.redStreamGain,
      this.limeStreamGain,
    );
    this.syncVizMixState();
  }

  /**
   * Sets the dual-song Autocanonizer voice count (2, 4, or 8) for an active
   * 2-song mix and updates playback and visuals live.
   */
  setDualVoiceCount(count: AutocanonizerDualVoiceCount) {
    this.dualVoiceCount = count;
    this.quadMode = count >= 4;
    this.player?.setDualVoiceCount(count);
    if (!this.beats.length || !this.otherBeats.length) {
      return;
    }
    this.applyActiveDualOrQuadAlignment();
    this.refreshDualVizAndPlayback();
  }

  /**
   * Toggles 4-voice quad mode (Song 1 on Blue+Green, Song 2 on Pink+Gold) for
   * an active 2-song Autocanonizer mix and updates playback and visuals live.
   */
  setQuadMode(enabled: boolean) {
    this.setDualVoiceCount(enabled ? 4 : 2);
  }

  /**
   * Switches whether Song 2's branches mirror Song 1 ("synced") or follow Song
   * 2's own canon ("independent") when 4-voice quad or 8-voice octuple mode is active.
   */
  setQuadBranchMode(mode: AutocanonizerQuadBranchMode) {
    this.quadBranchMode = mode;
    if (
      this.dualVoiceCount < 4 ||
      !this.beats.length ||
      !this.otherBeats.length
    ) {
      return;
    }
    this.applyActiveDualOrQuadAlignment();
    this.refreshDualVizAndPlayback();
  }

  /**
   * Returns the active Autocanonizer bar-lock and phrase-matching configuration.
   */
  getAlignmentTuning(): AutocanonizerAlignmentTuning {
    return {
      barLockEnabled: this.barLockEnabled,
      phraseMatchEnabled: this.phraseMatchEnabled,
      beatsPerBar: this.barLockBeatsPerBar,
      phraseBars: this.phraseMatchBars,
      localQualityGateEnabled: this.localQualityGateEnabled,
      tempoSpreadEnabled: this.tempoSpreadEnabled,
      staggeredRoundEnabled: this.staggeredRoundEnabled,
      roundStepBars: this.roundStepBars,
    };
  }

  /**
   * Updates 4/4 bar-lock, phrase matching, tempo spread, and staggered round
   * alignment options and recalculates the active solo or dual-song canon.
   */
  setAlignmentTuning(options: Partial<AutocanonizerBarLockOptions>) {
    if (options.barLockEnabled !== undefined) {
      this.barLockEnabled = Boolean(options.barLockEnabled);
    }
    if (options.phraseMatchEnabled !== undefined) {
      this.phraseMatchEnabled = Boolean(options.phraseMatchEnabled);
    }
    if (
      options.beatsPerBar !== undefined &&
      Number.isFinite(options.beatsPerBar)
    ) {
      this.barLockBeatsPerBar = Math.max(
        2,
        Math.min(16, Math.round(options.beatsPerBar)),
      );
    }
    if (
      options.phraseBars === 1 ||
      options.phraseBars === 2 ||
      options.phraseBars === 4 ||
      options.phraseBars === 8
    ) {
      this.phraseMatchBars = options.phraseBars;
    }
    if (options.localQualityGateEnabled !== undefined) {
      this.localQualityGateEnabled = Boolean(options.localQualityGateEnabled);
    }
    if (options.tempoSpreadEnabled !== undefined) {
      this.tempoSpreadEnabled = Boolean(options.tempoSpreadEnabled);
    }
    if (options.staggeredRoundEnabled !== undefined) {
      this.staggeredRoundEnabled = Boolean(options.staggeredRoundEnabled);
    }
    if (
      options.roundStepBars === 1 ||
      options.roundStepBars === 2 ||
      options.roundStepBars === 4 ||
      options.roundStepBars === 8
    ) {
      this.roundStepBars = options.roundStepBars;
    }

    if (!this.beats.length) {
      return;
    }
    if (this.otherBeats.length > 0) {
      this.applyActiveDualOrQuadAlignment();
      this.refreshDualVizAndPlayback();
      return;
    }
    this.realignSingleSong();
  }

  private realignSingleSong() {
    const tuning = this.getAlignmentTuning();
    for (const beat of this.beats) {
      clearOctupleExtraFields(beat);
    }
    if (tuning.staggeredRoundEnabled) {
      applyStaggeredRoundAlignment(this.beats, this.singleVoiceCount, tuning);
    } else {
      const sectionDurations = tuning.tempoSpreadEnabled
        ? computeSectionMedianDurations(this.beats)
        : null;
      const distMatrix = calculateNearestNeighbors(
        this.beats,
        tuning,
        this.mainDistMatrix,
        sectionDurations,
      );
      if (distMatrix && !this.mainDistMatrix) {
        this.mainDistMatrix = distMatrix;
      }
      foldBySection(this.beats, distMatrix, tuning, sectionDurations);
      if (this.singleVoiceCount >= 3) {
        applyMultiVoiceAlignment(
          this.beats,
          this.singleVoiceCount,
          distMatrix,
          tuning,
          sectionDurations,
        );
      } else {
        for (const beat of this.beats) {
          beat.gold = undefined;
          beat.goldGain = undefined;
          beat.pink = undefined;
          beat.pinkGain = undefined;
        }
      }
    }
    this.viz.setData(
      this.beats,
      this.mainDuration,
      this.mainSections,
      this.singleVoiceCount,
      this.mainVisualSubbeats,
    );
    this.refreshVoicePresence();
    if (this.running && !this.secondaryOnly) {
      if (this.timerId !== null) {
        backgroundClearTimeout(this.timerId);
        this.timerId = null;
      }
      this.player?.reset();
      this.tick();
    } else if (
      this.currentIndex >= 0 &&
      this.currentIndex < this.beats.length
    ) {
      this.viz.update(this.currentIndex);
    }
  }

  /**
   * Sets the single-song Autocanonizer voice count (2–8) and updates playback
   * and visuals live without affecting 2-song mix sessions.
   */
  setSingleSongVoiceCount(count: AutocanonizerSingleVoiceCount) {
    this.singleVoiceCount = count;
    const isSingleSong = this.otherBeats.length === 0;
    this.player?.setSingleSongVoiceCount(isSingleSong ? count : 2);
    if (!this.beats.length || !isSingleSong) {
      return;
    }
    for (const beat of this.beats) {
      clearOctupleExtraFields(beat);
    }
    const tuning = this.getAlignmentTuning();
    if (tuning.staggeredRoundEnabled) {
      applyStaggeredRoundAlignment(this.beats, count, tuning);
    } else if (count >= 3) {
      const distMatrix =
        this.mainDistMatrix ?? computeBeatDistanceMatrix(this.beats);
      if (distMatrix && !this.mainDistMatrix) {
        this.mainDistMatrix = distMatrix;
      }
      const sectionDurations = tuning.tempoSpreadEnabled
        ? computeSectionMedianDurations(this.beats)
        : null;
      applyMultiVoiceAlignment(
        this.beats,
        count,
        distMatrix,
        tuning,
        sectionDurations,
      );
    } else {
      for (const beat of this.beats) {
        beat.gold = undefined;
        beat.goldGain = undefined;
        beat.pink = undefined;
        beat.pinkGain = undefined;
      }
    }
    this.viz.setData(
      this.beats,
      this.mainDuration,
      this.mainSections,
      count,
      this.mainVisualSubbeats,
    );
    this.refreshVoicePresence();
    if (this.running && !this.secondaryOnly) {
      if (this.timerId !== null) {
        backgroundClearTimeout(this.timerId);
        this.timerId = null;
      }
      this.player?.reset();
      this.tick();
    } else if (
      this.currentIndex >= 0 &&
      this.currentIndex < this.beats.length
    ) {
      this.viz.update(this.currentIndex);
    }
  }

  /**
   * Toggles 3-voice single-song trio mode (Blue + Green + runner-up Gold) and
   * updates playback and visuals live without affecting 2-song mix sessions.
   */
  setTrioMode(enabled: boolean) {
    this.setSingleSongVoiceCount(enabled ? 3 : 2);
  }

  setAudio(buffer: AudioBuffer | null, context: AudioContext | null) {
    if (buffer && context) {
      if (!this.player) {
        this.player = new AutocanonizerPlayer(context, buffer);
        this.player.setStreamPans(this.mainStreamPan, this.otherStreamPan);
        this.player.setStreamGains(this.mainStreamGain, this.otherStreamGain);
        this.player.setQuadStreamPans(this.pinkStreamPan, this.goldStreamPan);
        this.player.setQuadStreamGains(this.pinkStreamGain, this.goldStreamGain);
        this.player.setOctupleStreamPans(
          this.violetStreamPan,
          this.aquaStreamPan,
          this.redStreamPan,
          this.limeStreamPan,
        );
        this.player.setOctupleStreamGains(
          this.violetStreamGain,
          this.aquaStreamGain,
          this.redStreamGain,
          this.limeStreamGain,
        );
        this.player.setDualVoiceCount(2);
        this.player.setSingleSongVoiceCount(this.singleVoiceCount);
        this.player.setVolume(this.volume);
        if (this.audioNormalizationEnabled) {
          this.player.setAudioNormalization(true);
        }
      } else {
        this.player.setBuffers(buffer, null);
        this.player.setDualVoiceCount(2);
        this.player.setSingleSongVoiceCount(this.singleVoiceCount);
      }
    } else {
      this.player = null;
    }
    this.viz.setAudioBuffers?.(buffer, null);
  }

  /**
   * Attaches two separate AudioBuffers (Song 1 main and Song 2 secondary) for
   * dual-song Autocanonizer mix playback.
   */
  setDualAudio(
    mainBuffer: AudioBuffer | null,
    otherBuffer: AudioBuffer | null,
    context: AudioContext | null,
  ) {
    if (mainBuffer && otherBuffer && context) {
      if (!this.player) {
        this.player = new AutocanonizerPlayer(context, mainBuffer);
        this.player.setBuffers(mainBuffer, otherBuffer);
        this.player.setStreamPans(this.mainStreamPan, this.otherStreamPan);
        this.player.setStreamGains(this.mainStreamGain, this.otherStreamGain);
        this.player.setQuadStreamPans(this.pinkStreamPan, this.goldStreamPan);
        this.player.setQuadStreamGains(this.pinkStreamGain, this.goldStreamGain);
        this.player.setOctupleStreamPans(
          this.violetStreamPan,
          this.aquaStreamPan,
          this.redStreamPan,
          this.limeStreamPan,
        );
        this.player.setOctupleStreamGains(
          this.violetStreamGain,
          this.aquaStreamGain,
          this.redStreamGain,
          this.limeStreamGain,
        );
        this.player.setDualVoiceCount(this.dualVoiceCount);
        this.player.setSingleSongVoiceCount(2);
        this.player.setVolume(this.volume);
        if (this.audioNormalizationEnabled) {
          this.player.setAudioNormalization(true);
        }
      } else {
        this.player.setBuffers(mainBuffer, otherBuffer);
        this.player.setDualVoiceCount(this.dualVoiceCount);
        this.player.setSingleSongVoiceCount(2);
      }
    } else {
      this.player = null;
    }
    this.viz.setAudioBuffers?.(mainBuffer, otherBuffer);
  }

  setAnalysis(raw: unknown, durationOverride?: number | null) {
    const analysis = normalizeAnalysis(raw);
    const beats = prepareCanonizerBeats(analysis);
    this.otherBeats = [];
    this.otherSections = [];
    this.otherDuration = 0;
    this.dualVoiceCount = 2;
    this.quadMode = false;
    this.mainDistMatrix = null;
    this.player?.setDualVoiceCount(2);
    this.player?.setSingleSongVoiceCount(this.singleVoiceCount);
    if (!beats.length) {
      this.beats = [];
      this.mainSections = [];
      this.mainDuration = 0;
      this.refreshVoicePresence();
      return;
    }
    const trackDuration =
      durationOverride ??
      analysis.track?.duration ??
      beats[beats.length - 1].start + beats[beats.length - 1].duration;
    const tuning = this.getAlignmentTuning();
    if (tuning.staggeredRoundEnabled) {
      applyStaggeredRoundAlignment(beats, this.singleVoiceCount, tuning);
    } else {
      const sectionDurations = tuning.tempoSpreadEnabled
        ? computeSectionMedianDurations(beats)
        : null;
      const distMatrix = calculateNearestNeighbors(
        beats,
        tuning,
        null,
        sectionDurations,
      );
      this.mainDistMatrix = distMatrix;
      foldBySection(beats, distMatrix, tuning, sectionDurations);
      if (this.singleVoiceCount >= 3) {
        applyMultiVoiceAlignment(
          beats,
          this.singleVoiceCount,
          distMatrix,
          tuning,
          sectionDurations,
        );
      }
    }
    this.beats = beats;
    this.mainDuration = trackDuration;
    this.mainVisualSubbeats = analysis.visualSubbeats;
    this.otherVisualSubbeats = undefined;
    this.mainSections = analysis.sections.map((section) => ({
      start: section.start,
      duration: section.duration,
    }));
    this.viz.setData(
      beats,
      trackDuration,
      this.mainSections,
      this.singleVoiceCount,
      this.mainVisualSubbeats,
    );
    this.refreshVoicePresence();
  }

  /**
   * Configures a 2-song Autocanonizer mix using Song 1 as the main timeline
   * and Song 2 (scaled by `otherTempoRatio`) as the secondary voice.
   */
  setDualAnalysis(
    mainRaw: unknown,
    otherRaw: unknown,
    options?: AutocanonizerDualAnalysisOptions,
  ) {
    const mainAnalysis = normalizeAnalysis(mainRaw);
    const otherAnalysis = normalizeAnalysis(otherRaw);
    const tempoRatio =
      options?.otherTempoRatio !== undefined &&
      Number.isFinite(options.otherTempoRatio) &&
      options.otherTempoRatio > 0
        ? options.otherTempoRatio
        : 1;
    if (tempoRatio !== 1) {
      scaleAnalysisTiming(otherAnalysis, 1 / tempoRatio);
    }

    const mainBeats = prepareCanonizerBeats(mainAnalysis);
    const otherBeats = prepareCanonizerBeats(otherAnalysis);
    if (!mainBeats.length || !otherBeats.length) {
      this.beats = [];
      this.otherBeats = [];
      this.mainSections = [];
      this.otherSections = [];
      this.mainDuration = 0;
      this.otherDuration = 0;
      this.refreshVoicePresence();
      return;
    }

    const mainDuration =
      options?.mainDuration ??
      mainAnalysis.track?.duration ??
      mainBeats[mainBeats.length - 1].start +
        mainBeats[mainBeats.length - 1].duration;
    const otherDuration =
      options?.otherDuration ??
      (otherAnalysis.track?.duration !== undefined
        ? otherAnalysis.track.duration / tempoRatio
        : otherBeats[otherBeats.length - 1].start +
          otherBeats[otherBeats.length - 1].duration);

    this.dualAlignmentMode = options?.alignmentMode ?? this.dualAlignmentMode;
    this.dualVoiceCount =
      options?.dualVoiceCount ??
      (options?.quadMode !== undefined
        ? options.quadMode
          ? 4
          : 2
        : this.dualVoiceCount);
    this.quadMode = this.dualVoiceCount >= 4;
    this.quadBranchMode = options?.quadBranchMode ?? this.quadBranchMode;
    this.player?.setDualVoiceCount(this.dualVoiceCount);
    this.player?.setSingleSongVoiceCount(2);

    this.beats = mainBeats;
    this.otherBeats = otherBeats;
    this.mainDuration = mainDuration;
    this.otherDuration = otherDuration;
    this.mainVisualSubbeats = mainAnalysis.visualSubbeats;
    this.otherVisualSubbeats = otherAnalysis.visualSubbeats;
    this.mainDistMatrix = null;
    this.mainSections = mainAnalysis.sections.map((section) => ({
      start: section.start,
      duration: section.duration,
    }));
    this.otherSections = otherAnalysis.sections.map((section) => ({
      start: section.start,
      duration: section.duration,
    }));

    this.applyActiveDualOrQuadAlignment();
    this.viz.setDualData(
      this.beats,
      this.mainDuration,
      this.mainSections,
      this.otherBeats,
      this.otherDuration,
      this.otherSections,
      this.dualVoiceCount,
      this.mainVisualSubbeats,
      this.otherVisualSubbeats,
    );
    this.refreshVoicePresence();
  }

  /**
   * Switches the 2-song cross-alignment strategy ("cover-sync" vs
   * "section-fold") and updates the visualization and live playback in place.
   */
  setDualAlignmentMode(mode: AutocanonizerMixAlignmentMode) {
    this.dualAlignmentMode = mode;
    if (!this.beats.length || !this.otherBeats.length) {
      return;
    }
    this.applyActiveDualOrQuadAlignment();
    this.refreshDualVizAndPlayback();
  }

  private applyActiveDualOrQuadAlignment() {
    const tuning = this.getAlignmentTuning();
    if (this.dualVoiceCount === 8) {
      applyOctupleAlignment(
        this.beats,
        this.otherBeats,
        this.quadBranchMode,
        tuning,
      );
    } else if (this.dualVoiceCount === 4) {
      applyQuadAlignment(
        this.beats,
        this.otherBeats,
        this.quadBranchMode,
        tuning,
      );
    } else {
      applyDualAlignment(
        this.beats,
        this.otherBeats,
        this.dualAlignmentMode,
        tuning,
      );
    }
  }

  private refreshDualVizAndPlayback() {
    this.viz.setDualData(
      this.beats,
      this.mainDuration,
      this.mainSections,
      this.otherBeats,
      this.otherDuration,
      this.otherSections,
      this.dualVoiceCount,
      this.mainVisualSubbeats,
      this.otherVisualSubbeats,
    );
    this.refreshVoicePresence();
    if (this.running && !this.secondaryOnly) {
      if (this.timerId !== null) {
        backgroundClearTimeout(this.timerId);
        this.timerId = null;
      }
      this.player?.reset();
      this.tick();
    } else if (
      this.currentIndex >= 0 &&
      this.currentIndex < this.beats.length
    ) {
      this.viz.update(this.currentIndex);
    }
  }

  reset() {
    this.stop();
    this.beats = [];
    this.otherBeats = [];
    this.mainSections = [];
    this.otherSections = [];
    this.mainDuration = 0;
    this.otherDuration = 0;
    this.mainDistMatrix = null;
    this.viz.reset();
    this.refreshVoicePresence();
  }

  resetVisualization() {
    this.viz.reset();
  }

  destroy() {
    this.stop();
    this.beats = [];
    this.otherBeats = [];
    this.mainSections = [];
    this.otherSections = [];
    this.mainDuration = 0;
    this.otherDuration = 0;
    this.mainDistMatrix = null;
    this.viz.destroy();
    this.player = null;
    this.refreshVoicePresence();
  }

  selectIndex(index: number, autoStart: boolean) {
    if (!this.beats.length) {
      return;
    }
    const clamped = Math.max(0, Math.min(index, this.beats.length - 1));
    this.currentIndex = clamped;
    if (this.running) {
      if (this.timerId !== null) {
        backgroundClearTimeout(this.timerId);
        this.timerId = null;
      }
      this.tick();
      return;
    }
    this.viz.update(this.currentIndex);
    if (autoStart) {
      this.start();
    }
  }

  isReady() {
    return Boolean(this.player && this.beats.length);
  }

  /**
   * Returns continuous live playback times for Blue (main) and Green (other)
   * while Autocanonizer playback is running, or null when stopped.
   */
  getLiveCursorTimes(): AutocanonizerLiveCursorTimes | null {
    if (!this.running || !this.player) {
      return null;
    }
    return this.player.getLiveCursorTimes(this.secondaryOnly);
  }

  /**
   * Returns continuous live playback times keyed by voice for every active voice
   * (single-song 2–8 and dual-song 2/4/8), or `null` when stopped.
   */
  getAllLiveVoiceTimes(): Partial<Record<AutocanonizerVoiceKey, number | null>> | null {
    if (!this.running || !this.player) {
      return null;
    }
    return this.player.getAllLiveVoiceTimes(this.secondaryOnly);
  }

  /**
   * Looks ahead along the deterministic single-song canon schedule for any
   * currently silent voice that is about to enter within `lookaheadSec`, so
   * karaoke lyric lanes can preview incoming lines before the voice kicks in.
   */
  getUpcomingVoiceEntries(
    lookaheadSec = 2.5,
  ): Partial<Record<AutocanonizerVoiceKey, AutocanonizerUpcomingVoiceEntry>> | null {
    if (
      !this.running ||
      this.secondaryOnly ||
      this.otherBeats.length > 0 ||
      this.beats.length === 0 ||
      this.currentIndex < 0
    ) {
      return null;
    }
    const safeLookahead = Math.max(0.1, lookaheadSec);
    const liveTimes = this.player?.getAllLiveVoiceTimes(false) ?? null;
    const currentBeat = this.beats[this.currentIndex];
    if (!currentBeat) {
      return null;
    }
    const mainTime =
      typeof liveTimes?.main === "number" && Number.isFinite(liveTimes.main)
        ? liveTimes.main
        : currentBeat.start;

    const specs: Array<{
      key: AutocanonizerVoiceKey;
      minVoices: number;
      pick: (beat: CanonizerBeat) => { target?: CanonizerBeat; gain: number };
    }> = [
      {
        key: "other",
        minVoices: 2,
        pick: (b) => ({ target: b.other, gain: b.otherGain }),
      },
      {
        key: "gold",
        minVoices: 3,
        pick: (b) => ({ target: b.gold, gain: b.goldGain ?? 0 }),
      },
      {
        key: "pink",
        minVoices: 4,
        pick: (b) => ({ target: b.pink, gain: b.pinkGain ?? 0 }),
      },
      {
        key: "violet",
        minVoices: 5,
        pick: (b) => ({ target: b.violet, gain: b.violetGain ?? 0 }),
      },
      {
        key: "red",
        minVoices: 6,
        pick: (b) => ({ target: b.red, gain: b.redGain ?? 0 }),
      },
      {
        key: "lime",
        minVoices: 7,
        pick: (b) => ({ target: b.lime, gain: b.limeGain ?? 0 }),
      },
      {
        key: "aqua",
        minVoices: 8,
        pick: (b) => ({ target: b.aqua, gain: b.aquaGain ?? 0 }),
      },
    ];

    // Only search for configured voices that are currently silent.
    const pending = specs.filter((spec) => {
      if (this.singleVoiceCount < spec.minVoices) {
        return false;
      }
      if (liveTimes && liveTimes[spec.key] !== null && liveTimes[spec.key] !== undefined) {
        return false;
      }
      const cur = spec.pick(currentBeat);
      return !(cur.target && cur.gain > 0);
    });

    if (pending.length === 0) {
      return null;
    }

    const entries: Partial<
      Record<AutocanonizerVoiceKey, AutocanonizerUpcomingVoiceEntry>
    > = {};
    let remaining = pending.length;
    const maxMainTime = mainTime + safeLookahead;

    for (let m = this.currentIndex + 1; m < this.beats.length && remaining > 0; m += 1) {
      const beat = this.beats[m];
      if (beat.start > maxMainTime) {
        break;
      }
      for (const spec of pending) {
        if (entries[spec.key]) {
          continue;
        }
        const picked = spec.pick(beat);
        if (picked.target && picked.gain > 0) {
          entries[spec.key] = {
            audioTimeSec: picked.target.start,
            secondsUntil: Math.max(0, beat.start - mainTime),
          };
          remaining -= 1;
        }
      }
    }

    return Object.keys(entries).length > 0 ? entries : null;
  }

  /**
   * Binary-searches prepared Autocanonizer beats for the beat containing `timeSec`.
   */
  findBeatIndexByTime(timeSec: number): number {
    if (this.beats.length === 0) {
      return -1;
    }
    if (!Number.isFinite(timeSec) || timeSec <= this.beats[0].start) {
      return 0;
    }
    let low = 0;
    let high = this.beats.length - 1;
    let best = 0;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (this.beats[mid].start <= timeSec) {
        best = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return Math.max(0, Math.min(this.beats.length - 1, best));
  }

  // The canon as a timed plan for offline rendering, with the current
  // finish-out setting, stream pans/gains, and dual/quad mix state. Null until an analysis is set.
  planRender(): CanonizerRenderPlan | null {
    const isSingleSong = this.otherBeats.length === 0;
    return planCanonizerRender(this.beats, {
      finishOutSong: this.finishOutSong,
      mainPan: this.mainStreamPan,
      otherPan: this.otherStreamPan,
      mainGain: this.mainStreamGain,
      otherGain: this.otherStreamGain,
      pinkPan: this.pinkStreamPan,
      pinkGain: this.pinkStreamGain,
      goldPan: this.goldStreamPan,
      goldGain: this.goldStreamGain,
      violetPan: this.violetStreamPan,
      violetGain: this.violetStreamGain,
      aquaPan: this.aquaStreamPan,
      aquaGain: this.aquaStreamGain,
      redPan: this.redStreamPan,
      redGain: this.redStreamGain,
      limePan: this.limeStreamPan,
      limeGain: this.limeStreamGain,
      isDual: !isSingleSong,
      quadMode: this.quadMode,
      dualVoiceCount: isSingleSong ? 2 : this.dualVoiceCount,
      trioMode: this.singleVoiceCount === 3 && isSingleSong,
      singleVoiceCount: isSingleSong ? this.singleVoiceCount : 2,
      otherBeats: this.otherBeats,
    });
  }

  /**
   * Returns the active main and optional secondary AudioBuffers for offline rendering.
   */
  getAudioBuffers(): {
    mainBuffer: AudioBuffer | null;
    otherBuffer: AudioBuffer | null;
  } {
    if (!this.player) {
      return { mainBuffer: null, otherBuffer: null };
    }
    return this.player.getBuffers();
  }

  start() {
    this.startAtIndex(0);
  }

  startAtIndex(index: number) {
    if (!this.isReady() || !this.player) {
      return;
    }
    this.stop();
    this.running = true;
    this.secondaryOnly = false;
    this.tertiaryIndex = null;
    this.quaternaryIndex = null;
    this.extraFinishOutIndices = {
      violet: null,
      red: null,
      lime: null,
      aqua: null,
    };
    this.currentIndex = Math.max(0, Math.min(index, this.beats.length - 1));
    this.viz.setPlaying?.(true);
    this.player.reset();
    this.tick();
  }

  stop() {
    this.viz.setPlaying?.(false);
    if (!this.running) {
      if (this.player) {
        this.player.stop();
      }
      return;
    }
    this.running = false;
    this.secondaryOnly = false;
    this.tertiaryIndex = null;
    this.quaternaryIndex = null;
    this.extraFinishOutIndices = {
      violet: null,
      red: null,
      lime: null,
      aqua: null,
    };
    if (this.timerId !== null) {
      backgroundClearTimeout(this.timerId);
      this.timerId = null;
    }
    if (this.player) {
      this.player.stop();
    }
  }

  private tick() {
    if (!this.running) {
      return;
    }
    if (!this.player || !this.beats.length) {
      this.running = false;
      this.onEnded?.();
      return;
    }
    if (this.currentIndex >= this.beats.length) {
      this.running = false;
      this.onEnded?.();
      return;
    }
    const beat = this.beats[this.currentIndex];
    const isFinal = this.currentIndex === this.beats.length - 1;
    const isSingleSong = this.otherBeats.length === 0;
    const isSingleMulti = isSingleSong && this.singleVoiceCount >= 3;
    const isSingleQuad = isSingleSong && this.singleVoiceCount >= 4;
    const delay = this.player.playBeat(beat);
    this.viz.update(this.currentIndex);
    const cursorTimes: AutocanonizerCursorTimes = {
      mainSeconds: beat.start,
      otherSeconds: beat.other.start,
    };
    if (this.quadMode && beat.pink && beat.gold) {
      cursorTimes.pinkSeconds = beat.pink.start;
      cursorTimes.goldSeconds = beat.gold.start;
      if (!isSingleSong && this.dualVoiceCount === 8) {
        cursorTimes.violetSeconds =
          beat.violet && (beat.violetGain ?? 0) > 0 ? beat.violet.start : null;
        cursorTimes.aquaSeconds =
          beat.aqua && (beat.aquaGain ?? 0) > 0 ? beat.aqua.start : null;
        cursorTimes.redSeconds =
          beat.red && (beat.redGain ?? 0) > 0 ? beat.red.start : null;
        cursorTimes.limeSeconds =
          beat.lime && (beat.limeGain ?? 0) > 0 ? beat.lime.start : null;
      }
    } else if (isSingleMulti) {
      cursorTimes.goldSeconds =
        beat.gold && (beat.goldGain ?? 0) > 0 ? beat.gold.start : null;
      if (isSingleQuad) {
        cursorTimes.pinkSeconds =
          beat.pink && (beat.pinkGain ?? 0) > 0 ? beat.pink.start : null;
      }
      if (this.singleVoiceCount >= 5) {
        cursorTimes.violetSeconds =
          beat.violet && (beat.violetGain ?? 0) > 0 ? beat.violet.start : null;
      }
      if (this.singleVoiceCount >= 6) {
        cursorTimes.redSeconds =
          beat.red && (beat.redGain ?? 0) > 0 ? beat.red.start : null;
      }
      if (this.singleVoiceCount >= 7) {
        cursorTimes.limeSeconds =
          beat.lime && (beat.limeGain ?? 0) > 0 ? beat.lime.start : null;
      }
      if (this.singleVoiceCount >= 8) {
        cursorTimes.aquaSeconds =
          beat.aqua && (beat.aquaGain ?? 0) > 0 ? beat.aqua.start : null;
      }
    }
    this.onBeat?.(this.currentIndex, beat, cursorTimes);
    if (isFinal) {
      if (this.finishOutSong) {
        this.secondaryOnly = true;
        this.secondaryIndex = beat.other.which;
        if (isSingleMulti) {
          this.tertiaryIndex =
            beat.gold && (beat.goldGain ?? 0) > 0 ? beat.gold.which : null;
          this.quaternaryIndex =
            isSingleQuad && beat.pink && (beat.pinkGain ?? 0) > 0
              ? beat.pink.which
              : null;
          this.extraFinishOutIndices = {
            violet:
              this.singleVoiceCount >= 5 &&
              beat.violet &&
              (beat.violetGain ?? 0) > 0
                ? beat.violet.which
                : null,
            red:
              this.singleVoiceCount >= 6 && beat.red && (beat.redGain ?? 0) > 0
                ? beat.red.which
                : null,
            lime:
              this.singleVoiceCount >= 7 &&
              beat.lime &&
              (beat.limeGain ?? 0) > 0
                ? beat.lime.which
                : null,
            aqua:
              this.singleVoiceCount >= 8 &&
              beat.aqua &&
              (beat.aquaGain ?? 0) > 0
                ? beat.aqua.which
                : null,
          };
          const keepExtras = new Set<AutocanonizerOctupleExtraKey>();
          (
            Object.entries(this.extraFinishOutIndices) as Array<
              [AutocanonizerOctupleExtraKey, number | null]
            >
          ).forEach(([key, idx]) => {
            if (idx !== null) {
              keepExtras.add(key);
            }
          });
          this.player.stopMain(
            this.tertiaryIndex !== null,
            this.quaternaryIndex !== null,
            keepExtras,
          );
        } else {
          this.tertiaryIndex = null;
          this.quaternaryIndex = null;
          this.extraFinishOutIndices = {
            violet: null,
            red: null,
            lime: null,
            aqua: null,
          };
          this.player.stopMain();
        }
        this.tickSecondary();
        return;
      }
      // Default: loop back to the top of the track.
      this.currentIndex = 0;
    } else {
      this.currentIndex += 1;
    }
    const nextDelayMs = Math.max(0, delay * 1000);
    this.timerId = backgroundSetTimeout(() => this.tick(), nextDelayMs);
  }

  private tickSecondary() {
    if (!this.running || !this.secondaryOnly) {
      return;
    }
    const isSingleSong = this.otherBeats.length === 0;
    const isSingleMulti = isSingleSong && this.singleVoiceCount >= 3;
    const isSingleQuad = isSingleSong && this.singleVoiceCount >= 4;
    const hasExtraFinishOut =
      this.extraFinishOutIndices.violet !== null ||
      this.extraFinishOutIndices.red !== null ||
      this.extraFinishOutIndices.lime !== null ||
      this.extraFinishOutIndices.aqua !== null;
    if (
      !this.quadMode &&
      isSingleMulti &&
      (this.tertiaryIndex !== null ||
        this.quaternaryIndex !== null ||
        hasExtraFinishOut)
    ) {
      if (!this.player || !this.beats.length) {
        this.stop();
        this.onEnded?.();
        return;
      }
      const otherBeat =
        this.secondaryIndex < this.beats.length
          ? this.beats[this.secondaryIndex]
          : null;
      const goldBeat =
        this.tertiaryIndex !== null && this.tertiaryIndex < this.beats.length
          ? this.beats[this.tertiaryIndex]
          : null;
      const pinkBeat =
        this.quaternaryIndex !== null &&
        this.quaternaryIndex < this.beats.length
          ? this.beats[this.quaternaryIndex]
          : null;
      const extraBeats: Record<
        AutocanonizerOctupleExtraKey,
        CanonizerBeat | null
      > = {
        violet:
          this.extraFinishOutIndices.violet !== null &&
          this.extraFinishOutIndices.violet < this.beats.length
            ? this.beats[this.extraFinishOutIndices.violet]
            : null,
        red:
          this.extraFinishOutIndices.red !== null &&
          this.extraFinishOutIndices.red < this.beats.length
            ? this.beats[this.extraFinishOutIndices.red]
            : null,
        lime:
          this.extraFinishOutIndices.lime !== null &&
          this.extraFinishOutIndices.lime < this.beats.length
            ? this.beats[this.extraFinishOutIndices.lime]
            : null,
        aqua:
          this.extraFinishOutIndices.aqua !== null &&
          this.extraFinishOutIndices.aqua < this.beats.length
            ? this.beats[this.extraFinishOutIndices.aqua]
            : null,
      };
      const firstExtraBeat =
        extraBeats.violet ?? extraBeats.red ?? extraBeats.lime ?? extraBeats.aqua;
      if (!otherBeat && !goldBeat && !pinkBeat && !firstExtraBeat) {
        this.stop();
        this.onEnded?.();
        return;
      }
      const delay = this.player.playFinishOutBeat(
        otherBeat,
        goldBeat,
        pinkBeat,
        extraBeats,
      );
      const forcedExtras: Partial<
        Record<AutocanonizerOctupleExtraKey, number | null>
      > = {
        violet: extraBeats.violet ? this.extraFinishOutIndices.violet : null,
        red: extraBeats.red ? this.extraFinishOutIndices.red : null,
        lime: extraBeats.lime ? this.extraFinishOutIndices.lime : null,
        aqua: extraBeats.aqua ? this.extraFinishOutIndices.aqua : null,
      };
      this.viz.setFinishOutIndices(
        otherBeat ? this.secondaryIndex : null,
        goldBeat ? this.tertiaryIndex : null,
        pinkBeat ? this.quaternaryIndex : null,
        forcedExtras,
      );
      const finalMainStart = this.beats[this.beats.length - 1]?.start ?? 0;
      const activeBeat = (otherBeat ?? goldBeat ?? pinkBeat ?? firstExtraBeat)!;
      const activeIndex = otherBeat
        ? this.secondaryIndex
        : goldBeat
          ? this.tertiaryIndex!
          : pinkBeat
            ? this.quaternaryIndex!
            : (forcedExtras.violet ??
              forcedExtras.red ??
              forcedExtras.lime ??
              forcedExtras.aqua)!;
      const cursorTimes: AutocanonizerCursorTimes = {
        mainSeconds: finalMainStart,
        otherSeconds: otherBeat ? otherBeat.start : finalMainStart,
        goldSeconds: goldBeat ? goldBeat.start : null,
      };
      if (isSingleQuad) {
        cursorTimes.pinkSeconds = pinkBeat ? pinkBeat.start : null;
      }
      if (this.singleVoiceCount >= 5) {
        cursorTimes.violetSeconds = extraBeats.violet
          ? extraBeats.violet.start
          : null;
      }
      if (this.singleVoiceCount >= 6) {
        cursorTimes.redSeconds = extraBeats.red ? extraBeats.red.start : null;
      }
      if (this.singleVoiceCount >= 7) {
        cursorTimes.limeSeconds = extraBeats.lime
          ? extraBeats.lime.start
          : null;
      }
      if (this.singleVoiceCount >= 8) {
        cursorTimes.aquaSeconds = extraBeats.aqua
          ? extraBeats.aqua.start
          : null;
      }
      this.onBeat?.(activeIndex, activeBeat, cursorTimes);
      if (otherBeat) {
        this.secondaryIndex += 1;
      }
      if (goldBeat) {
        this.tertiaryIndex =
          this.tertiaryIndex! + 1 < this.beats.length
            ? this.tertiaryIndex! + 1
            : null;
      }
      if (pinkBeat) {
        this.quaternaryIndex =
          this.quaternaryIndex! + 1 < this.beats.length
            ? this.quaternaryIndex! + 1
            : null;
      }
      for (const key of ["violet", "red", "lime", "aqua"] as const) {
        if (extraBeats[key]) {
          const curIdx = this.extraFinishOutIndices[key]!;
          this.extraFinishOutIndices[key] =
            curIdx + 1 < this.beats.length ? curIdx + 1 : null;
        }
      }
      const nextDelayMs = Math.max(0, delay * 1000);
      this.timerId = backgroundSetTimeout(
        () => this.tickSecondary(),
        nextDelayMs,
      );
      return;
    }

    const secondaryBeats =
      !this.quadMode && this.otherBeats.length ? this.otherBeats : this.beats;
    if (!this.player || !secondaryBeats.length) {
      this.stop();
      this.onEnded?.();
      return;
    }
    if (this.secondaryIndex >= secondaryBeats.length) {
      this.stop();
      this.onEnded?.();
      return;
    }
    const beat = secondaryBeats[this.secondaryIndex];
    const delay = this.player.playOtherOnly(beat);
    this.viz.setOtherIndex(this.secondaryIndex);
    const cursorTimes: AutocanonizerCursorTimes = {
      mainSeconds: this.beats[this.beats.length - 1]?.start ?? 0,
      otherSeconds: beat.start,
    };
    if (isSingleMulti) {
      cursorTimes.goldSeconds = null;
    }
    if (isSingleQuad) {
      cursorTimes.pinkSeconds = null;
    }
    if (isSingleSong && this.singleVoiceCount >= 5) {
      cursorTimes.violetSeconds = null;
    }
    if (isSingleSong && this.singleVoiceCount >= 6) {
      cursorTimes.redSeconds = null;
    }
    if (isSingleSong && this.singleVoiceCount >= 7) {
      cursorTimes.limeSeconds = null;
    }
    if (isSingleSong && this.singleVoiceCount >= 8) {
      cursorTimes.aquaSeconds = null;
    }
    this.onBeat?.(this.secondaryIndex, beat, cursorTimes);
    this.secondaryIndex += 1;
    const nextDelayMs = Math.max(0, delay * 1000);
    this.timerId = backgroundSetTimeout(() => this.tickSecondary(), nextDelayMs);
  }
}

function clampPan(pan: number) {
  if (!Number.isFinite(pan)) {
    return 0;
  }
  return Math.max(-1, Math.min(1, pan));
}

function clampStreamGain(gain: number, fallback: number) {
  if (!Number.isFinite(gain)) {
    return fallback;
  }
  return Math.max(MIN_STREAM_GAIN, Math.min(MAX_STREAM_GAIN, gain));
}

/**
 * Prepares normalized canonizer beats with section indices, normalized volumes,
 * and segment-based beat colors.
 */
function prepareCanonizerBeats(analysis: TrackAnalysis): BeatWithSim[] {
  const beats = analysis.beats as BeatWithSim[];
  if (!beats.length) {
    return [];
  }
  beats.forEach((beat) => {
    beat.section = getSectionIndex(beat);
  });
  assignNormalizedVolumes(beats);
  computeBeatColors(beats, analysis.segments).forEach((color, index) => {
    beats[index].color = color;
  });
  return beats;
}

/**
 * Scales all timestamps and durations in a normalized TrackAnalysis in place so
 * a tempo-synced secondary cover aligns with the primary song's timeline.
 */
function scaleAnalysisTiming(analysis: TrackAnalysis, timeScale: number) {
  if (timeScale === 1) {
    return;
  }
  const scaleList = (items: QuantumBase[]) => {
    for (const item of items) {
      item.start *= timeScale;
      item.duration *= timeScale;
    }
  };
  scaleList(analysis.sections);
  scaleList(analysis.bars);
  scaleList(analysis.beats);
  scaleList(analysis.tatums);
  for (const seg of analysis.segments) {
    seg.start *= timeScale;
    seg.duration *= timeScale;
    seg.loudness_max_time *= timeScale;
  }
}

/**
 * Builds a beat-index lookup mapping each beat of Song 1 to the structurally
 * aligned beat index in Song 2 via multi-section local DTW, recording which
 * Song 1 beats belong to an aligned span (`matchedMask`) so unique sections in
 * differing-length covers can play solo instead of clamping onto Song 2's end.
 */
function buildCoverSyncIndexMap(
  featuresA: ReturnType<typeof extractTrackBeatFeatures>,
  featuresB: ReturnType<typeof extractTrackBeatFeatures>,
  mainLength: number,
  otherLength: number,
): { indexMap: number[]; matchedMask: boolean[] } {
  const { pairs: aligned, spans } = alignTrackPairMultiSectionDtw(
    featuresA,
    featuresB,
  );
  const bestByA = new Map<number, { indexB: number; distance: number }>();
  for (const pair of aligned) {
    const existing = bestByA.get(pair.indexA);
    if (!existing || pair.distance < existing.distance) {
      bestByA.set(pair.indexA, {
        indexB: pair.indexB,
        distance: pair.distance,
      });
    }
  }
  const coveredIndices = [...bestByA.keys()].sort((a, b) => a - b);
  const firstA = coveredIndices[0] ?? 0;
  const lastA = coveredIndices[coveredIndices.length - 1] ?? 0;
  const firstB = bestByA.get(firstA)?.indexB ?? 0;
  const lastB = bestByA.get(lastA)?.indexB ?? 0;
  const maxOtherIndex = Math.max(0, otherLength - 1);

  const isMultiSpan = spans.length > 1 || mainLength / Math.max(1, otherLength) > 1.25;
  const indexMap = new Array<number>(mainLength);
  const matchedMask = new Array<boolean>(mainLength);

  for (let i = 0; i < mainLength; i += 1) {
    let targetIdx: number;
    const mapped = bestByA.get(i);
    if (mapped) {
      targetIdx = mapped.indexB;
      matchedMask[i] = true;
    } else if (coveredIndices.length === 0) {
      targetIdx = Math.min(i, maxOtherIndex);
      matchedMask[i] = !isMultiSpan && i < otherLength;
    } else if (i < firstA) {
      // Extrapolate backward linearly before the DTW-aligned span begins.
      const candidate = firstB - (firstA - i);
      targetIdx = candidate;
      matchedMask[i] = !isMultiSpan || (candidate >= 0 && candidate <= maxOtherIndex);
    } else if (i > lastA) {
      // Extrapolate forward linearly after the DTW-aligned span ends.
      const candidate = lastB + (i - lastA);
      targetIdx = candidate;
      matchedMask[i] = !isMultiSpan || (candidate >= 0 && candidate <= maxOtherIndex);
    } else {
      // Gap between matched spans (e.g. Verse 2 / Bridge unique to Song 1):
      // interpolate nearest anchor for visuals while marking unmatched so voice mutes.
      let nearestA = firstA;
      let nearestDist = Math.abs(i - firstA);
      for (const idxA of coveredIndices) {
        const d = Math.abs(i - idxA);
        if (d < nearestDist) {
          nearestDist = d;
          nearestA = idxA;
        }
      }
      targetIdx = bestByA.get(nearestA)?.indexB ?? firstB;
      matchedMask[i] = false;
    }
    indexMap[i] = Math.max(0, Math.min(maxOtherIndex, targetIdx));
  }
  return { indexMap, matchedMask };
}

/**
 * Picks the highest-count in-bounds beat offset `delta` for a section,
 * optionally filtering to deltas whose median distance from `syncedOtherIndices`
 * exceeds `minSyncSeparation`.
 */
function pickSectionDelta(
  list: BeatWithSim[],
  counter: Map<number, number>,
  maxOtherIndex: number,
  syncedOtherIndices: number[],
  minSyncSeparation: number,
  barBeats = 1,
): number {
  const pickFrom = (
    requireSeparation: boolean,
    requireBarAligned: boolean,
  ): number | null => {
    let bestDelta: number | null = null;
    let bestCount = -1;
    for (const [delta, count] of counter) {
      if (requireBarAligned && barBeats > 1 && Math.abs(delta) % barBeats !== 0) {
        continue;
      }
      const hasInBoundsBeat = list.some((beat) => {
        const target = beat.which - delta;
        return target >= 0 && target <= maxOtherIndex;
      });
      if (!hasInBoundsBeat) {
        continue;
      }
      if (requireSeparation) {
        const offsets = list
          .map((beat) => {
            const clampedTarget = Math.max(
              0,
              Math.min(maxOtherIndex, beat.which - delta),
            );
            return Math.abs(clampedTarget - (syncedOtherIndices[beat.which] ?? 0));
          })
          .sort((a, b) => a - b);
        const medianOffset = offsets[Math.floor(offsets.length / 2)] ?? 0;
        if (medianOffset <= minSyncSeparation) {
          continue;
        }
      }
      if (count > bestCount) {
        bestCount = count;
        bestDelta = delta;
      }
    }
    return bestDelta;
  };

  if (barBeats > 1) {
    if (minSyncSeparation >= 0) {
      const barSeparated = pickFrom(true, true);
      if (barSeparated !== null) {
        return barSeparated;
      }
    }
    const barAligned = pickFrom(false, true);
    if (barAligned !== null) {
      return barAligned;
    }
  }
  if (minSyncSeparation >= 0) {
    const separated = pickFrom(true, false);
    if (separated !== null) {
      return separated;
    }
  }
  return pickFrom(false, false) ?? 0;
}

function clearOctupleExtraFields(beat: BeatWithSim) {
  beat.violet = undefined;
  beat.violetGain = undefined;
  beat.aqua = undefined;
  beat.aquaGain = undefined;
  beat.red = undefined;
  beat.redGain = undefined;
  beat.lime = undefined;
  beat.limeGain = undefined;
}

/**
 * Pairs every beat of `mainBeats` with a beat in `otherBeats` according to the
 * selected alignment mode and applies seam ducking across discontinuous jumps.
 */
function applyDualAlignment(
  mainBeats: BeatWithSim[],
  otherBeats: BeatWithSim[],
  mode: AutocanonizerMixAlignmentMode,
  tuning: AutocanonizerAlignmentTuning = DEFAULT_ALIGNMENT_TUNING,
) {
  for (const beat of mainBeats) {
    beat.pink = undefined;
    beat.pinkGain = undefined;
    beat.gold = undefined;
    beat.goldGain = undefined;
    clearOctupleExtraFields(beat);
  }
  const featuresA = extractTrackBeatFeatures(mainBeats);
  const featuresB = extractTrackBeatFeatures(otherBeats);
  const { indexMap: syncedOtherIndices, matchedMask } = buildCoverSyncIndexMap(
    featuresA,
    featuresB,
    mainBeats.length,
    otherBeats.length,
  );
  const maxOtherIndex = otherBeats.length - 1;
  const barBeats = tuning.barLockEnabled ? tuning.beatsPerBar : 1;
  const sections = new Map<number, BeatWithSim[]>();
  for (const beat of mainBeats) {
    const list = sections.get(beat.section) ?? [];
    list.push(beat);
    sections.set(beat.section, list);
  }

  if (mode === "cover-sync") {
    // Compute Song 1's self-similarity canon first, then project those canon
    // targets onto Song 2 through the DTW cover-sync map so covers canonize
    // across sections rather than playing in unison.
    const mainDistMatrix = calculateNearestNeighbors(mainBeats, tuning);
    foldBySection(mainBeats, mainDistMatrix, tuning);

    for (const [, list] of sections) {
      if (!list.length) {
        continue;
      }
      const counter = new Map<number, number>();
      let matchedCanonCount = 0;
      for (const beat of list) {
        const canonIdx = beat.other.which;
        if (matchedMask[canonIdx]) {
          matchedCanonCount += 1;
        }
        const syncedTarget = syncedOtherIndices[canonIdx] ?? 0;
        const delta = beat.which - syncedTarget;
        counter.set(delta, (counter.get(delta) ?? 0) + 1);
      }
      const bestDelta = pickSectionDelta(
        list,
        counter,
        maxOtherIndex,
        syncedOtherIndices,
        -1,
        barBeats,
      );
      const sectionSolo = matchedCanonCount === 0;
      for (const beat of list) {
        const rawIdx = beat.which - bestDelta;
        const inBounds = rawIdx >= 0 && rawIdx <= maxOtherIndex;
        const clampedIdx = Math.max(0, Math.min(maxOtherIndex, rawIdx));
        beat.other = otherBeats[clampedIdx];
        beat.otherGain = !sectionSolo && inBounds ? 1 : 0;
      }
    }
    applyOtherSeamDucking(mainBeats);
    return;
  }

  // Section Fold mode: match each beat in Song 1 to its closest non-unison
  // beat in Song 2 using cover-normalized features, then fold by section.
  const exclusionRadius = Math.min(4, Math.floor((otherBeats.length - 1) / 4));
  for (let i = 0; i < mainBeats.length; i += 1) {
    const beat = mainBeats[i];
    const featA = featuresA[i];
    const syncedIndex = syncedOtherIndices[i] ?? 0;
    const findBest = (enforceExclusion: boolean) => {
      let best: BeatWithSim | null = null;
      let bestDist = Number.POSITIVE_INFINITY;
      for (let j = 0; j < otherBeats.length; j += 1) {
        if (enforceExclusion && Math.abs(j - syncedIndex) <= exclusionRadius) {
          continue;
        }
        const other = otherBeats[j];
        const barPenalty =
          beat.indexInParent === other.indexInParent
            ? 0
            : SECTION_FOLD_BAR_MISMATCH_PENALTY;
        const dist = computeCoverBeatDistance(featA, featuresB[j]) + barPenalty;
        if (dist < bestDist) {
          bestDist = dist;
          best = other;
        }
      }
      return { best, bestDist };
    };

    let result = findBest(true);
    if (!result.best) {
      result = findBest(false);
    }
    beat.sim = result.best ?? undefined;
    beat.simDistance = Number.isFinite(result.bestDist)
      ? result.bestDist
      : undefined;
  }

  for (const [, list] of sections) {
    if (!list.length) {
      continue;
    }
    const counter = new Map<number, number>();
    for (const beat of list) {
      if (!beat.sim) {
        continue;
      }
      const delta = beat.which - beat.sim.which;
      counter.set(delta, (counter.get(delta) ?? 0) + 1);
    }
    const bestDelta = pickSectionDelta(
      list,
      counter,
      maxOtherIndex,
      syncedOtherIndices,
      exclusionRadius,
      barBeats,
    );
    for (const beat of list) {
      const clampedIdx = Math.max(
        0,
        Math.min(maxOtherIndex, beat.which - bestDelta),
      );
      beat.other = otherBeats[clampedIdx];
      beat.otherGain = 1;
    }
  }
  applyOtherSeamDucking(mainBeats);
}

/**
 * Configures 4-voice quad canon targets on `mainBeats`:
 * - Blue: Song 1 straight (`beat`)
 * - Green: Song 1's own vanilla canon (`beat.other`)
 * - Pink: Song 2 synced to Song 1 via DTW (`beat.pink`)
 * - Gold: Song 2 canon branch (`beat.gold`), either synced to Green's section
 *   jumps or following Song 2's independent vanilla canon.
 */
function applyQuadAlignment(
  mainBeats: BeatWithSim[],
  otherBeats: BeatWithSim[],
  branchMode: AutocanonizerQuadBranchMode,
  tuning: AutocanonizerAlignmentTuning = DEFAULT_ALIGNMENT_TUNING,
) {
  for (const beat of mainBeats) {
    clearOctupleExtraFields(beat);
  }
  const featuresA = extractTrackBeatFeatures(mainBeats);
  const featuresB = extractTrackBeatFeatures(otherBeats);
  const { indexMap: syncedOtherIndices, matchedMask } = buildCoverSyncIndexMap(
    featuresA,
    featuresB,
    mainBeats.length,
    otherBeats.length,
  );
  const maxOtherIndex = otherBeats.length - 1;
  const barBeats = tuning.barLockEnabled ? tuning.beatsPerBar : 1;

  // Song 1 plays its own vanilla autocanonizer (Blue + Green).
  if (tuning.staggeredRoundEnabled) {
    const mainDurations = tuning.tempoSpreadEnabled
      ? computeSectionMedianDurations(mainBeats)
      : null;
    const stepBeats = Math.max(2, tuning.beatsPerBar) * tuning.roundStepBars;
    assignStaggeredVoiceLane(
      mainBeats,
      stepBeats,
      tuning.tempoSpreadEnabled,
      mainDurations,
      (b) => b.other,
      (b, target, gain) => {
        b.other = target;
        b.otherGain = gain;
      },
      (b, gain) => {
        if (b.otherGain > 0) {
          b.otherGain = gain;
        }
      },
    );
  } else {
    const mainDurations = tuning.tempoSpreadEnabled
      ? computeSectionMedianDurations(mainBeats)
      : null;
    const mainDistMatrix = calculateNearestNeighbors(
      mainBeats,
      tuning,
      null,
      mainDurations,
    );
    foldBySection(mainBeats, mainDistMatrix, tuning, mainDurations);
  }

  // Pink stays structurally synced to Song 1's Blue cursor, muting during unmatched sections.
  for (let i = 0; i < mainBeats.length; i += 1) {
    const beat = mainBeats[i];
    beat.pink = otherBeats[syncedOtherIndices[i] ?? 0];
    beat.pinkGain = matchedMask[i] ? 1 : 0;
  }
  applyStreamSeamDucking(
    mainBeats,
    (beat) => beat.pink,
    (beat, gain) => {
      if ((beat.pinkGain ?? 0) > 0) {
        beat.pinkGain = gain;
      }
    },
  );

  if (branchMode === "synced") {
    const sections = groupBeatsBySection(mainBeats);
    projectSectionBranchToOtherSong(
      mainBeats,
      sections,
      otherBeats,
      syncedOtherIndices,
      matchedMask,
      maxOtherIndex,
      (beat) => beat.other,
      (beat) => beat.otherGain,
      (beat) => beat.gold,
      (beat, target, gain) => {
        beat.gold = target;
        beat.goldGain = gain;
      },
      (beat, gain) => {
        if ((beat.goldGain ?? 0) > 0) {
          beat.goldGain = gain;
        }
      },
      barBeats,
    );
  } else {
    // Independent mode: Song 2 builds its own vanilla canon and Gold follows it.
    if (tuning.staggeredRoundEnabled) {
      const otherDurations = tuning.tempoSpreadEnabled
        ? computeSectionMedianDurations(otherBeats)
        : null;
      const stepBeats = Math.max(2, tuning.beatsPerBar) * tuning.roundStepBars;
      assignStaggeredVoiceLane(
        otherBeats,
        stepBeats,
        tuning.tempoSpreadEnabled,
        otherDurations,
        (b) => b.other,
        (b, target, gain) => {
          b.other = target;
          b.otherGain = gain;
        },
        (b, gain) => {
          if (b.otherGain > 0) {
            b.otherGain = gain;
          }
        },
      );
    } else {
      const otherDurations = tuning.tempoSpreadEnabled
        ? computeSectionMedianDurations(otherBeats)
        : null;
      const otherDistMatrix = calculateNearestNeighbors(
        otherBeats,
        tuning,
        null,
        otherDurations,
      );
      foldBySection(otherBeats, otherDistMatrix, tuning, otherDurations);
    }
    for (const beat of mainBeats) {
      beat.gold = beat.pink?.other ?? otherBeats[0];
      beat.goldGain = beat.pinkGain ?? 1;
    }
    applyStreamSeamDucking(
      mainBeats,
      (beat) => beat.gold,
      (beat, gain) => {
        if ((beat.goldGain ?? 0) > 0) {
          beat.goldGain = gain;
        }
      },
    );
  }
}

/**
 * Configures 8-voice octuple (4+4) canon targets on `mainBeats`:
 * - Song 1: Blue (`beat`), Green (`beat.other`), Violet (`beat.violet`), Aqua (`beat.aqua`)
 * - Song 2: Pink (DTW-synced to Blue), Gold (`beat.gold`), Red (`beat.red`), Lime (`beat.lime`)
 */
function applyOctupleAlignment(
  mainBeats: BeatWithSim[],
  otherBeats: BeatWithSim[],
  branchMode: AutocanonizerQuadBranchMode,
  tuning: AutocanonizerAlignmentTuning = DEFAULT_ALIGNMENT_TUNING,
) {
  const featuresA = extractTrackBeatFeatures(mainBeats);
  const featuresB = extractTrackBeatFeatures(otherBeats);
  const { indexMap: syncedOtherIndices, matchedMask } = buildCoverSyncIndexMap(
    featuresA,
    featuresB,
    mainBeats.length,
    otherBeats.length,
  );
  const maxOtherIndex = otherBeats.length - 1;
  const barBeats = tuning.barLockEnabled ? tuning.beatsPerBar : 1;

  // Song 1 plays its own 4-voice canon (Blue + Green + Violet + Aqua).
  const runFourVoiceTrackCanon = (trackBeats: BeatWithSim[]) => {
    const durations = tuning.tempoSpreadEnabled
      ? computeSectionMedianDurations(trackBeats)
      : null;
    if (tuning.staggeredRoundEnabled) {
      const stepBeats = Math.max(2, tuning.beatsPerBar) * tuning.roundStepBars;
      assignStaggeredVoiceLane(
        trackBeats,
        stepBeats,
        tuning.tempoSpreadEnabled,
        durations,
        (b) => b.other,
        (b, target, gain) => {
          b.other = target;
          b.otherGain = gain;
        },
        (b, gain) => {
          if (b.otherGain > 0) {
            b.otherGain = gain;
          }
        },
      );
      assignStaggeredVoiceLane(
        trackBeats,
        stepBeats * 2,
        tuning.tempoSpreadEnabled,
        durations,
        (b) => b.violet,
        (b, target, gain) => {
          b.violet = target;
          b.violetGain = gain;
        },
        (b, gain) => {
          if ((b.violetGain ?? 0) > 0) {
            b.violetGain = gain;
          }
        },
      );
      assignStaggeredVoiceLane(
        trackBeats,
        stepBeats * 3,
        tuning.tempoSpreadEnabled,
        durations,
        (b) => b.aqua,
        (b, target, gain) => {
          b.aqua = target;
          b.aquaGain = gain;
        },
        (b, gain) => {
          if ((b.aquaGain ?? 0) > 0) {
            b.aquaGain = gain;
          }
        },
      );
      return;
    }

    const distMatrix = calculateNearestNeighbors(
      trackBeats,
      tuning,
      null,
      durations,
    );
    foldBySection(trackBeats, distMatrix, tuning, durations);
    const useOffsetExclusion =
      tuning.phraseMatchEnabled || tuning.tempoSpreadEnabled;
    const minGap = Math.max(2, tuning.beatsPerBar);
    const otherAcc = {
      getTarget: (b: BeatWithSim) => (b.other !== b ? b.other : undefined),
      getGain: (b: BeatWithSim) => b.otherGain,
    };
    const violetAcc = {
      getTarget: (b: BeatWithSim) => b.violet,
      getGain: (b: BeatWithSim) => b.violetGain ?? 0,
    };
    assignRunnerUpBranches(
      trackBeats,
      distMatrix,
      [
        {
          minSections: useOffsetExclusion ? 1 : 3,
          requiresPriorActive: false,
          isExcluded: (beat, cand) =>
            cand.section === beat.section || cand.section === beat.other.section,
          getUsedDeltas: useOffsetExclusion
            ? (list) => collectUsedSectionDeltas(list, [otherAcc])
            : undefined,
          minGapBeats: minGap,
          getTarget: (beat) => beat.violet,
          getGain: (beat) => beat.violetGain ?? 0,
          assign: (beat, target, gain) => {
            beat.violet = target;
            beat.violetGain = gain;
          },
          setGain: (beat, gain) => {
            beat.violetGain = gain;
          },
        },
        {
          minSections: useOffsetExclusion ? 1 : 4,
          requiresPriorActive: !useOffsetExclusion,
          hasPriorActive: (list) => list.some((b) => (b.violetGain ?? 0) > 0),
          isExcluded: (beat, cand) =>
            cand.section === beat.section ||
            cand.section === beat.other.section ||
            cand.section === beat.violet?.section,
          getUsedDeltas: useOffsetExclusion
            ? (list) => collectUsedSectionDeltas(list, [otherAcc, violetAcc])
            : undefined,
          minGapBeats: minGap,
          getTarget: (beat) => beat.aqua,
          getGain: (beat) => beat.aquaGain ?? 0,
          assign: (beat, target, gain) => {
            beat.aqua = target;
            beat.aquaGain = gain;
          },
          setGain: (beat, gain) => {
            beat.aquaGain = gain;
          },
        },
      ],
      tuning,
      durations,
    );
  };

  runFourVoiceTrackCanon(mainBeats);

  // Pink stays structurally synced to Song 1's Blue cursor, muting during unmatched sections.
  for (let i = 0; i < mainBeats.length; i += 1) {
    const beat = mainBeats[i];
    beat.pink = otherBeats[syncedOtherIndices[i] ?? 0];
    beat.pinkGain = matchedMask[i] ? 1 : 0;
  }
  applyStreamSeamDucking(
    mainBeats,
    (beat) => beat.pink,
    (beat, gain) => {
      if ((beat.pinkGain ?? 0) > 0) {
        beat.pinkGain = gain;
      }
    },
  );

  if (branchMode === "synced") {
    const sections = groupBeatsBySection(mainBeats);
    projectSectionBranchToOtherSong(
      mainBeats,
      sections,
      otherBeats,
      syncedOtherIndices,
      matchedMask,
      maxOtherIndex,
      (beat) => beat.other,
      (beat) => beat.otherGain,
      (beat) => beat.gold,
      (beat, target, gain) => {
        beat.gold = target;
        beat.goldGain = gain;
      },
      (beat, gain) => {
        if ((beat.goldGain ?? 0) > 0) {
          beat.goldGain = gain;
        }
      },
      barBeats,
    );
    projectSectionBranchToOtherSong(
      mainBeats,
      sections,
      otherBeats,
      syncedOtherIndices,
      matchedMask,
      maxOtherIndex,
      (beat) => beat.violet,
      (beat) => beat.violetGain ?? 0,
      (beat) => beat.red,
      (beat, target, gain) => {
        beat.red = target;
        beat.redGain = gain;
      },
      (beat, gain) => {
        if ((beat.redGain ?? 0) > 0) {
          beat.redGain = gain;
        }
      },
      barBeats,
    );
    projectSectionBranchToOtherSong(
      mainBeats,
      sections,
      otherBeats,
      syncedOtherIndices,
      matchedMask,
      maxOtherIndex,
      (beat) => beat.aqua,
      (beat) => beat.aquaGain ?? 0,
      (beat) => beat.lime,
      (beat, target, gain) => {
        beat.lime = target;
        beat.limeGain = gain;
      },
      (beat, gain) => {
        if ((beat.limeGain ?? 0) > 0) {
          beat.limeGain = gain;
        }
      },
      barBeats,
    );
    return;
  }

  // Independent mode: Song 2 builds its own 4-voice canon and Gold/Red/Lime follow it.
  runFourVoiceTrackCanon(otherBeats);

  for (const beat of mainBeats) {
    const pinkGain = beat.pinkGain ?? 0;
    const pinkTarget = beat.pink;
    if (!pinkTarget || pinkGain === 0) {
      beat.gold = otherBeats[0];
      beat.goldGain = 0;
      beat.red = otherBeats[0];
      beat.redGain = 0;
      beat.lime = otherBeats[0];
      beat.limeGain = 0;
      continue;
    }
    beat.gold = pinkTarget.other ?? otherBeats[0];
    beat.goldGain = pinkGain;
    const redTarget = pinkTarget.violet;
    const redSourceGain = pinkTarget.violetGain ?? 0;
    beat.red = redTarget ?? otherBeats[0];
    beat.redGain =
      redTarget && redSourceGain > 0
        ? Math.min(pinkGain, redSourceGain)
        : 0;
    const limeTarget = pinkTarget.aqua;
    const limeSourceGain = pinkTarget.aquaGain ?? 0;
    beat.lime = limeTarget ?? otherBeats[0];
    beat.limeGain =
      limeTarget && limeSourceGain > 0
        ? Math.min(pinkGain, limeSourceGain)
        : 0;
  }

  applyStreamSeamDucking(
    mainBeats,
    (beat) => beat.gold,
    (beat, gain) => {
      if ((beat.goldGain ?? 0) > 0) {
        beat.goldGain = gain;
      }
    },
  );
  applyStreamSeamDucking(
    mainBeats,
    (beat) => beat.red,
    (beat, gain) => {
      if ((beat.redGain ?? 0) > 0) {
        beat.redGain = gain;
      }
    },
  );
  applyStreamSeamDucking(
    mainBeats,
    (beat) => beat.lime,
    (beat, gain) => {
      if ((beat.limeGain ?? 0) > 0) {
        beat.limeGain = gain;
      }
    },
  );
}

/**
 * Groups beats into ordered lists keyed by section index.
 */
function groupBeatsBySection(beats: BeatWithSim[]): Map<number, BeatWithSim[]> {
  const sections = new Map<number, BeatWithSim[]>();
  for (const beat of beats) {
    const list = sections.get(beat.section) ?? [];
    list.push(beat);
    sections.set(beat.section, list);
  }
  return sections;
}

/**
 * Projects a Song 1 section-level canon branch onto matching sections of Song 2
 * via `syncedOtherIndices`, muting unmatched or source-muted sections.
 */
function projectSectionBranchToOtherSong(
  mainBeats: BeatWithSim[],
  sections: Map<number, BeatWithSim[]>,
  otherBeats: BeatWithSim[],
  syncedOtherIndices: number[],
  matchedMask: boolean[],
  maxOtherIndex: number,
  getSourceTarget: (beat: BeatWithSim) => CanonizerBeat | undefined,
  getSourceGain: (beat: BeatWithSim) => number,
  getAssignedTarget: (beat: BeatWithSim) => CanonizerBeat | undefined,
  assignTarget: (beat: BeatWithSim, target: CanonizerBeat, gain: number) => void,
  setGain: (beat: BeatWithSim, gain: number) => void,
  barBeats = 1,
) {
  for (const [, list] of sections) {
    if (!list.length) {
      continue;
    }
    const sourceActive = list.some(
      (b) => Boolean(getSourceTarget(b)) && getSourceGain(b) > 0,
    );
    if (!sourceActive) {
      for (const beat of list) {
        assignTarget(beat, otherBeats[0], 0);
      }
      continue;
    }
    const counter = new Map<number, number>();
    let matchedCanonCount = 0;
    for (const beat of list) {
      const sourceTarget = getSourceTarget(beat);
      if (!sourceTarget) {
        continue;
      }
      const canonIdx = sourceTarget.which;
      if (matchedMask[canonIdx]) {
        matchedCanonCount += 1;
      }
      const syncedTarget = syncedOtherIndices[canonIdx] ?? 0;
      const delta = beat.which - syncedTarget;
      counter.set(delta, (counter.get(delta) ?? 0) + 1);
    }
    const bestDelta = pickSectionDelta(
      list,
      counter,
      maxOtherIndex,
      syncedOtherIndices,
      -1,
      barBeats,
    );
    const sectionSolo = matchedCanonCount === 0;
    for (const beat of list) {
      const rawIdx = beat.which - bestDelta;
      const inBounds = rawIdx >= 0 && rawIdx <= maxOtherIndex;
      const clampedIdx = Math.max(0, Math.min(maxOtherIndex, rawIdx));
      assignTarget(beat, otherBeats[clampedIdx], !sectionSolo && inBounds ? 1 : 0);
    }
  }
  applyStreamSeamDucking(mainBeats, getAssignedTarget, setGain);
}

/**
 * Ducks a voice's gain across non-consecutive beat jumps to soften seams.
 */
function applyStreamSeamDucking(
  beats: BeatWithSim[],
  getTarget: (beat: BeatWithSim) => CanonizerBeat | undefined,
  setGain: (beat: BeatWithSim, gain: number) => void,
) {
  for (const beat of beats) {
    const curTarget = getTarget(beat);
    if (!curTarget) {
      continue;
    }
    const prev = beat.prev as BeatWithSim | null;
    const next = beat.next as BeatWithSim | null;
    const prevTarget = prev ? getTarget(prev) : undefined;
    const nextTarget = next ? getTarget(next) : undefined;
    if (prev && prevTarget && prevTarget.which + 1 !== curTarget.which) {
      setGain(prev, 0.5);
      setGain(beat, 0.5);
    }
    if (next && nextTarget && nextTarget.which - 1 !== curTarget.which) {
      setGain(next, 0.5);
      setGain(beat, 0.5);
    }
  }
}

/**
 * Ducks the secondary voice gain at discontinuous jumps so transitions between
 * non-consecutive beats cross-fade smoothly.
 */
function applyOtherSeamDucking(beats: BeatWithSim[]) {
  applyStreamSeamDucking(
    beats,
    (beat) => beat.other,
    (beat, gain) => {
      if (beat.otherGain > 0) {
        beat.otherGain = gain;
      }
    },
  );
}

function getSectionIndex(beat: QuantumBase) {
  let current: QuantumBase | undefined = beat;
  while (current?.parent) {
    current = current.parent;
  }
  return current?.which ?? 0;
}

/**
 * Computes a directed pairwise beat distance matrix when beat count is within
 * the fast lookup threshold, returning null for very large tracks.
 */
function computeBeatDistanceMatrix(beats: BeatWithSim[]): Float64Array | null {
  const n = beats.length;
  if (n > 4000) {
    return null;
  }
  const matrix = new Float64Array(n * n);
  for (let i = 0; i < n; i += 1) {
    const beat = beats[i];
    for (let j = 0; j < n; j += 1) {
      if (i === j) {
        matrix[i * n + j] = Number.POSITIVE_INFINITY;
      } else {
        matrix[i * n + j] = compareBeats(beat, beats[j]);
      }
    }
  }
  return matrix;
}

function createBeatDistanceLookup(
  beats: BeatWithSim[],
  distMatrix: Float64Array | null,
): (a: BeatWithSim, b: BeatWithSim) => number {
  const n = beats.length;
  return distMatrix
    ? (a, b) => distMatrix[a.which * n + b.which]
    : compareBeats;
}

const MAX_TEMPO_COMPATIBLE_RATIO = 1.18;

/**
 * Computes median beat duration per section so tempo-zone checks remain stable
 * across single expressive beats.
 */
function computeSectionMedianDurations(beats: BeatWithSim[]): Map<number, number> {
  const grouped = new Map<number, number[]>();
  for (const beat of beats) {
    if (beat.duration > 0) {
      const list = grouped.get(beat.section) ?? [];
      list.push(beat.duration);
      grouped.set(beat.section, list);
    }
  }
  const medians = new Map<number, number>();
  for (const [section, durations] of grouped) {
    if (durations.length) {
      medians.set(section, medianNumber(durations));
    }
  }
  return medians;
}

/**
 * Returns true when `beat` and `cand` belong to tempo regions within ±18% BPM.
 */
function isTempoCompatible(
  beat: BeatWithSim,
  cand: BeatWithSim,
  sectionDurations: Map<number, number> | null,
): boolean {
  const durA = sectionDurations?.get(beat.section) ?? beat.duration;
  const durB = sectionDurations?.get(cand.section) ?? cand.duration;
  if (!(durA > 0 && durB > 0)) {
    return true;
  }
  return Math.max(durA, durB) / Math.min(durA, durB) <= MAX_TEMPO_COMPATIBLE_RATIO;
}

function getPhraseScoreMultiplier(
  delta: number,
  tuning: AutocanonizerAlignmentTuning,
): number {
  if (!tuning.phraseMatchEnabled) {
    return 1;
  }
  const absDelta = Math.abs(delta);
  const phraseBeats = tuning.beatsPerBar * tuning.phraseBars;
  if (absDelta % phraseBeats === 0) {
    return 0.85;
  }
  if (absDelta % tuning.beatsPerBar === 0) {
    return 0.95;
  }
  return 1.15;
}

function getSpreadScoreMultiplier(
  delta: number,
  usedDeltas: readonly number[],
  spreadGapBeats: number,
  enabled: boolean,
): number {
  if (!enabled || usedDeltas.length === 0) {
    return 1;
  }
  let minGap = Number.POSITIVE_INFINITY;
  for (const used of usedDeltas) {
    const gap = Math.abs(delta - used);
    if (gap < minGap) {
      minGap = gap;
    }
  }
  if (!Number.isFinite(minGap)) {
    return 1;
  }
  return 1 - 0.08 * Math.min(1, minGap / Math.max(1, spreadGapBeats * 3));
}

function collectPhraseGridDeltas(
  beatsLength: number,
  list: BeatWithSim[],
  tuning: AutocanonizerAlignmentTuning,
): number[] {
  if (
    (!tuning.phraseMatchEnabled && !tuning.tempoSpreadEnabled) ||
    beatsLength <= 1
  ) {
    return [];
  }
  const barBeats = Math.max(2, tuning.beatsPerBar);
  const phraseBeats = barBeats * tuning.phraseBars;
  const out = new Set<number>();
  const addStep = (step: number) => {
    for (let offset = step; offset < beatsLength; offset += step) {
      for (const sign of [-1, 1]) {
        const d = sign * offset;
        let inBoundsCount = 0;
        for (const beat of list) {
          const idx = beat.which - d;
          if (idx >= 0 && idx < beatsLength) {
            inBoundsCount += 1;
          }
        }
        if (inBoundsCount * 2 >= list.length) {
          out.add(d);
        }
      }
    }
  };
  addStep(phraseBeats);
  if (out.size < 16 || tuning.tempoSpreadEnabled) {
    addStep(barBeats);
  }
  return [...out];
}

function computeSectionVoiceDelta(
  list: BeatWithSim[],
  getTarget: (beat: BeatWithSim) => CanonizerBeat | undefined,
  getGain: (beat: BeatWithSim) => number,
): number | null {
  for (const beat of list) {
    if (getGain(beat) <= 0) {
      continue;
    }
    const target = getTarget(beat);
    if (target) {
      return beat.which - target.which;
    }
  }
  return null;
}

function collectUsedSectionDeltas(
  list: BeatWithSim[],
  accessors: ReadonlyArray<{
    getTarget: (beat: BeatWithSim) => CanonizerBeat | undefined;
    getGain: (beat: BeatWithSim) => number;
  }>,
): number[] {
  const used = [0];
  for (const acc of accessors) {
    const d = computeSectionVoiceDelta(list, acc.getTarget, acc.getGain);
    if (d !== null) {
      used.push(d);
    }
  }
  return used;
}

function computeSpreadMinGapForSection(
  beats: BeatWithSim[],
  list: BeatWithSim[],
  voiceCount: number,
  tuning: AutocanonizerAlignmentTuning,
  sectionDurations: Map<number, number> | null,
): number {
  const barBeats = Math.max(2, tuning.beatsPerBar);
  if (!tuning.tempoSpreadEnabled) {
    return barBeats;
  }
  const ref = list[0];
  let compatibleBeats = 0;
  for (const b of beats) {
    if (isTempoCompatible(ref, b, sectionDurations)) {
      compatibleBeats += 1;
    }
  }
  const desiredBars = Math.floor(
    compatibleBeats / (barBeats * Math.max(8, voiceCount + 1)),
  );
  return Math.max(barBeats, Math.min(barBeats * 4, desiredBars * barBeats));
}

function assignStaggeredVoiceLane(
  beats: BeatWithSim[],
  lagBeats: number,
  tempoSpreadEnabled: boolean,
  sectionDurations: Map<number, number> | null,
  getTarget: (beat: BeatWithSim) => CanonizerBeat | undefined,
  assign: (beat: BeatWithSim, target: CanonizerBeat, gain: number) => void,
  setGain: (beat: BeatWithSim, gain: number) => void,
) {
  for (let i = 0; i < beats.length; i += 1) {
    const beat = beats[i];
    const targetIdx = i - lagBeats;
    if (targetIdx < 0) {
      assign(beat, beat, 0);
      continue;
    }
    const target = beats[targetIdx];
    const compatible =
      !tempoSpreadEnabled || isTempoCompatible(beat, target, sectionDurations);
    assign(beat, target, compatible ? 1 : 0);
  }
  applyStreamSeamDucking(beats, getTarget, setGain);
}

/**
 * Configures voices 2–`voiceCount` as a fixed trailing bar cascade behind
 * Main (`+1×`, `+2×`, `+3×` ... `roundStepBars` measures), holding each voice
 * silent until Main passes its entry beat (and masking incompatible tempos
 * when `tempoSpreadEnabled` is enabled).
 */
function applyStaggeredRoundAlignment(
  beats: BeatWithSim[],
  voiceCount: AutocanonizerSingleVoiceCount,
  tuning: AutocanonizerAlignmentTuning,
) {
  const stepBeats = Math.max(2, tuning.beatsPerBar) * tuning.roundStepBars;
  const sectionDurations = tuning.tempoSpreadEnabled
    ? computeSectionMedianDurations(beats)
    : null;

  assignStaggeredVoiceLane(
    beats,
    stepBeats,
    tuning.tempoSpreadEnabled,
    sectionDurations,
    (b) => b.other,
    (b, target, gain) => {
      b.other = target;
      b.otherGain = gain;
    },
    (b, gain) => {
      if (b.otherGain > 0) {
        b.otherGain = gain;
      }
    },
  );

  const extraLanes: ReadonlyArray<{
    minVoices: number;
    lagMultiplier: number;
    getTarget: (b: BeatWithSim) => CanonizerBeat | undefined;
    assign: (b: BeatWithSim, target: CanonizerBeat, gain: number) => void;
    clear: (b: BeatWithSim) => void;
    setGain: (b: BeatWithSim, gain: number) => void;
  }> = [
    {
      minVoices: 3,
      lagMultiplier: 2,
      getTarget: (b) => b.gold,
      assign: (b, target, gain) => {
        b.gold = target;
        b.goldGain = gain;
      },
      clear: (b) => {
        b.gold = undefined;
        b.goldGain = undefined;
      },
      setGain: (b, gain) => {
        if ((b.goldGain ?? 0) > 0) b.goldGain = gain;
      },
    },
    {
      minVoices: 4,
      lagMultiplier: 3,
      getTarget: (b) => b.pink,
      assign: (b, target, gain) => {
        b.pink = target;
        b.pinkGain = gain;
      },
      clear: (b) => {
        b.pink = undefined;
        b.pinkGain = undefined;
      },
      setGain: (b, gain) => {
        if ((b.pinkGain ?? 0) > 0) b.pinkGain = gain;
      },
    },
    {
      minVoices: 5,
      lagMultiplier: 4,
      getTarget: (b) => b.violet,
      assign: (b, target, gain) => {
        b.violet = target;
        b.violetGain = gain;
      },
      clear: (b) => {
        b.violet = undefined;
        b.violetGain = undefined;
      },
      setGain: (b, gain) => {
        if ((b.violetGain ?? 0) > 0) b.violetGain = gain;
      },
    },
    {
      minVoices: 6,
      lagMultiplier: 5,
      getTarget: (b) => b.red,
      assign: (b, target, gain) => {
        b.red = target;
        b.redGain = gain;
      },
      clear: (b) => {
        b.red = undefined;
        b.redGain = undefined;
      },
      setGain: (b, gain) => {
        if ((b.redGain ?? 0) > 0) b.redGain = gain;
      },
    },
    {
      minVoices: 7,
      lagMultiplier: 6,
      getTarget: (b) => b.lime,
      assign: (b, target, gain) => {
        b.lime = target;
        b.limeGain = gain;
      },
      clear: (b) => {
        b.lime = undefined;
        b.limeGain = undefined;
      },
      setGain: (b, gain) => {
        if ((b.limeGain ?? 0) > 0) b.limeGain = gain;
      },
    },
    {
      minVoices: 8,
      lagMultiplier: 7,
      getTarget: (b) => b.aqua,
      assign: (b, target, gain) => {
        b.aqua = target;
        b.aquaGain = gain;
      },
      clear: (b) => {
        b.aqua = undefined;
        b.aquaGain = undefined;
      },
      setGain: (b, gain) => {
        if ((b.aquaGain ?? 0) > 0) b.aquaGain = gain;
      },
    },
  ];

  for (const lane of extraLanes) {
    if (voiceCount >= lane.minVoices) {
      assignStaggeredVoiceLane(
        beats,
        stepBeats * lane.lagMultiplier,
        tuning.tempoSpreadEnabled,
        sectionDurations,
        lane.getTarget,
        lane.assign,
        lane.setGain,
      );
    } else {
      for (const beat of beats) {
        lane.clear(beat);
      }
    }
  }
}

function calculateNearestNeighbors(
  beats: BeatWithSim[],
  tuning: AutocanonizerAlignmentTuning = DEFAULT_ALIGNMENT_TUNING,
  cachedDistMatrix: Float64Array | null = null,
  sectionDurations: Map<number, number> | null = null,
): Float64Array | null {
  const n = beats.length;
  const distMatrix =
    cachedDistMatrix && cachedDistMatrix.length === n * n
      ? cachedDistMatrix
      : n <= 4000
        ? new Float64Array(n * n)
        : null;
  const hasCached = Boolean(cachedDistMatrix && cachedDistMatrix.length === n * n);
  for (let i = 0; i < n; i += 1) {
    const beat = beats[i];
    let best: BeatWithSim | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let j = 0; j < n; j += 1) {
      const other = beats[j];
      if (beat === other) {
        if (distMatrix && !hasCached) {
          distMatrix[i * n + j] = Number.POSITIVE_INFINITY;
        }
        continue;
      }
      const distance =
        hasCached && distMatrix
          ? distMatrix[i * n + j]
          : compareBeats(beat, other);
      if (distMatrix && !hasCached) {
        distMatrix[i * n + j] = distance;
      }
      if (
        tuning.barLockEnabled &&
        Math.abs(beat.which - other.which) % tuning.beatsPerBar !== 0
      ) {
        continue;
      }
      if (
        tuning.tempoSpreadEnabled &&
        !isTempoCompatible(beat, other, sectionDurations)
      ) {
        continue;
      }
      if (distance > 0 && distance < bestDistance) {
        bestDistance = distance;
        best = other;
      }
    }
    beat.sim = best ?? undefined;
    beat.simDistance = Number.isFinite(bestDistance) ? bestDistance : undefined;
  }
  return distMatrix;
}

function compareBeats(a: BeatWithSim, b: BeatWithSim) {
  if (!a.overlappingSegments.length || !b.overlappingSegments.length) {
    return Number.POSITIVE_INFINITY;
  }
  let sum = 0;
  for (let i = 0; i < a.overlappingSegments.length; i += 1) {
    const seg1 = a.overlappingSegments[i];
    const seg2 = b.overlappingSegments[i];
    const distance = seg2 ? segmentDistance(seg1, seg2) : 100;
    sum += distance;
  }
  const parentDistance = a.indexInParent === b.indexInParent ? 0 : 100;
  return sum / a.overlappingSegments.length + parentDistance;
}

function segmentDistance(a: Segment, b: Segment) {
  const timbre = euclideanDistance(a.timbre, b.timbre) * TIMBRE_WEIGHT;
  const pitch = euclideanDistance(a.pitches, b.pitches) * PITCH_WEIGHT;
  const loudStart = Math.abs(a.loudness_start - b.loudness_start) * LOUD_START_WEIGHT;
  const loudMax = Math.abs(a.loudness_max - b.loudness_max) * LOUD_MAX_WEIGHT;
  const duration = Math.abs(a.duration - b.duration) * DURATION_WEIGHT;
  const confidence = Math.abs(a.confidence - b.confidence) * CONFIDENCE_WEIGHT;
  return timbre + pitch + loudStart + loudMax + duration + confidence;
}

function euclideanDistance(v1: number[], v2: number[]) {
  let sum = 0;
  const len = Math.min(v1.length, v2.length);
  for (let i = 0; i < len; i += 1) {
    const delta = v2[i] - v1[i];
    sum += delta * delta;
  }
  return Math.sqrt(sum);
}

function foldBySection(
  beats: BeatWithSim[],
  distMatrix: Float64Array | null = null,
  tuning: AutocanonizerAlignmentTuning = DEFAULT_ALIGNMENT_TUNING,
  sectionDurations: Map<number, number> | null = null,
) {
  const sections = new Map<number, BeatWithSim[]>();
  for (const beat of beats) {
    const list = sections.get(beat.section) ?? [];
    list.push(beat);
    sections.set(beat.section, list);
  }
  const getDistance = createBeatDistanceLookup(beats, distMatrix);
  for (const [, list] of sections) {
    if (!list.length) {
      continue;
    }
    const counter = new Map<number, number>();
    for (const beat of list) {
      if (!beat.sim) {
        continue;
      }
      const delta = beat.which - beat.sim.which;
      if (delta === 0) {
        continue;
      }
      if (
        tuning.barLockEnabled &&
        Math.abs(delta) % tuning.beatsPerBar !== 0
      ) {
        continue;
      }
      if (
        tuning.tempoSpreadEnabled &&
        !isTempoCompatible(beat, beat.sim as BeatWithSim, sectionDurations)
      ) {
        continue;
      }
      counter.set(delta, (counter.get(delta) ?? 0) + 1);
    }
    let bestDelta = 0;
    if (tuning.phraseMatchEnabled) {
      const candidateDeltas = new Set<number>(counter.keys());
      for (const gridDelta of collectPhraseGridDeltas(
        beats.length,
        list,
        tuning,
      )) {
        if (gridDelta !== 0) {
          candidateDeltas.add(gridDelta);
        }
      }
      let bestScore = Number.POSITIVE_INFINITY;
      for (const requireFull of [true, false]) {
        for (const delta of candidateDeltas) {
          const dists: number[] = [];
          let tempoCompatibleCount = 0;
          for (const beat of list) {
            const otherIndex = beat.which - delta;
            if (otherIndex >= 0 && otherIndex < beats.length) {
              const target = beats[otherIndex];
              if (
                !tuning.tempoSpreadEnabled ||
                isTempoCompatible(beat, target, sectionDurations)
              ) {
                tempoCompatibleCount += 1;
              }
              const d = getDistance(beat, target);
              if (Number.isFinite(d)) {
                dists.push(d);
              }
            }
          }
          if (
            dists.length === 0 ||
            (requireFull
              ? dists.length < list.length
              : dists.length * 2 < list.length) ||
            (tuning.tempoSpreadEnabled &&
              tempoCompatibleCount * 2 < dists.length)
          ) {
            continue;
          }
          const score =
            medianNumber(dists) * getPhraseScoreMultiplier(delta, tuning);
          if (score < bestScore) {
            bestScore = score;
            bestDelta = delta;
          }
        }
        if (bestDelta !== 0) {
          break;
        }
      }
    } else {
      let bestCount = -1;
      for (const [delta, count] of counter) {
        if (count > bestCount) {
          bestCount = count;
          bestDelta = delta;
        }
      }
    }
    for (const beat of list) {
      const otherIndex = beat.which - bestDelta;
      if (otherIndex >= 0 && otherIndex < beats.length) {
        beat.other = beats[otherIndex];
      } else {
        beat.other = beat;
      }
      beat.otherGain = 1;
    }
  }
  applyOtherSeamDucking(beats);
}

/**
 * Returns the median of a non-empty numeric array.
 */
function medianNumber(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Selects a runner-up section match for one section of beats, excluding any
 * sections (or offset bands in phrase-match / tempo-spread mode) already claimed
 * by prior voices, and applies either the global or section-local quality gate.
 */
function assignRunnerUpSectionVoice(
  beats: BeatWithSim[],
  list: BeatWithSim[],
  trackMedianSimDist: number,
  isSectionExcluded: (beat: BeatWithSim, cand: BeatWithSim) => boolean,
  assign: (beat: BeatWithSim, target: CanonizerBeat, gain: number) => void,
  getDistance: (a: BeatWithSim, b: BeatWithSim) => number = compareBeats,
  tuning: AutocanonizerAlignmentTuning = DEFAULT_ALIGNMENT_TUNING,
  getUsedDeltas?: (list: BeatWithSim[]) => number[],
  minGapBeats = tuning.beatsPerBar,
  sectionDurations: Map<number, number> | null = null,
) {
  const sectionOtherDists: number[] = [];
  for (const beat of list) {
    if (beat.other !== beat) {
      const d = getDistance(beat, beat.other as BeatWithSim);
      if (Number.isFinite(d)) {
        sectionOtherDists.push(d);
      }
    }
  }
  const sectionOtherDist = sectionOtherDists.length
    ? medianNumber(sectionOtherDists)
    : trackMedianSimDist;
  const usedDeltas = getUsedDeltas ? getUsedDeltas(list) : null;

  const counter = new Map<number, number>();
  for (const beat of list) {
    let bestCand: BeatWithSim | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const cand of beats) {
      if (cand === beat) {
        continue;
      }
      if (
        tuning.barLockEnabled &&
        Math.abs(beat.which - cand.which) % tuning.beatsPerBar !== 0
      ) {
        continue;
      }
      if (
        tuning.tempoSpreadEnabled &&
        !isTempoCompatible(beat, cand, sectionDurations)
      ) {
        continue;
      }
      if (!usedDeltas && isSectionExcluded(beat, cand)) {
        continue;
      }
      const dist = getDistance(beat, cand);
      if (Number.isFinite(dist) && dist >= 0 && dist < bestDist) {
        bestDist = dist;
        bestCand = cand;
      }
    }
    if (bestCand) {
      const delta = beat.which - bestCand.which;
      counter.set(delta, (counter.get(delta) ?? 0) + 1);
    }
  }

  let bestDelta: number | null = null;
  const useScoredGridSelection =
    tuning.phraseMatchEnabled || tuning.tempoSpreadEnabled;
  if (useScoredGridSelection) {
    const candidateDeltas = new Set<number>(counter.keys());
    for (const gridDelta of collectPhraseGridDeltas(
      beats.length,
      list,
      tuning,
    )) {
      candidateDeltas.add(gridDelta);
    }
    const barLockOnly = tuning.barLockEnabled || tuning.tempoSpreadEnabled;
    const minSeparation = Math.max(2, minGapBeats);
    for (const enforceGap of usedDeltas
      ? [minSeparation, Math.max(2, tuning.beatsPerBar)]
      : [0]) {
      let bestScore = Number.POSITIVE_INFINITY;
      for (const requireFull of [true, false]) {
        for (const delta of candidateDeltas) {
          if (delta === 0) {
            continue;
          }
          if (barLockOnly && Math.abs(delta) % tuning.beatsPerBar !== 0) {
            continue;
          }
          if (
            usedDeltas &&
            usedDeltas.some((used) => Math.abs(delta - used) < enforceGap)
          ) {
            continue;
          }
          let inBoundsCount = 0;
          let distinctCount = 0;
          let tempoCompatibleCount = 0;
          const dists: number[] = [];
          for (const beat of list) {
            const rawIdx = beat.which - delta;
            if (rawIdx >= 0 && rawIdx < beats.length) {
              inBoundsCount += 1;
              const target = beats[rawIdx];
              if (!isSectionExcluded(beat, target)) {
                distinctCount += 1;
              }
              if (
                !tuning.tempoSpreadEnabled ||
                isTempoCompatible(beat, target, sectionDurations)
              ) {
                tempoCompatibleCount += 1;
              }
              const d = getDistance(beat, target);
              if (Number.isFinite(d)) {
                dists.push(d);
              }
            }
          }
          if (
            inBoundsCount === 0 ||
            (requireFull
              ? inBoundsCount < list.length
              : inBoundsCount * 2 < list.length) ||
            (!usedDeltas && distinctCount * 2 <= inBoundsCount) ||
            (tuning.tempoSpreadEnabled &&
              tempoCompatibleCount * 2 < inBoundsCount) ||
            dists.length === 0
          ) {
            continue;
          }
          const score =
            medianNumber(dists) *
            getPhraseScoreMultiplier(delta, tuning) *
            getSpreadScoreMultiplier(
              delta,
              usedDeltas ?? [],
              minSeparation,
              tuning.tempoSpreadEnabled,
            );
          if (score < bestScore) {
            bestScore = score;
            bestDelta = delta;
          }
        }
        if (bestDelta !== null) {
          break;
        }
      }
      if (bestDelta !== null) {
        break;
      }
    }
  } else {
    let bestCount = -1;
    for (const [delta, count] of counter) {
      if (delta === 0) {
        continue;
      }
      if (
        tuning.barLockEnabled &&
        Math.abs(delta) % tuning.beatsPerBar !== 0
      ) {
        continue;
      }
      let inBoundsCount = 0;
      let distinctCount = 0;
      for (const beat of list) {
        const rawIdx = beat.which - delta;
        if (rawIdx >= 0 && rawIdx < beats.length) {
          inBoundsCount += 1;
          const target = beats[rawIdx];
          if (!isSectionExcluded(beat, target)) {
            distinctCount += 1;
          }
        }
      }
      if (
        inBoundsCount === 0 ||
        inBoundsCount * 2 < list.length ||
        distinctCount * 2 <= inBoundsCount
      ) {
        continue;
      }
      if (count > bestCount) {
        bestCount = count;
        bestDelta = delta;
      }
    }
  }

  if (bestDelta === null) {
    for (const beat of list) {
      assign(beat, beat, 0);
    }
    return;
  }

  const candDists: number[] = [];
  for (const beat of list) {
    const rawIdx = beat.which - bestDelta;
    if (rawIdx >= 0 && rawIdx < beats.length) {
      const d = getDistance(beat, beats[rawIdx]);
      if (Number.isFinite(d)) {
        candDists.push(d);
      }
    }
  }
  const sectionCandDist = candDists.length
    ? medianNumber(candDists)
    : Number.POSITIVE_INFINITY;
  const localBase = Number.isFinite(sectionOtherDist)
    ? sectionOtherDist
    : trackMedianSimDist;
  const maxAcceptableDist = tuning.localQualityGateEnabled
    ? useScoredGridSelection
      ? localBase * 1.75 + 25
      : localBase * 1.5 + 20
    : useScoredGridSelection
      ? Math.min(sectionOtherDist * 1.75 + 20, trackMedianSimDist * 2.0 + 25)
      : Math.min(sectionOtherDist * 1.5 + 15, trackMedianSimDist * 1.75 + 20);
  const acceptMatch =
    Number.isFinite(sectionCandDist) && sectionCandDist <= maxAcceptableDist;

  for (const beat of list) {
    const rawIdx = beat.which - bestDelta;
    const inBounds = rawIdx >= 0 && rawIdx < beats.length;
    const clampedIdx = Math.max(0, Math.min(beats.length - 1, rawIdx));
    const target = beats[clampedIdx];
    const tempoOk =
      !tuning.tempoSpreadEnabled ||
      isTempoCompatible(beat, target, sectionDurations);
    assign(beat, target, acceptMatch && inBounds && tempoOk ? 1 : 0);
  }
}

type RunnerUpBranchSpec = {
  minSections: number;
  requiresPriorActive: boolean;
  hasPriorActive?: (sectionBeats: BeatWithSim[]) => boolean;
  isExcluded: (beat: BeatWithSim, cand: BeatWithSim) => boolean;
  getUsedDeltas?: (sectionBeats: BeatWithSim[]) => number[];
  minGapBeats?: number | ((sectionBeats: BeatWithSim[]) => number);
  getTarget: (beat: BeatWithSim) => CanonizerBeat | undefined;
  getGain: (beat: BeatWithSim) => number;
  assign: (beat: BeatWithSim, target: CanonizerBeat, gain: number) => void;
  setGain: (beat: BeatWithSim, gain: number) => void;
};

/**
 * Assigns an ordered sequence of runner-up section branches onto `beats`,
 * reusing a cached pairwise beat distance matrix and applying seam ducking.
 */
function assignRunnerUpBranches(
  beats: BeatWithSim[],
  distMatrix: Float64Array | null,
  passes: RunnerUpBranchSpec[],
  tuning: AutocanonizerAlignmentTuning = DEFAULT_ALIGNMENT_TUNING,
  sectionDurations: Map<number, number> | null = null,
) {
  const sections = groupBeatsBySection(beats);
  const allSimDists: number[] = [];
  for (const beat of beats) {
    if (beat.simDistance !== undefined && Number.isFinite(beat.simDistance)) {
      allSimDists.push(beat.simDistance);
    }
  }
  const trackMedianSimDist = allSimDists.length
    ? medianNumber(allSimDists)
    : Number.POSITIVE_INFINITY;
  const getDistance = createBeatDistanceLookup(beats, distMatrix);

  for (const pass of passes) {
    if (sections.size < pass.minSections) {
      for (const beat of beats) {
        pass.assign(beat, beat, 0);
      }
      continue;
    }
    for (const [, list] of sections) {
      if (!list.length) {
        continue;
      }
      if (
        pass.requiresPriorActive &&
        pass.hasPriorActive &&
        !pass.hasPriorActive(list)
      ) {
        for (const beat of list) {
          pass.assign(beat, beat, 0);
        }
        continue;
      }
      const gapBeats =
        typeof pass.minGapBeats === "function"
          ? pass.minGapBeats(list)
          : (pass.minGapBeats ?? tuning.beatsPerBar);
      assignRunnerUpSectionVoice(
        beats,
        list,
        trackMedianSimDist,
        pass.isExcluded,
        pass.assign,
        getDistance,
        tuning,
        pass.getUsedDeltas,
        gapBeats,
        sectionDurations,
      );
    }
    applyStreamSeamDucking(beats, pass.getTarget, (beat, gain) => {
      if (pass.getGain(beat) > 0) {
        pass.setGain(beat, gain);
      }
    });
  }
}

/**
 * Configures runner-up single-song voices 3–8 (`gold`, `pink`, `violet`,
 * `red`, `lime`, `aqua`) by picking each section's distinct runner-up matches,
 * or phrase/tempo-spread bar matches when enabled.
 */
function applyMultiVoiceAlignment(
  beats: BeatWithSim[],
  voiceCount: AutocanonizerSingleVoiceCount,
  distMatrix: Float64Array | null = null,
  tuning: AutocanonizerAlignmentTuning = DEFAULT_ALIGNMENT_TUNING,
  sectionDurations: Map<number, number> | null = null,
) {
  if (voiceCount < 3) {
    return;
  }
  const useOffsetExclusion =
    tuning.phraseMatchEnabled || tuning.tempoSpreadEnabled;
  const minGapResolver = (list: BeatWithSim[]) =>
    computeSpreadMinGapForSection(
      beats,
      list,
      voiceCount,
      tuning,
      sectionDurations,
    );

  const otherAccessor = {
    getTarget: (b: BeatWithSim) => (b.other !== b ? b.other : undefined),
    getGain: (b: BeatWithSim) => b.otherGain,
  };
  const goldAccessor = {
    getTarget: (b: BeatWithSim) => b.gold,
    getGain: (b: BeatWithSim) => b.goldGain ?? 0,
  };
  const pinkAccessor = {
    getTarget: (b: BeatWithSim) => b.pink,
    getGain: (b: BeatWithSim) => b.pinkGain ?? 0,
  };
  const violetAccessor = {
    getTarget: (b: BeatWithSim) => b.violet,
    getGain: (b: BeatWithSim) => b.violetGain ?? 0,
  };
  const redAccessor = {
    getTarget: (b: BeatWithSim) => b.red,
    getGain: (b: BeatWithSim) => b.redGain ?? 0,
  };
  const limeAccessor = {
    getTarget: (b: BeatWithSim) => b.lime,
    getGain: (b: BeatWithSim) => b.limeGain ?? 0,
  };

  const makeUsedDeltas = (
    accessors: ReadonlyArray<{
      getTarget: (beat: BeatWithSim) => CanonizerBeat | undefined;
      getGain: (beat: BeatWithSim) => number;
    }>,
  ) =>
    useOffsetExclusion
      ? (list: BeatWithSim[]) => collectUsedSectionDeltas(list, accessors)
      : undefined;

  const passes: RunnerUpBranchSpec[] = [
    {
      minSections: useOffsetExclusion ? 1 : 3,
      requiresPriorActive: false,
      isExcluded: (beat, cand) =>
        cand.section === beat.section || cand.section === beat.other.section,
      getUsedDeltas: makeUsedDeltas([otherAccessor]),
      minGapBeats: minGapResolver,
      getTarget: (beat) => beat.gold,
      getGain: (beat) => beat.goldGain ?? 0,
      assign: (beat, target, gain) => {
        beat.gold = target;
        beat.goldGain = gain;
      },
      setGain: (beat, gain) => {
        beat.goldGain = gain;
      },
    },
  ];
  if (voiceCount >= 4) {
    passes.push({
      minSections: useOffsetExclusion ? 1 : 4,
      requiresPriorActive: !useOffsetExclusion,
      hasPriorActive: (list) => list.some((b) => (b.goldGain ?? 0) > 0),
      isExcluded: (beat, cand) =>
        cand.section === beat.section ||
        cand.section === beat.other.section ||
        cand.section === beat.gold?.section,
      getUsedDeltas: makeUsedDeltas([otherAccessor, goldAccessor]),
      minGapBeats: minGapResolver,
      getTarget: (beat) => beat.pink,
      getGain: (beat) => beat.pinkGain ?? 0,
      assign: (beat, target, gain) => {
        beat.pink = target;
        beat.pinkGain = gain;
      },
      setGain: (beat, gain) => {
        beat.pinkGain = gain;
      },
    });
  }
  if (voiceCount >= 5) {
    passes.push({
      minSections: useOffsetExclusion ? 1 : 5,
      requiresPriorActive: !useOffsetExclusion,
      hasPriorActive: (list) => list.some((b) => (b.pinkGain ?? 0) > 0),
      isExcluded: (beat, cand) =>
        cand.section === beat.section ||
        cand.section === beat.other.section ||
        cand.section === beat.gold?.section ||
        cand.section === beat.pink?.section,
      getUsedDeltas: makeUsedDeltas([
        otherAccessor,
        goldAccessor,
        pinkAccessor,
      ]),
      minGapBeats: minGapResolver,
      getTarget: (beat) => beat.violet,
      getGain: (beat) => beat.violetGain ?? 0,
      assign: (beat, target, gain) => {
        beat.violet = target;
        beat.violetGain = gain;
      },
      setGain: (beat, gain) => {
        beat.violetGain = gain;
      },
    });
  }
  if (voiceCount >= 6) {
    passes.push({
      minSections: useOffsetExclusion ? 1 : 6,
      requiresPriorActive: !useOffsetExclusion,
      hasPriorActive: (list) => list.some((b) => (b.violetGain ?? 0) > 0),
      isExcluded: (beat, cand) =>
        cand.section === beat.section ||
        cand.section === beat.other.section ||
        cand.section === beat.gold?.section ||
        cand.section === beat.pink?.section ||
        cand.section === beat.violet?.section,
      getUsedDeltas: makeUsedDeltas([
        otherAccessor,
        goldAccessor,
        pinkAccessor,
        violetAccessor,
      ]),
      minGapBeats: minGapResolver,
      getTarget: (beat) => beat.red,
      getGain: (beat) => beat.redGain ?? 0,
      assign: (beat, target, gain) => {
        beat.red = target;
        beat.redGain = gain;
      },
      setGain: (beat, gain) => {
        beat.redGain = gain;
      },
    });
  }
  if (voiceCount >= 7) {
    passes.push({
      minSections: useOffsetExclusion ? 1 : 7,
      requiresPriorActive: !useOffsetExclusion,
      hasPriorActive: (list) => list.some((b) => (b.redGain ?? 0) > 0),
      isExcluded: (beat, cand) =>
        cand.section === beat.section ||
        cand.section === beat.other.section ||
        cand.section === beat.gold?.section ||
        cand.section === beat.pink?.section ||
        cand.section === beat.violet?.section ||
        cand.section === beat.red?.section,
      getUsedDeltas: makeUsedDeltas([
        otherAccessor,
        goldAccessor,
        pinkAccessor,
        violetAccessor,
        redAccessor,
      ]),
      minGapBeats: minGapResolver,
      getTarget: (beat) => beat.lime,
      getGain: (beat) => beat.limeGain ?? 0,
      assign: (beat, target, gain) => {
        beat.lime = target;
        beat.limeGain = gain;
      },
      setGain: (beat, gain) => {
        beat.limeGain = gain;
      },
    });
  }
  if (voiceCount >= 8) {
    passes.push({
      minSections: useOffsetExclusion ? 1 : 8,
      requiresPriorActive: !useOffsetExclusion,
      hasPriorActive: (list) => list.some((b) => (b.limeGain ?? 0) > 0),
      isExcluded: (beat, cand) =>
        cand.section === beat.section ||
        cand.section === beat.other.section ||
        cand.section === beat.gold?.section ||
        cand.section === beat.pink?.section ||
        cand.section === beat.violet?.section ||
        cand.section === beat.red?.section ||
        cand.section === beat.lime?.section,
      getUsedDeltas: makeUsedDeltas([
        otherAccessor,
        goldAccessor,
        pinkAccessor,
        violetAccessor,
        redAccessor,
        limeAccessor,
      ]),
      minGapBeats: minGapResolver,
      getTarget: (beat) => beat.aqua,
      getGain: (beat) => beat.aquaGain ?? 0,
      assign: (beat, target, gain) => {
        beat.aqua = target;
        beat.aquaGain = gain;
      },
      setGain: (beat, gain) => {
        beat.aquaGain = gain;
      },
    });
  }
  assignRunnerUpBranches(beats, distMatrix, passes, tuning, sectionDurations);

  for (const beat of beats) {
    if (voiceCount < 4) {
      beat.pink = undefined;
      beat.pinkGain = undefined;
    }
    if (voiceCount < 5) {
      beat.violet = undefined;
      beat.violetGain = undefined;
    }
    if (voiceCount < 6) {
      beat.red = undefined;
      beat.redGain = undefined;
    }
    if (voiceCount < 7) {
      beat.lime = undefined;
      beat.limeGain = undefined;
    }
    if (voiceCount < 8) {
      beat.aqua = undefined;
      beat.aquaGain = undefined;
    }
  }
}

function assignNormalizedVolumes(beats: BeatWithSim[]) {
  let min = 0;
  let max = -60;
  for (const beat of beats) {
    const volume = averageVolume(beat);
    beat.volume = volume;
    if (volume > max) {
      max = volume;
    }
    if (volume < min) {
      min = volume;
    }
  }
  for (const beat of beats) {
    beat.volume = interpolate(beat.volume, min, max);
  }
  calcWindowMedian(beats, VOLUME_WINDOW);
}

function averageVolume(beat: BeatWithSim) {
  if (beat.overlappingSegments.length) {
    let sum = 0;
    for (const seg of beat.overlappingSegments) {
      sum += seg.loudness_max;
    }
    return sum / beat.overlappingSegments.length;
  }
  return -60;
}

function interpolate(value: number, min: number, max: number) {
  if (min === max) {
    return min;
  }
  return (value - min) / (max - min);
}

function calcWindowMedian(beats: BeatWithSim[], windowSize: number) {
  for (const beat of beats) {
    const vals: number[] = [];
    for (let i = 0; i < windowSize; i += 1) {
      const offset = i - Math.floor(windowSize / 2);
      const idx = beat.which - offset;
      if (idx >= 0 && idx < beats.length) {
        vals.push(beats[idx].volume);
      }
    }
    vals.sort((a, b) => a - b);
    beat.median_volume = vals[Math.floor(vals.length / 2)] ?? beat.volume;
  }
}
