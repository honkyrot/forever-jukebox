import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SymbolIcon } from "@/ui/components/SymbolIcon";
import {
  AUTOCANONIZER_VISUALIZATION_LABELS,
  MULTI_TRACK_VISUALIZATION_DESCRIPTION,
  MULTI_TRACK_VISUALIZATION_LABELS,
  SONG_SYNC_VISUALIZATION_LABELS,
  getAutocanonizerVisualizationDescription,
  getAutocanonizerVisualizationDimension,
  getAutocanonizerVisualizationSelectEntries,
  getMultiTrackVisualizationDescription,
  getMultiTrackVisualizationDimension,
  getMultiTrackVisualizationSelectEntries,
  getSongSyncVisualizationDescription,
  getSongSyncVisualizationSelectEntries,
  getVisualizationDescription,
  getVisualizationDimension,
  getVisualizationSelectEntries,
  isThreeDAutocanonizerVisualization,
  isThreeDMultiTrackVisualization,
  isThreeDVisualization,
} from "./labels";
import type { PlayMode } from "@forever-jukebox/shared/constants/playback";
import type { ThreeDCameraMode } from "@forever-jukebox/shared/viz/JukeboxViz";
import type {
  AutocanonizerMixAlignmentMode,
  AutocanonizerQuadBranchMode,
  AutocanonizerSingleVoiceCount,
} from "@forever-jukebox/shared/autocanonizer/AutocanonizerController";

