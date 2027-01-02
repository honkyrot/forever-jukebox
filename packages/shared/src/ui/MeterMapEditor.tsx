import { useEffect, useRef, useState, type ChangeEvent } from "react";
import {
  COMMON_METER_TOOLBOX_SIGNATURES,
  MAX_CUSTOM_PRESET_NAME_LENGTH,
  MAX_TIME_SIGNATURE_NUMERATOR,
  MIN_TIME_SIGNATURE_NUMERATOR,
  ODD_METER_TOOLBOX_PATTERNS,
  ODD_METER_TOOLBOX_SIGNATURES,
  TIME_SIGNATURE_DENOMINATOR_OPTIONS,
  alignScoreToBeatsWithChromaDtw,
  applyPatternDslToSection,
  clampTimeSignatureDenominator,
  clampTimeSignatureNumerator,
  compileScoreToMeterSections,
  formatMeterBarListShorthand,
  formatMeterSectionPatternDsl,
  formatMeterTimestamp,
  formatTimeSignatureGrouping,
  parseMeterPatternDsl,
  parseMeterSectionsJson,
  parseMeterTimestamp,
  parseScoreFileBytes,
  parseTimeSignatureGrouping,
  resolveDefaultTimeSignatureGrouping,
  resolveSectionAnchorBeatIndex,
  resolveTimeSignaturePulseSpec,
  serializeMeterSectionsJson,
  summarizeParsedScore,
  type BarAlignmentMode,
  type CustomMeterPreset,
  type MeterBeatRef,
  type MeterSection,
  type ParsedScore,
  type ScoreBeatScale,
  type TrackMeterMap,
} from "../engine/index";

export interface ServerMeterMapPin {
  name?: string | null;
  note?: string | null;
  recommendedAlignment?: BarAlignmentMode | null;
  sections: MeterSection[];
  updatedAt?: string | null;
}

export interface MeterMapEditorLabels {
  title: string;
  builtInBadge: (name: string) => string;
  adminPinBadge?: (name: string | null) => string;
  adminPinAvailableBadge?: string;
  customBadge: (count: number) => string;
  disabledBadge: string;
  hintAutoRequired: string;
  pinAtCurrent: (time: string) => string;
  toolboxToggle?: string;
  toolboxCommonSignaturesLabel?: string;
  toolboxSignaturesLabel?: string;
  toolboxPatternsLabel?: string;
  toolboxDslPlaceholder?: string;
  toolboxDslApply?: string;
  toolboxCustomPresetsLabel?: string;
  toolboxSavePresetPlaceholder?: string;
  toolboxSavePresetAction?: string;
  toolboxDeletePresetAria?: string;
  scoreImportButton?: string;
  scoreImportHint?: string;
  scoreAutoAlignAction?: string;
  scoreAnchorCurrentAction?: (time: string) => string;
  scoreScaleLabel?: string;
  usePhraseContext: string;
  disableBuiltIn: string;
  enableBuiltIn: string;
  enableAdminPin?: string;
  resetToAdminPin?: string;
  resetToDefault: string;
  clearAll: string;
  jsonToggle: string;
  jsonApply: string;
  jsonCopy: string;
  jsonCopied: string;
  timeAria: string;
  numeratorAria: string;
  denominatorAria: string;
  groupingPlaceholder: string;
  groupingAria: string;
  removeAria: string;
  patternBadge: (count: number) => string;
  patternEditAria?: string;
  nudgeEarlierAria?: string;
  nudgeLaterAria?: string;
  halfBeatShiftAria?: string;
  adminBarTitle?: string;
  adminNamePlaceholder?: string;
  adminSavePin?: string;
  adminSavingPin?: string;
  adminClearPin?: string;
}

export interface MeterMapEditorProps {
  sections: readonly MeterSection[];
  source: "user" | "admin" | "curated" | "none";
  curatedEntry: TrackMeterMap | null;
  curatedDisabled: boolean;
  adminPin?: ServerMeterMapPin | null;
  adminPinDisabled?: boolean;
  bpmBarTimeSignatureMode: "auto" | "off" | "custom";
  currentTimeSec: number;
  currentBeatIndex?: number | null;
  beats?: readonly MeterBeatRef[] | null;
  defaultNumerator?: number;
  defaultDenominator?: number;
  barAlignmentMode?: BarAlignmentMode;
  isAdmin?: boolean;
  adminSaving?: boolean;
  customPresets?: readonly CustomMeterPreset[];
  labels: MeterMapEditorLabels;
  onSectionsChange: (sections: MeterSection[]) => void;
  onCuratedDisabledChange: (disabled: boolean) => void;
  onAdminPinDisabledChange?: (disabled: boolean) => void;
  onReset: () => void;
  onSwitchToPhraseContext?: () => void;
  onAdminSavePin?: (payload: {
    name?: string | null;
    sections: MeterSection[];
  }) => void | Promise<void>;
  onAdminClearPin?: () => void | Promise<void>;
  onSaveCustomPreset?: (preset: {
    name: string;
    dsl?: string;
    sections: MeterSection[];
  }) => void | Promise<void>;
  onDeleteCustomPreset?: (presetId: string) => void | Promise<void>;
}

/**
 * Editable section row with local text draft buffers for timestamp, grouping,
 * and an inline repeating-pattern / lead-in shorthand DSL drawer.
 */
