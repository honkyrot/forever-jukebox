import {
  clampTimeSignatureDenominator,
  clampTimeSignatureNumerator,
  formatTimeSignatureGrouping,
  parseTimeSignatureGrouping,
  resolveTimeSignaturePulseSpec,
} from "./timeSignatureBranching";
import {
  MAX_METER_PATTERN_BARS,
  formatMeterLabel,
  normalizeMeterSections,
  type MeterBarSpec,
  type MeterSection,
} from "./meterMap";

export type MeterPatternGeneratorMode = "repeat" | "mirror";

export interface FibonacciPatternOptions {
  startA?: number;
  startB?: number;
  maxNumerator?: number;
  denominator?: number;
  mode?: MeterPatternGeneratorMode;
}

export interface StepRampPatternOptions {
  start?: number;
  end?: number;
  step?: number;
  denominator?: number;
  mirror?: boolean;
}

export interface ParsedMeterPatternDsl {
  leadIn: MeterBarSpec[];
  pattern: MeterBarSpec[];
  primary: MeterBarSpec;
}

export type ParseMeterPatternDslResult =
  | { ok: true; value: ParsedMeterPatternDsl }
  | { ok: false; error: string };

export interface OddMeterToolboxSignature {
  id: string;
  label: string;
  numerator: number;
  denominator: number;
  grouping?: number[];
  hint?: string;
}

export interface OddMeterToolboxPattern {
  id: string;
  name: string;
  dsl: string;
  description: string;
}

export interface CustomMeterPreset {
  id: string;
  name: string;
  dsl?: string;
  sections: MeterSection[];
  createdAt?: string;
}

export const MAX_CUSTOM_METER_PRESETS = 100;
export const MAX_CUSTOM_PRESET_NAME_LENGTH = 64;

/**
 * Common standard and even time signatures exposed as 1-click chips in the
 * meter editor toolbox so users can quickly return to 4/4, 2/4, 6/8, etc.
 */
export const COMMON_METER_TOOLBOX_SIGNATURES: readonly OddMeterToolboxSignature[] = [
  { id: "sig-4-4", label: "4/4", numerator: 4, denominator: 4, hint: "Common" },
  { id: "sig-2-4", label: "2/4", numerator: 2, denominator: 4, hint: "March" },
  { id: "sig-3-4", label: "3/4", numerator: 3, denominator: 4, hint: "Waltz" },
  { id: "sig-2-2", label: "2/2", numerator: 2, denominator: 2, hint: "Cut time" },
  { id: "sig-6-4", label: "6/4", numerator: 6, denominator: 4, grouping: [3, 3], hint: "3+3" },
  { id: "sig-4-8", label: "4/8", numerator: 4, denominator: 8, hint: "4 eighths" },
  { id: "sig-6-8", label: "6/8", numerator: 6, denominator: 8, grouping: [3, 3], hint: "3+3" },
  { id: "sig-8-8", label: "8/8", numerator: 8, denominator: 8, grouping: [3, 3, 2], hint: "3+3+2" },
  { id: "sig-12-8", label: "12/8", numerator: 12, denominator: 8, grouping: [3, 3, 3, 3], hint: "3+3+3+3" },
];

/**
 * Common odd and asymmetric signatures exposed as 1-click chips in the meter
 * editor toolbox.
 */
