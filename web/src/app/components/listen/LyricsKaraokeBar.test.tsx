import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { normalizeSpicyLyrics } from "@forever-jukebox/shared/lyrics";
import { useAppStore } from "../../store";
import { LyricsKaraokeBar } from "./LyricsKaraokeBar";

type PredictedJumpStub = {
  fromIndex: number;
  toIndex: number;
  edgeId: number | null;
};

const h = vi.hoisted(() => ({
  playbackTime: 5.1,
  currentBeatIndex: 10,
  nextJump: null as PredictedJumpStub | null,
  getPredictedJumps: vi.fn((_count: number): PredictedJumpStub[] => []),
  canonizerCursor: null as {
    mainSeconds: number | null;
    otherSeconds: number | null;
    goldSeconds?: number | null;
    pinkSeconds?: number | null;
    violetSeconds?: number | null;
    redSeconds?: number | null;
    limeSeconds?: number | null;
    aquaSeconds?: number | null;
    inUnison: boolean;
  } | null,
}));

vi.mock("../../runtime", () => ({
  getAppContext: vi.fn(() => ({
    player: { getCurrentTime: () => h.playbackTime },
    engine: {
      getCurrentBeatIndex: () => h.currentBeatIndex,
      getBeatAtTime: () => ({ which: h.currentBeatIndex }),
      getPredictedJumps: h.getPredictedJumps,
    },
    autocanonizer: {
      getLiveCursorTimes: () => h.canonizerCursor,
    },
  })),
}));

const initialState = useAppStore.getState();

function makeBeats(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    start: i * 0.5,
    duration: 0.5,
    which: i,
    prev: null,
    next: null,
    overlappingSegments: [],
    neighbors: [],
    allNeighbors: [],
  }));
}

