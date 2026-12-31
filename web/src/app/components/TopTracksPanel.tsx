import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { getAdminKey, isAdminMode } from "../admin";
import {
  dismissTrackReport,
  fetchRecentSongs,
  fetchReportedTracks,
  fetchTopSongs,
  fetchTrendingSongs,
  type ReportedTrackItem,
} from "../api";
import { TOP_SONGS_LIMIT } from "../constants";
import { formatErrorForDisplay } from "../errorDisplay";
import {
  favoriteDisplayArtist,
  favoriteToPlaylistTrack,
  favoriteTuningParams,
  filterFavorites,
  maxFavorites,
  sortFavoritesForDisplay,
  type FavoriteTrack,
  type FavoritesDisplaySort,
} from "../favorites";
import { normalizePlaylistSourceType, type PlaylistTrack } from "../playlist";
import type { PlayMode } from "@forever-jukebox/shared/constants/playback";
import { Modal, ModalHeader } from "@forever-jukebox/shared/ui/Modal";
import {
  useAppStore,
  type TopSongsItem,
  type TopSongsListState,
  type TopSongsListTabId,
} from "../store";
import { pathForTrack, urlForTrack } from "../tabs";
import { isModifiedClick, showToast } from "../ui";
import {
  createSyncCode,
  enterSyncCode,
  refreshFavoritesFromSync,
  removeFavoriteWithToast,
  selectFavorite,
} from "../favorites-actions";
import { addToPlaylist } from "../playlist-actions";
import { trackEvent } from "../analytics";
import { loadAutocanonizerMix, loadMultiTrackMix } from "../playback";
import { getAppContext } from "../runtime";
import { selectTrack } from "../track-select";
import {
  DEFAULT_TRACK_LIST_SORT,
  displayTrackArtist,
  nextTrackListSort,
  sortTrackRows,
  type TrackListSort,
  type TrackListSortKey,
} from "../track-list-sort";
import i18n from "../i18n";
import { useTranslation } from "react-i18next";
import { PlaylistAddButton } from "./PlaylistAddButton";

type TopSongsTabId =
  | "top"
  | "trending"
  | "all-time"
  | "recent"
  | "search"
  | "reported"
  | "favorites";

const LIST_CONFIG: Record<
  TopSongsListTabId,
  {
    loadingText: () => string;
    emptyText: () => string;
    errorPrefix: () => string;
    listId: string;
    fetchItems: () => Promise<TopSongsItem[]>;
  }
> = {
  top: {
    loadingText: () => i18n.t("topTracks.loadingTop"),
    emptyText: () => i18n.t("topTracks.emptyTop"),
    errorPrefix: () => i18n.t("topTracks.topError"),
    listId: "top-songs",
    fetchItems: () => fetchTopSongs(TOP_SONGS_LIMIT),
  },
  trending: {
    loadingText: () => i18n.t("topTracks.loadingTrending"),
    emptyText: () => i18n.t("topTracks.emptyTrending"),
    errorPrefix: () => i18n.t("topTracks.trendingError"),
    listId: "trending-songs",
    fetchItems: () => fetchTrendingSongs(),
  },
  recent: {
    loadingText: () => i18n.t("topTracks.loadingRecent"),
    emptyText: () => i18n.t("topTracks.emptyRecent"),
    errorPrefix: () => i18n.t("topTracks.recentError"),
    listId: "recent-songs",
    fetchItems: () => fetchRecentSongs(TOP_SONGS_LIMIT),
  },
};

function topSongKey(item: TopSongsItem, label: string) {
  if (typeof item.id === "string" && item.id) {
    return item.id;
  }
  return `${item.source_provider ?? ""}\u0000${item.source_id ?? ""}\u0000${label}`;
}

function modalStatusClassName(status: { error?: boolean } | null) {
  if (!status) {
    return "modal-status hidden";
  }
  return status.error ? "modal-status error" : "modal-status";
}

function topSongsTitle(subtab: TopSongsTabId) {
  switch (subtab) {
    case "top":
      return i18n.t("topTracks.top25");
    case "trending":
      return i18n.t("topTracks.trending");
    case "all-time":
      return "All Tracks";
    case "recent":
      return i18n.t("topTracks.recent");
    case "search":
      return i18n.t("common.search");
    case "reported":
      return i18n.t("topTracks.reported");
    case "favorites":
      return i18n.t("common.favorites");
  }
}

function nextFavoritesSort(
  prev: FavoritesDisplaySort,
  key: FavoritesDisplaySort["key"],
): FavoritesDisplaySort {
  if (prev.key !== key) {
    return { key, direction: "asc" };
  }
  return { key, direction: prev.direction === "asc" ? "desc" : "asc" };
}

type TrackListTableRow = {
  rowKey: string;
  rank: number;
  title: string;
  artist: string;
  listenId: string;
  href?: string;
  sourceType?: PlaylistTrack["sourceType"];
  playlistTrack?: PlaylistTrack;
  extraCell?: React.ReactNode;
  actionsCell?: React.ReactNode;
  onSelect?: () => void;
};

// Shown for saved tuning in any play mode, since a switch to jukebox applies it.
function TuneIcon({ tuningParams }: { tuningParams?: string | null }) {
  const { t } = useTranslation();
  if (!tuningParams) {
    return null;
  }
  return (
    <>
      {" "}
      <span
        className="material-symbols-outlined favorite-tune-icon"
        aria-hidden="true"
        title={t("favorites.customTuning")}
      >
        tune
      </span>
    </>
  );
}

