import { readWithProgress } from "@forever-jukebox/shared/net/readWithProgress";
import type { VisualDensity } from "@forever-jukebox/shared/viz/JukeboxViz";
import type {
  BarAlignmentMode,
  CustomMeterPreset,
  MeterSection,
} from "@forever-jukebox/shared";
import type { TrackMeta } from "@forever-jukebox/shared/types";
import { getDeleteToken, removeDeleteToken, saveDeleteToken } from "./delete-tokens";
import type { FavoriteTrack } from "./favorites";
import { maxFavorites } from "./favorites";

type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null;
}

type AnalysisBase = {
  source_id?: string;
  source_provider?: string;
  created_at?: string;
  bpm_multiplier?: number;
  bpm_locked?: boolean;
  forced_bpm?: number | null;
  visual_subdivisions?: VisualDensity;
};

export type AnalysisInProgress = AnalysisBase & {
  status: "downloading" | "queued" | "processing";
  id: string;
  progress?: number;
  message?: string;
};

export type AnalysisResult = Record<string, unknown> & {
  track?: TrackMeta;
};

export type AnalysisComplete = AnalysisBase & {
  status: "complete";
  id: string;
  result: AnalysisResult;
  track?: TrackMeta;
};

export type AnalysisFailed = AnalysisBase & {
  status: "failed";
  id?: string;
  error?: string;
  error_code?: string;
};

export type AnalysisResponse =
  | AnalysisInProgress
  | AnalysisComplete
  | AnalysisFailed;

export type SpotifySearchItem = {
  id?: string;
  name?: string;
  artist?: string;
  duration?: number;
  image?: string | null;
  job_id?: string | null;
  source_provider?: string | null;
};

export type YoutubeSearchItem = {
  id?: string;
  title?: string;
  duration?: number;
};

export type TopSongItem = {
  id?: string;
  title?: string;
  artist?: string;
  source_id?: string;
  source_provider?: string;
  play_count?: number;
};

export type TrackReportReason = "wrong_track" | "bad_audio" | "other";

export type ReportedTrackItem = {
  id: string;
  title?: string | null;
  artist?: string | null;
  source_provider?: string | null;
  reason: string;
  reported_at: string;
};

export type TrackMetadataResponse = {
  id: string;
  title: string;
  artist: string;
};

export type AppConfig = {
  allow_user_upload: boolean;
  allow_user_url: boolean;
  allow_favorites_sync?: boolean;
  allow_track_reports?: boolean;
  allow_lyrics?: boolean;
  reanalyze_admin_only?: boolean;
  max_upload_size?: number | null;
  allowed_upload_exts?: string[] | null;
  max_track_length?: number | null;
  max_favorites?: number | null;
  hosted_by_name?: string | null;
  hosted_by_url?: string | null;
  feedback_form?: string | null;
};

export type LyricsApiResponse = {
  status: "found" | "not_found";
  track_id?: string | null;
  matched_title?: string | null;
  matched_artist?: string | null;
  matched_duration?: number | null;
  pinned?: boolean;
  lyrics?: unknown;
};

export type LyricsSearchItem = {
  id: string;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  duration?: number | null;
  tier?: string | null;
  is_variant?: boolean;
  lyrics_type?: string | null;
  lyrics_source?: string | null;
};

export type LyricsImportFormat = "auto" | "ttml" | "lrc" | "json" | "text";

export type LyricsManualPayload = {
  track_id?: string | null;
  content?: string | null;
  format?: LyricsImportFormat;
  matched_title?: string | null;
  matched_artist?: string | null;
  matched_duration?: number | null;
};

export type FavoritesSyncResponse = {
  code?: string;
  count?: number;
  favorites?: FavoriteTrack[];
};

export type FavoritesSyncPayload = {
  favorites?: FavoriteTrack[];
};

