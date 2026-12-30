import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { DEFAULT_AUTOCANONIZER_VOICE_PRESENCE } from "@forever-jukebox/shared/autocanonizer/AutocanonizerController";
import { useAppStore } from "../../store";
import { loadPlaylistIndex } from "../../playlist-actions";
import { StatusPanel } from "./StatusPanel";
import { VizInfo } from "./VizInfo";

vi.mock("../../playlist-actions", () => ({
  loadPlaylistIndex: vi.fn(async () => true),
}));

describe("VizInfo", () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        trackTitle: null,
        trackArtist: null,
        playMode: "jukebox",
        jukeboxAudioMode: "off",
        listenTimeText: "00:00:00",
        beatsPlayedText: "0",
        bpmText: "--",
        bpmTrend: null,
        bringItHomeMode: false,
        trackDurationSec: 225,
        autocanonizerMainSeconds: 0,
        autocanonizerOtherSeconds: 0,
        autocanonizerPinkSeconds: 0,
        autocanonizerGoldSeconds: 0,
        autocanonizerVioletSeconds: 0,
        autocanonizerAquaSeconds: 0,
        autocanonizerRedSeconds: 0,
        autocanonizerLimeSeconds: 0,
        autocanonizerVoicePresence: { ...DEFAULT_AUTOCANONIZER_VOICE_PRESENCE },
        autocanonizerMixEnabled: false,
        autocanonizerQuadMode: false,
        autocanonizerDualVoiceCount: 2,
        autocanonizerTrioMode: false,
        autocanonizerSingleVoiceCount: 2,
        autocanonizerOtherDurationSec: null,
      });
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("shows the default title without a track", () => {
    render(<VizInfo />);
    expect(document.getElementById("viz-now-playing")?.textContent).toBe(
      "Forever Jukebox",
    );
  });

  it("derives the title with audio-mode suffix and artist", () => {
    act(() => {
      useAppStore.setState({
        trackTitle: "Song",
        trackArtist: "Artist",
        jukeboxAudioMode: "nightcore",
      });
    });
    render(<VizInfo />);
    expect(document.getElementById("viz-now-playing")?.textContent).toBe(
      "Song (nightcore) — Artist",
    );
  });

  it("renders counters and hides beats in autocanonizer mode", () => {
    act(() => {
      useAppStore.setState({
        listenTimeText: "00:01:30",
        beatsPlayedText: "42",
      });
    });
    render(<VizInfo />);
    expect(document.getElementById("listen-time")?.textContent).toBe(
      "00:01:30",
    );
    expect(document.getElementById("beats-played")?.textContent).toBe("42");
    expect(document.getElementById("viz-beats-label")?.textContent).toBe(
      "Total Beats:",
    );
    expect(
      document.getElementById("viz-beats-label")?.classList.contains(
        "is-hidden",
      ),
    ).toBe(false);
    act(() => {
      useAppStore.setState({ playMode: "autocanonizer" });
    });
    expect(
      document.getElementById("viz-beats-label")?.classList.contains(
        "is-hidden",
      ),
    ).toBe(true);
    expect(
      document.getElementById("viz-beats-divider")?.classList.contains(
        "is-hidden",
      ),
    ).toBe(true);
    expect(
      document
        .getElementById("autocanonizer-times")
        ?.classList.contains("is-hidden"),
    ).toBe(false);
    expect(
      document.getElementById("autocanonizer-total-time")?.textContent,
    ).toBe("3:45");
  });

  it("renames the beats counter in cowbell mode", () => {
    act(() => {
      useAppStore.setState({ jukeboxAudioMode: "cowbell" });
    });
    render(<VizInfo />);
    expect(document.getElementById("viz-beats-label")?.textContent).toBe(
      "Total Cowbells:",
    );
  });

  it("updates the live counters via direct DOM writes without re-rendering", () => {
    let renders = 0;
    render(
      <Profiler id="viz-info" onRender={() => (renders += 1)}>
        <VizInfo />
      </Profiler>,
    );
    const afterMount = renders;

    act(() => {
      useAppStore.setState({
        listenTimeText: "00:00:05",
        beatsPlayedText: "7",
        bpmText: "132",
        bpmTrend: "up",
        autocanonizerMainSeconds: 62,
        autocanonizerOtherSeconds: 125,
      });
    });

    // The DOM reflects the new values...
    expect(document.getElementById("listen-time")?.textContent).toBe(
      "00:00:05",
    );
    expect(document.getElementById("beats-played")?.textContent).toBe("7");
    expect(document.getElementById("viz-bpm-value")?.textContent).toBe("132");
    expect(document.getElementById("viz-bpm-arrow")?.textContent).toBe("↑");
    expect(
      document.getElementById("viz-bpm")?.classList.contains("is-bpm-changed"),
    ).toBe(true);
    expect(
      document.getElementById("autocanonizer-main-time")?.textContent,
    ).toBe("1:02");
    expect(
      document.getElementById("autocanonizer-other-time")?.textContent,
    ).toBe("2:05");
    // ...but the high-frequency updates never went through React.
    expect(renders).toBe(afterMount);
  });

  it("still re-renders when track metadata changes", () => {
    let renders = 0;
    render(
      <Profiler id="viz-info" onRender={() => (renders += 1)}>
        <VizInfo />
      </Profiler>,
    );
    const afterMount = renders;
    act(() => {
      useAppStore.setState({ trackTitle: "New Song" });
    });
    expect(renders).toBeGreaterThan(afterMount);
  });

  it("shows the bring-it-home fullscreen note", () => {
    render(<VizInfo />);
    const label = document.getElementById("bring-home-fullscreen-label");
    expect(label?.classList.contains("is-hidden")).toBe(true);
    act(() => {
      useAppStore.setState({ bringItHomeMode: true });
    });
    expect(label?.classList.contains("is-hidden")).toBe(false);
  });

  it("renders and updates Pink and Gold timestamps alongside Song 2 duration in 4-Voice quad mode", () => {
    act(() => {
      useAppStore.setState({
        playMode: "autocanonizer",
        autocanonizerMixEnabled: true,
        autocanonizerQuadMode: false,
        trackDurationSec: 154,
        autocanonizerOtherDurationSec: 162,
      });
    });
    render(<VizInfo />);
    expect(document.getElementById("autocanonizer-pink-time")).toBeNull();
    expect(document.getElementById("autocanonizer-gold-time")).toBeNull();

    act(() => {
      useAppStore.setState({
        autocanonizerQuadMode: true,
        autocanonizerPinkSeconds: 14,
        autocanonizerGoldSeconds: 75,
      });
    });
    expect(document.getElementById("autocanonizer-pink-time")?.textContent).toBe(
      "0:14",
    );
    expect(document.getElementById("autocanonizer-gold-time")?.textContent).toBe(
      "1:15",
    );
    expect(
      document.getElementById("autocanonizer-other-total-time")?.textContent,
    ).toBe("2:42");

    act(() => {
      useAppStore.setState({
        autocanonizerPinkSeconds: 19,
        autocanonizerGoldSeconds: 88,
      });
    });
    expect(document.getElementById("autocanonizer-pink-time")?.textContent).toBe(
      "0:19",
    );
    expect(document.getElementById("autocanonizer-gold-time")?.textContent).toBe(
      "1:28",
    );
  });

  it("renders and updates all 8 voice timestamps including muted dashes in 8-Voice octuple mode", () => {
    act(() => {
      useAppStore.setState({
        playMode: "autocanonizer",
        autocanonizerMixEnabled: true,
        autocanonizerDualVoiceCount: 8,
        trackDurationSec: 154,
        autocanonizerOtherDurationSec: 162,
        autocanonizerMainSeconds: 10,
        autocanonizerOtherSeconds: 20,
        autocanonizerVioletSeconds: 30,
        autocanonizerAquaSeconds: null,
        autocanonizerPinkSeconds: 40,
        autocanonizerGoldSeconds: 50,
        autocanonizerRedSeconds: 65,
        autocanonizerLimeSeconds: null,
      });
    });
    render(<VizInfo />);

    expect(document.getElementById("autocanonizer-violet-time")?.textContent).toBe(
      "0:30",
    );
    expect(document.getElementById("autocanonizer-aqua-time")?.textContent).toBe(
      "—",
    );
    expect(document.getElementById("autocanonizer-red-time")?.textContent).toBe(
      "1:05",
    );
    expect(document.getElementById("autocanonizer-lime-time")?.textContent).toBe(
      "—",
    );

    act(() => {
      useAppStore.setState({
        autocanonizerAquaSeconds: 95,
        autocanonizerLimeSeconds: 120,
      });
    });
    expect(document.getElementById("autocanonizer-aqua-time")?.textContent).toBe(
      "1:35",
    );
    expect(document.getElementById("autocanonizer-lime-time")?.textContent).toBe(
      "2:00",
    );
  });

  it("renders solo timestamps for voices 3-8 in single-song 8-voice mode", () => {
    act(() => {
      useAppStore.setState({
        playMode: "autocanonizer",
        autocanonizerMixEnabled: false,
        autocanonizerSingleVoiceCount: 8,
        trackDurationSec: 200,
        autocanonizerMainSeconds: 10,
        autocanonizerOtherSeconds: 20,
        autocanonizerGoldSeconds: 30,
        autocanonizerPinkSeconds: 40,
        autocanonizerVioletSeconds: 50,
        autocanonizerRedSeconds: null,
        autocanonizerLimeSeconds: 70,
        autocanonizerAquaSeconds: 80,
      });
    });
    render(<VizInfo />);

    expect(document.getElementById("autocanonizer-gold-time")?.textContent).toBe("0:30");
    expect(document.getElementById("autocanonizer-pink-time")?.textContent).toBe("0:40");
    expect(document.getElementById("autocanonizer-violet-time")?.textContent).toBe("0:50");
    expect(document.getElementById("autocanonizer-red-time")?.textContent).toBe("—");
    expect(document.getElementById("autocanonizer-lime-time")?.textContent).toBe("1:10");
    expect(document.getElementById("autocanonizer-aqua-time")?.textContent).toBe("1:20");
  });

  it("renders dimmed × with tooltip for unavailable voices and — for temporarily silent voices", () => {
    act(() => {
      useAppStore.setState({
        playMode: "autocanonizer",
        autocanonizerMixEnabled: false,
        autocanonizerSingleVoiceCount: 8,
        trackDurationSec: 200,
        autocanonizerMainSeconds: 10,
        autocanonizerOtherSeconds: 20,
        autocanonizerGoldSeconds: 30,
        autocanonizerPinkSeconds: null,
        autocanonizerVioletSeconds: 50,
        autocanonizerRedSeconds: 0,
        autocanonizerLimeSeconds: null,
        autocanonizerAquaSeconds: null,
        autocanonizerVoicePresence: {
          gold: true,
          pink: true,
          violet: true,
          red: false,
          lime: false,
          aqua: false,
        },
      });
    });
    render(<VizInfo />);

    const pinkEl = document.getElementById("autocanonizer-pink-time")!;
    const redEl = document.getElementById("autocanonizer-red-time")!;
    const limeEl = document.getElementById("autocanonizer-lime-time")!;
    const aquaEl = document.getElementById("autocanonizer-aqua-time")!;

    // Pink exists in the alignment but is silent on this beat -> em-dash, not unavailable.
    expect(pinkEl.textContent).toBe("—");
    expect(pinkEl.classList.contains("is-voice-unavailable")).toBe(false);
    expect(pinkEl.title).toBe("");

    // Red/Lime/Aqua never appear in this alignment -> dimmed × with tooltip (even if seconds was 0).
    for (const el of [redEl, limeEl, aquaEl]) {
      expect(el.textContent).toBe("×");
      expect(el.classList.contains("is-voice-unavailable")).toBe(true);
      expect(el.title).toBe("Voice unavailable in this alignment");
    }

    // Realignment makes Red available (silent first, then active timestamp).
    act(() => {
      useAppStore.setState({
        autocanonizerRedSeconds: null,
        autocanonizerVoicePresence: {
          gold: true,
          pink: true,
          violet: true,
          red: true,
          lime: false,
          aqua: false,
        },
      });
    });
    expect(redEl.textContent).toBe("—");
    expect(redEl.classList.contains("is-voice-unavailable")).toBe(false);
    expect(redEl.title).toBe("");

    act(() => {
      useAppStore.setState({ autocanonizerRedSeconds: 72 });
    });
    expect(redEl.textContent).toBe("1:12");
  });

  it("renders BPM readout and change arrow in jukebox and autocanonizer, hiding in wubmachine", () => {
    act(() => {
      useAppStore.setState({ bpmText: "125", bpmTrend: null });
    });
    render(<VizInfo />);

    const bpmEl = document.getElementById("viz-bpm")!;
    const dividerEl = document.getElementById("viz-bpm-divider")!;
    const labelEl = document.getElementById("viz-bpm-label")!;
    const valueEl = document.getElementById("viz-bpm-value")!;
    const arrowEl = document.getElementById("viz-bpm-arrow")!;

    expect(labelEl.textContent).toBe("BPM:");
    expect(valueEl.textContent).toBe("125");
    expect(bpmEl.classList.contains("is-hidden")).toBe(false);
    expect(dividerEl.classList.contains("is-hidden")).toBe(false);
    expect(bpmEl.classList.contains("is-bpm-changed")).toBe(false);
    expect(arrowEl.classList.contains("is-hidden")).toBe(true);

    act(() => {
      useAppStore.setState({ bpmText: "142", bpmTrend: "up" });
    });
    expect(valueEl.textContent).toBe("142");
    expect(arrowEl.textContent).toBe("↑");
    expect(arrowEl.classList.contains("is-hidden")).toBe(false);
    expect(bpmEl.classList.contains("is-bpm-changed")).toBe(true);

    // Switching to autocanonizer keeps BPM visible and preserves highlight state.
    act(() => {
      useAppStore.setState({ playMode: "autocanonizer" });
    });
    expect(bpmEl.classList.contains("is-hidden")).toBe(false);
    expect(bpmEl.classList.contains("is-bpm-changed")).toBe(true);

    act(() => {
      useAppStore.setState({ bpmText: "110", bpmTrend: "down" });
    });
    expect(valueEl.textContent).toBe("110");
    expect(arrowEl.textContent).toBe("↓");
    expect(bpmEl.classList.contains("is-bpm-changed")).toBe(true);

    act(() => {
      useAppStore.setState({ bpmTrend: null });
    });
    expect(arrowEl.classList.contains("is-hidden")).toBe(true);
    expect(bpmEl.classList.contains("is-bpm-changed")).toBe(false);

    // Wub Machine hides the BPM readout.
    act(() => {
      useAppStore.setState({ playMode: "wubmachine" });
    });
    expect(bpmEl.classList.contains("is-hidden")).toBe(true);
    expect(dividerEl.classList.contains("is-hidden")).toBe(true);
  });
});