export const ODD_METER_TOOLBOX_SIGNATURES: readonly OddMeterToolboxSignature[] = [
  { id: "sig-5-4", label: "5/4", numerator: 5, denominator: 4, grouping: [3, 2], hint: "3+2" },
  { id: "sig-7-4", label: "7/4", numerator: 7, denominator: 4, grouping: [4, 3], hint: "4+3" },
  { id: "sig-5-8", label: "5/8", numerator: 5, denominator: 8, grouping: [2, 3], hint: "2+3" },
  { id: "sig-7-8", label: "7/8", numerator: 7, denominator: 8, grouping: [2, 2, 3], hint: "2+2+3" },
  { id: "sig-9-8", label: "9/8", numerator: 9, denominator: 8, grouping: [2, 2, 2, 3], hint: "2+2+2+3" },
  { id: "sig-11-8", label: "11/8", numerator: 11, denominator: 8, grouping: [3, 3, 3, 2], hint: "3+3+3+2" },
  { id: "sig-13-8", label: "13/8", numerator: 13, denominator: 8, grouping: [3, 3, 3, 2, 2], hint: "3+3+3+2+2" },
  { id: "sig-15-8", label: "15/8", numerator: 15, denominator: 8, grouping: [3, 3, 3, 3, 3], hint: "5×3" },
  { id: "sig-21-8", label: "21/8", numerator: 21, denominator: 8, grouping: [3, 3, 3, 3, 3, 3, 3], hint: "7×3" },
];

/**
 * Built-in repeating and generative pattern templates for odd-meter songs.
 */
export const ODD_METER_TOOLBOX_PATTERNS: readonly OddMeterToolboxPattern[] = [
  {
    id: "pat-fib-21",
    name: "Fibonacci → 21/8",
    dsl: "fib(1..21)/8",
    description: "1/8, 2/8, 3/8, 5/8, 8/8, 13/8, 21/8 repeating",
  },
  {
    id: "pat-fib-11-21",
    name: "Fib 1,1 → 21/8",
    dsl: "fib(1,1..21)/8",
    description: "1/8, 1/8, 2/8, 3/8, 5/8, 8/8, 13/8, 21/8 repeating",
  },
  {
    id: "pat-ramp-9-7",
    name: "9→8→7/8",
    dsl: "ramp(9..7)/8",
    description: "9/8, 8/8, 7/8 countdown cycle",
  },
  {
    id: "pat-5-7-8",
    name: "5/8 + 7/8",
    dsl: "5/8(2+3), 7/8(2+2+3)",
    description: "Alternating 5/8 and 7/8 cycle",
  },
  {
    id: "pat-blue-rondo",
    name: "Blue Rondo 9/8",
    dsl: "3x 9/8(2+2+2+3), 9/8(3+3+3)",
    description: "Three 2+2+2+3 bars + one 3+3+3 bar",
  },
  {
    id: "pat-11-12-8",
    name: "11/8 + 12/8",
    dsl: "11/8(3+3+3+2), 12/8(3+3+3+3)",
    description: "Alternating 11/8 and 12/8 cycle",
  },
];

/**
 * Generates an ascending (or mirrored ping-pong) Fibonacci sequence of bars up
 * to `maxNumerator` over `denominator` (e.g. 1/8, 2/8, 3/8, 5/8, 8/8, 13/8, 21/8).
 */
export function generateFibonacciMeterBars(
  options: FibonacciPatternOptions = {},
): MeterBarSpec[] {
  const startA = clampTimeSignatureNumerator(options.startA ?? 1);
  const startB = clampTimeSignatureNumerator(options.startB ?? 2);
  const maxNum = clampTimeSignatureNumerator(options.maxNumerator ?? 21);
  const denominator = clampTimeSignatureDenominator(options.denominator ?? 8);
  const mode = options.mode ?? "repeat";

  const numerators: number[] = [];
  let a = startA;
  let b = startB;

  if (a <= maxNum) {
    numerators.push(a);
  }
  while (b <= maxNum && numerators.length < MAX_METER_PATTERN_BARS) {
    numerators.push(b);
    const next = a + b;
    if (next <= b) {
      break;
    }
    a = b;
    b = next;
  }

  if (numerators.length === 0) {
    numerators.push(maxNum);
  }

  if (mode === "mirror" && numerators.length >= 3) {
    for (let i = numerators.length - 2; i >= 1; i -= 1) {
      if (numerators.length >= MAX_METER_PATTERN_BARS) {
        break;
      }
      numerators.push(numerators[i]);
    }
  }

  return numerators.map((numerator) => ({ numerator, denominator }));
}