export function VizTop({
  playMode,
  onPlayModeChange,
  activeVizIndex,
  vizCount,
  onActiveVizChange,
  activeMultiTrackVizIndex = 0,
  multiTrackVizCount = MULTI_TRACK_VISUALIZATION_LABELS.length,
  onActiveMultiTrackVizChange,
  activeSongSyncVizIndex = 0,
  songSyncVizCount = SONG_SYNC_VISUALIZATION_LABELS.length,
  onActiveSongSyncVizChange,
  activeAutocanonizerVizIndex = 0,
  autocanonizerVizCount = AUTOCANONIZER_VISUALIZATION_LABELS.length,
  onActiveAutocanonizerVizChange,
  finishOutSong,
  onFinishOutSongChange,
  loopTrack,
  onLoopTrackChange,
  canMix = false,
  activeMixEnabled = false,
  autocanonizerMixEnabled = false,
  autocanonizerMixAlignment = "cover-sync",
  autocanonizerQuadMode = false,
  autocanonizerQuadBranchMode = "synced",
  autocanonizerTrioMode = false,
  autocanonizerSingleVoiceCount,
  onToggleMix,
  onSwapAutocanonizerMix,
  onToggleAutocanonizerTrio,
  onSetAutocanonizerSingleVoiceCount,
  onToggleAutocanonizerQuad,
  onAutocanonizerQuadBranchModeChange,
  onAutocanonizerMixAlignmentChange,
  vizViewportDirty = false,
  onResetViewport,
  threeDCameraMode = "orbit",
  onThreeDCameraModeChange,
  action,
  vizAction,
}: {
  playMode: PlayMode;
  onPlayModeChange: (mode: PlayMode) => void;
  activeVizIndex: number;
  vizCount: number;
  onActiveVizChange: (index: number) => void;
  activeMultiTrackVizIndex?: number;
  multiTrackVizCount?: number;
  onActiveMultiTrackVizChange?: (index: number) => void;
  activeSongSyncVizIndex?: number;
  songSyncVizCount?: number;
  onActiveSongSyncVizChange?: (index: number) => void;
  activeAutocanonizerVizIndex?: number;
  autocanonizerVizCount?: number;
  onActiveAutocanonizerVizChange?: (index: number) => void;
  finishOutSong: boolean;
  onFinishOutSongChange: (checked: boolean) => void;
  loopTrack: boolean;
  onLoopTrackChange: (checked: boolean) => void;
  canMix?: boolean;
  activeMixEnabled?: boolean;
  autocanonizerMixEnabled?: boolean;
  autocanonizerMixAlignment?: AutocanonizerMixAlignmentMode;
  autocanonizerQuadMode?: boolean;
  autocanonizerQuadBranchMode?: AutocanonizerQuadBranchMode;
  autocanonizerTrioMode?: boolean;
  autocanonizerSingleVoiceCount?: AutocanonizerSingleVoiceCount;
  onToggleMix?: () => void;
  onSwapAutocanonizerMix?: () => void;
  onToggleAutocanonizerTrio?: () => void;
  onSetAutocanonizerSingleVoiceCount?: (
    count: AutocanonizerSingleVoiceCount,
  ) => void;
  onToggleAutocanonizerQuad?: () => void;
  onAutocanonizerQuadBranchModeChange?: (
    mode: AutocanonizerQuadBranchMode,
  ) => void;
  onAutocanonizerMixAlignmentChange?: (
    mode: AutocanonizerMixAlignmentMode,
  ) => void;
  vizViewportDirty?: boolean;
  onResetViewport?: () => void;
  threeDCameraMode?: ThreeDCameraMode;
  onThreeDCameraModeChange?: (mode: ThreeDCameraMode) => void;
  // Shown after the play-mode select, such as the custom anchor button.
  action?: ReactNode;
  // Shown after the visualization select, such as the spectrum toggle.
  vizAction?: ReactNode;
}) {
  const { t } = useTranslation();
  const isCanonizer = playMode === "autocanonizer";
  const singleVoiceCount: AutocanonizerSingleVoiceCount =
    autocanonizerSingleVoiceCount !== undefined
      ? autocanonizerSingleVoiceCount
      : autocanonizerTrioMode
        ? 3
        : 2;

  const isSongSync = playMode === "songsync";
  const isMultiTrackJukebox =
    playMode === "jukebox" && activeMixEnabled && !autocanonizerMixEnabled;

  const entries = getVisualizationSelectEntries(vizCount, t);
  const entries2D = entries.filter(
    (entry) => getVisualizationDimension(entry.index) === "2D",
  );
  const entries3D = entries.filter(
    (entry) => getVisualizationDimension(entry.index) === "3D",
  );
  const multiEntries = getMultiTrackVisualizationSelectEntries(multiTrackVizCount);
  const multiEntries2D = multiEntries.filter(
    (entry) => getMultiTrackVisualizationDimension(entry.index) === "2D",
  );
  const multiEntries3D = multiEntries.filter(
    (entry) => getMultiTrackVisualizationDimension(entry.index) === "3D",
  );
  const songSyncEntries = getSongSyncVisualizationSelectEntries(songSyncVizCount);
  const autocanonizerEntries =
    getAutocanonizerVisualizationSelectEntries(autocanonizerVizCount);
  const autocanonizerEntries2D = autocanonizerEntries.filter(
    (entry) => getAutocanonizerVisualizationDimension(entry.index) === "2D",
  );
  const autocanonizerEntries3D = autocanonizerEntries.filter(
    (entry) => getAutocanonizerVisualizationDimension(entry.index) === "3D",
  );

  const isActiveThreeD = isCanonizer
    ? isThreeDAutocanonizerVisualization(activeAutocanonizerVizIndex)
    : isMultiTrackJukebox
      ? isThreeDMultiTrackVisualization(activeMultiTrackVizIndex)
      : !activeMixEnabled && isThreeDVisualization(activeVizIndex);
  const vizDescription = isCanonizer
    ? getAutocanonizerVisualizationDescription(activeAutocanonizerVizIndex)
    : isSongSync
      ? getSongSyncVisualizationDescription(activeSongSyncVizIndex)
      : isMultiTrackJukebox
        ? (getMultiTrackVisualizationDescription(activeMultiTrackVizIndex) ??
          MULTI_TRACK_VISUALIZATION_DESCRIPTION)
        : activeMixEnabled
          ? MULTI_TRACK_VISUALIZATION_DESCRIPTION
          : getVisualizationDescription(activeVizIndex);
  const vizKey = isCanonizer
    ? `autocanonizer:${activeAutocanonizerVizIndex}`
    : isSongSync
      ? `songsync:${activeSongSyncVizIndex}`
      : isMultiTrackJukebox
        ? `multi:${activeMultiTrackVizIndex}`
        : `${activeVizIndex}:${activeMixEnabled}`;
  const prevVizKeyRef = useRef(vizKey);
  const [descriptionVisible, setDescriptionVisible] = useState(false);

  // Briefly reveal the description tooltip when switching visualizations, then fade out.
  useEffect(() => {
    if (prevVizKeyRef.current === vizKey) {
      return;
    }
    prevVizKeyRef.current = vizKey;
    if (
      playMode !== "jukebox" &&
      playMode !== "songsync" &&
      playMode !== "autocanonizer"
    ) {
      setDescriptionVisible(false);
      return;
    }
    setDescriptionVisible(true);
    const timer = window.setTimeout(() => {
      setDescriptionVisible(false);
    }, 3500);
    return () => window.clearTimeout(timer);
  }, [vizKey, playMode]);

  return (
    <div className="viz-top">
      <div className="viz-actions">
        <label className="viz-select-group" htmlFor="play-mode-select">
          <span className="viz-select-wrap">
            <select
              id="play-mode-select"
              className="viz-select"
              aria-label={t("listen.mode")}
              value={playMode}
              onChange={(event) =>
                onPlayModeChange(event.target.value as PlayMode)
              }
            >
              <option value="autocanonizer">{t("listen.autocanonizer")}</option>
              <option value="jukebox">{t("listen.jukebox")}</option>
              <option value="songsync">{t("listen.songSync")}</option>
              <option value="wubmachine">{t("listen.wubMachine")}</option>
            </select>
            <SymbolIcon className="viz-select-arrow" name="arrow_drop_down" />
          </span>
        </label>
        {action}
        {(playMode === "jukebox" || isCanonizer) &&
        (canMix || activeMixEnabled) &&
        onToggleMix ? (
          <button
            type="button"
            id="multi-track-mix-toggle"
            className={
              activeMixEnabled
                ? "custom-anchor-button is-active"
                : "custom-anchor-button"
            }
            title={
              isCanonizer
                ? autocanonizerMixEnabled
                  ? t("mix.exitCanonizerTitle")
                  : t("mix.enterCanonizerTitle")
                : undefined
            }
            onClick={onToggleMix}
          >
            {activeMixEnabled
              ? t("mix.unmixSongs")
              : isCanonizer
                ? t("mix.mix2Songs")
                : t("mix.mixSongs")}
          </button>
        ) : null}
        {isCanonizer &&
        !autocanonizerMixEnabled &&
        canMix &&
        (onSetAutocanonizerSingleVoiceCount || onToggleAutocanonizerTrio) ? (
          <>
            <button
              type="button"
              id="canonizer-trio-toggle"
              className={
                singleVoiceCount === 3
                  ? "custom-anchor-button is-active"
                  : "custom-anchor-button"
              }
              aria-pressed={singleVoiceCount === 3}
              title={t("mix.trioModeTitle")}
              onClick={() => {
                if (onSetAutocanonizerSingleVoiceCount) {
                  onSetAutocanonizerSingleVoiceCount(
                    singleVoiceCount === 3 ? 2 : 3,
                  );
                } else {
                  onToggleAutocanonizerTrio?.();
                }
              }}
            >
              {t("mix.trioMode")}
            </button>
            {onSetAutocanonizerSingleVoiceCount ? (
              <button
                type="button"
                id="canonizer-single-quad-toggle"
                className={
                  singleVoiceCount === 4
                    ? "custom-anchor-button is-active"
                    : "custom-anchor-button"
                }
                aria-pressed={singleVoiceCount === 4}
                title={t("mix.singleQuadModeTitle")}
                onClick={() =>
                  onSetAutocanonizerSingleVoiceCount(
                    singleVoiceCount === 4 ? 2 : 4,
                  )
                }
              >
                {t("mix.singleQuadMode")}
              </button>
            ) : null}
          </>
        ) : null}
        {isCanonizer && autocanonizerMixEnabled ? (
          <>
            <button
              type="button"
              id="canonizer-mix-swap"
              className="custom-anchor-button"
              title={t("mix.flipSongsTitle")}
              onClick={onSwapAutocanonizerMix}
            >
              {t("mix.flipSongs")}
            </button>
            <span className="viz-actions-divider" aria-hidden="true" />
            <button
              type="button"
              id="canonizer-quad-toggle"
              className={
                autocanonizerQuadMode
                  ? "custom-anchor-button is-active"
                  : "custom-anchor-button"
              }
              aria-pressed={autocanonizerQuadMode}
              title={t("mix.quadModeTitle")}
              onClick={onToggleAutocanonizerQuad}
            >
              {t("mix.quadMode")}
            </button>
            <span className="viz-actions-divider" aria-hidden="true" />
            {autocanonizerQuadMode ? (
              <div
                id="canonizer-quad-branch-group"
                className="canonizer-alignment-toggle"
                role="group"
                aria-label={t("mix.quadBranchMode")}
              >
                <button
                  type="button"
                  id="canonizer-quad-branch-synced"
                  className={
                    autocanonizerQuadBranchMode === "synced"
                      ? "custom-anchor-button is-active"
                      : "custom-anchor-button"
                  }
                  aria-pressed={autocanonizerQuadBranchMode === "synced"}
                  title={t("mix.quadSyncedTitle")}
                  onClick={() =>
                    onAutocanonizerQuadBranchModeChange?.("synced")
                  }
                >
                  {t("mix.quadSynced")}
                </button>
                <button
                  type="button"
                  id="canonizer-quad-branch-independent"
                  className={
                    autocanonizerQuadBranchMode === "independent"
                      ? "custom-anchor-button is-active"
                      : "custom-anchor-button"
                  }
                  aria-pressed={autocanonizerQuadBranchMode === "independent"}
                  title={t("mix.quadIndependentTitle")}
                  onClick={() =>
                    onAutocanonizerQuadBranchModeChange?.("independent")
                  }
                >
                  {t("mix.quadIndependent")}
                </button>
              </div>
            ) : (
              <div
                id="canonizer-mix-alignment-group"
                className="canonizer-alignment-toggle"
                role="group"
                aria-label={t("mix.alignmentMode")}
              >
                <button
                  type="button"
                  id="canonizer-alignment-cover-sync"
                  className={
                    autocanonizerMixAlignment === "cover-sync"
                      ? "custom-anchor-button is-active"
                      : "custom-anchor-button"
                  }
                  aria-pressed={autocanonizerMixAlignment === "cover-sync"}
                  title={t("mix.coverSyncTitle")}
                  onClick={() =>
                    onAutocanonizerMixAlignmentChange?.("cover-sync")
                  }
                >
                  {t("mix.coverSync")}
                </button>
                <button
                  type="button"
                  id="canonizer-alignment-section-fold"
                  className={
                    autocanonizerMixAlignment === "section-fold"
                      ? "custom-anchor-button is-active"
                      : "custom-anchor-button"
                  }
                  aria-pressed={autocanonizerMixAlignment === "section-fold"}
                  title={t("mix.sectionFoldTitle")}
                  onClick={() =>
                    onAutocanonizerMixAlignmentChange?.("section-fold")
                  }
                >
                  {t("mix.sectionFold")}
                </button>
              </div>
            )}
          </>
        ) : null}
      </div>
      <div className="viz-controls">
        {(playMode === "jukebox" || isSongSync || isCanonizer) &&
        vizViewportDirty &&
        onResetViewport ? (
          <button
            type="button"
            id="viz-reset-view"
            className="custom-anchor-button viz-reset-view-button"
            onClick={onResetViewport}
          >
            {t("listen.resetView")}
          </button>
        ) : null}
        {(playMode === "jukebox" || isCanonizer) &&
        isActiveThreeD &&
        onThreeDCameraModeChange ? (
          <span className="viz-select-wrap">
            <select
              id="viz-3d-camera-select"
              className="viz-select viz-camera-select"
              aria-label={t("listen.threeDCamera")}
              title={t("listen.threeDCamera")}
              value={threeDCameraMode}
              onChange={(event) =>
                onThreeDCameraModeChange(event.target.value as ThreeDCameraMode)
              }
            >
              <option value="orbit">{t("tuning.threeDCameraOrbit")}</option>
              <option value="follow">{t("tuning.threeDCameraFollow")}</option>
              <option value="still">{t("tuning.threeDCameraStill")}</option>
            </select>
            <SymbolIcon className="viz-select-arrow" name="arrow_drop_down" />
          </span>
        ) : null}
        {isCanonizer ? (
          <label
            className="viz-select-group"
            htmlFor="autocanonizer-viz-select"
          >
            <span className="viz-select-wrap">
              <select
                id="autocanonizer-viz-select"
                className="viz-select"
                aria-label="Autocanonizer visualization"
                aria-describedby={vizDescription ? "viz-description" : undefined}
                value={String(activeAutocanonizerVizIndex)}
                onChange={(event) =>
                  onActiveAutocanonizerVizChange?.(Number(event.target.value))
                }
              >
                <optgroup label="2D">
                  {autocanonizerEntries2D.map((entry) => (
                    <option
                      key={entry.index}
                      value={String(entry.index)}
                      title={
                        getAutocanonizerVisualizationDescription(entry.index) ??
                        undefined
                      }
                    >
                      {entry.label}
                    </option>
                  ))}
                </optgroup>
                {autocanonizerEntries3D.length > 0 ? (
                  <optgroup label="3D">
                    {autocanonizerEntries3D.map((entry) => (
                      <option
                        key={entry.index}
                        value={String(entry.index)}
                        title={
                          getAutocanonizerVisualizationDescription(entry.index) ??
                          undefined
                        }
                      >
                        {entry.label}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </select>
              <SymbolIcon className="viz-select-arrow" name="arrow_drop_down" />
            </span>
            {vizDescription ? (
              <span
                id="viz-description"
                role="tooltip"
                className={
                  descriptionVisible
                    ? "viz-description is-visible"
                    : "viz-description"
                }
                aria-live="polite"
              >
                {vizDescription}
              </span>
            ) : null}
          </label>
        ) : isSongSync ? (
          <label className="viz-select-group" htmlFor="songsync-viz-select">
            <span className="viz-select-wrap">
              <select
                id="songsync-viz-select"
                className="viz-select"
                aria-label="Song Sync visualization"
                aria-describedby={vizDescription ? "viz-description" : undefined}
                value={String(activeSongSyncVizIndex)}
                onChange={(event) =>
                  onActiveSongSyncVizChange?.(Number(event.target.value))
                }
              >
                {songSyncEntries.map((entry) => (
                  <option
                    key={entry.index}
                    value={String(entry.index)}
                    title={
                      getSongSyncVisualizationDescription(entry.index) ??
                      undefined
                    }
                  >
                    {entry.label}
                  </option>
                ))}
              </select>
              <SymbolIcon className="viz-select-arrow" name="arrow_drop_down" />
            </span>
            {vizDescription ? (
              <span
                id="viz-description"
                role="tooltip"
                className={
                  descriptionVisible
                    ? "viz-description is-visible"
                    : "viz-description"
                }
                aria-live="polite"
              >
                {vizDescription}
              </span>
            ) : null}
          </label>
        ) : isMultiTrackJukebox ? (
          <label className="viz-select-group" htmlFor="multi-track-viz-select">
            <span className="viz-select-wrap">
              <select
                id="multi-track-viz-select"
                className="viz-select"
                aria-label="Multi-song visualization"
                aria-describedby={vizDescription ? "viz-description" : undefined}
                value={String(activeMultiTrackVizIndex)}
                onChange={(event) =>
                  onActiveMultiTrackVizChange?.(Number(event.target.value))
                }
                disabled={playMode !== "jukebox"}
              >
                <optgroup label="2D">
                  {multiEntries2D.map((entry) => (
                    <option
                      key={entry.index}
                      value={String(entry.index)}
                      title={
                        getMultiTrackVisualizationDescription(entry.index) ??
                        undefined
                      }
                    >
                      {entry.label}
                    </option>
                  ))}
                </optgroup>
                {multiEntries3D.length > 0 ? (
                  <optgroup label="3D">
                    {multiEntries3D.map((entry) => (
                      <option
                        key={entry.index}
                        value={String(entry.index)}
                        title={
                          getMultiTrackVisualizationDescription(entry.index) ??
                          undefined
                        }
                      >
                        {entry.label}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </select>
              <SymbolIcon className="viz-select-arrow" name="arrow_drop_down" />
            </span>
            {playMode === "jukebox" && vizDescription ? (
              <span
                id="viz-description"
                role="tooltip"
                className={
                  descriptionVisible
                    ? "viz-description is-visible"
                    : "viz-description"
                }
                aria-live="polite"
              >
                {vizDescription}
              </span>
            ) : null}
          </label>
        ) : (
          <label className="viz-select-group" htmlFor="viz-select">
            <span className="viz-select-wrap">
              <select
                id="viz-select"
                className="viz-select"
                aria-label={t("listen.visualization")}
                aria-describedby={vizDescription ? "viz-description" : undefined}
                value={String(activeVizIndex)}
                onChange={(event) => onActiveVizChange(Number(event.target.value))}
                disabled={playMode !== "jukebox"}
              >
                <optgroup label="2D">
                  {entries2D.map((entry) => (
                    <option
                      key={entry.index}
                      value={String(entry.index)}
                      title={getVisualizationDescription(entry.index) ?? undefined}
                    >
                      {entry.label}
                    </option>
                  ))}
                </optgroup>
                {entries3D.length > 0 ? (
                  <optgroup label="3D">
                    {entries3D.map((entry) => (
                      <option
                        key={entry.index}
                        value={String(entry.index)}
                        title={getVisualizationDescription(entry.index) ?? undefined}
                      >
                        {entry.label}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </select>
              <SymbolIcon className="viz-select-arrow" name="arrow_drop_down" />
            </span>
            {playMode === "jukebox" && vizDescription ? (
              <span
                id="viz-description"
                role="tooltip"
                className={
                  descriptionVisible
                    ? "viz-description is-visible"
                    : "viz-description"
                }
                aria-live="polite"
              >
                {vizDescription}
              </span>
            ) : null}
          </label>
        )}
        {vizAction}
      </div>
      <label className="canonizer-finish">
        <input
          id="canonizer-finish"
          type="checkbox"
          checked={finishOutSong}
          onChange={(event) => onFinishOutSongChange(event.target.checked)}
        />
        <span>{t("listen.finishTrack")}</span>
      </label>
      <label className="songsync-loop">
        <input
          id="songsync-loop"
          type="checkbox"
          checked={loopTrack}
          onChange={(event) => onLoopTrackChange(event.target.checked)}
        />
        <span>{t("listen.loopTrack")}</span>
      </label>
      <label className="wubmachine-loop">
        <input
          id="wubmachine-loop"
          type="checkbox"
          checked={loopTrack}
          onChange={(event) => onLoopTrackChange(event.target.checked)}
        />
        <span>{t("listen.loopTrack")}</span>
      </label>
    </div>
  );
}
