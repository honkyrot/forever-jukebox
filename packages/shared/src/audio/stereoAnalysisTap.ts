/**
 * Passive per-channel analysis tap that any audio producer on a shared
 * AudioContext can feed. Connect a node to `input` to have it appear in the
 * left/right analysers; the tap has no audible output.
 */
export interface StereoAnalysisTap {
  input: GainNode;
  left: AnalyserNode;
  right: AnalyserNode;
}

// One tap per AudioContext so the player, Autocanonizer, etc. all feed the
// same analysers. null caches "unsupported" so we do not retry every call.
const taps = new WeakMap<object, StereoAnalysisTap | null>();

/**
 * Returns the shared stereo analysis tap for a context, creating it on first
 * use. Returns null when the context lacks splitter/analyser support
 * (for example in minimal test doubles).
 */
export function getStereoAnalysisTap(
  context: AudioContext,
): StereoAnalysisTap | null {
  if (taps.has(context)) {
    return taps.get(context) ?? null;
  }
  if (
    typeof context.createGain !== "function" ||
    typeof context.createChannelSplitter !== "function" ||
    typeof context.createAnalyser !== "function"
  ) {
    taps.set(context, null);
    return null;
  }
  const input = context.createGain();
  // Force a stereo mix so mono sources feed both channels equally.
  input.channelCount = 2;
  input.channelCountMode = "explicit";
  input.channelInterpretation = "speakers";
  const splitter = context.createChannelSplitter(2);
  const left = context.createAnalyser();
  const right = context.createAnalyser();
  for (const analyser of [left, right]) {
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.8;
  }
  input.connect(splitter);
  splitter.connect(left, 0);
  splitter.connect(right, 1);
  const tap = { input, left, right };
  taps.set(context, tap);
  return tap;
}
