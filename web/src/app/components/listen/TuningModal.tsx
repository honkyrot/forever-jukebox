import { useEffect, useLayoutEffect, useState } from "react";
import {
  DEFAULT_BAR_ALIGNMENT_MODE,
  formatTimeSignatureGrouping,
  hasNonDefaultExtras,
  MAX_MAX_BRANCHES,
  MAX_TIME_SIGNATURE_NUMERATOR,
  MAX_TIME_SIGNATURE_TRACK_OFFSET,
  MIN_MAX_BRANCHES,
  MIN_TIME_SIGNATURE_NUMERATOR,
  MIN_TIME_SIGNATURE_TRACK_OFFSET,
  normalizeBarAlignmentMode,
  resolveDefaultTimeSignatureGrouping,
  resolveTimeSignatureBranchStepBeats,
  resolveTimeSignaturePulseSpec,
  TIME_SIGNATURE_DENOMINATOR_OPTIONS,
  type TimeSignatureBranchMode,
} from "@forever-jukebox/shared";
import type { JukeboxAudioMode } from "@forever-jukebox/shared/audio/BufferedAudioPlayer";
import {
  MAX_FOLLOW_2D_ZOOM,
  MAX_THREE_D_CAMERA_ZOOM,
  MIN_FOLLOW_2D_ZOOM,
  MIN_THREE_D_CAMERA_ZOOM,
  VISUAL_DENSITY_OPTIONS,
  clampFollow2DZoom,
  clampThreeDCameraZoom,
  normalizeVisualDensity,
  type ThreeDCameraMode,
  type VisualEffectMode,
  type VisualPreferences,
} from "@forever-jukebox/shared/viz/JukeboxViz";
import {
  setAudioNormalizationEnabled,
  updateVisualPreferences as applyVisualPreferencesPatch,
} from "../../playback-ui";
import { getAdminKey, isAdminMode } from "../../admin";
import { getPendingReanalyze, performReanalyze } from "../../reanalyze-job";
import {
  DEFAULT_AUDIO_MODE_INTENSITY,
  MAX_AUDIO_MODE_INTENSITY,
  MIN_AUDIO_MODE_INTENSITY,
  audioModeSupportsIntensity,
} from "@forever-jukebox/shared/audio/audioModes";
import {
  MAX_METRONOME_VOLUME_PCT,
  MIN_METRONOME_VOLUME_PCT,
} from "@forever-jukebox/shared/audio/MetronomeOverlayService";
import type {
  AutocanonizerPhraseGridBars,
  AutocanonizerRoundStepBars,
} from "@forever-jukebox/shared/autocanonizer/AutocanonizerController";
import {
  DEFAULT_MIX_TRACK_GAIN_PCT,
  MAX_MIX_TRACK_GAIN_PCT,
  MIN_MIX_TRACK_GAIN_PCT,
  applyTuningChanges,
  changedTuningControls,
  clearAdminMeterMapForCurrentTrack,
  deleteCustomMeterPresetForEditor,
  getExtrasFormValues,
  getTuningFormValues,
  hasNonDefaultTuning,
  loadMeterPresetsFromServer,
  resetExtrasDefaults,
  resetTrackMeterMap,
  resetTuningDefaults,
  saveAdminMeterMapForCurrentTrack,
  saveCustomMeterPresetForEditor,
  setAdminMeterMapDisabled,
  setAutocanonizerBarLockBeatsPerBar,
  setAutocanonizerBarLockEnabled,
  setAutocanonizerLocalQualityGateEnabled,
  setAutocanonizerPhraseBars,
  setAutocanonizerPhraseMatchEnabled,
  setAutocanonizerRoundStepBars,
  setAutocanonizerStaggeredRoundEnabled,
  setAutocanonizerTempoSpreadEnabled,
  setBpmBarBeatOffset,
  setBpmBarDenominator,
  setBpmBarEnabled,
  setBpmBarGrouping,
  setBpmBarMetronomeEnabled,
  setBpmBarMetronomeVolumePct,
  setBpmBarNumerator,
  setBpmBarTimeSignatureMode,
  setCoverSyncEnabled,
  setCrossTrackOnly,
  setCuratedMeterMapDisabled,
  setMixTrackGainPct,
  setNormalizeVolumeEnabled,
  setPostMixNormalizeVolumeEnabled,
  setSongSyncMasterTrack,
  setSongSyncNormalizeVolume,
  setSongSyncTempoSync,
  setSongSyncTrackBeatOffset,
  setSongSyncTrackGainPct,
  setSongSyncTrackMuted,
  setSongSyncTrackPan,
  setSongSyncTrackSolo,
  setTempoSyncEnabled,
  setTimeSignatureBranchingEnabled,
  setTimeSignatureBranchMode,
  setTimeSignatureDenominator,
  setTimeSignatureNumerator,
  setTimeSignatureSimilarityDenominator,
  setTimeSignatureSimilarityNumerator,
  setTimeSignatureSimilarityRestrictEnabled,
  setTimeSignatureTrackOffset,
  setTrackMeterMapSections,
  type ExtrasFormValues,
  type TuningFormValues,
} from "../../playback";
import { applyExtrasAndSync } from "../../playback-ui";
import { syncPredictedJumps } from "../../playback";
import {
  MAX_BRANCH_LOOKAHEAD_COUNT,
  MIN_BRANCH_LOOKAHEAD_COUNT,
  clampBranchLookaheadCount,
  storeBranchLookaheadCount,
  storeBranchLookaheadEnabled,
} from "../../branchLookahead";
import {
  MAX_BPM_BAR_SEGMENTS,
  isSmoothBpmBarStyle,
  normalizeBpmBarStyle,
  storeBpmBarStyle,
  type BpmBarStyle,
  type BpmBarTimeSignatureMode,
} from "../../bpmBarTimeSignature";
import { isInstrumentalModeAvailable } from "@forever-jukebox/shared/audio/instrumentalRenderer";
import { getAppContext } from "../../runtime";
import { useAppStore } from "../../store";
import { AudioVisualizerPanel } from "./AudioVisualizerPanel";
import { MeterMapEditor } from "@forever-jukebox/shared/ui/MeterMapEditor";
import { Modal } from "@forever-jukebox/shared/ui/Modal";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";

const AUDIO_MODE_OPTIONS: Array<{
  id: string;
  value: JukeboxAudioMode;
  labelKey:
    | "common.off"
    | "audioModes.nightcore"
    | "audioModes.daycore"
    | "audioModes.vaporwave"
    | "audioModes.eightD"
    | "audioModes.lofi"
    | "audioModes.eightBit"
    | "audioModes.underwater"
    | "audioModes.cathedral"
    | "audioModes.cowbell"
    | "audioModes.swing"
    | "audioModes.instrumental";
  section: "default" | "styles" | "toys";
}> = [
  { id: "audio-mode-off", value: "off", labelKey: "common.off", section: "default" },
  { id: "audio-mode-nightcore", value: "nightcore", labelKey: "audioModes.nightcore", section: "styles" },
  { id: "audio-mode-daycore", value: "daycore", labelKey: "audioModes.daycore", section: "styles" },
  { id: "audio-mode-vaporwave", value: "vaporwave", labelKey: "audioModes.vaporwave", section: "styles" },
  { id: "audio-mode-eight-d", value: "eight_d", labelKey: "audioModes.eightD", section: "styles" },
  { id: "audio-mode-lofi", value: "lofi", labelKey: "audioModes.lofi", section: "styles" },
  { id: "audio-mode-eight-bit", value: "eight_bit", labelKey: "audioModes.eightBit", section: "styles" },
  { id: "audio-mode-underwater", value: "underwater", labelKey: "audioModes.underwater", section: "styles" },
  { id: "audio-mode-cathedral", value: "cathedral", labelKey: "audioModes.cathedral", section: "styles" },
  { id: "audio-mode-cowbell", value: "cowbell", labelKey: "audioModes.cowbell", section: "toys" },
  {
    id: "audio-mode-swing",
    value: "swing",
    labelKey: "audioModes.swing",
    section: "toys",
  },
  {
    id: "audio-mode-instrumental",
    value: "instrumental",
    labelKey: "audioModes.instrumental",
    section: "toys",
  },
];

const VISUAL_COLORING_OPTIONS: Array<{
  id: string;
  value: VisualEffectMode;
  label: string;
}> = [
  { id: "visual-effect-default", value: "0", label: "Default" },
  { id: "use-rgb-gradient", value: "1", label: "Rainbow Gradient" },
  { id: "use-similarity-colors", value: "2", label: "Similarity Based" },
  { id: "use-engine-colors", value: "3", label: "Engine Based" },
  { id: "use-pitch-colors", value: "4", label: "Pitch Based" },
];

const MIN_JUMP_DISTANCE_OPTIONS = [0, 5, 10, 20, 30] as const;

function formatMinJumpDistance(percent: number, t: TFunction) {
  return percent === 0
    ? t("tuning.anyDistance")
    : t("tuning.percentOfTrack", { percent });
}

function formatMaxJumpDistance(percent: number, t: TFunction) {
  return percent <= 0 || percent >= 100
    ? t("tuning.anyDistance")
    : `<${percent}% of track`;
}

function HelpTooltip({ text }: { text: string }) {
  return (
    <span
      className="tuning-help-tip"
      tabIndex={0}
      role="note"
      aria-label={text}
      title={text}
      data-tooltip={text}
    >
      ?
    </span>
  );
}

function RangeRow({
  id,
  label,
  valueText,
  min,
  max,
  step,
  value,
  onChange,
  hint,
  disabled = false,
}: {
  id: string;
  label: string;
  valueText: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (value: number) => void;
  hint?: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className={disabled ? "is-disabled" : undefined}>
      <div className="label-line">
        {label} <span id={`${id}-val`}>{valueText}</span>
      </div>
      {hint}
      <input
        id={id}
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );
}