/**
 * Generates an arithmetic step ramp of bar numerators from `start` to `end`
 * (ascending or descending, optionally mirrored into a ping-pong loop).
 */
export function generateStepRampMeterBars(
  options: StepRampPatternOptions = {},
): MeterBarSpec[] {
  const start = clampTimeSignatureNumerator(options.start ?? 9);
  const end = clampTimeSignatureNumerator(options.end ?? 7);
  const rawStep =
    typeof options.step === "number" && Number.isFinite(options.step)
      ? Math.max(1, Math.round(Math.abs(options.step)))
      : 1;
  const denominator = clampTimeSignatureDenominator(options.denominator ?? 8);
  const direction = end >= start ? 1 : -1;

  const numerators: number[] = [];
  let current = start;
  while (
    (direction > 0 ? current <= end : current >= end) &&
    numerators.length < MAX_METER_PATTERN_BARS
  ) {
    numerators.push(current);
    current += direction * rawStep;
  }
  if (numerators.length === 0) {
    numerators.push(start);
  }

  if (options.mirror && numerators.length >= 3) {
    for (let i = numerators.length - 2; i >= 1; i -= 1) {
      if (numerators.length >= MAX_METER_PATTERN_BARS) {
        break;
      }
      numerators.push(numerators[i]);
    }
  }

  return numerators.map((numerator) => ({ numerator, denominator }));
}

/**
 * Formats a single bar spec into concise shorthand (e.g. "7/8(2+2+3)").
 */
export function formatMeterBarShorthand(bar: MeterBarSpec): string {
  const label = formatMeterLabel(bar.numerator, bar.denominator);
  if (!bar.grouping) {
    return label;
  }
  const spec = resolveTimeSignaturePulseSpec(
    bar.numerator,
    bar.denominator,
    bar.grouping,
  );
  const groupText = formatTimeSignatureGrouping(spec.groups);
  return groupText ? `${label}(${groupText})` : label;
}

/**
 * Checks whether two normalized bar specs have identical meter and grouping.
 */
function barsEqual(a: MeterBarSpec, b: MeterBarSpec): boolean {
  if (a.numerator !== b.numerator || a.denominator !== b.denominator) {
    return false;
  }
  const ag = Array.isArray(a.grouping) ? a.grouping.join("+") : (a.grouping ?? "");
  const bg = Array.isArray(b.grouping) ? b.grouping.join("+") : (b.grouping ?? "");
  return ag === bg;
}

/**
 * Formats a bar array into run-length shorthand (e.g. "4x 11/8, 4/8").
 */
export function formatMeterBarListShorthand(bars: readonly MeterBarSpec[]): string {
  if (bars.length === 0) {
    return "";
  }
  const parts: string[] = [];
  let idx = 0;
  while (idx < bars.length) {
    const current = bars[idx];
    let run = 1;
    while (idx + run < bars.length && barsEqual(current, bars[idx + run])) {
      run += 1;
    }
    const token = formatMeterBarShorthand(current);
    parts.push(run > 1 ? `${run}x ${token}` : token);
    idx += run;
  }
  return parts.join(", ");
}

/**
 * Formats a meter section's full lead-in + repeating pattern into shorthand DSL.
 */
export function formatMeterSectionPatternDsl(section: MeterSection): string {
  const leadInText =
    section.leadIn && section.leadIn.length > 0
      ? formatMeterBarListShorthand(section.leadIn)
      : "";
  const mainBars: MeterBarSpec[] =
    section.pattern && section.pattern.length > 0
      ? section.pattern
      : [
          {
            numerator: section.numerator,
            denominator: section.denominator,
            ...(section.grouping ? { grouping: section.grouping } : {}),
          },
        ];
  const mainText = formatMeterBarListShorthand(mainBars);
  return leadInText ? `${leadInText} | ${mainText}` : mainText;
}

/**
 * Splits a pattern segment on commas (or whitespace outside parentheses) while
 * keeping generator calls like `fib(1,1..21)/8` and multipliers like `4x 11/8` intact.
 */
