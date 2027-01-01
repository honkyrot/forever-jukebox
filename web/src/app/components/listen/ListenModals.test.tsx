import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  applyExtrasChanges,
  applyTuningChanges,
  getExtrasFormValues,
  getTuningFormValues,
  hasNonDefaultTuning,
  resetTuningDefaults,
  type ExtrasFormValues,
  type TuningFormValues,
} from "../../playback";
import { useAppStore } from "../../store";
import {
  clearPlaylist,
  movePlaylistIndex,
  removePlaylistIndex,
  selectPlaylistIndex,
} from "../../playlist-actions";
import { InfoModal } from "./InfoModal";
import { PlaylistModal } from "./PlaylistModal";
import { TuningModal } from "./TuningModal";
import { getAppContext } from "../../runtime";

vi.mock("../../playback", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../playback")>();
  return {
    ...actual,
    getTuningFormValues: vi.fn(),
    hasNonDefaultTuning: vi.fn(),
    applyTuningChanges: vi.fn(),
    getExtrasFormValues: vi.fn(),
    applyExtrasChanges: vi.fn(),
    resetTuningDefaults: vi.fn(),
    resetExtrasDefaults: vi.fn(),
  };
});
vi.mock("../../playlist-actions", () => ({
  selectPlaylistIndex: vi.fn(),
  removePlaylistIndex: vi.fn(),
  movePlaylistIndex: vi.fn(),
  clearPlaylist: vi.fn(),
}));
vi.mock("../../runtime", () => ({
  getAppContext: vi.fn(() => ({})),
}));

const TUNING_FORM: TuningFormValues = {
  threshold: 45,
  computedThreshold: 45,
  maxBranches: 4,
  minProbPct: 18,
  maxProbPct: 50,
  rampPct: 10,
  justBackwards: false,
  minLongBranchPercent: 0,
  removeSequentialBranches: false,
  highlightAnchorBranch: false,
};

const EXTRAS_FORM: ExtrasFormValues = {
  bringItHomeMode: false,
  branchStatsEnabled: false,
  customAnchorEnabled: false,
  audioMode: "off",
  audioIntensity: 100,
};

beforeEach(() => {
  vi.mocked(getAppContext).mockReturnValue(
    {} as ReturnType<typeof getAppContext>,
  );
  (getTuningFormValues as Mock).mockReturnValue({ ...TUNING_FORM });
  (getExtrasFormValues as Mock).mockReturnValue({ ...EXTRAS_FORM });
  (hasNonDefaultTuning as Mock).mockReturnValue(false);
  (applyTuningChanges as Mock).mockImplementation((_ctx, form) => ({
    ...form,
    computedThreshold: 47,
  }));
  (applyExtrasChanges as Mock).mockReturnValue({
    branchStatsChanged: false,
    audioModeChanged: true,
  });
  act(() => {
    useAppStore.setState({
      tuningModalOpen: false,
      tuningModalTab: "tuning",
      infoModalOpen: false,
      settingsModalOpen: false,
      playlistModalOpen: false,
      playMode: "jukebox",
      multiTrackEnabled: false,
      crossTrackOnly: true,
      coverSyncEnabled: false,
      timeSignatureBranchingEnabled: false,
      timeSignatureBranchMode: "overwrite",
      timeSignatureNumerator: 4,
      timeSignatureDenominator: 4,
      timeSignatureTrackOffsets: [],
      timeSignatureSimilarityRestrictEnabled: false,
      timeSignatureSimilarityNumerator: 4,
      timeSignatureSimilarityDenominator: 4,
      bpmBarEnabled: true,
      bpmBarStyle: "pulse",
      bpmBarTimeSignatureMode: "auto",
      bpmBarNumerator: 4,
      bpmBarDenominator: 4,
      bpmBarBeatOffset: 0,
      metronomeEnabled: false,
      metronomeVolumePct: 100,
      autocanonizerBarLockEnabled: false,
      autocanonizerPhraseMatchEnabled: false,
      autocanonizerBarLockBeatsPerBar: 4,
      autocanonizerPhraseBars: 4,
      autocanonizerLocalQualityGateEnabled: false,
      autocanonizerTempoSpreadEnabled: false,
      autocanonizerStaggeredRoundEnabled: false,
      autocanonizerRoundStepBars: 4,
      tempoSyncEnabled: true,
      normalizeVolumeEnabled: true,
      postMixNormalizeVolumeEnabled: false,
      mixTrackGainsPct: [],
      playlist: { tracks: [], currentIndex: -1 },
      vizData: null,
      tuningModalOverlay: false,
      metronomeDetectedBeatsPerBar: 4,
      sleepTimer: { configuredDurationMs: null, endTimeMs: null, remainingMs: 0 },
      trackInfo: {
        durationText: "00:03:21",
        totalBeats: 321,
        branchCount: 42,
        deletedCount: 3,
      },
    });
  });
});

afterEach(() => {
  cleanup();
});

