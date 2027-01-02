import type { TrackMeterMap } from "./meterMap";

/**
 * Curated built-in meter timelines for iconic odd-meter and shifting-meter tracks.
 * Matched against track title/artist (or offline filename) when BPM bar mode is Auto.
 */
export const CURATED_METER_MAPS: readonly TrackMeterMap[] = [
  {
    id: "gilded-runner-hoyo-mix",
    title: "Gilded Runner",
    artist: "HOYO-MiX",
    titleAliases: ["Gilded Runner Genshin Impact"],
    artistAliases: ["HOYO-MiX", "HOYO-MIX", "Yu-Peng Chen", "Genshin Impact"],
    recommendedAlignment: "context",
    note: "Fibonacci & Konnakol shifting additive meters",
    sections: [
      {
        startTimeSec: 0,
        numerator: 5,
        denominator: 8,
        grouping: [2, 3],
        pattern: [
          { numerator: 5, denominator: 8, grouping: [2, 3] },
          { numerator: 7, denominator: 8, grouping: [2, 2, 3] },
          { numerator: 8, denominator: 8, grouping: [3, 3, 2] },
        ],
        label: "Intro",
      },
      {
        startTimeSec: 45,
        snapToOnset: true,
        numerator: 7,
        denominator: 8,
        grouping: [2, 2, 3],
        pattern: [
          { numerator: 7, denominator: 8, grouping: [2, 2, 3] },
          { numerator: 5, denominator: 8, grouping: [2, 3] },
          { numerator: 8, denominator: 8, grouping: [3, 3, 2] },
          { numerator: 7, denominator: 8, grouping: [2, 2, 3] },
        ],
        label: "Development",
      },
      {
        startTimeSec: 105,
        snapToOnset: true,
        numerator: 5,
        denominator: 8,
        grouping: [2, 3],
        pattern: [
          { numerator: 5, denominator: 8, grouping: [2, 3] },
          { numerator: 8, denominator: 8, grouping: [3, 3, 2] },
          { numerator: 13, denominator: 8, grouping: [3, 3, 3, 2, 2] },
        ],
        label: "Fibonacci Interlude",
      },
      {
        startTimeSec: 165,
        snapToOnset: true,
        numerator: 7,
        denominator: 8,
        grouping: [2, 2, 3],
        pattern: [
          { numerator: 7, denominator: 8, grouping: [2, 2, 3] },
          { numerator: 5, denominator: 8, grouping: [2, 3] },
          { numerator: 8, denominator: 8, grouping: [3, 3, 2] },
          { numerator: 13, denominator: 8, grouping: [3, 3, 3, 2, 2] },
        ],
        label: "Climax",
      },
      {
        startTimeSec: 210,
        snapToOnset: true,
        numerator: 5,
        denominator: 8,
        grouping: [2, 3],
        pattern: [
          { numerator: 5, denominator: 8, grouping: [2, 3] },
          { numerator: 7, denominator: 8, grouping: [2, 2, 3] },
        ],
        label: "Outro",
      },
    ],
  },
  {
    id: "the-second-sanctuary-toby-fox",
    title: "The Second Sanctuary",
    artist: "Toby Fox",
    titleAliases: ["Second Sanctuary"],
    artistAliases: ["Toby Fox", "Deltarune"],
    recommendedAlignment: "context",
    note: "Shifting 9/8, 12/8, and 5/8 sections",
    sections: [
      {
        startTimeSec: 0,
        numerator: 9,
        denominator: 8,
        grouping: [2, 3, 4],
        label: "Intro",
      },
      {
        startTimeSec: 25,
        snapToOnset: true,
        numerator: 12,
        denominator: 8,
        grouping: [3, 3, 3, 3],
        label: "Main A",
      },
      {
        startTimeSec: 67,
        snapToOnset: true,
        numerator: 5,
        denominator: 8,
        grouping: [2, 3],
        label: "Bridge",
      },
      {
        startTimeSec: 89,
        snapToOnset: true,
        numerator: 12,
        denominator: 8,
        grouping: [3, 3, 3, 3],
        label: "Main B",
      },
      {
        startTimeSec: 131,
        snapToOnset: true,
        numerator: 5,
        denominator: 8,
        grouping: [2, 3],
        label: "Outro",
      },
    ],
  },
  {
    id: "the-third-sanctuary-toby-fox",
    title: "The Third Sanctuary",
    artist: "Toby Fox",
    titleAliases: ["Third Sanctuary"],
    artistAliases: ["Toby Fox", "Deltarune"],
    recommendedAlignment: "context",
    note: "9/4, 11/8, 10/8, and alternating 12/8 + 11/8 (23/8) climax",
    sections: [
      {
        startTimeSec: 0,
        numerator: 9,
        denominator: 4,
        grouping: [3, 3, 3],
        label: "Intro",
      },
      {
        startTimeSec: 25,
        snapToOnset: true,
        numerator: 11,
        denominator: 8,
        grouping: [2, 2, 2, 2, 3],
        leadIn: [
          { numerator: 11, denominator: 8, grouping: [2, 2, 2, 2, 3] },
          { numerator: 11, denominator: 8, grouping: [2, 2, 2, 2, 3] },
          { numerator: 11, denominator: 8, grouping: [2, 2, 2, 2, 3] },
          { numerator: 11, denominator: 8, grouping: [2, 2, 2, 2, 3] },
          { numerator: 4, denominator: 8, grouping: [2, 2] },
        ],
        label: "11/8 + 4/8 · Main A",
      },
      {
        startTimeSec: 64,
        snapToOnset: true,
        numerator: 10,
        denominator: 8,
        grouping: [2, 3, 2, 3],
        label: "10/8 Groove",
      },
      {
        startTimeSec: 107,
        snapToOnset: true,
        numerator: 11,
        denominator: 8,
        grouping: [3, 3, 3, 2],
        label: "Shift",
      },
      {
        startTimeSec: 111,
        snapToOnset: true,
        numerator: 11,
        denominator: 8,
        grouping: [2, 2, 2, 2, 3],
        leadIn: [
          { numerator: 10, denominator: 8, grouping: [3, 3, 3, 1] },
          { numerator: 12, denominator: 8, grouping: [3, 3, 3, 3] },
        ],
        label: "10/8 + 12/8 · Main B",
      },
      {
        startTimeSec: 164,
        snapToOnset: true,
        numerator: 10,
        denominator: 8,
        grouping: [2, 3, 2, 3],
        label: "10/8 Return",
      },
      {
        startTimeSec: 196,
        snapToOnset: true,
        numerator: 12,
        denominator: 8,
        grouping: [3, 3, 3, 3],
        pattern: [
          { numerator: 12, denominator: 8, grouping: [3, 3, 3, 3] },
          { numerator: 11, denominator: 8, grouping: [2, 3, 3, 3] },
        ],
        label: "23/8 Climax",
      },
    ],
  },
  {
    id: "money-pink-floyd",
    title: "Money",
    artist: "Pink Floyd",
    requireArtist: true,
    recommendedAlignment: "context",
    note: "7/4 main groove shifting to 4/4 for the guitar solo",
    sections: [
      {
        startTimeSec: 0,
        numerator: 7,
        denominator: 4,
        grouping: [4, 3],
        label: "Main 7/4",
      },
      {
        startTimeSec: 235,
        snapToOnset: true,
        numerator: 4,
        denominator: 4,
        label: "Guitar Solo",
      },
      {
        startTimeSec: 300,
        snapToOnset: true,
        numerator: 7,
        denominator: 4,
        grouping: [4, 3],
        label: "Reprise 7/4",
      },
    ],
  },
  {
    id: "take-five-dave-brubeck",
    title: "Take Five",
    artist: "The Dave Brubeck Quartet",
    artistAliases: ["Dave Brubeck", "Dave Brubeck Quartet", "The Dave Brubeck Quartet"],
    recommendedAlignment: "custom",
    note: "Classic steady 5/4 (3+2) jazz groove",
    sections: [
      {
        startTimeSec: 0,
        numerator: 5,
        denominator: 4,
        grouping: [3, 2],
        label: "5/4 Groove",
      },
    ],
  },
  {
    id: "blue-rondo-a-la-turk-dave-brubeck",
    title: "Blue Rondo à la Turk",
    artist: "The Dave Brubeck Quartet",
    titleAliases: ["Blue Rondo a la Turk"],
    artistAliases: ["Dave Brubeck", "Dave Brubeck Quartet", "The Dave Brubeck Quartet"],
    recommendedAlignment: "context",
    note: "Aksak 9/8 (3x 2+2+2+3 + 1x 3+3+3) shifting into 4/4 swing",
    sections: [
      {
        startTimeSec: 0,
        numerator: 9,
        denominator: 8,
        grouping: [2, 2, 2, 3],
        pattern: [
          { numerator: 9, denominator: 8, grouping: [2, 2, 2, 3] },
          { numerator: 9, denominator: 8, grouping: [2, 2, 2, 3] },
          { numerator: 9, denominator: 8, grouping: [2, 2, 2, 3] },
          { numerator: 9, denominator: 8, grouping: [3, 3, 3] },
        ],
        label: "Aksak Theme",
      },
      {
        startTimeSec: 132,
        snapToOnset: true,
        numerator: 4,
        denominator: 4,
        label: "Swing Solos",
      },
    ],
  },
  {
    id: "unsquare-dance-dave-brubeck",
    title: "Unsquare Dance",
    artist: "The Dave Brubeck Quartet",
    artistAliases: ["Dave Brubeck", "Dave Brubeck Quartet", "The Dave Brubeck Quartet"],
    recommendedAlignment: "custom",
    note: "Steady 7/4 handclap pattern grouped 2+2+3",
    sections: [
      {
        startTimeSec: 0,
        numerator: 7,
        denominator: 4,
        grouping: [2, 2, 3],
        label: "7/4 Claps",
      },
    ],
  },
  {
    id: "schism-tool",
    title: "Schism",
    artist: "Tool",
    requireArtist: true,
    recommendedAlignment: "context",
    note: "Alternating 5/8 + 7/8 main riff with 6/8 + 7/8 interlude",
    sections: [
      {
        startTimeSec: 0,
        numerator: 5,
        denominator: 4,
        grouping: [3, 2],
        label: "Intro",
      },
      {
        startTimeSec: 55,
        snapToOnset: true,
        numerator: 5,
        denominator: 8,
        grouping: [2, 3],
        pattern: [
          { numerator: 5, denominator: 8, grouping: [2, 3] },
          { numerator: 7, denominator: 8, grouping: [2, 2, 3] },
        ],
        label: "Main Riff",
      },
      {
        startTimeSec: 209,
        snapToOnset: true,
        numerator: 6,
        denominator: 8,
        grouping: [3, 3],
        pattern: [
          { numerator: 6, denominator: 8, grouping: [3, 3] },
          { numerator: 7, denominator: 8, grouping: [2, 2, 3] },
        ],
        label: "Interlude",
      },
      {
        startTimeSec: 296,
        snapToOnset: true,
        numerator: 4,
        denominator: 4,
        label: "Bridge",
      },
      {
        startTimeSec: 334,
        snapToOnset: true,
        numerator: 5,
        denominator: 8,
        grouping: [2, 3],
        pattern: [
          { numerator: 5, denominator: 8, grouping: [2, 3] },
          { numerator: 7, denominator: 8, grouping: [2, 2, 3] },
        ],
        label: "Outro",
      },
    ],
  },
  {
    id: "lateralus-tool",
    title: "Lateralus",
    artist: "Tool",
    requireArtist: true,
    recommendedAlignment: "context",
    note: "Fibonacci chorus cycling 9/8 -> 8/8 -> 7/8",
    sections: [
      {
        startTimeSec: 0,
        numerator: 4,
        denominator: 4,
        label: "Intro",
      },
      {
        startTimeSec: 78,
        snapToOnset: true,
        numerator: 9,
        denominator: 8,
        grouping: [3, 3, 3],
        pattern: [
          { numerator: 9, denominator: 8, grouping: [3, 3, 3] },
          { numerator: 8, denominator: 8, grouping: [3, 3, 2] },
          { numerator: 7, denominator: 8, grouping: [2, 2, 3] },
        ],
        label: "Fibonacci Chorus",
      },
      {
        startTimeSec: 195,
        snapToOnset: true,
        numerator: 5,
        denominator: 8,
        grouping: [2, 3],
        label: "Bridge",
      },
      {
        startTimeSec: 290,
        snapToOnset: true,
        numerator: 6,
        denominator: 8,
        grouping: [3, 3],
        label: "Breakdown",
      },
      {
        startTimeSec: 442,
        snapToOnset: true,
        numerator: 9,
        denominator: 8,
        grouping: [3, 3, 3],
        pattern: [
          { numerator: 9, denominator: 8, grouping: [3, 3, 3] },
          { numerator: 8, denominator: 8, grouping: [3, 3, 2] },
          { numerator: 7, denominator: 8, grouping: [2, 2, 3] },
        ],
        label: "Climax",
      },
    ],
  },
  {
    id: "15-step-radiohead",
    title: "15 Step",
    artist: "Radiohead",
    recommendedAlignment: "custom",
    note: "Steady 5/4 (3+2) electronic groove",
    sections: [
      {
        startTimeSec: 0,
        numerator: 5,
        denominator: 4,
        grouping: [3, 2],
        label: "5/4 Groove",
      },
    ],
  },
  {
    id: "solsbury-hill-peter-gabriel",
    title: "Solsbury Hill",
    artist: "Peter Gabriel",
    recommendedAlignment: "custom",
    note: "Steady 7/4 (3+4) acoustic groove",
    sections: [
      {
        startTimeSec: 0,
        numerator: 7,
        denominator: 4,
        grouping: [3, 4],
        label: "7/4 Groove",
      },
    ],
  },
  {
    id: "whipping-post-allman-brothers",
    title: "Whipping Post",
    artist: "The Allman Brothers Band",
    artistAliases: [
      "Allman Brothers",
      "Allman Brothers Band",
      "The Allman Brothers Band",
    ],
    recommendedAlignment: "context",
    note: "11/8 (3+3+3+2) intro transitioning into 12/8 groove",
    sections: [
      {
        startTimeSec: 0,
        numerator: 11,
        denominator: 8,
        grouping: [3, 3, 3, 2],
        label: "11/8 Intro",
      },
      {
        startTimeSec: 25,
        snapToOnset: true,
        numerator: 12,
        denominator: 8,
        grouping: [3, 3, 3, 3],
        label: "12/8 Groove",
      },
    ],
  },
  {
    id: "mission-impossible-theme",
    title: "Mission: Impossible Theme",
    artist: "Lalo Schifrin",
    titleAliases: [
      "Theme from Mission Impossible",
      "Theme from Mission: Impossible",
      "Mission Impossible",
      "Mission: Impossible",
    ],
    artistAliases: ["Lalo Schifrin", "Adam Clayton", "Larry Mullen"],
    recommendedAlignment: "custom",
    note: "Classic 5/4 (3+2) spy theme",
    sections: [
      {
        startTimeSec: 0,
        numerator: 5,
        denominator: 4,
        grouping: [3, 2],
        label: "5/4 Theme",
      },
    ],
  },
];

