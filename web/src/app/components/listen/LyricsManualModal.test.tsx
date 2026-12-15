import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  fetchJobLyrics,
  resolveManualLyrics,
  searchSpicyLyrics,
} from "../../api";
import { resolveStoredLyricsOverrideForTrack } from "../../lyrics";
import { useAppStore } from "../../store";
import { LyricsManualModal } from "./LyricsManualModal";

vi.mock("../../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api")>()),
  searchSpicyLyrics: vi.fn(),
  resolveManualLyrics: vi.fn(),
  fetchJobLyrics: vi.fn(),
}));

const initialState = useAppStore.getState();

describe("LyricsManualModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    useAppStore.setState(initialState, true);
    act(() => {
      useAppStore.setState({
        appConfig: { allow_user_upload: false, allow_user_url: false, allow_lyrics: true },
        playMode: "jukebox",
        multiTrackEnabled: false,
        lyricsPanelOpen: true,
        lastTrackId: "track-1",
        lastJobId: "job-1",
        trackTitle: "Children of the City",
        trackArtist: "Mili",
        trackDurationSec: 234,
        lyricsManualModalOpen: true,
      });
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("searches Spicy Lyrics and pins a Syllable candidate locally", async () => {
    vi.mocked(searchSpicyLyrics).mockResolvedValueOnce([
      {
        id: "syl-1",
        title: "Children of the City",
        artist: "Mili",
        album: "Single",
        duration: 234,
        tier: "exact",
        is_variant: false,
        lyrics_type: "Syllable",
        lyrics_source: "spicy_lyrics",
      },
    ]);
    vi.mocked(resolveManualLyrics).mockResolvedValueOnce({
      status: "found",
      track_id: "syl-1",
      matched_title: "Children of the City",
      matched_artist: "Mili",
      lyrics: {
        Type: "Syllable",
        Content: [
          {
            Type: "Vocal",
            Lead: {
              StartTime: 1,
              EndTime: 2,
              Syllables: [{ Text: "Sleep", StartTime: 1, EndTime: 2, IsPartOfWord: false }],
            },
          },
        ],
      },
    });

    render(<LyricsManualModal />);
    await userEvent.click(document.getElementById("lyrics-manual-search-btn")!);

    expect(searchSpicyLyrics).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Children of the City", artist: "Mili" }),
      expect.any(AbortSignal),
    );
    expect(document.body.textContent).toContain("Syllable Sync");

    const useBtn = document.querySelector(".lyrics-manual-result-actions button") as HTMLButtonElement;
    await userEvent.click(useBtn);

    expect(resolveManualLyrics).toHaveBeenCalledWith({
      track_id: "syl-1",
      matched_title: "Children of the City",
      matched_artist: "Mili",
      matched_duration: 234,
    });
    expect(resolveStoredLyricsOverrideForTrack("track-1")?.trackId).toBe("syl-1");
    expect(useAppStore.getState().lyricsManualOverride).toBe(true);
    expect(useAppStore.getState().lyricsManualModalOpen).toBe(false);
    expect(useAppStore.getState().lyricsData?.type).toBe("syllable");
  });

  it("applies direct Track ID override and shows errors without closing", async () => {
    vi.mocked(resolveManualLyrics).mockRejectedValueOnce(new Error("Invalid track ID"));

    render(<LyricsManualModal />);
    const idInput = document.getElementById("lyrics-manual-id-input") as HTMLInputElement;
    await userEvent.type(idInput, "bad-id");
    await userEvent.click(document.getElementById("lyrics-manual-id-btn")!);

    expect(document.querySelector(".lyrics-manual-error")?.textContent).toContain("Invalid track ID");
    expect(useAppStore.getState().lyricsManualModalOpen).toBe(true);

    vi.mocked(resolveManualLyrics).mockResolvedValueOnce({
      status: "found",
      track_id: "0QB80KYr6gfXcWg5keXib7",
      lyrics: {
        Type: "Line",
        Content: [{ Type: "Vocal", Text: "Sleep", StartTime: 1, EndTime: 2 }],
      },
    });
    await userEvent.clear(idInput);
    await userEvent.type(idInput, "https://open.spotify.com/track/0QB80KYr6gfXcWg5keXib7");
    await userEvent.click(document.getElementById("lyrics-manual-id-btn")!);

    expect(resolveManualLyrics).toHaveBeenLastCalledWith({
      track_id: "https://open.spotify.com/track/0QB80KYr6gfXcWg5keXib7",
    });
    expect(resolveStoredLyricsOverrideForTrack("track-1")?.trackId).toBe("0QB80KYr6gfXcWg5keXib7");
    expect(useAppStore.getState().lyricsManualModalOpen).toBe(false);
  });

  it("imports pasted TTML/LRC lyrics and resets local override", async () => {
    vi.mocked(resolveManualLyrics).mockResolvedValueOnce({
      status: "found",
      lyrics: {
        Type: "Syllable",
        Content: [
          {
            Type: "Vocal",
            Lead: {
              StartTime: 1,
              EndTime: 2,
              Syllables: [{ Text: "Hi", StartTime: 1, EndTime: 2, IsPartOfWord: false }],
            },
          },
        ],
      },
    });
    vi.mocked(fetchJobLyrics).mockResolvedValueOnce({
      status: "found",
      lyrics: {
        Type: "Line",
        Content: [{ Type: "Vocal", Text: "Auto", StartTime: 1, EndTime: 2 }],
      },
    });

    act(() => {
      useAppStore.setState({ lyricsManualOverride: true });
    });

    render(<LyricsManualModal />);
    await userEvent.click(document.getElementById("lyrics-manual-tab-import")!);

    const textarea = document.getElementById("lyrics-manual-import-text") as HTMLTextAreaElement;
    await userEvent.click(textarea);
    await userEvent.paste("[00:01.00]<00:01.00>Hi");
    await userEvent.click(document.getElementById("lyrics-manual-import-btn")!);

    expect(resolveManualLyrics).toHaveBeenCalledWith({
      content: "[00:01.00]<00:01.00>Hi",
      format: "auto",
    });
    expect(resolveStoredLyricsOverrideForTrack("track-1")?.mode).toBe("import");

    act(() => {
      useAppStore.setState({ lyricsManualModalOpen: true, lyricsManualOverride: true });
    });
    await userEvent.click(document.getElementById("lyrics-manual-reset-btn")!);
    expect(fetchJobLyrics).toHaveBeenCalledWith("job-1", expect.objectContaining({ refresh: false }));
    expect(resolveStoredLyricsOverrideForTrack("track-1")).toBeNull();
    expect(useAppStore.getState().lyricsManualOverride).toBe(false);
  });
});