async function fetchJson(url: string, options?: RequestInit) {
  const response = await fetch(url, options);
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let code: string | undefined;
    try {
      const payload = await response.json();
      const extracted = extractApiError(payload);
      if (extracted) {
        message = extracted.message;
        code = extracted.code;
      }
    } catch {
      // Ignore non-JSON error payloads.
    }
    const error = new Error(message);
    const extended = error as Error & { status?: number; code?: string };
    extended.status = response.status;
    extended.code = code;
    throw error;
  }
  return response.json();
}

function extractApiError(data: unknown): { message: string; code?: string } | null {
  if (!isRecord(data)) {
    return null;
  }
  const detail = data.detail;
  if (typeof detail === "string") {
    return { message: detail };
  }
  if (isRecord(detail)) {
    const message = typeof detail.message === "string" ? detail.message : null;
    const code = typeof detail.error_code === "string" ? detail.error_code : undefined;
    if (message) {
      return { message, code };
    }
  }
  return null;
}

function rememberDeleteToken(data: unknown) {
  if (isRecord(data) && typeof data.id === "string" && typeof data.delete_token === "string") {
    saveDeleteToken(data.id, data.delete_token);
  }
}

function parseAnalysisResponse(data: unknown): AnalysisResponse | null {
  if (!isRecord(data)) {
    return null;
  }
  const status = typeof data.status === "string" ? data.status : null;
  const id = typeof data.id === "string" ? data.id : undefined;
  let sourceId: string | undefined;
  if (typeof data.source_id === "string") {
    sourceId = data.source_id;
  } else if (typeof data.youtube_id === "string") {
    sourceId = data.youtube_id;
  }
  const sourceProvider =
    typeof data.source_provider === "string" ? data.source_provider : undefined;
  const createdAt =
    typeof data.created_at === "string" ? data.created_at : undefined;
  const bpmMultiplier =
    typeof data.bpm_multiplier === "number" &&
    Number.isFinite(data.bpm_multiplier)
      ? data.bpm_multiplier
      : undefined;
  const bpmLocked =
    typeof data.bpm_locked === "boolean" ? data.bpm_locked : undefined;
  let forcedBpm: number | null | undefined;
  if (
    typeof data.forced_bpm === "number" &&
    Number.isFinite(data.forced_bpm) &&
    data.forced_bpm > 0
  ) {
    forcedBpm = data.forced_bpm;
  } else if (data.forced_bpm === null) {
    forcedBpm = null;
  }
  const visualSubdivisions: VisualDensity | undefined =
    data.visual_subdivisions === 1 ||
    data.visual_subdivisions === 2 ||
    data.visual_subdivisions === 4 ||
    data.visual_subdivisions === 8 ||
    data.visual_subdivisions === 16 ||
    data.visual_subdivisions === 32 ||
    data.visual_subdivisions === 64 ||
    data.visual_subdivisions === 128
      ? data.visual_subdivisions
      : undefined;
  const progress = typeof data.progress === "number" ? data.progress : undefined;
  const message = typeof data.message === "string" ? data.message : undefined;
  if (status === "downloading" || status === "queued" || status === "processing") {
    if (!id) {
      return null;
    }
    return {
      status,
      id,
      progress,
      message,
      source_id: sourceId,
      source_provider: sourceProvider,
      created_at: createdAt,
      bpm_multiplier: bpmMultiplier,
      bpm_locked: bpmLocked,
      forced_bpm: forcedBpm,
      visual_subdivisions: visualSubdivisions,
    };
  }
  if (status === "failed") {
    return {
      status,
      id,
      source_id: sourceId,
      source_provider: sourceProvider,
      created_at: createdAt,
      bpm_multiplier: bpmMultiplier,
      bpm_locked: bpmLocked,
      forced_bpm: forcedBpm,
      visual_subdivisions: visualSubdivisions,
      error: typeof data.error === "string" ? data.error : undefined,
      error_code: typeof data.error_code === "string" ? data.error_code : undefined,
    };
  }
  if (status === "complete") {
    if (!id || data.result === undefined) {
      return null;
    }
    return {
      status,
      id,
      result: data.result as AnalysisResult,
      source_id: sourceId,
      source_provider: sourceProvider,
      created_at: createdAt,
      bpm_multiplier: bpmMultiplier,
      bpm_locked: bpmLocked,
      forced_bpm: forcedBpm,
      visual_subdivisions: visualSubdivisions,
      track: isRecord(data.track) ? (data.track as TrackMeta) : undefined,
    };
  }
  if (id && data.result !== undefined) {
    return {
      status: "complete",
      id,
      result: data.result as AnalysisResult,
      source_id: sourceId,
      source_provider: sourceProvider,
      created_at: createdAt,
      bpm_multiplier: bpmMultiplier,
      bpm_locked: bpmLocked,
      forced_bpm: forcedBpm,
      visual_subdivisions: visualSubdivisions,
      track: isRecord(data.track) ? (data.track as TrackMeta) : undefined,
    };
  }
  return null;
}

