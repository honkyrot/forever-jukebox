import { useEffect, useRef, useState } from "react";
import {
	AUTOCANONIZER_VISUALIZATION_LABELS,
	CANONIZER_FINISH_KEY,
	MULTI_TRACK_VISUALIZATION_DESCRIPTION,
	MULTI_TRACK_VISUALIZATION_LABELS,
	SONG_SYNC_VISUALIZATION_LABELS,
	VISUALIZATION_LABELS,
	WUB_MACHINE_LOOP_KEY,
	getAutocanonizerVisualizationDescription,
	getAutocanonizerVisualizationDimension,
	getMultiTrackVisualizationDescription,
	getMultiTrackVisualizationDimension,
	getSongSyncVisualizationDescription,
	getVisualizationDescription,
	getVisualizationDimension,
	isThreeDAutocanonizerVisualization,
	isThreeDMultiTrackVisualization,
	isThreeDVisualization,
} from "../../constants";
import { trackEvent } from "../../analytics";
import { getAppContext } from "../../runtime";
import {
	disableAutocanonizerMix,
	disableMultiTrackMix,
	loadAutocanonizerMix,
	loadMultiTrackMix,
	loadSongSyncMix,
	setAutocanonizerDualVoiceCount,
	setAutocanonizerMixAlignment,
	setAutocanonizerQuadBranchMode,
	setAutocanonizerSingleVoiceCount,
	setSongSyncLoop,
	swapAutocanonizerMixSongs,
} from "../../playback";
import { showToast } from "../../ui";
import type { PlayMode } from "@forever-jukebox/shared/constants/playback";
import type {
	AutocanonizerDualVoiceCount,
	AutocanonizerSingleVoiceCount,
} from "@forever-jukebox/shared/autocanonizer/AutocanonizerController";
import {
	AUTOCANONIZER_AQUA_COLOR,
	AUTOCANONIZER_GOLD_COLOR,
	AUTOCANONIZER_LIME_COLOR,
	AUTOCANONIZER_PINK_COLOR,
	AUTOCANONIZER_RED_COLOR,
	AUTOCANONIZER_VIOLET_COLOR,
} from "@forever-jukebox/shared/autocanonizer/AutocanonizerViz";
import type { ThreeDCameraMode } from "@forever-jukebox/shared/viz/JukeboxViz";
import { useAppStore } from "../../store";
import {
	resetVisualizationViewport,
	setActiveAutocanonizerVisualization,
	setActiveMultiTrackVisualization,
	setActiveSongSyncVisualization,
	setActiveVisualization,
	setCanonizerFinish,
	selectPlayMode,
	setWubMachineLoop,
	updateVisualPreferences,
} from "../../playback-ui";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { CustomAnchorButton, CustomAnchorToolbar } from "./CustomAnchorEditor";
import {
	isLyricsSupportedMode,
	setLyricsKaraokeEnabled,
	setLyricsPanelOpen,
} from "../../lyrics";

const SINGLE_VOICE_OPTIONS: ReadonlyArray<{
	count: AutocanonizerSingleVoiceCount;
	color?: string;
	titleKey?: "playback.trioModeTitle" | "playback.singleQuadModeTitle";
	fallbackTitle: string;
}> = [
	{
		count: 2,
		fallbackTitle: "2-voice canon (Blue + Green)",
	},
	{
		count: 3,
		color: AUTOCANONIZER_GOLD_COLOR,
		titleKey: "playback.trioModeTitle",
		fallbackTitle: "3-voice canon (+ Gold)",
	},
	{
		count: 4,
		color: AUTOCANONIZER_PINK_COLOR,
		titleKey: "playback.singleQuadModeTitle",
		fallbackTitle: "4-voice canon (+ Gold + Pink)",
	},
	{
		count: 5,
		color: AUTOCANONIZER_VIOLET_COLOR,
		fallbackTitle: "5-voice canon (+ Violet)",
	},
	{
		count: 6,
		color: AUTOCANONIZER_RED_COLOR,
		fallbackTitle: "6-voice canon (+ Red)",
	},
	{
		count: 7,
		color: AUTOCANONIZER_LIME_COLOR,
		fallbackTitle: "7-voice canon (+ Lime)",
	},
	{
		count: 8,
		color: AUTOCANONIZER_AQUA_COLOR,
		fallbackTitle: "8-voice canon (+ Aqua)",
	},
];