describe("LyricsKaraokeBar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    h.playbackTime = 5.1;
    h.currentBeatIndex = 10;
    h.nextJump = null;
    h.canonizerCursor = null;
    h.getPredictedJumps.mockImplementation(() => (h.nextJump ? [h.nextJump] : []));
    useAppStore.setState(initialState, true);
  });

  afterEach(() => {
    cleanup();
  });

  it("renders word-grouped syllables without flash classes, branch preview, and offset nudges", async () => {
    const lyrics = normalizeSpicyLyrics({
      Body: {
        Type: "Syllable",
        Content: [
          {
            Type: "Vocal",
            Lead: {
              StartTime: 4.0,
              EndTime: 6.0,
              Syllables: [
                { Text: "Hel", IsPartOfWord: true, StartTime: 4.0, EndTime: 4.6 },
                { Text: "lo", IsPartOfWord: false, StartTime: 4.6, EndTime: 5.2 },
                { Text: "world", IsPartOfWord: false, StartTime: 5.2, EndTime: 6.0 },
              ],
            },
          },
          {
            Type: "Vocal",
            Lead: {
              StartTime: 8.0,
              EndTime: 10.0,
              Syllables: [{ Text: "Next", IsPartOfWord: false, StartTime: 8.0, EndTime: 10.0 }],
            },
          },
          {
            Type: "Vocal",
            Lead: {
              StartTime: 14.0,
              EndTime: 16.0,
              Syllables: [
                { Text: "Jumped", IsPartOfWord: false, StartTime: 14.0, EndTime: 15.0 },
                { Text: "lyric", IsPartOfWord: false, StartTime: 15.0, EndTime: 16.0 },
              ],
            },
          },
        ],
      },
    });

    h.nextJump = { fromIndex: 12, toIndex: 28, edgeId: 5 };

    act(() => {
      useAppStore.setState({
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "jukebox",
        multiTrackEnabled: false,
        lyricsKaraokeEnabled: true,
        lyricsStatus: "loaded",
        lyricsData: lyrics,
        lyricsOffsetSec: 0,
        lastTrackId: "track-1",
        branchLookaheadCount: 3,
        metronomeDetectedBeatsPerBar: 4,
        vizData: {
          beats: makeBeats(40),
          beatVisits: [],
          beatColors: [],
          edges: [],
          lastBranchPoint: 0,
          anchorEdgeId: null,
          userAnchorEdgeId: null,
          putBackAnchorEdgeId: null,
        },
      });
    });

    render(<LyricsKaraokeBar />);

    const bar = document.getElementById("lyrics-karaoke-bar");
    expect(bar).not.toBeNull();
    expect(bar?.querySelector(".lyrics-karaoke-active")?.textContent).toBe("Hello world");

    const words = bar?.querySelectorAll(".lyrics-karaoke-active .lyrics-word");
    expect(words).toHaveLength(2);
    expect(words?.[0]?.textContent).toBe("Hello");
    expect(words?.[1]?.textContent).toBe("world");
    expect(bar?.querySelector(".lyrics-syllable.is-active")).toBeNull();
    expect(bar?.querySelector(".lyrics-syllable.is-complete")).toBeNull();

    expect(h.getPredictedJumps).toHaveBeenCalledWith(3);

    const nextEl = bar?.querySelector(".lyrics-karaoke-next");
    expect(nextEl?.classList.contains("is-visible")).toBe(true);
    expect(nextEl?.classList.contains("is-branch-preview")).toBe(true);
    expect(nextEl?.textContent).toContain("Jumped lyric");

    const plusBtn = bar?.querySelectorAll(".lyrics-offset-btn")[1] as HTMLButtonElement;
    await userEvent.click(plusBtn);
    expect(useAppStore.getState().lyricsOffsetSec).toBe(0.1);
  });

  it("tweens finished lines upward out of the bar and cleans up after animationEnd", () => {
    const lyrics = normalizeSpicyLyrics({
      Body: {
        Type: "Line",
        Content: [
          { Type: "Vocal", Text: "First line", StartTime: 4.0, EndTime: 6.0 },
          { Type: "Vocal", Text: "Second line", StartTime: 8.0, EndTime: 10.0 },
        ],
      },
    });

    h.playbackTime = 5.0;

    act(() => {
      useAppStore.setState({
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "jukebox",
        multiTrackEnabled: false,
        lyricsKaraokeEnabled: true,
        lyricsStatus: "loaded",
        lyricsData: lyrics,
        lyricsOffsetSec: 0,
        lastTrackId: "track-1",
      });
    });

    render(<LyricsKaraokeBar />);
    const bar = document.getElementById("lyrics-karaoke-bar")!;
    expect(bar.querySelector(".lyrics-karaoke-active")?.textContent).toBe("First line");
    expect(bar.querySelector(".lyrics-karaoke-exiting")).toBeNull();

    // Advance into an instrumental gap -> "First line" tweens upward out.
    h.playbackTime = 6.8;
    act(() => {
      useAppStore.setState({ lyricsOffsetSec: 0.05 });
    });

    const exiting = bar.querySelector(".lyrics-karaoke-exiting");
    expect(exiting).not.toBeNull();
    expect(exiting?.textContent).toBe("First line");
    expect(bar.querySelector(".lyrics-karaoke-next-line")?.textContent).toBe("Second line");

    fireEvent.animationEnd(exiting!);
    expect(bar.querySelector(".lyrics-karaoke-exiting")).toBeNull();
  });

  it("renders dedicated Blue/Green lanes with in-place previews scaling to full size without crossing rows", () => {
    const lyrics = normalizeSpicyLyrics({
      Body: {
        Type: "Line",
        Content: [
          { Type: "Vocal", Text: "Main voice line", StartTime: 3.0, EndTime: 6.0 },
          { Type: "Vocal", Text: "Canon voice line", StartTime: 11.0, EndTime: 14.0 },
        ],
      },
    });

    // Both voices resting within 2.5s of their upcoming lines -> previews stay in their own rows.
    h.canonizerCursor = { mainSeconds: 1.5, otherSeconds: 9.5, inUnison: false };

    act(() => {
      useAppStore.setState({
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "autocanonizer",
        autocanonizerMixEnabled: false,
        lyricsKaraokeEnabled: true,
        lyricsStatus: "loaded",
        lyricsData: lyrics,
        isRunning: true,
      });
    });

    render(<LyricsKaraokeBar />);
    const bar = document.getElementById("lyrics-karaoke-bar")!;
    expect(bar.classList.contains("is-canonizer-lyrics")).toBe(true);

    const row1Preview = bar.querySelector(".lyrics-karaoke-current .is-lane-preview");
    const row2Preview = bar.querySelector(".is-canon-other-lane .is-lane-preview");
    expect(row1Preview?.textContent).toBe("Main voice line");
    expect(row2Preview?.textContent).toBe("Canon voice line");

    // Advance into active singing -> same DOM nodes transition in-place to .is-lane-active.
    h.canonizerCursor = { mainSeconds: 3.5, otherSeconds: 11.5, inUnison: false };
    act(() => {
      useAppStore.setState({ lyricsOffsetSec: 0.05 });
    });

    const row1Active = bar.querySelector(".lyrics-karaoke-current .is-lane-active.lyrics-voice-main");
    const row2Active = bar.querySelector(".is-canon-other-lane .is-lane-active.lyrics-voice-other");
    expect(row1Active).toBe(row1Preview);
    expect(row2Active).toBe(row2Preview);
    expect(row1Active?.textContent).toBe("Main voice line");
    expect(row2Active?.textContent).toBe("Canon voice line");

    // Unison clears Row 2 via downward exit tween and shows dual Blue+Green dots on Row 1.
    h.canonizerCursor = { mainSeconds: 3.5, otherSeconds: 3.5, inUnison: true };
    act(() => {
      useAppStore.setState({ lyricsOffsetSec: 0.1 });
    });
    expect(bar.querySelectorAll(".lyrics-voice-main .lyrics-voice-dot")).toHaveLength(2);
    expect(bar.querySelector(".lyrics-voice-other")).toBeNull();
    const otherExit = bar.querySelector(".is-canon-other-lane .is-canonizer-other-exit");
    expect(otherExit?.textContent).toBe("Canon voice line");
    fireEvent.animationEnd(otherExit!);
    expect(bar.querySelector(".is-canon-other-lane .is-canonizer-other-exit")).toBeNull();
  });

  it("keeps Blue and Green in separate lanes with independent syllable sweep when offset within the same line", () => {
    const lyrics = normalizeSpicyLyrics({
      Body: {
        Type: "Syllable",
        Content: [
          {
            Type: "Vocal",
            Lead: {
              StartTime: 4.0,
              EndTime: 6.0,
              Syllables: [
                { Text: "Wait", IsPartOfWord: false, StartTime: 4.0, EndTime: 5.0 },
                { Text: "here", IsPartOfWord: false, StartTime: 5.0, EndTime: 6.0 },
              ],
            },
          },
        ],
      },
    });

    h.canonizerCursor = { mainSeconds: 5.2, otherSeconds: 4.5, inUnison: false };

    act(() => {
      useAppStore.setState({
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "autocanonizer",
        autocanonizerMixEnabled: false,
        lyricsKaraokeEnabled: true,
        lyricsStatus: "loaded",
        lyricsData: lyrics,
        isRunning: true,
      });
    });

    render(<LyricsKaraokeBar />);
    const bar = document.getElementById("lyrics-karaoke-bar")!;
    const mainLane = bar.querySelector(".lyrics-karaoke-current .lyrics-voice-main");
    const otherLane = bar.querySelector(".is-canon-other-lane .lyrics-voice-other");
    expect(mainLane).not.toBeNull();
    expect(otherLane).not.toBeNull();
    expect(bar.querySelectorAll(".lyrics-voice-main .lyrics-voice-dot")).toHaveLength(1);

    const mainSyllables = mainLane!.querySelectorAll(".lyrics-syllable");
    const otherSyllables = otherLane!.querySelectorAll(".lyrics-syllable");
    expect((mainSyllables[0] as HTMLElement).style.getPropertyValue("--syllable-progress")).toBe("100%");
    expect((otherSyllables[0] as HTMLElement).style.getPropertyValue("--syllable-progress")).toBe("50%");
  });

  it("renders romanized active syllables and preview lines when romanization is enabled", () => {
    const lyrics = normalizeSpicyLyrics({
      Body: {
        Type: "Syllable",
        HasTransliterations: true,
        Content: [
          {
            Type: "Vocal",
            Lead: {
              StartTime: 4.0,
              EndTime: 6.0,
              Syllables: [
                {
                  Text: "星",
                  TransliteratedText: "Ho",
                  IsPartOfWord: true,
                  TransliteratedIsPartOfWord: true,
                  StartTime: 4.0,
                  EndTime: 4.8,
                },
                {
                  Text: "を",
                  TransliteratedText: "shi",
                  IsPartOfWord: true,
                  TransliteratedIsPartOfWord: false,
                  StartTime: 4.8,
                  EndTime: 5.4,
                },
                {
                  Text: "見る",
                  TransliteratedText: "miru",
                  IsPartOfWord: false,
                  TransliteratedIsPartOfWord: false,
                  StartTime: 5.4,
                  EndTime: 6.0,
                },
              ],
            },
          },
          {
            Type: "Vocal",
            Lead: {
              StartTime: 7.0,
              EndTime: 9.0,
              TransliteratedText: "Yoru ni",
              Syllables: [
                {
                  Text: "夜に",
                  IsPartOfWord: false,
                  StartTime: 7.0,
                  EndTime: 9.0,
                },
              ],
            },
          },
        ],
      },
    });

    h.playbackTime = 5.5;
    act(() => {
      useAppStore.setState({
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "jukebox",
        multiTrackEnabled: false,
        lyricsKaraokeEnabled: true,
        lyricsRomanizationEnabled: true,
        lyricsStatus: "loaded",
        lyricsData: lyrics,
        lyricsOffsetSec: 0,
      });
    });

    render(<LyricsKaraokeBar />);
    const bar = document.getElementById("lyrics-karaoke-bar")!;
    expect(bar.querySelector(".lyrics-karaoke-active")?.textContent).toBe("Hoshi miru");
    expect(bar.querySelectorAll(".lyrics-karaoke-active .lyrics-word")).toHaveLength(2);
    expect(bar.querySelector(".lyrics-karaoke-next-line")?.textContent).toBe("Yoru ni");
  });

  it("renders concurrent background vocals with independent syllable progress in the karaoke bar", () => {
    const lyrics = normalizeSpicyLyrics({
      Body: {
        Type: "Syllable",
        Content: [
          {
            Type: "Vocal",
            Lead: {
              StartTime: 4.0,
              EndTime: 6.5,
              Syllables: [
                { Text: "I", IsPartOfWord: false, StartTime: 4.0, EndTime: 4.5 },
                { Text: "banged", IsPartOfWord: false, StartTime: 4.5, EndTime: 5.5 },
                { Text: "drums", IsPartOfWord: false, StartTime: 5.5, EndTime: 6.5 },
              ],
            },
            Background: [
              {
                StartTime: 4.0,
                EndTime: 6.5,
                Syllables: [
                  { Text: "威", IsPartOfWord: true, StartTime: 4.0, EndTime: 5.0 },
                  { Text: "武", IsPartOfWord: false, StartTime: 5.0, EndTime: 6.5 },
                ],
              },
            ],
          },
        ],
      },
    });

    h.playbackTime = 4.5;
    act(() => {
      useAppStore.setState({
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "jukebox",
        multiTrackEnabled: false,
        lyricsKaraokeEnabled: true,
        lyricsStatus: "loaded",
        lyricsData: lyrics,
        lyricsOffsetSec: 0,
      });
    });

    render(<LyricsKaraokeBar />);
    const bar = document.getElementById("lyrics-karaoke-bar")!;
    expect(bar.querySelector(".lyrics-karaoke-active")?.textContent).toBe("I banged drums");
    const bgEl = bar.querySelector(".lyrics-karaoke-bg-phrase");
    expect(bgEl?.textContent).toBe("威武");
    expect(bgEl?.classList.contains("is-bg-active")).toBe(true);
    const bgSyllables = bgEl?.querySelectorAll(".lyrics-syllable");
    expect(bgSyllables).toHaveLength(2);
    expect((bgSyllables?.[0] as HTMLElement).style.getPropertyValue("--syllable-progress")).toBe("50%");
  });

  it("hides outside supported modes", () => {
    act(() => {
      useAppStore.setState({
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "wubmachine",
        lyricsKaraokeEnabled: true,
      });
    });
    render(<LyricsKaraokeBar />);
    expect(document.getElementById("lyrics-karaoke-bar")).toBeNull();
  });

  it("renders a 3rd Gold lyric row with preview, active, and exit transitions in 3-Voice mode", () => {
    const lyrics = normalizeSpicyLyrics({
      Body: {
        Type: "Line",
        Content: [
          { Type: "Vocal", Text: "Main voice line", StartTime: 3.0, EndTime: 6.0 },
          { Type: "Vocal", Text: "Green voice line", StartTime: 11.0, EndTime: 14.0 },
          { Type: "Vocal", Text: "Gold voice line", StartTime: 19.0, EndTime: 22.0 },
        ],
      },
    });

    h.canonizerCursor = {
      mainSeconds: 3.5,
      otherSeconds: 11.5,
      goldSeconds: 17.5,
      inUnison: false,
    };

    act(() => {
      useAppStore.setState({
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "autocanonizer",
        autocanonizerMixEnabled: false,
        autocanonizerTrioMode: true,
        lyricsKaraokeEnabled: true,
        lyricsStatus: "loaded",
        lyricsData: lyrics,
        isRunning: true,
      });
    });

    render(<LyricsKaraokeBar />);
    const bar = document.getElementById("lyrics-karaoke-bar")!;
    expect(bar.classList.contains("is-trio-lyrics")).toBe(true);
    const goldPreview = bar.querySelector(".is-canon-gold-lane .is-lane-preview");
    expect(goldPreview?.textContent).toBe("Gold voice line");

    h.canonizerCursor = {
      mainSeconds: 3.5,
      otherSeconds: 11.5,
      goldSeconds: 19.5,
      inUnison: false,
    };
    act(() => {
      useAppStore.setState({ lyricsOffsetSec: 0.05 });
    });
    const goldActive = bar.querySelector(".is-canon-gold-lane .is-lane-active.lyrics-voice-gold");
    expect(goldActive).toBe(goldPreview);
    expect(goldActive?.textContent).toBe("Gold voice line");

    // Muting Gold clears Row 3 with a downward exit tween.
    h.canonizerCursor = {
      mainSeconds: 3.5,
      otherSeconds: 11.5,
      goldSeconds: null,
      inUnison: false,
    };
    act(() => {
      useAppStore.setState({ lyricsOffsetSec: 0.1 });
    });
    const goldExit = bar.querySelector(".is-canon-gold-lane .is-canonizer-gold-exit");
    expect(goldExit?.textContent).toBe("Gold voice line");
    fireEvent.animationEnd(goldExit!);
    expect(bar.querySelector(".is-canon-gold-lane .is-canonizer-gold-exit")).toBeNull();

    // Toggling off 3-Voice hides the 3rd lane.
    act(() => {
      useAppStore.setState({ autocanonizerTrioMode: false });
    });
    expect(bar.classList.contains("is-trio-lyrics")).toBe(false);
    expect(bar.querySelector(".is-canon-gold-lane")).toBeNull();
  });

  it("renders a 4th Pink lyric row with preview, active, and exit transitions in 4-Voice mode", () => {
    const lyrics = normalizeSpicyLyrics({
      Body: {
        Type: "Line",
        Content: [
          { Type: "Vocal", Text: "Main voice line", StartTime: 3.0, EndTime: 6.0 },
          { Type: "Vocal", Text: "Green voice line", StartTime: 11.0, EndTime: 14.0 },
          { Type: "Vocal", Text: "Gold voice line", StartTime: 19.0, EndTime: 22.0 },
          { Type: "Vocal", Text: "Pink voice line", StartTime: 27.0, EndTime: 30.0 },
        ],
      },
    });

    h.canonizerCursor = {
      mainSeconds: 3.5,
      otherSeconds: 11.5,
      goldSeconds: 19.5,
      pinkSeconds: 25.5,
      inUnison: false,
    };

    act(() => {
      useAppStore.setState({
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "autocanonizer",
        autocanonizerMixEnabled: false,
        autocanonizerSingleVoiceCount: 4,
        lyricsKaraokeEnabled: true,
        lyricsStatus: "loaded",
        lyricsData: lyrics,
        isRunning: true,
      });
    });

    render(<LyricsKaraokeBar />);
    const bar = document.getElementById("lyrics-karaoke-bar")!;
    expect(bar.classList.contains("is-quad-lyrics")).toBe(true);
    const pinkPreview = bar.querySelector(".is-canon-pink-lane .is-lane-preview");
    expect(pinkPreview?.textContent).toBe("Pink voice line");

    h.canonizerCursor = {
      mainSeconds: 3.5,
      otherSeconds: 11.5,
      goldSeconds: 19.5,
      pinkSeconds: 27.5,
      inUnison: false,
    };
    act(() => {
      useAppStore.setState({ lyricsOffsetSec: 0.05 });
    });
    const pinkActive = bar.querySelector(".is-canon-pink-lane .is-lane-active.lyrics-voice-pink");
    expect(pinkActive).toBe(pinkPreview);
    expect(pinkActive?.textContent).toBe("Pink voice line");

    h.canonizerCursor = {
      mainSeconds: 3.5,
      otherSeconds: 11.5,
      goldSeconds: 19.5,
      pinkSeconds: null,
      inUnison: false,
    };
    act(() => {
      useAppStore.setState({ lyricsOffsetSec: 0.1 });
    });
    const pinkExit = bar.querySelector(".is-canon-pink-lane .is-canonizer-pink-exit");
    expect(pinkExit?.textContent).toBe("Pink voice line");
    fireEvent.animationEnd(pinkExit!);
    expect(bar.querySelector(".is-canon-pink-lane .is-canonizer-pink-exit")).toBeNull();
  });

  it("renders 4-left / 4-right columns for 5-8 voices with preview, active, and exit transitions", () => {
    const lyrics = normalizeSpicyLyrics({
      Body: {
        Type: "Line",
        Content: [
          { Type: "Vocal", Text: "Main voice line", StartTime: 3.0, EndTime: 6.0 },
          { Type: "Vocal", Text: "Green voice line", StartTime: 11.0, EndTime: 14.0 },
          { Type: "Vocal", Text: "Gold voice line", StartTime: 19.0, EndTime: 22.0 },
          { Type: "Vocal", Text: "Pink voice line", StartTime: 27.0, EndTime: 30.0 },
          { Type: "Vocal", Text: "Violet voice line", StartTime: 35.0, EndTime: 38.0 },
          { Type: "Vocal", Text: "Red voice line", StartTime: 43.0, EndTime: 46.0 },
          { Type: "Vocal", Text: "Lime voice line", StartTime: 51.0, EndTime: 54.0 },
          { Type: "Vocal", Text: "Aqua voice line", StartTime: 59.0, EndTime: 62.0 },
        ],
      },
    });

    h.canonizerCursor = {
      mainSeconds: 3.5,
      otherSeconds: 11.5,
      goldSeconds: 19.5,
      pinkSeconds: 27.5,
      violetSeconds: 33.5,
      redSeconds: 43.5,
      limeSeconds: 51.5,
      aquaSeconds: 57.5,
      inUnison: false,
    };

    act(() => {
      useAppStore.setState({
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "autocanonizer",
        autocanonizerMixEnabled: false,
        autocanonizerSingleVoiceCount: 8,
        lyricsKaraokeEnabled: true,
        lyricsStatus: "loaded",
        lyricsData: lyrics,
        isRunning: true,
      });
    });

    render(<LyricsKaraokeBar />);
    const bar = document.getElementById("lyrics-karaoke-bar")!;
    expect(bar.classList.contains("is-octuple-lyrics")).toBe(true);
    const leftCol = bar.querySelector(".lyrics-karaoke-col.is-left");
    const rightCol = bar.querySelector(".lyrics-karaoke-col.is-right");
    expect(leftCol).not.toBeNull();
    expect(rightCol).not.toBeNull();
    expect(leftCol?.querySelector(".lyrics-karaoke-current .lyrics-voice-main")).not.toBeNull();
    expect(leftCol?.querySelector(".is-canon-other-lane .lyrics-voice-other")).not.toBeNull();
    expect(leftCol?.querySelector(".is-canon-gold-lane .lyrics-voice-gold")).not.toBeNull();
    expect(leftCol?.querySelector(".is-canon-pink-lane .lyrics-voice-pink")).not.toBeNull();

    const violetPreview = rightCol?.querySelector(".is-canon-violet-lane .is-lane-preview");
    const aquaPreview = rightCol?.querySelector(".is-canon-aqua-lane .is-lane-preview");
    expect(violetPreview?.textContent).toBe("Violet voice line");
    expect(aquaPreview?.textContent).toBe("Aqua voice line");
    expect(rightCol?.querySelector(".is-canon-red-lane .lyrics-voice-red")?.textContent).toBe("Red voice line");
    expect(rightCol?.querySelector(".is-canon-lime-lane .lyrics-voice-lime")?.textContent).toBe("Lime voice line");

    h.canonizerCursor = {
      mainSeconds: 3.5,
      otherSeconds: 11.5,
      goldSeconds: 19.5,
      pinkSeconds: 27.5,
      violetSeconds: 35.5,
      redSeconds: 43.5,
      limeSeconds: 51.5,
      aquaSeconds: 59.5,
      inUnison: false,
    };
    act(() => {
      useAppStore.setState({ lyricsOffsetSec: 0.05 });
    });
    const violetActive = rightCol?.querySelector(".is-canon-violet-lane .is-lane-active.lyrics-voice-violet");
    const aquaActive = rightCol?.querySelector(".is-canon-aqua-lane .is-lane-active.lyrics-voice-aqua");
    expect(violetActive).toBe(violetPreview);
    expect(aquaActive).toBe(aquaPreview);

    // Muting Aqua triggers its downward exit tween.
    h.canonizerCursor = {
      ...h.canonizerCursor,
      aquaSeconds: null,
    };
    act(() => {
      useAppStore.setState({ lyricsOffsetSec: 0.1 });
    });
    const aquaExit = rightCol?.querySelector(".is-canon-aqua-lane .is-canonizer-aqua-exit");
    expect(aquaExit?.textContent).toBe("Aqua voice line");
    fireEvent.animationEnd(aquaExit!);
    expect(rightCol?.querySelector(".is-canon-aqua-lane .is-canonizer-aqua-exit")).toBeNull();

    // Switching to 5 voices keeps 4-left + Violet-only on right.
    act(() => {
      useAppStore.setState({ autocanonizerSingleVoiceCount: 5 });
    });
    expect(bar.querySelector(".lyrics-karaoke-col.is-right .is-canon-violet-lane")).not.toBeNull();
    expect(bar.querySelector(".is-canon-red-lane")).toBeNull();
    expect(bar.querySelector(".is-canon-lime-lane")).toBeNull();
    expect(bar.querySelector(".is-canon-aqua-lane")).toBeNull();
  });
});