// The API's 404 detail for a job id it has no row for.
const JOB_NOT_FOUND_DETAIL = "Job not found";

// Null only when the API says the job does not exist; any other 404 (a proxy or a
// missing route) throws like other failed requests.
export async function fetchAnalysis(jobId: string, signal?: AbortSignal) {
  const response = await fetch(`/api/analysis/${encodeURIComponent(jobId)}`, {
    signal,
  });
  if (response.status === 404) {
    const data: unknown = await response.json().catch(() => null);
    if (extractApiError(data)?.message === JOB_NOT_FOUND_DETAIL) {
      return null;
    }
  }
  if (!response.ok) {
    const error = new Error(`Request failed (${response.status})`);
    (error as Error & { status?: number }).status = response.status;
    throw error;
  }
  const data = await response.json();
  return parseAnalysisResponse(data);
}

export async function retryJob(jobId: string) {
  const data = await fetchJson(`/api/jobs/${encodeURIComponent(jobId)}/retry`, {
    method: "POST",
  });
  return parseAnalysisResponse(data);
}

export async function fetchAudio(
  jobId: string,
  signal?: AbortSignal,
  onProgress?: (fraction: number) => void,
) {
  const response = await fetch(`/api/audio/${encodeURIComponent(jobId)}`, {
    // The server can replace a job's audio, so a cached copy must be revalidated.
    cache: "no-cache",
    signal,
  });
  if (!response.ok) {
    const error = new Error(`Audio download failed (${response.status})`);
    (error as Error & { status?: number }).status = response.status;
    throw error;
  }
  return readWithProgress(response, onProgress);
}

