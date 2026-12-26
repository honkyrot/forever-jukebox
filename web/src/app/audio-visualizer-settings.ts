/** Color rendering modes for the background audio visualizer bars. */
export type AudioVisualizerColorMode = "rainbow" | "flat";

/** Placement modes for the background audio visualizer canvas. */
export type AudioVisualizerPlacement = "auto" | "background" | "inline";

/** User-adjustable audio visualizer options (persisted as one JSON blob). */
export interface AudioVisualizerSettings {
	bars: number;
	// Analyser smoothing time constant (0 = instant, higher = smoother).
	smoothing: number;
	// Bar length multiplier (1 = default; >1 louder, <1 quieter).
	amplitude: number;
	// Power-law exponent applied to normalized bar level (x^y):
	// 1 = linear, >1 suppresses small bars, <1 boosts small bars.
	amplitudeCurve: number;
	// Frequency-axis blend from 0 (linear) to 1 (logarithmic).
	freqScale: number;
	colorMode: AudioVisualizerColorMode;
	// CSS hex color used when colorMode is "flat".
	flatColor: string;
	// Where the visualizer renders: auto (gutters on wide, inside viz on narrow),
	// background (always behind page content), or inline (always inside #jukebox-viz).
	placement: AudioVisualizerPlacement;
}

export const AUDIO_VISUALIZER_MIN_BARS = 8;
export const AUDIO_VISUALIZER_MAX_BARS = 512;
export const AUDIO_VISUALIZER_MIN_SMOOTHING = 0;
export const AUDIO_VISUALIZER_MAX_SMOOTHING = 0.95;
export const AUDIO_VISUALIZER_MIN_AMPLITUDE = 0.1;
export const AUDIO_VISUALIZER_MAX_AMPLITUDE = 2;
export const AUDIO_VISUALIZER_MIN_AMPLITUDE_CURVE = 0.2;
export const AUDIO_VISUALIZER_MAX_AMPLITUDE_CURVE = 4;
export const AUDIO_VISUALIZER_MIN_FREQ_SCALE = 0;
export const AUDIO_VISUALIZER_MAX_FREQ_SCALE = 1;

export const DEFAULT_AUDIO_VISUALIZER_SETTINGS: AudioVisualizerSettings = {
	bars: 40,
	smoothing: 0.8,
	amplitude: 1,
	amplitudeCurve: 1.4,
	freqScale: 1,
	colorMode: "rainbow",
	flatColor: "#4da3ff",
	placement: "auto",
};

const STORAGE_KEY = "audioVisualizerSettings";
// Legacy key from when only the bar count was configurable.
const LEGACY_BARS_KEY = "audioVisualizerBars";

/**
 * Clamps and sanitizes a partial settings object, filling any missing or
 * invalid field from the defaults.
 */
export function normalizeAudioVisualizerSettings(
	input:
		| (Partial<AudioVisualizerSettings> & { scaleMode?: string })
		| null
		| undefined,
): AudioVisualizerSettings {
	const d = DEFAULT_AUDIO_VISUALIZER_SETTINGS;
	const bars = Number(input?.bars);
	const smoothing = Number(input?.smoothing);
	const amplitude = Number(input?.amplitude);
	const amplitudeCurve = Number(input?.amplitudeCurve);
	// Migrate legacy discrete scaleMode ("linear" | "log") to 0..1 freqScale.
	const rawFreqScale =
		input?.freqScale !== undefined
			? Number(input.freqScale)
			: input?.scaleMode === "linear"
				? 0
				: input?.scaleMode === "log"
					? 1
					: Number.NaN;
	return {
		bars:
			Number.isFinite(bars) && bars > 0
				? Math.min(
						AUDIO_VISUALIZER_MAX_BARS,
						Math.max(AUDIO_VISUALIZER_MIN_BARS, Math.round(bars)),
					)
				: d.bars,
		smoothing: Number.isFinite(smoothing)
			? Math.min(
					AUDIO_VISUALIZER_MAX_SMOOTHING,
					Math.max(AUDIO_VISUALIZER_MIN_SMOOTHING, smoothing),
				)
			: d.smoothing,
		amplitude:
			input?.amplitude !== undefined && Number.isFinite(amplitude)
				? Math.min(
						AUDIO_VISUALIZER_MAX_AMPLITUDE,
						Math.max(AUDIO_VISUALIZER_MIN_AMPLITUDE, amplitude),
					)
				: d.amplitude,
		amplitudeCurve:
			input?.amplitudeCurve !== undefined && Number.isFinite(amplitudeCurve)
				? Math.min(
						AUDIO_VISUALIZER_MAX_AMPLITUDE_CURVE,
						Math.max(AUDIO_VISUALIZER_MIN_AMPLITUDE_CURVE, amplitudeCurve),
					)
				: d.amplitudeCurve,
		freqScale: Number.isFinite(rawFreqScale)
			? Math.min(
					AUDIO_VISUALIZER_MAX_FREQ_SCALE,
					Math.max(AUDIO_VISUALIZER_MIN_FREQ_SCALE, rawFreqScale),
				)
			: d.freqScale,
		colorMode: input?.colorMode === "flat" ? "flat" : d.colorMode,
		flatColor:
			typeof input?.flatColor === "string" &&
			/^#[0-9a-fA-F]{6}$/.test(input.flatColor)
				? input.flatColor
				: d.flatColor,
		placement:
			input?.placement === "background" || input?.placement === "inline"
				? input.placement
				: d.placement,
	};
}

/**
 * Reads persisted visualizer settings, migrating the legacy bar-count key and
 * falling back to defaults when storage is unavailable or malformed.
 */
export function resolveStoredAudioVisualizerSettings(): AudioVisualizerSettings {
	if (typeof localStorage === "undefined") {
		return { ...DEFAULT_AUDIO_VISUALIZER_SETTINGS };
	}
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (raw) {
			return normalizeAudioVisualizerSettings(JSON.parse(raw));
		}
	} catch {
		// fall through to legacy/default values
	}
	return normalizeAudioVisualizerSettings({
		bars: Number(localStorage.getItem(LEGACY_BARS_KEY)),
	});
}

/** Persists the full settings object. */
export function storeAudioVisualizerSettings(
	settings: AudioVisualizerSettings,
): void {
	localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
}