function MeterSectionRow({
  section,
  index,
  beats,
  labels,
  onUpdate,
  onRemove,
}: {
  section: MeterSection;
  index: number;
  beats?: readonly MeterBeatRef[] | null;
  labels: MeterMapEditorLabels;
  onUpdate: (next: MeterSection) => void;
  onRemove: () => void;
}) {
  const resolvedAnchorBeat =
    beats && beats.length > 0
      ? resolveSectionAnchorBeatIndex(section, beats)
      : null;
  const displayStartSec =
    section.snapToOnset &&
    section.startBeat === undefined &&
    resolvedAnchorBeat !== null &&
    typeof beats?.[resolvedAnchorBeat]?.start === "number"
      ? (beats[resolvedAnchorBeat].start as number)
      : section.startTimeSec;
  const formattedTime = formatMeterTimestamp(displayStartSec);
  const spec = resolveTimeSignaturePulseSpec(
    section.numerator,
    section.denominator,
    section.grouping,
  );
  const activeGroupingText = section.grouping
    ? formatTimeSignatureGrouping(spec.groups)
    : "";
  const defaultGroupingText = formatTimeSignatureGrouping(
    resolveDefaultTimeSignatureGrouping(section.numerator, section.denominator),
  );
  const formattedDsl = formatMeterSectionPatternDsl(section);

  const [timeDraft, setTimeDraft] = useState(formattedTime);
  const [groupingDraft, setGroupingDraft] = useState(activeGroupingText);
  const [patternOpen, setPatternOpen] = useState(false);
  const [patternDraft, setPatternDraft] = useState(formattedDsl);
  const [patternError, setPatternError] = useState<string | null>(null);

  useEffect(() => {
    setTimeDraft(formattedTime);
  }, [formattedTime]);

  useEffect(() => {
    setGroupingDraft(activeGroupingText);
  }, [activeGroupingText]);

  useEffect(() => {
    setPatternDraft(formattedDsl);
  }, [formattedDsl]);

  const commitTime = () => {
    const parsed = parseMeterTimestamp(timeDraft);
    if (parsed === null) {
      setTimeDraft(formattedTime);
      return;
    }
    if (parsed !== section.startTimeSec || section.snapToOnset) {
      const { startBeat: _discardBeat, snapToOnset: _discardSnap, ...rest } =
        section;
      onUpdate({ ...rest, startTimeSec: parsed });
    }
  };

  const nudgeAnchorBeat = (delta: -1 | 1) => {
    const { snapToOnset: _discardSnap, ...rest } = section;
    if (beats && beats.length > 0 && resolvedAnchorBeat !== null) {
      const nextBeatIdx = Math.max(
        0,
        Math.min(beats.length - 1, resolvedAnchorBeat + delta),
      );
      const nextStartSec =
        typeof beats[nextBeatIdx]?.start === "number"
          ? Math.round((beats[nextBeatIdx].start as number) * 100) / 100
          : Math.max(
              0,
              Math.round((section.startTimeSec + delta * 0.35) * 100) / 100,
            );
      onUpdate({
        ...rest,
        startBeat: nextBeatIdx,
        startTimeSec: nextStartSec,
      });
      return;
    }
    const nextStartSec = Math.max(
      0,
      Math.round((section.startTimeSec + delta * 0.25) * 100) / 100,
    );
    onUpdate({ ...rest, startTimeSec: nextStartSec });
  };

  const toggleSubdivisionPhase = () => {
    const subs = Math.max(1, spec.subdivisionsPerBeat);
    const current = section.startSubdivision ?? 0;
    const next = (current + 1) % subs;
    const { startSubdivision: _prevSub, ...rest } = section;
    onUpdate(next > 0 ? { ...rest, startSubdivision: next } : rest);
  };

  const commitGrouping = () => {
    const trimmed = groupingDraft.trim();
    if (!trimmed) {
      if (section.grouping !== undefined) {
        const { grouping: _discardGrouping, pattern: _discardPattern, ...rest } =
          section;
        onUpdate(rest);
      }
      return;
    }
    const parsed = parseTimeSignatureGrouping(trimmed, spec.subdivisionsPerBar);
    if (!parsed) {
      setGroupingDraft(activeGroupingText);
      return;
    }
    const { pattern: _discardPattern, ...rest } = section;
    onUpdate({ ...rest, grouping: parsed });
  };

  const commitPatternDsl = () => {
    const parsed = parseMeterPatternDsl(patternDraft);
    if (!parsed.ok) {
      setPatternError(parsed.error);
      return;
    }
    setPatternError(null);
    onUpdate(applyPatternDslToSection(section, parsed.value));
    setPatternOpen(false);
  };

  const patternLength = section.pattern?.length ?? 0;
  const leadInLength = section.leadIn?.length ?? 0;
  const hasCycleOrLeadIn = patternLength >= 2 || leadInLength >= 1;

  return (
    <div className="meter-map-row-wrap" data-meter-row={index}>
      <div className="meter-map-row">
        <input
          id={`meter-map-time-${index}`}
          type="text"
          className="meter-map-time-input"
          aria-label={labels.timeAria}
          value={timeDraft}
          onChange={(event) => setTimeDraft(event.target.value)}
          onBlur={commitTime}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.currentTarget.blur();
            }
          }}
        />
        <button
          type="button"
          id={`meter-map-nudge-prev-${index}`}
          className="meter-map-nudge-btn"
          aria-label={labels.nudgeEarlierAria ?? "Shift section earlier by 1 beat"}
          title={labels.nudgeEarlierAria ?? "Shift section earlier by 1 beat"}
          onClick={() => nudgeAnchorBeat(-1)}
        >
          ‹
        </button>
        <button
          type="button"
          id={`meter-map-nudge-next-${index}`}
          className="meter-map-nudge-btn"
          aria-label={labels.nudgeLaterAria ?? "Shift section later by 1 beat"}
          title={labels.nudgeLaterAria ?? "Shift section later by 1 beat"}
          onClick={() => nudgeAnchorBeat(1)}
        >
          ›
        </button>
        {spec.subdivisionsPerBeat > 1 ? (
          <button
            type="button"
            id={`meter-map-half-beat-${index}`}
            className={
              (section.startSubdivision ?? 0) > 0
                ? "meter-map-nudge-btn is-active"
                : "meter-map-nudge-btn"
            }
            aria-pressed={(section.startSubdivision ?? 0) > 0}
            aria-label={
              labels.halfBeatShiftAria ?? "Toggle half-beat subdivision phase"
            }
            title={
              labels.halfBeatShiftAria ?? "Toggle half-beat subdivision phase"
            }
            onClick={toggleSubdivisionPhase}
          >
            {(section.startSubdivision ?? 0) > 0
              ? `+${section.startSubdivision}/${spec.subdivisionsPerBeat}`
              : "+½"}
          </button>
        ) : null}
        <input
          id={`meter-map-num-${index}`}
          type="number"
          className="meter-map-num-input"
          min={MIN_TIME_SIGNATURE_NUMERATOR}
          max={MAX_TIME_SIGNATURE_NUMERATOR}
          step={1}
          aria-label={labels.numeratorAria}
          value={section.numerator}
          onChange={(event) => {
            const parsed = Number.parseInt(event.target.value, 10);
            if (!Number.isFinite(parsed)) {
              return;
            }
            const { grouping: _g, pattern: _p, ...rest } = section;
            onUpdate({
              ...rest,
              numerator: clampTimeSignatureNumerator(parsed),
            });
          }}
        />
        <span className="multi-time-sig-slash">/</span>
        <select
          id={`meter-map-den-${index}`}
          aria-label={labels.denominatorAria}
          value={section.denominator}
          onChange={(event) => {
            const parsed = Number.parseInt(event.target.value, 10);
            if (!Number.isFinite(parsed)) {
              return;
            }
            const { grouping: _g, pattern: _p, ...rest } = section;
            onUpdate({
              ...rest,
              denominator: clampTimeSignatureDenominator(parsed),
            });
          }}
        >
          {TIME_SIGNATURE_DENOMINATOR_OPTIONS.map((den) => (
            <option key={den} value={den}>
              {den}
            </option>
          ))}
        </select>
        <input
          id={`meter-map-grouping-${index}`}
          type="text"
          className="meter-map-grouping-input"
          aria-label={labels.groupingAria}
          placeholder={defaultGroupingText || labels.groupingPlaceholder}
          value={groupingDraft}
          onChange={(event) => setGroupingDraft(event.target.value)}
          onBlur={commitGrouping}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.currentTarget.blur();
            }
          }}
        />
        <button
          type="button"
          id={`meter-map-pattern-toggle-${index}`}
          className={
            patternOpen || hasCycleOrLeadIn
              ? "meter-map-nudge-btn is-active"
              : "meter-map-nudge-btn"
          }
          aria-expanded={patternOpen}
          aria-label={
            labels.patternEditAria ?? "Edit repeating pattern or lead-in cycle"
          }
          title={
            labels.patternEditAria ?? "Edit repeating pattern or lead-in cycle"
          }
          onClick={() => {
            setPatternOpen((prev) => !prev);
            setPatternError(null);
            setPatternDraft(formattedDsl);
          }}
        >
          ↻
        </button>
        {patternLength >= 2 ? (
          <span className="meter-map-row-tag">
            {labels.patternBadge(patternLength)}
          </span>
        ) : null}
        {section.label ? (
          <span className="meter-map-row-tag">{section.label}</span>
        ) : null}
        <button
          type="button"
          id={`meter-map-remove-${index}`}
          className="meter-map-row-delete"
          aria-label={labels.removeAria}
          onClick={onRemove}
        >
          ×
        </button>
      </div>
      {patternOpen ? (
        <div className="meter-map-row-pattern-drawer">
          <input
            id={`meter-map-row-dsl-${index}`}
            type="text"
            className="meter-map-dsl-input"
            aria-label={
              labels.patternEditAria ?? "Edit repeating pattern or lead-in cycle"
            }
            placeholder={
              labels.toolboxDslPlaceholder ??
              "fib(1..21)/8 · ramp(9..7)/8 · 4x 11/8, 4/8 | 11/8"
            }
            value={patternDraft}
            onChange={(event) => {
              setPatternDraft(event.target.value);
              if (patternError) {
                setPatternError(null);
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                commitPatternDsl();
              }
            }}
            spellCheck={false}
          />
          <button
            type="button"
            id={`meter-map-row-dsl-apply-${index}`}
            className="meter-map-nudge-btn"
            onClick={commitPatternDsl}
          >
            {labels.toolboxDslApply ?? "Apply"}
          </button>
          {patternError ? (
            <div className="meter-map-json-error">{patternError}</div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Shared Tuning Modal editor for dynamic per-track meter timelines, built-in
 * odd-signature & pattern automation toolbox, reusable custom presets, live
 * beat-anchored pins, JSON import/export, and server-side admin pinning.
 */
export function MeterMapEditor({
  sections,
  source,
  curatedEntry,
  curatedDisabled,
  adminPin = null,
  adminPinDisabled = false,
  bpmBarTimeSignatureMode,
  currentTimeSec,
  currentBeatIndex,
  beats,
  defaultNumerator = 4,
  defaultDenominator = 4,
  barAlignmentMode,
  isAdmin = false,
  adminSaving = false,
  customPresets = [],
  labels,
  onSectionsChange,
  onCuratedDisabledChange,
  onAdminPinDisabledChange,
  onReset,
  onSwitchToPhraseContext,
  onAdminSavePin,
  onAdminClearPin,
  onSaveCustomPreset,
  onDeleteCustomPreset,
}: MeterMapEditorProps) {
  const [toolboxOpen, setToolboxOpen] = useState(false);
  const [dslDraft, setDslDraft] = useState("fib(1..21)/8");
  const [dslError, setDslError] = useState<string | null>(null);
  const [presetNameDraft, setPresetNameDraft] = useState("");
  const [presetError, setPresetError] = useState<string | null>(null);
  const [adminNameDraft, setAdminNameDraft] = useState(adminPin?.name ?? "");
  const [scorePanelOpen, setScorePanelOpen] = useState(false);
  const [loadedScore, setLoadedScore] = useState<ParsedScore | null>(null);
  const [scoreFilename, setScoreFilename] = useState<string>("");
  const [scoreAnchorBeat, setScoreAnchorBeat] = useState<number>(0);
  const [scoreAnchorSub, setScoreAnchorSub] = useState<number>(0);
  const [scoreBeatScale, setScoreBeatScale] = useState<ScoreBeatScale>(1);
  const [scoreAlignStatus, setScoreAlignStatus] = useState<string | null>(null);
  const [scoreError, setScoreError] = useState<string | null>(null);
  const [scoreBusy, setScoreBusy] = useState(false);
  const scoreFileInputRef = useRef<HTMLInputElement | null>(null);
  const [jsonOpen, setJsonOpen] = useState(false);
  const [jsonDraft, setJsonDraft] = useState("");
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setAdminNameDraft(adminPin?.name ?? "");
  }, [adminPin?.name]);

  const buildCurrentAnchor = (): Pick<
    MeterSection,
    "startTimeSec" | "startBeat"
  > => {
    const safeTime =
      Number.isFinite(currentTimeSec) && currentTimeSec >= 0
        ? Math.floor(currentTimeSec)
        : 0;
    const pinnedBeat =
      typeof currentBeatIndex === "number" &&
      Number.isInteger(currentBeatIndex) &&
      currentBeatIndex >= 0 &&
      beats?.[currentBeatIndex]
        ? beats[currentBeatIndex]
        : null;
    if (pinnedBeat) {
      return {
        startTimeSec:
          typeof pinnedBeat.start === "number"
            ? Math.round(pinnedBeat.start * 100) / 100
            : safeTime,
        startBeat:
          typeof pinnedBeat.localWhich === "number"
            ? pinnedBeat.localWhich
            : currentBeatIndex!,
      };
    }
    return { startTimeSec: safeTime };
  };

  const commitSections = (nextList: MeterSection[]) => {
    onSectionsChange(nextList);
    if (jsonOpen) {
      setJsonDraft(serializeMeterSectionsJson(nextList));
    }
  };

  const openJsonPanel = () => {
    const nextOpen = !jsonOpen;
    setJsonOpen(nextOpen);
    setJsonError(null);
    setCopied(false);
    if (nextOpen) {
      setJsonDraft(serializeMeterSectionsJson(sections));
    }
  };

  const handlePinCurrent = () => {
    const anchor = buildCurrentAnchor();
    const nextSection: MeterSection = {
      ...anchor,
      numerator: clampTimeSignatureNumerator(defaultNumerator),
      denominator: clampTimeSignatureDenominator(defaultDenominator),
    };
    commitSections([...sections, nextSection]);
  };

  const handleToolboxSignatureClick = (sig: {
    numerator: number;
    denominator: number;
    grouping?: number[];
  }) => {
    const anchor = buildCurrentAnchor();
    const nextSection: MeterSection = {
      ...anchor,
      numerator: sig.numerator,
      denominator: sig.denominator,
      ...(sig.grouping ? { grouping: sig.grouping.slice() } : {}),
    };
    commitSections([...sections, nextSection]);
  };

  const handleToolboxPatternClick = (item: { name: string; dsl: string }) => {
    setDslDraft(item.dsl);
    setDslError(null);
    const parsed = parseMeterPatternDsl(item.dsl);
    if (!parsed.ok) {
      setDslError(parsed.error);
      return;
    }
    const anchor = buildCurrentAnchor();
    const nextSection = applyPatternDslToSection(
      { ...anchor, label: item.name },
      parsed.value,
    );
    if (isAdmin && !adminNameDraft.trim()) {
      setAdminNameDraft(item.name);
    }
    commitSections([...sections, nextSection]);
  };

  const handleApplyDslPattern = () => {
    const parsed = parseMeterPatternDsl(dslDraft);
    if (!parsed.ok) {
      setDslError(parsed.error);
      return;
    }
    setDslError(null);
    const anchor = buildCurrentAnchor();
    const nextSection = applyPatternDslToSection(anchor, parsed.value);
    commitSections([...sections, nextSection]);
  };

  const handleApplyCustomPreset = (preset: CustomMeterPreset) => {
    if (preset.sections.length === 0) {
      return;
    }
    if (isAdmin && !adminNameDraft.trim()) {
      setAdminNameDraft(preset.name);
    }
    if (preset.dsl) {
      setDslDraft(preset.dsl);
    }
    // Single-section presets without an explicit beat anchor pin neatly at the
    // current playhead position; multi-section presets replace the full map.
    if (
      preset.sections.length === 1 &&
      preset.sections[0].startTimeSec === 0 &&
      preset.sections[0].startBeat === undefined
    ) {
      const anchor = buildCurrentAnchor();
      const cloned: MeterSection = {
        ...preset.sections[0],
        ...anchor,
        label: preset.sections[0].label ?? preset.name,
      };
      commitSections([...sections, cloned]);
      return;
    }
    commitSections(preset.sections.map((item) => ({ ...item })));
  };

  const handleSavePreset = () => {
    if (!onSaveCustomPreset) {
      return;
    }
    const cleanName = presetNameDraft.trim().slice(0, MAX_CUSTOM_PRESET_NAME_LENGTH);
    if (!cleanName) {
      setPresetError("Enter a preset name first.");
      return;
    }
    let presetSections: MeterSection[] = [];
    let presetDsl: string | undefined;

    if (sections.length > 0) {
      // Normalize single-section custom presets to a portable 0:00 template so
      // clicking them on another song pins cleanly at that song's playhead.
      if (sections.length === 1) {
        const only = sections[0];
        const { startBeat: _sb, snapToOnset: _so, ...rest } = only;
        presetSections = [{ ...rest, startTimeSec: 0 }];
        presetDsl = formatMeterSectionPatternDsl(only);
      } else {
        presetSections = sections.map((item) => ({ ...item }));
      }
    } else {
      const parsed = parseMeterPatternDsl(dslDraft);
      if (!parsed.ok) {
        setPresetError(parsed.error);
        return;
      }
      presetSections = [
        applyPatternDslToSection({ startTimeSec: 0, label: cleanName }, parsed.value),
      ];
      presetDsl = dslDraft.trim();
    }

    setPresetError(null);
    setPresetNameDraft("");
    void onSaveCustomPreset({
      name: cleanName,
      ...(presetDsl ? { dsl: presetDsl } : {}),
      sections: presetSections,
    });
  };

  const handleUpdateRow = (index: number, updated: MeterSection) => {
    commitSections(
      sections.map((item, idx) => (idx === index ? updated : item)),
    );
  };

  const handleRemoveRow = (index: number) => {
    commitSections(sections.filter((_, idx) => idx !== index));
  };

  const applyScoreGrid = (
    score: ParsedScore,
    anchorBeat: number,
    anchorSub: number,
    scale: ScoreBeatScale,
    statusNote?: string,
  ) => {
    const safeBeat = Math.max(
      0,
      beats && beats.length > 0 ? Math.min(beats.length - 1, anchorBeat) : anchorBeat,
    );
    const safeSub = anchorSub > 0 ? 1 : 0;
    const compiled = compileScoreToMeterSections(score, {
      anchorBeatIndex: safeBeat,
      anchorSubdivision: safeSub,
      beatScale: scale,
      beats,
    });
    setScoreAnchorBeat(safeBeat);
    setScoreAnchorSub(safeSub);
    setScoreBeatScale(scale);
    const anchorSec =
      typeof beats?.[safeBeat]?.start === "number"
        ? (beats[safeBeat].start as number)
        : 0;
    setScoreAlignStatus(
      statusNote ??
        `Beat grid · M1 @ ${formatMeterTimestamp(anchorSec)} (beat ${safeBeat + 1}${safeSub > 0 ? " +½" : ""}) · ${scale}×`,
    );
    commitSections(compiled);
  };

  const runScoreChromaAlign = (
    score: ParsedScore,
    scaleOption: ScoreBeatScale | "auto" = "auto",
  ) => {
    if (!beats || beats.length === 0) {
      applyScoreGrid(score, scoreAnchorBeat, scoreAnchorSub, scoreBeatScale);
      return;
    }
    const result = alignScoreToBeatsWithChromaDtw(score, beats, {
      beatScale: scaleOption,
    });
    setScoreAnchorBeat(result.anchorBeatIndex);
    setScoreAnchorSub(result.anchorSubdivision);
    setScoreBeatScale(result.beatScale);
    const anchorSec =
      typeof beats[result.anchorBeatIndex]?.start === "number"
        ? (beats[result.anchorBeatIndex].start as number)
        : 0;
    const pct = Math.round(result.confidence * 100);
    setScoreAlignStatus(
      `Chroma DTW · ${pct}% match · M1 @ ${formatMeterTimestamp(anchorSec)} (beat ${result.anchorBeatIndex + 1}) · ${result.beatScale}×`,
    );
    commitSections(result.sections);
  };

  const handleScoreFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) {
      return;
    }
    setScoreBusy(true);
    setScoreError(null);
    setScorePanelOpen(true);
    try {
      const buffer = await file.arrayBuffer();
      const parsed = await parseScoreFileBytes(new Uint8Array(buffer), file.name);
      if (parsed.measures.length === 0) {
        setScoreError("Score contained no readable measures.");
        return;
      }
      setLoadedScore(parsed);
      setScoreFilename(file.name);
      if (isAdmin && !adminNameDraft.trim() && parsed.title) {
        setAdminNameDraft(parsed.title.slice(0, 80));
      }

      const fallbackBeat =
        typeof currentBeatIndex === "number" &&
        Number.isInteger(currentBeatIndex) &&
        currentBeatIndex >= 0
          ? currentBeatIndex
          : 0;

      if (beats && beats.length > 0 && parsed.notes.length > 0) {
        const dtw = alignScoreToBeatsWithChromaDtw(parsed, beats, {
          beatScale: "auto",
        });
        if (dtw.confidence >= 0.35) {
          setScoreAnchorBeat(dtw.anchorBeatIndex);
          setScoreAnchorSub(dtw.anchorSubdivision);
          setScoreBeatScale(dtw.beatScale);
          const anchorSec =
            typeof beats[dtw.anchorBeatIndex]?.start === "number"
              ? (beats[dtw.anchorBeatIndex].start as number)
              : 0;
          setScoreAlignStatus(
            `Chroma DTW · ${Math.round(dtw.confidence * 100)}% match · M1 @ ${formatMeterTimestamp(anchorSec)} (beat ${dtw.anchorBeatIndex + 1}) · ${dtw.beatScale}×`,
          );
          commitSections(dtw.sections);
          return;
        }
        applyScoreGrid(
          parsed,
          fallbackBeat,
          0,
          dtw.beatScale,
          `Beat grid · M1 @ ${formatMeterTimestamp(typeof beats[fallbackBeat]?.start === "number" ? (beats[fallbackBeat].start as number) : 0)} · ${dtw.beatScale}× (low chroma match — nudge M1 or retry Auto-align)`,
        );
        return;
      }

      applyScoreGrid(parsed, fallbackBeat, 0, 1);
    } catch (err) {
      setScoreError(err instanceof Error ? err.message : String(err));
    } finally {
      setScoreBusy(false);
    }
  };

  const handleAnchorScoreAtCurrent = () => {
    if (!loadedScore) {
      return;
    }
    const anchor = buildCurrentAnchor();
    applyScoreGrid(loadedScore, anchor.startBeat ?? 0, 0, scoreBeatScale);
  };

  const handleApplyJson = () => {
    const parsed = parseMeterSectionsJson(jsonDraft);
    if (!parsed.ok) {
      setJsonError(parsed.error);
      return;
    }
    setJsonError(null);
    onSectionsChange(parsed.sections);
    setJsonDraft(serializeMeterSectionsJson(parsed.sections));
  };

  const handleCopyJson = () => {
    const text = serializeMeterSectionsJson(sections);
    setJsonDraft(text);
    if (
      typeof navigator !== "undefined" &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      navigator.clipboard
        .writeText(text)
        .then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1800);
        })
        .catch(() => {
          // Clipboard write may fail in non-secure contexts; textarea still holds JSON.
        });
    }
  };

  const parsedDslPreview = parseMeterPatternDsl(dslDraft);
  const dslPreviewText = parsedDslPreview.ok
    ? (() => {
        const { leadIn, pattern, primary } = parsedDslPreview.value;
        const loopBars = pattern.length >= 2 ? pattern : [primary];
        const loopText = formatMeterBarListShorthand(loopBars);
        if (leadIn.length > 0) {
          return `${formatMeterBarListShorthand(leadIn)} → ${loopText} ↻`;
        }
        return `${loopText} ↻`;
      })()
    : null;

  const activeRecommendedAlignment =
    source === "admin"
      ? adminPin?.recommendedAlignment
      : source === "curated"
        ? curatedEntry?.recommendedAlignment
        : undefined;

  const showPhraseContextShortcut =
    Boolean(onSwitchToPhraseContext) &&
    activeRecommendedAlignment === "context" &&
    barAlignmentMode !== "context";

  const formattedCurrentTime = formatMeterTimestamp(currentTimeSec);

  const badgeText =
    source === "admin"
      ? labels.adminPinBadge
        ? labels.adminPinBadge(adminPin?.name ?? null)
        : adminPin?.name
          ? `Pinned: ${adminPin.name}`
          : "Server pin"
      : source === "curated" && curatedEntry
        ? labels.builtInBadge(curatedEntry.title)
        : source === "user"
          ? labels.customBadge(sections.length)
          : adminPin && adminPinDisabled
            ? (labels.adminPinAvailableBadge ?? "Server pin available")
            : curatedEntry && curatedDisabled
              ? labels.disabledBadge
              : null;

  const activeNote =
    source === "admin"
      ? adminPin?.note
      : source === "curated"
        ? curatedEntry?.note
        : null;

  return (
    <div id="meter-map-section" className="meter-map-section">
      <div className="meter-map-header">
        <span className="meter-map-title">{labels.title}</span>
        {badgeText ? (
          <span id="meter-map-status-badge" className="meter-map-badge">
            {badgeText}
          </span>
        ) : null}
      </div>

      {activeNote ? <div className="hint">{activeNote}</div> : null}

      {sections.length > 0 && bpmBarTimeSignatureMode !== "auto" ? (
        <div className="hint">{labels.hintAutoRequired}</div>
      ) : null}

      <div className="meter-map-actions">
        <button
          type="button"
          id="meter-map-pin-current"
          onClick={handlePinCurrent}
        >
          {labels.pinAtCurrent(formattedCurrentTime)}
        </button>
        <button
          type="button"
          id="meter-map-toolbox-toggle"
          aria-expanded={toolboxOpen}
          className={toolboxOpen ? "is-active" : undefined}
          onClick={() => setToolboxOpen((prev) => !prev)}
        >
          {labels.toolboxToggle ?? "Toolbox"}
        </button>
        <button
          type="button"
          id="meter-map-score-toggle"
          aria-expanded={scorePanelOpen}
          className={scorePanelOpen ? "is-active" : undefined}
          onClick={() => setScorePanelOpen((prev) => !prev)}
        >
          {labels.scoreImportButton ?? "Import score"}
        </button>
        {showPhraseContextShortcut ? (
          <button
            type="button"
            id="meter-map-use-context"
            onClick={onSwitchToPhraseContext}
          >
            {labels.usePhraseContext}
          </button>
        ) : null}
        {adminPin && onAdminPinDisabledChange && source !== "user" ? (
          <button
            type="button"
            id="meter-map-toggle-admin-pin"
            onClick={() => onAdminPinDisabledChange(!adminPinDisabled)}
          >
            {adminPinDisabled
              ? (labels.enableAdminPin ?? "Use server pin")
              : labels.disableBuiltIn}
          </button>
        ) : null}
        {!adminPin && curatedEntry && source !== "user" ? (
          <button
            type="button"
            id="meter-map-toggle-curated"
            onClick={() => onCuratedDisabledChange(!curatedDisabled)}
          >
            {curatedDisabled ? labels.enableBuiltIn : labels.disableBuiltIn}
          </button>
        ) : null}
        {source === "user" ? (
          <button type="button" id="meter-map-reset" onClick={onReset}>
            {adminPin
              ? (labels.resetToAdminPin ?? "Use server pin")
              : curatedEntry
                ? labels.resetToDefault
                : labels.clearAll}
          </button>
        ) : null}
        <button
          type="button"
          id="meter-map-json-toggle"
          aria-expanded={jsonOpen}
          onClick={openJsonPanel}
        >
          {labels.jsonToggle}
        </button>
      </div>

      {scorePanelOpen ? (
        <div id="meter-map-score-panel" className="meter-map-toolbox">
          <div className="meter-map-toolbox-group">
            <span className="meter-map-toolbox-label">
              {labels.scoreImportHint ??
                "Import MIDI / MusicXML / MuseScore (.mid, .musicxml, .mxl, .mscz)"}
            </span>
            <div className="meter-map-actions">
              <input
                ref={scoreFileInputRef}
                id="meter-map-score-file"
                type="file"
                accept=".mid,.midi,.musicxml,.xml,.mxl,.mscz,.mscx"
                className="meter-map-file-input"
                onChange={(event) => void handleScoreFileChange(event)}
              />
              <button
                type="button"
                id="meter-map-score-pick"
                disabled={scoreBusy}
                onClick={() => scoreFileInputRef.current?.click()}
              >
                {scoreBusy
                  ? "Parsing..."
                  : loadedScore
                    ? `Replace (${scoreFilename || loadedScore.format})`
                    : "Choose .mid / .mxl / .mscz"}
              </button>
              {loadedScore ? (
                <>
                  <button
                    type="button"
                    id="meter-map-score-dtw"
                    disabled={scoreBusy || !beats || beats.length === 0 || loadedScore.notes.length === 0}
                    onClick={() => runScoreChromaAlign(loadedScore, "auto")}
                  >
                    {labels.scoreAutoAlignAction ?? "Auto-align (Chroma)"}
                  </button>
                  <button
                    type="button"
                    id="meter-map-score-anchor-current"
                    onClick={handleAnchorScoreAtCurrent}
                  >
                    {labels.scoreAnchorCurrentAction
                      ? labels.scoreAnchorCurrentAction(formattedCurrentTime)
                      : `Anchor M1 at ${formattedCurrentTime}`}
                  </button>
                </>
              ) : null}
            </div>
            {loadedScore ? (
              <>
                <div id="meter-map-score-summary" className="meter-map-dsl-preview">
                  {(() => {
                    const summary = summarizeParsedScore(loadedScore);
                    const metersText = summary.uniqueMeters.slice(0, 8).join(", ");
                    const namePrefix = loadedScore.title
                      ? `${loadedScore.title} · `
                      : "";
                    return `${namePrefix}${summary.measureCount} bars · ${summary.meterChangeCount} shift(s) (${metersText}${summary.uniqueMeters.length > 8 ? "…" : ""})`;
                  })()}
                </div>
                {scoreAlignStatus ? (
                  <div id="meter-map-score-status" className="meter-map-dsl-preview">
                    {scoreAlignStatus}
                  </div>
                ) : null}
                <div className="meter-map-score-controls">
                  <button
                    type="button"
                    id="meter-map-score-nudge-prev"
                    className="meter-map-nudge-btn"
                    aria-label="Shift imported score earlier by 1 beat"
                    onClick={() =>
                      applyScoreGrid(
                        loadedScore,
                        Math.max(0, scoreAnchorBeat - 1),
                        scoreAnchorSub,
                        scoreBeatScale,
                      )
                    }
                  >
                    ‹ M1
                  </button>
                  <button
                    type="button"
                    id="meter-map-score-nudge-next"
                    className="meter-map-nudge-btn"
                    aria-label="Shift imported score later by 1 beat"
                    onClick={() =>
                      applyScoreGrid(
                        loadedScore,
                        scoreAnchorBeat + 1,
                        scoreAnchorSub,
                        scoreBeatScale,
                      )
                    }
                  >
                    M1 ›
                  </button>
                  <button
                    type="button"
                    id="meter-map-score-half-beat"
                    className={
                      scoreAnchorSub > 0
                        ? "meter-map-nudge-btn is-active"
                        : "meter-map-nudge-btn"
                    }
                    aria-pressed={scoreAnchorSub > 0}
                    onClick={() =>
                      applyScoreGrid(
                        loadedScore,
                        scoreAnchorBeat,
                        scoreAnchorSub > 0 ? 0 : 1,
                        scoreBeatScale,
                      )
                    }
                  >
                    +½
                  </button>
                  <span className="meter-map-row-tag">
                    {labels.scoreScaleLabel ?? "Scale:"}
                  </span>
                  {([0.5, 1, 2] as const).map((scaleVal) => (
                    <button
                      key={scaleVal}
                      type="button"
                      id={`meter-map-score-scale-${String(scaleVal).replace(".", "_")}`}
                      className={
                        scoreBeatScale === scaleVal
                          ? "meter-map-nudge-btn is-active"
                          : "meter-map-nudge-btn"
                      }
                      aria-pressed={scoreBeatScale === scaleVal}
                      onClick={() =>
                        applyScoreGrid(
                          loadedScore,
                          scoreAnchorBeat,
                          scoreAnchorSub,
                          scaleVal,
                        )
                      }
                    >
                      {scaleVal === 0.5 ? "½×" : `${scaleVal}×`}
                    </button>
                  ))}
                </div>
              </>
            ) : null}
            {scoreError ? (
              <div id="meter-map-score-error" className="meter-map-json-error">
                {scoreError}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {toolboxOpen ? (
        <div id="meter-map-toolbox" className="meter-map-toolbox">
          <div className="meter-map-toolbox-group">
            <span className="meter-map-toolbox-label">
              {labels.toolboxCommonSignaturesLabel ?? "Common / even meters"}
            </span>
            <div className="meter-map-chip-row">
              {COMMON_METER_TOOLBOX_SIGNATURES.map((sig) => (
                <button
                  key={sig.id}
                  type="button"
                  id={`meter-map-chip-${sig.id}`}
                  className="meter-map-chip"
                  title={sig.hint ? `${sig.label} (${sig.hint})` : sig.label}
                  onClick={() => handleToolboxSignatureClick(sig)}
                >
                  {sig.label}
                </button>
              ))}
            </div>
          </div>

          <div className="meter-map-toolbox-group">
            <span className="meter-map-toolbox-label">
              {labels.toolboxSignaturesLabel ?? "Odd / irregular meters"}
            </span>
            <div className="meter-map-chip-row">
              {ODD_METER_TOOLBOX_SIGNATURES.map((sig) => (
                <button
                  key={sig.id}
                  type="button"
                  id={`meter-map-chip-${sig.id}`}
                  className="meter-map-chip"
                  title={sig.hint ? `${sig.label} (${sig.hint})` : sig.label}
                  onClick={() => handleToolboxSignatureClick(sig)}
                >
                  {sig.label}
                </button>
              ))}
            </div>
          </div>

          <div className="meter-map-toolbox-group">
            <span className="meter-map-toolbox-label">
              {labels.toolboxPatternsLabel ?? "Repeating patterns & generators"}
            </span>
            <div className="meter-map-chip-row">
              {ODD_METER_TOOLBOX_PATTERNS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  id={`meter-map-chip-${item.id}`}
                  className="meter-map-chip is-pattern"
                  title={item.description}
                  onClick={() => handleToolboxPatternClick(item)}
                >
                  {item.name}
                </button>
              ))}
            </div>
            <div className="meter-map-dsl-row">
              <input
                id="meter-map-dsl-input"
                type="text"
                className="meter-map-dsl-input"
                aria-label={
                  labels.toolboxPatternsLabel ??
                  "Repeating patterns & generators"
                }
                placeholder={
                  labels.toolboxDslPlaceholder ??
                  "fib(1..21)/8 · ramp(9..7)/8 · 4x 11/8, 4/8 | 11/8"
                }
                value={dslDraft}
                onChange={(event) => {
                  setDslDraft(event.target.value);
                  if (dslError) {
                    setDslError(null);
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    handleApplyDslPattern();
                  }
                }}
                spellCheck={false}
              />
              <button
                type="button"
                id="meter-map-dsl-apply"
                className="meter-map-nudge-btn"
                onClick={handleApplyDslPattern}
              >
                {labels.toolboxDslApply ?? "+ Pin pattern"}
              </button>
            </div>
            {dslError ? (
              <div id="meter-map-dsl-error" className="meter-map-json-error">
                {dslError}
              </div>
            ) : dslPreviewText ? (
              <div id="meter-map-dsl-preview" className="meter-map-dsl-preview">
                {dslPreviewText}
              </div>
            ) : null}
          </div>

          {onSaveCustomPreset || customPresets.length > 0 ? (
            <div
              id="meter-map-custom-presets"
              className="meter-map-toolbox-group"
            >
              <span className="meter-map-toolbox-label">
                {labels.toolboxCustomPresetsLabel ?? "Saved presets"}
              </span>
              {customPresets.length > 0 ? (
                <div className="meter-map-chip-row">
                  {customPresets.map((preset) => (
                    <span
                      key={preset.id}
                      className="meter-map-preset-chip-wrap"
                    >
                      <button
                        type="button"
                        id={`meter-map-preset-${preset.id}`}
                        className="meter-map-chip is-saved"
                        title={
                          preset.dsl ??
                          `${preset.sections.length} section(s)`
                        }
                        onClick={() => handleApplyCustomPreset(preset)}
                      >
                        {preset.name}
                      </button>
                      {onDeleteCustomPreset ? (
                        <button
                          type="button"
                          id={`meter-map-preset-del-${preset.id}`}
                          className="meter-map-chip-delete"
                          aria-label={
                            labels.toolboxDeletePresetAria ??
                            `Delete preset ${preset.name}`
                          }
                          onClick={() => void onDeleteCustomPreset(preset.id)}
                        >
                          ×
                        </button>
                      ) : null}
                    </span>
                  ))}
                </div>
              ) : null}
              {onSaveCustomPreset ? (
                <div className="meter-map-dsl-row">
                  <input
                    id="meter-map-preset-name-input"
                    type="text"
                    className="meter-map-dsl-input"
                    maxLength={MAX_CUSTOM_PRESET_NAME_LENGTH}
                    placeholder={
                      labels.toolboxSavePresetPlaceholder ??
                      "Save current as preset..."
                    }
                    value={presetNameDraft}
                    onChange={(event) => {
                      setPresetNameDraft(event.target.value);
                      if (presetError) {
                        setPresetError(null);
                      }
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        handleSavePreset();
                      }
                    }}
                  />
                  <button
                    type="button"
                    id="meter-map-preset-save-btn"
                    className="meter-map-nudge-btn"
                    onClick={handleSavePreset}
                  >
                    {labels.toolboxSavePresetAction ?? "Save"}
                  </button>
                </div>
              ) : null}
              {presetError ? (
                <div className="meter-map-json-error">{presetError}</div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {sections.length > 0 ? (
        <div id="meter-map-list" className="meter-map-list">
          {sections.map((section, idx) => (
            <MeterSectionRow
              key={`${idx}-${section.startTimeSec}-${section.startBeat ?? "t"}-${section.numerator}-${section.denominator}`}
              section={section}
              index={idx}
              beats={beats}
              labels={labels}
              onUpdate={(updated) => handleUpdateRow(idx, updated)}
              onRemove={() => handleRemoveRow(idx)}
            />
          ))}
        </div>
      ) : null}

      {isAdmin && onAdminSavePin ? (
        <div id="meter-map-admin-bar" className="meter-map-admin-bar">
          <span className="meter-map-toolbox-label">
            {labels.adminBarTitle ?? "Admin · Per-song server pin"}
          </span>
          <div className="meter-map-dsl-row">
            <input
              id="meter-map-admin-name"
              type="text"
              className="meter-map-dsl-input"
              maxLength={80}
              placeholder={
                labels.adminNamePlaceholder ??
                "Optional style name (e.g. Fibonacci → 21/8)"
              }
              value={adminNameDraft}
              onChange={(event) => setAdminNameDraft(event.target.value)}
            />
            <button
              type="button"
              id="meter-map-admin-save"
              className="meter-map-admin-save-btn"
              disabled={adminSaving || sections.length === 0}
              onClick={() =>
                void onAdminSavePin({
                  name: adminNameDraft.trim() || null,
                  sections: sections.map((item) => ({ ...item })),
                })
              }
            >
              {adminSaving
                ? (labels.adminSavingPin ?? "Saving...")
                : (labels.adminSavePin ?? "Pin for all users")}
            </button>
            {adminPin && onAdminClearPin ? (
              <button
                type="button"
                id="meter-map-admin-clear"
                className="meter-map-row-delete"
                disabled={adminSaving}
                onClick={() => void onAdminClearPin()}
              >
                {labels.adminClearPin ?? "Unpin"}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {jsonOpen ? (
        <div id="meter-map-json-panel" className="meter-map-json">
          <textarea
            id="meter-map-json-input"
            value={jsonDraft}
            onChange={(event) => {
              setJsonDraft(event.target.value);
              if (jsonError) {
                setJsonError(null);
              }
            }}
            spellCheck={false}
          />
          {jsonError ? (
            <div id="meter-map-json-error" className="meter-map-json-error">
              {jsonError}
            </div>
          ) : null}
          <div className="meter-map-actions">
            <button
              type="button"
              id="meter-map-json-apply"
              onClick={handleApplyJson}
            >
              {labels.jsonApply}
            </button>
            <button
              type="button"
              id="meter-map-json-copy"
              onClick={handleCopyJson}
            >
              {copied ? labels.jsonCopied : labels.jsonCopy}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
