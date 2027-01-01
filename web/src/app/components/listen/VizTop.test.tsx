import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useAppStore } from "../../store";
import { VizTop } from "./VizTop";
import {
  AUTOCANONIZER_VISUALIZATION_LABELS,
  MULTI_TRACK_VISUALIZATION_DESCRIPTION,
  MULTI_TRACK_VISUALIZATION_LABELS,
  SONG_SYNC_VISUALIZATION_LABELS,
  VISUALIZATION_LABELS,
  getAutocanonizerVisualizationDescription,
  getSongSyncVisualizationDescription,
  getVisualizationDescription,
} from "../../constants";

const h = vi.hoisted(() => ({
  setActiveVisualization: vi.fn(),
  setActiveMultiTrackVisualization: vi.fn(),
  setActiveSongSyncVisualization: vi.fn(),
  setActiveAutocanonizerVisualization: vi.fn(),
  resetVisualizationViewport: vi.fn(),
  updateVisualPreferences: vi.fn(),
  setCanonizerFinish: vi.fn(),
  selectPlayMode: vi.fn(),
  loadAutocanonizerMix: vi.fn(),
  disableAutocanonizerMix: vi.fn(),
  setAutocanonizerDualVoiceCount: vi.fn(),
  setAutocanonizerMixAlignment: vi.fn(),
  setAutocanonizerQuadMode: vi.fn(),
  setAutocanonizerQuadBranchMode: vi.fn(),
  setAutocanonizerSingleVoiceCount: vi.fn(),
  swapAutocanonizerMixSongs: vi.fn(),
  trackEvent: vi.fn(),
  getCount: vi.fn(() => 6),
  getMultiTrackCount: vi.fn(() => 8),
  getSongSyncVizCount: vi.fn(() => 5),
  getAutocanonizerVizCount: vi.fn(() => 5),
}));

vi.mock("../../playback-ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../playback-ui")>()),
  setActiveVisualization: h.setActiveVisualization,
  setActiveMultiTrackVisualization: h.setActiveMultiTrackVisualization,
  setActiveSongSyncVisualization: h.setActiveSongSyncVisualization,
  setActiveAutocanonizerVisualization: h.setActiveAutocanonizerVisualization,
  resetVisualizationViewport: h.resetVisualizationViewport,
  updateVisualPreferences: h.updateVisualPreferences,
  setCanonizerFinish: h.setCanonizerFinish,
  selectPlayMode: h.selectPlayMode,
}));
vi.mock("../../playback", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../playback")>()),
  loadAutocanonizerMix: h.loadAutocanonizerMix,
  disableAutocanonizerMix: h.disableAutocanonizerMix,
  setAutocanonizerDualVoiceCount: h.setAutocanonizerDualVoiceCount,
  setAutocanonizerMixAlignment: h.setAutocanonizerMixAlignment,
  setAutocanonizerQuadMode: h.setAutocanonizerQuadMode,
  setAutocanonizerQuadBranchMode: h.setAutocanonizerQuadBranchMode,
  setAutocanonizerSingleVoiceCount: h.setAutocanonizerSingleVoiceCount,
  swapAutocanonizerMixSongs: h.swapAutocanonizerMixSongs,
}));
vi.mock("../../analytics", () => ({
  trackEvent: h.trackEvent,
}));
vi.mock("../../runtime", () => ({
  getAppContext: vi.fn(() => ({
    jukebox: {
      getCount: h.getCount,
      getMultiTrackCount: h.getMultiTrackCount,
    },
    songsync: {
      getVizCount: h.getSongSyncVizCount,
    },
    autocanonizer: {
      getVizCount: h.getAutocanonizerVizCount,
    },
  })),
}));

