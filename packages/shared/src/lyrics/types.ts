export type LyricsSyncType = "syllable" | "line" | "static";

export interface LyricsSyllable {
  text: string;
  startTime: number;
  endTime: number;
  isPartOfWord: boolean;
  transliteratedText?: string;
  transliteratedIsPartOfWord?: boolean;
}

export interface LyricsBackgroundVocal {
  text: string;
  transliteratedText?: string;
  startTime: number | null;
  endTime: number | null;
  syllables?: LyricsSyllable[];
}

export interface LyricsBackgroundSyncState {
  isActive: boolean;
  activeSyllableIndex: number;
  activeSyllableProgress: number;
}

export interface LyricsLine {
  index: number;
  text: string;
  transliteratedText?: string;
  startTime: number | null;
  endTime: number | null;
  oppositeAligned?: boolean;
  syllables?: LyricsSyllable[];
  backgroundText?: string;
  backgroundVocals?: LyricsBackgroundVocal[];
}

export interface LyricsContributor {
  id?: string;
  username: string;
  url?: string;
  avatar?: string;
}

export interface LyricsUploadAttribution {
  uploader?: LyricsContributor;
  maker?: LyricsContributor;
}

export interface NormalizedLyrics {
  type: LyricsSyncType;
  trackId: string | null;
  title?: string;
  artist?: string;
  startTime: number | null;
  endTime: number | null;
  lines: LyricsLine[];
  songWriters: string[];
  source: string | null;
  uploadAttribution?: LyricsUploadAttribution;
  hasTransliterations: boolean;
}

export interface KaraokeDisplayState {
  activeLine: LyricsLine | null;
  activeLineIndex: number;
  activeSyllableIndex: number;
  activeSyllableProgress: number;
  backgroundStates: LyricsBackgroundSyncState[];
  nextLine: LyricsLine | null;
  nextLineIndex: number;
  nextLineVisible: boolean;
  isBranchPreview: boolean;
  branchBeatsRemaining: number | null;
}

export interface LyricsVoiceCursor {
  activeLine: LyricsLine | null;
  activeLineIndex: number;
  activeSyllableIndex: number;
  activeSyllableProgress: number;
  backgroundStates: LyricsBackgroundSyncState[];
  upcomingLine: LyricsLine | null;
  upcomingLineIndex: number;
  upcomingLineVisible: boolean;
}

export interface AutocanonizerLyricsState {
  main: LyricsVoiceCursor;
  other: LyricsVoiceCursor;
  gold: LyricsVoiceCursor;
  pink: LyricsVoiceCursor;
  violet: LyricsVoiceCursor;
  red: LyricsVoiceCursor;
  lime: LyricsVoiceCursor;
  aqua: LyricsVoiceCursor;
  inUnison: boolean;
  fallbackNextLine: LyricsLine | null;
  fallbackNextLineIndex: number;
  fallbackNextLineVisible: boolean;
}