export function TuningModal() {
  const { t } = useTranslation();
  const open = useAppStore((s) => s.tuningModalOpen);
  const tuningModalOverlay = useAppStore((s) => s.tuningModalOverlay);
  const settingsModalOpen = useAppStore((s) => s.settingsModalOpen);
  const playMode = useAppStore((s) => s.playMode);
  const bpmBarEnabled = useAppStore((s) => s.bpmBarEnabled);
  const bpmBarStyle = useAppStore((s) => s.bpmBarStyle);
  const bpmBarTimeSignatureMode = useAppStore((s) => s.bpmBarTimeSignatureMode);
  const bpmBarNumerator = useAppStore((s) => s.bpmBarNumerator);
  const bpmBarDenominator = useAppStore((s) => s.bpmBarDenominator);
  const bpmBarGrouping = useAppStore((s) => s.bpmBarGrouping);
  const bpmBarBeatOffset = useAppStore((s) => s.bpmBarBeatOffset);
  const meterMapSections = useAppStore((s) => s.meterMapSections);
  const meterMapSource = useAppStore((s) => s.meterMapSource);
  const meterMapCuratedEntry = useAppStore((s) => s.meterMapCuratedEntry);
  const meterMapCuratedDisabled = useAppStore((s) => s.meterMapCuratedDisabled);
  const meterMapAdminPin = useAppStore((s) => s.meterMapAdminPin);
  const meterMapAdminPinDisabled = useAppStore((s) => s.meterMapAdminPinDisabled);
  const meterMapAdminSaving = useAppStore((s) => s.meterMapAdminSaving);
  const meterMapCustomPresets = useAppStore((s) => s.meterMapCustomPresets);
  const isAdmin = isAdminMode();
  const jukeboxCurrentSeconds = useAppStore((s) => s.jukeboxCurrentSeconds);
  const lastBeatIndex = useAppStore((s) => s.lastBeatIndex);
  const vizBeats = useAppStore((s) => s.vizData?.beats);
  useEffect(() => {
    if (open) {
      void loadMeterPresetsFromServer();
    }
  }, [open]);
  const metronomeEnabled = useAppStore((s) => s.metronomeEnabled);
  const metronomeVolumePct = useAppStore((s) => s.metronomeVolumePct);
  const bpmBarPulseSpec = resolveTimeSignaturePulseSpec(
    bpmBarNumerator,
    bpmBarDenominator,
    bpmBarGrouping,
  );
  const bpmBarSegmentCount = Math.min(
    MAX_BPM_BAR_SEGMENTS,
    Math.max(1, bpmBarPulseSpec.subdivisionsPerBar),
  );
  const bpmBarDefaultGroupingText = formatTimeSignatureGrouping(
    resolveDefaultTimeSignatureGrouping(bpmBarNumerator, bpmBarDenominator),
  );
  const bpmBarActiveGroupingText = formatTimeSignatureGrouping(
    bpmBarPulseSpec.groups,
  );
  const visualPreferences = useAppStore((s) => s.visualPreferences);
  const audioNormalizationEnabled = useAppStore(
    (s) => s.audioNormalizationEnabled,
  );
  const trackVisualSubdivisions = useAppStore((s) => s.trackVisualSubdivisions);
  const lastJobId = useAppStore((s) => s.lastJobId);
  const reanalyzeAdminOnly = useAppStore(
    (s) => Boolean(s.appConfig?.reanalyze_admin_only),
  );
  const audioVisualizerEnabled = useAppStore((s) => s.audioVisualizerEnabled);
  const [pendingVisualDensityPrompt, setPendingVisualDensityPrompt] = useState<
    2 | 4 | 8 | 16 | 32 | 64 | 128 | null
  >(null);
  const [visualReanalyzeBusy, setVisualReanalyzeBusy] = useState(false);
  const branchLookaheadEnabled = useAppStore((s) => s.branchLookaheadEnabled);
  const branchLookaheadCount = useAppStore((s) => s.branchLookaheadCount);
  const multiTrackEnabled = useAppStore((s) => s.multiTrackEnabled);
  const crossTrackOnly = useAppStore((s) => s.crossTrackOnly);
  const coverSyncEnabled = useAppStore((s) => s.coverSyncEnabled);
  const timeSignatureBranchingEnabled = useAppStore(
    (s) => s.timeSignatureBranchingEnabled,
  );
  const timeSignatureBranchMode = useAppStore((s) => s.timeSignatureBranchMode);
  const isTimeSignatureOverwrite =
    timeSignatureBranchingEnabled && timeSignatureBranchMode === "overwrite";
  const timeSignatureNumerator = useAppStore((s) => s.timeSignatureNumerator);
  const timeSignatureDenominator = useAppStore(
    (s) => s.timeSignatureDenominator,
  );
  const timeSignatureTrackOffsets = useAppStore(
    (s) => s.timeSignatureTrackOffsets,
  );
  const timeSignatureStepBeats = resolveTimeSignatureBranchStepBeats(
    timeSignatureNumerator,
    timeSignatureDenominator,
  );
  const timeSignatureSimilarityRestrictEnabled = useAppStore(
    (s) => s.timeSignatureSimilarityRestrictEnabled,
  );
  const timeSignatureSimilarityNumerator = useAppStore(
    (s) => s.timeSignatureSimilarityNumerator,
  );
  const timeSignatureSimilarityDenominator = useAppStore(
    (s) => s.timeSignatureSimilarityDenominator,
  );
  const timeSignatureSimilarityStepBeats = resolveTimeSignatureBranchStepBeats(
    timeSignatureSimilarityNumerator,
    timeSignatureSimilarityDenominator,
  );
  const tempoSyncEnabled = useAppStore((s) => s.tempoSyncEnabled);
  const normalizeVolumeEnabled = useAppStore((s) => s.normalizeVolumeEnabled);
  const postMixNormalizeVolumeEnabled = useAppStore(
    (s) => s.postMixNormalizeVolumeEnabled,
  );
  const mixTrackGainsPct = useAppStore((s) => s.mixTrackGainsPct);
  const songSyncTracks = useAppStore((s) => s.songSyncTracks);
  const songSyncMasterTrackIndex = useAppStore(
    (s) => s.songSyncMasterTrackIndex,
  );
  const songSyncTempoSyncEnabled = useAppStore(
    (s) => s.songSyncTempoSyncEnabled,
  );
  const songSyncNormalizeVolumeEnabled = useAppStore(
    (s) => s.songSyncNormalizeVolumeEnabled,
  );
  const playlistTracks = useAppStore((s) => s.playlist.tracks);
  const vizTracks = useAppStore((s) => s.vizData?.tracks);
  const mixTracks =
    multiTrackEnabled && vizTracks && vizTracks.length > 0
      ? vizTracks.map((t, index) => ({
          title: t.title || `Track ${index + 1}`,
        }))
      : playlistTracks.slice(0, 128).map((t, index) => ({
          title: t.title || `Track ${index + 1}`,
        }));
  const isJukeboxMode = playMode === "jukebox";
  const isAutocanonizerMode = playMode === "autocanonizer";
  const isSongSyncMode = playMode === "songsync";
  const autocanonizerBarLockEnabled = useAppStore(
    (s) => s.autocanonizerBarLockEnabled,
  );
  const autocanonizerPhraseMatchEnabled = useAppStore(
    (s) => s.autocanonizerPhraseMatchEnabled,
  );
  const autocanonizerBarLockBeatsPerBar = useAppStore(
    (s) => s.autocanonizerBarLockBeatsPerBar,
  );
  const autocanonizerPhraseBars = useAppStore(
    (s) => s.autocanonizerPhraseBars,
  );
  const autocanonizerLocalQualityGateEnabled = useAppStore(
    (s) => s.autocanonizerLocalQualityGateEnabled,
  );
  const autocanonizerTempoSpreadEnabled = useAppStore(
    (s) => s.autocanonizerTempoSpreadEnabled,
  );
  const autocanonizerStaggeredRoundEnabled = useAppStore(
    (s) => s.autocanonizerStaggeredRoundEnabled,
  );
  const autocanonizerRoundStepBars = useAppStore(
    (s) => s.autocanonizerRoundStepBars,
  );
  const hasExtrasTab = isJukeboxMode;
  const [form, setForm] = useState<TuningFormValues | null>(null);
  const [extras, setExtras] = useState<ExtrasFormValues | null>(null);
  const [extrasSnapshot, setExtrasSnapshot] = useState<ExtrasFormValues | null>(
    null,
  );
  const [tuningSnapshot, setTuningSnapshot] = useState<TuningFormValues | null>(
    null,
  );
  const [tuningNonDefault, setTuningNonDefault] = useState(false);

  // Snapshot engine config + extras state when the panel opens or mix mode changes.
  useLayoutEffect(() => {
    if (open) {
      const context = getAppContext();
      const tuningValues = getTuningFormValues(context);
      setForm(tuningValues);
      setTuningSnapshot(tuningValues);
      setTuningNonDefault(hasNonDefaultTuning(context));
      const extrasValues = getExtrasFormValues();
      setExtras(extrasValues);
      setExtrasSnapshot(extrasValues);
    }
  }, [open, multiTrackEnabled]);

  // Refreshes tuning state after multi-track mix actions rebuild the graph so
  // computed threshold defaults update immediately while preserving pinned edits.
  const refreshTuningForm = () => {
    const context = getAppContext();
    const tuningValues = getTuningFormValues(context);
    setForm(tuningValues);
    setTuningSnapshot((prev) =>
      prev
        ? {
            ...prev,
            threshold:
              prev.threshold === prev.computedThreshold
                ? tuningValues.threshold
                : prev.threshold,
            computedThreshold: tuningValues.computedThreshold,
            crossThreshold:
              prev.crossThreshold === prev.computedCrossThreshold
                ? tuningValues.crossThreshold
                : prev.crossThreshold,
            computedCrossThreshold: tuningValues.computedCrossThreshold,
          }
        : tuningValues,
    );
    setTuningNonDefault(hasNonDefaultTuning(context));
  };

  const close = () => useAppStore.setState({ tuningModalOpen: false });

  const handleReset = () => {
    const context = getAppContext();
    resetTuningDefaults(context);
    if (hasExtrasTab) {
      resetExtrasDefaults(context);
    }
    const tuningValues = getTuningFormValues(context);
    setForm(tuningValues);
    setTuningSnapshot(tuningValues);
    setTuningNonDefault(hasNonDefaultTuning(context));
    const extrasValues = getExtrasFormValues();
    setExtras(extrasValues);
    setExtrasSnapshot(extrasValues);
  };

  // Anchor highlight is a sticky preference, so it never counts as a change to reset.
  const showReset =
    tuningNonDefault ||
    (tuningSnapshot !== null &&
      form !== null &&
      changedTuningControls(tuningSnapshot, form).some(
        (control) => control !== "anchor_highlight",
      )) ||
    (hasExtrasTab &&
      ((extrasSnapshot !== null && hasNonDefaultExtras(extrasSnapshot)) ||
        (extras !== null && hasNonDefaultExtras(extras))));

  const setFormField = <K extends keyof TuningFormValues>(
    key: K,
    value: TuningFormValues[K],
  ) => {
    setForm((prev) => {
      if (!prev) {
        return prev;
      }
      const next = { ...prev, [key]: value };
      const context = getAppContext();
      const applied = applyTuningChanges(context, next);
      setTuningNonDefault(hasNonDefaultTuning(context));
      return applied;
    });
  };
  const setExtrasField = <K extends keyof ExtrasFormValues>(
    key: K,
    value: ExtrasFormValues[K],
  ) => {
    setExtras((prev) => {
      if (!prev) {
        return prev;
      }
      const next = { ...prev, [key]: value };
      applyExtrasAndSync(getAppContext(), next);
      return next;
    });
  };

  // Picking a mode resets intensity to its canonical preset; reselecting the
  // mode that was active when the panel opened restores its saved intensity.
  const selectAudioMode = (mode: JukeboxAudioMode) => {
    setExtras((prev) => {
      if (!prev) {
        return prev;
      }
      const next: ExtrasFormValues = {
        ...prev,
        audioMode: mode,
        audioIntensity:
          extrasSnapshot && mode === extrasSnapshot.audioMode
            ? extrasSnapshot.audioIntensity
            : DEFAULT_AUDIO_MODE_INTENSITY,
      };
      applyExtrasAndSync(getAppContext(), next);
      return next;
    });
  };

  const updateVisualPreferences = (patch: Partial<VisualPreferences>) => {
    applyVisualPreferencesPatch(patch);
  };

  const toggleBpmBar = (enabled: boolean) => {
    setBpmBarEnabled(getAppContext(), enabled);
  };

  /**
   * Normalizes, persists, and applies the selected BPM bar display style.
   */
  const updateBpmBarStyle = (style: BpmBarStyle) => {
    const normalized = normalizeBpmBarStyle(style);
    storeBpmBarStyle(normalized);
    useAppStore.setState({ bpmBarStyle: normalized });
  };

  const updateBpmBarTimeSignatureMode = (mode: BpmBarTimeSignatureMode) => {
    setBpmBarTimeSignatureMode(getAppContext(), mode);
  };

  const updateBpmBarNumerator = (numerator: number) => {
    setBpmBarNumerator(getAppContext(), numerator);
    refreshTuningForm();
  };

  const updateBpmBarDenominator = (denominator: number) => {
    setBpmBarDenominator(getAppContext(), denominator);
    refreshTuningForm();
  };

  const updateBpmBarBeatOffset = (offset: number) => {
    setBpmBarBeatOffset(getAppContext(), offset);
    refreshTuningForm();
  };

  const activeBarAlignmentMode =
    form?.barAlignmentMode ?? DEFAULT_BAR_ALIGNMENT_MODE;
  const requiresTimeSignature =
    timeSignatureSimilarityRestrictEnabled ||
    activeBarAlignmentMode === "custom" ||
    (multiTrackEnabled && timeSignatureBranchingEnabled);
  const showBpmBarPanel = bpmBarEnabled || requiresTimeSignature;
  const showTimeSignatureFraction =
    bpmBarTimeSignatureMode === "custom" ||
    (!bpmBarEnabled && requiresTimeSignature);
  const showBeatOffsetStepper =
    bpmBarTimeSignatureMode === "custom" ||
    (bpmBarEnabled && bpmBarTimeSignatureMode !== "off") ||
    requiresTimeSignature;

  const toggleBranchLookahead = (enabled: boolean) => {
    storeBranchLookaheadEnabled(enabled);
    useAppStore.setState({ branchLookaheadEnabled: enabled });
    syncPredictedJumps(getAppContext());
  };

  const updateBranchLookaheadCount = (count: number) => {
    const clamped = clampBranchLookaheadCount(count);
    storeBranchLookaheadCount(clamped);
    useAppStore.setState({ branchLookaheadCount: clamped });
    syncPredictedJumps(getAppContext());
  };

  const audioModeOption = (option: (typeof AUDIO_MODE_OPTIONS)[number]) => (
    <label
      key={option.id}
      className={
        option.section === "default"
          ? "audio-mode-option audio-mode-default-option"
          : "audio-mode-option"
      }
    >
      <input
        id={option.id}
        type="radio"
        name="audio-mode"
        value={option.value}
        checked={extras?.audioMode === option.value}
        disabled={!hasExtrasTab}
        onChange={() => selectAudioMode(option.value)}
      />
      {t(option.labelKey)}
    </label>
  );

  const barAlignmentHintKey =
    activeBarAlignmentMode === "context"
      ? "tuning.barAlignmentContextHint"
      : activeBarAlignmentMode === "custom"
        ? "tuning.barAlignmentCustomHint"
        : "tuning.barAlignmentStrictHint";

  const renderBarAlignmentGroup = () => (
    <div className="multi-time-sig-group">
      <div className="multi-time-sig-mode">
        <label htmlFor="bar-alignment-mode">
          {t("tuning.barAlignmentLabel")}
        </label>
        <select
          id="bar-alignment-mode"
          value={activeBarAlignmentMode}
          onChange={(event) =>
            setFormField(
              "barAlignmentMode",
              normalizeBarAlignmentMode(event.target.value),
            )
          }
        >
          <option value="strict">{t("tuning.barAlignmentStrict")}</option>
          <option value="context">{t("tuning.barAlignmentContext")}</option>
          <option value="custom">{t("tuning.barAlignmentCustom")}</option>
        </select>
      </div>
      <div className="hint">{t(barAlignmentHintKey)}</div>
    </div>
  );

  const renderSimilarityRestrictGroup = (includeSingleTrackOffset: boolean) => {
    const singleTrackOffset = timeSignatureTrackOffsets[0] ?? 0;
    const showCustomSignatureControls =
      timeSignatureSimilarityRestrictEnabled ||
      activeBarAlignmentMode === "custom";
    return (
      <div className="multi-time-sig-group">
        <label>
          <input
            id="time-signature-similarity-restrict-enabled"
            type="checkbox"
            checked={timeSignatureSimilarityRestrictEnabled}
            onChange={(event) => {
              setTimeSignatureSimilarityRestrictEnabled(
                getAppContext(),
                event.target.checked,
              );
              refreshTuningForm();
            }}
          />{" "}
          {t("tuning.timeSignatureSimilarityRestrict")}
        </label>
        {showCustomSignatureControls ? (
          <div
            id="multi-time-sig-restrict-controls"
            className="multi-time-sig-controls"
          >
            <div className="multi-time-sig-fraction">
              <input
                id="time-signature-similarity-numerator"
                type="number"
                min={MIN_TIME_SIGNATURE_NUMERATOR}
                max={MAX_TIME_SIGNATURE_NUMERATOR}
                step={1}
                aria-label={t("tuning.timeSignatureNumeratorAria")}
                value={timeSignatureSimilarityNumerator}
                onChange={(event) => {
                  const parsed = Number.parseInt(event.target.value, 10);
                  if (!Number.isFinite(parsed)) {
                    return;
                  }
                  setTimeSignatureSimilarityNumerator(getAppContext(), parsed);
                  refreshTuningForm();
                }}
              />
              <span className="multi-time-sig-slash">/</span>
              <select
                id="time-signature-similarity-denominator"
                aria-label={t("tuning.timeSignatureDenominatorAria")}
                value={timeSignatureSimilarityDenominator}
                onChange={(event) => {
                  const parsed = Number.parseInt(event.target.value, 10);
                  if (!Number.isFinite(parsed)) {
                    return;
                  }
                  setTimeSignatureSimilarityDenominator(
                    getAppContext(),
                    parsed,
                  );
                  refreshTuningForm();
                }}
              >
                {TIME_SIGNATURE_DENOMINATOR_OPTIONS.map((den) => (
                  <option key={den} value={den}>
                    {den}
                  </option>
                ))}
              </select>
              <span id="time-signature-similarity-step-beats" className="hint">
                {t("tuning.timeSignatureEveryBeats", {
                  count: timeSignatureSimilarityStepBeats,
                })}
              </span>
            </div>
            {includeSingleTrackOffset ? (
              <div className="multi-time-sig-offset-row">
                <div className="multi-time-sig-offset-header">
                  <span>{t("tuning.bpmBarBeatOffset")}</span>
                </div>
                <div className="multi-time-sig-stepper">
                  <button
                    type="button"
                    id="time-signature-track-offset-dec-0"
                    aria-label="-"
                    disabled={
                      singleTrackOffset <= MIN_TIME_SIGNATURE_TRACK_OFFSET
                    }
                    onClick={() => {
                      setTimeSignatureTrackOffset(
                        getAppContext(),
                        0,
                        singleTrackOffset - 1,
                      );
                      refreshTuningForm();
                    }}
                  >
                    -
                  </button>
                  <input
                    id="time-signature-track-offset-0"
                    type="number"
                    min={MIN_TIME_SIGNATURE_TRACK_OFFSET}
                    max={MAX_TIME_SIGNATURE_TRACK_OFFSET}
                    step={1}
                    aria-label={t("tuning.bpmBarBeatOffset")}
                    value={singleTrackOffset}
                    onChange={(event) => {
                      const parsed = Number.parseInt(event.target.value, 10);
                      if (!Number.isFinite(parsed)) {
                        return;
                      }
                      setTimeSignatureTrackOffset(getAppContext(), 0, parsed);
                      refreshTuningForm();
                    }}
                  />
                  <button
                    type="button"
                    id="time-signature-track-offset-inc-0"
                    aria-label="+"
                    disabled={
                      singleTrackOffset >= MAX_TIME_SIGNATURE_TRACK_OFFSET
                    }
                    onClick={() => {
                      setTimeSignatureTrackOffset(
                        getAppContext(),
                        0,
                        singleTrackOffset + 1,
                      );
                      refreshTuningForm();
                    }}
                  >
                    +
                  </button>
                </div>
              </div>
            ) : null}
            <div className="hint">
              {isTimeSignatureOverwrite
                ? t("tuning.timeSignatureOverriddenHint")
                : timeSignatureSimilarityRestrictEnabled
                  ? t("tuning.timeSignatureSimilarityRestrictHint")
                  : t("tuning.timeSignatureCustomAllBeatsHint")}
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  // Defer opening the overlay dialog while Settings is open so toggling this
  // preference inside Settings never steals focus or modal stack order.
  const modalOpen = open && (!tuningModalOverlay || !settingsModalOpen);

  return (
    <Modal
      id="tuning-modal"
      open={modalOpen}
      onClose={close}
      inline={!tuningModalOverlay}
      ariaLabelledBy="tuning-title"
    >
      <div className="modal-header">
        <div className="modal-header-main">
          <h2 id="tuning-title">
            <span id="tuning-title-text">{t("tuning.title")}</span>
          </h2>
        </div>
        <div className="modal-header-actions">
          <button
            type="button"
            id="tuning-close"
            className="modal-close"
            aria-label={t("common.close")}
            title={t("common.close")}
            onClick={close}
          >
            <span
              className="material-symbols-outlined modal-close-icon"
              aria-hidden="true"
            >
              close
            </span>
          </button>
        </div>
      </div>
      <div className="modal-body tuning-body">
        {isJukeboxMode ? (
        <div id="tuning-panel-tuning" className="tuning-section-grid">
          <div className="tuning-sliders-col">
            <RangeRow
              id="threshold"
              label={t("tuning.similarityThreshold")}
              valueText={`${form?.threshold ?? 2}`}
              min={2}
              max={100}
              step={1}
              value={form?.threshold ?? 2}
              disabled={multiTrackEnabled && crossTrackOnly}
              onChange={(value) => setFormField("threshold", value)}
              hint={
                <div className="hint">
                  {t("tuning.computedThreshold")}{" "}
                  <span id="computed-threshold">
                    {form?.computedThreshold === null ||
                    form?.computedThreshold === undefined
                      ? "-"
                      : `${form.computedThreshold}`}
                  </span>
                  {multiTrackEnabled && crossTrackOnly ? (
                    <div>{t("tuning.sameSongThresholdDisabledHint")}</div>
                  ) : !multiTrackEnabled &&
                    timeSignatureSimilarityRestrictEnabled ? (
                    <div>{t("tuning.timeSignatureRestrictedHint")}</div>
                  ) : null}
                </div>
              }
            />
            <RangeRow
              id="min-jump-distance"
              label={t("tuning.minJumpDistance")}
              valueText={formatMinJumpDistance(
                form?.minLongBranchPercent ?? 0,
                t,
              )}
              min={0}
              max={MIN_JUMP_DISTANCE_OPTIONS.length - 1}
              step={1}
              value={Math.max(
                0,
                MIN_JUMP_DISTANCE_OPTIONS.indexOf(
                  (form?.minLongBranchPercent ??
                    0) as (typeof MIN_JUMP_DISTANCE_OPTIONS)[number],
                ),
              )}
              onChange={(index) =>
                setFormField(
                  "minLongBranchPercent",
                  MIN_JUMP_DISTANCE_OPTIONS[index] ?? 0,
                )
              }
              hint={
                <div className="hint">
                  {t("tuning.minJumpDistanceHint")}
                </div>
              }
            />
            <RangeRow
              id="max-jump-distance"
              label="Maximum Jump Distance:"
              valueText={formatMaxJumpDistance(
                form?.maxLongBranchPercent ?? 100,
                t,
              )}
              min={1}
              max={100}
              step={1}
              value={
                form?.maxLongBranchPercent && form.maxLongBranchPercent > 0
                  ? form.maxLongBranchPercent
                  : 100
              }
              onChange={(value) => setFormField("maxLongBranchPercent", value)}
              hint={
                <div className="hint">
                  Caps how far a branch can jump across the track.
                </div>
              }
            />
            <RangeRow
              id="min-prob"
              label={t("tuning.probabilityMin")}
              valueText={`${form?.minProbPct ?? 18}%`}
              min={0}
              max={100}
              step={2}
              value={form?.minProbPct ?? 18}
              onChange={(value) => setFormField("minProbPct", value)}
            />
            <RangeRow
              id="max-prob"
              label={t("tuning.probabilityMax")}
              valueText={`${form?.maxProbPct ?? 50}%`}
              min={0}
              max={100}
              step={2}
              value={form?.maxProbPct ?? 50}
              onChange={(value) => setFormField("maxProbPct", value)}
            />
            <RangeRow
              id="ramp"
              label={t("tuning.rampSpeed")}
              valueText={`${form?.rampPct ?? 10}%`}
              min={0}
              max={100}
              step={2}
              value={form?.rampPct ?? 10}
              onChange={(value) => setFormField("rampPct", value)}
            />
            {showReset ? (
              <div className="tuning-reset-row">
                <button type="button" id="tuning-reset" onClick={handleReset}>
                  {t("common.reset")}
                </button>
              </div>
            ) : null}
          </div>
          <div className="tuning-right-col">
            <div className="checkbox-row tuning-checkboxes-col">
              <label>
                <input
                  id="just-backwards"
                  type="checkbox"
                  checked={form?.justBackwards ?? false}
                  onChange={(event) =>
                    setFormField("justBackwards", event.target.checked)
                  }
                />{" "}
                {t("tuning.onlyReverse")}
              </label>
              <label>
                <input
                  id="remove-seq"
                  type="checkbox"
                  checked={form?.removeSequentialBranches ?? false}
                  onChange={(event) =>
                    setFormField("removeSequentialBranches", event.target.checked)
                  }
                />{" "}
                {t("tuning.removeSequential")}
              </label>
              <label>
                <input
                  id="highlight-anchor-branch"
                  type="checkbox"
                  checked={form?.highlightAnchorBranch ?? false}
                  onChange={(event) =>
                    setFormField("highlightAnchorBranch", event.target.checked)
                  }
                />{" "}
                {t("tuning.highlightAnchor")}
              </label>
            </div>
            {!multiTrackEnabled && playMode === "jukebox"
              ? renderSimilarityRestrictGroup(true)
              : null}
            {multiTrackEnabled ? (
              <div id="tuning-panel-multi" className="tuning-multi-section">
                <h3>{t("tuning.multiTuning")}</h3>
                <div className="checkbox-row multi-checkbox-row">
                  <label>
                    <input
                      id="cross-track-only"
                      type="checkbox"
                      checked={crossTrackOnly}
                      onChange={(event) => {
                        setCrossTrackOnly(getAppContext(), event.target.checked);
                        refreshTuningForm();
                      }}
                    />{" "}
                    Cross-song branches only
                  </label>
                  <label>
                    <input
                      id="cover-sync-enabled"
                      type="checkbox"
                      checked={coverSyncEnabled}
                      onChange={(event) => {
                        setCoverSyncEnabled(
                          getAppContext(),
                          event.target.checked,
                        );
                        refreshTuningForm();
                      }}
                    />{" "}
                    {t("tuning.coverSync")}
                  </label>
                  <label>
                    <input
                      id="tempo-sync-enabled"
                      type="checkbox"
                      checked={tempoSyncEnabled}
                      onChange={(event) => {
                        setTempoSyncEnabled(
                          getAppContext(),
                          event.target.checked,
                        );
                        refreshTuningForm();
                      }}
                    />{" "}
                    Tempo sync (match BPM)
                  </label>
                  <label>
                    <input
                      id="normalize-volume-enabled"
                      type="checkbox"
                      checked={normalizeVolumeEnabled}
                      onChange={(event) => {
                        setNormalizeVolumeEnabled(
                          getAppContext(),
                          event.target.checked,
                        );
                        refreshTuningForm();
                      }}
                    />{" "}
                    Volume normalization (premix)
                  </label>
                  <label>
                    <input
                      id="post-mix-normalize-volume-enabled"
                      type="checkbox"
                      checked={postMixNormalizeVolumeEnabled}
                      onChange={(event) =>
                        setPostMixNormalizeVolumeEnabled(
                          getAppContext(),
                          event.target.checked,
                        )
                      }
                    />{" "}
                    {t("tuning.normalizeVolumePostmix")}
                  </label>
                </div>
                <RangeRow
                  id="cross-threshold"
                  label={t("tuning.crossSimilarityThreshold")}
                  valueText={`${form?.crossThreshold ?? 2}`}
                  min={2}
                  max={100}
                  step={1}
                  value={form?.crossThreshold ?? 2}
                  disabled={isTimeSignatureOverwrite}
                  onChange={(value) => setFormField("crossThreshold", value)}
                  hint={
                    <div className="hint">
                      {t("tuning.computedThreshold")}{" "}
                      <span id="computed-cross-threshold">
                        {form?.computedCrossThreshold === null ||
                        form?.computedCrossThreshold === undefined
                          ? "-"
                          : `${form.computedCrossThreshold}`}
                      </span>
                      {isTimeSignatureOverwrite ? (
                        <div>{t("tuning.timeSignatureOverriddenHint")}</div>
                      ) : timeSignatureSimilarityRestrictEnabled &&
                        timeSignatureBranchingEnabled ? (
                        <div>{t("tuning.timeSignatureBothHint")}</div>
                      ) : timeSignatureSimilarityRestrictEnabled ? (
                        <div>{t("tuning.timeSignatureRestrictedHint")}</div>
                      ) : timeSignatureBranchingEnabled ? (
                        <div>{t("tuning.timeSignatureCombinedHint")}</div>
                      ) : null}
                    </div>
                  }
                />
                {mixTracks.map((track, index) => {
                  const gainPct =
                    mixTrackGainsPct[index] ?? DEFAULT_MIX_TRACK_GAIN_PCT;
                  return (
                    <RangeRow
                      key={index}
                      id={`mix-track-gain-${index}`}
                      label={`Track ${index + 1} Volume (${track.title})`}
                      valueText={`${gainPct}%`}
                      min={MIN_MIX_TRACK_GAIN_PCT}
                      max={MAX_MIX_TRACK_GAIN_PCT}
                      step={1}
                      value={gainPct}
                      onChange={(value) => {
                        setMixTrackGainPct(getAppContext(), index, value);
                      }}
                    />
                  );
                })}
                {renderSimilarityRestrictGroup(false)}
                <div className="multi-time-sig-group">
                  <label>
                    <input
                      id="time-signature-branching-enabled"
                      type="checkbox"
                      checked={timeSignatureBranchingEnabled}
                      onChange={(event) => {
                        setTimeSignatureBranchingEnabled(
                          getAppContext(),
                          event.target.checked,
                        );
                        refreshTuningForm();
                      }}
                    />{" "}
                    {t("tuning.timeSignatureOverwrite")}
                  </label>
                  {timeSignatureBranchingEnabled ? (
                    <div
                      id="multi-time-sig-controls"
                      className="multi-time-sig-controls"
                    >
                      <div className="multi-time-sig-mode">
                        <label htmlFor="time-signature-branch-mode">
                          {t("tuning.timeSignatureModeLabel")}
                        </label>
                        <select
                          id="time-signature-branch-mode"
                          aria-label={t("tuning.timeSignatureModeLabel")}
                          value={timeSignatureBranchMode}
                          onChange={(event) => {
                            setTimeSignatureBranchMode(
                              getAppContext(),
                              event.target.value as TimeSignatureBranchMode,
                            );
                            refreshTuningForm();
                          }}
                        >
                          <option value="overwrite">
                            {t("tuning.timeSignatureModeOverwrite")}
                          </option>
                          <option value="combine">
                            {t("tuning.timeSignatureModeCombine")}
                          </option>
                        </select>
                      </div>
                      <div className="multi-time-sig-fraction">
                        <input
                          id="time-signature-numerator"
                          type="number"
                          min={MIN_TIME_SIGNATURE_NUMERATOR}
                          max={MAX_TIME_SIGNATURE_NUMERATOR}
                          step={1}
                          aria-label={t("tuning.timeSignatureNumeratorAria")}
                          value={timeSignatureNumerator}
                          onChange={(event) => {
                            const parsed = Number.parseInt(
                              event.target.value,
                              10,
                            );
                            if (!Number.isFinite(parsed)) {
                              return;
                            }
                            setTimeSignatureNumerator(getAppContext(), parsed);
                            refreshTuningForm();
                          }}
                        />
                        <span className="multi-time-sig-slash">/</span>
                        <select
                          id="time-signature-denominator"
                          aria-label={t("tuning.timeSignatureDenominatorAria")}
                          value={timeSignatureDenominator}
                          onChange={(event) => {
                            const parsed = Number.parseInt(
                              event.target.value,
                              10,
                            );
                            if (!Number.isFinite(parsed)) {
                              return;
                            }
                            setTimeSignatureDenominator(
                              getAppContext(),
                              parsed,
                            );
                            refreshTuningForm();
                          }}
                        >
                          {TIME_SIGNATURE_DENOMINATOR_OPTIONS.map((den) => (
                            <option key={den} value={den}>
                              {den}
                            </option>
                          ))}
                        </select>
                        <span id="time-signature-step-beats" className="hint">
                          {t("tuning.timeSignatureEveryBeats", {
                            count: timeSignatureStepBeats,
                          })}
                        </span>
                      </div>
                    </div>
                  ) : null}
                  {timeSignatureBranchingEnabled ||
                  timeSignatureSimilarityRestrictEnabled ||
                  activeBarAlignmentMode === "custom" ? (
                    <div
                      id="multi-time-sig-offsets-panel"
                      className="multi-time-sig-controls"
                    >
                      <div className="hint">
                        {coverSyncEnabled
                          ? t("tuning.timeSignatureCoverSyncHint")
                          : t("tuning.timeSignatureOffsetOnlyHint")}
                      </div>
                      <div className="multi-time-sig-offsets">
                        {mixTracks.map((track, index) => {
                          const offset = timeSignatureTrackOffsets[index] ?? 0;
                          return (
                            <div
                              key={index}
                              className="multi-time-sig-offset-row"
                            >
                              <div className="multi-time-sig-offset-header">
                                <span>
                                  {t("tuning.timeSignatureTrackOffset", {
                                    index: index + 1,
                                    title: track.title,
                                  })}
                                </span>
                              </div>
                              <div className="multi-time-sig-stepper">
                                <button
                                  type="button"
                                  id={`time-signature-track-offset-dec-${index}`}
                                  aria-label="-"
                                  disabled={
                                    offset <= MIN_TIME_SIGNATURE_TRACK_OFFSET
                                  }
                                  onClick={() => {
                                    setTimeSignatureTrackOffset(
                                      getAppContext(),
                                      index,
                                      offset - 1,
                                    );
                                    refreshTuningForm();
                                  }}
                                >
                                  -
                                </button>
                                <input
                                  id={`time-signature-track-offset-${index}`}
                                  type="number"
                                  min={MIN_TIME_SIGNATURE_TRACK_OFFSET}
                                  max={MAX_TIME_SIGNATURE_TRACK_OFFSET}
                                  step={1}
                                  aria-label={t(
                                    "tuning.timeSignatureTrackOffset",
                                    {
                                      index: index + 1,
                                      title: track.title,
                                    },
                                  )}
                                  value={offset}
                                  onChange={(event) => {
                                    const parsed = Number.parseInt(
                                      event.target.value,
                                      10,
                                    );
                                    if (!Number.isFinite(parsed)) {
                                      return;
                                    }
                                    setTimeSignatureTrackOffset(
                                      getAppContext(),
                                      index,
                                      parsed,
                                    );
                                    refreshTuningForm();
                                  }}
                                />
                                <button
                                  type="button"
                                  id={`time-signature-track-offset-inc-${index}`}
                                  aria-label="+"
                                  disabled={
                                    offset >= MAX_TIME_SIGNATURE_TRACK_OFFSET
                                  }
                                  onClick={() => {
                                    setTimeSignatureTrackOffset(
                                      getAppContext(),
                                      index,
                                      offset + 1,
                                    );
                                    refreshTuningForm();
                                  }}
                                >
                                  +
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        </div>
        ) : null}

        {isSongSyncMode ? (
          <div id="tuning-panel-songsync" className="tuning-multi-section">
            <h3>{t("tuning.songSyncTitle")}</h3>
            <div className="checkbox-row multi-checkbox-row">
              <label>
                <input
                  id="songsync-tempo-sync-enabled"
                  type="checkbox"
                  checked={songSyncTempoSyncEnabled}
                  onChange={(event) =>
                    setSongSyncTempoSync(getAppContext(), event.target.checked)
                  }
                />{" "}
                {t("tuning.tempoSync")}
              </label>
              <label>
                <input
                  id="songsync-normalize-volume-enabled"
                  type="checkbox"
                  checked={songSyncNormalizeVolumeEnabled}
                  onChange={(event) =>
                    setSongSyncNormalizeVolume(
                      getAppContext(),
                      event.target.checked,
                    )
                  }
                />{" "}
                {t("tuning.normalizeVolume")}
              </label>
            </div>
            {songSyncTracks.length > 0 ? (
              <>
                <div className="multi-time-sig-mode">
                  <label htmlFor="songsync-master-track">
                    {t("tuning.masterTrack")}
                  </label>
                  <select
                    id="songsync-master-track"
                    value={songSyncMasterTrackIndex}
                    onChange={(event) =>
                      setSongSyncMasterTrack(
                        getAppContext(),
                        Number(event.target.value),
                      )
                    }
                  >
                    {songSyncTracks.map((track, idx) => (
                      <option key={idx} value={idx}>
                        {track.title}
                      </option>
                    ))}
                  </select>
                </div>
                {songSyncTracks.map((track, idx) => (
                  <div key={idx} className="multi-time-sig-controls">
                    <div
                      className="stream-balance-song-title"
                      style={{ color: track.color }}
                    >
                      {track.title}
                    </div>
                    <RangeRow
                      id={`songsync-track-gain-${idx}`}
                      label={`Track ${idx + 1} Volume`}
                      valueText={`${track.gainPct}%`}
                      min={MIN_MIX_TRACK_GAIN_PCT}
                      max={MAX_MIX_TRACK_GAIN_PCT}
                      step={1}
                      value={track.gainPct}
                      onChange={(value) =>
                        setSongSyncTrackGainPct(getAppContext(), idx, value)
                      }
                    />
                    <RangeRow
                      id={`songsync-track-pan-${idx}`}
                      label={t("tuning.pan")}
                      valueText={`${track.pan}`}
                      min={-100}
                      max={100}
                      step={1}
                      value={track.pan}
                      onChange={(value) =>
                        setSongSyncTrackPan(getAppContext(), idx, value)
                      }
                    />
                    <div className="checkbox-row">
                      <label>
                        <input
                          id={`songsync-track-mute-${idx}`}
                          type="checkbox"
                          checked={track.muted}
                          onChange={(event) =>
                            setSongSyncTrackMuted(
                              getAppContext(),
                              idx,
                              event.target.checked,
                            )
                          }
                        />{" "}
                        {t("tuning.mute")}
                      </label>
                      <label>
                        <input
                          id={`songsync-track-solo-${idx}`}
                          type="checkbox"
                          checked={track.solo}
                          onChange={(event) =>
                            setSongSyncTrackSolo(
                              getAppContext(),
                              idx,
                              event.target.checked,
                            )
                          }
                        />{" "}
                        {t("tuning.solo")}
                      </label>
                    </div>
                    <div className="multi-time-sig-offset-row">
                      <div className="multi-time-sig-offset-header">
                        <span>{t("tuning.beatOffset")}</span>
                      </div>
                      <div className="multi-time-sig-stepper">
                        <button
                          type="button"
                          id={`songsync-track-offset-dec-${idx}`}
                          aria-label="-"
                          disabled={
                            track.beatOffset <= MIN_TIME_SIGNATURE_TRACK_OFFSET
                          }
                          onClick={() =>
                            setSongSyncTrackBeatOffset(
                              getAppContext(),
                              idx,
                              track.beatOffset - 1,
                            )
                          }
                        >
                          -
                        </button>
                        <input
                          id={`songsync-track-offset-${idx}`}
                          type="number"
                          min={MIN_TIME_SIGNATURE_TRACK_OFFSET}
                          max={MAX_TIME_SIGNATURE_TRACK_OFFSET}
                          step={1}
                          aria-label={t("tuning.beatOffset")}
                          value={track.beatOffset}
                          onChange={(event) => {
                            const parsed = Number.parseInt(
                              event.target.value,
                              10,
                            );
                            if (Number.isFinite(parsed)) {
                              setSongSyncTrackBeatOffset(
                                getAppContext(),
                                idx,
                                parsed,
                              );
                            }
                          }}
                        />
                        <button
                          type="button"
                          id={`songsync-track-offset-inc-${idx}`}
                          aria-label="+"
                          disabled={
                            track.beatOffset >= MAX_TIME_SIGNATURE_TRACK_OFFSET
                          }
                          onClick={() =>
                            setSongSyncTrackBeatOffset(
                              getAppContext(),
                              idx,
                              track.beatOffset + 1,
                            )
                          }
                        >
                          +
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </>
            ) : null}
          </div>
        ) : null}

        {isAutocanonizerMode ? (
          <div id="tuning-panel-autocanonizer" className="tuning-visuals-section">
            <h3>{t("tuning.autocanonizerTitle")}</h3>
            {/* Exclusive mode selector separating similarity matching from fixed staggered rounds */}
            <div className="visual-mode-group autocanonizer-mode-group">
              <div className="label-line">{t("tuning.autocanonizerModeLabel")}</div>
              <div
                className="visual-mode-options autocanonizer-mode-options"
                role="radiogroup"
                aria-label={t("tuning.autocanonizerModeLabel")}
              >
                <div className="autocanonizer-tuning-option">
                  <label
                    className="visual-mode-option"
                    title={t("tuning.autocanonizerModeSimilarityTooltip")}
                  >
                    <input
                      id="autocanonizer-mode-similarity"
                      type="radio"
                      name="autocanonizer-alignment-mode"
                      value="similarity"
                      checked={!autocanonizerStaggeredRoundEnabled}
                      onChange={() =>
                        setAutocanonizerStaggeredRoundEnabled(
                          getAppContext(),
                          false,
                        )
                      }
                    />{" "}
                    {t("tuning.autocanonizerModeSimilarity")}
                  </label>
                  <HelpTooltip
                    text={t("tuning.autocanonizerModeSimilarityTooltip")}
                  />
                </div>
                <div className="autocanonizer-tuning-option">
                  <label
                    className="visual-mode-option"
                    title={t("tuning.autocanonizerStaggeredRoundTooltip")}
                  >
                    <input
                      id="autocanonizer-mode-staggered"
                      type="radio"
                      name="autocanonizer-alignment-mode"
                      value="staggered"
                      checked={autocanonizerStaggeredRoundEnabled}
                      onChange={() =>
                        setAutocanonizerStaggeredRoundEnabled(
                          getAppContext(),
                          true,
                        )
                      }
                    />{" "}
                    {t("tuning.autocanonizerStaggeredRound")}
                  </label>
                  <HelpTooltip
                    text={t("tuning.autocanonizerStaggeredRoundTooltip")}
                  />
                </div>
              </div>
            </div>

            {!autocanonizerStaggeredRoundEnabled ? (
              <>
                {/* Composable alignment modifiers for similarity-matching mode */}
                <div className="checkbox-row autocanonizer-tuning-list">
                  <div className="autocanonizer-tuning-option">
                    <label title={t("tuning.autocanonizerBarLockTooltip")}>
                      <input
                        id="autocanonizer-bar-lock-enabled"
                        type="checkbox"
                        checked={autocanonizerBarLockEnabled}
                        onChange={(event) =>
                          setAutocanonizerBarLockEnabled(
                            getAppContext(),
                            event.target.checked,
                          )
                        }
                      />{" "}
                      {t("tuning.autocanonizerBarLock")}
                    </label>
                    <HelpTooltip
                      text={t("tuning.autocanonizerBarLockTooltip")}
                    />
                  </div>
                  <div className="autocanonizer-tuning-option">
                    <label title={t("tuning.autocanonizerPhraseMatchTooltip")}>
                      <input
                        id="autocanonizer-phrase-match-enabled"
                        type="checkbox"
                        checked={autocanonizerPhraseMatchEnabled}
                        onChange={(event) =>
                          setAutocanonizerPhraseMatchEnabled(
                            getAppContext(),
                            event.target.checked,
                          )
                        }
                      />{" "}
                      {t("tuning.autocanonizerPhraseMatch")}
                    </label>
                    <HelpTooltip
                      text={t("tuning.autocanonizerPhraseMatchTooltip")}
                    />
                  </div>
                  <div className="autocanonizer-tuning-option">
                    <label
                      title={t("tuning.autocanonizerLocalQualityGateTooltip")}
                    >
                      <input
                        id="autocanonizer-local-quality-gate-enabled"
                        type="checkbox"
                        checked={autocanonizerLocalQualityGateEnabled}
                        onChange={(event) =>
                          setAutocanonizerLocalQualityGateEnabled(
                            getAppContext(),
                            event.target.checked,
                          )
                        }
                      />{" "}
                      {t("tuning.autocanonizerLocalQualityGate")}
                    </label>
                    <HelpTooltip
                      text={t("tuning.autocanonizerLocalQualityGateTooltip")}
                    />
                  </div>
                  <div className="autocanonizer-tuning-option">
                    <label title={t("tuning.autocanonizerTempoSpreadTooltip")}>
                      <input
                        id="autocanonizer-tempo-spread-enabled"
                        type="checkbox"
                        checked={autocanonizerTempoSpreadEnabled}
                        onChange={(event) =>
                          setAutocanonizerTempoSpreadEnabled(
                            getAppContext(),
                            event.target.checked,
                          )
                        }
                      />{" "}
                      {t("tuning.autocanonizerTempoSpread")}
                    </label>
                    <HelpTooltip
                      text={t("tuning.autocanonizerTempoSpreadTooltip")}
                    />
                  </div>
                </div>
                {autocanonizerBarLockEnabled ||
                autocanonizerPhraseMatchEnabled ||
                autocanonizerTempoSpreadEnabled ? (
                  <div className="multi-time-sig-controls">
                    <div className="multi-time-sig-mode">
                      <label htmlFor="autocanonizer-beats-per-bar">
                        {t("tuning.autocanonizerBeatsPerBar")}
                      </label>
                      <select
                        id="autocanonizer-beats-per-bar"
                        aria-label={t("tuning.autocanonizerBeatsPerBar")}
                        value={autocanonizerBarLockBeatsPerBar}
                        onChange={(event) =>
                          setAutocanonizerBarLockBeatsPerBar(
                            getAppContext(),
                            Number(event.target.value),
                          )
                        }
                      >
                        {[2, 3, 4, 5, 6, 7, 8].map((count) => (
                          <option key={count} value={count}>
                            {count === 4 ? "4/4 (4)" : String(count)}
                          </option>
                        ))}
                      </select>
                    </div>
                    {autocanonizerPhraseMatchEnabled ? (
                      <div className="multi-time-sig-mode">
                        <label htmlFor="autocanonizer-phrase-bars">
                          {t("tuning.autocanonizerPhraseBars")}
                        </label>
                        <select
                          id="autocanonizer-phrase-bars"
                          aria-label={t("tuning.autocanonizerPhraseBars")}
                          value={autocanonizerPhraseBars}
                          onChange={(event) =>
                            setAutocanonizerPhraseBars(
                              getAppContext(),
                              Number(
                                event.target.value,
                              ) as AutocanonizerPhraseGridBars,
                            )
                          }
                        >
                          {[1, 2, 4, 8].map((bars) => (
                            <option key={bars} value={bars}>
                              {bars}
                            </option>
                          ))}
                        </select>
                        <span id="autocanonizer-phrase-summary" className="hint">
                          {t("tuning.autocanonizerPhraseSummary", {
                            bars: autocanonizerPhraseBars,
                            beats:
                              autocanonizerBarLockBeatsPerBar *
                              autocanonizerPhraseBars,
                          })}
                        </span>
                      </div>
                    ) : null}
                    <div className="hint">
                      {autocanonizerTempoSpreadEnabled
                        ? t("tuning.autocanonizerTempoSpreadHint")
                        : autocanonizerPhraseMatchEnabled
                          ? t("tuning.autocanonizerPhraseMatchHint")
                          : t("tuning.autocanonizerBarLockHint")}
                    </div>
                  </div>
                ) : null}
              </>
            ) : (
              <>
                {/* Contextual controls that actively affect staggered round mode */}
                <div className="checkbox-row autocanonizer-tuning-list">
                  <div className="autocanonizer-tuning-option">
                    <label
                      title={t("tuning.autocanonizerStaggeredTempoLockTooltip")}
                    >
                      <input
                        id="autocanonizer-tempo-spread-enabled"
                        type="checkbox"
                        checked={autocanonizerTempoSpreadEnabled}
                        onChange={(event) =>
                          setAutocanonizerTempoSpreadEnabled(
                            getAppContext(),
                            event.target.checked,
                          )
                        }
                      />{" "}
                      {t("tuning.autocanonizerStaggeredTempoLock")}
                    </label>
                    <HelpTooltip
                      text={t("tuning.autocanonizerStaggeredTempoLockTooltip")}
                    />
                  </div>
                </div>
                <div className="multi-time-sig-controls">
                  <div className="multi-time-sig-mode">
                    <label htmlFor="autocanonizer-beats-per-bar">
                      {t("tuning.autocanonizerBeatsPerBar")}
                    </label>
                    <select
                      id="autocanonizer-beats-per-bar"
                      aria-label={t("tuning.autocanonizerBeatsPerBar")}
                      value={autocanonizerBarLockBeatsPerBar}
                      onChange={(event) =>
                        setAutocanonizerBarLockBeatsPerBar(
                          getAppContext(),
                          Number(event.target.value),
                        )
                      }
                    >
                      {[2, 3, 4, 5, 6, 7, 8].map((count) => (
                        <option key={count} value={count}>
                          {count === 4 ? "4/4 (4)" : String(count)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="multi-time-sig-mode">
                    <label htmlFor="autocanonizer-round-step-bars">
                      {t("tuning.autocanonizerRoundStepBars")}
                    </label>
                    <select
                      id="autocanonizer-round-step-bars"
                      aria-label={t("tuning.autocanonizerRoundStepBars")}
                      value={autocanonizerRoundStepBars}
                      onChange={(event) =>
                        setAutocanonizerRoundStepBars(
                          getAppContext(),
                          Number(
                            event.target.value,
                          ) as AutocanonizerRoundStepBars,
                        )
                      }
                    >
                      {[1, 2, 4, 8].map((bars) => (
                        <option key={bars} value={bars}>
                          {bars}
                        </option>
                      ))}
                    </select>
                    <span id="autocanonizer-round-summary" className="hint">
                      {t("tuning.autocanonizerPhraseSummary", {
                        bars: autocanonizerRoundStepBars,
                        beats:
                          autocanonizerBarLockBeatsPerBar *
                          autocanonizerRoundStepBars,
                      })}
                    </span>
                  </div>
                  <div className="hint">
                    {t("tuning.autocanonizerStaggeredRoundHint")}
                  </div>
                </div>
              </>
            )}
          </div>
        ) : null}

        {isJukeboxMode || isAutocanonizerMode ? (
          <div id="tuning-panel-audio" className="tuning-visuals-section">
            <h3>{t("tuning.audioTitle")}</h3>
            <div className="checkbox-row visuals-checkbox-row">
              <label>
                <input
                  id="audio-normalization-toggle"
                  type="checkbox"
                  checked={audioNormalizationEnabled}
                  onChange={(event) =>
                    setAudioNormalizationEnabled(event.target.checked)
                  }
                />{" "}
                {t("tuning.audioNormalization")}
              </label>
            </div>
            <div className="hint">{t("tuning.audioNormalizationHint")}</div>
          </div>
        ) : null}

        <div id="tuning-panel-visuals" className="tuning-visuals-section">
          <h3>Visuals</h3>
          {isJukeboxMode ? (
            <>
              <div className="checkbox-row visuals-checkbox-row">
                <label>
                  <input
                    id="use-square-beats"
                    type="checkbox"
                    checked={visualPreferences.useSquareBeats}
                    onChange={(event) =>
                      updateVisualPreferences({
                        useSquareBeats: event.target.checked,
                      })
                    }
                  />{" "}
                  Square beats
                </label>
                <label>
                  <input
                    id="use-alt-seek-shape"
                    type="checkbox"
                    checked={visualPreferences.useAltSeekShape}
                    onChange={(event) =>
                      updateVisualPreferences({
                        useAltSeekShape: event.target.checked,
                      })
                    }
                  />{" "}
                  Alternate Seek Shape
                </label>
                <label>
                  <input
                    id="branch-lookahead-toggle"
                    type="checkbox"
                    checked={branchLookaheadEnabled}
                    onChange={(event) =>
                      toggleBranchLookahead(event.target.checked)
                    }
                  />{" "}
                  Show upcoming branches
                </label>
              </div>
              {branchLookaheadEnabled ? (
                <RangeRow
                  id="branch-lookahead-count"
                  label="Upcoming branches:"
                  valueText={`${branchLookaheadCount}`}
                  min={MIN_BRANCH_LOOKAHEAD_COUNT}
                  max={MAX_BRANCH_LOOKAHEAD_COUNT}
                  step={1}
                  value={branchLookaheadCount}
                  onChange={updateBranchLookaheadCount}
                />
              ) : null}

              <div className="visuals-subpanel">
                <div className="visuals-subpanel-header">
                  <h4 className="visuals-subpanel-title">
                    {t("tuning.cameraTitle")}
                  </h4>
                </div>
                <div className="checkbox-row visuals-checkbox-row">
                  <label>
                    <input
                      id="follow-playhead-2d"
                      type="checkbox"
                      checked={Boolean(visualPreferences.followPlayhead2D)}
                      onChange={(event) =>
                        updateVisualPreferences({
                          followPlayhead2D: event.target.checked,
                        })
                      }
                    />{" "}
                    {t("tuning.followPlayhead2D")}
                  </label>
                  <label>
                    <input
                      id="lock-2d-viewport"
                      type="checkbox"
                      checked={Boolean(visualPreferences.lock2DViewport)}
                      onChange={(event) =>
                        updateVisualPreferences({
                          lock2DViewport: event.target.checked,
                        })
                      }
                    />{" "}
                    Lock 2D pan &amp; zoom
                  </label>
                </div>
                {visualPreferences.followPlayhead2D ? (
                  <>
                    <RangeRow
                      id="follow-playhead-2d-zoom"
                      label={t("tuning.followPlayhead2DZoom")}
                      valueText={`${clampFollow2DZoom(visualPreferences.followPlayhead2DZoom).toFixed(1)}×`}
                      min={MIN_FOLLOW_2D_ZOOM}
                      max={MAX_FOLLOW_2D_ZOOM}
                      step={0.1}
                      value={clampFollow2DZoom(
                        visualPreferences.followPlayhead2DZoom,
                      )}
                      onChange={(value) =>
                        updateVisualPreferences({ followPlayhead2DZoom: value })
                      }
                    />
                    <div className="checkbox-row">
                      <label>
                        <input
                          id="follow-playhead-2d-orient"
                          type="checkbox"
                          checked={Boolean(
                            visualPreferences.followPlayhead2DOrient,
                          )}
                          onChange={(event) =>
                            updateVisualPreferences({
                              followPlayhead2DOrient: event.target.checked,
                            })
                          }
                        />{" "}
                        {t("tuning.followPlayhead2DOrient")}
                      </label>
                    </div>
                  </>
                ) : null}
                <div className="visuals-subpanel-body">
                  <div className="multi-time-sig-mode">
                    <label htmlFor="three-d-camera-mode">3D camera</label>
                    <select
                      id="three-d-camera-mode"
                      value={visualPreferences.threeDCameraMode ?? "orbit"}
                      onChange={(event) =>
                        updateVisualPreferences({
                          threeDCameraMode: event.target
                            .value as ThreeDCameraMode,
                        })
                      }
                    >
                      <option value="orbit">Orbit</option>
                      <option value="follow">Focus on playhead</option>
                      <option value="still">Still</option>
                    </select>
                  </div>
                  <RangeRow
                    id="three-d-camera-zoom"
                    label={t("tuning.threeDCameraZoom")}
                    valueText={`${clampThreeDCameraZoom(visualPreferences.threeDCameraZoom).toFixed(1)}×`}
                    min={MIN_THREE_D_CAMERA_ZOOM}
                    max={MAX_THREE_D_CAMERA_ZOOM}
                    step={0.1}
                    value={clampThreeDCameraZoom(
                      visualPreferences.threeDCameraZoom,
                    )}
                    onChange={(value) =>
                      updateVisualPreferences({ threeDCameraZoom: value })
                    }
                  />
                </div>
              </div>
            </>
          ) : null}

          {isJukeboxMode || isAutocanonizerMode ? (() => {
            const requestedDensity = normalizeVisualDensity(
              visualPreferences.visualDensity,
            );
            const effectiveVisualDensity =
              trackVisualSubdivisions >= requestedDensity
                ? requestedDensity
                : trackVisualSubdivisions;
            const promptTarget: 2 | 4 | 8 | 16 | 32 | 64 | 128 | null =
              pendingVisualDensityPrompt &&
              pendingVisualDensityPrompt > trackVisualSubdivisions
                ? pendingVisualDensityPrompt
                : requestedDensity > trackVisualSubdivisions
                  ? (requestedDensity as 2 | 4 | 8 | 16 | 32 | 64 | 128)
                  : null;
            const selectValue = promptTarget ?? effectiveVisualDensity;
            const hasAdminKey = Boolean(getAdminKey());
            const adminBlocked = reanalyzeAdminOnly && !hasAdminKey;
            const canReanalyzeVisual =
              Boolean(lastJobId) && !adminBlocked && !visualReanalyzeBusy;

            return (
              <div className="visuals-subpanel">
                <div className="visuals-subpanel-header">
                  <h4 className="visuals-subpanel-title">
                    {t("tuning.visualDetailTitle")}
                  </h4>
                </div>
                <div className="visuals-subpanel-body">
                  <div className="multi-time-sig-mode">
                    <label htmlFor="visual-density">
                      {t("tuning.visualDensity")}
                    </label>
                    <select
                      id="visual-density"
                      value={String(selectValue)}
                      onChange={(event) => {
                        const nextDensity = normalizeVisualDensity(
                          event.target.value,
                        );
                        if (
                          nextDensity === 1 ||
                          trackVisualSubdivisions >= nextDensity
                        ) {
                          setPendingVisualDensityPrompt(null);
                          updateVisualPreferences({
                            visualDensity: nextDensity,
                          });
                        } else {
                          setPendingVisualDensityPrompt(nextDensity);
                        }
                      }}
                    >
                      {VISUAL_DENSITY_OPTIONS.map((density) => (
                        <option key={density} value={String(density)}>
                          {t(`tuning.visualDensity${density}x`)}
                        </option>
                      ))}
                    </select>
                    {!promptTarget && Boolean(lastJobId) && !adminBlocked ? (
                      <button
                        id="visual-density-reanalyze-now"
                        type="button"
                        disabled={visualReanalyzeBusy}
                        title={t("tuning.visualDensityReanalyzeNowTitle", {
                          target: effectiveVisualDensity,
                        })}
                        onClick={async () => {
                          const pending = getPendingReanalyze();
                          if (!pending) {
                            return;
                          }
                          setVisualReanalyzeBusy(true);
                          try {
                            const ok = await performReanalyze(
                              getAppContext(),
                              pending,
                              { visualSubdivisions: effectiveVisualDensity },
                            );
                            if (ok) {
                              setPendingVisualDensityPrompt(null);
                              useAppStore.setState({
                                tuningModalOpen: false,
                              });
                            }
                          } finally {
                            setVisualReanalyzeBusy(false);
                          }
                        }}
                      >
                        {t("tuning.visualDensityReanalyzeNow")}
                      </button>
                    ) : null}
                  </div>
                  {promptTarget ? (
                    <div
                      id="visual-density-reanalyze-prompt"
                      className="visual-density-reanalyze-prompt"
                    >
                      <div className="hint">
                        {adminBlocked
                          ? t("tuning.visualDensityReanalyzeAdminOnly")
                          : !lastJobId
                            ? t("tuning.visualDensityReanalyzeUnavailable", {
                                target: promptTarget,
                              })
                            : t("tuning.visualDensityReanalyzePrompt", {
                                current: trackVisualSubdivisions,
                                target: promptTarget,
                              })}
                      </div>
                      <div className="checkbox-row">
                        {canReanalyzeVisual ? (
                          <button
                            id="visual-density-reanalyze-confirm"
                            type="button"
                            disabled={visualReanalyzeBusy}
                            onClick={async () => {
                              const pending = getPendingReanalyze();
                              if (!pending) {
                                return;
                              }
                              setVisualReanalyzeBusy(true);
                              try {
                                updateVisualPreferences({
                                  visualDensity: promptTarget,
                                });
                                const ok = await performReanalyze(
                                  getAppContext(),
                                  pending,
                                  { visualSubdivisions: promptTarget },
                                );
                                if (ok) {
                                  setPendingVisualDensityPrompt(null);
                                  useAppStore.setState({
                                    tuningModalOpen: false,
                                  });
                                }
                              } finally {
                                setVisualReanalyzeBusy(false);
                              }
                            }}
                          >
                            {t("tuning.visualDensityReanalyzeConfirm", {
                              target: promptTarget,
                            })}
                          </button>
                        ) : null}
                        <button
                          id="visual-density-reanalyze-cancel"
                          type="button"
                          onClick={() => {
                            setPendingVisualDensityPrompt(null);
                            if (requestedDensity > trackVisualSubdivisions) {
                              updateVisualPreferences({
                                visualDensity: trackVisualSubdivisions,
                              });
                            }
                          }}
                        >
                          {t("tuning.visualDensityReanalyzeCancel", {
                            current: trackVisualSubdivisions,
                          })}
                        </button>
                      </div>
                    </div>
                  ) : null}
                  {effectiveVisualDensity > 1 ? (
                    <div className="checkbox-row">
                      <label>
                        <input
                          id="sub-beat-snap"
                          type="checkbox"
                          checked={Boolean(visualPreferences.subBeatSnap)}
                          onChange={(event) =>
                            updateVisualPreferences({
                              subBeatSnap: event.target.checked,
                            })
                          }
                        />{" "}
                        {t("tuning.subBeatSnap")}
                      </label>
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })() : null}

          <div className="visuals-subpanel">
            <div className="visuals-subpanel-header">
              <label className="visuals-subpanel-toggle">
                <input
                  id="audio-visualizer-toggle"
                  type="checkbox"
                  checked={audioVisualizerEnabled}
                  onChange={(event) => {
                    localStorage.setItem(
                      "audioVisualizerEnabled",
                      String(event.target.checked),
                    );
                    useAppStore.setState({
                      audioVisualizerEnabled: event.target.checked,
                    });
                  }}
                />
                <span>{t("tuning.audioVisualizerTitle")}</span>
              </label>
            </div>
            {audioVisualizerEnabled ? <AudioVisualizerPanel embedded /> : null}
          </div>

          <div className="visuals-subpanel">
            <div className="visuals-subpanel-header">
              <label className="visuals-subpanel-toggle">
                <input
                  id="bpm-bar-toggle"
                  type="checkbox"
                  checked={bpmBarEnabled}
                  onChange={(event) => toggleBpmBar(event.target.checked)}
                />
                <span>{t("tuning.bpmBarTitle")}</span>
              </label>
            </div>
            {showBpmBarPanel ? (
              <div
                id="bpm-bar-time-sig-controls"
                className="visuals-subpanel-body"
              >
              {bpmBarEnabled ? (
                <>
                  <div className="multi-time-sig-mode">
                    <label htmlFor="bpm-bar-style">
                      {t("tuning.bpmBarStyleLabel")}
                    </label>
                    <select
                      id="bpm-bar-style"
                      aria-label={t("tuning.bpmBarStyleLabel")}
                      value={bpmBarStyle}
                      onChange={(event) =>
                        updateBpmBarStyle(event.target.value as BpmBarStyle)
                      }
                    >
                      <option value="pulse">
                        {t("tuning.bpmBarStylePulse")}
                      </option>
                      <option value="smooth">
                        {t("tuning.bpmBarStyleSmooth")}
                      </option>
                      <option value="smooth-pulse">
                        {t("tuning.bpmBarStyleSmoothPulse")}
                      </option>
                    </select>
                  </div>
                  <div className="checkbox-row">
                    <label>
                      <input
                        id="bpm-bar-metronome-toggle"
                        type="checkbox"
                        checked={metronomeEnabled}
                        onChange={(event) =>
                          setBpmBarMetronomeEnabled(
                            getAppContext(),
                            event.target.checked,
                          )
                        }
                      />{" "}
                      {t("audioModes.metronome")}
                    </label>
                  </div>
                  {metronomeEnabled ? (
                    <RangeRow
                      id="metronome-volume"
                      label={t("audioModes.metronomeVolume")}
                      valueText={`${metronomeVolumePct}%`}
                      min={MIN_METRONOME_VOLUME_PCT}
                      max={MAX_METRONOME_VOLUME_PCT}
                      step={5}
                      value={metronomeVolumePct}
                      onChange={(value) =>
                        setBpmBarMetronomeVolumePct(getAppContext(), value)
                      }
                    />
                  ) : null}
                  <div className="multi-time-sig-mode">
                    <label htmlFor="bpm-bar-time-sig-mode">
                      {t("tuning.bpmBarTimeSignatureLabel")}
                    </label>
                    <select
                      id="bpm-bar-time-sig-mode"
                      aria-label={t("tuning.bpmBarTimeSignatureLabel")}
                      value={bpmBarTimeSignatureMode}
                      onChange={(event) =>
                        updateBpmBarTimeSignatureMode(
                          event.target.value as BpmBarTimeSignatureMode,
                        )
                      }
                    >
                      <option value="auto">
                        {t("tuning.bpmBarTimeSignatureAuto")}
                      </option>
                      <option value="off">
                        {t("tuning.bpmBarTimeSignatureOff")}
                      </option>
                      <option value="custom">
                        {t("tuning.bpmBarTimeSignatureCustom")}
                      </option>
                    </select>
                  </div>
                </>
              ) : null}
              {showTimeSignatureFraction ? (
                <div className="multi-time-sig-fraction">
                  <input
                    id="bpm-bar-numerator"
                    type="number"
                    min={MIN_TIME_SIGNATURE_NUMERATOR}
                    max={MAX_TIME_SIGNATURE_NUMERATOR}
                    step={1}
                    aria-label={t("tuning.timeSignatureNumeratorAria")}
                    value={bpmBarNumerator}
                    onChange={(event) => {
                      const parsed = Number.parseInt(event.target.value, 10);
                      if (!Number.isFinite(parsed)) {
                        return;
                      }
                      updateBpmBarNumerator(parsed);
                    }}
                  />
                  <span className="multi-time-sig-slash">/</span>
                  <select
                    id="bpm-bar-denominator"
                    aria-label={t("tuning.timeSignatureDenominatorAria")}
                    value={bpmBarDenominator}
                    onChange={(event) => {
                      const parsed = Number.parseInt(event.target.value, 10);
                      if (!Number.isFinite(parsed)) {
                        return;
                      }
                      updateBpmBarDenominator(parsed);
                    }}
                  >
                    {TIME_SIGNATURE_DENOMINATOR_OPTIONS.map((den) => (
                      <option key={den} value={den}>
                        {den}
                      </option>
                    ))}
                  </select>
                  <span id="bpm-bar-step-beats" className="hint">
                    {t(
                      isSmoothBpmBarStyle(bpmBarStyle)
                        ? "tuning.bpmBarBeats"
                        : "tuning.bpmBarSegments",
                      {
                        count: bpmBarSegmentCount,
                      },
                    )}
                    {bpmBarActiveGroupingText
                      ? ` · ${bpmBarActiveGroupingText}`
                      : ""}
                  </span>
                </div>
              ) : null}
              {showTimeSignatureFraction &&
              bpmBarPulseSpec.subdivisionsPerBar >= 5 &&
              bpmBarPulseSpec.subdivisionsPerBar <= MAX_BPM_BAR_SEGMENTS ? (
                <div className="multi-time-sig-mode bpm-bar-grouping-row">
                  <label htmlFor="bpm-bar-grouping">
                    {t("tuning.bpmBarGroupingLabel")}
                  </label>
                  <input
                    id="bpm-bar-grouping"
                    type="text"
                    inputMode="numeric"
                    aria-label={t("tuning.bpmBarGroupingLabel")}
                    placeholder={
                      bpmBarDefaultGroupingText ||
                      String(bpmBarPulseSpec.subdivisionsPerBar)
                    }
                    value={bpmBarGrouping}
                    onChange={(event) =>
                      setBpmBarGrouping(getAppContext(), event.target.value)
                    }
                  />
                </div>
              ) : null}
              {showBeatOffsetStepper ? (
                <div className="multi-time-sig-offset-row">
                  <div className="multi-time-sig-offset-header">
                    <span>{t("tuning.bpmBarBeatOffset")}</span>
                  </div>
                  <div className="multi-time-sig-stepper">
                    <button
                      type="button"
                      id="bpm-bar-beat-offset-dec"
                      aria-label="-"
                      disabled={
                        bpmBarBeatOffset <= MIN_TIME_SIGNATURE_TRACK_OFFSET
                      }
                      onClick={() =>
                        updateBpmBarBeatOffset(bpmBarBeatOffset - 1)
                      }
                    >
                      -
                    </button>
                    <input
                      id="bpm-bar-beat-offset"
                      type="number"
                      min={MIN_TIME_SIGNATURE_TRACK_OFFSET}
                      max={MAX_TIME_SIGNATURE_TRACK_OFFSET}
                      step={1}
                      aria-label={t("tuning.bpmBarBeatOffset")}
                      value={bpmBarBeatOffset}
                      onChange={(event) => {
                        const parsed = Number.parseInt(
                          event.target.value,
                          10,
                        );
                        if (!Number.isFinite(parsed)) {
                          return;
                        }
                        updateBpmBarBeatOffset(parsed);
                      }}
                    />
                    <button
                      type="button"
                      id="bpm-bar-beat-offset-inc"
                      aria-label="+"
                      disabled={
                        bpmBarBeatOffset >= MAX_TIME_SIGNATURE_TRACK_OFFSET
                      }
                      onClick={() =>
                        updateBpmBarBeatOffset(bpmBarBeatOffset + 1)
                      }
                    >
                      +
                    </button>
                  </div>
                </div>
              ) : null}
              {playMode === "jukebox" ? renderBarAlignmentGroup() : null}
              {bpmBarEnabled && !multiTrackEnabled ? (
                <MeterMapEditor
                  sections={meterMapSections}
                  source={meterMapSource}
                  curatedEntry={meterMapCuratedEntry}
                  curatedDisabled={meterMapCuratedDisabled}
                  adminPin={meterMapAdminPin}
                  adminPinDisabled={meterMapAdminPinDisabled}
                  bpmBarTimeSignatureMode={bpmBarTimeSignatureMode}
                  currentTimeSec={jukeboxCurrentSeconds}
                  currentBeatIndex={lastBeatIndex}
                  beats={vizBeats}
                  defaultNumerator={bpmBarNumerator}
                  defaultDenominator={bpmBarDenominator}
                  barAlignmentMode={activeBarAlignmentMode}
                  isAdmin={isAdmin && Boolean(lastJobId)}
                  adminSaving={meterMapAdminSaving}
                  customPresets={meterMapCustomPresets}
                  labels={{
                    title: t("tuning.meterMapTitle"),
                    builtInBadge: (name) =>
                      t("tuning.meterMapBuiltInBadge", { name }),
                    adminPinBadge: (name) =>
                      name
                        ? t("tuning.meterMapAdminBadgeNamed", { name })
                        : t("tuning.meterMapAdminBadge"),
                    adminPinAvailableBadge: t("tuning.meterMapAdminAvailable"),
                    customBadge: (count) =>
                      t("tuning.meterMapCustomBadge", { count }),
                    disabledBadge: t("tuning.meterMapDisabledBadge"),
                    hintAutoRequired: t("tuning.meterMapAutoHint"),
                    pinAtCurrent: (time) =>
                      t("tuning.meterMapPinAtCurrent", { time }),
                    toolboxToggle: t("tuning.meterMapToolboxToggle"),
                    toolboxCommonSignaturesLabel: t(
                      "tuning.meterMapToolboxCommonSignatures",
                    ),
                    toolboxSignaturesLabel: t("tuning.meterMapToolboxSignatures"),
                    toolboxPatternsLabel: t("tuning.meterMapToolboxPatterns"),
                    toolboxDslPlaceholder: t("tuning.meterMapToolboxDslPlaceholder"),
                    toolboxDslApply: t("tuning.meterMapToolboxDslApply"),
                    toolboxCustomPresetsLabel: t("tuning.meterMapToolboxPresets"),
                    toolboxSavePresetPlaceholder: t(
                      "tuning.meterMapToolboxSavePresetPlaceholder",
                    ),
                    toolboxSavePresetAction: t("tuning.meterMapToolboxSavePreset"),
                    scoreImportButton: t("tuning.meterMapScoreImportButton"),
                    scoreImportHint: t("tuning.meterMapScoreImportHint"),
                    scoreAutoAlignAction: t("tuning.meterMapScoreAutoAlign"),
                    scoreAnchorCurrentAction: (time) =>
                      t("tuning.meterMapScoreAnchorCurrent", { time }),
                    scoreScaleLabel: t("tuning.meterMapScoreScale"),
                    usePhraseContext: t("tuning.meterMapUsePhraseContext"),
                    disableBuiltIn: t("tuning.meterMapDisableBuiltIn"),
                    enableBuiltIn: t("tuning.meterMapEnableBuiltIn"),
                    enableAdminPin: t("tuning.meterMapEnableAdminPin"),
                    resetToAdminPin: t("tuning.meterMapEnableAdminPin"),
                    resetToDefault: t("tuning.meterMapResetToDefault"),
                    clearAll: t("tuning.meterMapClearAll"),
                    jsonToggle: t("tuning.meterMapJsonToggle"),
                    jsonApply: t("tuning.meterMapJsonApply"),
                    jsonCopy: t("tuning.meterMapJsonCopy"),
                    jsonCopied: t("tuning.meterMapJsonCopied"),
                    timeAria: t("tuning.meterMapTimeAria"),
                    numeratorAria: t("tuning.timeSignatureNumeratorAria"),
                    denominatorAria: t("tuning.timeSignatureDenominatorAria"),
                    groupingPlaceholder: t("tuning.meterMapGroupingPlaceholder"),
                    groupingAria: t("tuning.bpmBarGroupingLabel"),
                    removeAria: t("tuning.meterMapRemoveAria"),
                    patternBadge: (count) =>
                      t("tuning.meterMapPatternBadge", { count }),
                    patternEditAria: t("tuning.meterMapPatternEditAria"),
                    adminBarTitle: t("tuning.meterMapAdminBarTitle"),
                    adminNamePlaceholder: t("tuning.meterMapAdminNamePlaceholder"),
                    adminSavePin: t("tuning.meterMapAdminSavePin"),
                    adminSavingPin: t("tuning.meterMapAdminSavingPin"),
                    adminClearPin: t("tuning.meterMapAdminClearPin"),
                  }}
                  onSectionsChange={(nextSections) =>
                    setTrackMeterMapSections(getAppContext(), nextSections)
                  }
                  onCuratedDisabledChange={(disabled) =>
                    setCuratedMeterMapDisabled(getAppContext(), disabled)
                  }
                  onAdminPinDisabledChange={(disabled) =>
                    setAdminMeterMapDisabled(getAppContext(), disabled)
                  }
                  onReset={() => resetTrackMeterMap(getAppContext())}
                  onSwitchToPhraseContext={
                    isJukeboxMode
                      ? () => setFormField("barAlignmentMode", "context")
                      : undefined
                  }
                  onAdminSavePin={(payload) =>
                    saveAdminMeterMapForCurrentTrack(getAppContext(), payload)
                  }
                  onAdminClearPin={() =>
                    clearAdminMeterMapForCurrentTrack(getAppContext())
                  }
                  onSaveCustomPreset={(preset) =>
                    saveCustomMeterPresetForEditor(preset)
                  }
                  onDeleteCustomPreset={(presetId) =>
                    deleteCustomMeterPresetForEditor(presetId)
                  }
                />
              ) : null}
              </div>
            ) : null}
          </div>
          {isJukeboxMode ? (
            <div className="visual-mode-group">
              <div className="label-line">Coloring</div>
              <div
                className="visual-mode-options"
                role="radiogroup"
                aria-label="Coloring"
              >
                {VISUAL_COLORING_OPTIONS.map((option) => (
                  <label key={option.id} className="visual-mode-option">
                    <input
                      id={option.id}
                      type="radio"
                      name="visual-effect-mode"
                      value={option.value}
                      checked={visualPreferences.visualEffectMode === option.value}
                      onChange={() =>
                        updateVisualPreferences({
                          visualEffectMode: option.value,
                        })
                      }
                    />{" "}
                    {option.label}
                  </label>
                ))}
              </div>
            </div>
          ) : null}
        </div>

        <div
          id="tuning-panel-extras"
          className={hasExtrasTab ? undefined : "hidden"}
        >
          <h3>{t("tuning.extras")}</h3>
          <div className="checkbox-row extras-checkbox-row">
            <label>
              <input
                id="extras-enabled"
                type="checkbox"
                checked={extras?.branchStatsEnabled ?? false}
                disabled={!hasExtrasTab}
                onChange={(event) =>
                  setExtrasField("branchStatsEnabled", event.target.checked)
                }
              />{" "}
              {t("tuning.showBranchStats")}
            </label>
            <label>
              <input
                id="bring-home-enabled"
                type="checkbox"
                checked={extras?.bringItHomeMode ?? false}
                disabled={!hasExtrasTab}
                onChange={(event) =>
                  setExtrasField("bringItHomeMode", event.target.checked)
                }
              />{" "}
              {t("tuning.bringItHome")}
            </label>
            <label>
              <input
                id="custom-anchor-enabled"
                type="checkbox"
                checked={extras?.customAnchorEnabled ?? false}
                disabled={!hasExtrasTab}
                onChange={(event) =>
                  setExtrasField("customAnchorEnabled", event.target.checked)
                }
              />{" "}
              {t("tuning.customAnchor")}
            </label>
          </div>
          <div id="jukebox-audio-mode-group" className="audio-mode-group">
            <div className="label-line">{t("tuning.audioMode")}</div>
            <div
              className="audio-mode-options"
              role="radiogroup"
              aria-label={t("tuning.audioMode")}
            >
              {audioModeOption(AUDIO_MODE_OPTIONS[0])}
              <div className="audio-mode-section">
                <div className="audio-mode-section-title">{t("tuning.playbackStyles")}</div>
                <div className="audio-mode-section-options">
                  {AUDIO_MODE_OPTIONS.filter(
                    (option) => option.section === "styles",
                  ).map(audioModeOption)}
                </div>
                {extras && audioModeSupportsIntensity(extras.audioMode) ? (
                  <RangeRow
                    id="audio-intensity"
                    label={t("tuning.audioIntensity")}
                    valueText={`${extras.audioIntensity}%`}
                    min={MIN_AUDIO_MODE_INTENSITY}
                    max={MAX_AUDIO_MODE_INTENSITY}
                    step={5}
                    value={extras.audioIntensity}
                    onChange={(value) => setExtrasField("audioIntensity", value)}
                  />
                ) : null}
              </div>
              <div className="audio-mode-section">
                <div className="audio-mode-section-title">{t("tuning.remixToys")}</div>
                <div className="audio-mode-section-options">
                  {AUDIO_MODE_OPTIONS.filter(
                    (option) =>
                      option.section === "toys" &&
                      (option.value !== "instrumental" ||
                        isInstrumentalModeAvailable()),
                  ).map(audioModeOption)}
                </div>
              </div>
            </div>
          </div>
        </div>

        {isJukeboxMode ? (
        <div id="tuning-panel-advanced" className="tuning-advanced-section">
          <h3>{t("tuning.advanced")}</h3>
          <RangeRow
            id="max-branches"
            label={t("tuning.maxBranches")}
            valueText={`${form?.maxBranches ?? 8}`}
            min={MIN_MAX_BRANCHES}
            max={MAX_MAX_BRANCHES}
            step={1}
            value={form?.maxBranches ?? 8}
            onChange={(value) => setFormField("maxBranches", value)}
            hint={
              <div className="hint">{t("tuning.maxBranchesHint")}</div>
            }
          />
        </div>
        ) : null}
      </div>
    </Modal>
  );
}
