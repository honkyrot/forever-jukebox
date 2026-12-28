// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LYRICS_OVERRIDES_STORAGE_KEY,
  adjustLyricsOffset,
  applyManualLyricsOverride,
  clampLyricsOffsetSec,
  clearAdminLyricsOverride,
  clearTrackLyrics,
  loadLyricsForCurrentTrack,
  resetLyricsOffset,
  resetLyricsOverrideForCurrentTrack,
  resolveStoredLyricsKaraokeEnabled,
  resolveStoredLyricsOffsetForTrack,
  resolveStoredLyricsOverrideForTrack,
  resolveStoredLyricsPanelOpen,
  resolveStoredLyricsRomanizationEnabled,
  saveAdminLyricsOverride,
  setLyricsKaraokeEnabled,
  setLyricsPanelOpen,
  setLyricsRomanizationEnabled,
} from "./lyrics";
import { ADMIN_KEY_STORAGE_KEY } from "./admin";
import {
  clearAdminLyrics,
  fetchJobLyrics,
  resolveManualLyrics,
  saveAdminLyrics,
} from "./api";
import { useAppStore } from "./store";

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  fetchJobLyrics: vi.fn(),
  resolveManualLyrics: vi.fn(),
  saveAdminLyrics: vi.fn(),
  clearAdminLyrics: vi.fn(),
}));

const initialState = useAppStore.getState();