function tokenizeBarSegment(segment: string): string[] {
  const rawTokens: string[] = [];
  let current = "";
  let parenDepth = 0;

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (ch === "(") {
      parenDepth += 1;
      current += ch;
    } else if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      current += ch;
    } else if (ch === "," && parenDepth === 0) {
      if (current.trim()) {
        rawTokens.push(current.trim());
      }
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) {
    rawTokens.push(current.trim());
  }
  return rawTokens;
}

/**
 * Expands a single DSL token (generator call or `[Nx] num/den[(grouping)]`)
 * into one or more validated `MeterBarSpec` entries.
 */
function expandDslToken(
  token: string,
): { ok: true; bars: MeterBarSpec[] } | { ok: false; error: string } {
  const trimmed = token.trim();
  if (!trimmed) {
    return { ok: true, bars: [] };
  }

  // Optional repeat prefix: "4x ...", "4* ...", "4× ..."
  let repeatCount = 1;
  let body = trimmed;
  const repeatMatch = /^(\d+)\s*[xX×*]\s*(.+)$/.exec(trimmed);
  if (repeatMatch) {
    const parsedRepeat = Number.parseInt(repeatMatch[1], 10);
    if (!Number.isInteger(parsedRepeat) || parsedRepeat < 1 || parsedRepeat > MAX_METER_PATTERN_BARS) {
      return {
        ok: false,
        error: `Repeat count "${repeatMatch[1]}" must be between 1 and ${MAX_METER_PATTERN_BARS}.`,
      };
    }
    repeatCount = parsedRepeat;
    body = repeatMatch[2].trim();
  }

  // Generator: fib(1..21)/8, fib(1,1..21)/8, fib-mirror(1..21)/8
  const fibMatch =
    /^fib(?:-(mirror))?\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\.\.\s*(\d+)\s*\)(?:\s*\/\s*(\d+))?$/i.exec(
      body,
    );
  if (fibMatch) {
    const isMirror = Boolean(fibMatch[1]);
    const first = Number.parseInt(fibMatch[2], 10);
    const second = fibMatch[3]
      ? Number.parseInt(fibMatch[3], 10)
      : first === 1
        ? 2
        : first;
    const maxNum = Number.parseInt(fibMatch[4], 10);
    const denom = fibMatch[5] ? Number.parseInt(fibMatch[5], 10) : 8;
    if (![1, 2, 4, 8, 16].includes(denom)) {
      return {
        ok: false,
        error: `Unsupported denominator "/${denom}" in "${trimmed}". Use 1, 2, 4, 8, or 16.`,
      };
    }
    const baseBars = generateFibonacciMeterBars({
      startA: first,
      startB: second,
      maxNumerator: maxNum,
      denominator: denom,
      mode: isMirror ? "mirror" : "repeat",
    });
    const expanded: MeterBarSpec[] = [];
    for (let r = 0; r < repeatCount; r += 1) {
      for (const bar of baseBars) {
        if (expanded.length >= MAX_METER_PATTERN_BARS) {
          break;
        }
        expanded.push({ ...bar });
      }
    }
    return { ok: true, bars: expanded };
  }

  // Generator: ramp(9..7)/8, ramp(5..9, 2)/8, ramp-mirror(5..9)/8
  const rampMatch =
    /^ramp(?:-(mirror))?\(\s*(\d+)\s*\.\.\s*(\d+)(?:\s*,\s*(\d+))?\s*\)(?:\s*\/\s*(\d+))?$/i.exec(
      body,
    );
  if (rampMatch) {
    const isMirror = Boolean(rampMatch[1]);
    const start = Number.parseInt(rampMatch[2], 10);
    const end = Number.parseInt(rampMatch[3], 10);
    const step = rampMatch[4] ? Number.parseInt(rampMatch[4], 10) : 1;
    const denom = rampMatch[5] ? Number.parseInt(rampMatch[5], 10) : 8;
    if (![1, 2, 4, 8, 16].includes(denom)) {
      return {
        ok: false,
        error: `Unsupported denominator "/${denom}" in "${trimmed}". Use 1, 2, 4, 8, or 16.`,
      };
    }
    const baseBars = generateStepRampMeterBars({
      start,
      end,
      step,
      denominator: denom,
      mirror: isMirror,
    });
    const expanded: MeterBarSpec[] = [];
    for (let r = 0; r < repeatCount; r += 1) {
      for (const bar of baseBars) {
        if (expanded.length >= MAX_METER_PATTERN_BARS) {
          break;
        }
        expanded.push({ ...bar });
      }
    }
    return { ok: true, bars: expanded };
  }

  // Single meter literal: "11/8" or "11/8(3+3+3+2)"
  const meterMatch = /^(\d+)\s*\/\s*(\d+)(?:\s*\(([^)]+)\))?$/.exec(body);
  if (!meterMatch) {
    return {
      ok: false,
      error: `Invalid meter token "${trimmed}". Try "7/8(2+2+3)", "4x 11/8, 4/8 | 11/8", or "fib(1..21)/8".`,
    };
  }
  const rawNum = Number.parseInt(meterMatch[1], 10);
  const rawDen = Number.parseInt(meterMatch[2], 10);
  if (![1, 2, 4, 8, 16].includes(rawDen)) {
    return {
      ok: false,
      error: `Unsupported denominator "/${rawDen}" in "${trimmed}". Use 1, 2, 4, 8, or 16.`,
    };
  }
  if (rawNum < 1 || rawNum > 64) {
    return {
      ok: false,
      error: `Numerator "${rawNum}" in "${trimmed}" must be between 1 and 64.`,
    };
  }
  const numerator = clampTimeSignatureNumerator(rawNum);
  const denominator = clampTimeSignatureDenominator(rawDen);
  let grouping: number[] | undefined;
  if (meterMatch[3] && meterMatch[3].trim()) {
    const spec = resolveTimeSignaturePulseSpec(numerator, denominator);
    const parsedGrouping = parseTimeSignatureGrouping(
      meterMatch[3],
      spec.subdivisionsPerBar,
    );
    if (!parsedGrouping) {
      return {
        ok: false,
        error: `Grouping "(${meterMatch[3].trim()})" must sum to ${spec.subdivisionsPerBar} for ${numerator}/${denominator}.`,
      };
    }
    grouping = parsedGrouping;
  }

  const bars: MeterBarSpec[] = [];
  for (let r = 0; r < repeatCount; r += 1) {
    bars.push({
      numerator,
      denominator,
      ...(grouping ? { grouping: grouping.slice() } : {}),
    });
  }
  return { ok: true, bars };
}

