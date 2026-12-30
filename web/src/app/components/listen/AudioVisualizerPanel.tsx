import { useState } from "react";
import {
  AUDIO_VISUALIZER_MAX_AMPLITUDE,
  AUDIO_VISUALIZER_MAX_AMPLITUDE_CURVE,
  AUDIO_VISUALIZER_MAX_BARS,
  AUDIO_VISUALIZER_MAX_FREQ_SCALE,
  AUDIO_VISUALIZER_MAX_SMOOTHING,
  AUDIO_VISUALIZER_MIN_AMPLITUDE,
  AUDIO_VISUALIZER_MIN_AMPLITUDE_CURVE,
  AUDIO_VISUALIZER_MIN_BARS,
  AUDIO_VISUALIZER_MIN_FREQ_SCALE,
  AUDIO_VISUALIZER_MIN_SMOOTHING,
  normalizeAudioVisualizerSettings,
  storeAudioVisualizerSettings,
  type AudioVisualizerColorMode,
  type AudioVisualizerPlacement,
  type AudioVisualizerSettings,
} from "../../audio-visualizer-settings";
import { useAppStore } from "../../store";

interface NumericSliderRowProps {
  id: string;
  inputAriaLabel: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (value: number) => void;
}

/**
 * Renders a paired range slider and numeric text input sharing the same
 * bounds; keeps raw text while typing and snaps to the clamped value on blur.
 */
function NumericSliderRow({
  id,
  inputAriaLabel,
  label,
  min,
  max,
  step,
  value,
  onChange,
}: NumericSliderRowProps) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="multi-time-sig-mode">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <input
        id={`${id}-input`}
        type="number"
        aria-label={inputAriaLabel}
        min={min}
        max={max}
        step={step}
        value={draft ?? String(value)}
        onChange={(event) => {
          const text = event.target.value;
          setDraft(text);
          const parsed = Number(text);
          if (
            text.trim() !== "" &&
            Number.isFinite(parsed) &&
            parsed >= min &&
            parsed <= max
          ) {
            onChange(parsed);
          }
        }}
        onBlur={() => setDraft(null)}
      />
    </div>
  );
}

/** Formats the 0..1 frequency-scale blend for the panel label. */
function formatFreqScaleLabel(freqScale: number): string {
  if (freqScale <= 0) {
    return "Linear";
  }
  if (freqScale >= 1) {
    return "Logarithmic";
  }
  return `${Math.round(freqScale * 100)}% Log`;
}

/**
 * Nested settings panel for the background audio visualizer (resolution,
 * smoothing, amplitude, response curve, frequency scale, color). Rendered
 * inside the Visuals section only while the visualizer is enabled.
 */
export function AudioVisualizerPanel({
  embedded = false,
}: {
  embedded?: boolean;
} = {}) {
  const settings = useAppStore((s) => s.audioVisualizerSettings);

  /** Merges a patch into the settings, then persists and publishes it. */
  const update = (patch: Partial<AudioVisualizerSettings>) => {
    const next = normalizeAudioVisualizerSettings({ ...settings, ...patch });
    storeAudioVisualizerSettings(next);
    useAppStore.setState({ audioVisualizerSettings: next });
  };

  return (
    <div
      id="audio-visualizer-controls"
      className={embedded ? "visuals-subpanel-body" : "multi-time-sig-controls"}
    >
      <div className="multi-time-sig-mode">
        <label htmlFor="audio-visualizer-bars">
          Resolution: {settings.bars} bars
        </label>
        <input
          id="audio-visualizer-bars"
          type="range"
          min={AUDIO_VISUALIZER_MIN_BARS}
          max={AUDIO_VISUALIZER_MAX_BARS}
          step={4}
          value={settings.bars}
          onChange={(event) => update({ bars: Number(event.target.value) })}
        />
      </div>
      <div className="multi-time-sig-mode">
        <label htmlFor="audio-visualizer-smoothing">
          Smoothing: {Math.round(settings.smoothing * 100)}%
        </label>
        <input
          id="audio-visualizer-smoothing"
          type="range"
          min={AUDIO_VISUALIZER_MIN_SMOOTHING}
          max={AUDIO_VISUALIZER_MAX_SMOOTHING}
          step={0.05}
          value={settings.smoothing}
          onChange={(event) =>
            update({ smoothing: Number(event.target.value) })
          }
        />
      </div>
      <NumericSliderRow
        id="audio-visualizer-amplitude"
        inputAriaLabel="Amplitude multiplier"
        label="Amplitude (×)"
        min={AUDIO_VISUALIZER_MIN_AMPLITUDE}
        max={AUDIO_VISUALIZER_MAX_AMPLITUDE}
        step={0.05}
        value={settings.amplitude}
        onChange={(amplitude) => update({ amplitude })}
      />
      <NumericSliderRow
        id="audio-visualizer-curve"
        inputAriaLabel="Response curve exponent"
        label="Response curve (x^y)"
        min={AUDIO_VISUALIZER_MIN_AMPLITUDE_CURVE}
        max={AUDIO_VISUALIZER_MAX_AMPLITUDE_CURVE}
        step={0.1}
        value={settings.amplitudeCurve}
        onChange={(amplitudeCurve) => update({ amplitudeCurve })}
      />
      <div className="multi-time-sig-mode">
        <label htmlFor="audio-visualizer-scale">
          Frequency scale: {formatFreqScaleLabel(settings.freqScale)}
        </label>
        <input
          id="audio-visualizer-scale"
          type="range"
          min={AUDIO_VISUALIZER_MIN_FREQ_SCALE}
          max={AUDIO_VISUALIZER_MAX_FREQ_SCALE}
          step={0.05}
          value={settings.freqScale}
          onChange={(event) =>
            update({ freqScale: Number(event.target.value) })
          }
        />
      </div>
      <div className="multi-time-sig-mode">
        <label htmlFor="audio-visualizer-placement">Placement</label>
        <select
          id="audio-visualizer-placement"
          value={settings.placement}
          onChange={(event) =>
            update({
              placement: event.target.value as AudioVisualizerPlacement,
            })
          }
        >
          <option value="auto">Auto</option>
          <option value="background">Background</option>
          <option value="inline">Inside viz</option>
        </select>
      </div>
      <div className="multi-time-sig-mode">
        <label htmlFor="audio-visualizer-color-mode">Color</label>
        <select
          id="audio-visualizer-color-mode"
          value={settings.colorMode}
          onChange={(event) =>
            update({
              colorMode: event.target.value as AudioVisualizerColorMode,
            })
          }
        >
          <option value="rainbow">Rainbow</option>
          <option value="flat">Flat</option>
        </select>
      </div>
      {settings.colorMode === "flat" ? (
        <div className="multi-time-sig-mode">
          <label htmlFor="audio-visualizer-flat-color">Flat color</label>
          <input
            id="audio-visualizer-flat-color"
            type="color"
            value={settings.flatColor}
            onChange={(event) => update({ flatColor: event.target.value })}
          />
        </div>
      ) : null}
    </div>
  );
}