describe("TuningModal", () => {
  it("snapshots the form on open and applies changes immediately", async () => {
    render(<TuningModal />);
    act(() => {
      useAppStore.setState({ tuningModalOpen: true });
    });
    expect(getTuningFormValues).toHaveBeenCalled();
    expect(document.getElementById("tuning-modal")?.className).toBe(
      "modal inline-modal open",
    );
    expect(document.getElementById("threshold-val")?.textContent).toBe("45");
    expect(document.getElementById("computed-threshold")?.textContent).toBe(
      "45",
    );
    expect(document.getElementById("min-jump-distance-val")?.textContent).toBe(
      "Any distance",
    );

    const slider = document.getElementById("threshold") as HTMLInputElement;
    fireEvent.change(slider, { target: { value: "50" } });
    expect(applyTuningChanges).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ threshold: 50, minProbPct: 18 }),
    );
    // apply returns updated values which re-render the form
    expect(document.getElementById("computed-threshold")?.textContent).toBe(
      "47",
    );
  });

  it("maps minimum jump distance slider checkpoints into the form", async () => {
    render(<TuningModal />);
    act(() => {
      useAppStore.setState({ tuningModalOpen: true });
    });
    const slider = document.getElementById(
      "min-jump-distance",
    ) as HTMLInputElement;
    fireEvent.change(slider, { target: { value: "3" } });
    expect(document.getElementById("min-jump-distance-val")?.textContent).toBe(
      ">20% of track",
    );
    expect(applyTuningChanges).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ minLongBranchPercent: 20 }),
    );
  });

  it("renders the Advanced max-branches slider (1-512) and applies changes", () => {
    render(<TuningModal />);
    act(() => {
      useAppStore.setState({ tuningModalOpen: true });
    });

    const section = document.getElementById("tuning-panel-advanced");
    expect(section).not.toBeNull();
    const slider = document.getElementById("max-branches") as HTMLInputElement;
    expect(slider).not.toBeNull();
    expect(slider.min).toBe("1");
    expect(slider.max).toBe("512");
    expect(document.getElementById("max-branches-val")?.textContent).toBe("4");

    fireEvent.change(slider, { target: { value: "16" } });
    expect(applyTuningChanges).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ maxBranches: 16 }),
    );
  });

  it("shows tuning, visuals, and extras together in jukebox mode", () => {
    render(<TuningModal />);
    act(() => {
      useAppStore.setState({ tuningModalOpen: true });
    });
    expect(document.getElementById("tuning-title-text")?.textContent).toBe(
      "Tuning",
    );
    expect(
      document.getElementById("tuning-panel-extras")?.classList.contains(
        "hidden",
      ),
    ).toBe(false);
    expect(document.getElementById("tuning-panel-visuals")).not.toBeNull();
  });

  it("hides the extras section outside jukebox mode", () => {
    act(() => {
      useAppStore.setState({
        tuningModalOpen: true,
        playMode: "autocanonizer",
      });
    });
    render(<TuningModal />);
    expect(
      document.getElementById("tuning-panel-extras")?.classList.contains(
        "hidden",
      ),
    ).toBe(true);
    expect(document.getElementById("tuning-panel-autocanonizer")).not.toBeNull();
    expect(document.getElementById("tuning-title-text")?.textContent).toBe(
      "Tuning",
    );
  });

  it("renders the Autocanonizer 4/4 bar lock and phrase matching controls only in autocanonizer mode", async () => {
    const setAlignmentTuning = vi.fn();
    vi.mocked(getAppContext).mockReturnValue({
      autocanonizer: { setAlignmentTuning },
      engine: {
        updateConfig: vi.fn(),
        rebuildGraph: vi.fn(),
        getGraphState: vi.fn(() => null),
        getVisualizationData: vi.fn(() => null),
        getPredictedJumps: vi.fn(() => []),
      },
      player: { getDuration: vi.fn(() => 0) },
    } as unknown as ReturnType<typeof getAppContext>);

    render(<TuningModal />);
    act(() => {
      useAppStore.setState({ tuningModalOpen: true, playMode: "jukebox" });
    });
    expect(document.getElementById("tuning-panel-autocanonizer")).toBeNull();

    act(() => {
      useAppStore.setState({ playMode: "autocanonizer" });
    });
    const section = document.getElementById("tuning-panel-autocanonizer");
    expect(section).not.toBeNull();
    expect(document.getElementById("autocanonizer-beats-per-bar")).toBeNull();

    const barLockCheckbox = document.getElementById(
      "autocanonizer-bar-lock-enabled",
    ) as HTMLInputElement;
    await userEvent.click(barLockCheckbox);
    expect(useAppStore.getState().autocanonizerBarLockEnabled).toBe(true);
    expect(setAlignmentTuning).toHaveBeenLastCalledWith({
      barLockEnabled: true,
      phraseMatchEnabled: false,
      beatsPerBar: 4,
      phraseBars: 4,
      localQualityGateEnabled: false,
      tempoSpreadEnabled: false,
      staggeredRoundEnabled: false,
      roundStepBars: 4,
    });

    const beatsSelect = document.getElementById(
      "autocanonizer-beats-per-bar",
    ) as HTMLSelectElement;
    expect(beatsSelect).not.toBeNull();
    expect(document.getElementById("autocanonizer-phrase-bars")).toBeNull();

    const phraseCheckbox = document.getElementById(
      "autocanonizer-phrase-match-enabled",
    ) as HTMLInputElement;
    await userEvent.click(phraseCheckbox);
    expect(useAppStore.getState().autocanonizerPhraseMatchEnabled).toBe(true);
    const phraseBarsSelect = document.getElementById(
      "autocanonizer-phrase-bars",
    ) as HTMLSelectElement;
    expect(phraseBarsSelect).not.toBeNull();
    expect(
      document.getElementById("autocanonizer-phrase-summary")?.textContent,
    ).toBe("4 bars (16 beats)");

    await userEvent.selectOptions(beatsSelect, "3");
    await userEvent.selectOptions(phraseBarsSelect, "8");
    expect(useAppStore.getState().autocanonizerBarLockBeatsPerBar).toBe(3);
    expect(useAppStore.getState().autocanonizerPhraseBars).toBe(8);
    expect(
      document.getElementById("autocanonizer-phrase-summary")?.textContent,
    ).toBe("8 bars (24 beats)");
    expect(setAlignmentTuning).toHaveBeenLastCalledWith({
      barLockEnabled: true,
      phraseMatchEnabled: true,
      beatsPerBar: 3,
      phraseBars: 8,
      localQualityGateEnabled: false,
      tempoSpreadEnabled: false,
      staggeredRoundEnabled: false,
      roundStepBars: 4,
    });

    const similarityModeRadio = document.getElementById(
      "autocanonizer-mode-similarity",
    ) as HTMLInputElement;
    const staggeredModeRadio = document.getElementById(
      "autocanonizer-mode-staggered",
    ) as HTMLInputElement;
    expect(similarityModeRadio.checked).toBe(true);
    expect(staggeredModeRadio.checked).toBe(false);

    // Verify mode tooltips (2) + similarity modifier tooltips (4) = 6 total.
    expect(section!.querySelectorAll(".tuning-help-tip")).toHaveLength(6);
    await userEvent.click(
      document.getElementById("autocanonizer-local-quality-gate-enabled")!,
    );
    await userEvent.click(
      document.getElementById("autocanonizer-tempo-spread-enabled")!,
    );
    await userEvent.click(staggeredModeRadio);
    expect(useAppStore.getState().autocanonizerLocalQualityGateEnabled).toBe(
      true,
    );
    expect(useAppStore.getState().autocanonizerTempoSpreadEnabled).toBe(true);
    expect(useAppStore.getState().autocanonizerStaggeredRoundEnabled).toBe(
      true,
    );

    // Staggered round hides similarity-only controls while keeping tempo-zone lock + round step + beats/bar.
    expect(document.getElementById("autocanonizer-bar-lock-enabled")).toBeNull();
    expect(
      document.getElementById("autocanonizer-phrase-match-enabled"),
    ).toBeNull();
    expect(
      document.getElementById("autocanonizer-local-quality-gate-enabled"),
    ).toBeNull();
    expect(document.getElementById("autocanonizer-phrase-bars")).toBeNull();
    expect(
      document.getElementById("autocanonizer-tempo-spread-enabled"),
    ).not.toBeNull();
    expect(
      document.getElementById("autocanonizer-beats-per-bar"),
    ).not.toBeNull();
    expect(section!.querySelectorAll(".tuning-help-tip")).toHaveLength(3);

    const roundStepSelect = document.getElementById(
      "autocanonizer-round-step-bars",
    ) as HTMLSelectElement;
    expect(roundStepSelect).not.toBeNull();
    await userEvent.selectOptions(roundStepSelect, "2");
    expect(
      document.getElementById("autocanonizer-round-summary")?.textContent,
    ).toBe("2 bars (6 beats)");
    expect(setAlignmentTuning).toHaveBeenLastCalledWith({
      barLockEnabled: true,
      phraseMatchEnabled: true,
      beatsPerBar: 3,
      phraseBars: 8,
      localQualityGateEnabled: true,
      tempoSpreadEnabled: true,
      staggeredRoundEnabled: true,
      roundStepBars: 2,
    });

    // Switching back to Similarity matching restores previous checkbox states intact.
    await userEvent.click(similarityModeRadio);
    expect(useAppStore.getState().autocanonizerStaggeredRoundEnabled).toBe(
      false,
    );
    expect(
      (
        document.getElementById(
          "autocanonizer-bar-lock-enabled",
        ) as HTMLInputElement
      ).checked,
    ).toBe(true);
    expect(
      (
        document.getElementById(
          "autocanonizer-phrase-match-enabled",
        ) as HTMLInputElement
      ).checked,
    ).toBe(true);
    expect(
      (
        document.getElementById(
          "autocanonizer-local-quality-gate-enabled",
        ) as HTMLInputElement
      ).checked,
    ).toBe(true);
    expect(
      (
        document.getElementById(
          "autocanonizer-tempo-spread-enabled",
        ) as HTMLInputElement
      ).checked,
    ).toBe(true);
  });

  it("applies extras immediately without closing the panel", async () => {
    render(<TuningModal />);
    act(() => {
      useAppStore.setState({ tuningModalOpen: true });
    });
    await userEvent.click(screen.getByLabelText("Nightcore"));
    expect(applyExtrasChanges).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ audioMode: "nightcore" }),
    );
    expect(useAppStore.getState().tuningModalOpen).toBe(true);
  });

  it("shows the intensity slider only for modes that support it", async () => {
    render(<TuningModal />);
    act(() => {
      useAppStore.setState({ tuningModalOpen: true, tuningModalTab: "extras" });
    });
    expect(document.getElementById("audio-intensity")).toBeNull();

    await userEvent.click(screen.getByLabelText("Nightcore"));
    expect(document.getElementById("audio-intensity")).not.toBeNull();

    await userEvent.click(screen.getByLabelText("8-Bit"));
    const eightBitSlider = document.getElementById(
      "audio-intensity",
    ) as HTMLInputElement | null;
    expect(eightBitSlider).not.toBeNull();
    fireEvent.change(eightBitSlider!, { target: { value: "135" } });
    expect(applyExtrasChanges).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ audioMode: "eight_bit", audioIntensity: 135 }),
    );

    await userEvent.click(screen.getByLabelText("LoFi"));
    expect(document.getElementById("audio-intensity")).toBeNull();
  });

  it("detaches Metronome from Audio Modes and merges it into the BPM bar panel", async () => {
    const setMetronomeVolumePct = vi.fn();
    const setBeatsPerBarOverride = vi.fn();
    const setBeatOffset = vi.fn();
    const enable = vi.fn();
    const disable = vi.fn();
    vi.mocked(getAppContext).mockReturnValue({
      metronomeOverlay: {
        setMetronomeVolumePct,
        setBeatsPerBarOverride,
        setBeatOffset,
        enable,
        disable,
      },
      engine: {
        updateConfig: vi.fn(),
        rebuildGraph: vi.fn(),
        getGraphState: vi.fn(() => null),
        getVisualizationData: vi.fn(() => null),
        getPredictedJumps: vi.fn(() => []),
      },
      player: { getDuration: vi.fn(() => 0) },
    } as unknown as ReturnType<typeof getAppContext>);

    act(() => {
      useAppStore.setState({
        bpmBarEnabled: true,
        bpmBarTimeSignatureMode: "off",
        metronomeEnabled: false,
        metronomeVolumePct: 100,
      });
    });

    render(<TuningModal />);
    act(() => {
      useAppStore.setState({ tuningModalOpen: true, tuningModalTab: "extras" });
    });

    expect(document.getElementById("audio-mode-metronome")).toBeNull();
    expect(document.getElementById("metronome-volume")).toBeNull();
    expect(document.getElementById("bpm-bar-beat-offset")).toBeNull();

    const metronomeToggle = document.getElementById(
      "bpm-bar-metronome-toggle",
    ) as HTMLInputElement;
    expect(metronomeToggle).not.toBeNull();

    await userEvent.click(metronomeToggle);
    expect(useAppStore.getState().metronomeEnabled).toBe(true);
    // Turning on metronome while BPM bar time signature is "off" switches it to "auto".
    expect(useAppStore.getState().bpmBarTimeSignatureMode).toBe("auto");
    expect(enable).toHaveBeenCalled();
    expect(document.getElementById("metronome-volume")).not.toBeNull();
    expect(document.getElementById("bpm-bar-beat-offset")).not.toBeNull();

    fireEvent.change(document.getElementById("metronome-volume")!, {
      target: { value: "145" },
    });
    expect(useAppStore.getState().metronomeVolumePct).toBe(145);
    expect(setMetronomeVolumePct).toHaveBeenLastCalledWith(145);

    // Turning off Show BPM bar disables Metronome as well.
    await userEvent.click(document.getElementById("bpm-bar-toggle")!);
    expect(useAppStore.getState().bpmBarEnabled).toBe(false);
    expect(useAppStore.getState().metronomeEnabled).toBe(false);
    expect(disable).toHaveBeenCalled();
  });

  it("syncs BPM bar time signature and beat offset with similarity restriction and forces panel on when BPM bar is off", () => {
    const updateConfig = vi.fn();
    const rebuildGraph = vi.fn();
    vi.mocked(getAppContext).mockReturnValue({
      engine: {
        updateConfig,
        rebuildGraph,
        getGraphState: vi.fn(() => null),
        getVisualizationData: vi.fn(() => null),
        getPredictedJumps: vi.fn(() => []),
      },
      player: { getDuration: vi.fn(() => 0) },
    } as unknown as ReturnType<typeof getAppContext>);

    act(() => {
      useAppStore.setState({
        tuningModalOpen: true,
        playMode: "jukebox",
        multiTrackEnabled: false,
        bpmBarEnabled: true,
        bpmBarTimeSignatureMode: "custom",
        bpmBarNumerator: 3,
        bpmBarDenominator: 4,
        bpmBarBeatOffset: 2,
        timeSignatureTrackOffsets: [],
      });
    });

    render(<TuningModal />);
    fireEvent.click(
      document.getElementById("time-signature-similarity-restrict-enabled")!,
    );

    expect(useAppStore.getState().timeSignatureSimilarityRestrictEnabled).toBe(true);
    expect(useAppStore.getState().timeSignatureSimilarityNumerator).toBe(3);
    expect(useAppStore.getState().timeSignatureSimilarityDenominator).toBe(4);
    expect(useAppStore.getState().timeSignatureTrackOffsets).toEqual([2]);
    expect(updateConfig).toHaveBeenLastCalledWith(
      expect.objectContaining({
        timeSignatureSimilarityRestrict: true,
        timeSignatureSimilarityNumerator: 3,
        timeSignatureSimilarityDenominator: 4,
        timeSignatureTrackOffsets: [2],
      }),
    );

    // Disabling Show BPM bar keeps the time signature fraction & beat offset visible
    // while hiding BPM bar visual style and Metronome toggle.
    fireEvent.click(document.getElementById("bpm-bar-toggle")!);
    expect(useAppStore.getState().bpmBarEnabled).toBe(false);
    expect(document.getElementById("bpm-bar-time-sig-controls")).not.toBeNull();
    expect(document.getElementById("bpm-bar-style")).toBeNull();
    expect(document.getElementById("bpm-bar-metronome-toggle")).toBeNull();
    expect(document.getElementById("bpm-bar-numerator")).not.toBeNull();
    expect(document.getElementById("bpm-bar-beat-offset")).not.toBeNull();
  });

  it("resets intensity for a new mode and restores it when reselecting the opened mode", async () => {
    (getExtrasFormValues as Mock).mockReturnValue({
      ...EXTRAS_FORM,
      audioMode: "nightcore",
      audioIntensity: 130,
    });
    render(<TuningModal />);
    act(() => {
      useAppStore.setState({ tuningModalOpen: true, tuningModalTab: "extras" });
    });
    expect(document.getElementById("audio-intensity-val")?.textContent).toBe(
      "130%",
    );

    await userEvent.click(screen.getByLabelText("Vaporwave"));
    expect(document.getElementById("audio-intensity-val")?.textContent).toBe(
      "100%",
    );

    await userEvent.click(screen.getByLabelText("Nightcore"));
    expect(document.getElementById("audio-intensity-val")?.textContent).toBe(
      "130%",
    );
  });

  it("applies the adjusted intensity from the slider", async () => {
    render(<TuningModal />);
    act(() => {
      useAppStore.setState({ tuningModalOpen: true, tuningModalTab: "extras" });
    });
    await userEvent.click(screen.getByLabelText("Nightcore"));
    const slider = document.getElementById(
      "audio-intensity",
    ) as HTMLInputElement;
    fireEvent.change(slider, { target: { value: "130" } });
    expect(applyExtrasChanges).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ audioMode: "nightcore", audioIntensity: 130 }),
    );
  });

  it("resets tuning and extras while keeping the panel open", async () => {
    (hasNonDefaultTuning as Mock).mockReturnValue(true);
    render(<TuningModal />);
    act(() => {
      useAppStore.setState({ tuningModalOpen: true });
    });
    await userEvent.click(document.getElementById("tuning-reset")!);
    expect(resetTuningDefaults).toHaveBeenCalled();
    expect(useAppStore.getState().tuningModalOpen).toBe(true);
  });

  it("hides reset when nothing differs from defaults", () => {
    render(<TuningModal />);
    act(() => {
      useAppStore.setState({ tuningModalOpen: true });
    });
    expect(document.getElementById("tuning-reset")).toBeNull();
  });

  it("shows tuning reset while the form differs from what was applied", () => {
    render(<TuningModal />);
    act(() => {
      useAppStore.setState({ tuningModalOpen: true });
    });
    const slider = document.getElementById("threshold") as HTMLInputElement;
    fireEvent.change(slider, { target: { value: "60" } });
    expect(document.getElementById("tuning-reset")).not.toBeNull();
    fireEvent.change(slider, { target: { value: "45" } });
    expect(document.getElementById("tuning-reset")).toBeNull();
  });

  it("renders Pitch Based coloring and updates store and localStorage", async () => {
    localStorage.removeItem("visualEffectMode");
    render(<TuningModal />);
    act(() => {
      useAppStore.setState({ tuningModalOpen: true });
    });
    const pitchRadio = document.getElementById(
      "use-pitch-colors",
    ) as HTMLInputElement | null;
    expect(pitchRadio).not.toBeNull();
    await userEvent.click(screen.getByLabelText("Pitch Based"));
    expect(useAppStore.getState().visualPreferences.visualEffectMode).toBe("4");
    expect(localStorage.getItem("visualEffectMode")).toBe("4");
  });

  it("does not show tuning reset for the sticky anchor highlight", async () => {
    render(<TuningModal />);
    act(() => {
      useAppStore.setState({ tuningModalOpen: true });
    });
    await userEvent.click(document.getElementById("highlight-anchor-branch")!);
    expect(document.getElementById("tuning-reset")).toBeNull();
  });

  it("shows extras reset for applied or selected extras but not branch stats", async () => {
    render(<TuningModal />);
    act(() => {
      useAppStore.setState({ tuningModalOpen: true, tuningModalTab: "extras" });
    });
    await userEvent.click(document.getElementById("extras-enabled")!);
    expect(document.getElementById("tuning-reset")).toBeNull();
    await userEvent.click(document.getElementById("bring-home-enabled")!);
    expect(document.getElementById("tuning-reset")).not.toBeNull();
    await userEvent.click(document.getElementById("bring-home-enabled")!);
    await userEvent.click(screen.getByLabelText("Daycore"));
    expect(document.getElementById("tuning-reset")).not.toBeNull();
  });

  it("shows extras reset when an audio mode is already applied", () => {
    (getExtrasFormValues as Mock).mockReturnValue({
      ...EXTRAS_FORM,
      audioMode: "daycore",
    });
    render(<TuningModal />);
    act(() => {
      useAppStore.setState({ tuningModalOpen: true, tuningModalTab: "extras" });
    });
    expect(document.getElementById("tuning-reset")).not.toBeNull();
  });

  it("does not expose sleep timer controls", () => {
    render(<TuningModal />);
    act(() => {
      useAppStore.setState({ tuningModalOpen: true });
    });
    expect(document.getElementById("sleep-timer-open")).toBeNull();
  });

  it("shows BPM bar and Metronome controls in autocanonizer mode", () => {
    act(() => {
      useAppStore.setState({
        tuningModalOpen: true,
        playMode: "autocanonizer",
        bpmBarEnabled: true,
        metronomeEnabled: true,
      });
    });
    render(<TuningModal />);
    expect(document.getElementById("tuning-panel-visuals")).not.toBeNull();
    expect(document.getElementById("tuning-panel-tuning")).toBeNull();
    expect(document.getElementById("bpm-bar-toggle")).not.toBeNull();
    expect(document.getElementById("bpm-bar-metronome-toggle")).not.toBeNull();
    expect(document.getElementById("instrumental-branching-enabled")).toBeNull();
  });

  it("shows Song Sync controls and BPM bar when playMode is songsync", () => {
    act(() => {
      useAppStore.setState({
        tuningModalOpen: true,
        playMode: "songsync",
        bpmBarEnabled: true,
        songSyncMasterTrackIndex: 0,
        songSyncTracks: [
          {
            title: "JP Version",
            color: "#4cc9f0",
            duration: 240,
            gainPct: 100,
            pan: 0,
            muted: false,
            solo: false,
            beatOffset: 0,
          },
          {
            title: "EN Version",
            color: "#51cf66",
            duration: 120,
            gainPct: 100,
            pan: 0,
            muted: false,
            solo: false,
            beatOffset: 0,
          },
        ],
      });
    });
    render(<TuningModal />);
    expect(document.getElementById("tuning-panel-songsync")).not.toBeNull();
    expect(document.getElementById("tuning-panel-tuning")).toBeNull();
    expect(document.getElementById("songsync-master-track")).not.toBeNull();
    expect(document.getElementById("songsync-track-mute-1")).not.toBeNull();
    expect(document.getElementById("bpm-bar-toggle")).not.toBeNull();
  });

  it("hides Multi Tuning when not actively in a multi-song mix, even with 2+ playlist tracks", () => {
    act(() => {
      useAppStore.setState({
        tuningModalOpen: true,
        multiTrackEnabled: false,
        playlist: {
          tracks: [
            { id: "a", sourceType: "youtube", title: "Song A", artist: "A", duration: null },
            { id: "b", sourceType: "youtube", title: "Song B", artist: "B", duration: null },
          ],
          currentIndex: 0,
        },
      });
    });
    render(<TuningModal />);
    expect(document.getElementById("tuning-panel-multi")).toBeNull();
    expect(document.getElementById("cross-track-only")).toBeNull();
    expect(document.getElementById("cover-sync-enabled")).toBeNull();
    expect(document.getElementById("tempo-sync-enabled")).toBeNull();
    expect(document.getElementById("normalize-volume-enabled")).toBeNull();
    expect(document.getElementById("post-mix-normalize-volume-enabled")).toBeNull();
    expect(document.getElementById("cross-threshold")).toBeNull();
    expect(document.getElementById("mix-track-gain-0")).toBeNull();
    expect((document.getElementById("threshold") as HTMLInputElement).disabled).toBe(false);
  });

  it("renders Multi Tuning with all multi-track controls and cross-branch similarity slider when in a mix", () => {
    (getTuningFormValues as Mock).mockReturnValue({
      ...TUNING_FORM,
      crossThreshold: 35,
      computedCrossThreshold: 35,
    });
    act(() => {
      useAppStore.setState({
        tuningModalOpen: true,
        multiTrackEnabled: true,
        crossTrackOnly: true,
        playlist: {
          tracks: [
            { id: "a", sourceType: "youtube", title: "Song A", artist: "A", duration: null },
            { id: "b", sourceType: "youtube", title: "Song B", artist: "B", duration: null },
          ],
          currentIndex: 0,
        },
      });
    });
    render(<TuningModal />);

    expect(document.getElementById("tuning-panel-multi")).not.toBeNull();
    expect(document.getElementById("cross-track-only")).not.toBeNull();
    expect(document.getElementById("cover-sync-enabled")).not.toBeNull();
    expect(document.getElementById("tempo-sync-enabled")).not.toBeNull();
    expect(document.getElementById("normalize-volume-enabled")).not.toBeNull();
    expect(document.getElementById("post-mix-normalize-volume-enabled")).not.toBeNull();
    const gain0 = document.getElementById("mix-track-gain-0") as HTMLInputElement;
    const gain1 = document.getElementById("mix-track-gain-1") as HTMLInputElement;
    expect(gain0).not.toBeNull();
    expect(gain1).not.toBeNull();
    expect(gain0.min).toBe("0");
    expect(gain0.max).toBe("200");
    expect(gain1.min).toBe("0");
    expect(gain1.max).toBe("200");
    expect(document.getElementById("cross-threshold-val")?.textContent).toBe("35");
    expect(document.getElementById("computed-cross-threshold")?.textContent).toBe("35");
    expect((document.getElementById("threshold") as HTMLInputElement).disabled).toBe(true);

    const getTuningCallsBeforeVolume = (getTuningFormValues as Mock).mock.calls.length;
    fireEvent.change(gain1, { target: { value: "200" } });
    expect(document.getElementById("mix-track-gain-1-val")?.textContent).toBe("200%");
    expect(useAppStore.getState().mixTrackGainsPct).toEqual([100, 200]);
    expect((getTuningFormValues as Mock).mock.calls.length).toBe(
      getTuningCallsBeforeVolume,
    );

    const crossSlider = document.getElementById("cross-threshold") as HTMLInputElement;
    fireEvent.change(crossSlider, { target: { value: "42" } });
    expect(applyTuningChanges).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ crossThreshold: 42, threshold: 45 }),
    );

    act(() => {
      useAppStore.setState({ crossTrackOnly: false });
    });
    expect((document.getElementById("threshold") as HTMLInputElement).disabled).toBe(false);
  });

  it("renders Multi Tuning time-signature branching controls and updates numerator/per-track offsets live", () => {
    const updateConfig = vi.fn();
    const rebuildGraph = vi.fn();
    vi.mocked(getAppContext).mockReturnValue({
      engine: {
        updateConfig,
        rebuildGraph,
        getVisualizationData: vi.fn(() => null),
        getGraphState: vi.fn(() => null),
      },
      player: {
        getDuration: vi.fn(() => 0),
      },
    } as unknown as ReturnType<typeof getAppContext>);

    act(() => {
      useAppStore.setState({
        tuningModalOpen: true,
        multiTrackEnabled: false,
        playlist: {
          tracks: [
            { id: "a", sourceType: "youtube", title: "Song A", artist: "A", duration: null },
            { id: "b", sourceType: "youtube", title: "Song B", artist: "B", duration: null },
          ],
          currentIndex: 0,
        },
      });
    });
    render(<TuningModal />);
    expect(document.getElementById("time-signature-branching-enabled")).toBeNull();

    act(() => {
      useAppStore.setState({ multiTrackEnabled: true });
    });
    const toggle = document.getElementById(
      "time-signature-branching-enabled",
    ) as HTMLInputElement;
    expect(toggle).not.toBeNull();
    expect(document.getElementById("multi-time-sig-controls")).toBeNull();

    fireEvent.click(toggle);

    expect(useAppStore.getState().timeSignatureBranchingEnabled).toBe(true);
    expect(document.getElementById("multi-time-sig-controls")).not.toBeNull();
    expect((document.getElementById("threshold") as HTMLInputElement).disabled).toBe(true);
    expect((document.getElementById("cross-threshold") as HTMLInputElement).disabled).toBe(true);
    expect((document.getElementById("cross-track-only") as HTMLInputElement).disabled).toBe(false);
    act(() => {
      useAppStore.setState({ crossTrackOnly: false });
    });
    expect((document.getElementById("threshold") as HTMLInputElement).disabled).toBe(false);
    expect((document.getElementById("cross-threshold") as HTMLInputElement).disabled).toBe(true);
    expect(document.getElementById("time-signature-step-beats")?.textContent).toBe(
      "Every 4 beats",
    );
    expect(document.getElementById("time-signature-track-offset-0")).not.toBeNull();
    expect(document.getElementById("time-signature-track-offset-1")).not.toBeNull();
    expect(updateConfig).toHaveBeenLastCalledWith(
      expect.objectContaining({ timeSignatureBranching: true }),
    );
    expect(rebuildGraph).toHaveBeenCalledTimes(1);

    const numeratorInput = document.getElementById(
      "time-signature-numerator",
    ) as HTMLInputElement;
    fireEvent.change(numeratorInput, { target: { value: "8" } });
    expect(useAppStore.getState().timeSignatureNumerator).toBe(8);
    expect(document.getElementById("time-signature-step-beats")?.textContent).toBe(
      "Every 8 beats",
    );
    expect(rebuildGraph).toHaveBeenCalledTimes(2);

    const incTrack2 = document.getElementById(
      "time-signature-track-offset-inc-1",
    ) as HTMLButtonElement;
    fireEvent.click(incTrack2);
    expect(useAppStore.getState().timeSignatureTrackOffsets).toEqual([0, 1]);
    expect(
      (
        document.getElementById(
          "time-signature-track-offset-1",
        ) as HTMLInputElement
      ).value,
    ).toBe("1");
    expect(updateConfig).toHaveBeenLastCalledWith({
      timeSignatureTrackOffsets: [0, 1],
    });
    expect(rebuildGraph).toHaveBeenCalledTimes(3);

    // Switching to combine mode keeps Cross Branch Similarity Threshold enabled.
    const modeSelect = document.getElementById(
      "time-signature-branch-mode",
    ) as HTMLSelectElement;
    expect(modeSelect).not.toBeNull();
    expect(modeSelect.value).toBe("overwrite");
    fireEvent.change(modeSelect, { target: { value: "combine" } });
    expect(useAppStore.getState().timeSignatureBranchMode).toBe("combine");
    expect(
      (document.getElementById("cross-threshold") as HTMLInputElement).disabled,
    ).toBe(false);
    expect(updateConfig).toHaveBeenLastCalledWith({
      timeSignatureBranchMode: "combine",
    });
    expect(rebuildGraph).toHaveBeenCalledTimes(4);

    // Enabling independent similarity bar-restriction exposes its own 4/4 grid controls
    // and keeps them separate from the auto-create grid (e.g. 4/2).
    const restrictToggle = document.getElementById(
      "time-signature-similarity-restrict-enabled",
    ) as HTMLInputElement;
    expect(restrictToggle).not.toBeNull();
    fireEvent.click(restrictToggle);
    expect(useAppStore.getState().timeSignatureSimilarityRestrictEnabled).toBe(
      true,
    );
    expect(
      document.getElementById("multi-time-sig-restrict-controls"),
    ).not.toBeNull();
    expect(
      document.getElementById("time-signature-similarity-step-beats")
        ?.textContent,
    ).toBe("Every 4 beats");
    const autoDenSelect = document.getElementById(
      "time-signature-denominator",
    ) as HTMLSelectElement;
    fireEvent.change(autoDenSelect, { target: { value: "2" } });
    expect(
      document.getElementById("time-signature-step-beats")?.textContent,
    ).toBe("Every 16 beats");
    expect(
      document.getElementById("time-signature-similarity-step-beats")
        ?.textContent,
    ).toBe("Every 4 beats");
  });

  it("configures BPM bar time signature under Visuals and persists per-song offset to localStorage", () => {
    localStorage.clear();
    act(() => {
      useAppStore.setState({
        tuningModalOpen: true,
        bpmBarEnabled: true,
        lastTrackId: "song-a",
      });
    });
    render(<TuningModal />);

    const modeSelect = document.getElementById(
      "bpm-bar-time-sig-mode",
    ) as HTMLSelectElement;
    const styleSelect = document.getElementById(
      "bpm-bar-style",
    ) as HTMLSelectElement;
    expect(styleSelect).not.toBeNull();
    expect(styleSelect.value).toBe("pulse");
    expect(modeSelect).not.toBeNull();
    expect(modeSelect.value).toBe("auto");
    expect(document.getElementById("bpm-bar-numerator")).toBeNull();
    expect(document.getElementById("bpm-bar-beat-offset")).not.toBeNull();

    fireEvent.change(modeSelect, { target: { value: "custom" } });
    expect(useAppStore.getState().bpmBarTimeSignatureMode).toBe("custom");
    expect(localStorage.getItem("fj-bpm-bar-ts-mode")).toBe("custom");
    expect(document.getElementById("bpm-bar-step-beats")?.textContent).toBe(
      "4 segments",
    );

    fireEvent.change(styleSelect, { target: { value: "smooth" } });
    expect(useAppStore.getState().bpmBarStyle).toBe("smooth");
    expect(localStorage.getItem("fj-bpm-bar-style")).toBe("smooth");
    expect(document.getElementById("bpm-bar-step-beats")?.textContent).toBe(
      "4 beats",
    );

    fireEvent.change(styleSelect, { target: { value: "smooth-pulse" } });
    expect(useAppStore.getState().bpmBarStyle).toBe("smooth-pulse");
    expect(localStorage.getItem("fj-bpm-bar-style")).toBe("smooth-pulse");
    expect(document.getElementById("bpm-bar-step-beats")?.textContent).toBe(
      "4 beats",
    );

    const denSelect = document.getElementById(
      "bpm-bar-denominator",
    ) as HTMLSelectElement;
    fireEvent.change(denSelect, { target: { value: "2" } });
    expect(useAppStore.getState().bpmBarDenominator).toBe(2);
    expect(localStorage.getItem("fj-bpm-bar-ts-den")).toBe("2");
    expect(document.getElementById("bpm-bar-step-beats")?.textContent).toBe(
      "8 beats",
    );

    const incBtn = document.getElementById(
      "bpm-bar-beat-offset-inc",
    ) as HTMLButtonElement;
    fireEvent.click(incBtn);
    expect(useAppStore.getState().bpmBarBeatOffset).toBe(1);
    expect(localStorage.getItem("fj-bpm-bar-ts-offset")).toBe(
      JSON.stringify({ "song-a": 1 }),
    );

    const toggle = document.getElementById("bpm-bar-toggle") as HTMLInputElement;
    fireEvent.click(toggle);
    expect(document.getElementById("bpm-bar-time-sig-controls")).toBeNull();
  });

  it("renders similarity bar restriction and beat offset in single-track jukebox mode", () => {
    const updateConfig = vi.fn();
    const rebuildGraph = vi.fn();
    vi.mocked(getAppContext).mockReturnValue({
      engine: {
        updateConfig,
        rebuildGraph,
        getGraphState: vi.fn(() => null),
        getVisualizationData: vi.fn(() => null),
        getPredictedJumps: vi.fn(() => []),
      },
      player: { getDuration: vi.fn(() => 0) },
    } as unknown as ReturnType<typeof getAppContext>);

    act(() => {
      useAppStore.setState({
        tuningModalOpen: true,
        playMode: "jukebox",
        multiTrackEnabled: false,
      });
    });
    render(<TuningModal />);

    expect(
      document.getElementById("time-signature-branching-enabled"),
    ).toBeNull();
    const restrictToggle = document.getElementById(
      "time-signature-similarity-restrict-enabled",
    ) as HTMLInputElement;
    expect(restrictToggle).not.toBeNull();

    fireEvent.click(restrictToggle);
    expect(useAppStore.getState().timeSignatureSimilarityRestrictEnabled).toBe(
      true,
    );
    expect(
      document.getElementById("time-signature-similarity-step-beats")
        ?.textContent,
    ).toBe("Every 4 beats");
    expect(
      document.getElementById("time-signature-track-offset-0"),
    ).not.toBeNull();

    const incBtn = document.getElementById(
      "time-signature-track-offset-inc-0",
    ) as HTMLButtonElement;
    fireEvent.click(incBtn);
    expect(useAppStore.getState().timeSignatureTrackOffsets).toEqual([1]);
    expect(updateConfig).toHaveBeenLastCalledWith({
      timeSignatureTrackOffsets: [1],
    });
    expect(rebuildGraph).toHaveBeenCalledTimes(2);
  });

  it("toggles upcoming branch lookahead, persists count without seed UI or tuning reset", async () => {
    localStorage.clear();
    const predicted = [
      { fromIndex: 1, toIndex: 5, edgeId: 10 },
      { fromIndex: 6, toIndex: 2, edgeId: 11 },
      { fromIndex: 3, toIndex: 8, edgeId: 12 },
      { fromIndex: 9, toIndex: 4, edgeId: 13 },
    ];
    const getPredictedJumps = vi.fn((count: number) =>
      predicted.slice(0, count),
    );
    const setPredictedJumps = vi.fn();
    vi.mocked(getAppContext).mockReturnValue({
      engine: { getPredictedJumps },
      jukebox: { setPredictedJumps },
    } as unknown as ReturnType<typeof getAppContext>);

    act(() => {
      useAppStore.setState({
        tuningModalOpen: true,
        branchLookaheadEnabled: false,
        branchLookaheadCount: 3,
      });
    });
    render(<TuningModal />);

    const toggle = document.getElementById(
      "branch-lookahead-toggle",
    ) as HTMLInputElement;
    expect(toggle).not.toBeNull();
    expect(toggle.checked).toBe(false);
    expect(document.getElementById("branch-lookahead-count")).toBeNull();
    expect(screen.queryByLabelText(/seed/i)).toBeNull();

    await userEvent.click(toggle);
    expect(useAppStore.getState().branchLookaheadEnabled).toBe(true);
    expect(localStorage.getItem("fj-branch-lookahead-enabled")).toBe("1");
    expect(getPredictedJumps).toHaveBeenCalledWith(3);
    expect(setPredictedJumps).toHaveBeenLastCalledWith(predicted.slice(0, 3));
    expect(document.getElementById("tuning-reset")).toBeNull();

    const countSlider = document.getElementById(
      "branch-lookahead-count",
    ) as HTMLInputElement;
    expect(countSlider).not.toBeNull();
    expect(countSlider.min).toBe("1");
    expect(countSlider.max).toBe("8");
    fireEvent.change(countSlider, { target: { value: "4" } });
    expect(useAppStore.getState().branchLookaheadCount).toBe(4);
    expect(localStorage.getItem("fj-branch-lookahead-count")).toBe("4");
    expect(document.getElementById("branch-lookahead-count-val")?.textContent).toBe("4");
    expect(getPredictedJumps).toHaveBeenLastCalledWith(4);
    expect(setPredictedJumps).toHaveBeenLastCalledWith(predicted.slice(0, 4));
    expect(document.getElementById("tuning-reset")).toBeNull();

    await userEvent.click(toggle);
    expect(useAppStore.getState().branchLookaheadEnabled).toBe(false);
    expect(setPredictedJumps).toHaveBeenLastCalledWith([]);
    expect(document.getElementById("branch-lookahead-count")).toBeNull();
  });

  it("toggles 2D follow seek bar camera and adjusts its zoom slider under Visuals", async () => {
    const setVisualPreferences = vi.fn();
    vi.mocked(getAppContext).mockReturnValue({
      jukebox: { setVisualPreferences },
    } as unknown as ReturnType<typeof getAppContext>);

    act(() => {
      useAppStore.setState({
        tuningModalOpen: true,
        playMode: "jukebox",
        visualPreferences: {
          ...useAppStore.getState().visualPreferences,
          followPlayhead2D: false,
          followPlayhead2DZoom: 2.4,
        },
      });
    });
    render(<TuningModal />);

    const followToggle = document.getElementById(
      "follow-playhead-2d",
    ) as HTMLInputElement;
    expect(followToggle).not.toBeNull();
    expect(followToggle.checked).toBe(false);
    expect(document.getElementById("follow-playhead-2d-zoom")).toBeNull();

    await userEvent.click(followToggle);
    expect(useAppStore.getState().visualPreferences.followPlayhead2D).toBe(true);
    expect(localStorage.getItem("followPlayhead2D")).toBe("true");
    expect(setVisualPreferences).toHaveBeenLastCalledWith(
      expect.objectContaining({ followPlayhead2D: true }),
    );

    const zoomSlider = document.getElementById(
      "follow-playhead-2d-zoom",
    ) as HTMLInputElement;
    expect(zoomSlider).not.toBeNull();
    fireEvent.change(zoomSlider, { target: { value: "3.2" } });
    expect(useAppStore.getState().visualPreferences.followPlayhead2DZoom).toBe(
      3.2,
    );
    expect(localStorage.getItem("followPlayhead2DZoom")).toBe("3.2");
    expect(
      document.getElementById("follow-playhead-2d-zoom-val")?.textContent,
    ).toBe("3.2×");

    const orientToggle = document.getElementById(
      "follow-playhead-2d-orient",
    ) as HTMLInputElement;
    expect(orientToggle).not.toBeNull();
    expect(orientToggle.checked).toBe(false);
    await userEvent.click(orientToggle);
    expect(
      useAppStore.getState().visualPreferences.followPlayhead2DOrient,
    ).toBe(true);
    expect(localStorage.getItem("followPlayhead2DOrient")).toBe("true");

    const threeDZoomSlider = document.getElementById(
      "three-d-camera-zoom",
    ) as HTMLInputElement;
    expect(threeDZoomSlider).not.toBeNull();
    fireEvent.change(threeDZoomSlider, { target: { value: "2.2" } });
    expect(useAppStore.getState().visualPreferences.threeDCameraZoom).toBe(2.2);
    expect(localStorage.getItem("threeDCameraZoom")).toBe("2.2");
    expect(
      document.getElementById("three-d-camera-zoom-val")?.textContent,
    ).toBe("2.2×");

    // BPM bar and Background audio visualizer toggles live in their labeled subpanel headers.
    expect(
      document
        .getElementById("audio-visualizer-toggle")
        ?.closest(".visuals-subpanel-header"),
    ).not.toBeNull();
    expect(
      document
        .getElementById("bpm-bar-toggle")
        ?.closest(".visuals-subpanel-header"),
    ).not.toBeNull();

    await userEvent.click(followToggle);
    expect(useAppStore.getState().visualPreferences.followPlayhead2D).toBe(
      false,
    );
    expect(document.getElementById("follow-playhead-2d-zoom")).toBeNull();
    expect(document.getElementById("follow-playhead-2d-orient")).toBeNull();
  });

  it("prompts to re-analyze when choosing 2x/4x on a 1x track and switches immediately once analyzed", async () => {
    const setVisualPreferences = vi.fn();
    vi.mocked(getAppContext).mockReturnValue({
      jukebox: { setVisualPreferences },
    } as unknown as ReturnType<typeof getAppContext>);

    act(() => {
      useAppStore.setState({
        tuningModalOpen: true,
        playMode: "jukebox",
        lastJobId: "job-123",
        trackVisualSubdivisions: 1,
        visualPreferences: {
          ...useAppStore.getState().visualPreferences,
          visualDensity: 1,
          subBeatSnap: false,
        },
      });
    });
    render(<TuningModal />);

    const densitySelect = document.getElementById(
      "visual-density",
    ) as HTMLSelectElement;
    expect(densitySelect).not.toBeNull();
    expect(densitySelect.value).toBe("1");
    expect(document.getElementById("sub-beat-snap")).toBeNull();
    expect(document.getElementById("visual-density-reanalyze-prompt")).toBeNull();
    expect(document.getElementById("visual-density-reanalyze-now")).not.toBeNull();

    // Selecting 4x on a 1x track prompts to re-analyze instead of enabling 4x immediately.
    fireEvent.change(densitySelect, { target: { value: "4" } });
    expect(document.getElementById("visual-density-reanalyze-prompt")).not.toBeNull();
    expect(document.getElementById("visual-density-reanalyze-now")).toBeNull();
    expect(document.getElementById("visual-density-reanalyze-confirm")).not.toBeNull();
    expect(document.getElementById("sub-beat-snap")).toBeNull();
    expect(useAppStore.getState().visualPreferences.visualDensity).toBe(1);

    // Canceling restores 1x without re-analyzing.
    await userEvent.click(
      document.getElementById("visual-density-reanalyze-cancel")!,
    );
    expect(document.getElementById("visual-density-reanalyze-prompt")).toBeNull();

    // Once the track has 4x visual_subbeats data, switching to 4x works immediately and unlocks sub-beat snap.
    act(() => {
      useAppStore.setState({ trackVisualSubdivisions: 4 });
    });
    fireEvent.change(densitySelect, { target: { value: "4" } });
    expect(document.getElementById("visual-density-reanalyze-prompt")).toBeNull();
    expect(useAppStore.getState().visualPreferences.visualDensity).toBe(4);
    expect(localStorage.getItem("visualDensity")).toBe("4");
    expect(setVisualPreferences).toHaveBeenLastCalledWith(
      expect.objectContaining({ visualDensity: 4 }),
    );

    const subSnapToggle = document.getElementById(
      "sub-beat-snap",
    ) as HTMLInputElement;
    expect(subSnapToggle).not.toBeNull();
    expect(subSnapToggle.checked).toBe(false);

    await userEvent.click(subSnapToggle);
    expect(useAppStore.getState().visualPreferences.subBeatSnap).toBe(true);
    expect(localStorage.getItem("subBeatSnap")).toBe("true");
    expect(setVisualPreferences).toHaveBeenLastCalledWith(
      expect.objectContaining({ subBeatSnap: true }),
    );

    fireEvent.change(densitySelect, { target: { value: "1" } });
    expect(document.getElementById("sub-beat-snap")).toBeNull();
  });

  it("toggles live audio normalization and 2x/4x visual detail in Autocanonizer mode and syncs both engines", async () => {
    const setPostMixNormalization = vi.fn();
    const setAudioNormalization = vi.fn();
    const setVisualPreferences = vi.fn();
    const setAutocanonizerVisualPreferences = vi.fn();
    vi.mocked(getAppContext).mockReturnValue({
      player: { setPostMixNormalization },
      jukebox: { setVisualPreferences },
      autocanonizer: {
        setAudioNormalization,
        setVisualPreferences: setAutocanonizerVisualPreferences,
        setLock2DViewport: vi.fn(),
      },
    } as unknown as ReturnType<typeof getAppContext>);

    act(() => {
      useAppStore.setState({
        tuningModalOpen: true,
        playMode: "autocanonizer",
        audioNormalizationEnabled: false,
        trackVisualSubdivisions: 4,
        visualPreferences: {
          ...useAppStore.getState().visualPreferences,
          visualDensity: 1,
          subBeatSnap: false,
        },
      });
    });
    render(<TuningModal />);

    const normToggle = document.getElementById(
      "audio-normalization-toggle",
    ) as HTMLInputElement;
    expect(normToggle).not.toBeNull();
    expect(normToggle.checked).toBe(false);

    await userEvent.click(normToggle);
    expect(useAppStore.getState().audioNormalizationEnabled).toBe(true);
    expect(localStorage.getItem("audioNormalizationEnabled")).toBe("true");
    expect(setPostMixNormalization).toHaveBeenCalledWith(true);
    expect(setAudioNormalization).toHaveBeenCalledWith(true);

    const densitySelect = document.getElementById(
      "visual-density",
    ) as HTMLSelectElement;
    expect(densitySelect).not.toBeNull();
    fireEvent.change(densitySelect, { target: { value: "2" } });
    expect(setAutocanonizerVisualPreferences).toHaveBeenLastCalledWith(
      expect.objectContaining({ visualDensity: 2 }),
    );
    const subSnap = document.getElementById(
      "sub-beat-snap",
    ) as HTMLInputElement;
    expect(subSnap).not.toBeNull();
    await userEvent.click(subSnap);
    expect(setAutocanonizerVisualPreferences).toHaveBeenLastCalledWith(
      expect.objectContaining({ subBeatSnap: true }),
    );
  });

  it("renders as an overlay dialog with backdrop and Escape close when tuningModalOverlay is enabled", async () => {
    render(<TuningModal />);
    act(() => {
      useAppStore.setState({
        tuningModalOpen: true,
        tuningModalOverlay: true,
      });
    });

    const modal = document.getElementById("tuning-modal")!;
    expect(modal.className).toBe("modal open");
    expect(modal.getAttribute("aria-modal")).toBe("true");

    await userEvent.click(modal);
    expect(useAppStore.getState().tuningModalOpen).toBe(false);

    act(() => {
      useAppStore.setState({ tuningModalOpen: true });
    });
    expect(modal.className).toBe("modal open");
    await userEvent.keyboard("{Escape}");
    expect(useAppStore.getState().tuningModalOpen).toBe(false);
  });

  it("defers the overlay tuning dialog while Settings is open", () => {
    render(<TuningModal />);
    act(() => {
      useAppStore.setState({
        tuningModalOpen: true,
        tuningModalOverlay: true,
        settingsModalOpen: true,
      });
    });

    const modal = document.getElementById("tuning-modal")!;
    expect(modal.className).toBe("modal");

    act(() => {
      useAppStore.setState({ settingsModalOpen: false });
    });
    expect(modal.className).toBe("modal open");
  });
});