function getVisualizationLabel(index: number, t: TFunction) {
	return (
		VISUALIZATION_LABELS[index] ??
		t("playback.visualizationNumber", { number: index + 1 })
	);
}

function getVisualizationSelectEntries(count: number, t: TFunction) {
	return Array.from({ length: count }, (_, index) => ({
		index,
		label: getVisualizationLabel(index, t),
	})).sort((a, b) =>
		a.label.localeCompare(b.label, undefined, { sensitivity: "base" }),
	);
}

function getMultiTrackVisualizationSelectEntries(count: number) {
	return Array.from({ length: count }, (_, index) => ({
		index,
		label:
			MULTI_TRACK_VISUALIZATION_LABELS[index] ??
			`Multi-Song ${index + 1}`,
	})).sort((a, b) =>
		a.label.localeCompare(b.label, undefined, { sensitivity: "base" }),
	);
}

function getSongSyncVisualizationSelectEntries(count: number) {
	return Array.from({ length: count }, (_, index) => ({
		index,
		label:
			SONG_SYNC_VISUALIZATION_LABELS[index] ??
			`Song Sync ${index + 1}`,
	})).sort((a, b) =>
		a.label.localeCompare(b.label, undefined, { sensitivity: "base" }),
	);
}

/**
 * Returns alphabetically sorted dropdown entries for Autocanonizer visualizers,
 * preserving each style's canonical index.
 */
function getAutocanonizerVisualizationSelectEntries(count: number) {
	return Array.from({ length: count }, (_, index) => ({
		index,
		label:
			AUTOCANONIZER_VISUALIZATION_LABELS[index] ??
			`Autocanonizer ${index + 1}`,
	})).sort((a, b) =>
		a.label.localeCompare(b.label, undefined, { sensitivity: "base" }),
	);
}