/**
 * Renders a sortable column header button for track list tables.
 */
function TrackListSortHeader({
  sortKey,
  label,
  sort,
  onSort,
  className,
  ariaLabel,
  title,
  allowDescending = true,
}: {
  sortKey: TrackListSortKey;
  label: string;
  sort: TrackListSort;
  onSort: (key: TrackListSortKey) => void;
  className: string;
  ariaLabel?: string;
  title?: string;
  allowDescending?: boolean;
}) {
  const active = sort.key === sortKey;
  let ariaSort: "ascending" | "descending" | "none" = "none";
  if (active) {
    ariaSort =
      allowDescending && sort.direction === "desc" ? "descending" : "ascending";
  }
  const iconName =
    allowDescending && sort.direction === "desc"
      ? "arrow_downward"
      : "arrow_upward";
  return (
    <th scope="col" className={className} aria-sort={ariaSort}>
      <button
        type="button"
        className="track-sort-button"
        data-track-sort={sortKey}
        aria-label={ariaLabel}
        title={title}
        onClick={() => onSort(sortKey)}
      >
        <span>{label}</span>
        {active ? (
          <span
            className="material-symbols-outlined track-sort-icon"
            aria-hidden="true"
          >
            {iconName}
          </span>
        ) : null}
      </button>
    </th>
  );
}

/**
 * Renders a shared sortable track table with rank, title, artist, optional extra column, and actions.
 */