const AUDIO_FILE_EXT_RE = /\.(mp3|wav|flac|m4a|aac|ogg|opus|webm|aiff?)$/i;
const PAREN_NOISE_RE = /\s*[([]\s*(?:remaster(?:ed)?|official|audio|video|lyric|ost|soundtrack|live|version|edit|radio|feat\.?|ft\.?|deluxe|bonus|hd|hq|20\d\d|19\d\d)[^)\]]*[)\]]/gi;

/**
 * Normalizes a song title, artist name, or local filename for fuzzy curated
 * meter-map lookup (strips diacritics, file extensions, release tags, and punctuation).
 */
export function normalizeMeterMatchText(raw?: string | null): string {
  if (typeof raw !== "string") {
    return "";
  }
  const withoutExt = raw.trim().replace(AUDIO_FILE_EXT_RE, "");
  const withoutNoise = withoutExt.replace(PAREN_NOISE_RE, " ");
  return withoutNoise
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Checks whether a haystack string contains a phrase on whole-word boundaries.
 */
function containsWholePhrase(haystack: string, needle: string): boolean {
  if (!haystack || !needle) {
    return false;
  }
  if (haystack === needle) {
    return true;
  }
  return ` ${haystack} `.includes(` ${needle} `);
}

/**
 * Looks up a built-in curated meter map matching the loaded track's title,
 * artist, or local filename (for offline PWA audio files).
 */
export function findCuratedMeterMap(query: {
  title?: string | null;
  artist?: string | null;
  filename?: string | null;
}): TrackMeterMap | null {
  const normTitle = normalizeMeterMatchText(query.title);
  const normArtist = normalizeMeterMatchText(query.artist);
  const normFilename = normalizeMeterMatchText(query.filename);
  const combinedSource = normTitle || normFilename;
  if (!combinedSource) {
    return null;
  }

  for (const entry of CURATED_METER_MAPS) {
    const candidateTitles = [entry.title, ...(entry.titleAliases ?? [])]
      .map(normalizeMeterMatchText)
      .filter(Boolean);
    const candidateArtists = [entry.artist, ...(entry.artistAliases ?? [])]
      .map(normalizeMeterMatchText)
      .filter(Boolean);

    const titleMatches = candidateTitles.some(
      (candidate) =>
        (normTitle &&
          (normTitle === candidate ||
            (candidate.length >= 6 &&
              containsWholePhrase(normTitle, candidate)))) ||
        (normFilename && containsWholePhrase(normFilename, candidate)),
    );
    if (!titleMatches) {
      continue;
    }

    const artistMatchedInField =
      Boolean(normArtist) &&
      candidateArtists.some(
        (candidate) =>
          containsWholePhrase(normArtist, candidate) ||
          containsWholePhrase(candidate, normArtist),
      );
    const artistMatchedInTitleOrFile = candidateArtists.some(
      (candidate) =>
        containsWholePhrase(normTitle, candidate) ||
        containsWholePhrase(normFilename, candidate),
    );

    if (normArtist) {
      // When explicit artist metadata exists, require it to agree so unrelated
      // songs with the same title never receive the wrong meter map.
      if (!artistMatchedInField && !artistMatchedInTitleOrFile) {
        continue;
      }
      return entry;
    }

    // Without artist metadata (e.g. bare local filename), protect common
    // single-word titles like "Money" or "Schism" unless the filename names the artist.
    if (entry.requireArtist && !artistMatchedInTitleOrFile) {
      continue;
    }
    return entry;
  }
  return null;
}
