import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DEFAULT_TIME_SIGNATURE_BRANCH_MODE } from "@forever-jukebox/shared";
import "@/app/i18n";
import {
  TuningModal,
  type MultiTuningProps,
  type VisualsTuningProps,
} from "./TuningModal";
import type { TuneFormState } from "./tuning";
import { resolveStoredVisualPreferences } from "./visualPreferences";

const baseTuneForm: TuneFormState = {
  threshold: 30,
  computedThreshold: 30,
  crossThreshold: 30,
  computedCrossThreshold: null,
  maxBranches: 8,
  minProb: 18,
  maxProb: 50,
  ramp: 10,
  volume: 50,
  highlightAnchorBranch: false,
  justBackwards: false,
  minLongBranchPercent: 0,
  maxLongBranchPercent: 100,
  removeSequentialBranches: false,
};

const baseExtrasForm = {
  branchStatsEnabled: false,
  bringItHomeMode: false,
  customAnchorEnabled: false,
  audioMode: "off" as const,
  audioIntensity: 100,
};

function createMulti(overrides: Partial<MultiTuningProps> = {}): MultiTuningProps {
  return {
    multiTrackEnabled: false,
    mixTracks: [],
    crossTrackOnly: false,
    onCrossTrackOnlyChange: vi.fn(),
    coverSyncEnabled: false,
    onCoverSyncChange: vi.fn(),
    tempoSyncEnabled: true,
    onTempoSyncChange: vi.fn(),
    normalizeVolumeEnabled: false,
    onNormalizeVolumeChange: vi.fn(),
    postMixNormalizeVolumeEnabled: false,
    onPostMixNormalizeVolumeChange: vi.fn(),
    mixTrackGainsPct: [],
    onMixTrackGainChange: vi.fn(),
    timeSignatureBranchingEnabled: false,
    onTimeSignatureBranchingChange: vi.fn(),
    timeSignatureBranchMode: DEFAULT_TIME_SIGNATURE_BRANCH_MODE,
    onTimeSignatureBranchModeChange: vi.fn(),
    timeSignatureNumerator: 4,
    onTimeSignatureNumeratorChange: vi.fn(),
    timeSignatureDenominator: 4,
    onTimeSignatureDenominatorChange: vi.fn(),
    timeSignatureTrackOffsets: [0],
    onTimeSignatureTrackOffsetChange: vi.fn(),
    timeSignatureSimilarityRestrictEnabled: false,
    onTimeSignatureSimilarityRestrictChange: vi.fn(),
    timeSignatureSimilarityNumerator: 4,
    onTimeSignatureSimilarityNumeratorChange: vi.fn(),
    timeSignatureSimilarityDenominator: 4,
    onTimeSignatureSimilarityDenominatorChange: vi.fn(),
    ...overrides,
  };
}

function createVisuals(
  overrides: Partial<VisualsTuningProps> = {},
): VisualsTuningProps {
  return {
    visualPreferences: resolveStoredVisualPreferences(),
    onVisualPreferencesChange: vi.fn(),
    bpmBarEnabled: true,
    onBpmBarEnabledChange: vi.fn(),
    metronomeEnabled: false,
    onMetronomeEnabledChange: vi.fn(),
    metronomeVolumePct: 100,
    onMetronomeVolumeChange: vi.fn(),
    bpmBarStyle: "pulse",
    onBpmBarStyleChange: vi.fn(),
    bpmBarTimeSignatureMode: "auto",
    onBpmBarTimeSignatureModeChange: vi.fn(),
    bpmBarNumerator: 4,
    onBpmBarNumeratorChange: vi.fn(),
    bpmBarDenominator: 4,
    onBpmBarDenominatorChange: vi.fn(),
    bpmBarBeatOffset: 0,
    onBpmBarBeatOffsetChange: vi.fn(),
    branchLookaheadEnabled: false,
    onBranchLookaheadEnabledChange: vi.fn(),
    branchLookaheadCount: 4,
    onBranchLookaheadCountChange: vi.fn(),
    ...overrides,
  };
}