describe("lyrics store & persistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    useAppStore.setState(initialState, true);
    clearTrackLyrics();
  });

  afterEach(() => {
    clearTrackLyrics();
  });

  it("persists karaoke, panel, and romanization toggles in localStorage", () => {
    expect(resolveStoredLyricsKaraokeEnabled()).toBe(false);
    expect(resolveStoredLyricsPanelOpen()).toBe(false);
    expect(resolveStoredLyricsRomanizationEnabled()).toBe(false);

    setLyricsKaraokeEnabled(true);
    setLyricsPanelOpen(true);
    setLyricsRomanizationEnabled(true);

    expect(resolveStoredLyricsKaraokeEnabled()).toBe(true);
    expect(resolveStoredLyricsPanelOpen()).toBe(true);
    expect(resolveStoredLyricsRomanizationEnabled()).toBe(true);
    expect(useAppStore.getState().lyricsKaraokeEnabled).toBe(true);
    expect(useAppStore.getState().lyricsPanelOpen).toBe(true);
    expect(useAppStore.getState().lyricsRomanizationEnabled).toBe(true);

    setLyricsRomanizationEnabled(false);
    expect(resolveStoredLyricsRomanizationEnabled()).toBe(false);
    expect(useAppStore.getState().lyricsRomanizationEnabled).toBe(false);
  });

  it("clamps and persists per-track sync offsets", () => {
    expect(clampLyricsOffsetSec(99)).toBe(30);
    expect(clampLyricsOffsetSec(-99)).toBe(-30);
    expect(clampLyricsOffsetSec(0.1 + 0.2)).toBe(0.3);

    useAppStore.setState({ lastTrackId: "track-1", lyricsOffsetSec: 0 });
    expect(adjustLyricsOffset(0.1)).toBe(0.1);
    expect(adjustLyricsOffset(0.5)).toBe(0.6);
    expect(resolveStoredLyricsOffsetForTrack("track-1")).toBe(0.6);

    resetLyricsOffset();
    expect(useAppStore.getState().lyricsOffsetSec).toBe(0);
    expect(resolveStoredLyricsOffsetForTrack("track-1")).toBe(0);
  });

  it("fetches and normalizes lyrics when enabled in single-track jukebox mode", async () => {
    vi.mocked(fetchJobLyrics).mockResolvedValueOnce({
      status: "found",
      matched_title: "Song",
      matched_artist: "Artist",
      lyrics: {
        Type: "Line",
        Content: [{ Type: "Vocal", Text: "Hello world", StartTime: 1.5, EndTime: 4.0 }],
      },
    });

    useAppStore.setState({
      appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
      playMode: "jukebox",
      multiTrackEnabled: false,
      lastJobId: "job-123",
      trackDurationSec: 180,
      lyricsKaraokeEnabled: true,
    });

    const result = await loadLyricsForCurrentTrack();
    expect(fetchJobLyrics).toHaveBeenCalledWith("job-123", {
      signal: expect.any(AbortSignal),
      refresh: false,
      duration: 180,
    });
    expect(result?.type).toBe("line");
    expect(result?.lines[0].text).toBe("Hello world");
    expect(useAppStore.getState().lyricsStatus).toBe("loaded");
  });

  it("marks not_found when API returns not_found and clears cleanly on abort/reset", async () => {
    vi.mocked(fetchJobLyrics).mockResolvedValueOnce({ status: "not_found" });

    useAppStore.setState({
      appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
      playMode: "jukebox",
      multiTrackEnabled: false,
      lastJobId: "job-404",
      lyricsPanelOpen: true,
    });

    const result = await loadLyricsForCurrentTrack();
    expect(result).toBeNull();
    expect(useAppStore.getState().lyricsStatus).toBe("not_found");

    clearTrackLyrics();
    expect(useAppStore.getState().lyricsStatus).toBe("idle");
    expect(useAppStore.getState().lyricsJobId).toBeNull();
  });

  it("persists manual lyrics overrides locally in localStorage and resets cleanly to auto-match", async () => {
    vi.mocked(resolveManualLyrics).mockResolvedValueOnce({
      status: "found",
      track_id: "manual-id",
      matched_title: "Children of the City",
      matched_artist: "Mili",
      lyrics: {
        Type: "Syllable",
        Content: [
          {
            Type: "Vocal",
            Lead: {
              StartTime: 1.0,
              EndTime: 2.0,
              Syllables: [{ Text: "Sleep", StartTime: 1.0, EndTime: 2.0, IsPartOfWord: false }],
            },
          },
        ],
      },
    });
    vi.mocked(fetchJobLyrics).mockResolvedValueOnce({
      status: "found",
      track_id: "auto-id",
      lyrics: {
        Type: "Line",
        Content: [{ Type: "Vocal", Text: "Sleep", StartTime: 1.0, EndTime: 2.0 }],
      },
    });

    useAppStore.setState({
      appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
      playMode: "jukebox",
      multiTrackEnabled: false,
      lastTrackId: "track-mili",
      lastJobId: "job-mili",
      trackDurationSec: 234,
      lyricsPanelOpen: true,
    });

    const applied = await applyManualLyricsOverride({ track_id: "manual-id" });
    expect(applied?.type).toBe("syllable");
    expect(useAppStore.getState().lyricsManualOverride).toBe(true);
    expect(useAppStore.getState().lyricsStatus).toBe("loaded");
    expect(resolveStoredLyricsOverrideForTrack("track-mili")?.trackId).toBe("manual-id");
    expect(localStorage.getItem(LYRICS_OVERRIDES_STORAGE_KEY)).toContain("manual-id");

    // Reloading the track uses the local override without hitting the server lyrics route.
    clearTrackLyrics();
    useAppStore.setState({
      appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
      playMode: "jukebox",
      multiTrackEnabled: false,
      lastTrackId: "track-mili",
      lastJobId: "job-mili",
      trackDurationSec: 234,
      lyricsPanelOpen: true,
    });
    const reloaded = await loadLyricsForCurrentTrack();
    expect(reloaded?.type).toBe("syllable");
    expect(useAppStore.getState().lyricsManualOverride).toBe(true);
    expect(fetchJobLyrics).not.toHaveBeenCalled();

    // Refreshing a pinned Spicy ID re-fetches via resolveManualLyrics instead of fetchJobLyrics.
    vi.mocked(resolveManualLyrics).mockResolvedValueOnce({
      status: "found",
      track_id: "manual-id",
      matched_title: "Children of the City",
      matched_artist: "Mili",
      lyrics: {
        Type: "Syllable",
        Content: [
          {
            Type: "Vocal",
            Lead: {
              StartTime: 1.0,
              EndTime: 2.5,
              Syllables: [{ Text: "Sleep", StartTime: 1.0, EndTime: 2.5, IsPartOfWord: false }],
            },
          },
        ],
      },
    });
    await loadLyricsForCurrentTrack({ refresh: true });
    expect(resolveManualLyrics).toHaveBeenCalledTimes(2);
    expect(fetchJobLyrics).not.toHaveBeenCalled();

    const reset = await resetLyricsOverrideForCurrentTrack();
    expect(reset?.type).toBe("line");
    expect(useAppStore.getState().lyricsManualOverride).toBe(false);
    expect(resolveStoredLyricsOverrideForTrack("track-mili")).toBeNull();
    expect(fetchJobLyrics).toHaveBeenCalledTimes(1);
  });

  it("supports admin server pinning while still letting users override locally", async () => {
    localStorage.setItem(ADMIN_KEY_STORAGE_KEY, "secret-admin");
    vi.mocked(saveAdminLyrics).mockResolvedValueOnce({
      status: "found",
      pinned: true,
      lyrics: {
        Type: "Syllable",
        source: "admin",
        Content: [
          {
            Type: "Vocal",
            Lead: {
              StartTime: 1.0,
              EndTime: 2.0,
              Syllables: [{ Text: "Canonical", StartTime: 1.0, EndTime: 2.0, IsPartOfWord: false }],
            },
          },
        ],
      },
    });
    vi.mocked(resolveManualLyrics).mockResolvedValueOnce({
      status: "found",
      lyrics: {
        Type: "Line",
        source: "manual",
        Content: [{ Type: "Vocal", Text: "My local edit", StartTime: 1.0, EndTime: 2.0 }],
      },
    });
    vi.mocked(fetchJobLyrics).mockResolvedValueOnce({
      status: "found",
      pinned: true,
      lyrics: {
        Type: "Syllable",
        source: "admin",
        Content: [
          {
            Type: "Vocal",
            Lead: {
              StartTime: 1.0,
              EndTime: 2.0,
              Syllables: [{ Text: "Canonical", StartTime: 1.0, EndTime: 2.0, IsPartOfWord: false }],
            },
          },
        ],
      },
    });
    vi.mocked(clearAdminLyrics).mockResolvedValueOnce(undefined);
    vi.mocked(fetchJobLyrics).mockResolvedValueOnce({
      status: "found",
      pinned: false,
      lyrics: {
        Type: "Line",
        source: "lrclib",
        Content: [{ Type: "Vocal", Text: "LRCLIB line", StartTime: 1.0, EndTime: 2.0 }],
      },
    });

    useAppStore.setState({
      appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
      playMode: "jukebox",
      multiTrackEnabled: false,
      lastTrackId: "track-pin",
      lastJobId: "job-pin",
      trackDurationSec: 180,
      lyricsPanelOpen: true,
    });

    const pinned = await saveAdminLyricsOverride({ content: "<tt/>", format: "ttml" });
    expect(pinned?.type).toBe("syllable");
    expect(useAppStore.getState().lyricsPinned).toBe(true);
    expect(useAppStore.getState().lyricsManualOverride).toBe(false);

    // Local manual override still takes precedence in this browser.
    const local = await applyManualLyricsOverride({ content: "[00:01.00]My local edit", format: "lrc" });
    expect(local?.type).toBe("line");
    expect(useAppStore.getState().lyricsManualOverride).toBe(true);
    expect(useAppStore.getState().lyricsPinned).toBe(false);

    // Clearing the local override restores the admin-pinned server lyrics.
    const restored = await resetLyricsOverrideForCurrentTrack();
    expect(restored?.type).toBe("syllable");
    expect(useAppStore.getState().lyricsManualOverride).toBe(false);
    expect(useAppStore.getState().lyricsPinned).toBe(true);

    // Clearing the admin pin reverts to open-source server lookup.
    const unpinned = await clearAdminLyricsOverride();
    expect(unpinned?.source).toBe("lrclib");
    expect(useAppStore.getState().lyricsPinned).toBe(false);
  });
});
