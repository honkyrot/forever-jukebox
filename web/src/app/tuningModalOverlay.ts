const TUNING_MODAL_OVERLAY_STORAGE_KEY = "fj-tuning-modal-overlay";

/**
 * Reads the persisted tuning modal overlay preference from localStorage,
 * defaulting to false (inline panel) when unset or inaccessible.
 */
export function resolveStoredTuningModalOverlay(): boolean {
  if (typeof localStorage === "undefined") {
    return false;
  }
  try {
    const stored = localStorage.getItem(TUNING_MODAL_OVERLAY_STORAGE_KEY);
    return stored === "true" || stored === "1";
  } catch {
    return false;
  }
}

/**
 * Persists whether the tuning panel should render as an overlay modal dialog.
 */
export function storeTuningModalOverlay(enabled: boolean): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  try {
    localStorage.setItem(TUNING_MODAL_OVERLAY_STORAGE_KEY, String(enabled));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}