function TrackListTable({
  variant = "default",
  sort,
  onSort,
  extraHeader,
  rows,
}: {
  variant?: "default" | "with-plays" | "reported";
  sort: TrackListSort;
  onSort: (key: TrackListSortKey) => void;
  extraHeader?: { className: string; label: string };
  rows: TrackListTableRow[];
}) {
  const { t } = useTranslation();
  const tableClassName =
    variant === "default"
      ? "tracks-table"
      : `tracks-table tracks-table-${variant}`;

  return (
    <table className={tableClassName}>
      <thead>
        <tr>
          <TrackListSortHeader
            sortKey="default"
            label="#"
            sort={sort}
            onSort={onSort}
            className="track-rank-heading"
            ariaLabel={t("topTracks.defaultOrder")}
            title={t("topTracks.defaultOrder")}
            allowDescending={false}
          />
          <TrackListSortHeader
            sortKey="title"
            label={t("favorites.titleColumn")}
            sort={sort}
            onSort={onSort}
            className="track-title-heading"
          />
          <TrackListSortHeader
            sortKey="artist"
            label={t("favorites.artistColumn")}
            sort={sort}
            onSort={onSort}
            className="track-artist-heading"
          />
          {extraHeader ? (
            <th scope="col" className={extraHeader.className}>
              {extraHeader.label}
            </th>
          ) : null}
          <th
            scope="col"
            className="track-actions-heading"
            aria-label={t("topTracks.actionsColumn")}
          ></th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const selectable = Boolean(row.onSelect);
          const handleRowClick = row.onSelect
            ? (event: MouseEvent<HTMLTableRowElement>) => {
                const target = event.target as HTMLElement | null;
                if (target?.closest("a, button")) {
                  return;
                }
                row.onSelect?.();
              }
            : undefined;
          const handleRowKeydown = row.onSelect
            ? (event: KeyboardEvent<HTMLTableRowElement>) => {
                if (event.key !== "Enter" && event.key !== " ") {
                  return;
                }
                const target = event.target as HTMLElement | null;
                if (target?.closest("a, button")) {
                  return;
                }
                event.preventDefault();
                row.onSelect?.();
              }
            : undefined;
          return (
            <tr
              key={row.rowKey}
              className={
                selectable
                  ? "top-list-item"
                  : "top-list-item top-list-item-static"
              }
              tabIndex={selectable ? 0 : undefined}
              onClick={handleRowClick}
              onKeyDown={handleRowKeydown}
            >
              <td className="track-rank-cell">{row.rank}</td>
              <td className="track-title-cell">
                {row.listenId && row.playlistTrack ? (
                  <a
                    href={row.href ?? `/listen/${encodeURIComponent(row.listenId)}`}
                    data-track-id={row.listenId}
                    data-playlist-id={row.playlistTrack.id}
                    data-source-type={row.sourceType}
                    data-track-title={row.title}
                    data-track-artist={row.artist}
                    onClick={(event) => {
                      if (isModifiedClick(event)) {
                        return;
                      }
                      event.preventDefault();
                      row.onSelect?.();
                    }}
                  >
                    {row.title}
                    <TuneIcon tuningParams={row.playlistTrack.tuningParams} />
                  </a>
                ) : (
                  row.title
                )}
              </td>
              <td className="track-artist-cell">
                {displayTrackArtist(row.artist)}
              </td>
              {extraHeader ? row.extraCell : null}
              <td className="track-actions-cell">{row.actionsCell}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/**
 * Maps API track list items into sorted table rows for SongList, AllTimeList, and TrackSearchList.
 */
function buildTopSongTableRows(
  items: TopSongsItem[],
  sort: TrackListSort,
  uiSource: string,
  untitledLabel: string,
  includePlayCount: boolean,
  favorites: FavoriteTrack[],
  playMode: PlayMode,
): TrackListTableRow[] {
  const sorted = sortTrackRows(items, sort, (item) => ({
    title: typeof item.title === "string" ? item.title : untitledLabel,
    artist: typeof item.artist === "string" ? item.artist : "",
  }));

  return sorted.map(({ item, rank }) => {
    const title = typeof item.title === "string" ? item.title : untitledLabel;
    const artist = typeof item.artist === "string" ? item.artist : "";
    const jobId = typeof item.id === "string" ? item.id : "";
    const sourceProvider =
      typeof item.source_provider === "string" ? item.source_provider : "";
    const sourceType = normalizePlaylistSourceType(sourceProvider);
    const listenId = jobId;
    const label = artist ? `${title} — ${artist}` : title;
    const rowKey = topSongKey(item, label);
    const playCount =
      typeof item.play_count === "number" ? item.play_count : null;
    const extraCell = includePlayCount ? (
      <td className="track-plays-cell">
        {playCount !== null
          ? `${playCount} ${playCount === 1 ? "play" : "plays"}`
          : ""}
      </td>
    ) : undefined;

    if (!listenId) {
      return {
        rowKey,
        rank,
        title,
        artist,
        listenId: "",
        extraCell,
      };
    }

    const playlistTrack: PlaylistTrack = {
      id: jobId || listenId,
      sourceType,
      title,
      artist,
      duration: null,
      tuningParams: favoriteTuningParams(favorites, listenId),
    };

    return {
      rowKey,
      rank,
      title,
      artist,
      listenId,
      href: pathForTrack(listenId, playlistTrack.tuningParams, playMode),
      sourceType,
      playlistTrack,
      extraCell,
      onSelect: () => {
        trackEvent("select_track", {
          ui_source: uiSource,
          track_id: listenId,
          track_title: title,
        });
        selectTrack(listenId, playlistTrack);
      },
      actionsCell: (
        <PlaylistAddButton
          title={playlistTrack.title}
          onAdd={() => addToPlaylist(playlistTrack, uiSource)}
        />
      ),
    };
  });
}

function SongList({
  tabId,
  state,
  hidden,
}: {
  tabId: TopSongsListTabId;
  state: TopSongsListState;
  hidden: boolean;
}) {
  const { t } = useTranslation();
  const [sort, setSort] = useState<TrackListSort>(DEFAULT_TRACK_LIST_SORT);
  const favorites = useAppStore((s) => s.favorites);
  const playMode = useAppStore((s) => s.playMode);
  const config = LIST_CONFIG[tabId];
  const className = hidden ? "top-list hidden" : "top-list";
  if (state.kind === "message") {
    return (
      <div className={className} id={config.listId}>
        {state.text()}
      </div>
    );
  }
  const rows = buildTopSongTableRows(
    state.items.slice(0, TOP_SONGS_LIMIT),
    sort,
    tabId,
    t("common.untitled"),
    false,
    favorites,
    playMode,
  );
  return (
    <div className={className} id={config.listId}>
      <TrackListTable
        sort={sort}
        onSort={(key) => setSort((prev) => nextTrackListSort(prev, key))}
        rows={rows}
      />
    </div>
  );
}

const ALL_TIME_PAGE_LIMIT = 50;

function AllTimeList({
  active,
  sortBy,
  reloadToken,
}: {
  active: boolean;
  sortBy: string;
  reloadToken: number;
}) {
  const { t } = useTranslation();
  const favorites = useAppStore((s) => s.favorites);
  const playMode = useAppStore((s) => s.playMode);
  const [items, setItems] = useState<TopSongsItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [sort, setSort] = useState<TrackListSort>(DEFAULT_TRACK_LIST_SORT);
  const loadedKeyRef = useRef<string | null>(null);

  // Reset local column sort whenever the server-side sort dropdown changes.
  useEffect(() => {
    setSort(DEFAULT_TRACK_LIST_SORT);
  }, [sortBy]);

  useEffect(() => {
    if (!active) {
      return;
    }
    const key = `${sortBy}:${reloadToken}`;
    if (loadedKeyRef.current === key) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    setErrorText(null);
    fetchTopSongs(ALL_TIME_PAGE_LIMIT, sortBy || undefined, 0)
      .then((fetched) => {
        if (cancelled) {
          return;
        }
        loadedKeyRef.current = key;
        setItems(fetched);
        setHasMore(fetched.length >= ALL_TIME_PAGE_LIMIT);
      })
      .catch((err) => {
        if (cancelled) {
          return;
        }
        setErrorText(
          i18n.t("topTracks.unavailable", {
            section: "All tracks",
            error: formatErrorForDisplay(err),
          }),
        );
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [active, sortBy, reloadToken]);

  const handleLoadMore = () => {
    if (loadingMore) {
      return;
    }
    setLoadingMore(true);
    fetchTopSongs(ALL_TIME_PAGE_LIMIT, sortBy || undefined, items.length)
      .then((fetched) => {
        setItems((prev) => [...prev, ...fetched]);
        setHasMore(fetched.length >= ALL_TIME_PAGE_LIMIT);
      })
      .catch((err) => {
        showToast(formatErrorForDisplay(err));
      })
      .finally(() => {
        setLoadingMore(false);
      });
  };

  if (!active) {
    return null;
  }
  if (loading) {
    return <div className="top-list" id="all-time-songs">{t("topTracks.loadingTop")}</div>;
  }
  if (errorText) {
    return <div className="top-list" id="all-time-songs">{errorText}</div>;
  }
  if (items.length === 0) {
    return <div className="top-list" id="all-time-songs">{t("topTracks.emptyTop")}</div>;
  }
  const rows = buildTopSongTableRows(
    items,
    sort,
    "all-time",
    t("common.untitled"),
    true,
    favorites,
    playMode,
  );
  return (
    <>
      <div className="top-list" id="all-time-songs">
        <TrackListTable
          variant="with-plays"
          sort={sort}
          onSort={(key) => setSort((prev) => nextTrackListSort(prev, key))}
          extraHeader={{
            className: "track-plays-heading",
            label: t("topTracks.playsColumn"),
          }}
          rows={rows}
        />
      </div>
      {hasMore ? (
        <div id="all-time-load-more-container" className="all-time-load-more">
          <button
            type="button"
            id="all-time-load-more"
            disabled={loadingMore}
            onClick={handleLoadMore}
          >
            {loadingMore ? "Loading..." : "Load More"}
          </button>
        </div>
      ) : null}
    </>
  );
}

/**
 * Renders searchable analyzed tracks from /api/top with inline playlist-add buttons.
 */
function TrackSearchList({
  active,
  query,
  reloadToken,
}: {
  active: boolean;
  query: string;
  reloadToken: number;
}) {
  const { t } = useTranslation();
  const favorites = useAppStore((s) => s.favorites);
  const playMode = useAppStore((s) => s.playMode);
  const [items, setItems] = useState<TopSongsItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [sort, setSort] = useState<TrackListSort>(DEFAULT_TRACK_LIST_SORT);

  useEffect(() => {
    if (!active) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    setErrorText(null);
    fetchTopSongs(ALL_TIME_PAGE_LIMIT, undefined, 0, query)
      .then((fetched) => {
        if (!cancelled) {
          setItems(fetched);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorText(
            i18n.t("topTracks.unavailable", {
              section: i18n.t("common.search"),
              error: formatErrorForDisplay(err),
            }),
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [active, query, reloadToken]);

  if (!active) {
    return null;
  }
  if (loading) {
    return (
      <div className="top-list" id="search-tracks-songs">
        {t("topTracks.loadingTop")}
      </div>
    );
  }
  if (errorText) {
    return (
      <div className="top-list" id="search-tracks-songs">
        {errorText}
      </div>
    );
  }
  const normalizedQuery = query.trim().toLowerCase();
  const visibleItems = normalizedQuery
    ? items.filter((item) => {
        const titleText = (item.title ?? "").toLowerCase();
        const artistText = (item.artist ?? "").toLowerCase();
        return (
          titleText.includes(normalizedQuery) ||
          artistText.includes(normalizedQuery)
        );
      })
    : items;
  if (visibleItems.length === 0) {
    return (
      <div className="top-list" id="search-tracks-songs">
        {t("topTracks.emptyTop")}
      </div>
    );
  }
  const rows = buildTopSongTableRows(
    visibleItems,
    sort,
    "search-tracks",
    t("common.untitled"),
    true,
    favorites,
    playMode,
  );
  return (
    <div className="top-list" id="search-tracks-songs">
      <TrackListTable
        variant="with-plays"
        sort={sort}
        onSort={(key) => setSort((prev) => nextTrackListSort(prev, key))}
        extraHeader={{
          className: "track-plays-heading",
          label: t("topTracks.playsColumn"),
        }}
        rows={rows}
      />
    </div>
  );
}

type ReportedListState =
  | { kind: "message"; text: () => string }
  | { kind: "loaded"; items: ReportedTrackItem[] };

function ReportedList({
  active,
  reloadToken,
}: {
  active: boolean;
  reloadToken: number;
}) {
  const { t } = useTranslation();
  const [sort, setSort] = useState<TrackListSort>(DEFAULT_TRACK_LIST_SORT);
  const [state, setState] = useState<ReportedListState>({
    kind: "message",
    text: () => i18n.t("topTracks.loadingReported"),
  });

  useEffect(() => {
    if (!active) {
      return;
    }
    let cancelled = false;
    setState({
      kind: "message",
      text: () => i18n.t("topTracks.loadingReported"),
    });
    fetchReportedTracks(getAdminKey() ?? "")
      .then((items) => {
        if (cancelled) {
          return;
        }
        setState(
          items.length === 0
            ? {
                kind: "message",
                text: () => i18n.t("topTracks.emptyReported"),
              }
            : { kind: "loaded", items },
        );
      })
      .catch((err) => {
        if (cancelled) {
          return;
        }
        setState({
          kind: "message",
          text: () =>
            i18n.t("topTracks.unavailable", {
              section: i18n.t("topTracks.reportedError"),
              error: formatErrorForDisplay(err),
            }),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [active, reloadToken]);

  const dismiss = async (jobId: string) => {
    try {
      await dismissTrackReport(jobId, getAdminKey() ?? "");
    } catch {
      showToast(t("report.dismissFailed"), { tone: "error" });
      return;
    }
    setState((prev) => {
      if (prev.kind !== "loaded") {
        return prev;
      }
      const items = prev.items.filter((item) => item.id !== jobId);
      return items.length === 0
        ? { kind: "message", text: () => i18n.t("topTracks.emptyReported") }
        : { kind: "loaded", items };
    });
  };

  const className = active ? "top-list" : "top-list hidden";
  if (state.kind === "message") {
    return (
      <div className={className} id="reported-songs">
        {state.text()}
      </div>
    );
  }
  const untitledLabel = t("common.untitled");
  const sorted = sortTrackRows(state.items, sort, (item) => ({
    title: item.title || untitledLabel,
    artist: item.artist || "",
  }));
  const rows: TrackListTableRow[] = sorted.map(({ item, rank }) => {
    const title = item.title || untitledLabel;
    const artist = item.artist || "";
    const reportedDate = new Date(item.reported_at);
    const dateLabel = Number.isNaN(reportedDate.getTime())
      ? item.reported_at
      : reportedDate.toLocaleDateString();
    const sourceType = normalizePlaylistSourceType(item.source_provider ?? "");
    const playlistTrack: PlaylistTrack = {
      id: item.id,
      sourceType,
      title,
      artist,
      duration: null,
    };
    return {
      rowKey: item.id,
      rank,
      title,
      artist,
      listenId: item.id,
      sourceType,
      playlistTrack,
      onSelect: () => {
        trackEvent("select_track", {
          ui_source: "reported",
          track_id: item.id,
          track_title: title,
        });
        selectTrack(item.id, playlistTrack);
      },
      extraCell: (
        <td className="track-report-cell">
          <span className="reported-meta">
            {dateLabel} ·{" "}
            {t(`report.reasons.${item.reason}`, {
              defaultValue: item.reason,
            })}
          </span>
        </td>
      ),
      actionsCell: (
        <button
          type="button"
          className="reported-dismiss"
          title={t("report.dismiss")}
          aria-label={t("report.dismissNamed", { title })}
          onClick={(event) => {
            event.stopPropagation();
            void dismiss(item.id);
          }}
        >
          <span
            className="material-symbols-outlined reported-dismiss-icon"
            aria-hidden="true"
          >
            close
          </span>
        </button>
      ),
    };
  });
  return (
    <div className={className} id="reported-songs">
      <TrackListTable
        variant="reported"
        sort={sort}
        onSort={(key) => setSort((prev) => nextTrackListSort(prev, key))}
        extraHeader={{
          className: "track-report-heading",
          label: t("topTracks.reportColumn"),
        }}
        rows={rows}
      />
    </div>
  );
}

function FavoritesList({ query }: { query: string }) {
  const { t } = useTranslation();
  const favorites = useAppStore((s) => s.favorites);
  const sort = useAppStore((s) => s.favoritesSort);

  const handleSortClick = (key: FavoritesDisplaySort["key"]) => {
    useAppStore.setState((s) => ({
      favoritesSort: nextFavoritesSort(s.favoritesSort, key),
    }));
  };

  const select = (item: FavoriteTrack) => {
    trackEvent("select_track", {
      ui_source: "favorites",
      track_id: item.uniqueSongId,
      track_title: item.title,
    });
    selectFavorite(item.uniqueSongId, item.sourceType ?? "youtube");
  };

  const trimmedQuery = query.trim();
  if (favorites.length === 0) {
    return <>{t("favorites.none")}</>;
  }
  const visibleFavorites = filterFavorites(favorites, trimmedQuery);
  if (visibleFavorites.length === 0) {
    return <>{t("favorites.noneMatching", { query: trimmedQuery })}</>;
  }

  const sortHeader = (key: FavoritesDisplaySort["key"], label: string) => {
    const active = sort.key === key;
    let ariaSort: "ascending" | "descending" | "none" = "none";
    if (active) {
      ariaSort = sort.direction === "asc" ? "ascending" : "descending";
    }
    return (
      <th scope="col" aria-sort={ariaSort}>
        <button
          type="button"
          className="favorites-sort-button"
          data-favorites-sort={key}
          onClick={() => handleSortClick(key)}
        >
          {label}
          {active ? (
            <>
              {" "}
              <span
                className="material-symbols-outlined favorites-sort-icon"
                aria-hidden="true"
              >
                {sort.direction === "asc" ? "arrow_upward" : "arrow_downward"}
              </span>
            </>
          ) : null}
        </button>
      </th>
    );
  };

  return (
    <table className="favorites-table">
      <thead>
        <tr>
          {sortHeader("title", t("favorites.titleColumn"))}
          {sortHeader("artist", t("favorites.artistColumn"))}
          <th
            scope="col"
            className="favorite-remove-heading"
            aria-label={t("favorites.remove")}
          ></th>
        </tr>
      </thead>
      <tbody>
        {sortFavoritesForDisplay(visibleFavorites, sort).map((item) => {
          const sourceType = item.sourceType ?? "youtube";
          const titleText = item.title || t("common.untitled");
          const handleRowClick = (event: MouseEvent<HTMLTableRowElement>) => {
            const target = event.target as HTMLElement | null;
            if (target?.closest("a, button")) {
              return;
            }
            select(item);
          };
          const handleRowKeydown = (
            event: KeyboardEvent<HTMLTableRowElement>,
          ) => {
            // The link and remove button handle their own keys.
            if ((event.target as HTMLElement).closest("a, button")) {
              return;
            }
            if (event.key !== "Enter" && event.key !== " ") {
              return;
            }
            event.preventDefault();
            select(item);
          };
          return (
            <tr
              key={item.uniqueSongId}
              className="favorite-row"
              tabIndex={0}
              data-favorite-id={item.uniqueSongId}
              data-source-type={sourceType}
              onClick={handleRowClick}
              onKeyDown={handleRowKeydown}
            >
              <td className="favorite-title-cell">
                <a
                  href={urlForTrack(
                    item.uniqueSongId,
                    window.location.href,
                    item.tuningParams,
                    item.playMode,
                  )}
                  data-favorite-id={item.uniqueSongId}
                  data-source-type={sourceType}
                  onClick={(event) => {
                    if (isModifiedClick(event)) {
                      return;
                    }
                    event.preventDefault();
                    select(item);
                  }}
                >
                  {titleText}
                  <TuneIcon tuningParams={item.tuningParams} />
                </a>
              </td>
              <td className="favorite-artist-cell">
                {favoriteDisplayArtist(item)}
              </td>
              <td className="favorite-remove-cell">
                <PlaylistAddButton
                  title={item.title}
                  onAdd={() =>
                    addToPlaylist(favoriteToPlaylistTrack(item, sourceType), "favorites")
                  }
                />
                <button
                  type="button"
                  className="favorite-remove"
                  aria-label={t("favorites.removeNamed", { title: titleText })}
                  title={t("favorites.removeNamed", { title: titleText })}
                  data-favorite-id={item.uniqueSongId}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    removeFavoriteWithToast(item.uniqueSongId);
                  }}
                >
                  <span
                    className="material-symbols-outlined favorite-remove-icon"
                    aria-hidden="true"
                  >
                    close
                  </span>
                </button>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function FavoritesSyncEnterModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState("");
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setValue("");
      setStatus(null);
      setBusy(false);
      inputRef.current?.focus();
    }
  }, [open]);

  const submit = async () => {
    const code = value.trim();
    if (!code) {
      setStatus({ text: t("favorites.enterCodeFirst"), error: true });
      return;
    }
    setBusy(true);
    setStatus({ text: t("favorites.syncing"), error: false });
    try {
      const result = await enterSyncCode(code);
      if (result === "replaced") {
        setStatus({ text: t("favorites.updated"), error: false });
        onClose();
      } else {
        setStatus(null);
      }
    } catch (err) {
      setStatus({ text: t("favorites.unableToSync"), error: true });
      console.warn(`Favorites sync failed: ${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = () => {
    submit().catch((err) => {
      setStatus({ text: t("favorites.unableToSync"), error: true });
      console.warn(`Favorites sync failed: ${String(err)}`);
      setBusy(false);
    });
  };

  return (
    <Modal id="favorites-sync-enter-modal" open={open} onClose={onClose}>
      <ModalHeader
        title={t("favorites.syncTitle")}
        closeId="favorites-sync-enter-close"
        closeLabel={t("common.close")}
        onClose={onClose}
      />
      <div className="modal-body">
          <p className="modal-hint">
            {t("favorites.enterHint")}
          </p>
          <input
            id="favorites-sync-enter-input"
            ref={inputRef}
            className="search-input"
            type="text"
            placeholder="the-forever-jukebox"
            autoComplete="off"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                handleSubmit();
              }
            }}
          />
          <p
            id="favorites-sync-enter-status"
            className={modalStatusClassName(status)}
            role="status"
            aria-live="polite"
          >
            {status?.text ?? ""}
          </p>
        </div>
      <div className="modal-footer">
        <button
          id="favorites-sync-enter-button"
          type="button"
          disabled={busy}
          onClick={handleSubmit}
        >
          {busy ? t("favorites.syncingAction") : t("favorites.syncAction")}
        </button>
      </div>
    </Modal>
  );
}

function FavoritesSyncCreateModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const existingCode = useAppStore((s) => s.favoritesSyncCode);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(
    null,
  );
  const [output, setOutput] = useState<string | null>(null);
  const [buttonHidden, setButtonHidden] = useState(false);

  useEffect(() => {
    if (open) {
      setStatus(null);
      setOutput(existingCode || null);
      setButtonHidden(false);
    }
    // Snapshot the existing code at open time only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const hint = output
    ? t("favorites.shareHint")
    : t("favorites.createHint");
  const buttonLabel = existingCode
    ? t("favorites.createNewCode")
    : t("favorites.createCode");

  const submit = async () => {
    setButtonHidden(true);
    setStatus({ text: t("favorites.creatingCode"), error: false });
    try {
      const code = await createSyncCode();
      setOutput(code);
      setStatus(null);
    } catch (err) {
      setStatus({ text: t("favorites.unableToCreateCode"), error: true });
      setButtonHidden(false);
      console.warn(`Favorites sync create failed: ${String(err)}`);
    }
  };

  const handleSubmit = () => {
    submit().catch((err) => {
      setStatus({ text: t("favorites.unableToCreateCode"), error: true });
      setButtonHidden(false);
      console.warn(`Favorites sync create failed: ${String(err)}`);
    });
  };

  return (
    <Modal id="favorites-sync-create-modal" open={open} onClose={onClose}>
      <ModalHeader
        title={t("favorites.syncTitle")}
        closeId="favorites-sync-create-close"
        closeLabel={t("common.close")}
        onClose={onClose}
      />
      <div className="modal-body">
          <p className="modal-hint" id="favorites-sync-create-hint">
            {hint}
          </p>
          <div
            id="favorites-sync-create-output"
            className={
              output ? "favorites-sync-code" : "favorites-sync-code hidden"
            }
          >
            {output ?? ""}
          </div>
          <p
            id="favorites-sync-create-status"
            className={modalStatusClassName(status)}
            role="status"
            aria-live="polite"
          >
            {status?.text ?? ""}
          </p>
        </div>
      <div className="modal-footer">
        <button
          id="favorites-sync-create-button"
          type="button"
          className={buttonHidden ? "hidden" : undefined}
          onClick={handleSubmit}
        >
          {buttonLabel}
        </button>
      </div>
    </Modal>
  );
}

function FavoritesSyncControls({ visible }: { visible: boolean }) {
  const { t } = useTranslation();
  const syncCode = useAppStore((s) => s.favoritesSyncCode);
  const [menuOpen, setMenuOpen] = useState(false);
  const [enterOpen, setEnterOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const hasCode = Boolean(syncCode);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }
    const onDocumentClick = (event: Event) => {
      const target = event.target as Node | null;
      if (target && wrapRef.current?.contains(target)) {
        return;
      }
      setMenuOpen(false);
    };
    document.addEventListener("click", onDocumentClick);
    return () => document.removeEventListener("click", onDocumentClick);
  }, [menuOpen]);

  // Menu closes whenever the subtab changes / controls hide.
  useEffect(() => {
    if (!visible) {
      setMenuOpen(false);
    }
  }, [visible]);

  const handleItem = (action: "refresh" | "create" | "enter") => {
    setMenuOpen(false);
    if (action === "refresh") {
      refreshFavoritesFromSync().catch((err) => {
        console.warn(`Favorites refresh failed: ${String(err)}`);
      });
    } else if (action === "create") {
      setEnterOpen(false);
      setCreateOpen(true);
    } else {
      setCreateOpen(false);
      setEnterOpen(true);
    }
  };

  return (
    <>
      <div className="favorites-sync" ref={wrapRef}>
        <button
          id="favorites-sync-button"
          className={
            visible ? "favorites-sync-button" : "favorites-sync-button hidden"
          }
          type="button"
          aria-label={t("favorites.sync")}
          title={t("favorites.sync")}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => {
            event.stopPropagation();
            setMenuOpen((prev) => !prev);
          }}
        >
          <span
            className="material-symbols-outlined favorites-sync-icon"
            aria-hidden="true"
          >
            {hasCode ? "cloud" : "cloud_off"}
          </span>
        </button>
        <div
          className={
            menuOpen ? "favorites-sync-menu" : "favorites-sync-menu hidden"
          }
          id="favorites-sync-menu"
          role="menu"
        >
          <button
            type="button"
            className={
              hasCode ? "favorites-sync-item" : "favorites-sync-item hidden"
            }
            data-favorites-sync="refresh"
            onClick={() => handleItem("refresh")}
          >
            {t("favorites.refreshAction")}
          </button>
          <button
            type="button"
            className="favorites-sync-item"
            data-favorites-sync="create"
            onClick={() => handleItem("create")}
          >
            {hasCode ? t("favorites.viewCode") : t("favorites.createCode")}
          </button>
          <button
            type="button"
            className="favorites-sync-item"
            data-favorites-sync="enter"
            onClick={() => handleItem("enter")}
          >
            {t("favorites.enterCode")}
          </button>
        </div>
      </div>
      <FavoritesSyncEnterModal
        open={enterOpen}
        onClose={() => setEnterOpen(false)}
      />
      <FavoritesSyncCreateModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
      />
    </>
  );
}

export function TopTracksPanel() {
  const { t } = useTranslation();
  const subtab = useAppStore((s) => s.topSongsTab);
  const allowSync = useAppStore((s) =>
    Boolean(s.appConfig?.allow_favorites_sync),
  );
  const favoritesCount = useAppStore((s) => s.favorites.length);
  const maxFavoritesValue =
    useAppStore((s) => s.appConfig?.max_favorites) ?? maxFavorites();
  const lists = useAppStore((s) => s.topSongsLists);
  const [query, setQuery] = useState("");
  const [allTimeSort, setAllTimeSort] = useState("");
  const [allTimeReloadToken, setAllTimeReloadToken] = useState(0);
  const [trackSearchQuery, setTrackSearchQuery] = useState("");
  const [trackSearchReloadToken, setTrackSearchReloadToken] = useState(0);
  const [reportedReloadToken, setReportedReloadToken] = useState(0);
  const playlistCount = useAppStore((s) => s.playlist.tracks.length);
  const playlistAddSticky = useAppStore((s) => s.playlistAddSticky);
  const multiTrackEnabled = useAppStore((s) => s.multiTrackEnabled);
  const playMode = useAppStore((s) => s.playMode);
  const autocanonizerMixEnabled = useAppStore(
    (s) => s.autocanonizerMixEnabled,
  );
  const isCanonizer = playMode === "autocanonizer";
  const activeMix = isCanonizer ? autocanonizerMixEnabled : multiTrackEnabled;
  const adminMode = isAdminMode();
  const loadList = useCallback(
    async (tabId: TopSongsListTabId, force = false) => {
      const state = useAppStore.getState();
      if (!force && state.topSongsLoadedTabs.includes(tabId)) {
        return;
      }
      // Dedupes StrictMode's double-invoked mount effect, rapid subtab flips,
      // and unmount/remount cycles while a request is still pending.
      if (state.topSongsInFlightTabs.includes(tabId)) {
        return;
      }
      const config = LIST_CONFIG[tabId];
      state.setTopSongsTabInFlight(tabId, true);
      state.setTopSongsListState(tabId, {
        kind: "message",
        text: config.loadingText,
      });
      try {
        const items = await config.fetchItems();
        useAppStore.getState().setTopSongsListState(
          tabId,
          items.length === 0
            ? { kind: "message", text: config.emptyText }
            : { kind: "loaded", items },
        );
        useAppStore.getState().setTopSongsTabLoaded(tabId, true);
      } catch (err) {
        useAppStore.getState().setTopSongsListState(tabId, {
          kind: "message",
          text: () =>
            i18n.t("topTracks.unavailable", {
              section: config.errorPrefix(),
              error: formatErrorForDisplay(err),
            }),
        });
        console.warn(`${config.errorPrefix()} load failed: ${String(err)}`);
      } finally {
        useAppStore.getState().setTopSongsTabInFlight(tabId, false);
      }
    },
    [],
  );

  useEffect(() => {
    if (
      subtab !== "favorites" &&
      subtab !== "reported" &&
      subtab !== "all-time" &&
      subtab !== "search"
    ) {
      loadList(subtab).catch((err) => {
        console.warn(`Top tracks load failed: ${String(err)}`);
      });
    }
  }, [subtab, loadList]);

  const title = topSongsTitle(subtab);

  const favoritesSubtabContent = (
    <>
      <span
        className="material-symbols-outlined subtab-icon subtab-icon-filled"
        aria-hidden="true"
      >
        star
      </span>
      <span>{t("common.favorites")}</span>
    </>
  );

  const subtabButton = (tabId: TopSongsTabId, content: React.ReactNode) => (
    <button
      type="button"
      className={subtab === tabId ? "subtab-btn active" : "subtab-btn"}
      data-top-subtab={tabId}
      onClick={() => useAppStore.setState({ topSongsTab: tabId })}
    >
      {content}
    </button>
  );

  return (
    <section className="panel tab-panel" data-tab-panel="top">
      <div className="subtabs" id="top-subtabs">
        {subtabButton("top", t("topTracks.allTime"))}
        {subtabButton("trending", t("topTracks.trending"))}
        {subtabButton("all-time", "All")}
        {subtabButton("recent", t("topTracks.recents"))}
        {subtabButton("search", t("common.search"))}
        <span className="subtab-spacer" aria-hidden="true"></span>
        {adminMode ? (
          <div className="subtab-stack">
            {subtabButton("favorites", favoritesSubtabContent)}
            {subtabButton("reported", t("topTracks.reported"))}
          </div>
        ) : (
          subtabButton("favorites", favoritesSubtabContent)
        )}
      </div>
      <div className="panel-title panel-title-row">
        <span id="top-list-title">
          {title}
          {subtab === "favorites" ? (
            <>
              <br />
              <span className="favorites-count">
                {favoritesCount} / {maxFavoritesValue}
              </span>
            </>
          ) : null}
        </span>
        <button
          id="top-list-refresh"
          className={
            subtab === "favorites"
              ? "top-list-refresh-button hidden"
              : "top-list-refresh-button"
          }
          type="button"
          aria-label={t("topTracks.refresh", { title })}
          title={t("topTracks.refreshTitle")}
          onClick={() => {
            if (subtab === "reported") {
              setReportedReloadToken((token) => token + 1);
            } else if (subtab === "all-time") {
              setAllTimeReloadToken((token) => token + 1);
            } else if (subtab === "search") {
              setTrackSearchReloadToken((token) => token + 1);
            } else if (subtab !== "favorites") {
              loadList(subtab, true).catch((err) => {
                console.warn(`Top tracks refresh failed: ${String(err)}`);
              });
            }
          }}
        >
          <span
            className="material-symbols-outlined top-list-refresh-icon"
            aria-hidden="true"
          >
            refresh
          </span>
        </button>
        <FavoritesSyncControls
          visible={subtab === "favorites" && allowSync}
        />
        {playlistAddSticky && playlistCount >= 2 && !activeMix ? (
          <button
            type="button"
            id="start-mix-from-tracks"
            className="custom-anchor-button is-active"
            onClick={() => {
              useAppStore.setState({ playlistAddSticky: false });
              useAppStore.getState().selectTab("play");
              void (isCanonizer
                ? loadAutocanonizerMix(getAppContext())
                : loadMultiTrackMix(getAppContext()));
            }}
          >
            {isCanonizer ? "Mix 2 Songs" : `Mix Songs (${playlistCount})`}
          </button>
        ) : null}
        {subtab === "search" ? (
          <div className="favorites-filter">
            <input
              id="track-search-input"
              className="search-input"
              type="search"
              placeholder="Search tracks..."
              autoComplete="off"
              aria-label="Search tracks"
              value={trackSearchQuery}
              onChange={(event) => setTrackSearchQuery(event.target.value)}
            />
          </div>
        ) : null}
        {subtab === "all-time" ? (
          <select
            id="all-time-sort"
            className="viz-select"
            aria-label="Sort all tracks"
            value={allTimeSort}
            onChange={(event) => setAllTimeSort(event.target.value)}
          >
            <option value="">Most Played</option>
            <option value="newest">Newest</option>
            <option value="title">Title (A-Z)</option>
            <option value="artist">Artist (A-Z)</option>
          </select>
        ) : null}
        <div
          className={
            subtab === "favorites"
              ? "favorites-filter"
              : "favorites-filter hidden"
          }
          id="favorites-filter"
        >
          <input
            id="favorites-search-input"
            className="search-input"
            type="search"
            placeholder={t("favorites.searchPlaceholder")}
            autoComplete="off"
            aria-label={t("favorites.searchPlaceholder")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      </div>
      <SongList tabId="top" state={lists.top} hidden={subtab !== "top"} />
      <SongList
        tabId="trending"
        state={lists.trending}
        hidden={subtab !== "trending"}
      />
      <AllTimeList
        active={subtab === "all-time"}
        sortBy={allTimeSort}
        reloadToken={allTimeReloadToken}
      />
      <SongList
        tabId="recent"
        state={lists.recent}
        hidden={subtab !== "recent"}
      />
      <TrackSearchList
        active={subtab === "search"}
        query={trackSearchQuery}
        reloadToken={trackSearchReloadToken}
      />
      {adminMode ? (
        <ReportedList
          active={subtab === "reported"}
          reloadToken={reportedReloadToken}
        />
      ) : null}
      <div
        className={
          subtab === "favorites" ? "favorites-list" : "favorites-list hidden"
        }
        id="favorites-list"
      >
        <FavoritesList query={query} />
      </div>
    </section>
  );
}
