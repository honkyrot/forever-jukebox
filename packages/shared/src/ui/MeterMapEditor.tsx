import { useEffect, useState } from "react";
import {
  MAX_TIME_SIGNATURE_NUMERATOR,
  MIN_TIME_SIGNATURE_NUMERATOR,
  TIME_SIGNATURE_DENOMINATOR_OPTIONS,
  clampTimeSignatureDenominator,
  clampTimeSignatureNumerator,
  formatMeterTimestamp,
  formatTimeSignatureGrouping,
  parseMeterSectionsJson,
  parseMeterTimestamp,
  parseTimeSignatureGrouping,
  resolveDefaultTimeSignatureGrouping,
  resolveSectionAnchorBeatIndex,
  resolveTimeSignaturePulseSpec,
  serializeMeterSectionsJson,
  type BarAlignmentMode,
  type MeterBeatRef,
  type MeterSection,
  type TrackMeterMap,
} from "../engine/index";

export interface MeterMapEditorLabels {
  title: string;
  builtInBadge: (name: string) => string;
  customBadge: (count: number) => string;
  disabledBadge: string;
  hintAutoRequired: string;
  pinAtCurrent: (time: string) => string;
  usePhraseContext: string;
  disableBuiltIn: string;
  enableBuiltIn: string;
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
  nudgeEarlierAria?: string;
  nudgeLaterAria?: string;
  halfBeatShiftAria?: string;
}

export interface MeterMapEditorProps {
  sections: readonly MeterSection[];
  source: "user" | "curated" | "none";
  curatedEntry: TrackMeterMap | null;
  curatedDisabled: boolean;
  bpmBarTimeSignatureMode: "auto" | "off" | "custom";
  currentTimeSec: number;
  currentBeatIndex?: number | null;
  beats?: readonly MeterBeatRef[] | null;
  defaultNumerator?: number;
  defaultDenominator?: number;
  barAlignmentMode?: BarAlignmentMode;
  labels: MeterMapEditorLabels;
  onSectionsChange: (sections: MeterSection[]) => void;
  onCuratedDisabledChange: (disabled: boolean) => void;
  onReset: () => void;
  onSwitchToPhraseContext?: () => void;
}

/**
 * Editable section row with local text draft buffers for timestamp and grouping
 * so users can type partial values smoothly before committing on blur/Enter.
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

  const [timeDraft, setTimeDraft] = useState(formattedTime);
  const [groupingDraft, setGroupingDraft] = useState(activeGroupingText);

  useEffect(() => {
    setTimeDraft(formattedTime);
  }, [formattedTime]);

  useEffect(() => {
    setGroupingDraft(activeGroupingText);
  }, [activeGroupingText]);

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
          : Math.max(0, Math.round((section.startTimeSec + delta * 0.35) * 100) / 100);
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

  const patternLength = section.pattern?.length ?? 0;

  return (
    <div className="meter-map-row" data-meter-row={index}>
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
          aria-label={labels.halfBeatShiftAria ?? "Toggle half-beat subdivision phase"}
          title={labels.halfBeatShiftAria ?? "Toggle half-beat subdivision phase"}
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
  );
}

/**
 * Shared Tuning Modal editor for dynamic per-track meter timelines, built-in
 * curated meter-map presets, live timestamp pins, and JSON import/export.
 */
export function MeterMapEditor({
  sections,
  source,
  curatedEntry,
  curatedDisabled,
  bpmBarTimeSignatureMode,
  currentTimeSec,
  currentBeatIndex,
  beats,
  defaultNumerator = 4,
  defaultDenominator = 4,
  barAlignmentMode,
  labels,
  onSectionsChange,
  onCuratedDisabledChange,
  onReset,
  onSwitchToPhraseContext,
}: MeterMapEditorProps) {
  const [jsonOpen, setJsonOpen] = useState(false);
  const [jsonDraft, setJsonDraft] = useState("");
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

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
    const nextSection: MeterSection = {
      startTimeSec:
        pinnedBeat && typeof pinnedBeat.start === "number"
          ? Math.round(pinnedBeat.start * 100) / 100
          : safeTime,
      ...(pinnedBeat
        ? {
            startBeat:
              typeof pinnedBeat.localWhich === "number"
                ? pinnedBeat.localWhich
                : currentBeatIndex!,
          }
        : {}),
      numerator: clampTimeSignatureNumerator(defaultNumerator),
      denominator: clampTimeSignatureDenominator(defaultDenominator),
    };
    const nextList = [...sections, nextSection];
    onSectionsChange(nextList);
    if (jsonOpen) {
      setJsonDraft(serializeMeterSectionsJson(nextList));
    }
  };

  const handleUpdateRow = (index: number, updated: MeterSection) => {
    const nextList = sections.map((item, idx) =>
      idx === index ? updated : item,
    );
    onSectionsChange(nextList);
    if (jsonOpen) {
      setJsonDraft(serializeMeterSectionsJson(nextList));
    }
  };

  const handleRemoveRow = (index: number) => {
    const nextList = sections.filter((_, idx) => idx !== index);
    onSectionsChange(nextList);
    if (jsonOpen) {
      setJsonDraft(serializeMeterSectionsJson(nextList));
    }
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

  const showPhraseContextShortcut =
    Boolean(onSwitchToPhraseContext) &&
    curatedEntry?.recommendedAlignment === "context" &&
    !curatedDisabled &&
    barAlignmentMode !== "context";

  const formattedCurrentTime = formatMeterTimestamp(currentTimeSec);

  return (
    <div id="meter-map-section" className="meter-map-section">
      <div className="meter-map-header">
        <span className="meter-map-title">{labels.title}</span>
        {source === "curated" && curatedEntry ? (
          <span id="meter-map-status-badge" className="meter-map-badge">
            {labels.builtInBadge(curatedEntry.title)}
          </span>
        ) : source === "user" ? (
          <span id="meter-map-status-badge" className="meter-map-badge">
            {labels.customBadge(sections.length)}
          </span>
        ) : curatedEntry && curatedDisabled ? (
          <span id="meter-map-status-badge" className="meter-map-badge">
            {labels.disabledBadge}
          </span>
        ) : null}
      </div>

      {source === "curated" && curatedEntry?.note ? (
        <div className="hint">{curatedEntry.note}</div>
      ) : null}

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
        {showPhraseContextShortcut ? (
          <button
            type="button"
            id="meter-map-use-context"
            onClick={onSwitchToPhraseContext}
          >
            {labels.usePhraseContext}
          </button>
        ) : null}
        {curatedEntry && source !== "user" ? (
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
            {curatedEntry ? labels.resetToDefault : labels.clearAll}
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