export async function startYoutubeAnalysis(payload: {
  youtube_id: string;
  title?: string;
  artist?: string;
}) {
  const data = await fetchJson("/api/analysis/youtube", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  rememberDeleteToken(data);
  return parseAnalysisResponse(data);
}

export async function startUrlAnalysis(payload: {
  url: string;
  title?: string;
  artist?: string;
}) {
  const data = await fetchJson("/api/analysis/url", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  rememberDeleteToken(data);
  return parseAnalysisResponse(data);
}

export async function uploadAudio(file: File) {
  const body = new FormData();
  body.append("file", file);
  const data = await fetchJson("/api/upload", { method: "POST", body });
  rememberDeleteToken(data);
  return parseAnalysisResponse(data);
}

export async function searchSpotify(query: string) {
  const data = await fetchJson(
    `/api/search/spotify?q=${encodeURIComponent(query)}`
  );
  return Array.isArray(data?.items) ? (data.items as SpotifySearchItem[]) : [];
}

export async function searchYoutube(query: string, duration: number) {
  const data = await fetchJson(
    `/api/search/youtube?q=${encodeURIComponent(
      query
    )}&target_duration=${encodeURIComponent(duration)}`
  );
  return Array.isArray(data?.items) ? (data.items as YoutubeSearchItem[]) : [];
}

export async function fetchTopSongs(
  limit: number,
  sortBy?: string,
  offset = 0,
  query?: string,
) {
  let url = `/api/top?limit=${encodeURIComponent(limit)}`;
  if (offset > 0) {
    url += `&offset=${encodeURIComponent(offset)}`;
  }
  if (sortBy) {
    url += `&sort_by=${encodeURIComponent(sortBy)}`;
  }
  if (query && query.trim()) {
    url += `&q=${encodeURIComponent(query.trim())}`;
  }
  const data = await fetchJson(url);
  return Array.isArray(data?.items) ? (data.items as TopSongItem[]) : [];
}

export async function fetchTrendingSongs() {
  const data = await fetchJson("/api/trending?limit=25");
  return Array.isArray(data?.items) ? (data.items as TopSongItem[]) : [];
}

export async function fetchRecentSongs(limit: number) {
  const data = await fetchJson(`/api/recent?limit=${encodeURIComponent(limit)}`);
  return Array.isArray(data?.items) ? (data.items as TopSongItem[]) : [];
}

export async function fetchAppConfig(): Promise<AppConfig> {
  const data = await fetchJson("/api/app-config");
  return data as AppConfig;
}

export async function recordPlay(jobId: string) {
  const response = await fetch(`/api/plays/${encodeURIComponent(jobId)}`, {
    method: "POST",
  });
  if (!response.ok) {
    throw new Error(`Play count failed (${response.status})`);
  }
}

export async function deleteJob(jobId: string, adminKey?: string | null) {
  const options: RequestInit = { method: "DELETE" };
  const headers: Record<string, string> = {};
  if (adminKey) {
    headers["X-Admin-Key"] = adminKey;
  }
  const deleteToken = getDeleteToken(jobId);
  if (deleteToken) {
    headers["X-Delete-Token"] = deleteToken;
  }
  if (Object.keys(headers).length > 0) {
    options.headers = headers;
  }
  const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, options);
  if (!response.ok) {
    const error = new Error(`Delete failed (${response.status})`);
    (error as Error & { status?: number }).status = response.status;
    throw error;
  }
  removeDeleteToken(jobId);
}

export async function reportTrack(jobId: string, reason: TrackReportReason) {
  await fetchJson(`/api/reports/${encodeURIComponent(jobId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reason }),
  });
}

export async function fetchReportedTracks(adminKey: string) {
  const data = await fetchJson("/api/reports", {
    headers: { "X-Admin-Key": adminKey },
  });
  return Array.isArray(data?.items) ? (data.items as ReportedTrackItem[]) : [];
}

export async function dismissTrackReport(jobId: string, adminKey: string) {
  await fetchJson(`/api/reports/${encodeURIComponent(jobId)}`, {
    method: "DELETE",
    headers: { "X-Admin-Key": adminKey },
  });
}

/**
 * Updates a track's stored title and artist via the admin rename endpoint.
 */
export async function renameTrack(
  jobId: string,
  payload: { title: string; artist: string },
  adminKey: string,
): Promise<TrackMetadataResponse> {
  const data = await fetchJson(`/api/jobs/${encodeURIComponent(jobId)}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      "X-Admin-Key": adminKey,
    },
    body: JSON.stringify(payload),
  });
  return data as TrackMetadataResponse;
}

/**
 * Triggers server-side BPM reanalysis (0.5x/1x/2x or forced steady BPM) or updates the admin BPM lock for a job.
 */
export async function reanalyzeJob(
  jobId: string,
  payload: {
    bpm_multiplier?: 0.5 | 1 | 2;
    forced_bpm?: number | null;
    bpm_locked?: boolean;
    visual_subdivisions?: VisualDensity;
  },
  adminKey?: string | null,
): Promise<AnalysisResponse | null> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (adminKey) {
    headers["X-Admin-Key"] = adminKey;
  }
  const data = await fetchJson(`/api/jobs/${encodeURIComponent(jobId)}/reanalyze`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  return parseAnalysisResponse(data);
}

export async function fetchJobBySource(
  sourceProvider: string,
  sourceId: string,
): Promise<AnalysisResponse | null> {
  const response = await fetch(
    `/api/jobs/by-source/${encodeURIComponent(sourceProvider)}/${encodeURIComponent(sourceId)}`
  );
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`Lookup failed (${response.status})`);
  }
  const data = await response.json();
  return parseAnalysisResponse(data);
}