describe("StatusPanel", () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        analysisStatusText: () => "No track selected.",
        loadingStep: null,
        audioLoaded: false,
        analysisLoaded: false,
        audioLoadInFlight: false,
        analysisPollInFlight: false,
        playlistLoadBusy: false,
        audioModePreparing: false,
        lastTrackId: null,
        lastJobId: null,
        playlist: { tracks: [], currentIndex: -1 },
        playlistModalOpen: false,
        autocanonizerTrioMode: false,
        autocanonizerSingleVoiceCount: 2,
      });
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("renders the status text, then the loading steps while loading", () => {
    render(<StatusPanel />);
    expect(document.getElementById("analysis-status")?.textContent).toBe(
      "No track selected.",
    );
    act(() => {
      useAppStore.setState({
        loadingStep: { task: "serverAnalysis", activeId: "beats", progress: 0.5 },
      });
    });
    expect(document.getElementById("analysis-status")).toBeNull();
    // The steps play out from the first one, even when the real load is further along.
    const progress = document.querySelector("[role=progressbar]");
    expect(progress?.getAttribute("aria-valuetext")).toContain("Fetching audio");
  });

  it("hides the container once the track is loaded", () => {
    render(<StatusPanel />);
    const container = document.getElementById("play-status")!;
    expect(container.classList.contains("hidden")).toBe(false);
    act(() => {
      useAppStore.setState({ audioLoaded: true, analysisLoaded: true });
    });
    expect(container.classList.contains("hidden")).toBe(true);
    act(() => {
      useAppStore.setState({ audioModePreparing: true });
    });
    expect(container.classList.contains("hidden")).toBe(false);
  });

  it("shows the saved-playlist shortcut for inactive saved playlists", () => {
    render(<StatusPanel />);
    const button = document.getElementById("saved-playlist")!;
    expect(button.classList.contains("hidden")).toBe(true);
    act(() => {
      useAppStore.setState({
        playlist: {
          tracks: [
            {
              id: "a",
              sourceType: "youtube",
              title: "A",
              artist: "",
              duration: null,
            },
            {
              id: "b",
              sourceType: "youtube",
              title: "B",
              artist: "",
              duration: null,
            },
          ],
          currentIndex: -1,
        },
      });
    });
    expect(button.classList.contains("hidden")).toBe(false);
    button.click();
    expect(useAppStore.getState().playlistModalOpen).toBe(true);
  });

  it("shows the playlist button after a failed load in a playlist", () => {
    const entry = (id: string) => ({
      id,
      sourceType: "youtube" as const,
      title: id,
      artist: "",
      duration: null,
    });
    act(() => {
      useAppStore.setState({
        analysisStatusText: () => "Download failed",
        lastTrackId: "job-b",
        lastJobId: "job-b",
        playlist: { tracks: [entry("a"), entry("b")], currentIndex: 1 },
        analysisPollInFlight: true,
      });
    });
    render(<StatusPanel />);
    const button = document.getElementById("saved-playlist")!;
    // Still loading: no button.
    expect(button.classList.contains("hidden")).toBe(true);
    act(() => {
      useAppStore.setState({ analysisPollInFlight: false });
    });
    expect(button.classList.contains("hidden")).toBe(false);
    expect(button.textContent).toBe("Playlist");
    button.click();
    expect(useAppStore.getState().playlistModalOpen).toBe(true);

    // A single-track playlist has nothing else to pick.
    act(() => {
      useAppStore.setState({ playlist: { tracks: [entry("b")], currentIndex: 0 } });
    });
    expect(button.classList.contains("hidden")).toBe(true);
  });

  it("shows the continue-listening shortcut for the saved resume track", () => {
    render(<StatusPanel />);
    const button = document.getElementById("continue-listening")!;
    const saved = document.getElementById("saved-playlist")!;
    expect(button.classList.contains("hidden")).toBe(true);
    act(() => {
      useAppStore.setState({
        playlist: {
          tracks: [
            {
              id: "a",
              sourceType: "youtube",
              title: "Solo Track",
              artist: "",
              duration: null,
            },
          ],
          currentIndex: -1,
          resumeIndex: 0,
        },
      });
    });
    expect(button.classList.contains("hidden")).toBe(false);
    expect(saved.classList.contains("hidden")).toBe(true);
    expect(button.textContent).toContain("Solo Track");
    button.click();
    expect(loadPlaylistIndex).toHaveBeenCalledWith(0);

    act(() => {
      useAppStore.setState({
        playlist: {
          tracks: [
            { id: "a", sourceType: "youtube", title: "A", artist: "", duration: null },
            { id: "b", sourceType: "youtube", title: "B", artist: "", duration: null },
          ],
          currentIndex: -1,
          resumeIndex: 1,
        },
      });
    });
    expect(button.classList.contains("hidden")).toBe(false);
    expect(saved.classList.contains("hidden")).toBe(false);
    expect(button.textContent).toContain("B");

    act(() => {
      useAppStore.setState({ lastTrackId: "a" });
    });
    expect(button.classList.contains("hidden")).toBe(true);
  });

  it("renders and updates Gold timestamp (or em-dash when muted) in single-song 3-Voice trio mode", () => {
    act(() => {
      useAppStore.setState({
        playMode: "autocanonizer",
        autocanonizerMixEnabled: false,
        autocanonizerTrioMode: true,
        autocanonizerMainSeconds: 10,
        autocanonizerOtherSeconds: 45,
        autocanonizerGoldSeconds: 75,
        trackDurationSec: 154,
      });
    });
    render(<VizInfo />);
    const goldTime = document.getElementById("autocanonizer-gold-time");
    expect(goldTime?.textContent).toBe("1:15");
    expect(document.getElementById("autocanonizer-pink-time")).toBeNull();

    act(() => {
      useAppStore.setState({ autocanonizerGoldSeconds: null });
    });
    expect(goldTime?.textContent).toBe("—");
  });

  it("renders Gold and Pink timestamps (or em-dash when muted) in single-song 4-Voice mode", () => {
    act(() => {
      useAppStore.setState({
        playMode: "autocanonizer",
        autocanonizerMixEnabled: false,
        autocanonizerSingleVoiceCount: 4,
        autocanonizerMainSeconds: 10,
        autocanonizerOtherSeconds: 45,
        autocanonizerGoldSeconds: 75,
        autocanonizerPinkSeconds: 92,
        trackDurationSec: 154,
      });
    });
    render(<VizInfo />);
    const goldTime = document.getElementById("autocanonizer-gold-time");
    const pinkTime = document.getElementById("autocanonizer-pink-time");
    expect(goldTime?.textContent).toBe("1:15");
    expect(pinkTime?.textContent).toBe("1:32");

    act(() => {
      useAppStore.setState({ autocanonizerPinkSeconds: null });
    });
    expect(pinkTime?.textContent).toBe("—");
  });
});