describe("InfoModal", () => {
  it("renders track info from the store", () => {
    act(() => {
      useAppStore.setState({ infoModalOpen: true });
    });
    render(<InfoModal />);
    expect(document.getElementById("info-duration")?.textContent).toBe(
      "00:03:21",
    );
    expect(document.getElementById("info-beats")?.textContent).toBe("321");
    expect(document.getElementById("info-branches")?.textContent).toBe("42");
    expect(document.getElementById("info-deleted-branches")?.textContent).toBe(
      "3",
    );
    expect(screen.getByText("Keyboard commands")).toBeTruthy();
  });
});

describe("PlaylistModal", () => {
  const tracks = [
    { id: "a", sourceType: "youtube" as const, title: "Song A", artist: "A", duration: null },
    { id: "b", sourceType: "youtube" as const, title: "Song B", artist: "B", duration: null },
  ];

  it("lets the current track be picked again when its load failed", () => {
    act(() => {
      useAppStore.setState({
        playlistModalOpen: true,
        playlist: { tracks, currentIndex: 0 },
        lastTrackId: "a",
        audioLoaded: false,
        analysisLoaded: false,
        loadingStep: null,
      });
    });
    render(<PlaylistModal />);
    const selectButtons =
      document.querySelectorAll<HTMLButtonElement>(".playlist-select");
    expect(selectButtons[0].disabled).toBe(false);
    const removeButtons =
      document.querySelectorAll<HTMLButtonElement>(".playlist-remove");
    expect(removeButtons[0].disabled).toBe(true);
  });

  it("renders tracks and delegates select/remove/clear", async () => {
    act(() => {
      useAppStore.setState({
        playlistModalOpen: true,
        playlist: { tracks, currentIndex: 0 },
        audioLoaded: true,
        analysisLoaded: true,
      });
    });
    render(<PlaylistModal />);
    const items = document.querySelectorAll(".playlist-item");
    expect(items).toHaveLength(2);
    expect(items[0].classList.contains("is-current")).toBe(true);
    const selectButtons =
      document.querySelectorAll<HTMLButtonElement>(".playlist-select");
    expect(selectButtons[0].disabled).toBe(true);
    await userEvent.click(selectButtons[1]);
    expect(selectPlaylistIndex).toHaveBeenCalledWith(1);
    await userEvent.click(screen.getByLabelText("Remove Song B"));
    expect(removePlaylistIndex).toHaveBeenCalledWith(1);
    await userEvent.click(document.getElementById("playlist-clear")!);
    expect(clearPlaylist).toHaveBeenCalled();
  });

  it("shows the empty state and disables clear", () => {
    act(() => {
      useAppStore.setState({
        playlistModalOpen: true,
        playlist: { tracks: [], currentIndex: -1 },
      });
    });
    render(<PlaylistModal />);
    expect(document.getElementById("playlist-list")?.textContent).toBe(
      "No playlist yet.",
    );
    expect(
      (document.getElementById("playlist-clear") as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("moves a track with the arrow keys and keeps focus on its handle", async () => {
    vi.mocked(movePlaylistIndex).mockReset();
    vi.mocked(movePlaylistIndex).mockImplementation(() => {
      useAppStore.setState({
        playlist: { tracks: [tracks[1], tracks[0]], currentIndex: 1 },
      });
    });
    act(() => {
      useAppStore.setState({
        playlistModalOpen: true,
        playlist: { tracks, currentIndex: 0 },
      });
    });
    render(<PlaylistModal />);
    screen.getByLabelText("Reorder Song A").focus();
    await userEvent.keyboard("{ArrowUp}");
    expect(movePlaylistIndex).not.toHaveBeenCalled();
    await userEvent.keyboard("{ArrowDown}");

    expect(movePlaylistIndex).toHaveBeenCalledWith(0, 1);
    const handles = document.querySelectorAll(".playlist-drag-handle");
    expect(handles[1].getAttribute("aria-label")).toBe("Reorder Song A");
    expect(document.activeElement).toBe(handles[1]);
    vi.mocked(movePlaylistIndex).mockReset();
  });

  it("keeps the artist line for a track without an artist", () => {
    act(() => {
      useAppStore.setState({
        playlistModalOpen: true,
        playlist: { tracks: [tracks[0], { ...tracks[1], artist: "" }], currentIndex: 0 },
      });
    });
    render(<PlaylistModal />);
    const artists = document.querySelectorAll(".playlist-item-artist");
    expect(artists[1].textContent).toBe("\u00a0");
  });

  describe("dragging a handle", () => {
    const rowPitch = 50;

    // jsdom has no PointerEvent, so fired pointer events would lack pointerId and isPrimary.
    class TestPointerEvent extends MouseEvent {
      pointerId: number;
      isPrimary: boolean;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
        this.isPrimary = init.isPrimary ?? false;
      }
    }

    beforeEach(() => {
      vi.stubGlobal("PointerEvent", TestPointerEvent);
      vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(
        function (this: HTMLElement) {
          const parent = this.parentElement;
          return parent ? Array.from(parent.children).indexOf(this) * rowPitch : 0;
        },
      );
      HTMLElement.prototype.setPointerCapture = vi.fn();
      vi.mocked(movePlaylistIndex).mockClear();
      act(() => {
        useAppStore.setState({
          playlistModalOpen: true,
          playlist: { tracks, currentIndex: 0 },
        });
      });
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      delete (HTMLElement.prototype as Partial<HTMLElement>).setPointerCapture;
    });

    function dragHandle(label: string, deltaY: number) {
      const handle = screen.getByLabelText(label);
      fireEvent.pointerDown(handle, { pointerId: 1, isPrimary: true, button: 0, clientY: 100 });
      fireEvent.pointerMove(handle, { pointerId: 1, isPrimary: true, clientY: 100 + deltaY });
      return handle;
    }

    it("moves the track to the slot it is dropped on", () => {
      render(<PlaylistModal />);
      const handle = dragHandle("Reorder Song A", rowPitch);
      expect(document.querySelector(".playlist-item.is-dragging")).not.toBeNull();
      fireEvent.pointerUp(handle, { pointerId: 1, isPrimary: true, clientY: 150 });

      expect(movePlaylistIndex).toHaveBeenCalledWith(0, 1);
      expect(document.querySelector(".playlist-item.is-dragging")).toBeNull();
    });

    it("snaps back without moving when the drag is cancelled", () => {
      render(<PlaylistModal />);
      const handle = dragHandle("Reorder Song B", -rowPitch);
      fireEvent.pointerCancel(handle, { pointerId: 1, isPrimary: true });

      expect(movePlaylistIndex).not.toHaveBeenCalled();
      expect(document.querySelector(".playlist-item.is-dragging")).toBeNull();
    });

    it("scrolls the list while the pointer rests near its bottom edge", () => {
      const frames: FrameRequestCallback[] = [];
      vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
        frames.push(callback);
        return frames.length;
      });
      vi.stubGlobal("cancelAnimationFrame", vi.fn());
      render(<PlaylistModal />);
      const wrap = document.getElementById("playlist-list")!;
      let scrollTop = 0;
      Object.defineProperty(wrap, "scrollTop", {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = value;
        },
      });
      vi.spyOn(wrap, "getBoundingClientRect").mockReturnValue(
        { top: 0, bottom: 150 } as DOMRect,
      );
      // 130 sits 20px into the 40px bottom edge, so each frame scrolls 5px.
      dragHandle("Reorder Song A", 30);
      const row = () => document.querySelector<HTMLElement>(".playlist-item.is-dragging")!;
      expect(row().style.transform).toBe("translateY(30px)");
      act(() => {
        frames[frames.length - 1](0);
      });

      expect(scrollTop).toBe(5);
      expect(row().style.transform).toBe("translateY(35px)");
    });

    it("drops nothing when the modal closes mid-drag", () => {
      render(<PlaylistModal />);
      const handle = dragHandle("Reorder Song A", rowPitch);
      act(() => {
        useAppStore.setState({ playlistModalOpen: false });
      });
      fireEvent.pointerUp(handle, { pointerId: 1, isPrimary: true, clientY: 150 });

      expect(movePlaylistIndex).not.toHaveBeenCalled();
    });
  });

  it("closes on Escape", async () => {
    act(() => {
      useAppStore.setState({
        playlistModalOpen: true,
        playlist: { tracks, currentIndex: 0 },
      });
    });
    render(<PlaylistModal />);
    await userEvent.keyboard("{Escape}");
    expect(useAppStore.getState().playlistModalOpen).toBe(false);
  });
});
