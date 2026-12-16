import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { normalizeSpicyLyrics } from "@forever-jukebox/shared/lyrics";
import { useAppStore } from "../../store";
import { LyricsPanel } from "./LyricsPanel";

const h = vi.hoisted(() => ({
  seek: vi.fn(),
  syncToPlaybackPosition: vi.fn(),
  update: vi.fn(),
  playbackTime: 2.5,
  currentBeatIndex: 4,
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
  findBeatIndexByTime: vi.fn(() => 6),
  startAutocanonizerPlayback: vi.fn(),
}));

vi.mock("../../runtime", () => ({
  getAppContext: vi.fn(() => ({
    player: {
      getCurrentTime: () => h.playbackTime,
      seek: h.seek,
    },
    engine: {
      getCurrentBeatIndex: () => h.currentBeatIndex,
      getBeatAtTime: () => ({ which: h.currentBeatIndex }),
      getPredictedJumps: () => [],
      syncToPlaybackPosition: h.syncToPlaybackPosition,
    },
    autocanonizer: {
      getLiveCursorTimes: () => h.canonizerCursor,
      findBeatIndexByTime: h.findBeatIndexByTime,
    },
    jukebox: {
      update: h.update,
    },
  })),
}));

vi.mock("../../playback", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../playback")>()),
  syncPredictedJumps: vi.fn(),
  startAutocanonizerPlayback: h.startAutocanonizerPlayback,
}));

const initialState = useAppStore.getState();

