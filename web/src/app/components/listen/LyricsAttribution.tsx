import { useTranslation } from "react-i18next";
import type {
  LyricsContributor,
  NormalizedLyrics,
} from "@forever-jukebox/shared/lyrics";

const SPICY_LYRICS_URL = "https://spicylyrics.org";
const AMLL_DB_URL = "https://github.com/amll-dev/amll-ttml-db";
const LRCLIB_URL = "https://lrclib.net";

/**
 * Formats a lyrics `source` identifier into a human-readable provider label.
 */
function formatSourceProviderName(
  sourceKey: string,
  manualLabel: string,
  adminLabel: string,
): string {
  switch (sourceKey) {
    case "spicy_lyrics":
      return "Spicy Lyrics";
    case "amll":
      return "AMLL TTML DB";
    case "lrclib":
      return "LRCLIB";
    case "apple_music":
      return "Apple Music";
    case "spotify":
      return "Spotify";
    case "musixmatch":
      return "Musixmatch";
    case "admin":
      return adminLabel;
    case "manual":
      return manualLabel;
    default:
      return sourceKey
        .split(/[_-]+/)
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(" ");
  }
}

/**
 * Returns an external homepage URL for open/community lyrics providers.
 */
function providerHomepageUrl(sourceKey: string): string | null {
  switch (sourceKey) {
    case "spicy_lyrics":
      return SPICY_LYRICS_URL;
    case "amll":
      return AMLL_DB_URL;
    case "lrclib":
      return LRCLIB_URL;
    default:
      return null;
  }
}

/**
 * Renders a contributor username as a profile link when a safe URL is available.
 */
function renderContributor(contributor: LyricsContributor) {
  if (contributor.url) {
    return (
      <a
        className="lyrics-attribution-link"
        href={contributor.url}
        target="_blank"
        rel="noopener noreferrer"
      >
        {contributor.username}
      </a>
    );
  }
  return <span className="lyrics-attribution-name">{contributor.username}</span>;
}

/**
 * Displays compliant Spicy Lyrics source attribution alongside community uploader
 * and maker links when `source` is `spicy_lyrics`, or provider-only attribution
 * for other sources.
 */
export function LyricsAttribution({
  lyrics,
  className,
}: {
  lyrics: NormalizedLyrics | null | undefined;
  className?: string;
}) {
  const { t } = useTranslation();

  if (!lyrics?.source) {
    return null;
  }

  const sourceKey = lyrics.source.trim().toLowerCase();
  if (!sourceKey) {
    return null;
  }

  const containerClassName = ["lyrics-attribution", className]
    .filter(Boolean)
    .join(" ");

  if (sourceKey === "unknown") {
    return <div className={containerClassName}>{t("lyrics.sourceUnknown")}</div>;
  }

  const providerName = formatSourceProviderName(
    sourceKey,
    t("lyrics.sourceManual"),
    t("lyrics.sourceAdmin"),
  );
  const isCommunitySource = sourceKey === "spicy_lyrics";
  const providerHref = providerHomepageUrl(sourceKey);
  const providerEl = providerHref ? (
    <a
      className="lyrics-attribution-link"
      href={providerHref}
      target="_blank"
      rel="noopener noreferrer"
    >
      {providerName}
    </a>
  ) : (
    <span className="lyrics-attribution-provider">{providerName}</span>
  );

  // Only community spicy_lyrics responses carry Uploader/Maker credits.
  const uploader = isCommunitySource
    ? lyrics.uploadAttribution?.uploader
    : undefined;
  const maker = isCommunitySource ? lyrics.uploadAttribution?.maker : undefined;

  return (
    <div className={containerClassName}>
      <span className="lyrics-attribution-provider-group">
        {t("lyrics.sourceFrom")} {providerEl}
      </span>
      {uploader ? (
        <>
          <span className="lyrics-attribution-sep" aria-hidden="true">
            ·
          </span>
          <span className="lyrics-attribution-credit">
            {t("lyrics.uploadedBy")} {renderContributor(uploader)}
          </span>
        </>
      ) : null}
      {maker ? (
        <>
          <span className="lyrics-attribution-sep" aria-hidden="true">
            ·
          </span>
          <span className="lyrics-attribution-credit">
            {t("lyrics.madeBy")} {renderContributor(maker)}
          </span>
        </>
      ) : null}
    </div>
  );
}
