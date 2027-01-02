import {
  clampTimeSignatureDenominator,
  clampTimeSignatureNumerator,
  resolveTimeSignaturePulseSpec,
} from "./timeSignatureBranching";
import {
  MAX_METER_PATTERN_BARS,
  MAX_METER_SECTIONS,
  normalizeMeterSections,
  type MeterBarSpec,
  type MeterBeatRef,
  type MeterSection,
} from "./meterMap";

export type ScoreFormat = "midi" | "musicxml" | "mxl" | "mscz" | "mscx";
export type ScoreBeatScale = 0.5 | 1 | 2;

export interface ScoreMeasure {
  /** 1-based measure number (0 for anacrusis/pickup). */
  measureNumber: number;
  numerator: number;
  denominator: number;
  /** Written measure length in quarter-note beats (smaller than nominal on pickups). */
  quarterLength: number;
  /** Cumulative score offset in quarter-notes from Measure 1 start. */
  startQuarter: number;
  /** Cumulative score offset in seconds based on score tempo events. */
  startSec: number;
  /** Optional rehearsal mark or section name from the score. */
  label?: string;
  /** True for an incomplete pickup / anacrusis measure. */
  isPickup?: boolean;
}

export interface ScoreNoteEvent {
  /** MIDI pitch class 0..11 (C=0, C#=1, ..., B=11). */
  pitchClass: number;
  /** Note onset in score quarter-notes. */
  startQuarter: number;
  /** Note duration in score quarter-notes. */
  durationQuarter: number;
  /** Normalized note loudness weight (0..1). */
  velocity: number;
}

export interface ParsedScore {
  format: ScoreFormat;
  title?: string;
  measures: ScoreMeasure[];
  notes: ScoreNoteEvent[];
  initialTempoBpm?: number;
  totalQuarters: number;
  totalDurationSec: number;
}

export interface ScoreCompileOptions {
  anchorBeatIndex?: number;
  anchorSubdivision?: number;
  beatScale?: ScoreBeatScale;
  beats?: readonly MeterBeatRef[] | null;
}

export interface ScoreDtwAlignmentResult {
  sections: MeterSection[];
  anchorBeatIndex: number;
  anchorSubdivision: number;
  beatScale: ScoreBeatScale;
  chromaShift: number;
  /** Normalized alignment confidence in [0, 1]. */
  confidence: number;
  matchedScoreBeats: number;
  totalScoreBeats: number;
}

export interface ScoreSectionSummary {
  measureCount: number;
  meterChangeCount: number;
  uniqueMeters: string[];
}

const VALID_DENOMINATORS = [1, 2, 4, 8, 16] as const;
const MAX_UNROLLED_MEASURES = 2000;
const MAX_DTW_SCORE_BEATS = 900;
const MAX_DTW_AUDIO_BEATS = 1600;
const CHROMA_BINS = 12;

/**
 * Snaps an arbitrary positive denominator to the nearest supported power-of-two
 * note value (1, 2, 4, 8, 16).
 */
function snapScoreDenominator(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) {
    return 4;
  }
  let best: number = 4;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const cand of VALID_DENOMINATORS) {
    const dist = Math.abs(raw - cand);
    if (dist < bestDist) {
      bestDist = dist;
      best = cand;
    }
  }
  return clampTimeSignatureDenominator(best);
}

/**
 * Computes the nominal duration of one bar in quarter-notes.
 */
function nominalQuarterLength(numerator: number, denominator: number): number {
  return (numerator * 4) / Math.max(1, denominator);
}

/**
 * Summarizes the measure count, meter-change count, and distinct meters in a score.
 */