describe("LyricsPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    h.playbackTime = 2.5;
    h.currentBeatIndex = 4;
    h.canonizerCursor = null;
    useAppStore.setState(initialState, true);
  });

  afterEach(() => {
    cleanup();
  });

  it("renders scrollable lyrics, collapses via edge tab, adjusts offset, and seeks on line click", async () => {
    const lyrics = normalizeSpicyLyrics({
      Body: {
        Type: "Line",
        SongWriters: ["Writer One"],
        Content: [
          { Type: "Vocal", Text: "First verse line", StartTime: 2.0, EndTime: 5.0 },
          { Type: "Vocal", Text: "Second verse line", StartTime: 8.0, EndTime: 11.0 },
        ],
      },
    });

    act(() => {
      useAppStore.setState({
        activeTabId: "play",
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "jukebox",
        multiTrackEnabled: false,
        audioLoaded: true,
        analysisLoaded: true,
        lyricsPanelOpen: true,
        lyricsStatus: "loaded",
        lyricsData: lyrics,
        lyricsOffsetSec: 0,
        lastTrackId: "track-1",
        trackTitle: "Suzie",
        trackArtist: "Hourhand",
      });
    });

    render(<LyricsPanel />);

    const panel = document.getElementById("lyrics-side-panel");
    expect(panel).not.toBeNull();
    expect(panel?.textContent).toContain("First verse line");
    expect(panel?.textContent).toContain("Second verse line");
    expect(panel?.textContent).toContain("Writer One");

    const lines = panel?.querySelectorAll(".lyrics-panel-line") ?? [];
    expect(lines[0]?.classList.contains("is-active")).toBe(true);

    // Click second line -> seeks audio and syncs engine.
    await userEvent.click(lines[1] as HTMLButtonElement);
    expect(h.seek).toHaveBeenCalledWith(8.0);
    expect(h.syncToPlaybackPosition).toHaveBeenCalled();

    // Collapse & expand via edge tab.
    const collapseTab = document.getElementById("lyrics-panel-collapse-tab")!;
    await userEvent.click(collapseTab);
    expect(panel?.classList.contains("is-collapsed")).toBe(true);
    await userEvent.click(collapseTab);
    expect(panel?.classList.contains("is-collapsed")).toBe(false);

    // Close button hides the panel in store.
    await userEvent.click(document.getElementById("lyrics-panel-close")!);
    expect(useAppStore.getState().lyricsPanelOpen).toBe(false);
  });

  it("opens manual lyrics modal from header button and not_found state and displays manual badge", async () => {
    const lyrics = normalizeSpicyLyrics({
      Body: {
        Type: "Line",
        Content: [{ Type: "Vocal", Text: "Line", StartTime: 1.0, EndTime: 2.0 }],
      },
    });

    act(() => {
      useAppStore.setState({
        activeTabId: "play",
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "jukebox",
        multiTrackEnabled: false,
        audioLoaded: true,
        analysisLoaded: true,
        lyricsPanelOpen: true,
        lyricsStatus: "loaded",
        lyricsData: lyrics,
        lyricsManualOverride: true,
      });
    });

    render(<LyricsPanel />);
    const panel = document.getElementById("lyrics-side-panel")!;
    expect(panel.querySelector(".lyrics-manual-badge")).not.toBeNull();

    await userEvent.click(document.getElementById("lyrics-panel-manual")!);
    expect(useAppStore.getState().lyricsManualModalOpen).toBe(true);

    act(() => {
      useAppStore.setState({
        lyricsManualModalOpen: false,
        lyricsStatus: "not_found",
        lyricsData: null,
        lyricsManualOverride: false,
      });
    });

    await userEvent.click(document.getElementById("lyrics-panel-empty-manual")!);
    expect(useAppStore.getState().lyricsManualModalOpen).toBe(true);
  });

  it("color-codes Main (Blue), Canon (Green), and unison lines in autocanonizer mode and seeks via startAutocanonizerPlayback", async () => {
    const lyrics = normalizeSpicyLyrics({
      Body: {
        Type: "Line",
        Content: [
          { Type: "Vocal", Text: "Line A", StartTime: 2.0, EndTime: 5.0 },
          { Type: "Vocal", Text: "Line B", StartTime: 8.0, EndTime: 11.0 },
        ],
      },
    });

    h.canonizerCursor = { mainSeconds: 3.0, otherSeconds: 9.0, inUnison: false };

    act(() => {
      useAppStore.setState({
        activeTabId: "play",
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "autocanonizer",
        autocanonizerMixEnabled: false,
        audioLoaded: true,
        analysisLoaded: true,
        lyricsPanelOpen: true,
        lyricsStatus: "loaded",
        lyricsData: lyrics,
        lyricsOffsetSec: 0,
        isRunning: true,
      });
    });

    render(<LyricsPanel />);
    const panel = document.getElementById("lyrics-side-panel")!;
    expect(panel.querySelector(".lyrics-panel-legend")).not.toBeNull();

    let lines = panel.querySelectorAll(".lyrics-panel-line");
    expect(lines[0]?.classList.contains("is-canon-main")).toBe(true);
    expect(lines[1]?.classList.contains("is-canon-other")).toBe(true);

    // Clicking Line B seeks Autocanonizer via findBeatIndexByTime + startAutocanonizerPlayback.
    await userEvent.click(lines[1] as HTMLButtonElement);
    expect(h.findBeatIndexByTime).toHaveBeenCalledWith(8.0);
    expect(h.startAutocanonizerPlayback).toHaveBeenCalledWith(
      expect.anything(),
      6,
      { resetSession: false },
    );

    // Unison marks the shared line with .is-canon-both.
    h.canonizerCursor = { mainSeconds: 3.0, otherSeconds: 3.0, inUnison: true };
    act(() => {
      useAppStore.setState({ lyricsOffsetSec: 0.05 });
    });
    lines = panel.querySelectorAll(".lyrics-panel-line");
    expect(lines[0]?.classList.contains("is-canon-both")).toBe(true);
  });

  it("toggles romanized lyrics on transliterated tracks and disables when unavailable", async () => {
    const japaneseLyrics = normalizeSpicyLyrics({
      Body: {
        Type: "Syllable",
        HasTransliterations: true,
        Content: [
          {
            Type: "Vocal",
            Lead: {
              StartTime: 2.0,
              EndTime: 4.0,
              Syllables: [
                {
                  Text: "星",
                  TransliteratedText: "Ho",
                  IsPartOfWord: true,
                  TransliteratedIsPartOfWord: true,
                  StartTime: 2.0,
                  EndTime: 2.6,
                },
                {
                  Text: "を",
                  TransliteratedText: "shi",
                  IsPartOfWord: true,
                  TransliteratedIsPartOfWord: false,
                  StartTime: 2.6,
                  EndTime: 3.2,
                },
                {
                  Text: "見る",
                  TransliteratedText: "miru",
                  IsPartOfWord: false,
                  TransliteratedIsPartOfWord: false,
                  StartTime: 3.2,
                  EndTime: 4.0,
                },
              ],
            },
          },
          {
            Type: "Vocal",
            Lead: {
              StartTime: 6.0,
              EndTime: 8.0,
              Syllables: [
                {
                  Text: "夜",
                  TransliteratedText: "Yoru",
                  IsPartOfWord: false,
                  TransliteratedIsPartOfWord: false,
                  StartTime: 6.0,
                  EndTime: 8.0,
                },
              ],
            },
          },
        ],
      },
    });

    act(() => {
      useAppStore.setState({
        activeTabId: "play",
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "jukebox",
        multiTrackEnabled: false,
        audioLoaded: true,
        analysisLoaded: true,
        lyricsPanelOpen: true,
        lyricsRomanizationEnabled: false,
        lyricsStatus: "loaded",
        lyricsData: japaneseLyrics,
        lyricsOffsetSec: 0,
      });
    });

    render(<LyricsPanel />);
    const toggle = document.getElementById(
      "lyrics-romanization-toggle",
    ) as HTMLButtonElement;
    expect(toggle).not.toBeNull();
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");

    const panel = document.getElementById("lyrics-side-panel")!;
    expect(panel.textContent).toContain("星を見る");
    expect(panel.textContent).toContain("夜");

    await userEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(useAppStore.getState().lyricsRomanizationEnabled).toBe(true);
    expect(localStorage.getItem("fj-lyrics-romanization-enabled")).toBe("1");
    expect(panel.textContent).toContain("Hoshi miru");
    expect(panel.textContent).toContain("Yoru");
    expect(panel.querySelectorAll(".lyrics-panel-line.is-active .lyrics-word")).toHaveLength(2);

    // Track without transliterations disables the toggle gracefully without erasing preference.
    const plainLyrics = normalizeSpicyLyrics({
      Body: {
        Type: "Line",
        Content: [{ Type: "Vocal", Text: "English only", StartTime: 2.0, EndTime: 4.0 }],
      },
    });
    act(() => {
      useAppStore.setState({ lyricsData: plainLyrics });
    });
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(panel.textContent).toContain("English only");
    expect(useAppStore.getState().lyricsRomanizationEnabled).toBe(true);
  });

  it("renders concurrent background vocals with independent syllable sweep in the side panel", () => {
    const lyrics = normalizeSpicyLyrics({
      Body: {
        Type: "Syllable",
        Content: [
          {
            Type: "Vocal",
            Lead: {
              StartTime: 2.0,
              EndTime: 4.5,
              Syllables: [
                { Text: "I", IsPartOfWord: false, StartTime: 2.0, EndTime: 2.2 },
                { Text: "banged", IsPartOfWord: false, StartTime: 2.2, EndTime: 2.6 },
                { Text: "the", IsPartOfWord: false, StartTime: 2.6, EndTime: 2.8 },
                { Text: "drums", IsPartOfWord: false, StartTime: 2.8, EndTime: 4.5 },
              ],
            },
            Background: [
              {
                StartTime: 2.0,
                EndTime: 4.5,
                Syllables: [
                  { Text: "威", IsPartOfWord: true, StartTime: 2.0, EndTime: 3.0 },
                  { Text: "武", IsPartOfWord: false, StartTime: 3.0, EndTime: 4.5 },
                ],
              },
            ],
          },
        ],
      },
    });

    h.playbackTime = 2.5;
    act(() => {
      useAppStore.setState({
        activeTabId: "play",
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "jukebox",
        multiTrackEnabled: false,
        audioLoaded: true,
        analysisLoaded: true,
        lyricsPanelOpen: true,
        lyricsStatus: "loaded",
        lyricsData: lyrics,
        lyricsOffsetSec: 0,
      });
    });

    render(<LyricsPanel />);
    const panel = document.getElementById("lyrics-side-panel")!;
    const leadEl = panel.querySelector(".lyrics-panel-line.is-active .lyrics-panel-lead");
    const bgEl = panel.querySelector(".lyrics-panel-line.is-active .lyrics-panel-bg");
    expect(leadEl?.textContent).toBe("I banged the drums");
    expect(bgEl?.textContent).toBe("威武");
    expect(bgEl?.classList.contains("is-bg-active")).toBe(true);
    const bgSyllables = bgEl?.querySelectorAll(".lyrics-syllable");
    expect(bgSyllables).toHaveLength(2);
    expect((bgSyllables?.[0] as HTMLElement).style.getPropertyValue("--syllable-progress")).toBe("50%");
  });

  it("shows Canon 2 legend and highlights Gold and all-voice lines in 3-Voice mode", () => {
    const lyrics = normalizeSpicyLyrics({
      Body: {
        Type: "Line",
        Content: [
          { Type: "Vocal", Text: "Line A", StartTime: 2.0, EndTime: 5.0 },
          { Type: "Vocal", Text: "Line B", StartTime: 8.0, EndTime: 11.0 },
          { Type: "Vocal", Text: "Line C", StartTime: 14.0, EndTime: 17.0 },
        ],
      },
    });

    h.canonizerCursor = {
      mainSeconds: 3.0,
      otherSeconds: 9.0,
      goldSeconds: 15.0,
      inUnison: false,
    };

    act(() => {
      useAppStore.setState({
        activeTabId: "play",
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "autocanonizer",
        autocanonizerMixEnabled: false,
        autocanonizerTrioMode: true,
        audioLoaded: true,
        analysisLoaded: true,
        lyricsPanelOpen: true,
        lyricsStatus: "loaded",
        lyricsData: lyrics,
        lyricsOffsetSec: 0,
        isRunning: true,
      });
    });

    render(<LyricsPanel />);
    const panel = document.getElementById("lyrics-side-panel")!;
    expect(panel.querySelectorAll(".lyrics-legend-item")).toHaveLength(3);
    expect(panel.querySelector(".lyrics-legend-item .lyrics-voice-dot.is-gold")).not.toBeNull();

    let lines = panel.querySelectorAll(".lyrics-panel-line");
    expect(lines[0]?.classList.contains("is-canon-main")).toBe(true);
    expect(lines[1]?.classList.contains("is-canon-other")).toBe(true);
    expect(lines[2]?.classList.contains("is-canon-gold")).toBe(true);

    // All three voices overlapping on Line A marks it .is-canon-all with all 3 dots.
    h.canonizerCursor = {
      mainSeconds: 3.0,
      otherSeconds: 3.5,
      goldSeconds: 4.0,
      inUnison: false,
    };
    act(() => {
      useAppStore.setState({ lyricsOffsetSec: 0.05 });
    });
    lines = panel.querySelectorAll(".lyrics-panel-line");
    expect(lines[0]?.classList.contains("is-canon-all")).toBe(true);
    expect(lines[0]?.querySelectorAll(".lyrics-voice-dot")).toHaveLength(3);
  });

  it("shows Canon 3 legend and highlights Pink and 4-voice overlaps in 4-Voice mode", () => {
    const lyrics = normalizeSpicyLyrics({
      Body: {
        Type: "Line",
        Content: [
          { Type: "Vocal", Text: "Line A", StartTime: 2.0, EndTime: 5.0 },
          { Type: "Vocal", Text: "Line B", StartTime: 8.0, EndTime: 11.0 },
          { Type: "Vocal", Text: "Line C", StartTime: 14.0, EndTime: 17.0 },
          { Type: "Vocal", Text: "Line D", StartTime: 20.0, EndTime: 23.0 },
        ],
      },
    });

    h.canonizerCursor = {
      mainSeconds: 3.0,
      otherSeconds: 9.0,
      goldSeconds: 15.0,
      pinkSeconds: 21.0,
      inUnison: false,
    };

    act(() => {
      useAppStore.setState({
        activeTabId: "play",
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "autocanonizer",
        autocanonizerMixEnabled: false,
        autocanonizerSingleVoiceCount: 4,
        audioLoaded: true,
        analysisLoaded: true,
        lyricsPanelOpen: true,
        lyricsStatus: "loaded",
        lyricsData: lyrics,
        lyricsOffsetSec: 0,
        isRunning: true,
      });
    });

    render(<LyricsPanel />);
    const panel = document.getElementById("lyrics-side-panel")!;
    expect(panel.querySelectorAll(".lyrics-legend-item")).toHaveLength(4);
    expect(panel.querySelector(".lyrics-legend-item .lyrics-voice-dot.is-pink")).not.toBeNull();

    let lines = panel.querySelectorAll(".lyrics-panel-line");
    expect(lines[0]?.classList.contains("is-canon-main")).toBe(true);
    expect(lines[1]?.classList.contains("is-canon-other")).toBe(true);
    expect(lines[2]?.classList.contains("is-canon-gold")).toBe(true);
    expect(lines[3]?.classList.contains("is-canon-pink")).toBe(true);

    h.canonizerCursor = {
      mainSeconds: 3.0,
      otherSeconds: 3.4,
      goldSeconds: 3.8,
      pinkSeconds: 4.2,
      inUnison: false,
    };
    act(() => {
      useAppStore.setState({ lyricsOffsetSec: 0.05 });
    });
    lines = panel.querySelectorAll(".lyrics-panel-line");
    expect(lines[0]?.classList.contains("is-canon-all")).toBe(true);
    expect(lines[0]?.querySelectorAll(".lyrics-voice-dot")).toHaveLength(4);
  });

  it("shows Canon 4-7 legend items and highlights voices 5-8, pairs, and 8-voice overlaps in 8-Voice mode", () => {
    const lyrics = normalizeSpicyLyrics({
      Body: {
        Type: "Line",
        Content: [
          { Type: "Vocal", Text: "Line 1", StartTime: 2.0, EndTime: 5.0 },
          { Type: "Vocal", Text: "Line 2", StartTime: 8.0, EndTime: 11.0 },
          { Type: "Vocal", Text: "Line 3", StartTime: 14.0, EndTime: 17.0 },
          { Type: "Vocal", Text: "Line 4", StartTime: 20.0, EndTime: 23.0 },
          { Type: "Vocal", Text: "Line 5", StartTime: 26.0, EndTime: 29.0 },
          { Type: "Vocal", Text: "Line 6", StartTime: 32.0, EndTime: 35.0 },
          { Type: "Vocal", Text: "Line 7", StartTime: 38.0, EndTime: 41.0 },
          { Type: "Vocal", Text: "Line 8", StartTime: 44.0, EndTime: 47.0 },
        ],
      },
    });

    h.canonizerCursor = {
      mainSeconds: 3.0,
      otherSeconds: 9.0,
      goldSeconds: 15.0,
      pinkSeconds: 21.0,
      violetSeconds: 27.0,
      redSeconds: 33.0,
      limeSeconds: 39.0,
      aquaSeconds: 45.0,
      inUnison: false,
    };

    act(() => {
      useAppStore.setState({
        activeTabId: "play",
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "autocanonizer",
        autocanonizerMixEnabled: false,
        autocanonizerSingleVoiceCount: 8,
        audioLoaded: true,
        analysisLoaded: true,
        lyricsPanelOpen: true,
        lyricsStatus: "loaded",
        lyricsData: lyrics,
        lyricsOffsetSec: 0,
        isRunning: true,
      });
    });

    render(<LyricsPanel />);
    const panel = document.getElementById("lyrics-side-panel")!;
    expect(panel.querySelectorAll(".lyrics-legend-item")).toHaveLength(8);
    expect(panel.querySelector(".lyrics-legend-item .lyrics-voice-dot.is-violet")).not.toBeNull();
    expect(panel.querySelector(".lyrics-legend-item .lyrics-voice-dot.is-red")).not.toBeNull();
    expect(panel.querySelector(".lyrics-legend-item .lyrics-voice-dot.is-lime")).not.toBeNull();
    expect(panel.querySelector(".lyrics-legend-item .lyrics-voice-dot.is-aqua")).not.toBeNull();

    let lines = panel.querySelectorAll(".lyrics-panel-line");
    expect(lines[4]?.classList.contains("is-canon-violet")).toBe(true);
    expect(lines[5]?.classList.contains("is-canon-red")).toBe(true);
    expect(lines[6]?.classList.contains("is-canon-lime")).toBe(true);
    expect(lines[7]?.classList.contains("is-canon-aqua")).toBe(true);

    // 2-voice pair involving voices 5-8 uses .is-canon-multi.
    h.canonizerCursor = {
      mainSeconds: 3.0,
      otherSeconds: 9.0,
      goldSeconds: 15.0,
      pinkSeconds: 21.0,
      violetSeconds: 3.2,
      redSeconds: 33.0,
      limeSeconds: 39.0,
      aquaSeconds: 45.0,
      inUnison: false,
    };
    act(() => {
      useAppStore.setState({ lyricsOffsetSec: 0.05 });
    });
    lines = panel.querySelectorAll(".lyrics-panel-line");
    expect(lines[0]?.classList.contains("is-canon-multi")).toBe(true);
    expect(lines[0]?.querySelectorAll(".lyrics-voice-dot")).toHaveLength(2);

    // All 8 voices overlapping on Line 1 shows 8 dots + .is-canon-all.
    h.canonizerCursor = {
      mainSeconds: 3.0,
      otherSeconds: 3.1,
      goldSeconds: 3.2,
      pinkSeconds: 3.3,
      violetSeconds: 3.4,
      redSeconds: 3.5,
      limeSeconds: 3.6,
      aquaSeconds: 3.7,
      inUnison: false,
    };
    act(() => {
      useAppStore.setState({ lyricsOffsetSec: 0.1 });
    });
    lines = panel.querySelectorAll(".lyrics-panel-line");
    expect(lines[0]?.classList.contains("is-canon-all")).toBe(true);
    expect(lines[0]?.querySelectorAll(".lyrics-voice-dot")).toHaveLength(8);
  });

  it("renders Spicy Lyrics source attribution dynamically per source in the panel footer", () => {
    const communityLyrics = normalizeSpicyLyrics({
      Body: {
        Type: "Line",
        source: "spicy_lyrics",
        SongWriters: ["Writer One"],
        UploadAttribution: {
          Uploader: {
            id: "1",
            username: "spikerko",
            url: "https://spicylyrics.org/uid/1",
          },
          Maker: {
            id: "2",
            username: "gc",
            url: "https://spicylyrics.org/uid/2",
          },
        },
        Content: [{ Type: "Vocal", Text: "Line", StartTime: 2.0, EndTime: 4.0 }],
      },
    });

    act(() => {
      useAppStore.setState({
        activeTabId: "play",
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "jukebox",
        multiTrackEnabled: false,
        audioLoaded: true,
        analysisLoaded: true,
        lyricsPanelOpen: true,
        lyricsStatus: "loaded",
        lyricsData: communityLyrics,
      });
    });

    render(<LyricsPanel />);
    const footer = document.querySelector(".lyrics-panel-footer");
    expect(footer).not.toBeNull();
    expect(footer?.textContent).toContain("Writer One");
    expect(footer?.textContent).toContain("Spicy Lyrics");
    expect(footer?.textContent).toContain("Uploaded by");
    expect(footer?.textContent).toContain("Made by");

    const links = Array.from(footer?.querySelectorAll("a") ?? []);
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Spicy Lyrics", "https://spicylyrics.org"],
      ["spikerko", "https://spicylyrics.org/uid/1"],
      ["gc", "https://spicylyrics.org/uid/2"],
    ]);

    // Community sync without separate Maker omits "Made by".
    const uploaderOnly = normalizeSpicyLyrics({
      Body: {
        Type: "Line",
        source: "spicy_lyrics",
        UploadAttribution: {
          Uploader: {
            username: "spikerko",
            url: "https://spicylyrics.org/uid/1",
          },
        },
        Content: [{ Type: "Vocal", Text: "Line", StartTime: 2.0, EndTime: 4.0 }],
      },
    });
    act(() => {
      useAppStore.setState({ lyricsData: uploaderOnly });
    });
    expect(footer?.textContent).toContain("Uploaded by");
    expect(footer?.textContent).not.toContain("Made by");

    // Non-community source with no songwriters renders provider only and no uploader/maker fields.
    const appleMusic = normalizeSpicyLyrics({
      Body: {
        Type: "Line",
        source: "apple_music",
        Content: [{ Type: "Vocal", Text: "Line", StartTime: 2.0, EndTime: 4.0 }],
      },
    });
    act(() => {
      useAppStore.setState({ lyricsData: appleMusic });
    });
    expect(footer?.textContent).toContain("Apple Music");
    expect(footer?.textContent).not.toContain("Uploaded by");
    expect(footer?.textContent).not.toContain("Made by");

    // Unknown source explicitly states unknown rather than attributing a provider.
    const unknownSource = normalizeSpicyLyrics({
      Body: {
        Type: "Line",
        source: "unknown",
        Content: [{ Type: "Vocal", Text: "Line", StartTime: 2.0, EndTime: 4.0 }],
      },
    });
    act(() => {
      useAppStore.setState({ lyricsData: unknownSource });
    });
    expect(footer?.textContent).toContain("Lyrics source: Unknown");
    expect(footer?.textContent).not.toContain("Spicy Lyrics");
    expect(footer?.textContent).not.toContain("Apple Music");
  });
});