export async function fetchJobByTrack(
  title: string,
  artist: string
): Promise<AnalysisResponse | null> {
  const params = new URLSearchParams({ title, artist });
  const response = await fetch(`/api/jobs/by-track?${params.toString()}`);
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`Lookup failed (${response.status})`);
  }
  const data = await response.json();
  return parseAnalysisResponse(data);
}

export async function createFavoritesSync(favorites: FavoriteTrack[]) {
  const payload = { favorites: favorites.slice(0, maxFavorites()) };
  const data = await fetchJson("/api/favorites/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return data as FavoritesSyncResponse;
}

export async function updateFavoritesSync(code: string, favorites: FavoriteTrack[]) {
  const payload = { favorites: favorites.slice(0, maxFavorites()) };
  const data = await fetchJson(
    `/api/favorites/sync/${encodeURIComponent(code)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  return data as FavoritesSyncResponse;
}

export async function fetchJobLyrics(
  jobId: string,
  options?: {
    signal?: AbortSignal;
    refresh?: boolean;
    duration?: number | null;
  },
): Promise<LyricsApiResponse> {
  const params = new URLSearchParams();
  if (options?.refresh) {
    params.set("refresh", "true");
  }
  if (
    typeof options?.duration === "number" &&
    Number.isFinite(options.duration) &&
    options.duration > 0
  ) {
    params.set("duration", String(options.duration));
  }
  const query = params.toString();
  const url = `/api/lyrics/${encodeURIComponent(jobId)}${query ? `?${query}` : ""}`;
  return (await fetchJson(url, { signal: options?.signal })) as LyricsApiResponse;
}

/**
 * Searches Spicy Lyrics candidates for manual track selection.
 */
export async function searchSpicyLyrics(
  params: {
    q?: string;
    title?: string;
    artist?: string;
    duration?: number | null;
    limit?: number;
    probe?: boolean;
  },
  signal?: AbortSignal,
): Promise<LyricsSearchItem[]> {
  const query = new URLSearchParams();
  if (params.q && params.q.trim()) {
    query.set("q", params.q.trim());
  }
  if (params.title && params.title.trim()) {
    query.set("title", params.title.trim());
  }
  if (params.artist && params.artist.trim()) {
    query.set("artist", params.artist.trim());
  }
  if (
    typeof params.duration === "number" &&
    Number.isFinite(params.duration) &&
    params.duration > 0
  ) {
    query.set("duration", String(params.duration));
  }
  if (typeof params.limit === "number") {
    query.set("limit", String(params.limit));
  }
  if (typeof params.probe === "boolean") {
    query.set("probe", params.probe ? "true" : "false");
  }
  const data = await fetchJson(`/api/lyrics/search?${query.toString()}`, {
    signal,
  });
  return Array.isArray(data?.items) ? (data.items as LyricsSearchItem[]) : [];
}

/**
 * Statelessly resolves a manual track ID or parses imported TTML/LRC/JSON/text lyrics.
 */
export async function resolveManualLyrics(
  payload: LyricsManualPayload,
): Promise<LyricsApiResponse> {
  return (await fetchJson("/api/lyrics/manual", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })) as LyricsApiResponse;
}

/**
 * Persists admin-pinned canonical server-side lyrics for a job (TTML/LRC/JSON/text or track ID).
 */
export async function saveAdminLyrics(
  jobId: string,
  payload: LyricsManualPayload,
  adminKey: string,
): Promise<LyricsApiResponse> {
  return (await fetchJson(`/api/admin/lyrics/${encodeURIComponent(jobId)}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Admin-Key": adminKey,
    },
    body: JSON.stringify(payload),
  })) as LyricsApiResponse;
}

/**
 * Clears any admin-pinned or cached server-side lyrics for a job so it reverts to auto-matching.
 */