// The viz-top controls: play-mode select, visualization select, the
// autocanonizer finish-out checkbox and the Wub Machine loop checkbox. Rendered into the .viz-top container.
// The custom anchor toolbar replaces them while it is open.
export function VizTop() {
	const { t } = useTranslation();
	const playMode = useAppStore((s) => s.playMode);
	const activeVizIndex = useAppStore((s) => s.activeVizIndex);
	const activeMultiTrackVizIndex = useAppStore(
		(s) => s.activeMultiTrackVizIndex,
	);
	const activeSongSyncVizIndex = useAppStore(
		(s) => s.activeSongSyncVizIndex,
	);
	const activeAutocanonizerVizIndex = useAppStore(
		(s) => s.activeAutocanonizerVizIndex,
	);
	const audioLoaded = useAppStore((s) => s.audioLoaded);
	const analysisLoaded = useAppStore((s) => s.analysisLoaded);
	const audioModePreparing = useAppStore((s) => s.audioModePreparing);
	const anchorEditing = useAppStore((s) => s.customAnchorEdit !== null);
	const playlistCount = useAppStore((s) => s.playlist.tracks.length);
	const multiTrackEnabled = useAppStore((s) => s.multiTrackEnabled);
	const autocanonizerMixEnabled = useAppStore((s) => s.autocanonizerMixEnabled);
	const autocanonizerMixAlignment = useAppStore(
		(s) => s.autocanonizerMixAlignment,
	);
	const autocanonizerQuadMode = useAppStore((s) => s.autocanonizerQuadMode);
	const autocanonizerDualVoiceCount = useAppStore(
		(s) => s.autocanonizerDualVoiceCount,
	);
	const dualVoiceCount: AutocanonizerDualVoiceCount =
		autocanonizerDualVoiceCount > 2
			? autocanonizerDualVoiceCount
			: autocanonizerQuadMode
				? 4
				: 2;
	const autocanonizerQuadBranchMode = useAppStore(
		(s) => s.autocanonizerQuadBranchMode,
	);
	const autocanonizerTrioMode = useAppStore((s) => s.autocanonizerTrioMode);
	const autocanonizerSingleVoiceCount = useAppStore(
		(s) => s.autocanonizerSingleVoiceCount,
	);
	const singleVoiceCount: AutocanonizerSingleVoiceCount =
		autocanonizerSingleVoiceCount > 2
			? autocanonizerSingleVoiceCount
			: autocanonizerTrioMode
				? 3
				: 2;
  const isCanonizer = playMode === "autocanonizer";
  const isSongSync = playMode === "songsync";
  const songSyncLoop = useAppStore((s) => s.songSyncLoop);
  const songSyncEnabled = useAppStore((s) => s.songSyncEnabled);
  const appConfig = useAppStore((s) => s.appConfig);
  const lyricsKaraokeEnabled = useAppStore((s) => s.lyricsKaraokeEnabled);
  const lyricsPanelOpen = useAppStore((s) => s.lyricsPanelOpen);
  const vizViewportDirty = useAppStore((s) => s.vizViewportDirty);
  const threeDCameraMode = useAppStore(
    (s) => s.visualPreferences.threeDCameraMode ?? "orbit",
  );
  const activeMixEnabled = isCanonizer
    ? autocanonizerMixEnabled
    : multiTrackEnabled;
	const [finishOutSong, setFinishOutSong] = useState(
		() => localStorage.getItem(CANONIZER_FINISH_KEY) === "true",
	);
	const [loopTrack, setLoopTrack] = useState(
		() => localStorage.getItem(WUB_MACHINE_LOOP_KEY) === "true",
	);

	const vizSelectDisabled =
		!(audioLoaded && analysisLoaded) ||
		audioModePreparing ||
		playMode !== "jukebox";
	// On the very first render the controllers are not constructed yet (the
	// ref handoff happens at commit); fall back to the static label count.
	const isMultiTrackJukebox = playMode === "jukebox" && multiTrackEnabled;
	const entries = getVisualizationSelectEntries(
		getAppContext().jukebox?.getCount() ?? VISUALIZATION_LABELS.length,
		t,
	);
	const entries2D = entries.filter(
		(entry) => getVisualizationDimension(entry.index) === "2D",
	);
	const entries3D = entries.filter(
		(entry) => getVisualizationDimension(entry.index) === "3D",
	);
	const multiEntries = getMultiTrackVisualizationSelectEntries(
		getAppContext().jukebox?.getMultiTrackCount?.() ??
			MULTI_TRACK_VISUALIZATION_LABELS.length,
	);
	const multiEntries2D = multiEntries.filter(
		(entry) => getMultiTrackVisualizationDimension(entry.index) === "2D",
	);
	const multiEntries3D = multiEntries.filter(
		(entry) => getMultiTrackVisualizationDimension(entry.index) === "3D",
	);
	const songSyncEntries = getSongSyncVisualizationSelectEntries(
		getAppContext().songsync?.getVizCount?.() ??
			SONG_SYNC_VISUALIZATION_LABELS.length,
	);
	const autocanonizerEntries = getAutocanonizerVisualizationSelectEntries(
		getAppContext().autocanonizer?.getVizCount?.() ??
			AUTOCANONIZER_VISUALIZATION_LABELS.length,
	);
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
			: !multiTrackEnabled && isThreeDVisualization(activeVizIndex);
	const vizDescription = isCanonizer
		? getAutocanonizerVisualizationDescription(activeAutocanonizerVizIndex)
		: isSongSync
			? getSongSyncVisualizationDescription(activeSongSyncVizIndex)
			: isMultiTrackJukebox
				? (getMultiTrackVisualizationDescription(activeMultiTrackVizIndex) ??
					MULTI_TRACK_VISUALIZATION_DESCRIPTION)
				: multiTrackEnabled
					? MULTI_TRACK_VISUALIZATION_DESCRIPTION
					: getVisualizationDescription(activeVizIndex);
	const vizKey = isCanonizer
		? `autocanonizer:${activeAutocanonizerVizIndex}`
		: isSongSync
			? `songsync:${activeSongSyncVizIndex}`
			: isMultiTrackJukebox
				? `multi:${activeMultiTrackVizIndex}`
				: `${activeVizIndex}:${multiTrackEnabled}`;
	const prevVizKeyRef = useRef(vizKey);
	const [descriptionVisible, setDescriptionVisible] = useState(false);

	// Briefly reveal the description tooltip when switching visualizations, then fade out.
	useEffect(() => {
		if (prevVizKeyRef.current === vizKey) {
			return;
		}
		prevVizKeyRef.current = vizKey;
		if (
			(playMode !== "jukebox" &&
				playMode !== "songsync" &&
				playMode !== "autocanonizer") ||
			((playMode === "jukebox" || playMode === "autocanonizer") &&
				!(audioLoaded && analysisLoaded))
		) {
			setDescriptionVisible(false);
			return;
		}
		setDescriptionVisible(true);
		const timer = window.setTimeout(() => {
			setDescriptionVisible(false);
		}, 3500);
		return () => window.clearTimeout(timer);
	}, [vizKey, playMode, audioLoaded, analysisLoaded]);

	if (anchorEditing) {
		return <CustomAnchorToolbar />;
	}

	return (
		<>
			<div className="viz-actions">
				<label className="viz-select-group" htmlFor="play-mode-select">
					<span className="viz-select-wrap">
						<select
							id="play-mode-select"
							className="viz-select"
							aria-label={t("playback.mode")}
							value={playMode}
							onChange={(event) => selectPlayMode(event.target.value as PlayMode)}
						>
							<option value="autocanonizer">
								{t("playback.autocanonizer")}
							</option>
							<option value="jukebox">{t("playback.jukebox")}</option>
							<option value="songsync">{t("playback.songSync")}</option>
							<option value="wubmachine">{t("playback.wubMachine")}</option>
						</select>
						<span
							className="material-symbols-outlined viz-select-arrow"
							aria-hidden="true"
						>
							arrow_drop_down
						</span>
					</span>
				</label>
				<CustomAnchorButton />
				{(playMode === "jukebox" || isCanonizer) &&
				((audioLoaded && analysisLoaded) ||
					multiTrackEnabled ||
					autocanonizerMixEnabled) ? (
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
									? "Exit 2-song mix and return to single-song Autocanonizer"
									: "Layer two covers together as a 2-song canon"
								: undefined
						}
						onClick={() => {
							const ctx = getAppContext();
							if (activeMixEnabled) {
								void (isCanonizer
									? disableAutocanonizerMix(ctx)
									: disableMultiTrackMix(ctx));
								return;
							}
							if (playlistCount >= 2) {
								useAppStore.setState({ playlistAddSticky: false });
								void (isCanonizer
									? loadAutocanonizerMix(ctx)
									: loadMultiTrackMix(ctx));
								return;
							}
							useAppStore.setState({ playlistAddSticky: true });
							useAppStore.getState().selectTab("top");
							showToast(
								isCanonizer
									? "Click + on a song to add it to your 2-song mix"
									: "Click + on a song to add it to your mix",
							);
						}}
					>
						{activeMixEnabled
							? "Unmix Songs"
							: isCanonizer
								? "Mix 2 Songs"
								: "Mix Songs"}
					</button>
				) : null}
				{isLyricsSupportedMode({
					playMode,
					multiTrackEnabled,
					autocanonizerMixEnabled,
				}) &&
				audioLoaded &&
				analysisLoaded &&
				appConfig?.allow_lyrics ? (
					<>
						<button
							type="button"
							id="lyrics-karaoke-toggle"
							className={
								lyricsKaraokeEnabled
									? "custom-anchor-button is-active"
									: "custom-anchor-button"
							}
							aria-pressed={lyricsKaraokeEnabled}
							onClick={() => setLyricsKaraokeEnabled(!lyricsKaraokeEnabled)}
						>
							{t("lyrics.karaoke")}
						</button>
						<button
							type="button"
							id="lyrics-panel-toggle"
							className={
								lyricsPanelOpen
									? "custom-anchor-button is-active"
									: "custom-anchor-button"
							}
							aria-pressed={lyricsPanelOpen}
							onClick={() => setLyricsPanelOpen(!lyricsPanelOpen)}
						>
							{t("lyrics.panel")}
						</button>
					</>
				) : null}
				{isSongSync ? (
					<button
						type="button"
						id="song-sync-load-toggle"
						className={
							songSyncEnabled
								? "custom-anchor-button is-active"
								: "custom-anchor-button"
						}
						onClick={() => {
							const ctx = getAppContext();
							if (playlistCount >= 2) {
								useAppStore.setState({ playlistAddSticky: false });
								void loadSongSyncMix(ctx);
								return;
							}
							useAppStore.setState({ playlistAddSticky: true });
							useAppStore.getState().selectTab("top");
							showToast(t("playback.songSyncNeedPlaylist"));
						}}
					>
						{playlistCount >= 2
							? t("playback.syncPlaylist")
							: t("playback.addSongsToSync")}
					</button>
				) : null}
				{isCanonizer &&
				!autocanonizerMixEnabled &&
				audioLoaded &&
				analysisLoaded ? (
					<div
						id="canonizer-single-voice-group"
						className="canonizer-voice-picker"
						role="group"
						aria-label="Autocanonizer voices"
					>
						{SINGLE_VOICE_OPTIONS.map((option, idx) => {
							const active = singleVoiceCount === option.count;
							const optionTitle = option.titleKey
								? t(option.titleKey)
								: option.fallbackTitle;
							return (
								<span key={option.count} className="canonizer-voice-item">
									{idx > 0 ? (
										<span className="canonizer-voice-sep" aria-hidden="true">
											|
										</span>
									) : null}
									<button
										type="button"
										id={`canonizer-single-voice-${option.count}`}
										className={
											active
												? "canonizer-voice-btn is-active"
												: "canonizer-voice-btn"
										}
										aria-pressed={active}
										title={optionTitle}
										style={
											option.color ? { color: option.color } : undefined
										}
										onClick={() =>
											setAutocanonizerSingleVoiceCount(
												getAppContext(),
												option.count,
											)
										}
									>
										{option.count}
									</button>
								</span>
							);
						})}
						<span className="canonizer-voice-suffix">- voices</span>
					</div>
				) : null}
				{isCanonizer && autocanonizerMixEnabled ? (
					<>
						<button
							type="button"
							id="canonizer-mix-swap"
							className="custom-anchor-button"
							title="Swap Blue (top, straight) and Green (bottom, jumping) so the other song branches instead"
							onClick={() => swapAutocanonizerMixSongs(getAppContext())}
						>
							Flip Songs
						</button>
						<span className="viz-actions-divider" aria-hidden="true" />
						<button
							type="button"
							id="canonizer-quad-toggle"
							className={
								dualVoiceCount === 4
									? "custom-anchor-button is-active"
									: "custom-anchor-button"
							}
							aria-pressed={dualVoiceCount === 4}
							title="Enable 4-voice quad canon: Song 1 plays Blue + Green while Song 2 plays Pink (synced to Blue) + Gold"
							onClick={() =>
								setAutocanonizerDualVoiceCount(
									getAppContext(),
									dualVoiceCount === 4 ? 2 : 4,
								)
							}
						>
							4-Voice
						</button>
						<button
							type="button"
							id="canonizer-octuple-toggle"
							className={
								dualVoiceCount === 8
									? "custom-anchor-button is-active"
									: "custom-anchor-button"
							}
							aria-pressed={dualVoiceCount === 8}
							title="Enable 8-voice octuple canon: Song 1 plays 4 voices (Blue + Green + Violet + Aqua) while Song 2 plays 4 voices (Pink + Gold + Red + Lime)"
							onClick={() =>
								setAutocanonizerDualVoiceCount(
									getAppContext(),
									dualVoiceCount === 8 ? 2 : 8,
								)
							}
						>
							8-Voice
						</button>
						<span className="viz-actions-divider" aria-hidden="true" />
						{dualVoiceCount >= 4 ? (
							<div
								id="canonizer-quad-branch-group"
								className="canonizer-alignment-toggle"
								role="group"
								aria-label="Quad branch mode"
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
									title="Synced: Gold mirrors Green's section jumps inside Song 2 (2 musical moments doubled across both covers)"
									onClick={() =>
										setAutocanonizerQuadBranchMode(getAppContext(), "synced")
									}
								>
									Synced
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
									title="Independent: Green follows Song 1's own canon while Gold follows Song 2's own canon (up to 3 simultaneous parts)"
									onClick={() =>
										setAutocanonizerQuadBranchMode(
											getAppContext(),
											"independent",
										)
									}
								>
									Independent
								</button>
							</div>
						) : (
							<div
								id="canonizer-mix-alignment-group"
								className="canonizer-alignment-toggle"
								role="group"
								aria-label="Mix alignment mode"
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
									title="Maps Song 1's canon jumps onto matching sections of Song 2 using multi-section cover-sync alignment; unique sections play solo"
									onClick={() =>
										setAutocanonizerMixAlignment(getAppContext(), "cover-sync")
									}
								>
									Cover Sync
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
									title="Matches each section of Song 1 directly to the closest non-unison section of Song 2 by audio similarity"
									onClick={() =>
										setAutocanonizerMixAlignment(
											getAppContext(),
											"section-fold",
										)
									}
								>
									Section Fold
								</button>
							</div>
						)}
					</>
				) : null}
			</div>
			<div className="viz-controls">
				{(((playMode === "jukebox" || isCanonizer) &&
					audioLoaded &&
					analysisLoaded) ||
					isSongSync) &&
				vizViewportDirty ? (
					<button
						type="button"
						id="viz-reset-view"
						className="custom-anchor-button viz-reset-view-button"
						title="Reset zoom, pan, and camera"
						onClick={resetVisualizationViewport}
					>
						Reset View
					</button>
				) : null}
				{(playMode === "jukebox" || isCanonizer) &&
				audioLoaded &&
				analysisLoaded &&
				isActiveThreeD ? (
					<span className="viz-select-wrap">
						<select
							id="viz-3d-camera-select"
							className="viz-select viz-camera-select"
							aria-label="3D camera mode"
							title="3D camera mode"
							value={threeDCameraMode}
							onChange={(event) =>
								updateVisualPreferences({
									threeDCameraMode: event.target.value as ThreeDCameraMode,
								})
							}
						>
							<option value="orbit">Orbit</option>
							<option value="follow">Focus</option>
							<option value="still">Still</option>
						</select>
						<span
							className="material-symbols-outlined viz-select-arrow"
							aria-hidden="true"
						>
							arrow_drop_down
						</span>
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
								disabled={!(audioLoaded && analysisLoaded) || audioModePreparing}
								value={String(activeAutocanonizerVizIndex)}
								onChange={(event) => {
									const idx = Number(event.target.value);
									if (Number.isFinite(idx)) {
										trackEvent("select_autocanonizer_viz", {
											viz:
												AUTOCANONIZER_VISUALIZATION_LABELS[idx] ?? String(idx),
										});
										setActiveAutocanonizerVisualization(idx);
									}
								}}
							>
								{autocanonizerEntries2D.length > 0 ? (
									<optgroup label="2D">
										{autocanonizerEntries2D.map((entry) => (
											<option
												key={entry.index}
												value={String(entry.index)}
												title={
													getAutocanonizerVisualizationDescription(
														entry.index,
													) ?? undefined
												}
											>
												{entry.label}
											</option>
										))}
									</optgroup>
								) : null}
								{autocanonizerEntries3D.length > 0 ? (
									<optgroup label="3D">
										{autocanonizerEntries3D.map((entry) => (
											<option
												key={entry.index}
												value={String(entry.index)}
												title={
													getAutocanonizerVisualizationDescription(
														entry.index,
													) ?? undefined
												}
											>
												{entry.label}
											</option>
										))}
									</optgroup>
								) : null}
							</select>
							<span
								className="material-symbols-outlined viz-select-arrow"
								aria-hidden="true"
							>
								arrow_drop_down
							</span>
						</span>
						{audioLoaded && analysisLoaded && vizDescription ? (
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
					<label
						className="viz-select-group"
						htmlFor="songsync-viz-select"
					>
						<span className="viz-select-wrap">
							<select
								id="songsync-viz-select"
								className="viz-select"
								aria-label="Song Sync visualization"
								aria-describedby={vizDescription ? "viz-description" : undefined}
								value={String(activeSongSyncVizIndex)}
								onChange={(event) => {
									const idx = Number(event.target.value);
									if (Number.isFinite(idx)) {
										trackEvent("select_songsync_viz", {
											viz:
												SONG_SYNC_VISUALIZATION_LABELS[idx] ?? String(idx),
										});
										setActiveSongSyncVisualization(idx);
									}
								}}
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
							<span
								className="material-symbols-outlined viz-select-arrow"
								aria-hidden="true"
							>
								arrow_drop_down
							</span>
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
					<label
						className="viz-select-group"
						htmlFor="multi-track-viz-select"
					>
						<span className="viz-select-wrap">
							<select
								id="multi-track-viz-select"
								className="viz-select"
								aria-label="Multi-song visualization"
								aria-describedby={vizDescription ? "viz-description" : undefined}
								disabled={vizSelectDisabled}
								value={String(activeMultiTrackVizIndex)}
								onChange={(event) => {
									const idx = Number(event.target.value);
									if (Number.isFinite(idx)) {
										trackEvent("select_multi_viz", {
											viz:
												MULTI_TRACK_VISUALIZATION_LABELS[idx] ?? String(idx),
										});
										setActiveMultiTrackVisualization(idx);
									}
								}}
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
							<span
								className="material-symbols-outlined viz-select-arrow"
								aria-hidden="true"
							>
								arrow_drop_down
							</span>
						</span>
						{playMode === "jukebox" &&
						audioLoaded &&
						analysisLoaded &&
						vizDescription ? (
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
								aria-label={t("playback.visualization")}
								aria-describedby={vizDescription ? "viz-description" : undefined}
								disabled={vizSelectDisabled}
								value={String(activeVizIndex)}
								onChange={(event) => {
									const idx = Number(event.target.value);
									if (Number.isFinite(idx)) {
										// Report the label, not the index: reordering the label list
										// would otherwise silently remap historical data.
										trackEvent("select_viz", {
											viz: VISUALIZATION_LABELS[idx] ?? String(idx),
										});
										setActiveVisualization(idx);
									}
								}}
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
							<span
								className="material-symbols-outlined viz-select-arrow"
								aria-hidden="true"
							>
								arrow_drop_down
							</span>
						</span>
						{playMode === "jukebox" &&
						audioLoaded &&
						analysisLoaded &&
						vizDescription ? (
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
			</div>
			<label className="canonizer-finish">
				<input
					type="checkbox"
					id="canonizer-finish"
					checked={finishOutSong}
					onChange={(event) => {
						setFinishOutSong(event.target.checked);
						setCanonizerFinish(event.target.checked);
					}}
				/>
				<span>{t("playback.finishTrack")}</span>
			</label>
			<label className="wubmachine-loop">
				<input
					type="checkbox"
					id="wubmachine-loop"
					checked={loopTrack}
					onChange={(event) => {
						setLoopTrack(event.target.checked);
						setWubMachineLoop(event.target.checked);
					}}
				/>
				<span>{t("playback.loopTrack")}</span>
			</label>
			<label className="songsync-loop">
				<input
					type="checkbox"
					id="songsync-loop"
					checked={songSyncLoop}
					onChange={(event) =>
						setSongSyncLoop(getAppContext(), event.target.checked)
					}
				/>
				<span>{t("playback.loopTrack")}</span>
			</label>
		</>
	);
}