/**
 * Parses a bar-sequence segment (one side of `|`) into a bounded list of bars.
 */
function parseDslSegment(
  segment: string,
): { ok: true; bars: MeterBarSpec[] } | { ok: false; error: string } {
  const tokens = tokenizeBarSegment(segment);
  const bars: MeterBarSpec[] = [];
  for (const token of tokens) {
    const res = expandDslToken(token);
    if (!res.ok) {
      return res;
    }
    for (const bar of res.bars) {
      if (bars.length >= MAX_METER_PATTERN_BARS) {
        return {
          ok: false,
          error: `Pattern exceeds maximum length of ${MAX_METER_PATTERN_BARS} bars.`,
        };
      }
      bars.push(bar);
    }
  }
  return { ok: true, bars };
}

/**
 * Parses shorthand meter pattern DSL into `leadIn` + repeating `pattern` bars.
 *
 * Examples:
 * - `"fib(1..21)/8"` -> repeating 1/8, 2/8, 3/8, 5/8, 8/8, 13/8, 21/8
 * - `"fib(1,1..21)/8"` -> repeating 1/8, 1/8, 2/8, 3/8, 5/8, 8/8, 13/8, 21/8
 * - `"ramp(9..7)/8"` -> repeating 9/8, 8/8, 7/8
 * - `"4x 11/8, 4/8 | 11/8"` -> 5-bar one-shot lead-in, then repeating 11/8
 * - `"3x 9/8(2+2+2+3), 9/8(3+3+3)"` -> 4-bar repeating cycle
 */