export async function clearAdminLyrics(
  jobId: string,
  adminKey: string,
): Promise<void> {
  await fetchJson(`/api/admin/lyrics/${encodeURIComponent(jobId)}`, {
    method: "DELETE",
    headers: { "X-Admin-Key": adminKey },
  });
}

export interface MeterMapApiResponse {
  status: "found" | "not_found";
  pinned: boolean;
  name: string | null;
  note: string | null;
  recommendedAlignment: BarAlignmentMode | null;
  sections: MeterSection[];
  updated_at: string | null;
}

export interface MeterMapPinPayload {
  sections: MeterSection[];
  name?: string | null;
  note?: string | null;
  recommendedAlignment?: BarAlignmentMode | null;
}

export interface MeterPresetUpsertPayload {
  id?: string | null;
  name: string;
  dsl?: string | null;
  sections: MeterSection[];
}

/**
 * Fetches any admin-pinned meter map stored on the server for a job.
 */
export async function fetchJobMeterMap(
  jobId: string,
  signal?: AbortSignal,
): Promise<MeterMapApiResponse | null> {
  const response = await fetch(
    `/api/meter-map/${encodeURIComponent(jobId)}`,
    { signal },
  );
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    const error = new Error(`Meter map request failed (${response.status})`);
    (error as Error & { status?: number }).status = response.status;
    throw error;
  }
  return (await response.json()) as MeterMapApiResponse;
}

/**
 * Persists an admin-pinned canonical meter map for a job on the server.
 */
export async function saveAdminMeterMap(
  jobId: string,
  payload: MeterMapPinPayload,
  adminKey: string,
): Promise<MeterMapApiResponse> {
  return (await fetchJson(
    `/api/admin/meter-map/${encodeURIComponent(jobId)}`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "X-Admin-Key": adminKey,
      },
      body: JSON.stringify(payload),
    },
  )) as MeterMapApiResponse;
}

/**
 * Removes an admin-pinned meter map for a job on the server.
 */
export async function clearAdminMeterMap(
  jobId: string,
  adminKey: string,
): Promise<void> {
  await fetchJson(`/api/admin/meter-map/${encodeURIComponent(jobId)}`, {
    method: "DELETE",
    headers: { "X-Admin-Key": adminKey },
  });
}

/**
 * Fetches reusable saved custom odd-meter presets from the server.
 */
export async function fetchMeterPresets(
  signal?: AbortSignal,
): Promise<CustomMeterPreset[]> {
  const data = await fetchJson("/api/meter-presets", { signal });
  return Array.isArray(data?.items)
    ? (data.items as CustomMeterPreset[])
    : [];
}

/**
 * Creates or updates a reusable custom odd-meter preset on the server.
 */
export async function saveAdminMeterPreset(
  payload: MeterPresetUpsertPayload,
  adminKey: string,
): Promise<{ item: CustomMeterPreset; items: CustomMeterPreset[] }> {
  const data = await fetchJson("/api/admin/meter-presets", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Admin-Key": adminKey,
    },
    body: JSON.stringify(payload),
  });
  return {
    item: data.item as CustomMeterPreset,
    items: Array.isArray(data.items)
      ? (data.items as CustomMeterPreset[])
      : [],
  };
}

/**
 * Deletes a reusable custom odd-meter preset from the server.
 */
export async function deleteAdminMeterPreset(
  presetId: string,
  adminKey: string,
): Promise<CustomMeterPreset[]> {
  const data = await fetchJson(
    `/api/admin/meter-presets/${encodeURIComponent(presetId)}`,
    {
      method: "DELETE",
      headers: { "X-Admin-Key": adminKey },
    },
  );
  return Array.isArray(data?.items)
    ? (data.items as CustomMeterPreset[])
    : [];
}

export async function fetchFavoritesSync(code: string) {
  const data = await fetchJson(
    `/api/favorites/sync/${encodeURIComponent(code)}`
  );
  const payload = data as FavoritesSyncPayload;
  return Array.isArray(payload.favorites)
    ? (payload.favorites as FavoriteTrack[])
    : [];
}