describe("VizTop", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.getCount.mockReturnValue(6);
    h.getMultiTrackCount.mockReturnValue(8);
    h.getSongSyncVizCount.mockReturnValue(5);
    h.getAutocanonizerVizCount.mockReturnValue(5);
    act(() => {
      useAppStore.setState({
        activeTabId: "play",
        playMode: "jukebox",
        activeVizIndex: 1,
        activeMultiTrackVizIndex: 0,
        activeSongSyncVizIndex: 0,
        activeAutocanonizerVizIndex: 0,
        audioLoaded: true,
        analysisLoaded: true,
        audioModePreparing: false,
        multiTrackEnabled: false,
        autocanonizerMixEnabled: false,
        autocanonizerMixAlignment: "cover-sync",
        autocanonizerQuadMode: false,
        autocanonizerDualVoiceCount: 2,
        autocanonizerQuadBranchMode: "synced",
        autocanonizerTrioMode: false,
        playlistAddSticky: false,
        playlist: { tracks: [], currentIndex: -1 },
      });
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("reports the visualization label, not the index, on switch", async () => {
    render(<VizTop />);
    await userEvent.selectOptions(document.getElementById("viz-select")!, "2");

    expect(h.trackEvent).toHaveBeenCalledWith("select_viz", { viz: "Galaxy" });
    expect(h.setActiveVisualization).toHaveBeenCalledWith(2);
  });

  it("falls back to the index for visualizations beyond the label list", async () => {
    const beyondIndex = VISUALIZATION_LABELS.length;
    h.getCount.mockReturnValue(beyondIndex + 1);
    render(<VizTop />);
    await userEvent.selectOptions(
      document.getElementById("viz-select")!,
      String(beyondIndex),
    );

    expect(h.trackEvent).toHaveBeenCalledWith("select_viz", {
      viz: String(beyondIndex),
    });
  });

  it("does not report while the selector is disabled", async () => {
    act(() => {
      useAppStore.setState({ audioLoaded: false });
    });
    render(<VizTop />);
    const select = document.getElementById("viz-select") as HTMLSelectElement;

    expect(select.disabled).toBe(true);
    expect(h.trackEvent).not.toHaveBeenCalled();
  });

  it("sends the user to the tracks list with sticky add mode when Mix Songs is clicked with 1 track", async () => {
    render(<VizTop />);
    const mixBtn = document.getElementById("multi-track-mix-toggle");
    expect(mixBtn).not.toBeNull();

    await userEvent.click(mixBtn!);

    expect(useAppStore.getState().playlistAddSticky).toBe(true);
    expect(useAppStore.getState().activeTabId).toBe("top");
  });

  it("shows Mix 2 Songs in autocanonizer mode and switches alignment modes when active", async () => {
    act(() => {
      useAppStore.setState({
        playMode: "autocanonizer",
        playlist: {
          tracks: [
            { id: "a", sourceType: "youtube", title: "A", artist: "", duration: null },
            { id: "b", sourceType: "youtube", title: "B", artist: "", duration: null },
          ],
          currentIndex: 0,
        },
      });
    });
    render(<VizTop />);
    const mixBtn = document.getElementById("multi-track-mix-toggle")!;
    expect(mixBtn.textContent).toBe("Mix 2 Songs");
    expect(document.getElementById("canonizer-mix-swap")).toBeNull();

    await userEvent.click(mixBtn);
    expect(h.loadAutocanonizerMix).toHaveBeenCalled();

    act(() => {
      useAppStore.setState({ autocanonizerMixEnabled: true });
    });
    expect(mixBtn.textContent).toBe("Unmix Songs");

    const alignmentGroup = document.getElementById("canonizer-mix-alignment-group")!;
    const coverBtn = document.getElementById("canonizer-alignment-cover-sync")!;
    const foldBtn = document.getElementById("canonizer-alignment-section-fold")!;
    const swapBtn = document.getElementById("canonizer-mix-swap")!;
    expect(
      swapBtn.compareDocumentPosition(alignmentGroup) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(coverBtn.getAttribute("aria-pressed")).toBe("true");
    expect(coverBtn.classList.contains("is-active")).toBe(true);
    expect(coverBtn.getAttribute("title")).toBeTruthy();
    expect(foldBtn.getAttribute("aria-pressed")).toBe("false");
    expect(foldBtn.classList.contains("is-active")).toBe(false);
    expect(foldBtn.getAttribute("title")).toBeTruthy();
    expect(swapBtn.textContent).toBe("Flip Songs");
    expect(swapBtn.getAttribute("title")).toBeTruthy();

    await userEvent.click(foldBtn);
    expect(h.setAutocanonizerMixAlignment).toHaveBeenCalledWith(
      expect.anything(),
      "section-fold",
    );

    await userEvent.click(swapBtn);
    expect(h.swapAutocanonizerMixSongs).toHaveBeenCalledWith(expect.anything());

    await userEvent.click(mixBtn);
    expect(h.disableAutocanonizerMix).toHaveBeenCalled();
  });

  it("toggles 4-Voice and 8-Voice dual modes and switches between Synced and Independent branching", async () => {
    act(() => {
      useAppStore.setState({
        playMode: "autocanonizer",
        autocanonizerMixEnabled: true,
        autocanonizerQuadMode: false,
        autocanonizerDualVoiceCount: 2,
        autocanonizerQuadBranchMode: "synced",
        autocanonizerTrioMode: false,
      });
    });
    render(<VizTop />);
    const quadToggle = document.getElementById("canonizer-quad-toggle")!;
    const octupleToggle = document.getElementById("canonizer-octuple-toggle")!;
    expect(quadToggle.getAttribute("aria-pressed")).toBe("false");
    expect(octupleToggle.getAttribute("aria-pressed")).toBe("false");
    expect(document.getElementById("canonizer-mix-alignment-group")).not.toBeNull();
    expect(document.getElementById("canonizer-quad-branch-group")).toBeNull();

    await userEvent.click(quadToggle);
    expect(h.setAutocanonizerDualVoiceCount).toHaveBeenCalledWith(
      expect.anything(),
      4,
    );

    act(() => {
      useAppStore.setState({
        autocanonizerQuadMode: true,
        autocanonizerDualVoiceCount: 4,
      });
    });
    expect(quadToggle.classList.contains("is-active")).toBe(true);
    expect(octupleToggle.classList.contains("is-active")).toBe(false);
    expect(document.getElementById("canonizer-mix-alignment-group")).toBeNull();
    const syncedBtn = document.getElementById("canonizer-quad-branch-synced")!;
    const indepBtn = document.getElementById("canonizer-quad-branch-independent")!;
    expect(syncedBtn.classList.contains("is-active")).toBe(true);
    expect(indepBtn.classList.contains("is-active")).toBe(false);

    await userEvent.click(indepBtn);
    expect(h.setAutocanonizerQuadBranchMode).toHaveBeenCalledWith(
      expect.anything(),
      "independent",
    );

    await userEvent.click(octupleToggle);
    expect(h.setAutocanonizerDualVoiceCount).toHaveBeenCalledWith(
      expect.anything(),
      8,
    );

    act(() => {
      useAppStore.setState({
        autocanonizerQuadMode: false,
        autocanonizerDualVoiceCount: 8,
      });
    });
    expect(quadToggle.classList.contains("is-active")).toBe(false);
    expect(octupleToggle.classList.contains("is-active")).toBe(true);
    expect(document.getElementById("canonizer-mix-alignment-group")).toBeNull();
    expect(document.getElementById("canonizer-quad-branch-group")).not.toBeNull();

    await userEvent.click(octupleToggle);
    expect(h.setAutocanonizerDualVoiceCount).toHaveBeenCalledWith(
      expect.anything(),
      2,
    );
  });

  it("shows and switches 2-8 solo voice modes only in single-song autocanonizer", async () => {
    act(() => {
      useAppStore.setState({
        playMode: "autocanonizer",
        autocanonizerMixEnabled: false,
        autocanonizerTrioMode: false,
        autocanonizerSingleVoiceCount: 2,
      });
    });
    render(<VizTop />);
    const picker = document.getElementById("canonizer-single-voice-group")!;
    expect(picker).not.toBeNull();
    expect(picker.querySelector(".canonizer-voice-suffix")?.textContent).toBe(
      "- voices",
    );

    const voice2 = document.getElementById("canonizer-single-voice-2")!;
    const voice3 = document.getElementById("canonizer-single-voice-3")!;
    const voice5 = document.getElementById("canonizer-single-voice-5")!;
    const voice8 = document.getElementById("canonizer-single-voice-8")!;
    expect(voice2.classList.contains("is-active")).toBe(true);
    expect(voice2.getAttribute("aria-pressed")).toBe("true");
    expect(voice2.style.color).toBe("");
    expect(voice3.getAttribute("aria-pressed")).toBe("false");
    expect(voice3.style.color).toBe("rgb(255, 191, 79)");
    expect(voice5.style.color).toBe("rgb(147, 79, 255)");
    expect(voice8.style.color).toBe("rgb(79, 255, 235)");

    await userEvent.click(voice3);
    expect(h.setAutocanonizerSingleVoiceCount).toHaveBeenCalledWith(
      expect.anything(),
      3,
    );

    await userEvent.click(voice5);
    expect(h.setAutocanonizerSingleVoiceCount).toHaveBeenCalledWith(
      expect.anything(),
      5,
    );

    await userEvent.click(voice8);
    expect(h.setAutocanonizerSingleVoiceCount).toHaveBeenCalledWith(
      expect.anything(),
      8,
    );

    act(() => {
      useAppStore.setState({
        autocanonizerTrioMode: true,
        autocanonizerSingleVoiceCount: 3,
      });
    });
    expect(voice2.classList.contains("is-active")).toBe(false);
    expect(voice3.classList.contains("is-active")).toBe(true);
    expect(voice3.getAttribute("aria-pressed")).toBe("true");

    act(() => {
      useAppStore.setState({
        autocanonizerTrioMode: false,
        autocanonizerSingleVoiceCount: 8,
      });
    });
    expect(voice3.classList.contains("is-active")).toBe(false);
    expect(voice8.classList.contains("is-active")).toBe(true);
    await userEvent.click(voice2);
    expect(h.setAutocanonizerSingleVoiceCount).toHaveBeenCalledWith(
      expect.anything(),
      2,
    );

    act(() => {
      useAppStore.setState({ autocanonizerMixEnabled: true });
    });
    expect(document.getElementById("canonizer-single-voice-group")).toBeNull();
  });

  it("exposes Song Sync mode in the mode selector and renders its loop toggle", async () => {
    act(() => {
      useAppStore.setState({ playMode: "songsync" });
    });
    render(<VizTop />);
    const songsyncOption = Array.from(
      document.querySelectorAll<HTMLOptionElement>("#play-mode-select option"),
    ).find((opt) => opt.value === "songsync");
    expect(songsyncOption).toBeDefined();
    expect(document.getElementById("songsync-loop")).not.toBeNull();
    expect(document.getElementById("multi-track-mix-toggle")).toBeNull();
  });

  it("shows Karaoke and Lyrics toggles in single-track jukebox mode when allow_lyrics is enabled", async () => {
    act(() => {
      useAppStore.setState({
        playMode: "jukebox",
        multiTrackEnabled: false,
        audioLoaded: true,
        analysisLoaded: true,
        appConfig: {
          allow_user_upload: false,
          allow_user_url: false,
          allow_lyrics: true,
        },
        lyricsKaraokeEnabled: false,
        lyricsPanelOpen: false,
      });
    });

    render(<VizTop />);
    const karaokeBtn = document.getElementById("lyrics-karaoke-toggle")!;
    const panelBtn = document.getElementById("lyrics-panel-toggle")!;
    expect(karaokeBtn).not.toBeNull();
    expect(panelBtn).not.toBeNull();
    expect(karaokeBtn.getAttribute("aria-pressed")).toBe("false");
    expect(panelBtn.getAttribute("aria-pressed")).toBe("false");

    await userEvent.click(karaokeBtn);
    await userEvent.click(panelBtn);
    expect(useAppStore.getState().lyricsKaraokeEnabled).toBe(true);
    expect(useAppStore.getState().lyricsPanelOpen).toBe(true);
  });

  it("shows Karaoke and Lyrics toggles in single-song autocanonizer mode but hides them in 2-song mix", () => {
    act(() => {
      useAppStore.setState({
        playMode: "autocanonizer",
        autocanonizerMixEnabled: false,
        audioLoaded: true,
        analysisLoaded: true,
        appConfig: {
          allow_user_upload: false,
          allow_user_url: false,
          allow_lyrics: true,
        },
      });
    });

    render(<VizTop />);
    expect(document.getElementById("lyrics-karaoke-toggle")).not.toBeNull();
    expect(document.getElementById("lyrics-panel-toggle")).not.toBeNull();

    act(() => {
      useAppStore.setState({ autocanonizerMixEnabled: true });
    });
    expect(document.getElementById("lyrics-karaoke-toggle")).toBeNull();
    expect(document.getElementById("lyrics-panel-toggle")).toBeNull();
  });

  it("renders #viz-description hidden initially, reveals on switch, and fades out after 3.5s", () => {
    vi.useFakeTimers();
    try {
      h.getCount.mockReturnValue(VISUALIZATION_LABELS.length);
      const waveformIdx = VISUALIZATION_LABELS.indexOf("Waveform");
      const metroIdx = VISUALIZATION_LABELS.indexOf("Metro");
      act(() => {
        useAppStore.setState({
          playMode: "jukebox",
          activeVizIndex: waveformIdx,
          audioLoaded: true,
          analysisLoaded: true,
          multiTrackEnabled: false,
        });
      });

      render(<VizTop />);
      const desc = document.getElementById("viz-description");
      expect(desc).not.toBeNull();
      expect(desc!.textContent).toBe(getVisualizationDescription(waveformIdx));
      expect(desc!.classList.contains("is-visible")).toBe(false);

      // Switching visualizations temporarily shows the tooltip, then fades out after 3.5s.
      act(() => {
        useAppStore.setState({ activeVizIndex: metroIdx });
      });
      expect(document.getElementById("viz-description")!.textContent).toBe(
        getVisualizationDescription(metroIdx),
      );
      expect(
        document.getElementById("viz-description")!.classList.contains("is-visible"),
      ).toBe(true);

      act(() => {
        vi.advanceTimersByTime(3500);
      });
      expect(
        document.getElementById("viz-description")!.classList.contains("is-visible"),
      ).toBe(false);

      // Switches to multi-track description when multi-track mixing is active.
      act(() => {
        useAppStore.setState({ multiTrackEnabled: true });
      });
      expect(document.getElementById("viz-description")!.textContent).toBe(
        MULTI_TRACK_VISUALIZATION_DESCRIPTION,
      );
      expect(
        document.getElementById("viz-description")!.classList.contains("is-visible"),
      ).toBe(true);

      // Hides when audio is not loaded.
      act(() => {
        useAppStore.setState({ audioLoaded: false });
      });
      expect(document.getElementById("viz-description")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("groups #viz-select options into sorted 2D and 3D sections", async () => {
    h.getCount.mockReturnValue(VISUALIZATION_LABELS.length);
    render(<VizTop />);
    const select = document.getElementById("viz-select") as HTMLSelectElement;
    const groups = Array.from(select.querySelectorAll("optgroup"));
    expect(groups.map((g) => g.label)).toEqual(["2D", "3D"]);

    const labels2D = Array.from(groups[0].querySelectorAll("option")).map(
      (opt) => opt.textContent,
    );
    const labels3D = Array.from(groups[1].querySelectorAll("option")).map(
      (opt) => opt.textContent,
    );
    expect(labels2D).toEqual([...labels2D].sort());
    expect(labels3D).toEqual(["Globe", "Helix", "Manifold", "Orrery", "Ridge", "Torus"]);

    const helixIdx = VISUALIZATION_LABELS.indexOf("Helix");
    await userEvent.selectOptions(select, String(helixIdx));
    expect(h.trackEvent).toHaveBeenCalledWith("select_viz", { viz: "Helix" });
    expect(h.setActiveVisualization).toHaveBeenCalledWith(helixIdx);
  });

  it("renders Reset View when dirty and 3D camera selector when a 3D layout is active", async () => {
    h.getCount.mockReturnValue(VISUALIZATION_LABELS.length);
    const helixIdx = VISUALIZATION_LABELS.indexOf("Helix");
    act(() => {
      useAppStore.setState({
        playMode: "jukebox",
        activeVizIndex: 1,
        vizViewportDirty: false,
        audioLoaded: true,
        analysisLoaded: true,
        multiTrackEnabled: false,
      });
    });

    render(<VizTop />);
    expect(document.getElementById("viz-reset-view")).toBeNull();
    expect(document.getElementById("viz-3d-camera-select")).toBeNull();

    act(() => {
      useAppStore.setState({
        activeVizIndex: helixIdx,
        vizViewportDirty: true,
      });
    });

    const resetBtn = document.getElementById("viz-reset-view")!;
    const camSelect = document.getElementById(
      "viz-3d-camera-select",
    ) as HTMLSelectElement;
    expect(resetBtn).not.toBeNull();
    expect(camSelect).not.toBeNull();

    await userEvent.click(resetBtn);
    expect(h.resetVisualizationViewport).toHaveBeenCalledTimes(1);

    await userEvent.selectOptions(camSelect, "follow");
    expect(h.updateVisualPreferences).toHaveBeenCalledWith({
      threeDCameraMode: "follow",
    });
  });

  it("renders a separate #multi-track-viz-select dropdown when mixing songs and enables 3D camera controls for 3D mix views", async () => {
    h.getCount.mockReturnValue(VISUALIZATION_LABELS.length);
    h.getMultiTrackCount.mockReturnValue(MULTI_TRACK_VISUALIZATION_LABELS.length);

    act(() => {
      useAppStore.setState({
        playMode: "jukebox",
        activeVizIndex: 1,
        activeMultiTrackVizIndex: 0,
        audioLoaded: true,
        analysisLoaded: true,
        multiTrackEnabled: true,
      });
    });

    render(<VizTop />);
    expect(document.getElementById("viz-select")).toBeNull();
    const multiSelect = document.getElementById(
      "multi-track-viz-select",
    ) as HTMLSelectElement;
    expect(multiSelect).not.toBeNull();
    const groups = Array.from(multiSelect.querySelectorAll("optgroup"));
    expect(groups.map((g) => g.label)).toEqual(["2D", "3D"]);
    expect(
      Array.from(groups[0].querySelectorAll("option")).map((o) => o.textContent),
    ).toEqual([
      "Chord Wheel",
      "Highway",
      "Lanes",
      "Matrix",
      "Multi-Highway",
      "Turntables",
    ]);
    expect(
      Array.from(groups[1].querySelectorAll("option")).map((o) => o.textContent),
    ).toEqual(["Acoustic Cloud", "Orrery"]);
    expect(document.getElementById("viz-3d-camera-select")).toBeNull();

    const orreryIdx = MULTI_TRACK_VISUALIZATION_LABELS.indexOf("Orrery");
    await userEvent.selectOptions(multiSelect, String(orreryIdx));
    expect(h.trackEvent).toHaveBeenCalledWith("select_multi_viz", {
      viz: "Orrery",
    });
    expect(h.setActiveMultiTrackVisualization).toHaveBeenCalledWith(orreryIdx);

    act(() => {
      useAppStore.setState({ activeMultiTrackVizIndex: orreryIdx });
    });
    expect(document.getElementById("viz-3d-camera-select")).not.toBeNull();

    act(() => {
      useAppStore.setState({ multiTrackEnabled: false });
    });
    expect(document.getElementById("multi-track-viz-select")).toBeNull();
    expect(document.getElementById("viz-select")).not.toBeNull();
  });

  it("renders a separate #songsync-viz-select dropdown and #viz-reset-view button in songsync mode", async () => {
    h.getSongSyncVizCount.mockReturnValue(SONG_SYNC_VISUALIZATION_LABELS.length);

    act(() => {
      useAppStore.setState({
        playMode: "songsync",
        activeSongSyncVizIndex: 0,
        vizViewportDirty: true,
      });
    });

    render(<VizTop />);
    expect(document.getElementById("viz-select")).toBeNull();
    expect(document.getElementById("multi-track-viz-select")).toBeNull();

    const syncSelect = document.getElementById(
      "songsync-viz-select",
    ) as HTMLSelectElement;
    expect(syncSelect).not.toBeNull();
    expect(Array.from(syncSelect.options).map((o) => o.textContent)).toEqual([
      "DTW Warp",
      "Energy Horizons",
      "Lanes",
      "Multi-Highway",
      "Sync Rings",
    ]);

    const resetBtn = document.getElementById("viz-reset-view");
    expect(resetBtn).not.toBeNull();
    await userEvent.click(resetBtn!);
    expect(h.resetVisualizationViewport).toHaveBeenCalledTimes(1);

    const highwayIdx = SONG_SYNC_VISUALIZATION_LABELS.indexOf("Multi-Highway");
    await userEvent.selectOptions(syncSelect, String(highwayIdx));
    expect(h.trackEvent).toHaveBeenCalledWith("select_songsync_viz", {
      viz: "Multi-Highway",
    });
    expect(h.setActiveSongSyncVisualization).toHaveBeenCalledWith(highwayIdx);

    act(() => {
      useAppStore.setState({ activeSongSyncVizIndex: highwayIdx });
    });
    expect(document.getElementById("viz-description")?.textContent).toBe(
      getSongSyncVisualizationDescription(highwayIdx),
    );
  });

  it("renders #autocanonizer-viz-select and #viz-reset-view in autocanonizer mode", async () => {
    h.getAutocanonizerVizCount.mockReturnValue(
      AUTOCANONIZER_VISUALIZATION_LABELS.length,
    );

    act(() => {
      useAppStore.setState({
        playMode: "autocanonizer",
        activeAutocanonizerVizIndex: 0,
        vizViewportDirty: true,
      });
    });

    render(<VizTop />);
    expect(document.getElementById("viz-select")).toBeNull();
    expect(document.getElementById("songsync-viz-select")).toBeNull();

    const canonSelect = document.getElementById(
      "autocanonizer-viz-select",
    ) as HTMLSelectElement;
    expect(canonSelect).not.toBeNull();
    expect(Array.from(canonSelect.options).map((o) => o.textContent)).toEqual([
      "Canon Offset",
      "Canon Rings",
      "Classic",
      "Counterpoint Loom",
      "Harmony Mandala",
      "Piano Roll",
      "Soundscape",
      "Stereo Soundstage",
      "Tape Loop",
      "Voice Lanes",
      "Waveform",
      "Manifold",
    ]);

    const resetBtn = document.getElementById("viz-reset-view");
    expect(resetBtn).not.toBeNull();
    await userEvent.click(resetBtn!);
    expect(h.resetVisualizationViewport).toHaveBeenCalledTimes(1);

    const lanesIdx = AUTOCANONIZER_VISUALIZATION_LABELS.indexOf("Voice Lanes");
    await userEvent.selectOptions(canonSelect, String(lanesIdx));
    expect(h.trackEvent).toHaveBeenCalledWith("select_autocanonizer_viz", {
      viz: "Voice Lanes",
    });
    expect(h.setActiveAutocanonizerVisualization).toHaveBeenCalledWith(lanesIdx);

    act(() => {
      useAppStore.setState({ activeAutocanonizerVizIndex: lanesIdx });
    });
    expect(document.getElementById("viz-description")?.textContent).toBe(
      getAutocanonizerVisualizationDescription(lanesIdx),
    );
    expect(document.getElementById("viz-3d-camera-select")).toBeNull();

    // Selecting 3D Manifold in Autocanonizer reveals the 3D camera mode selector.
    const manifoldIdx = AUTOCANONIZER_VISUALIZATION_LABELS.indexOf("Manifold");
    act(() => {
      useAppStore.setState({ activeAutocanonizerVizIndex: manifoldIdx });
    });
    expect(document.getElementById("viz-3d-camera-select")).not.toBeNull();
  });
});