describe("TuningModal", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders the inline tuning dialog with tuning, visuals, extras, and advanced sections", () => {
    const onTuneFormChange = vi.fn();
    const onExtrasFormChange = vi.fn();
    const visuals = createVisuals();

    const { container } = render(
      <TuningModal
        open={true}
        playMode="jukebox"
        tuneForm={baseTuneForm}
        onTuneFormChange={onTuneFormChange}
        extrasForm={baseExtrasForm}
        onExtrasFormChange={onExtrasFormChange}
        multi={createMulti()}
        visuals={visuals}
        detectedBeatsPerBar={4}
        onClose={() => {}}
        showReset={false}
        onReset={() => {}}
      />,
    );

    const title = screen.getByRole("heading", { level: 2 }).textContent!;
    const dialog = screen.getByRole("dialog", { name: title });
    expect(dialog.getAttribute("aria-modal")).toBe("false");
    expect(container.querySelector("#tuning-panel-tuning")).not.toBeNull();
    expect(container.querySelector("#tuning-panel-visuals")).not.toBeNull();
    expect(container.querySelector("#tuning-panel-extras")).not.toBeNull();
    expect(container.querySelector("#tuning-panel-advanced")).not.toBeNull();
    expect(container.querySelector("#tuning-panel-multi")).toBeNull();

    const squareToggle = container.querySelector<HTMLInputElement>("#use-square-beats")!;
    fireEvent.click(squareToggle);
    expect(visuals.onVisualPreferencesChange).toHaveBeenCalledWith({
      useSquareBeats: true,
    });

    const justBackwards = container.querySelector<HTMLInputElement>("#just-backwards")!;
    fireEvent.click(justBackwards);
    expect(onTuneFormChange).toHaveBeenCalledWith(
      expect.objectContaining({ justBackwards: true }),
    );
  });

  it("renders Multi Tuning controls when multiTrackEnabled is true and shows reset when dirty", () => {
    const onReset = vi.fn();
    const { container } = render(
      <TuningModal
        open={true}
        playMode="jukebox"
        tuneForm={baseTuneForm}
        onTuneFormChange={() => {}}
        extrasForm={baseExtrasForm}
        onExtrasFormChange={() => {}}
        multi={createMulti({
          multiTrackEnabled: true,
          mixTracks: [{ title: "Track A" }, { title: "Track B" }],
          mixTrackGainsPct: [100, 120],
          timeSignatureTrackOffsets: [0, 0],
        })}
        visuals={createVisuals()}
        detectedBeatsPerBar={4}
        onClose={() => {}}
        showReset={true}
        onReset={onReset}
      />,
    );

    expect(container.querySelector("#tuning-panel-multi")).not.toBeNull();
    const resetBtn = container.querySelector<HTMLButtonElement>("#tuning-reset");
    expect(resetBtn).not.toBeNull();
    fireEvent.click(resetBtn!);
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it("renders Pitch Based coloring option and emits visualEffectMode '4'", () => {
    const visuals = createVisuals();
    const { container } = render(
      <TuningModal
        open={true}
        playMode="jukebox"
        tuneForm={baseTuneForm}
        onTuneFormChange={() => {}}
        extrasForm={baseExtrasForm}
        onExtrasFormChange={() => {}}
        multi={createMulti()}
        visuals={visuals}
        detectedBeatsPerBar={4}
        onClose={() => {}}
        showReset={false}
        onReset={() => {}}
      />,
    );

    const pitchRadio = container.querySelector<HTMLInputElement>(
      "#use-pitch-colors",
    );
    expect(pitchRadio).not.toBeNull();
    fireEvent.click(pitchRadio!);
    expect(visuals.onVisualPreferencesChange).toHaveBeenCalledWith({
      visualEffectMode: "4",
    });
  });

  it("renders Metronome in BPM bar panel and keeps time signature controls visible when BPM bar is off", () => {
    const visuals = createVisuals({
      bpmBarEnabled: false,
      metronomeEnabled: false,
    });
    const { container } = render(
      <TuningModal
        open={true}
        playMode="jukebox"
        tuneForm={baseTuneForm}
        onTuneFormChange={() => {}}
        extrasForm={baseExtrasForm}
        onExtrasFormChange={() => {}}
        multi={createMulti({ timeSignatureSimilarityRestrictEnabled: true })}
        visuals={visuals}
        detectedBeatsPerBar={4}
        onClose={() => {}}
        showReset={false}
        onReset={() => {}}
      />,
    );

    expect(container.querySelector("#audio-mode-metronome")).toBeNull();
    expect(container.querySelector("#bpm-bar-time-sig-controls")).not.toBeNull();
    expect(container.querySelector("#bpm-bar-style")).toBeNull();
    expect(container.querySelector("#bpm-bar-metronome-toggle")).toBeNull();
    expect(container.querySelector("#bpm-bar-numerator")).not.toBeNull();
    expect(container.querySelector("#bpm-bar-beat-offset")).not.toBeNull();
  });

  it("shows BPM bar and Metronome controls in autocanonizer mode", () => {
    const visuals = createVisuals({
      bpmBarEnabled: true,
      metronomeEnabled: true,
    });
    const { container } = render(
      <TuningModal
        open={true}
        playMode="autocanonizer"
        tuneForm={baseTuneForm}
        onTuneFormChange={() => {}}
        extrasForm={baseExtrasForm}
        onExtrasFormChange={() => {}}
        multi={createMulti()}
        visuals={visuals}
        detectedBeatsPerBar={4}
        onClose={() => {}}
        showReset={false}
        onReset={() => {}}
      />,
    );

    expect(container.querySelector("#tuning-panel-visuals")).not.toBeNull();
    expect(container.querySelector("#tuning-panel-tuning")).toBeNull();
    expect(container.querySelector("#bpm-bar-toggle")).not.toBeNull();
    expect(container.querySelector("#bpm-bar-metronome-toggle")).not.toBeNull();
    expect(container.querySelector("#instrumental-branching-enabled")).toBeNull();
  });

  it("shows Song Sync controls and BPM bar when playMode is songsync", () => {
    const onMasterTrackChange = vi.fn();
    const onTrackMutedChange = vi.fn();
    const visuals = createVisuals({ bpmBarEnabled: true });
    const { container } = render(
      <TuningModal
        open={true}
        playMode="songsync"
        tuneForm={baseTuneForm}
        onTuneFormChange={() => {}}
        extrasForm={baseExtrasForm}
        onExtrasFormChange={() => {}}
        multi={createMulti()}
        visuals={visuals}
        detectedBeatsPerBar={4}
        songSync={{
          tracks: [
            {
              title: "JP Version",
              color: "#4cc9f0",
              gainPct: 100,
              pan: 0,
              muted: false,
              solo: false,
              beatOffset: 0,
            },
            {
              title: "EN Version",
              color: "#51cf66",
              gainPct: 100,
              pan: 0,
              muted: false,
              solo: false,
              beatOffset: 0,
            },
          ],
          masterTrackIndex: 0,
          tempoSyncEnabled: true,
          normalizeVolumeEnabled: true,
          onMasterTrackChange,
          onTempoSyncChange: vi.fn(),
          onNormalizeVolumeChange: vi.fn(),
          onTrackGainChange: vi.fn(),
          onTrackPanChange: vi.fn(),
          onTrackMutedChange,
          onTrackSoloChange: vi.fn(),
          onTrackBeatOffsetChange: vi.fn(),
        }}
        onClose={() => {}}
        showReset={false}
        onReset={() => {}}
      />,
    );

    expect(container.querySelector("#tuning-panel-songsync")).not.toBeNull();
    expect(container.querySelector("#tuning-panel-tuning")).toBeNull();
    expect(container.querySelector("#bpm-bar-toggle")).not.toBeNull();
    const masterSelect = container.querySelector<HTMLSelectElement>(
      "#songsync-master-track",
    );
    expect(masterSelect).not.toBeNull();
    fireEvent.change(masterSelect!, { target: { value: "1" } });
    expect(onMasterTrackChange).toHaveBeenCalledWith(1);
    const muteBox = container.querySelector<HTMLInputElement>(
      "#songsync-track-mute-1",
    );
    expect(muteBox).not.toBeNull();
    fireEvent.click(muteBox!);
    expect(onTrackMutedChange).toHaveBeenCalledWith(1, true);
  });

  it("renders 2D follow seek bar toggle and zoom slider under Visuals in jukebox mode", () => {
    const visuals = createVisuals({
      visualPreferences: {
        ...resolveStoredVisualPreferences(),
        followPlayhead2D: false,
        followPlayhead2DZoom: 2.4,
      },
    });
    const { container, rerender } = render(
      <TuningModal
        open={true}
        playMode="jukebox"
        tuneForm={baseTuneForm}
        onTuneFormChange={() => {}}
        extrasForm={baseExtrasForm}
        onExtrasFormChange={() => {}}
        multi={createMulti()}
        visuals={visuals}
        detectedBeatsPerBar={4}
        onClose={() => {}}
        showReset={false}
        onReset={() => {}}
      />,
    );

    const followToggle = container.querySelector<HTMLInputElement>(
      "#follow-playhead-2d",
    );
    expect(followToggle).not.toBeNull();
    expect(container.querySelector("#follow-playhead-2d-zoom")).toBeNull();
    fireEvent.click(followToggle!);
    expect(visuals.onVisualPreferencesChange).toHaveBeenCalledWith({
      followPlayhead2D: true,
    });

    const activeVisuals = createVisuals({
      visualPreferences: {
        ...resolveStoredVisualPreferences(),
        followPlayhead2D: true,
        followPlayhead2DZoom: 2.4,
      },
    });
    rerender(
      <TuningModal
        open={true}
        playMode="jukebox"
        tuneForm={baseTuneForm}
        onTuneFormChange={() => {}}
        extrasForm={baseExtrasForm}
        onExtrasFormChange={() => {}}
        multi={createMulti()}
        visuals={activeVisuals}
        detectedBeatsPerBar={4}
        onClose={() => {}}
        showReset={false}
        onReset={() => {}}
      />,
    );

    const zoomSlider = container.querySelector<HTMLInputElement>(
      "#follow-playhead-2d-zoom",
    );
    expect(zoomSlider).not.toBeNull();
    fireEvent.change(zoomSlider!, { target: { value: "3.0" } });
    expect(activeVisuals.onVisualPreferencesChange).toHaveBeenCalledWith({
      followPlayhead2DZoom: 3,
    });

    const orientToggle = container.querySelector<HTMLInputElement>(
      "#follow-playhead-2d-orient",
    );
    expect(orientToggle).not.toBeNull();
    fireEvent.click(orientToggle!);
    expect(activeVisuals.onVisualPreferencesChange).toHaveBeenCalledWith({
      followPlayhead2DOrient: true,
    });

    const threeDZoom = container.querySelector<HTMLInputElement>(
      "#three-d-camera-zoom",
    );
    expect(threeDZoom).not.toBeNull();
    fireEvent.change(threeDZoom!, { target: { value: "2.1" } });
    expect(activeVisuals.onVisualPreferencesChange).toHaveBeenCalledWith({
      threeDCameraZoom: 2.1,
    });

    expect(
      container
        .querySelector("#bpm-bar-toggle")
        ?.closest(".visuals-subpanel-header"),
    ).not.toBeNull();
  });

  it("renders visual density selector and conditional sub-beat snap toggle under Visuals", () => {
    const visuals = createVisuals({
      visualPreferences: {
        ...resolveStoredVisualPreferences(),
        visualDensity: 1,
        subBeatSnap: false,
      },
    });
    const { container, rerender } = render(
      <TuningModal
        open={true}
        playMode="jukebox"
        tuneForm={baseTuneForm}
        onTuneFormChange={() => {}}
        extrasForm={baseExtrasForm}
        onExtrasFormChange={() => {}}
        multi={createMulti()}
        visuals={visuals}
        detectedBeatsPerBar={4}
        onClose={() => {}}
        showReset={false}
        onReset={() => {}}
      />,
    );

    const densitySelect =
      container.querySelector<HTMLSelectElement>("#visual-density");
    expect(densitySelect).not.toBeNull();
    expect(densitySelect!.value).toBe("1");
    expect(container.querySelector("#sub-beat-snap")).toBeNull();

    fireEvent.change(densitySelect!, { target: { value: "2" } });
    expect(visuals.onVisualPreferencesChange).toHaveBeenCalledWith({
      visualDensity: 2,
    });

    const denseVisuals = createVisuals({
      availableVisualSubdivisions: 2,
      visualPreferences: {
        ...resolveStoredVisualPreferences(),
        visualDensity: 2,
        subBeatSnap: false,
      },
    });
    rerender(
      <TuningModal
        open={true}
        playMode="jukebox"
        tuneForm={baseTuneForm}
        onTuneFormChange={() => {}}
        extrasForm={baseExtrasForm}
        onExtrasFormChange={() => {}}
        multi={createMulti()}
        visuals={denseVisuals}
        detectedBeatsPerBar={4}
        onClose={() => {}}
        showReset={false}
        onReset={() => {}}
      />,
    );

    const subSnap = container.querySelector<HTMLInputElement>("#sub-beat-snap");
    expect(subSnap).not.toBeNull();
    fireEvent.click(subSnap!);
    expect(denseVisuals.onVisualPreferencesChange).toHaveBeenCalledWith({
      subBeatSnap: true,
    });
  });

  it("renders audio normalization, re-analyze prompt on 1x tracks, and visual detail controls in Autocanonizer mode", () => {
    const onAudioNormalizationChange = vi.fn();
    const visuals = createVisuals({
      availableVisualSubdivisions: 1,
      audioNormalizationEnabled: false,
      onAudioNormalizationChange,
      visualPreferences: {
        ...resolveStoredVisualPreferences(),
        visualDensity: 4,
        subBeatSnap: false,
      },
    });
    const { container } = render(
      <TuningModal
        open={true}
        playMode="autocanonizer"
        tuneForm={baseTuneForm}
        onTuneFormChange={() => {}}
        extrasForm={baseExtrasForm}
        onExtrasFormChange={() => {}}
        multi={createMulti()}
        visuals={visuals}
        detectedBeatsPerBar={4}
        onClose={() => {}}
        showReset={false}
        onReset={() => {}}
      />,
    );

    const normToggle = container.querySelector<HTMLInputElement>(
      "#audio-normalization-toggle",
    );
    expect(normToggle).not.toBeNull();
    fireEvent.click(normToggle!);
    expect(onAudioNormalizationChange).toHaveBeenCalledWith(true);

    const densitySelect =
      container.querySelector<HTMLSelectElement>("#visual-density");
    expect(densitySelect).not.toBeNull();
    expect(densitySelect!.value).toBe("4");
    expect(container.querySelector("#visual-density-reanalyze-prompt")).not.toBeNull();
    expect(container.querySelector("#sub-beat-snap")).toBeNull();
  });

  it("renders as an overlay dialog with backdrop and Escape close when overlay is true", () => {
    const onClose = vi.fn();
    const { container } = render(
      <TuningModal
        open={true}
        overlay={true}
        playMode="jukebox"
        tuneForm={baseTuneForm}
        onTuneFormChange={() => {}}
        extrasForm={baseExtrasForm}
        onExtrasFormChange={() => {}}
        multi={createMulti()}
        visuals={createVisuals()}
        detectedBeatsPerBar={4}
        onClose={onClose}
        showReset={false}
        onReset={() => {}}
      />,
    );

    const modal = container.querySelector<HTMLDivElement>("#tuning-modal")!;
    expect(modal.className).toBe("modal open");
    expect(modal.getAttribute("aria-modal")).toBe("true");

    const backdrop = modal.querySelector<HTMLButtonElement>(".modal-backdrop");
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop!);
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("exposes bar alignment modes and shows custom time-signature inputs in custom mode", () => {
    const onTuneFormChange = vi.fn();
    const { container, rerender } = render(
      <TuningModal
        open={true}
        playMode="jukebox"
        tuneForm={{ ...baseTuneForm, barAlignmentMode: "strict" }}
        onTuneFormChange={onTuneFormChange}
        extrasForm={baseExtrasForm}
        onExtrasFormChange={() => {}}
        multi={createMulti()}
        visuals={createVisuals()}
        detectedBeatsPerBar={4}
        onClose={() => {}}
        showReset={false}
        onReset={() => {}}
      />,
    );

    const select = container.querySelector<HTMLSelectElement>(
      "#bar-alignment-mode",
    );
    expect(select).not.toBeNull();
    expect(select!.value).toBe("strict");
    expect(
      container.querySelector("#multi-time-sig-restrict-controls"),
    ).toBeNull();

    fireEvent.change(select!, { target: { value: "context" } });
    expect(onTuneFormChange).toHaveBeenCalledWith(
      expect.objectContaining({ barAlignmentMode: "context" }),
    );

    rerender(
      <TuningModal
        open={true}
        playMode="jukebox"
        tuneForm={{ ...baseTuneForm, barAlignmentMode: "custom" }}
        onTuneFormChange={onTuneFormChange}
        extrasForm={baseExtrasForm}
        onExtrasFormChange={() => {}}
        multi={createMulti({ timeSignatureSimilarityNumerator: 7 })}
        visuals={createVisuals()}
        detectedBeatsPerBar={4}
        onClose={() => {}}
        showReset={false}
        onReset={() => {}}
      />,
    );

    expect(
      container.querySelector("#multi-time-sig-restrict-controls"),
    ).not.toBeNull();
    expect(
      container.querySelector<HTMLInputElement>(
        "#time-signature-similarity-numerator",
      )?.value,
    ).toBe("7");
  });

  it("renders the MeterMapEditor with curated badge, Phrase context shortcut, pin button, and JSON import", () => {
    const onTuneFormChange = vi.fn();
    const onMeterMapSectionsChange = vi.fn();
    const onMeterMapCuratedDisabledChange = vi.fn();
    const onMeterMapReset = vi.fn();

    const { container } = render(
      <TuningModal
        open={true}
        playMode="jukebox"
        tuneForm={{ ...baseTuneForm, barAlignmentMode: "strict" }}
        onTuneFormChange={onTuneFormChange}
        extrasForm={baseExtrasForm}
        onExtrasFormChange={() => {}}
        multi={createMulti()}
        visuals={createVisuals({
          bpmBarEnabled: true,
          bpmBarTimeSignatureMode: "auto",
          bpmBarNumerator: 7,
          bpmBarDenominator: 8,
          meterMapSections: [
            { startTimeSec: 0, numerator: 9, denominator: 8, grouping: [2, 3, 4], label: "Intro" },
          ],
          meterMapSource: "curated",
          meterMapCuratedEntry: {
            id: "the-second-sanctuary-toby-fox",
            title: "The Second Sanctuary",
            artist: "Toby Fox",
            recommendedAlignment: "context",
            note: "Shifting 9/8, 12/8, and 5/8 sections",
            sections: [
              { startTimeSec: 0, numerator: 9, denominator: 8, grouping: [2, 3, 4], label: "Intro" },
            ],
          },
          meterMapCuratedDisabled: false,
          meterMapCurrentTimeSec: 67,
          onMeterMapSectionsChange,
          onMeterMapCuratedDisabledChange,
          onMeterMapReset,
        })}
        detectedBeatsPerBar={4}
        onClose={() => {}}
        showReset={false}
        onReset={() => {}}
      />,
    );

    expect(container.querySelector("#meter-map-status-badge")?.textContent).toContain(
      "The Second Sanctuary",
    );

    // One-click "Use Phrase context" switches bar alignment to context.
    fireEvent.click(container.querySelector("#meter-map-use-context")!);
    expect(onTuneFormChange).toHaveBeenCalledWith(
      expect.objectContaining({ barAlignmentMode: "context" }),
    );

    // Pinning at current time (1:07) appends a section at 67s.
    fireEvent.click(container.querySelector("#meter-map-pin-current")!);
    expect(onMeterMapSectionsChange).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ startTimeSec: 67, numerator: 7, denominator: 8 }),
      ]),
    );

    // JSON panel validates invalid syntax and imports valid meter sections.
    fireEvent.click(container.querySelector("#meter-map-json-toggle")!);
    const textarea = container.querySelector<HTMLTextAreaElement>("#meter-map-json-input")!;
    fireEvent.change(textarea, { target: { value: "{not valid" } });
    fireEvent.click(container.querySelector("#meter-map-json-apply")!);
    expect(container.querySelector("#meter-map-json-error")).not.toBeNull();

    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify([{ startTimeSec: 25, numerator: 12, denominator: 8 }]),
      },
    });
    fireEvent.click(container.querySelector("#meter-map-json-apply")!);
    expect(container.querySelector("#meter-map-json-error")).toBeNull();
    expect(onMeterMapSectionsChange).toHaveBeenLastCalledWith([
      { startTimeSec: 25, numerator: 12, denominator: 8 },
    ]);

    // Per-section beat nudge and half-beat phase toggle work on /8 rows.
    fireEvent.click(container.querySelector("#meter-map-half-beat-0")!);
    expect(onMeterMapSectionsChange).toHaveBeenLastCalledWith([
      expect.objectContaining({
        startTimeSec: 0,
        startSubdivision: 1,
        numerator: 9,
        denominator: 8,
      }),
    ]);
  });

  it("opens the MeterMapEditor toolbox, pins Fibonacci 1..21/8, and saves a custom preset", () => {
    const onMeterMapSectionsChange = vi.fn();
    const onMeterMapSaveCustomPreset = vi.fn();
    const onMeterMapDeleteCustomPreset = vi.fn();

    const { container } = render(
      <TuningModal
        open={true}
        playMode="jukebox"
        tuneForm={baseTuneForm}
        onTuneFormChange={() => {}}
        extrasForm={baseExtrasForm}
        onExtrasFormChange={() => {}}
        multi={createMulti()}
        visuals={createVisuals({
          bpmBarEnabled: true,
          bpmBarTimeSignatureMode: "auto",
          bpmBarNumerator: 4,
          bpmBarDenominator: 4,
          meterMapSections: [],
          meterMapSource: "none",
          meterMapCuratedEntry: null,
          meterMapCuratedDisabled: false,
          meterMapCurrentTimeSec: 12,
          meterMapCustomPresets: [
            {
              id: "saved-fib",
              name: "Saved Fib",
              dsl: "fib(1..21)/8",
              sections: [{ startTimeSec: 0, numerator: 21, denominator: 8 }],
            },
          ],
          onMeterMapSectionsChange,
          onMeterMapCuratedDisabledChange: () => {},
          onMeterMapReset: () => {},
          onMeterMapSaveCustomPreset,
          onMeterMapDeleteCustomPreset,
        })}
        detectedBeatsPerBar={4}
        onClose={() => {}}
        showReset={false}
        onReset={() => {}}
      />,
    );

    // Toolbox starts collapsed and opens on toggle click.
    expect(container.querySelector("#meter-map-toolbox")).toBeNull();
    fireEvent.click(container.querySelector("#meter-map-toolbox-toggle")!);
    expect(container.querySelector("#meter-map-toolbox")).not.toBeNull();

    // Clicking the Fibonacci -> 21/8 pattern chip pins a 7-bar Fibonacci cycle.
    fireEvent.click(container.querySelector("#meter-map-chip-pat-fib-21")!);
    expect(onMeterMapSectionsChange).toHaveBeenCalledWith([
      expect.objectContaining({
        startTimeSec: 12,
        numerator: 1,
        denominator: 8,
        pattern: expect.arrayContaining([
          expect.objectContaining({ numerator: 21, denominator: 8 }),
        ]),
      }),
    ]);

    // Saving a named custom preset from the active DSL input invokes callback.
    const presetInput = container.querySelector<HTMLInputElement>(
      "#meter-map-preset-name-input",
    )!;
    fireEvent.change(presetInput, { target: { value: "Gilded Fib" } });
    fireEvent.click(container.querySelector("#meter-map-preset-save-btn")!);
    expect(onMeterMapSaveCustomPreset).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Gilded Fib",
        dsl: "fib(1..21)/8",
      }),
    );

    // Deleting an existing saved preset invokes delete callback.
    fireEvent.click(container.querySelector("#meter-map-preset-del-saved-fib")!);
    expect(onMeterMapDeleteCustomPreset).toHaveBeenCalledWith("saved-fib");

    // Common / even meters are also present in the Toolbox (e.g. 4/4, 2/4, 6/8).
    expect(container.querySelector("#meter-map-chip-sig-4-4")).not.toBeNull();
    expect(container.querySelector("#meter-map-chip-sig-2-4")).not.toBeNull();
    expect(container.querySelector("#meter-map-chip-sig-6-8")).not.toBeNull();
    fireEvent.click(container.querySelector("#meter-map-chip-sig-4-4")!);
    expect(onMeterMapSectionsChange).toHaveBeenLastCalledWith([
      expect.objectContaining({ startTimeSec: 12, numerator: 4, denominator: 4 }),
    ]);

    // Score importer drawer toggles cleanly and shows file input.
    fireEvent.click(container.querySelector("#meter-map-score-toggle")!);
    expect(container.querySelector("#meter-map-score-panel")).not.toBeNull();
    expect(container.querySelector("#meter-map-score-file")).not.toBeNull();
  });
});
