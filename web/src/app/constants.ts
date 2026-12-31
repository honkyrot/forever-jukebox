export {
  AUTOCANONIZER_NON_LINEAR_VISUALIZATIONS,
  AUTOCANONIZER_THREE_D_VISUALIZATIONS,
  AUTOCANONIZER_VISUALIZATION_DESCRIPTIONS,
  AUTOCANONIZER_VISUALIZATION_LABELS,
  DEFAULT_AUTOCANONIZER_VISUALIZATION_INDEX,
  DEFAULT_MULTI_TRACK_VISUALIZATION_INDEX,
  DEFAULT_SONG_SYNC_VISUALIZATION_INDEX,
  DEFAULT_VISUALIZATION_INDEX,
  MULTI_TRACK_VISUALIZATION_DESCRIPTION,
  MULTI_TRACK_VISUALIZATION_DESCRIPTIONS,
  MULTI_TRACK_VISUALIZATION_LABELS,
  NON_LINEAR_VISUALIZATIONS,
  SONG_SYNC_VISUALIZATION_DESCRIPTIONS,
  SONG_SYNC_VISUALIZATION_LABELS,
  VISUALIZATION_DESCRIPTIONS,
  VISUALIZATION_LABELS,
  getAutocanonizerVisualizationDescription,
  getAutocanonizerVisualizationDimension,
  getMultiTrackVisualizationDescription,
  getMultiTrackVisualizationDimension,
  getSongSyncVisualizationDescription,
  getVisualizationDescription,
  getVisualizationDimension,
  isNonLinearAutocanonizerVisualization,
  isNonLinearVisualization,
  isThreeDAutocanonizerVisualization,
  isThreeDMultiTrackVisualization,
  isThreeDVisualization,
  multiTrackVisualizationSeparatesPairedEdges,
  visualizationSeparatesPairedEdges,
  type VisualizationDimension,
} from "@forever-jukebox/shared/constants/visualization";

export const ANALYSIS_POLL_INTERVAL_MS = 2000;
export const LISTEN_TIMER_INTERVAL_MS = 200;
export const TOP_SONGS_LIMIT = 25;

// localStorage keys for the viz controls. Shared so the writer (playback-ui)
// and the reader (VizTop's checkbox seed) can never drift apart.
export const VIZ_STORAGE_KEY = "fj-viz";
export const MULTI_VIZ_STORAGE_KEY = "fj-multi-viz";
export const SONG_SYNC_VIZ_STORAGE_KEY = "fj-songsync-viz";
export const AUTOCANONIZER_VIZ_STORAGE_KEY = "fj-autocanonizer-viz";
export const CANONIZER_FINISH_KEY = "fj-canonizer-finish";
export const WUB_MACHINE_LOOP_KEY = "fj-wub-machine-loop";
