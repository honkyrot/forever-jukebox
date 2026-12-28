import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { isAdminMode } from "../../admin";
import {
  searchSpicyLyrics,
  type LyricsImportFormat,
  type LyricsSearchItem,
} from "../../api";
import {
  applyManualLyricsOverride,
  clearAdminLyricsOverride,
  resetLyricsOverrideForCurrentTrack,
  saveAdminLyricsOverride,
} from "../../lyrics";
import { useAppStore } from "../../store";
import { showToast } from "../../ui";
import { Modal, ModalHeader } from "@forever-jukebox/shared/ui/Modal";

type ManualTab = "search" | "import";

function formatDurationSeconds(duration: number | null | undefined): string {
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0) {
    return "";
  }
  const total = Math.round(duration);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

/**
 * Modal allowing users to manually search Spicy Lyrics, pin a Spotify/Apple/ISRC track ID,
 * import TTML/LRC/ELRC/JSON/plain-text lyrics, or reset back to auto-matching.
 */
export function LyricsManualModal() {
  const { t } = useTranslation();
  const open = useAppStore((s) => s.lyricsManualModalOpen);
  const lastJobId = useAppStore((s) => s.lastJobId);
  const trackTitle = useAppStore((s) => s.trackTitle);
  const trackArtist = useAppStore((s) => s.trackArtist);
  const trackDurationSec = useAppStore((s) => s.trackDurationSec);
  const lyricsManualOverride = useAppStore((s) => s.lyricsManualOverride);
  const lyricsPinned = useAppStore((s) => s.lyricsPinned);
  const isAdmin = isAdminMode();

  const [activeTab, setActiveTab] = useState<ManualTab>("search");
  const [saveAsAdmin, setSaveAsAdmin] = useState(false);
  const [titleQuery, setTitleQuery] = useState("");
  const [artistQuery, setArtistQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [results, setResults] = useState<LyricsSearchItem[]>([]);
  const [directId, setDirectId] = useState("");
  const [importText, setImportText] = useState("");
  const [importFormat, setImportFormat] = useState<LyricsImportFormat>("auto");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);

  const close = () => {
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;
    useAppStore.setState({ lyricsManualModalOpen: false });
  };

  // Prefill query fields when opening or switching tracks and clear stale results/errors.
  useEffect(() => {
    if (!open) {
      return;
    }
    setTitleQuery(trackTitle ?? "");
    setArtistQuery(trackArtist ?? "");
    setDirectId("");
    setResults([]);
    setHasSearched(false);
    setErrorMsg(null);
    setSaveAsAdmin(false);
    return () => {
      searchAbortRef.current?.abort();
      searchAbortRef.current = null;
    };
  }, [open, lastJobId, trackTitle, trackArtist]);

  const handleSearch = async (event: FormEvent) => {
    event.preventDefault();
    const cleanTitle = titleQuery.trim();
    const cleanArtist = artistQuery.trim();
    if (!cleanTitle && !cleanArtist) {
      setErrorMsg(t("lyrics.manualSearchEmptyQuery"));
      return;
    }
    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;
    setSearching(true);
    setErrorMsg(null);
    try {
      const items = await searchSpicyLyrics(
        {
          title: cleanTitle || undefined,
          artist: cleanArtist || undefined,
          duration: trackDurationSec,
          limit: 10,
          probe: true,
        },
        controller.signal,
      );
      if (controller.signal.aborted) {
        return;
      }
      setResults(items);
      setHasSearched(true);
    } catch (err) {
      if (controller.signal.aborted) {
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      setErrorMsg(message);
    } finally {
      if (searchAbortRef.current === controller) {
        searchAbortRef.current = null;
      }
      setSearching(false);
    }
  };

  const handleSelectCandidate = async (item: LyricsSearchItem) => {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const payload = {
        track_id: item.id,
        matched_title: item.title ?? undefined,
        matched_artist: item.artist ?? undefined,
        matched_duration: item.duration ?? undefined,
      };
      if (isAdmin && saveAsAdmin) {
        await saveAdminLyricsOverride(payload);
        showToast(t("lyrics.adminSaved"));
      } else {
        await applyManualLyricsOverride(payload);
        showToast(t("lyrics.manualSaved"));
      }
      close();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDirectIdSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = directId.trim();
    if (!trimmed) {
      setErrorMsg(t("lyrics.manualIdRequired"));
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      if (isAdmin && saveAsAdmin) {
        await saveAdminLyricsOverride({ track_id: trimmed });
        showToast(t("lyrics.adminSaved"));
      } else {
        await applyManualLyricsOverride({ track_id: trimmed });
        showToast(t("lyrics.manualSaved"));
      }
      close();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    try {
      const text = await file.text();
      setImportText(text);
      const lowerName = file.name.toLowerCase();
      if (lowerName.endsWith(".ttml") || lowerName.endsWith(".xml")) {
        setImportFormat("ttml");
      } else if (lowerName.endsWith(".lrc") || lowerName.endsWith(".elrc")) {
        setImportFormat("lrc");
      } else if (lowerName.endsWith(".json")) {
        setImportFormat("json");
      } else if (lowerName.endsWith(".txt")) {
        setImportFormat("text");
      } else {
        setImportFormat("auto");
      }
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!importText.trim()) {
      setErrorMsg(t("lyrics.manualImportRequired"));
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const payload = {
        content: importText,
        format: importFormat,
      };
      if (isAdmin && saveAsAdmin) {
        await saveAdminLyricsOverride(payload);
        showToast(t("lyrics.adminSaved"));
      } else {
        await applyManualLyricsOverride(payload);
        showToast(t("lyrics.manualSaved"));
      }
      close();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = async () => {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await resetLyricsOverrideForCurrentTrack();
      showToast(t("lyrics.manualResetDone"));
      close();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleClearAdminPin = async () => {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await clearAdminLyricsOverride();
      showToast(t("lyrics.adminCleared"));
      close();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const syncLabelForCandidate = (lyricsType: string | null | undefined) => {
    if (lyricsType === "Syllable") {
      return t("lyrics.syllableBadge");
    }
    if (lyricsType === "Line") {
      return t("lyrics.lineBadge");
    }
    if (lyricsType === "Static") {
      return t("lyrics.unsyncedBadge");
    }
    return t("lyrics.manualNoLyrics");
  };

  return (
    <Modal
      id="lyrics-manual-modal"
      open={open}
      onClose={close}
      panelClassName="lyrics-manual-panel"
    >
      <ModalHeader
        title={t("lyrics.manualTitle")}
        closeId="lyrics-manual-close"
        closeLabel={t("common.close")}
        onClose={close}
      />
      <div className="modal-body lyrics-manual-body">
        <div className="lyrics-manual-tabs" role="tablist">
          <button
            type="button"
            id="lyrics-manual-tab-search"
            role="tab"
            aria-selected={activeTab === "search"}
            className={`lyrics-manual-tab${activeTab === "search" ? " is-active" : ""}`}
            onClick={() => {
              setActiveTab("search");
              setErrorMsg(null);
            }}
          >
            {t("lyrics.manualTabSearch")}
          </button>
          <button
            type="button"
            id="lyrics-manual-tab-import"
            role="tab"
            aria-selected={activeTab === "import"}
            className={`lyrics-manual-tab${activeTab === "import" ? " is-active" : ""}`}
            onClick={() => {
              setActiveTab("import");
              setErrorMsg(null);
            }}
          >
            {t("lyrics.manualTabImport")}
          </button>
        </div>

        {isAdmin ? (
          <label className="lyrics-manual-admin-bar">
            <input
              id="lyrics-manual-admin-toggle"
              type="checkbox"
              checked={saveAsAdmin}
              onChange={(e) => setSaveAsAdmin(e.target.checked)}
              disabled={submitting}
            />
            <span>{t("lyrics.adminSaveToggle")}</span>
          </label>
        ) : null}

        {activeTab === "search" ? (
          <div className="lyrics-manual-section" role="tabpanel">
            <form className="lyrics-manual-search-form" onSubmit={(e) => void handleSearch(e)}>
              <div className="lyrics-manual-field-row">
                <label className="lyrics-manual-field">
                  <span>{t("rename.titleLabel")}</span>
                  <input
                    id="lyrics-manual-title-input"
                    type="text"
                    value={titleQuery}
                    onChange={(e) => setTitleQuery(e.target.value)}
                    placeholder={t("rename.titleLabel")}
                    disabled={searching || submitting}
                  />
                </label>
                <label className="lyrics-manual-field">
                  <span>{t("rename.artistLabel")}</span>
                  <input
                    id="lyrics-manual-artist-input"
                    type="text"
                    value={artistQuery}
                    onChange={(e) => setArtistQuery(e.target.value)}
                    placeholder={t("rename.artistLabel")}
                    disabled={searching || submitting}
                  />
                </label>
              </div>
              <div className="lyrics-manual-form-actions">
                <button
                  type="submit"
                  id="lyrics-manual-search-btn"
                  className="btn primary"
                  disabled={searching || submitting}
                >
                  {searching ? t("lyrics.manualSearching") : t("common.search")}
                </button>
              </div>
            </form>

            {hasSearched ? (
              <div className="lyrics-manual-results">
                {results.length === 0 ? (
                  <div className="lyrics-manual-empty">{t("lyrics.manualNoResults")}</div>
                ) : (
                  results.map((item) => {
                    const durText = formatDurationSeconds(item.duration);
                    const isSyllable = item.lyrics_type === "Syllable";
                    const hasLyrics = Boolean(item.lyrics_type);
                    return (
                      <div key={item.id} className="lyrics-manual-result-row">
                        <div className="lyrics-manual-result-meta">
                          <div className="lyrics-manual-result-title">
                            {item.title || item.id}
                          </div>
                          <div className="lyrics-manual-result-sub">
                            {[
                              item.artist,
                              item.album,
                              durText,
                              item.is_variant ? t("lyrics.manualVariant") : item.tier,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </div>
                        </div>
                        <div className="lyrics-manual-result-actions">
                          <span
                            className={`lyrics-manual-type-pill${
                              isSyllable
                                ? " is-syllable"
                                : hasLyrics
                                  ? " is-line"
                                  : " is-missing"
                            }`}
                          >
                            {syncLabelForCandidate(item.lyrics_type)}
                          </span>
                          <button
                            type="button"
                            className="btn"
                            disabled={submitting}
                            onClick={() => void handleSelectCandidate(item)}
                          >
                            {t("lyrics.manualUse")}
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            ) : null}

            <form className="lyrics-manual-id-form" onSubmit={(e) => void handleDirectIdSubmit(e)}>
              <label className="lyrics-manual-field">
                <span>{t("lyrics.manualDirectIdLabel")}</span>
                <div className="lyrics-manual-id-row">
                  <input
                    id="lyrics-manual-id-input"
                    type="text"
                    value={directId}
                    onChange={(e) => setDirectId(e.target.value)}
                    placeholder={t("lyrics.manualDirectIdPlaceholder")}
                    disabled={submitting}
                  />
                  <button
                    type="submit"
                    id="lyrics-manual-id-btn"
                    className="btn"
                    disabled={submitting}
                  >
                    {t("common.apply")}
                  </button>
                </div>
              </label>
            </form>
          </div>
        ) : (
          <form
            className="lyrics-manual-section"
            role="tabpanel"
            onSubmit={(e) => void handleImportSubmit(e)}
          >
            <div className="lyrics-manual-import-controls">
              <label className="lyrics-manual-field">
                <span>{t("lyrics.manualImportFile")}</span>
                <input
                  id="lyrics-manual-file-input"
                  type="file"
                  accept=".ttml,.xml,.lrc,.elrc,.json,.txt"
                  onChange={(e) => void handleFileChange(e)}
                  disabled={submitting}
                />
              </label>
              <label className="lyrics-manual-field">
                <span>{t("lyrics.manualImportFormat")}</span>
                <select
                  id="lyrics-manual-format-select"
                  value={importFormat}
                  onChange={(e) => setImportFormat(e.target.value as LyricsImportFormat)}
                  disabled={submitting}
                >
                  <option value="auto">{t("lyrics.manualFormatAuto")}</option>
                  <option value="ttml">TTML</option>
                  <option value="lrc">LRC / Enhanced LRC</option>
                  <option value="json">Spicy JSON</option>
                  <option value="text">{t("lyrics.manualFormatText")}</option>
                </select>
              </label>
            </div>
            <label className="lyrics-manual-field">
              <span>{t("lyrics.manualImportPaste")}</span>
              <textarea
                id="lyrics-manual-import-text"
                rows={9}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder={t("lyrics.manualImportPlaceholder")}
                disabled={submitting}
              />
            </label>
            <div className="lyrics-manual-form-actions">
              <button
                type="submit"
                id="lyrics-manual-import-btn"
                className="btn primary"
                disabled={submitting}
              >
                {submitting ? t("lyrics.manualApplying") : t("lyrics.manualApplyLyrics")}
              </button>
            </div>
          </form>
        )}

        {errorMsg ? (
          <div className="lyrics-manual-error" role="alert">
            {errorMsg}
          </div>
        ) : null}

        {lyricsManualOverride || (isAdmin && lyricsPinned) ? (
          <div className="lyrics-manual-footer">
            {lyricsManualOverride ? (
              <button
                type="button"
                id="lyrics-manual-reset-btn"
                className="btn"
                disabled={submitting}
                onClick={() => void handleReset()}
              >
                {t("lyrics.manualReset")}
              </button>
            ) : null}
            {isAdmin && lyricsPinned ? (
              <button
                type="button"
                id="lyrics-manual-admin-clear-btn"
                className="btn"
                disabled={submitting}
                onClick={() => void handleClearAdminPin()}
              >
                {t("lyrics.adminClear")}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div>
        <p>{t("lyrics.manualDisclaimer")}</p>
      </div>
    </Modal>
  );
}