export function parseMeterPatternDsl(rawText: string): ParseMeterPatternDslResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter a meter or pattern (e.g. 7/8, 5/8, 7/8, or fib(1..21)/8)." };
  }
  const pipeParts = trimmed.split("|");
  if (pipeParts.length > 2) {
    return {
      ok: false,
      error: 'Use at most one "|" separator between lead-in bars and repeating pattern.',
    };
  }

  let leadIn: MeterBarSpec[] = [];
  let patternText = pipeParts[0];

  if (pipeParts.length === 2) {
    const leadRes = parseDslSegment(pipeParts[0]);
    if (!leadRes.ok) {
      return leadRes;
    }
    leadIn = leadRes.bars;
    patternText = pipeParts[1];
  }

  const mainRes = parseDslSegment(patternText);
  if (!mainRes.ok) {
    return mainRes;
  }
  if (mainRes.bars.length === 0) {
    return {
      ok: false,
      error: "Repeating pattern cannot be empty.",
    };
  }

  const primary = mainRes.bars[0];
  return {
    ok: true,
    value: {
      leadIn,
      pattern: mainRes.bars.length >= 2 ? mainRes.bars : [],
      primary,
    },
  };
}

/**
 * Applies a parsed pattern DSL onto an existing or new `MeterSection`, updating
 * numerator, denominator, grouping, leadIn, and repeating pattern together.
 */
export function applyPatternDslToSection(
  base: Pick<MeterSection, "startTimeSec" | "startBeat" | "startSubdivision" | "snapToOnset" | "label">,
  parsed: ParsedMeterPatternDsl,
): MeterSection {
  return {
    startTimeSec: base.startTimeSec,
    ...(base.startBeat !== undefined ? { startBeat: base.startBeat } : {}),
    ...(base.startSubdivision !== undefined
      ? { startSubdivision: base.startSubdivision }
      : {}),
    ...(base.snapToOnset ? { snapToOnset: true } : {}),
    numerator: parsed.primary.numerator,
    denominator: parsed.primary.denominator,
    ...(parsed.primary.grouping ? { grouping: parsed.primary.grouping } : {}),
    ...(parsed.leadIn.length > 0 ? { leadIn: parsed.leadIn } : {}),
    ...(parsed.pattern.length >= 2 ? { pattern: parsed.pattern } : {}),
    ...(base.label ? { label: base.label } : {}),
  };
}

/**
 * Sanitizes a custom meter preset object, returning null if invalid or empty.
 */
export function sanitizeCustomMeterPreset(raw: unknown): CustomMeterPreset | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const name =
    typeof obj.name === "string"
      ? obj.name.trim().slice(0, MAX_CUSTOM_PRESET_NAME_LENGTH)
      : "";
  if (!name) {
    return null;
  }
  const id =
    typeof obj.id === "string" && obj.id.trim().length > 0
      ? obj.id.trim().slice(0, 64)
      : name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 48) || "preset";
  const sections = normalizeMeterSections(
    Array.isArray(obj.sections) ? (obj.sections as MeterSection[]) : [],
  );
  if (sections.length === 0) {
    return null;
  }
  const dsl =
    typeof obj.dsl === "string" && obj.dsl.trim().length > 0
      ? obj.dsl.trim().slice(0, 240)
      : undefined;
  const createdAt =
    typeof obj.createdAt === "string" && obj.createdAt.trim().length > 0
      ? obj.createdAt.trim()
      : undefined;
  return {
    id,
    name,
    ...(dsl ? { dsl } : {}),
    sections,
    ...(createdAt ? { createdAt } : {}),
  };
}