export function summarizeParsedScore(score: ParsedScore): ScoreSectionSummary {
  const unique: string[] = [];
  const seen = new Set<string>();
  let changes = 0;
  let prevKey = "";
  for (const measure of score.measures) {
    const key = `${measure.numerator}/${measure.denominator}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(key);
    }
    if (prevKey && prevKey !== key) {
      changes += 1;
    }
    prevKey = key;
  }
  return {
    measureCount: score.measures.length,
    meterChangeCount: changes,
    uniqueMeters: unique,
  };
}

// ---------------------------------------------------------------------------
// Zero-dependency ZIP extraction (for .mxl MusicXML and .mscz MuseScore)
// ---------------------------------------------------------------------------

interface ZipEntryRecord {
  filename: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

/**
 * Reads a little-endian 16-bit unsigned integer from a byte array.
 */
function readU16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

/**
 * Reads a little-endian 32-bit unsigned integer from a byte array.
 */
function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

/**
 * Inflates a raw DEFLATE byte slice using the Web/Node native DecompressionStream API.
 */
async function inflateRawBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error(
      "This browser runtime lacks DecompressionStream; export uncompressed .musicxml, .mscx, or .mid instead.",
    );
  }
  const stream = new DecompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  const writePromise = writer
    .write(
      compressed.buffer.slice(
        compressed.byteOffset,
        compressed.byteOffset + compressed.byteLength,
      ) as ArrayBuffer,
    )
    .then(() => writer.close());

  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
    await writePromise;
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return out;
}

/**
 * Parses a ZIP container's central directory and extracts UTF-8 text files.
 */
async function extractZipTextEntries(
  bytes: Uint8Array,
): Promise<Map<string, string>> {
  // Find End of Central Directory signature (0x06054b50) scanning backward from end.
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i -= 1) {
    if (readU32LE(bytes, i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid ZIP archive (missing central directory).");
  }

  const entryCount = readU16LE(bytes, eocdOffset + 10);
  const cdOffset = readU32LE(bytes, eocdOffset + 16);
  const decoder = new TextDecoder("utf-8");
  const records: ZipEntryRecord[] = [];

  let cursor = cdOffset;
  for (let idx = 0; idx < entryCount && cursor + 46 <= bytes.length; idx += 1) {
    if (readU32LE(bytes, cursor) !== 0x02014b50) {
      break;
    }
    const compressionMethod = readU16LE(bytes, cursor + 10);
    const compressedSize = readU32LE(bytes, cursor + 20);
    const uncompressedSize = readU32LE(bytes, cursor + 24);
    const nameLen = readU16LE(bytes, cursor + 28);
    const extraLen = readU16LE(bytes, cursor + 30);
    const commentLen = readU16LE(bytes, cursor + 32);
    const localHeaderOffset = readU32LE(bytes, cursor + 42);
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLen);
    const filename = decoder.decode(nameBytes);
    records.push({
      filename,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  const files = new Map<string, string>();
  for (const rec of records) {
    const lower = rec.filename.toLowerCase();
    if (
      rec.filename.endsWith("/") ||
      (!lower.endsWith(".xml") &&
        !lower.endsWith(".musicxml") &&
        !lower.endsWith(".mscx"))
    ) {
      continue;
    }
    const lh = rec.localHeaderOffset;
    if (lh + 30 > bytes.length || readU32LE(bytes, lh) !== 0x04034b50) {
      continue;
    }
    const localNameLen = readU16LE(bytes, lh + 26);
    const localExtraLen = readU16LE(bytes, lh + 28);
    const dataStart = lh + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + rec.compressedSize;
    if (dataEnd > bytes.length) {
      continue;
    }
    const payload = bytes.subarray(dataStart, dataEnd);
    let rawBytes: Uint8Array;
    if (rec.compressionMethod === 0) {
      rawBytes = payload;
    } else if (rec.compressionMethod === 8) {
      rawBytes = await inflateRawBytes(payload);
    } else {
      continue;
    }
    files.set(rec.filename, decoder.decode(rawBytes));
  }
  return files;
}

// ---------------------------------------------------------------------------
// Lightweight Pure-TS XML Tree Parser (works identically in Browser & Node)
// ---------------------------------------------------------------------------

interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

/**
 * Decodes basic XML character entities in text content and attribute values.
 */
function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

/**
 * Parses an XML string into a lightweight node tree without requiring DOMParser.
 */
function parseXmlTree(xml: string): XmlNode {
  const root: XmlNode = { tag: "#root", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  const len = xml.length;
  let i = 0;

  while (i < len) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) {
      const tail = xml.slice(i);
      if (tail) {
        stack[stack.length - 1].text += decodeXmlEntities(tail);
      }
      break;
    }
    if (lt > i) {
      stack[stack.length - 1].text += decodeXmlEntities(xml.slice(i, lt));
    }

    // Comments, CDATA, processing instructions, DOCTYPE.
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      i = end < 0 ? len : end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      const content = end < 0 ? xml.slice(lt + 9) : xml.slice(lt + 9, end);
      stack[stack.length - 1].text += content;
      i = end < 0 ? len : end + 3;
      continue;
    }
    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      i = end < 0 ? len : end + 2;
      continue;
    }
    if (xml.startsWith("<!", lt)) {
      let depth = 0;
      let j = lt + 2;
      while (j < len) {
        if (xml[j] === "[") {
          depth += 1;
        } else if (xml[j] === "]") {
          depth = Math.max(0, depth - 1);
        } else if (xml[j] === ">" && depth === 0) {
          break;
        }
        j += 1;
      }
      i = j + 1;
      continue;
    }

    // Closing tag.
    if (xml[lt + 1] === "/") {
      const gt = xml.indexOf(">", lt + 2);
      if (gt < 0) {
        break;
      }
      const closeName = xml.slice(lt + 2, gt).trim();
      for (let s = stack.length - 1; s >= 1; s -= 1) {
        if (stack[s].tag === closeName) {
          stack.length = s;
          break;
        }
      }
      i = gt + 1;
      continue;
    }

    // Opening or self-closing tag.
    let gt = lt + 1;
    let inQuote: string | null = null;
    while (gt < len) {
      const ch = xml[gt];
      if (inQuote) {
        if (ch === inQuote) {
          inQuote = null;
        }
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === ">") {
        break;
      }
      gt += 1;
    }
    if (gt >= len) {
      break;
    }

    let tagHeader = xml.slice(lt + 1, gt).trim();
    const selfClosing = tagHeader.endsWith("/");
    if (selfClosing) {
      tagHeader = tagHeader.slice(0, -1).trim();
    }
    const spaceIdx = tagHeader.search(/\s/);
    const tagName = spaceIdx < 0 ? tagHeader : tagHeader.slice(0, spaceIdx);
    const attrString = spaceIdx < 0 ? "" : tagHeader.slice(spaceIdx + 1);
    const attrs: Record<string, string> = {};
    if (attrString) {
      const attrRe = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let match: RegExpExecArray | null;
      while ((match = attrRe.exec(attrString)) !== null) {
        attrs[match[1]] = decodeXmlEntities(match[2] ?? match[3] ?? "");
      }
    }

    const node: XmlNode = { tag: tagName, attrs, children: [], text: "" };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
    i = gt + 1;
  }

  return root;
}

function findChild(node: XmlNode, tag: string): XmlNode | undefined {
  return node.children.find((child) => child.tag === tag);
}

function findChildren(node: XmlNode, tag: string): XmlNode[] {
  return node.children.filter((child) => child.tag === tag);
}

function findDescendant(node: XmlNode, tag: string): XmlNode | undefined {
  for (const child of node.children) {
    if (child.tag === tag) {
      return child;
    }
    const found = findDescendant(child, tag);
    if (found) {
      return found;
    }
  }
  return undefined;
}

function collectDescendants(node: XmlNode, tag: string, out: XmlNode[] = []): XmlNode[] {
  for (const child of node.children) {
    if (child.tag === tag) {
      out.push(child);
    }
    collectDescendants(child, tag, out);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. Standard MIDI File (.mid / .midi) Parser
// ---------------------------------------------------------------------------

interface MidiTimeSigEvent {
  tick: number;
  numerator: number;
  denominator: number;
}

interface MidiTempoEvent {
  tick: number;
  usPerQuarter: number;
}

interface MidiMarkerEvent {
  tick: number;
  text: string;
}

/**
 * Parses a Standard MIDI File (Format 0 or Format 1) into a unified `ParsedScore`
 * with exact measure boundaries, time signatures, tempo map, markers, and pitched notes.
 */
export function parseMidiScore(bytes: Uint8Array): ParsedScore {
  if (bytes.length < 14) {
    throw new Error("MIDI file is too short.");
  }
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== "MThd") {
    throw new Error("Not a valid Standard MIDI file (missing MThd header).");
  }

  const readU16BE = (off: number) => (bytes[off] << 8) | bytes[off + 1];
  const readU32BE = (off: number) =>
    ((bytes[off] << 24) |
      (bytes[off + 1] << 16) |
      (bytes[off + 2] << 8) |
      bytes[off + 3]) >>>
    0;

  const headerLen = readU32BE(4);
  const trackCount = readU16BE(10);
  const division = readU16BE(12);
  if ((division & 0x8000) !== 0) {
    throw new Error("SMPTE timecode MIDI files are not supported.");
  }
  const ticksPerQuarter = Math.max(1, division);

  const timeSigEvents: MidiTimeSigEvent[] = [];
  const tempoEvents: MidiTempoEvent[] = [];
  const markers: MidiMarkerEvent[] = [];
  const notes: ScoreNoteEvent[] = [];
  let title: string | undefined;
  let maxTick = 0;

  const decoder = new TextDecoder("utf-8");
  let offset = 8 + headerLen;

  for (let t = 0; t < trackCount && offset + 8 <= bytes.length; t += 1) {
    const chunkId = String.fromCharCode(
      bytes[offset],
      bytes[offset + 1],
      bytes[offset + 2],
      bytes[offset + 3],
    );
    const chunkLen = readU32BE(offset + 4);
    offset += 8;
    const chunkEnd = Math.min(bytes.length, offset + chunkLen);
    if (chunkId !== "MTrk") {
      offset = chunkEnd;
      continue;
    }

    let pos = offset;
    let tick = 0;
    let runningStatus = 0;
    // Active notes keyed by (channel * 128 + pitch).
    const activeNotes = new Map<number, { startTick: number; velocity: number }>();

    const readVlq = (): number => {
      let value = 0;
      for (let k = 0; k < 4 && pos < chunkEnd; k += 1) {
        const b = bytes[pos++];
        value = (value << 7) | (b & 0x7f);
        if ((b & 0x80) === 0) {
          break;
        }
      }
      return value;
    };

    while (pos < chunkEnd) {
      tick += readVlq();
      if (tick > maxTick) {
        maxTick = tick;
      }
      if (pos >= chunkEnd) {
        break;
      }

      let status = bytes[pos];
      if (status < 0x80) {
        status = runningStatus;
      } else {
        pos += 1;
        if (status < 0xf0) {
          runningStatus = status;
        }
      }

      if (status === 0xff) {
        if (pos >= chunkEnd) {
          break;
        }
        const metaType = bytes[pos++];
        const metaLen = readVlq();
        const metaStart = pos;
        pos = Math.min(chunkEnd, pos + metaLen);
        const payload = bytes.subarray(metaStart, pos);

        if (metaType === 0x03 && !title && payload.length > 0) {
          const decoded = decoder.decode(payload).trim();
          if (decoded) {
            title = decoded.slice(0, 80);
          }
        } else if ((metaType === 0x06 || metaType === 0x07) && payload.length > 0) {
          const decoded = decoder.decode(payload).trim();
          if (decoded) {
            markers.push({ tick, text: decoded.slice(0, 48) });
          }
        } else if (metaType === 0x51 && payload.length >= 3) {
          const us = (payload[0] << 16) | (payload[1] << 8) | payload[2];
          if (us > 0) {
            tempoEvents.push({ tick, usPerQuarter: us });
          }
        } else if (metaType === 0x58 && payload.length >= 2) {
          const numerator = clampTimeSignatureNumerator(payload[0]);
          const denominator = snapScoreDenominator(Math.pow(2, payload[1]));
          timeSigEvents.push({ tick, numerator, denominator });
        } else if (metaType === 0x2f) {
          break;
        }
      } else if (status === 0xf0 || status === 0xf7) {
        const sysexLen = readVlq();
        pos = Math.min(chunkEnd, pos + sysexLen);
      } else {
        const eventType = status & 0xf0;
        const channel = status & 0x0f;
        const dataLen = eventType === 0xc0 || eventType === 0xd0 ? 1 : 2;
        if (pos + dataLen > chunkEnd) {
          break;
        }
        const d1 = bytes[pos++];
        const d2 = dataLen === 2 ? bytes[pos++] : 0;

        // Skip GM percussion channel 9 when extracting melodic chroma notes.
        if (channel !== 9) {
          const key = channel * 128 + d1;
          if (eventType === 0x90 && d2 > 0) {
            const prev = activeNotes.get(key);
            if (prev && tick > prev.startTick) {
              notes.push({
                pitchClass: d1 % 12,
                startQuarter: prev.startTick / ticksPerQuarter,
                durationQuarter: (tick - prev.startTick) / ticksPerQuarter,
                velocity: prev.velocity / 127,
              });
            }
            activeNotes.set(key, { startTick: tick, velocity: d2 });
          } else if (eventType === 0x80 || (eventType === 0x90 && d2 === 0)) {
            const prev = activeNotes.get(key);
            if (prev) {
              activeNotes.delete(key);
              const durTicks = Math.max(1, tick - prev.startTick);
              notes.push({
                pitchClass: d1 % 12,
                startQuarter: prev.startTick / ticksPerQuarter,
                durationQuarter: durTicks / ticksPerQuarter,
                velocity: prev.velocity / 127,
              });
            }
          }
        }
      }
    }

    // Close any dangling notes at track end.
    for (const [key, prev] of activeNotes.entries()) {
      const pitch = key % 128;
      const durTicks = Math.max(ticksPerQuarter / 4, maxTick - prev.startTick);
      notes.push({
        pitchClass: pitch % 12,
        startQuarter: prev.startTick / ticksPerQuarter,
        durationQuarter: durTicks / ticksPerQuarter,
        velocity: prev.velocity / 127,
      });
    }

    offset = chunkEnd;
  }

  // Deduplicate and sort time signatures & tempo events by tick.
  timeSigEvents.sort((a, b) => a.tick - b.tick);
  const dedupTimeSigs: MidiTimeSigEvent[] = [];
  for (const ev of timeSigEvents) {
    const last = dedupTimeSigs[dedupTimeSigs.length - 1];
    if (last && last.tick === ev.tick) {
      dedupTimeSigs[dedupTimeSigs.length - 1] = ev;
    } else {
      dedupTimeSigs.push(ev);
    }
  }
  if (dedupTimeSigs.length === 0 || dedupTimeSigs[0].tick > 0) {
    dedupTimeSigs.unshift({ tick: 0, numerator: 4, denominator: 4 });
  }

  tempoEvents.sort((a, b) => a.tick - b.tick);
  const dedupTempos: MidiTempoEvent[] = [];
  for (const ev of tempoEvents) {
    const last = dedupTempos[dedupTempos.length - 1];
    if (last && last.tick === ev.tick) {
      dedupTempos[dedupTempos.length - 1] = ev;
    } else {
      dedupTempos.push(ev);
    }
  }
  if (dedupTempos.length === 0 || dedupTempos[0].tick > 0) {
    dedupTempos.unshift({ tick: 0, usPerQuarter: 500_000 }); // Default 120 BPM
  }

  const tickToSec = (targetTick: number): number => {
    let sec = 0;
    for (let i = 0; i < dedupTempos.length; i += 1) {
      const cur = dedupTempos[i];
      if (cur.tick >= targetTick) {
        break;
      }
      const nextTick =
        i + 1 < dedupTempos.length
          ? Math.min(targetTick, dedupTempos[i + 1].tick)
          : targetTick;
      sec += ((nextTick - cur.tick) / ticksPerQuarter) * (cur.usPerQuarter / 1_000_000);
    }
    return sec;
  };

  markers.sort((a, b) => a.tick - b.tick);
  const findMarkerNear = (startTick: number, endTick: number): string | undefined => {
    for (const m of markers) {
      if (m.tick >= startTick && m.tick < endTick) {
        return m.text;
      }
    }
    return undefined;
  };

  // Walk MIDI ticks measure by measure across time-signature spans.
  const measures: ScoreMeasure[] = [];
  const totalTicks = Math.max(
    maxTick,
    dedupTimeSigs[dedupTimeSigs.length - 1].tick + ticksPerQuarter,
  );
  let measureNum = 1;

  for (let i = 0; i < dedupTimeSigs.length; i += 1) {
    const ev = dedupTimeSigs[i];
    const spanEnd =
      i + 1 < dedupTimeSigs.length ? dedupTimeSigs[i + 1].tick : totalTicks;
    const barTicks = Math.max(
      1,
      Math.round((ev.numerator * 4 * ticksPerQuarter) / ev.denominator),
    );
    let cursorTick = ev.tick;
    while (cursorTick < spanEnd && measures.length < MAX_UNROLLED_MEASURES) {
      const nextTick = Math.min(spanEnd, cursorTick + barTicks);
      const spanTicks = nextTick - cursorTick;
      // Ignore tiny trailing zero-note rounding fragments at file end (< 1/16 note).
      if (i === dedupTimeSigs.length - 1 && spanTicks < ticksPerQuarter / 4 && measures.length > 0) {
        break;
      }
      const qLen = spanTicks / ticksPerQuarter;
      const isPartial = Math.abs(spanTicks - barTicks) > ticksPerQuarter / 8;
      measures.push({
        measureNumber: measureNum,
        numerator: ev.numerator,
        denominator: ev.denominator,
        quarterLength: qLen,
        startQuarter: cursorTick / ticksPerQuarter,
        startSec: tickToSec(cursorTick),
        ...(isPartial ? { isPickup: true } : {}),
        ...(findMarkerNear(cursorTick, nextTick)
          ? { label: findMarkerNear(cursorTick, nextTick) }
          : {}),
      });
      measureNum += 1;
      cursorTick = nextTick;
    }
  }

  notes.sort((a, b) => a.startQuarter - b.startQuarter);
  const initialTempoBpm =
    dedupTempos[0]?.usPerQuarter > 0
      ? Math.round((60_000_000 / dedupTempos[0].usPerQuarter) * 100) / 100
      : undefined;

  return {
    format: "midi",
    title,
    measures,
    notes,
    initialTempoBpm,
    totalQuarters: totalTicks / ticksPerQuarter,
    totalDurationSec: tickToSec(totalTicks),
  };
}

// ---------------------------------------------------------------------------
// 2. MusicXML (.musicxml / .xml / .mxl) Parser
// ---------------------------------------------------------------------------

const STEP_TO_SEMITONE: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

interface RawScoreMeasure {
  measureNumber: number;
  numerator: number;
  denominator: number;
  quarterLength: number;
  tempoBpm: number;
  label?: string;
  isPickup?: boolean;
  startRepeat?: boolean;
  endRepeatCount?: number;
  endingNumbers?: number[];
  notes: Array<{
    pitchClass: number;
    offsetQuarter: number;
    durationQuarter: number;
    velocity: number;
  }>;
}

/**
 * Unrolls simple repeats and 1st/2nd voltas across raw measures safely.
 */
function unrollRawMeasures(rawMeasures: readonly RawScoreMeasure[]): {
  measures: ScoreMeasure[];
  notes: ScoreNoteEvent[];
  totalQuarters: number;
  totalDurationSec: number;
} {
  const measures: ScoreMeasure[] = [];
  const notes: ScoreNoteEvent[] = [];
  let cursorQuarter = 0;
  let cursorSec = 0;

  let idx = 0;
  let repeatStartIdx = 0;
  const repeatPassByBar = new Map<number, number>();
  let steps = 0;

  while (idx < rawMeasures.length && measures.length < MAX_UNROLLED_MEASURES && steps < MAX_UNROLLED_MEASURES * 2) {
    steps += 1;
    const raw = rawMeasures[idx];

    if (raw.startRepeat) {
      repeatStartIdx = idx;
    }

    // Determine current repeat pass (1-based) relative to the upcoming backward repeat.
    let upcomingEndIdx = -1;
    for (let look = idx; look < rawMeasures.length; look += 1) {
      if (look > idx && rawMeasures[look].startRepeat) {
        break;
      }
      if (rawMeasures[look].endRepeatCount && rawMeasures[look].endRepeatCount! >= 2) {
        upcomingEndIdx = look;
        break;
      }
    }
    const currentPass = upcomingEndIdx >= 0 ? (repeatPassByBar.get(upcomingEndIdx) ?? 0) + 1 : 1;

    // Skip volta ending bars that do not belong to the active pass.
    if (
      raw.endingNumbers &&
      raw.endingNumbers.length > 0 &&
      !raw.endingNumbers.includes(currentPass)
    ) {
      idx += 1;
      continue;
    }

    measures.push({
      measureNumber: raw.measureNumber,
      numerator: raw.numerator,
      denominator: raw.denominator,
      quarterLength: raw.quarterLength,
      startQuarter: cursorQuarter,
      startSec: cursorSec,
      ...(raw.label ? { label: raw.label } : {}),
      ...(raw.isPickup ? { isPickup: true } : {}),
    });

    for (const note of raw.notes) {
      notes.push({
        pitchClass: note.pitchClass,
        startQuarter: cursorQuarter + note.offsetQuarter,
        durationQuarter: note.durationQuarter,
        velocity: note.velocity,
      });
    }

    cursorQuarter += raw.quarterLength;
    const bpm = raw.tempoBpm > 0 ? raw.tempoBpm : 120;
    cursorSec += (raw.quarterLength * 60) / bpm;

    if (raw.endRepeatCount && raw.endRepeatCount >= 2) {
      const taken = repeatPassByBar.get(idx) ?? 0;
      if (taken + 1 < raw.endRepeatCount) {
        repeatPassByBar.set(idx, taken + 1);
        idx = repeatStartIdx;
        continue;
      }
    }
    idx += 1;
  }

  notes.sort((a, b) => a.startQuarter - b.startQuarter);
  return {
    measures,
    notes,
    totalQuarters: cursorQuarter,
    totalDurationSec: cursorSec,
  };
}

/**
 * Parses a comma/hyphen ending number spec (e.g. "1, 2" or "1-3") into integers.
 */
function parseEndingNumbers(raw: string | undefined): number[] {
  if (!raw) {
    return [];
  }
  const nums: number[] = [];
  for (const part of raw.split(/[,\s]+/)) {
    const trimmed = part.trim();
    if (!trimmed) {
      continue;
    }
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(trimmed);
    if (range) {
      const a = Number.parseInt(range[1], 10);
      const b = Number.parseInt(range[2], 10);
      for (let v = a; v <= Math.min(b, a + 8); v += 1) {
        nums.push(v);
      }
    } else if (/^\d+$/.test(trimmed)) {
      nums.push(Number.parseInt(trimmed, 10));
    }
  }
  return nums;
}

/**
 * Parses an uncompressed MusicXML string into a unified `ParsedScore`.
 */
export function parseMusicXmlScore(
  xmlText: string,
  format: ScoreFormat = "musicxml",
): ParsedScore {
  const tree = parseXmlTree(xmlText);
  const scorePartwise = findDescendant(tree, "score-partwise");
  if (!scorePartwise) {
    throw new Error(
      "Unsupported XML document (expected MusicXML <score-partwise>).",
    );
  }

  const titleNode =
    findDescendant(scorePartwise, "movement-title") ??
    findDescendant(scorePartwise, "work-title");
  const title = titleNode?.text.trim() || undefined;

  const parts = findChildren(scorePartwise, "part");
  if (parts.length === 0) {
    throw new Error("MusicXML file contains no <part> elements.");
  }

  // First part defines the master measure/time-signature/repeat structure.
  const masterMeasures = findChildren(parts[0], "measure");
  if (masterMeasures.length === 0) {
    throw new Error("MusicXML file contains no <measure> elements.");
  }

  // Collect pitched note events per measure index across ALL parts for rich chroma.
  const notesByMeasureIdx: Array<RawScoreMeasure["notes"]> = Array.from(
    { length: masterMeasures.length },
    () => [],
  );

  for (const part of parts) {
    const partMeasures = findChildren(part, "measure");
    let divisions = 1;
    for (let mIdx = 0; mIdx < Math.min(partMeasures.length, masterMeasures.length); mIdx += 1) {
      const mNode = partMeasures[mIdx];
      let cursorDiv = 0;
      let lastNoteStartDiv = 0;
      for (const child of mNode.children) {
        if (child.tag === "attributes") {
          const divNode = findChild(child, "divisions");
          const parsedDiv = divNode ? Number.parseFloat(divNode.text) : NaN;
          if (Number.isFinite(parsedDiv) && parsedDiv > 0) {
            divisions = parsedDiv;
          }
        } else if (child.tag === "backup") {
          const dur = Number.parseFloat(findChild(child, "duration")?.text ?? "0");
          if (Number.isFinite(dur) && dur > 0) {
            cursorDiv = Math.max(0, cursorDiv - dur);
          }
        } else if (child.tag === "forward") {
          const dur = Number.parseFloat(findChild(child, "duration")?.text ?? "0");
          if (Number.isFinite(dur) && dur > 0) {
            cursorDiv += dur;
          }
        } else if (child.tag === "note") {
          const isGrace = Boolean(findChild(child, "grace"));
          const isChord = Boolean(findChild(child, "chord"));
          const isRest = Boolean(findChild(child, "rest"));
          const dur = Number.parseFloat(findChild(child, "duration")?.text ?? "0");
          const durVal = Number.isFinite(dur) && dur > 0 ? dur : 0;

          if (!isGrace) {
            const noteStartDiv = isChord ? lastNoteStartDiv : cursorDiv;
            if (!isRest) {
              const pitchNode = findChild(child, "pitch");
              if (pitchNode) {
                const stepText = (findChild(pitchNode, "step")?.text ?? "").trim().toUpperCase();
                const baseSemitone = STEP_TO_SEMITONE[stepText];
                if (baseSemitone !== undefined) {
                  const alter = Number.parseFloat(findChild(pitchNode, "alter")?.text ?? "0");
                  const semitone =
                    (((baseSemitone + (Number.isFinite(alter) ? Math.round(alter) : 0)) % 12) +
                      12) %
                    12;
                  notesByMeasureIdx[mIdx].push({
                    pitchClass: semitone,
                    offsetQuarter: noteStartDiv / divisions,
                    durationQuarter: Math.max(0.125, durVal / divisions),
                    velocity: 0.85,
                  });
                }
              }
            }
            if (!isChord) {
              lastNoteStartDiv = cursorDiv;
              cursorDiv += durVal;
            }
          }
        }
      }
    }
  }

  let currentNum = 4;
  let currentDen = 4;
  let currentTempo = 120;
  let initialTempoBpm: number | undefined;
  let divisions = 1;
  let activeEndingNums: number[] = [];

  const rawMeasures: RawScoreMeasure[] = [];

  for (let mIdx = 0; mIdx < masterMeasures.length; mIdx += 1) {
    const mNode = masterMeasures[mIdx];
    const parsedMNum = Number.parseInt(mNode.attrs.number ?? "", 10);
    const measureNumber = Number.isFinite(parsedMNum) ? parsedMNum : mIdx + 1;
    const isImplicit = mNode.attrs.implicit === "yes";

    let label: string | undefined;
    let startRepeat = false;
    let endRepeatCount: number | undefined;
    let endingForThisMeasure = activeEndingNums.slice();
    let maxWrittenDiv = 0;
    let cursorDiv = 0;

    for (const child of mNode.children) {
      if (child.tag === "attributes") {
        const divNode = findChild(child, "divisions");
        const parsedDiv = divNode ? Number.parseFloat(divNode.text) : NaN;
        if (Number.isFinite(parsedDiv) && parsedDiv > 0) {
          divisions = parsedDiv;
        }
        const timeNode = findChild(child, "time");
        if (timeNode) {
          const beatsText = findChild(timeNode, "beats")?.text.trim() ?? "";
          const beatTypeText = findChild(timeNode, "beat-type")?.text.trim() ?? "";
          // Support compound additive beats like "3+2+2" inside <beats>.
          const numSum = beatsText
            .split("+")
            .map((tok) => Number.parseInt(tok.trim(), 10))
            .filter((n) => Number.isFinite(n) && n > 0)
            .reduce((acc, n) => acc + n, 0);
          const denParsed = Number.parseInt(beatTypeText, 10);
          if (numSum > 0 && Number.isFinite(denParsed) && denParsed > 0) {
            currentNum = clampTimeSignatureNumerator(numSum);
            currentDen = snapScoreDenominator(denParsed);
          }
        }
      } else if (child.tag === "direction") {
        const soundNode = findDescendant(child, "sound");
        if (soundNode?.attrs.tempo) {
          const bpm = Number.parseFloat(soundNode.attrs.tempo);
          if (Number.isFinite(bpm) && bpm >= 20 && bpm <= 400) {
            currentTempo = bpm;
            if (initialTempoBpm === undefined) {
              initialTempoBpm = Math.round(bpm * 100) / 100;
            }
          }
        }
        const rehearsal = findDescendant(child, "rehearsal");
        if (rehearsal && rehearsal.text.trim() && !label) {
          label = rehearsal.text.trim().slice(0, 48);
        }
      } else if (child.tag === "sound" && child.attrs.tempo) {
        const bpm = Number.parseFloat(child.attrs.tempo);
        if (Number.isFinite(bpm) && bpm >= 20 && bpm <= 400) {
          currentTempo = bpm;
          if (initialTempoBpm === undefined) {
            initialTempoBpm = Math.round(bpm * 100) / 100;
          }
        }
      } else if (child.tag === "barline") {
        const repeatNode = findChild(child, "repeat");
        if (repeatNode) {
          if (repeatNode.attrs.direction === "forward") {
            startRepeat = true;
          } else if (repeatNode.attrs.direction === "backward") {
            const times = Number.parseInt(repeatNode.attrs.times ?? "2", 10);
            endRepeatCount = Number.isFinite(times) && times >= 2 ? Math.min(times, 8) : 2;
          }
        }
        const endingNode = findChild(child, "ending");
        if (endingNode) {
          const type = endingNode.attrs.type;
          const nums = parseEndingNumbers(endingNode.attrs.number);
          if (type === "start") {
            activeEndingNums = nums;
            endingForThisMeasure = nums;
          } else if (type === "stop" || type === "discontinue") {
            if (endingForThisMeasure.length === 0 && nums.length > 0) {
              endingForThisMeasure = nums;
            }
            activeEndingNums = [];
          }
        }
      } else if (child.tag === "backup") {
        const dur = Number.parseFloat(findChild(child, "duration")?.text ?? "0");
        if (Number.isFinite(dur) && dur > 0) {
          cursorDiv = Math.max(0, cursorDiv - dur);
        }
      } else if (child.tag === "forward") {
        const dur = Number.parseFloat(findChild(child, "duration")?.text ?? "0");
        if (Number.isFinite(dur) && dur > 0) {
          cursorDiv += dur;
          if (cursorDiv > maxWrittenDiv) {
            maxWrittenDiv = cursorDiv;
          }
        }
      } else if (child.tag === "note") {
        if (!findChild(child, "grace") && !findChild(child, "chord")) {
          const dur = Number.parseFloat(findChild(child, "duration")?.text ?? "0");
          if (Number.isFinite(dur) && dur > 0) {
            cursorDiv += dur;
            if (cursorDiv > maxWrittenDiv) {
              maxWrittenDiv = cursorDiv;
            }
          }
        }
      }
    }

    const nominal = nominalQuarterLength(currentNum, currentDen);
    const writtenQuarters = maxWrittenDiv > 0 ? maxWrittenDiv / divisions : nominal;
    const isPickup =
      isImplicit ||
      (mIdx === 0 && writtenQuarters > 0 && writtenQuarters < nominal - 0.05);
    const quarterLength = isPickup ? writtenQuarters : nominal;

    rawMeasures.push({
      measureNumber,
      numerator: currentNum,
      denominator: currentDen,
      quarterLength,
      tempoBpm: currentTempo,
      ...(label ? { label } : {}),
      ...(isPickup ? { isPickup: true } : {}),
      ...(startRepeat ? { startRepeat: true } : {}),
      ...(endRepeatCount ? { endRepeatCount } : {}),
      ...(endingForThisMeasure.length > 0
        ? { endingNumbers: endingForThisMeasure }
        : {}),
      notes: notesByMeasureIdx[mIdx],
    });
  }

  const unrolled = unrollRawMeasures(rawMeasures);
  return {
    format,
    title,
    measures: unrolled.measures,
    notes: unrolled.notes,
    initialTempoBpm,
    totalQuarters: unrolled.totalQuarters,
    totalDurationSec: unrolled.totalDurationSec,
  };
}

// ---------------------------------------------------------------------------
// 3. MuseScore (.mscx / .mscz) Parser
// ---------------------------------------------------------------------------

const MUSESCORE_DURATION_QUARTERS: Record<string, number> = {
  long: 16,
  breve: 8,
  whole: 4,
  half: 2,
  quarter: 1,
  eighth: 0.5,
  "16th": 0.25,
  "32nd": 0.125,
  "64th": 0.0625,
  "128th": 0.03125,
};

/**
 * Parses a MuseScore fractional length attribute (e.g. "3/8") into quarter-notes.
 */
function parseFractionToQuarters(raw: string | undefined): number | null {
  if (!raw) {
    return null;
  }
  const match = /^(\d+)\s*\/\s*(\d+)$/.exec(raw.trim());
  if (!match) {
    return null;
  }
  const num = Number.parseInt(match[1], 10);
  const den = Number.parseInt(match[2], 10);
  if (!Number.isFinite(num) || !Number.isFinite(den) || num <= 0 || den <= 0) {
    return null;
  }
  return (num * 4) / den;
}

/**
 * Parses an uncompressed MuseScore `.mscx` XML string into a unified `ParsedScore`.
 */
export function parseMuseScoreXml(
  xmlText: string,
  format: ScoreFormat = "mscx",
): ParsedScore {
  const tree = parseXmlTree(xmlText);
  const scoreNode = findDescendant(tree, "Score");
  if (!scoreNode) {
    throw new Error("Unsupported XML document (expected MuseScore <Score>).");
  }

  let title: string | undefined;
  for (const meta of findChildren(scoreNode, "metaTag")) {
    if (meta.attrs.name === "workTitle" && meta.text.trim()) {
      title = meta.text.trim().slice(0, 80);
      break;
    }
  }

  const staves = findChildren(scoreNode, "Staff");
  if (staves.length === 0) {
    throw new Error("MuseScore file contains no <Staff> elements.");
  }

  const masterMeasures = findChildren(staves[0], "Measure");
  if (masterMeasures.length === 0) {
    throw new Error("MuseScore file contains no <Measure> elements.");
  }

  // Extract pitched chords across all staves per measure index.
  const notesByMeasureIdx: Array<RawScoreMeasure["notes"]> = Array.from(
    { length: masterMeasures.length },
    () => [],
  );

  for (const staff of staves) {
    const staffMeasures = findChildren(staff, "Measure");
    for (let mIdx = 0; mIdx < Math.min(staffMeasures.length, masterMeasures.length); mIdx += 1) {
      const mNode = staffMeasures[mIdx];
      const voices = findChildren(mNode, "voice");
      const containers = voices.length > 0 ? voices : [mNode];
      for (const voice of containers) {
        let cursorQ = 0;
        for (const child of voice.children) {
          if (child.tag === "Rest" || child.tag === "Chord") {
            const durType = (findChild(child, "durationType")?.text ?? "quarter").trim();
            const dots = Number.parseInt(findChild(child, "dots")?.text ?? "0", 10) || 0;
            let qDur = MUSESCORE_DURATION_QUARTERS[durType];
            if (qDur === undefined) {
              qDur = parseFractionToQuarters(findChild(child, "duration")?.text) ?? 1;
            }
            if (dots > 0) {
              qDur *= 2 - Math.pow(0.5, dots);
            }
            if (child.tag === "Chord") {
              const noteNodes = findChildren(child, "Note");
              for (const noteNode of noteNodes) {
                const pitchVal = Number.parseInt(findChild(noteNode, "pitch")?.text ?? "", 10);
                if (Number.isFinite(pitchVal) && pitchVal >= 0 && pitchVal <= 127) {
                  notesByMeasureIdx[mIdx].push({
                    pitchClass: ((pitchVal % 12) + 12) % 12,
                    offsetQuarter: cursorQ,
                    durationQuarter: Math.max(0.125, qDur),
                    velocity: 0.85,
                  });
                }
              }
            }
            cursorQ += qDur;
          }
        }
      }
    }
  }

  let currentNum = 4;
  let currentDen = 4;
  let currentTempo = 120;
  let initialTempoBpm: number | undefined;
  const rawMeasures: RawScoreMeasure[] = [];

  for (let mIdx = 0; mIdx < masterMeasures.length; mIdx += 1) {
    const mNode = masterMeasures[mIdx];
    let label: string | undefined;
    const startRepeat = Boolean(findChild(mNode, "startRepeat"));
    const endRepeatNode = findChild(mNode, "endRepeat");
    const endRepeatCount = endRepeatNode
      ? Math.max(2, Math.min(8, Number.parseInt(endRepeatNode.text.trim() || "2", 10) || 2))
      : undefined;

    for (const tsNode of collectDescendants(mNode, "TimeSig")) {
      const nVal = Number.parseInt(findChild(tsNode, "sigN")?.text ?? "", 10);
      const dVal = Number.parseInt(findChild(tsNode, "sigD")?.text ?? "", 10);
      if (Number.isFinite(nVal) && nVal > 0 && Number.isFinite(dVal) && dVal > 0) {
        currentNum = clampTimeSignatureNumerator(nVal);
        currentDen = snapScoreDenominator(dVal);
      }
    }

    for (const tempoNode of collectDescendants(mNode, "Tempo")) {
      // MuseScore stores tempo in quarter-notes per second!
      const qps = Number.parseFloat(findChild(tempoNode, "tempo")?.text ?? "");
      if (Number.isFinite(qps) && qps > 0.2 && qps < 10) {
        currentTempo = qps * 60;
        if (initialTempoBpm === undefined) {
          initialTempoBpm = Math.round(currentTempo * 100) / 100;
        }
      }
    }

    const rehearsalNode = findDescendant(mNode, "RehearsalMark");
    if (rehearsalNode) {
      const text = findChild(rehearsalNode, "text")?.text.trim();
      if (text) {
        label = text.replace(/<[^>]+>/g, "").trim().slice(0, 48) || undefined;
      }
    }

    const explicitLenQ = parseFractionToQuarters(mNode.attrs.len);
    const nominal = nominalQuarterLength(currentNum, currentDen);
    const isPickup =
      explicitLenQ !== null && explicitLenQ < nominal - 0.05;
    const quarterLength = explicitLenQ ?? nominal;

    rawMeasures.push({
      measureNumber: mIdx + 1,
      numerator: currentNum,
      denominator: currentDen,
      quarterLength,
      tempoBpm: currentTempo,
      ...(label ? { label } : {}),
      ...(isPickup ? { isPickup: true } : {}),
      ...(startRepeat ? { startRepeat: true } : {}),
      ...(endRepeatCount ? { endRepeatCount } : {}),
      notes: notesByMeasureIdx[mIdx],
    });
  }

  const unrolled = unrollRawMeasures(rawMeasures);
  return {
    format,
    title,
    measures: unrolled.measures,
    notes: unrolled.notes,
    initialTempoBpm,
    totalQuarters: unrolled.totalQuarters,
    totalDurationSec: unrolled.totalDurationSec,
  };
}

/**
 * Auto-detects format by filename / header bytes and parses `.mid`, `.midi`,
 * `.musicxml`, `.xml`, `.mxl`, `.mscz`, or `.mscx` into a `ParsedScore`.
 */
export async function parseScoreFileBytes(
  bytes: Uint8Array,
  filename = "",
): Promise<ParsedScore> {
  const lower = filename.toLowerCase().trim();
  const isMidiMagic =
    bytes.length >= 4 &&
    bytes[0] === 0x4d &&
    bytes[1] === 0x54 &&
    bytes[2] === 0x68 &&
    bytes[3] === 0x64;
  const isZipMagic =
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04;

  if (isMidiMagic || lower.endsWith(".mid") || lower.endsWith(".midi")) {
    return parseMidiScore(bytes);
  }

  if (isZipMagic || lower.endsWith(".mxl") || lower.endsWith(".mscz")) {
    const entries = await extractZipTextEntries(bytes);
    // Check for MuseScore .mscx inside .mscz first.
    for (const [name, content] of entries.entries()) {
      if (name.toLowerCase().endsWith(".mscx")) {
        return parseMuseScoreXml(content, "mscz");
      }
    }
    // Check META-INF/container.xml for .mxl rootfile path.
    const containerXml =
      entries.get("META-INF/container.xml") ??
      entries.get("meta-inf/container.xml");
    if (containerXml) {
      const containerTree = parseXmlTree(containerXml);
      const rootfile = findDescendant(containerTree, "rootfile");
      const fullPath = rootfile?.attrs["full-path"];
      if (fullPath && entries.has(fullPath)) {
        return parseMusicXmlScore(entries.get(fullPath)!, "mxl");
      }
    }
    // Fallback to any non-META-INF XML file inside the archive.
    for (const [name, content] of entries.entries()) {
      if (!name.toLowerCase().startsWith("meta-inf/")) {
        if (content.includes("<score-partwise")) {
          return parseMusicXmlScore(content, "mxl");
        }
        if (content.includes("<Score")) {
          return parseMuseScoreXml(content, "mscz");
        }
      }
    }
    throw new Error("Archive did not contain a readable MusicXML or MuseScore file.");
  }

  const text = new TextDecoder("utf-8").decode(bytes);
  if (lower.endsWith(".mscx") || (text.includes("<museScore") && text.includes("<Score"))) {
    return parseMuseScoreXml(text, "mscx");
  }
  if (text.includes("<score-partwise")) {
    return parseMusicXmlScore(text, "musicxml");
  }
  throw new Error(
    "Unsupported score format. Drop a .mid, .musicxml, .mxl, .mscz, or .mscx file.",
  );
}

// ---------------------------------------------------------------------------
// 4. Score -> MeterSection[] Compiler (Beat-Grid & Compact Folding)
// ---------------------------------------------------------------------------

/**
 * Resolves the track timestamp in seconds for a beat index (falling back safely).
 */
function resolveBeatTimeSec(
  beats: readonly MeterBeatRef[] | null | undefined,
  beatIndex: number,
  fallbackSec: number,
): number {
  if (beats && beatIndex >= 0 && beatIndex < beats.length) {
    const t = beats[beatIndex]?.start;
    if (typeof t === "number" && Number.isFinite(t) && t >= 0) {
      return Math.round(t * 100) / 100;
    }
  }
  return Math.max(0, Math.round(fallbackSec * 100) / 100);
}

/**
 * Collapses a list of per-measure meter anchors into compact `MeterSection[]`,
 * staying within `MAX_METER_SECTIONS` by folding dense bar-by-bar runs into
 * `leadIn` / `pattern` sequences when a score has > 100 rapid meter changes.
 */
function collapseMeasureAnchorsToSections(
  anchored: Array<{
    numerator: number;
    denominator: number;
    startBeat: number;
    startSubdivision: number;
    startTimeSec: number;
    label?: string;
  }>,
): MeterSection[] {
  if (anchored.length === 0) {
    return [];
  }

  // First collapse consecutive measures with identical meter (unless a rehearsal
  // label explicitly marks a new named section).
  const runs: Array<{
    numerator: number;
    denominator: number;
    startBeat: number;
    startSubdivision: number;
    startTimeSec: number;
    label?: string;
    count: number;
  }> = [];

  for (const item of anchored) {
    const prev = runs[runs.length - 1];
    if (
      prev &&
      prev.numerator === item.numerator &&
      prev.denominator === item.denominator &&
      !item.label
    ) {
      prev.count += 1;
    } else {
      runs.push({ ...item, count: 1 });
    }
  }

  // Standard case: fits cleanly within MAX_METER_SECTIONS.
  if (runs.length <= MAX_METER_SECTIONS) {
    return normalizeMeterSections(
      runs.map((run) => ({
        startTimeSec: run.startTimeSec,
        startBeat: run.startBeat,
        ...(run.startSubdivision > 0
          ? { startSubdivision: run.startSubdivision }
          : {}),
        numerator: run.numerator,
        denominator: run.denominator,
        ...(run.label ? { label: run.label } : {}),
      })),
    );
  }

  // Dense prog-metal fallback (>128 meter shifts): fold consecutive single-bar
  // changes into leadIn chains so we preserve every bar within the 128-section cap.
  const folded: MeterSection[] = [];
  let idx = 0;
  while (idx < runs.length && folded.length < MAX_METER_SECTIONS) {
    const first = runs[idx];
    const remainingBudget = MAX_METER_SECTIONS - folded.length;
    const remainingRuns = runs.length - idx;
    if (remainingRuns <= remainingBudget) {
      folded.push({
        startTimeSec: first.startTimeSec,
        startBeat: first.startBeat,
        ...(first.startSubdivision > 0
          ? { startSubdivision: first.startSubdivision }
          : {}),
        numerator: first.numerator,
        denominator: first.denominator,
        ...(first.label ? { label: first.label } : {}),
      });
      idx += 1;
      continue;
    }

    const leadBars: MeterBarSpec[] = [];
    let j = idx;
    while (
      j < runs.length - 1 &&
      leadBars.length + runs[j].count <= MAX_METER_PATTERN_BARS &&
      runs.length - j > remainingBudget
    ) {
      for (let c = 0; c < runs[j].count; c += 1) {
        leadBars.push({
          numerator: runs[j].numerator,
          denominator: runs[j].denominator,
        });
      }
      j += 1;
    }
    const tail = runs[j];
    folded.push({
      startTimeSec: first.startTimeSec,
      startBeat: first.startBeat,
      ...(first.startSubdivision > 0
        ? { startSubdivision: first.startSubdivision }
        : {}),
      numerator: tail.numerator,
      denominator: tail.denominator,
      ...(leadBars.length > 0 ? { leadIn: leadBars } : {}),
      ...(first.label ? { label: first.label } : {}),
    });
    idx = j + 1;
  }

  return normalizeMeterSections(folded);
}

/**
 * Compiles a `ParsedScore` onto the track's beat grid using a fixed Measure-1
 * anchor beat and score beat scale (`0.5 | 1 | 2`).
 */
export function compileScoreToMeterSections(
  score: ParsedScore,
  options: ScoreCompileOptions = {},
): MeterSection[] {
  if (score.measures.length === 0) {
    return [];
  }
  const anchorBeat = Math.max(0, Math.round(options.anchorBeatIndex ?? 0));
  const anchorSub = Math.max(0, Math.min(3, Math.round(options.anchorSubdivision ?? 0)));
  const beatScale: ScoreBeatScale =
    options.beatScale === 0.5 || options.beatScale === 2 ? options.beatScale : 1;
  const beats = options.beats;

  // Determine the finest subdivision unit needed (2 for /8, 4 for /16, 1 otherwise).
  let maxSubs = 1;
  for (const m of score.measures) {
    const spec = resolveTimeSignaturePulseSpec(m.numerator, m.denominator);
    if (spec.subdivisionsPerBeat > maxSubs) {
      maxSubs = spec.subdivisionsPerBeat;
    }
  }

  const baseAnchorUnits = anchorBeat * maxSubs + Math.min(anchorSub, maxSubs - 1);
  const anchorTimeSec = resolveBeatTimeSec(beats, anchorBeat, 0);

  const anchored: Array<{
    numerator: number;
    denominator: number;
    startBeat: number;
    startSubdivision: number;
    startTimeSec: number;
    label?: string;
  }> = [];

  for (const measure of score.measures) {
    const scaledBeats = measure.startQuarter * beatScale;
    const totalUnits = baseAnchorUnits + Math.round(scaledBeats * maxSubs);
    const beatIdx = Math.max(0, Math.floor(totalUnits / maxSubs));
    const remUnits = totalUnits - beatIdx * maxSubs;

    // Convert subdivision remainder to the measure's own subdivision denominator.
    const spec = resolveTimeSignaturePulseSpec(measure.numerator, measure.denominator);
    const subRatio = Math.max(1, Math.round(maxSubs / spec.subdivisionsPerBeat));
    const measureSub =
      spec.subdivisionsPerBeat > 1
        ? Math.min(spec.subdivisionsPerBeat - 1, Math.floor(remUnits / subRatio))
        : 0;

    // Stop emitting sections past the end of the analyzed audio beats.
    if (beats && beats.length > 0 && beatIdx >= beats.length) {
      break;
    }

    anchored.push({
      numerator: measure.numerator,
      denominator: measure.denominator,
      startBeat: beatIdx,
      startSubdivision: measureSub,
      startTimeSec: resolveBeatTimeSec(beats, beatIdx, anchorTimeSec + measure.startSec),
      ...(measure.label ? { label: measure.label } : {}),
    });
  }

  return collapseMeasureAnchorsToSections(anchored);
}

// ---------------------------------------------------------------------------
// 5. Chroma DTW Score-to-Audio Auto-Alignment
// ---------------------------------------------------------------------------

/**
 * Extracts L2-normalized 12-bin chroma vectors for every analyzed audio beat.
 */
function extractAudioBeatChromas(
  beats: readonly MeterBeatRef[],
): { chromas: Float32Array[]; hasChroma: boolean[]; medianDuration: number } {
  const chromas: Float32Array[] = [];
  const hasChroma: boolean[] = [];
  const durations: number[] = [];

  for (const beat of beats) {
    const vec = new Float32Array(CHROMA_BINS);
    const dur =
      typeof beat.duration === "number" && Number.isFinite(beat.duration) && beat.duration > 0
        ? beat.duration
        : 0;
    if (dur > 0) {
      durations.push(dur);
    }

    const segs =
      beat.overlappingSegments && beat.overlappingSegments.length > 0
        ? beat.overlappingSegments
        : beat.oseg
          ? [beat.oseg]
          : [];
    if (segs.length > 0) {
      for (const seg of segs) {
        if (!seg?.pitches) {
          continue;
        }
        for (let k = 0; k < CHROMA_BINS && k < seg.pitches.length; k += 1) {
          const val = seg.pitches[k];
          if (typeof val === "number" && Number.isFinite(val) && val > 0) {
            vec[k] += val;
          }
        }
      }
    }

    let normSq = 0;
    for (let k = 0; k < CHROMA_BINS; k += 1) {
      normSq += vec[k] * vec[k];
    }
    const norm = Math.sqrt(normSq);
    if (norm >= 1e-6) {
      for (let k = 0; k < CHROMA_BINS; k += 1) {
        vec[k] /= norm;
      }
      hasChroma.push(true);
    } else {
      hasChroma.push(false);
    }
    chromas.push(vec);
  }

  durations.sort((a, b) => a - b);
  const medianDuration = durations[Math.floor(durations.length / 2)] ?? 0.5;
  return { chromas, hasChroma, medianDuration };
}

/**
 * Rasterizes score notes onto an L2-normalized 12-bin chroma sequence at 1 frame
 * per scaled score beat (`beatScale` audio beats per score quarter-note).
 */
function buildScoreBeatChromas(
  score: ParsedScore,
  beatScale: ScoreBeatScale,
): { chromas: Float32Array[]; hasChroma: boolean[]; stepQuarters: number } {
  const stepQuarters = 1 / beatScale;
  const rawFrameCount = Math.max(
    1,
    Math.min(MAX_DTW_SCORE_BEATS, Math.ceil(score.totalQuarters / stepQuarters)),
  );
  const chromas: Float32Array[] = Array.from(
    { length: rawFrameCount },
    () => new Float32Array(CHROMA_BINS),
  );

  for (const note of score.notes) {
    const startIdx = Math.max(0, Math.floor(note.startQuarter / stepQuarters));
    const endIdx = Math.min(
      rawFrameCount - 1,
      Math.floor((note.startQuarter + Math.max(0.05, note.durationQuarter)) / stepQuarters),
    );
    const pc = ((note.pitchClass % 12) + 12) % 12;
    const weight = Math.max(0.1, note.velocity);
    for (let idx = startIdx; idx <= endIdx; idx += 1) {
      const frameStart = idx * stepQuarters;
      const frameEnd = frameStart + stepQuarters;
      const overlap = Math.max(
        0,
        Math.min(frameEnd, note.startQuarter + note.durationQuarter) -
          Math.max(frameStart, note.startQuarter),
      );
      if (overlap > 0) {
        chromas[idx][pc] += weight * (overlap / stepQuarters);
      }
    }
  }

  const hasChroma: boolean[] = [];
  for (const vec of chromas) {
    let normSq = 0;
    for (let k = 0; k < CHROMA_BINS; k += 1) {
      normSq += vec[k] * vec[k];
    }
    const norm = Math.sqrt(normSq);
    if (norm >= 1e-6) {
      for (let k = 0; k < CHROMA_BINS; k += 1) {
        vec[k] /= norm;
      }
      hasChroma.push(true);
    } else {
      hasChroma.push(false);
    }
  }

  return { chromas, hasChroma, stepQuarters };
}

/**
 * Computes cosine distance in [0, 1] between a score chroma (shifted by `shift`
 * semitones to handle A-based HPCP and transpositions) and an audio chroma.
 */
function shiftedChromaDistance(
  scoreVec: Float32Array,
  scoreHas: boolean,
  audioVec: Float32Array,
  audioHas: boolean,
  shift: number,
): number {
  if (!scoreHas && !audioHas) {
    return 0.25;
  }
  if (!scoreHas || !audioHas) {
    return 0.72;
  }
  let dot = 0;
  for (let k = 0; k < CHROMA_BINS; k += 1) {
    dot += scoreVec[k] * audioVec[(k + shift) % CHROMA_BINS];
  }
  return Math.max(0, Math.min(1, 1 - dot));
}

/**
 * Runs subsequence DTW aligning `n` score beats against `m` audio beats with
 * free start/end offset on the audio axis and mild warp penalties.
 */
function runSubsequenceChromaDtw(
  scoreChromas: readonly Float32Array[],
  scoreHas: readonly boolean[],
  audioChromas: readonly Float32Array[],
  audioHas: readonly boolean[],
  shift: number,
): { scoreToAudio: Int32Array; avgDistance: number } {
  const n = scoreChromas.length;
  const m = audioChromas.length;
  const dp = new Float32Array(n * m);
  // Backpointer codes: 1 = diag (i-1, j-1), 2 = vertical (i-1, j), 3 = horizontal (i, j-1).
  const bp = new Uint8Array(n * m);
  const WARP_PENALTY = 0.22;

  // Row 0: free start anywhere along the audio timeline (handles intro silence/padding).
  for (let j = 0; j < m; j += 1) {
    dp[j] = shiftedChromaDistance(
      scoreChromas[0],
      scoreHas[0],
      audioChromas[j],
      audioHas[j],
      shift,
    );
    bp[j] = 0;
  }

  for (let i = 1; i < n; i += 1) {
    const row = i * m;
    const prevRow = (i - 1) * m;
    const sVec = scoreChromas[i];
    const sHas = scoreHas[i];

    for (let j = 0; j < m; j += 1) {
      const dist = shiftedChromaDistance(sVec, sHas, audioChromas[j], audioHas[j], shift);
      let bestCost = dp[prevRow + j] + dist + WARP_PENALTY;
      let bestDir = 2; // vertical (score advances faster than audio)

      if (j > 0) {
        const diagCost = dp[prevRow + j - 1] + dist;
        if (diagCost <= bestCost) {
          bestCost = diagCost;
          bestDir = 1; // 1:1 diagonal step
        }
        const horizCost = dp[row + j - 1] + dist + WARP_PENALTY;
        if (horizCost < bestCost) {
          bestCost = horizCost;
          bestDir = 3; // horizontal (audio has extra beat / rubato)
        }
      }
      dp[row + j] = bestCost;
      bp[row + j] = bestDir;
    }
  }

  // Free end on the final score beat row.
  const lastRow = (n - 1) * m;
  let bestEndJ = 0;
  let bestEndCost = dp[lastRow];
  for (let j = 1; j < m; j += 1) {
    if (dp[lastRow + j] < bestEndCost) {
      bestEndCost = dp[lastRow + j];
      bestEndJ = j;
    }
  }

  // Backtrack to build a monotonic scoreBeat -> audioBeat map.
  const scoreToAudio = new Int32Array(n).fill(-1);
  let i = n - 1;
  let j = bestEndJ;
  let pathSteps = 0;
  while (i >= 0 && j >= 0) {
    if (scoreToAudio[i] < 0) {
      scoreToAudio[i] = j;
    }
    const dir = bp[i * m + j];
    pathSteps += 1;
    if (i === 0 || dir === 0) {
      break;
    }
    if (dir === 1) {
      i -= 1;
      j -= 1;
    } else if (dir === 2) {
      i -= 1;
    } else {
      j -= 1;
    }
  }

  // Fill any unmapped score beats monotonically.
  for (let k = 0; k < n; k += 1) {
    if (scoreToAudio[k] < 0) {
      scoreToAudio[k] = k > 0 ? scoreToAudio[k - 1] : 0;
    }
  }

  const avgDistance = bestEndCost / Math.max(1, pathSteps);
  return { scoreToAudio, avgDistance };
}

/**
 * Automatically aligns a `ParsedScore` onto analyzed audio beats using
 * transposition-invariant Subsequence Chroma DTW (testing all 12 pitch-class
 * shifts to handle both Essentia's A-based HPCP and transposed fan scores).
 */
export function alignScoreToBeatsWithChromaDtw(
  score: ParsedScore,
  beats: readonly MeterBeatRef[],
  options: { beatScale?: ScoreBeatScale | "auto" } = {},
): ScoreDtwAlignmentResult {
  if (score.measures.length === 0 || beats.length === 0) {
    return {
      sections: compileScoreToMeterSections(score, { beats }),
      anchorBeatIndex: 0,
      anchorSubdivision: 0,
      beatScale: 1,
      chromaShift: 0,
      confidence: 0,
      matchedScoreBeats: 0,
      totalScoreBeats: 0,
    };
  }

  const slicedBeats =
    beats.length > MAX_DTW_AUDIO_BEATS
      ? beats.slice(0, MAX_DTW_AUDIO_BEATS)
      : beats;
  const audioData = extractAudioBeatChromas(slicedBeats);
  const audioHasAnyChroma = audioData.hasChroma.some(Boolean);

  // Pick candidate beat scales: explicit override or auto-ranked by tempo ratio.
  let candidateScales: ScoreBeatScale[];
  if (
    options.beatScale === 0.5 ||
    options.beatScale === 1 ||
    options.beatScale === 2
  ) {
    candidateScales = [options.beatScale];
  } else {
    const audioBpm = audioData.medianDuration > 0 ? 60 / audioData.medianDuration : 120;
    const scoreBpm = score.initialTempoBpm ?? audioBpm;
    const ratio = scoreBpm > 0 ? audioBpm / scoreBpm : 1;
    // Always evaluate the closest scale plus 1x so DTW confirms the real pulse grid.
    const nearest: ScoreBeatScale =
      ratio >= 1.5 ? 2 : ratio <= 0.68 ? 0.5 : 1;
    candidateScales = nearest === 1 ? [1, 2, 0.5] : [nearest, 1];
  }

  if (!audioHasAnyChroma || score.notes.length === 0) {
    const fallbackScale = candidateScales[0];
    return {
      sections: compileScoreToMeterSections(score, {
        beats,
        beatScale: fallbackScale,
        anchorBeatIndex: 0,
      }),
      anchorBeatIndex: 0,
      anchorSubdivision: 0,
      beatScale: fallbackScale,
      chromaShift: 0,
      confidence: 0,
      matchedScoreBeats: 0,
      totalScoreBeats: Math.ceil(score.totalQuarters * fallbackScale),
    };
  }

  // Evaluate candidate scales & all 12 circular chroma rotations (fast diagonal
  // pre-screen picks the top 3 shifts per scale, then full subsequence DTW refines).
  let bestResult: {
    scale: ScoreBeatScale;
    shift: number;
    scoreToAudio: Int32Array;
    avgDistance: number;
    stepQuarters: number;
    scoreBeatCount: number;
  } | null = null;

  for (const scale of candidateScales) {
    const scoreData = buildScoreBeatChromas(score, scale);
    const n = scoreData.chromas.length;
    const m = audioData.chromas.length;
    if (n < 2 || m < 2) {
      continue;
    }

    // Pre-rank all 12 chroma shifts using mean chroma distribution cosine similarity
    // (O(12 * (n + m)), instantaneous!), then run full DTW on top 3 shifts + Essentia default (9) & C-based (0).
    const meanScore = new Float32Array(CHROMA_BINS);
    const meanAudio = new Float32Array(CHROMA_BINS);
    for (let i = 0; i < n; i += 1) {
      if (scoreData.hasChroma[i]) {
        for (let k = 0; k < CHROMA_BINS; k += 1) meanScore[k] += scoreData.chromas[i][k];
      }
    }
    for (let j = 0; j < m; j += 1) {
      if (audioData.hasChroma[j]) {
        for (let k = 0; k < CHROMA_BINS; k += 1) meanAudio[k] += audioData.chromas[j][k];
      }
    }

    const shiftScores: Array<{ shift: number; sim: number }> = [];
    for (let shift = 0; shift < CHROMA_BINS; shift += 1) {
      let dot = 0;
      for (let k = 0; k < CHROMA_BINS; k += 1) {
        dot += meanScore[k] * meanAudio[(k + shift) % CHROMA_BINS];
      }
      shiftScores.push({ shift, sim: dot });
    }
    shiftScores.sort((a, b) => b.sim - a.sim);
    const shiftsToTest = Array.from(
      new Set<number>([
        shiftScores[0].shift,
        shiftScores[1].shift,
        shiftScores[2].shift,
        // Always include standard A-based HPCP (3/9) and C-based (0) offsets.
        3,
        9,
        0,
      ]),
    );

    for (const shift of shiftsToTest) {
      const dtw = runSubsequenceChromaDtw(
        scoreData.chromas,
        scoreData.hasChroma,
        audioData.chromas,
        audioData.hasChroma,
        shift,
      );
      // Slight preference for 1x on exact ties.
      const tieBias = scale === 1 ? -0.005 : 0;
      if (
        !bestResult ||
        dtw.avgDistance + tieBias < bestResult.avgDistance
      ) {
        bestResult = {
          scale,
          shift,
          scoreToAudio: dtw.scoreToAudio,
          avgDistance: dtw.avgDistance,
          stepQuarters: scoreData.stepQuarters,
          scoreBeatCount: n,
        };
      }
    }
  }

  if (!bestResult) {
    return {
      sections: compileScoreToMeterSections(score, { beats }),
      anchorBeatIndex: 0,
      anchorSubdivision: 0,
      beatScale: 1,
      chromaShift: 0,
      confidence: 0,
      matchedScoreBeats: 0,
      totalScoreBeats: 0,
    };
  }

  const { scale, shift, scoreToAudio, avgDistance, stepQuarters, scoreBeatCount } =
    bestResult;
  const anchorBeatIndex = Math.max(0, scoreToAudio[0] ?? 0);

  // Map every measure's startQuarter through the DTW warp path (with fractional
  // half-beat interpolation for odd /8 measure transitions!).
  const anchored: Array<{
    numerator: number;
    denominator: number;
    startBeat: number;
    startSubdivision: number;
    startTimeSec: number;
    label?: string;
  }> = [];

  for (const measure of score.measures) {
    const scoreBeatFloat = measure.startQuarter / stepQuarters;
    const baseIdx = Math.floor(scoreBeatFloat);
    const frac = scoreBeatFloat - baseIdx;

    let mappedBeat: number;
    if (baseIdx < scoreBeatCount) {
      mappedBeat = scoreToAudio[baseIdx];
    } else {
      // Extrapolate smoothly past the DTW window if a very long score exceeded 900 beats.
      const lastMapped = scoreToAudio[scoreBeatCount - 1] ?? anchorBeatIndex;
      mappedBeat = lastMapped + (baseIdx - (scoreBeatCount - 1));
    }

    if (beats.length > 0 && mappedBeat >= beats.length) {
      break;
    }

    const spec = resolveTimeSignaturePulseSpec(measure.numerator, measure.denominator);
    const sub =
      spec.subdivisionsPerBeat > 1
        ? Math.min(
            spec.subdivisionsPerBeat - 1,
            Math.round(frac * spec.subdivisionsPerBeat) % spec.subdivisionsPerBeat,
          )
        : 0;
    const carryBeat =
      spec.subdivisionsPerBeat > 1 &&
      Math.round(frac * spec.subdivisionsPerBeat) >= spec.subdivisionsPerBeat
        ? 1
        : 0;
    const finalBeat = Math.min(beats.length - 1, Math.max(0, mappedBeat + carryBeat));

    anchored.push({
      numerator: measure.numerator,
      denominator: measure.denominator,
      startBeat: finalBeat,
      startSubdivision: sub,
      startTimeSec: resolveBeatTimeSec(beats, finalBeat, measure.startSec),
      ...(measure.label ? { label: measure.label } : {}),
    });
  }

  // Convert average cosine distance (0 = identical, ~0.7 = random) into a [0, 1] confidence score.
  const confidence = Math.max(
    0,
    Math.min(1, Math.round((1 - avgDistance / 0.72) * 100) / 100),
  );

  return {
    sections: collapseMeasureAnchorsToSections(anchored),
    anchorBeatIndex,
    anchorSubdivision: 0,
    beatScale: scale,
    chromaShift: shift,
    confidence,
    matchedScoreBeats: scoreBeatCount,
    totalScoreBeats: Math.ceil(score.totalQuarters * scale),
  };
}
