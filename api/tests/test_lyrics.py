from __future__ import annotations

import json
import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException

from api import lyrics as lyrics_service
from api import lyrics_import
from api import lyrics_open
from api import lyrics_romanize
from api.models import LyricsManualRequest
from api.routes import config as config_route
from api.routes import lyrics as lyrics_route
from api.storage import LocalStore


class _FakeResponse:
    def __init__(self, status_code: int, payload: dict) -> None:
        self.status_code = status_code
        self._payload = payload

    def json(self) -> dict:
        return self._payload


class _FakeHttpClient:
    def __init__(self, handler) -> None:
        self._handler = handler
        self.calls: list[tuple[str, dict | None, dict | None]] = []

    def get(self, url: str, params=None, headers=None):
        self.calls.append((url, params, headers))
        return self._handler(url, params, headers)


class LyricsConfigTests(unittest.TestCase):
    def test_app_config_exposes_allow_lyrics_flag(self) -> None:
        # Lyrics stay enabled by default via open-source fallbacks and manual import.
        with patch.dict(os.environ, {}, clear=True):
            payload = json.loads(config_route.get_app_config().body)
        self.assertIs(payload["allow_lyrics"], True)

        with patch.dict(os.environ, {"ALLOW_LYRICS": "false"}, clear=True):
            payload = json.loads(config_route.get_app_config().body)
        self.assertIs(payload["allow_lyrics"], False)

        with patch.dict(os.environ, {"SPICY_LYRICS_CLIENT_KEY": "sl_pk_test"}, clear=True):
            payload = json.loads(config_route.get_app_config().body)
        self.assertIs(payload["allow_lyrics"], True)


class LyricsResolutionTests(unittest.TestCase):
    def test_ranks_candidates_by_tier_and_duration_and_falls_back_on_404(self) -> None:
        def handler(url: str, params, headers):
            if url.endswith("/tracks/search"):
                return _FakeResponse(
                    200,
                    {
                        "Body": {
                            "results": [
                                {
                                    "id": "wrong-dur",
                                    "title": "Song (Live)",
                                    "artists": ["Artist"],
                                    "duration": 250.0,
                                    "tier": "close",
                                    "variants": [],
                                },
                                {
                                    "id": "best-id",
                                    "title": "Song",
                                    "artists": ["Artist"],
                                    "duration": 200.0,
                                    "tier": "exact",
                                    "variants": [
                                        {"id": "variant-closer", "album": "Single", "duration": 180.5}
                                    ],
                                },
                            ]
                        }
                    },
                )
            if url.endswith("/lyrics/variant-closer"):
                return _FakeResponse(404, {"Body": {"error": "not_found"}})
            if url.endswith("/lyrics/best-id"):
                return _FakeResponse(
                    200,
                    {
                        "Body": {
                            "Type": "Line",
                            "Content": [{"Type": "Vocal", "Text": "Hello world", "StartTime": 1.0}],
                        }
                    },
                )
            raise AssertionError(f"Unexpected URL {url}")

        fake_client = _FakeHttpClient(handler)
        with patch.object(lyrics_service, "get_client", return_value=fake_client):
            result = lyrics_service.resolve_track_lyrics(
                "sl_pk_secret",
                title="Song (Official Video)",
                artist="Artist",
                duration=180.0,
            )

        self.assertEqual(result["status"], "found")
        self.assertEqual(result["track_id"], "best-id")
        self.assertEqual(result["lyrics"]["Type"], "Line")
        # Title noise should be stripped before querying Spicy Lyrics.
        search_call_params = fake_client.calls[0][1]
        self.assertEqual(search_call_params["title"], "Song")

    def test_falls_back_to_q_and_hyphen_split_search(self) -> None:
        calls: list[dict] = []

        def handler(url: str, params, headers):
            if url.endswith("/tracks/search"):
                calls.append(dict(params or {}))
                if len(calls) == 1:
                    return _FakeResponse(200, {"Body": {"results": []}})
                return _FakeResponse(
                    200,
                    {
                        "Body": {
                            "results": [
                                {
                                    "id": "split-id",
                                    "title": "Suzie",
                                    "artists": ["Hourhand"],
                                    "duration": 207.0,
                                    "tier": "exact",
                                    "variants": [],
                                }
                            ]
                        }
                    },
                )
            return _FakeResponse(200, {"Body": {"Type": "Static", "Lines": [{"Text": "Line"}]}})

        fake_client = _FakeHttpClient(handler)
        with patch.object(lyrics_service, "get_client", return_value=fake_client):
            result = lyrics_service.resolve_track_lyrics(
                "sl_pk_secret",
                title="Hourhand - Suzie [Official Audio]",
                artist=None,
                duration=207.0,
            )

        self.assertEqual(result["status"], "found")
        self.assertEqual(calls[0]["q"], "Hourhand - Suzie")
        self.assertEqual(calls[1]["artist"], "Hourhand")
        self.assertEqual(calls[1]["title"], "Suzie")

    def test_prefers_syllable_sync_over_line_sync_within_same_tier(self) -> None:
        fetched: list[str] = []

        def handler(url: str, params, headers):
            if url.endswith("/tracks/search"):
                return _FakeResponse(
                    200,
                    {
                        "Body": {
                            "results": [
                                {
                                    "id": "single-line-id",
                                    "title": "Iron Lotus",
                                    "artists": ["Mili"],
                                    "duration": 237.85,
                                    "tier": "exact",
                                    "variants": [],
                                },
                                {
                                    "id": "album-syllable-id",
                                    "title": "Iron Lotus",
                                    "artists": ["Mili"],
                                    "duration": 240.092,
                                    "tier": "exact",
                                    "variants": [],
                                },
                                {
                                    "id": "version-id",
                                    "title": "Iron Lotus - Key Ingredient ver.",
                                    "artists": ["Mili"],
                                    "duration": 234.812,
                                    "tier": "version",
                                    "variants": [],
                                },
                            ]
                        }
                    },
                )
            track_id = url.rsplit("/", 1)[-1]
            fetched.append(track_id)
            if track_id == "single-line-id":
                return _FakeResponse(
                    200,
                    {
                        "Body": {
                            "Type": "Line",
                            "source": "apple_music",
                            "Content": [{"Type": "Vocal", "Text": "Line", "StartTime": 1.0}],
                        }
                    },
                )
            if track_id == "album-syllable-id":
                return _FakeResponse(
                    200,
                    {
                        "Body": {
                            "Type": "Syllable",
                            "source": "spicy_lyrics",
                            "Content": [],
                        }
                    },
                )
            raise AssertionError(f"Should not probe lower tier candidate {track_id}")

        fake_client = _FakeHttpClient(handler)
        with patch.object(lyrics_service, "get_client", return_value=fake_client):
            result = lyrics_service.resolve_track_lyrics(
                "sl_pk_secret",
                title="Iron Lotus",
                artist="Mili",
                duration=238.0,
            )

        self.assertEqual(result["status"], "found")
        self.assertEqual(result["track_id"], "album-syllable-id")
        self.assertEqual(result["lyrics"]["Type"], "Syllable")
        self.assertEqual(fetched, ["single-line-id", "album-syllable-id"])

    def test_promotes_candidate_matching_youtube_id(self) -> None:
        def handler(url: str, params, headers):
            if url.endswith("/tracks/search"):
                return _FakeResponse(
                    200,
                    {
                        "Body": {
                            "results": [
                                {
                                    "id": "other-release",
                                    "ids": {"youtube": "other123"},
                                    "title": "Iron Lotus",
                                    "artists": ["Mili"],
                                    "duration": 239.9,
                                    "tier": "exact",
                                    "variants": [],
                                },
                                {
                                    "id": "yt-release",
                                    "ids": {"youtube": "XvnbBx9hb60"},
                                    "title": "Iron Lotus",
                                    "artists": ["Mili"],
                                    "duration": 240.1,
                                    "tier": "exact",
                                    "variants": [],
                                },
                            ]
                        }
                    },
                )
            track_id = url.rsplit("/", 1)[-1]
            return _FakeResponse(
                200,
                {"Body": {"Type": "Syllable", "source": "spicy_lyrics", "id": track_id, "Content": []}},
            )

        fake_client = _FakeHttpClient(handler)
        with patch.object(lyrics_service, "get_client", return_value=fake_client):
            result = lyrics_service.resolve_track_lyrics(
                "sl_pk_secret",
                title="Iron Lotus",
                artist="Mili",
                duration=240.0,
                youtube_id="XvnbBx9hb60",
            )

        self.assertEqual(result["status"], "found")
        self.assertEqual(result["track_id"], "yt-release")

    def test_rejects_wrong_artist_and_near_spelling_returning_not_found(self) -> None:
        def handler(url: str, params, headers):
            if url.endswith("/tracks/search"):
                return _FakeResponse(
                    200,
                    {
                        "Body": {
                            "results": [
                                {
                                    "id": "chris-brown-heat",
                                    "title": "HEAT",
                                    "artists": ["Chris Brown", "Gunna"],
                                    "duration": 232.0,
                                    "tier": "related",
                                    "variants": [],
                                },
                                {
                                    "id": "fifty-cent-heat",
                                    "title": "Heat",
                                    "artists": ["50 Cent"],
                                    "duration": 254.0,
                                    "tier": "close",
                                    "variants": [],
                                },
                                {
                                    "id": "ronin-heat",
                                    "title": "HEAT",
                                    "artists": ["Ronin"],
                                    "duration": 140.0,
                                    "tier": "exact",
                                    "variants": [],
                                },
                            ]
                        }
                    },
                )
            raise AssertionError(f"Should not fetch lyrics for unverified candidates: {url}")

        fake_client = _FakeHttpClient(handler)
        with patch.object(lyrics_service, "get_client", return_value=fake_client):
            result = lyrics_service.resolve_track_lyrics(
                "sl_pk_secret",
                title="HEAT",
                artist="roonin",
                duration=138.0,
            )

        self.assertEqual(result["status"], "not_found")
        self.assertIsNone(result["lyrics"])
        self.assertIsNone(result["track_id"])
        self.assertTrue(all(url.endswith("/tracks/search") for url, _, _ in fake_client.calls))

    def test_rejects_same_artist_wrong_song_and_partial_title_match(self) -> None:
        def handler(url: str, params, headers):
            if url.endswith("/tracks/search"):
                return _FakeResponse(
                    200,
                    {
                        "Body": {
                            "results": [
                                {
                                    "id": "drift-id",
                                    "title": "DRIFT",
                                    "artists": ["roonin"],
                                    "duration": 140.0,
                                    "tier": "exact",
                                    "variants": [],
                                },
                                {
                                    "id": "heat-waves-id",
                                    "title": "Heat Waves",
                                    "artists": ["roonin"],
                                    "duration": 139.0,
                                    "tier": "close",
                                    "variants": [],
                                },
                            ]
                        }
                    },
                )
            raise AssertionError(f"Should not fetch lyrics for mismatched titles: {url}")

        fake_client = _FakeHttpClient(handler)
        with patch.object(lyrics_service, "get_client", return_value=fake_client):
            result = lyrics_service.resolve_track_lyrics(
                "sl_pk_secret",
                title="HEAT",
                artist="roonin",
                duration=138.0,
            )

        self.assertEqual(result["status"], "not_found")
        self.assertIsNone(result["lyrics"])

    def test_rejects_duration_mismatch_but_keeps_matching_variant(self) -> None:
        def handler(url: str, params, headers):
            if url.endswith("/tracks/search"):
                return _FakeResponse(
                    200,
                    {
                        "Body": {
                            "results": [
                                {
                                    "id": "too-long-parent",
                                    "title": "Midnight City",
                                    "artists": ["M83"],
                                    "duration": 420.0,
                                    "tier": "exact",
                                    "variants": [
                                        {"id": "radio-variant", "duration": 244.0}
                                    ],
                                }
                            ]
                        }
                    },
                )
            if url.endswith("/lyrics/radio-variant"):
                return _FakeResponse(
                    200,
                    {"Body": {"Type": "Line", "Content": [{"Type": "Vocal", "Text": "Waiting", "StartTime": 1.0}]}},
                )
            raise AssertionError(f"Unexpected URL {url}")

        fake_client = _FakeHttpClient(handler)
        with patch.object(lyrics_service, "get_client", return_value=fake_client):
            result = lyrics_service.resolve_track_lyrics(
                "sl_pk_secret",
                title="Midnight City",
                artist="M83",
                duration=243.0,
            )

        self.assertEqual(result["status"], "found")
        self.assertEqual(result["track_id"], "radio-variant")

        # Parent and variant both way off in duration should be rejected.
        def bad_dur_handler(url: str, params, headers):
            if url.endswith("/tracks/search"):
                return _FakeResponse(
                    200,
                    {
                        "Body": {
                            "results": [
                                {
                                    "id": "too-long-only",
                                    "title": "Midnight City",
                                    "artists": ["M83"],
                                    "duration": 420.0,
                                    "tier": "exact",
                                    "variants": [],
                                }
                            ]
                        }
                    },
                )
            raise AssertionError(f"Unexpected URL {url}")

        bad_client = _FakeHttpClient(bad_dur_handler)
        with patch.object(lyrics_service, "get_client", return_value=bad_client):
            bad_res = lyrics_service.resolve_track_lyrics(
                "sl_pk_secret",
                title="Midnight City",
                artist="M83",
                duration=243.0,
            )
        self.assertEqual(bad_res["status"], "not_found")

    def test_verification_handles_unicode_normalizations_and_promo_uploads(self) -> None:
        cases = [
            # Accents & diacritics
            dict(
                query_title="Innerbloom",
                query_artist="RÜFÜS DU SOL",
                query_duration=300.0,
                candidate_title="Innerbloom",
                candidate_artists=["RUFUS DU SOL"],
                candidate_duration=299.0,
                expected=True,
            ),
            # Leading "The "
            dict(
                query_title="Less I Know The Better",
                query_artist="Weeknd",
                query_duration=210.0,
                candidate_title="The Less I Know The Better",
                candidate_artists=["The Weeknd"],
                candidate_duration=211.0,
                expected=True,
            ),
            # Dollar stylization
            dict(
                query_title="Praise The Lord",
                query_artist="A$AP Rocky",
                query_duration=205.0,
                candidate_title="Praise The Lord (Da Shine)",
                candidate_artists=["ASAP Rocky"],
                candidate_duration=205.0,
                expected=True,
            ),
            # "- Topic" suffix
            dict(
                query_title="Iron Lotus",
                query_artist="Mili - Topic",
                query_duration=240.0,
                candidate_title="Iron Lotus",
                candidate_artists=["Mili"],
                candidate_duration=240.0,
                expected=True,
            ),
            # Collab artist list
            dict(
                query_title="Starboy",
                query_artist="The Weeknd feat. Daft Punk",
                query_duration=230.0,
                candidate_title="Starboy",
                candidate_artists=["The Weeknd", "Daft Punk"],
                candidate_duration=230.0,
                expected=True,
            ),
            # Reversed name order
            dict(
                query_title="Kick Back",
                query_artist="Kenshi Yonezu",
                query_duration=193.0,
                candidate_title="KICK BACK",
                candidate_artists=["Yonezu Kenshi"],
                candidate_duration=193.0,
                expected=True,
            ),
            # Japanese title & dakuten preservation
            dict(
                query_title="アイドル",
                query_artist="YOASOBI",
                query_duration=213.0,
                candidate_title="アイドル",
                candidate_artists=["YOASOBI"],
                candidate_duration=213.0,
                expected=True,
            ),
            # Japanese dakuten must not collapse into unrelated unvoiced kana
            dict(
                query_title="ばか",
                query_artist="Artist",
                query_duration=180.0,
                candidate_title="はか",
                candidate_artists=["Artist"],
                candidate_duration=180.0,
                expected=False,
            ),
            # Promo-channel "Artist - Title" upload
            dict(
                query_title="Mili - Iron Lotus",
                query_artist="PromoChannel",
                query_duration=240.0,
                candidate_title="Iron Lotus",
                candidate_artists=["Mili"],
                candidate_duration=240.0,
                expected=True,
            ),
            # Partial false split rejection
            dict(
                query_title="September",
                query_artist="Earth, Wind & Fire",
                query_duration=215.0,
                candidate_title="September",
                candidate_artists=["Fire"],
                candidate_duration=215.0,
                expected=False,
            ),
            # Direct youtube_id match bypasses localized title/artist differences
            dict(
                query_title="Idol (English)",
                query_artist="YOASOBI Official",
                query_duration=213.0,
                candidate_title="アイドル",
                candidate_artists=["Ayase / YOASOBI"],
                candidate_duration=213.0,
                youtube_id_matched=True,
                expected=True,
            ),
        ]
        for case in cases:
            expected = case.pop("expected")
            self.assertEqual(
                lyrics_service.verify_candidate_match(**case),
                expected,
                msg=f"Failed case: {case}",
            )

    def test_falls_back_to_hyphen_split_when_q_returns_unverified_candidates(self) -> None:
        calls: list[dict] = []

        def handler(url: str, params, headers):
            if url.endswith("/tracks/search"):
                calls.append(dict(params or {}))
                if len(calls) == 1:
                    return _FakeResponse(
                        200,
                        {
                            "Body": {
                                "results": [
                                    {
                                        "id": "wrong-artist-q",
                                        "title": "Suzie",
                                        "artists": ["Someone Else"],
                                        "duration": 207.0,
                                        "tier": "related",
                                        "variants": [],
                                    }
                                ]
                            }
                        },
                    )
                return _FakeResponse(
                    200,
                    {
                        "Body": {
                            "results": [
                                {
                                    "id": "split-id",
                                    "title": "Suzie",
                                    "artists": ["Hourhand"],
                                    "duration": 207.0,
                                    "tier": "exact",
                                    "variants": [],
                                }
                            ]
                        }
                    },
                )
            return _FakeResponse(200, {"Body": {"Type": "Static", "Lines": [{"Text": "Line"}]}})

        fake_client = _FakeHttpClient(handler)
        with patch.object(lyrics_service, "get_client", return_value=fake_client):
            result = lyrics_service.resolve_track_lyrics(
                "sl_pk_secret",
                title="Hourhand - Suzie [Official Audio]",
                artist=None,
                duration=207.0,
            )

        self.assertEqual(result["status"], "found")
        self.assertEqual(result["track_id"], "split-id")
        self.assertEqual(calls[0]["q"], "Hourhand - Suzie")
        self.assertEqual(calls[1]["artist"], "Hourhand")
        self.assertEqual(calls[1]["title"], "Suzie")

    def test_prefers_likely_syllable_release_over_exact_line_release_but_stops_before_version(self) -> None:
        fetched: list[str] = []

        def handler(url: str, params, headers):
            if url.endswith("/tracks/search"):
                return _FakeResponse(
                    200,
                    {
                        "Body": {
                            "results": [
                                {
                                    "id": "exact-line-id",
                                    "title": "Children of the City",
                                    "artists": ["Mili"],
                                    "duration": 234.0,
                                    "tier": "exact",
                                    "variants": [],
                                },
                                {
                                    "id": "likely-syllable-id",
                                    "title": "Children of the City",
                                    "artists": ["Mili"],
                                    "duration": 234.5,
                                    "tier": "likely",
                                    "variants": [],
                                },
                                {
                                    "id": "version-syllable-id",
                                    "title": "Children of the City - Remix",
                                    "artists": ["Mili"],
                                    "duration": 234.0,
                                    "tier": "version",
                                    "variants": [],
                                },
                            ]
                        }
                    },
                )
            track_id = url.rsplit("/", 1)[-1]
            fetched.append(track_id)
            if track_id == "exact-line-id":
                return _FakeResponse(
                    200,
                    {"Body": {"Type": "Line", "source": "apple_music", "Content": []}},
                )
            if track_id == "likely-syllable-id":
                return _FakeResponse(
                    200,
                    {"Body": {"Type": "Syllable", "source": "spicy_lyrics", "Content": []}},
                )
            raise AssertionError(f"Should not probe version tier candidate {track_id}")

        fake_client = _FakeHttpClient(handler)
        with patch.object(lyrics_service, "get_client", return_value=fake_client):
            result = lyrics_service.resolve_track_lyrics(
                "sl_pk_secret",
                title="Children of the City",
                artist="Mili",
                duration=234.0,
            )

        self.assertEqual(result["status"], "found")
        self.assertEqual(result["track_id"], "likely-syllable-id")
        self.assertEqual(result["lyrics"]["Type"], "Syllable")
        self.assertEqual(fetched, ["exact-line-id", "likely-syllable-id"])

    def test_extract_spicy_track_id_and_manual_search(self) -> None:
        self.assertEqual(
            lyrics_service.extract_spicy_track_id("https://open.spotify.com/track/0QB80KYr6gfXcWg5keXib7?si=abc"),
            "0QB80KYr6gfXcWg5keXib7",
        )
        self.assertEqual(
            lyrics_service.extract_spicy_track_id("spotify:track:4EV1pJk6mIUCl44Mx7zaeA"),
            "4EV1pJk6mIUCl44Mx7zaeA",
        )
        self.assertEqual(
            lyrics_service.extract_spicy_track_id("https://music.apple.com/us/album/children-of-the-city/1591469599?i=1591469850"),
            "1591469850",
        )
        self.assertEqual(lyrics_service.extract_spicy_track_id("TCJPQ2110393"), "TCJPQ2110393")
        self.assertIsNone(lyrics_service.extract_spicy_track_id("https://example.com/bad/url"))

        def handler(url: str, params, headers):
            if url.endswith("/tracks/search"):
                return _FakeResponse(
                    200,
                    {
                        "Body": {
                            "results": [
                                {
                                    "id": "main-1",
                                    "title": "Children of the City",
                                    "artists": ["Mili"],
                                    "album": "To Kill a Living Book",
                                    "duration": 234.0,
                                    "tier": "exact",
                                    "variants": [
                                        {"id": "var-1", "album": "Single", "duration": 234.5}
                                    ],
                                }
                            ]
                        }
                    },
                )
            tid = url.rsplit("/", 1)[-1]
            if tid == "main-1":
                return _FakeResponse(200, {"Body": {"Type": "Line", "source": "apple_music", "Content": []}})
            return _FakeResponse(200, {"Body": {"Type": "Syllable", "source": "spicy_lyrics", "Content": []}})

        fake_client = _FakeHttpClient(handler)
        with patch.object(lyrics_service, "get_client", return_value=fake_client):
            items = lyrics_service.search_spicy_tracks_manual(
                "sl_pk_secret",
                title="Children of the City",
                artist="Mili",
                probe=True,
            )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["id"], "main-1")
        self.assertEqual(items[0]["lyrics_type"], "Line")
        self.assertFalse(items[0]["is_variant"])
        self.assertEqual(items[1]["id"], "var-1")
        self.assertEqual(items[1]["lyrics_type"], "Syllable")
        self.assertTrue(items[1]["is_variant"])


class LyricsRouteCacheTests(unittest.TestCase):
    def test_returns_503_when_lyrics_disabled(self) -> None:
        with patch.dict(os.environ, {"ALLOW_LYRICS": "false"}, clear=True):
            with self.assertRaises(HTTPException) as ctx:
                lyrics_route.get_job_lyrics("job-1")
        self.assertEqual(ctx.exception.status_code, 503)

    def test_caches_found_and_negative_ttl_hits(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            store = LocalStore(Path(tmpdir))
            job = SimpleNamespace(id="job-1", track_title="Track", track_artist="Artist")
            calls = 0

            def fake_resolve(*args, **kwargs):
                nonlocal calls
                calls += 1
                if calls == 1:
                    return {
                        "status": "not_found",
                        "track_id": None,
                        "matched_title": None,
                        "matched_artist": None,
                        "matched_duration": None,
                        "lyrics": None,
                    }
                return {
                    "status": "found",
                    "track_id": "sp-1",
                    "matched_title": "Track",
                    "matched_artist": "Artist",
                    "matched_duration": 180.0,
                    "lyrics": {"Type": "Static", "Lines": [{"Text": "Hi"}]},
                }

            with (
                patch.dict(os.environ, {"SPICY_LYRICS_CLIENT_KEY": "sl_pk_secret"}, clear=True),
                patch.object(lyrics_route, "get_job", return_value=job),
                patch.object(lyrics_route, "get_store", return_value=store),
                patch.object(lyrics_route, "resolve_track_lyrics_with_fallback", side_effect=fake_resolve),
            ):
                first = json.loads(lyrics_route.get_job_lyrics("job-1", refresh=False, duration=180.0).body)
                second = json.loads(lyrics_route.get_job_lyrics("job-1", refresh=False, duration=180.0).body)
                self.assertEqual(first["status"], "not_found")
                self.assertEqual(second["status"], "not_found")
                self.assertEqual(calls, 1)

                # Expire cached negative hit and verify re-fetch succeeds and caches found hit.
                expired_payload = store.read_lyrics("job-1")
                assert expired_payload is not None
                expired_payload["cached_at"] = (
                    datetime.now(timezone.utc) - timedelta(hours=25)
                ).isoformat()
                store.save_lyrics("job-1", expired_payload)

                third = json.loads(lyrics_route.get_job_lyrics("job-1", refresh=False, duration=180.0).body)
                fourth = json.loads(lyrics_route.get_job_lyrics("job-1", refresh=False, duration=180.0).body)
                self.assertEqual(third["status"], "found")
                self.assertEqual(fourth["status"], "found")
                self.assertEqual(calls, 2)

    def test_self_heals_legacy_mismatched_cache_and_preserves_valid_legacy_cache(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            store = LocalStore(Path(tmpdir))
            bad_job = SimpleNamespace(id="job-bad", track_title="HEAT", track_artist="roonin")
            store.save_lyrics(
                "job-bad",
                {
                    "status": "found",
                    "track_id": "cb-heat",
                    "matched_title": "HEAT",
                    "matched_artist": "Chris Brown, Gunna",
                    "matched_duration": 232.0,
                    "lyrics": {"Type": "Line", "Content": [{"Type": "Vocal", "Text": "Wrong", "StartTime": 1.0}]},
                    "cached_at": datetime.now(timezone.utc).isoformat(),
                },
            )

            good_job = SimpleNamespace(id="job-good", track_title="Iron Lotus", track_artist="Mili")
            store.save_lyrics(
                "job-good",
                {
                    "status": "found",
                    "track_id": "mili-lotus",
                    "matched_title": "Iron Lotus",
                    "matched_artist": "Mili",
                    "matched_duration": 240.0,
                    "lyrics": {"Type": "Syllable", "Content": []},
                    "cached_at": datetime.now(timezone.utc).isoformat(),
                },
            )

            resolve_calls: list[str] = []

            def fake_resolve(*args, **kwargs):
                resolve_calls.append(f"{kwargs.get('title')}|{kwargs.get('artist')}")
                return {
                    "status": "not_found",
                    "track_id": None,
                    "matched_title": None,
                    "matched_artist": None,
                    "matched_duration": None,
                    "lyrics": None,
                }

            def fake_get_job(_db, jid):
                return bad_job if jid == "job-bad" else good_job

            with (
                patch.dict(os.environ, {"SPICY_LYRICS_CLIENT_KEY": "sl_pk_secret"}, clear=True),
                patch.object(lyrics_route, "get_job", side_effect=fake_get_job),
                patch.object(lyrics_route, "get_store", return_value=store),
                patch.object(lyrics_route, "resolve_track_lyrics_with_fallback", side_effect=fake_resolve),
            ):
                good_res = json.loads(lyrics_route.get_job_lyrics("job-good", refresh=False, duration=240.0).body)
                self.assertEqual(good_res["status"], "found")
                self.assertEqual(good_res["track_id"], "mili-lotus")
                self.assertEqual(resolve_calls, [])

                bad_res = json.loads(lyrics_route.get_job_lyrics("job-bad", refresh=False, duration=138.0).body)
                self.assertEqual(bad_res["status"], "not_found")
                self.assertEqual(resolve_calls, ["HEAT|roonin"])
                updated_cache = store.read_lyrics("job-bad")
                assert updated_cache is not None
                self.assertEqual(updated_cache["status"], "not_found")
                self.assertEqual(updated_cache["match_version"], lyrics_route.LYRICS_MATCH_VERSION)

    def test_renamed_job_metadata_invalidates_v2_cache(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            store = LocalStore(Path(tmpdir))
            job = SimpleNamespace(id="job-ren", track_title="New Title", track_artist="New Artist")
            store.save_lyrics(
                "job-ren",
                {
                    "status": "found",
                    "track_id": "old-id",
                    "matched_title": "Old Title",
                    "matched_artist": "Old Artist",
                    "matched_duration": 180.0,
                    "lyrics": {"Type": "Static", "Lines": [{"Text": "Old"}]},
                    "match_version": lyrics_route.LYRICS_MATCH_VERSION,
                    "query_title": "Old Title",
                    "query_artist": "Old Artist",
                    "cached_at": datetime.now(timezone.utc).isoformat(),
                },
            )

            resolve_calls = 0

            def fake_resolve(*args, **kwargs):
                nonlocal resolve_calls
                resolve_calls += 1
                return {
                    "status": "found",
                    "track_id": "new-id",
                    "matched_title": "New Title",
                    "matched_artist": "New Artist",
                    "matched_duration": 180.0,
                    "lyrics": {"Type": "Static", "Lines": [{"Text": "New"}]},
                }

            with (
                patch.dict(os.environ, {"SPICY_LYRICS_CLIENT_KEY": "sl_pk_secret"}, clear=True),
                patch.object(lyrics_route, "get_job", return_value=job),
                patch.object(lyrics_route, "get_store", return_value=store),
                patch.object(lyrics_route, "resolve_track_lyrics_with_fallback", side_effect=fake_resolve),
            ):
                res = json.loads(lyrics_route.get_job_lyrics("job-ren", refresh=False, duration=180.0).body)
                self.assertEqual(res["track_id"], "new-id")
                self.assertEqual(resolve_calls, 1)

    def test_stateless_manual_search_and_resolve_routes(self) -> None:
        fetch_calls: list[str] = []

        def fake_fetch(_key: str | None, raw_track_id: str):
            track_id = lyrics_service.extract_spicy_track_id(raw_track_id)
            if not track_id:
                raise ValueError("Invalid track identifier")
            fetch_calls.append(track_id)
            return (
                track_id,
                {
                    "Type": "Syllable",
                    "source": "spicy_lyrics",
                    "id": track_id,
                    "Content": [],
                },
            )

        def fake_manual_search(api_key: str | None, **kwargs):
            return [
                {
                    "id": "syl-1",
                    "title": "Children of the City",
                    "artist": "Mili",
                    "album": "Single",
                    "duration": 234.0,
                    "tier": "exact",
                    "is_variant": False,
                    "lyrics_type": "Syllable",
                    "lyrics_source": "spicy_lyrics",
                }
            ]

        with (
            patch.dict(os.environ, {"SPICY_LYRICS_CLIENT_KEY": "sl_pk_secret"}, clear=True),
            patch.object(lyrics_route, "fetch_manual_track_lyrics", side_effect=fake_fetch),
            patch.object(lyrics_route, "search_tracks_manual_with_fallback", side_effect=fake_manual_search),
            patch.object(lyrics_route, "get_store", side_effect=AssertionError("Manual routes must stay stateless")),
        ):
            search_res = json.loads(
                lyrics_route.search_lyrics_candidates(
                    q=None,
                    title="Children of the City",
                    artist="Mili",
                    duration=None,
                    limit=10,
                    probe=True,
                ).body
            )
            self.assertEqual(len(search_res["items"]), 1)
            self.assertEqual(search_res["items"][0]["lyrics_type"], "Syllable")

            # Resolve by Spotify URL without writing to server storage.
            pinned = json.loads(
                lyrics_route.resolve_manual_lyrics(
                    LyricsManualRequest(
                        track_id="https://open.spotify.com/track/0QB80KYr6gfXcWg5keXib7",
                        matched_title="Children of the City",
                        matched_artist="Mili",
                    )
                ).body
            )
            self.assertEqual(pinned["status"], "found")
            self.assertEqual(pinned["track_id"], "0QB80KYr6gfXcWg5keXib7")
            self.assertEqual(pinned["lyrics"]["Type"], "Syllable")
            self.assertEqual(fetch_calls, ["0QB80KYr6gfXcWg5keXib7"])

            # Parse imported Enhanced LRC statelessly.
            imported = json.loads(
                lyrics_route.resolve_manual_lyrics(
                    LyricsManualRequest(
                        content="[00:01.00]<00:01.00>Sleep <00:01.50>now\n",
                        format="lrc",
                    )
                ).body
            )
            self.assertEqual(imported["status"], "found")
            self.assertIsNone(imported["track_id"])
            self.assertEqual(imported["lyrics"]["Type"], "Syllable")
            self.assertEqual(imported["lyrics"]["source"], "manual")

            # Reject missing/both inputs with 400 and oversized payload with 413.
            with self.assertRaises(HTTPException) as bad_req:
                lyrics_route.resolve_manual_lyrics(LyricsManualRequest())
            self.assertEqual(bad_req.exception.status_code, 400)

            with self.assertRaises(HTTPException) as too_big:
                lyrics_route.resolve_manual_lyrics(
                    LyricsManualRequest(
                        content="x" * (lyrics_import.MAX_MANUAL_LYRICS_BYTES + 1),
                        format="text",
                    )
                )
            self.assertEqual(too_big.exception.status_code, 413)


class ManualLyricsParserTests(unittest.TestCase):
    def test_parses_syllable_ttml_with_spacing_bg_and_dual_agent(self) -> None:
        ttml = """<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
  <head>
    <metadata>
      <ttm:agent type="person" xml:id="v1"/>
      <ttm:agent type="person" xml:id="v2"/>
      <songwriter>Cassie Wei</songwriter>
    </metadata>
  </head>
  <body>
    <div>
      <p begin="00:01.000" end="00:03.500" ttm:agent="v1">
        <span begin="1.000" end="1.400">Chil</span><span begin="1.400" end="1.900">dren</span> <span begin="2.000" end="2.500">now</span>
        <span ttm:role="x-bg"><span begin="2.600" end="3.400">(hey)</span></span>
        <span ttm:role="x-roman">Kodomo</span>
      </p>
      <p begin="4.000" end="5.000" ttm:agent="v2">
        <span begin="4.000" end="5.000">Reply</span>
      </p>
    </div>
  </body>
</tt>"""
        parsed = lyrics_import.parse_manual_lyrics(ttml)
        self.assertEqual(parsed["Type"], "Syllable")
        self.assertEqual(parsed["source"], "manual")
        self.assertEqual(parsed["SongWriters"], ["Cassie Wei"])
        self.assertTrue(parsed["HasTransliterations"])
        first = parsed["Content"][0]
        self.assertFalse(first["OppositeAligned"])
        syls = first["Lead"]["Syllables"]
        self.assertEqual([s["Text"] for s in syls], ["Chil", "dren", "now"])
        self.assertEqual([s["IsPartOfWord"] for s in syls], [True, False, False])
        self.assertEqual(first["Lead"]["TransliteratedText"], "Kodomo")
        self.assertEqual(first["Background"][0]["Syllables"][0]["Text"], "hey")
        self.assertTrue(parsed["Content"][1]["OppositeAligned"])

    def test_rejects_ttml_doctype_and_parses_enhanced_lrc_and_plain_text(self) -> None:
        with self.assertRaises(ValueError):
            lyrics_import.parse_manual_lyrics("<!DOCTYPE tt><tt><body><p>Hi</p></body></tt>", fmt="ttml")

        elrc = """[au:Cassie Wei]
[offset:500]
[00:02.00]<00:02.00>To<00:02.40>tal <00:03.00>800<00:03.50>
"""
        parsed_elrc = lyrics_import.parse_manual_lyrics(elrc)
        self.assertEqual(parsed_elrc["Type"], "Syllable")
        self.assertEqual(parsed_elrc["SongWriters"], ["Cassie Wei"])
        syls = parsed_elrc["Content"][0]["Lead"]["Syllables"]
        self.assertEqual([s["Text"] for s in syls], ["To", "tal", "800"])
        self.assertEqual([s["IsPartOfWord"] for s in syls], [True, False, False])
        self.assertAlmostEqual(syls[0]["StartTime"], 1.5, places=3)

        line_lrc = "[00:01.00][00:10.00]Repeated line\n"
        parsed_lrc = lyrics_import.parse_manual_lyrics(line_lrc)
        self.assertEqual(parsed_lrc["Type"], "Line")
        self.assertEqual(len(parsed_lrc["Content"]), 2)

        plain = lyrics_import.parse_manual_lyrics("Line one\nLine two")
        self.assertEqual(plain["Type"], "Static")
        self.assertEqual([item["Text"] for item in plain["Lines"]], ["Line one", "Line two"])

        spicy_json = lyrics_import.parse_manual_lyrics('{"Body":{"Type":"Line","Content":[{"Type":"Vocal","Text":"Yo","StartTime":1,"EndTime":2}]}}')
        self.assertEqual(spicy_json["Type"], "Line")
        self.assertEqual(spicy_json["source"], "manual")


class LyricsRomanizationTests(unittest.TestCase):
    def test_pure_latin_and_accented_western_scripts_stay_untouched(self) -> None:
        payload = {
            "Type": "Line",
            "Content": [
                {"Type": "Vocal", "Text": "Hello world! 123 ♪", "StartTime": 1.0, "EndTime": 2.0},
                {"Type": "Vocal", "Text": "¿Dónde estás, niño? Corazón", "StartTime": 2.0, "EndTime": 3.0},
                {"Type": "Vocal", "Text": "Übermäßige Größe — Cœur d'été", "StartTime": 3.0, "EndTime": 4.0},
                {"Type": "Vocal", "Text": "Tiếng Việt nº 1ª", "StartTime": 4.0, "EndTime": 5.0},
            ],
        }
        result = lyrics_romanize.ensure_lyrics_transliterations(payload)
        self.assertIs(result, payload)
        self.assertNotIn("HasTransliterations", result)
        for item in result["Content"]:
            self.assertNotIn("TransliteratedText", item)

    def test_japanese_line_static_and_syllable_modes(self) -> None:
        line_payload = {
            "Type": "Line",
            "Content": [
                {"Type": "Vocal", "Text": "夜に駆ける", "StartTime": 1.0, "EndTime": 2.0},
                # Pure-Kanji line in a song containing kana elsewhere should still use Japanese reading.
                {"Type": "Vocal", "Text": "夜空", "StartTime": 2.0, "EndTime": 3.0},
            ],
        }
        line_res = lyrics_romanize.ensure_lyrics_transliterations(line_payload)
        self.assertTrue(line_res["HasTransliterations"])
        self.assertEqual(line_res["Content"][0]["TransliteratedText"], "yoru ni kake ru")
        self.assertEqual(line_res["Content"][1]["TransliteratedText"], "yozora")

        static_payload = {
            "Type": "Static",
            "Lines": [{"Text": "星を見る"}],
        }
        static_res = lyrics_romanize.ensure_lyrics_transliterations(static_payload)
        self.assertTrue(static_res["HasTransliterations"])
        self.assertEqual(static_res["Lines"][0]["TransliteratedText"], "hoshi wo miru")

        syllable_payload = {
            "Type": "Syllable",
            "Content": [
                {
                    "Type": "Vocal",
                    "Lead": {
                        "StartTime": 1.0,
                        "EndTime": 4.0,
                        "Syllables": [
                            {"Text": "夜", "StartTime": 1.0, "EndTime": 1.5, "IsPartOfWord": True},
                            {"Text": "空", "StartTime": 1.5, "EndTime": 2.0, "IsPartOfWord": False},
                            {"Text": "を", "StartTime": 2.0, "EndTime": 2.5, "IsPartOfWord": False},
                            {"Text": "見", "StartTime": 2.5, "EndTime": 3.0, "IsPartOfWord": True},
                            {"Text": "る", "StartTime": 3.0, "EndTime": 4.0, "IsPartOfWord": False},
                        ],
                    },
                },
                {
                    "Type": "Vocal",
                    "Lead": {
                        "StartTime": 5.0,
                        "EndTime": 7.0,
                        "Syllables": [
                            {"Text": "AI", "StartTime": 5.0, "EndTime": 5.5, "IsPartOfWord": True},
                            {"Text": "時", "StartTime": 5.5, "EndTime": 6.2, "IsPartOfWord": True},
                            {"Text": "代", "StartTime": 6.2, "EndTime": 7.0, "IsPartOfWord": False},
                        ],
                    },
                },
            ],
        }
        syl_res = lyrics_romanize.ensure_lyrics_transliterations(syllable_payload)
        self.assertTrue(syl_res["HasTransliterations"])
        first_syls = syl_res["Content"][0]["Lead"]["Syllables"]
        self.assertEqual(first_syls[0]["TransliteratedText"] + first_syls[1]["TransliteratedText"], "yozora")
        self.assertTrue(first_syls[0]["TransliteratedIsPartOfWord"])
        self.assertFalse(first_syls[1]["TransliteratedIsPartOfWord"])
        self.assertEqual(first_syls[2]["TransliteratedText"], "wo")
        self.assertEqual(first_syls[3]["TransliteratedText"] + first_syls[4]["TransliteratedText"], "miru")

        mixed_syls = syl_res["Content"][1]["Lead"]["Syllables"]
        self.assertEqual(mixed_syls[0]["TransliteratedText"], "AI")
        self.assertFalse(mixed_syls[0]["TransliteratedIsPartOfWord"])
        self.assertEqual(mixed_syls[1]["TransliteratedText"] + mixed_syls[2]["TransliteratedText"], "jidai")

    def test_chinese_hanzi_and_background_vocals(self) -> None:
        payload = {
            "Type": "Syllable",
            "Content": [
                {
                    "Type": "Vocal",
                    "Lead": {
                        "StartTime": 1.0,
                        "EndTime": 3.0,
                        "Syllables": [
                            {"Text": "Demanding", "StartTime": 1.0, "EndTime": 3.0, "IsPartOfWord": False},
                        ],
                    },
                    "Background": [
                        {
                            "StartTime": 1.5,
                            "EndTime": 3.0,
                            "Syllables": [
                                {"Text": "威", "StartTime": 1.5, "EndTime": 2.2, "IsPartOfWord": True},
                                {"Text": "武", "StartTime": 2.2, "EndTime": 3.0, "IsPartOfWord": False},
                            ],
                        }
                    ],
                },
                {
                    "Type": "Vocal",
                    "Lead": {
                        "StartTime": 4.0,
                        "EndTime": 6.0,
                        "Syllables": [
                            {"Text": "你好世界", "StartTime": 4.0, "EndTime": 6.0, "IsPartOfWord": False},
                        ],
                    },
                },
            ],
        }
        res = lyrics_romanize.ensure_lyrics_transliterations(payload)
        self.assertTrue(res["HasTransliterations"])
        bg_syls = res["Content"][0]["Background"][0]["Syllables"]
        self.assertEqual([s["TransliteratedText"] for s in bg_syls], ["wei", "wu"])
        self.assertFalse(bg_syls[0]["TransliteratedIsPartOfWord"])
        self.assertEqual(res["Content"][1]["Lead"]["Syllables"][0]["TransliteratedText"], "ni hao shi jie")

    def test_korean_revised_romanization_line_and_syllable(self) -> None:
        line_res = lyrics_romanize.ensure_lyrics_transliterations(
            {
                "Type": "Line",
                "Content": [
                    {"Type": "Vocal", "Text": "사랑해", "StartTime": 1.0, "EndTime": 2.0},
                    {"Type": "Vocal", "Text": "안녕하세요", "StartTime": 2.0, "EndTime": 3.0},
                    {"Type": "Vocal", "Text": "감사합니다", "StartTime": 3.0, "EndTime": 4.0},
                    {"Type": "Vocal", "Text": "신라", "StartTime": 4.0, "EndTime": 5.0},
                ],
            }
        )
        self.assertTrue(line_res["HasTransliterations"])
        self.assertEqual(
            [item["TransliteratedText"] for item in line_res["Content"]],
            ["saranghae", "annyeonghaseyo", "gamsahamnida", "silla"],
        )

        syl_res = lyrics_romanize.ensure_lyrics_transliterations(
            {
                "Type": "Syllable",
                "Content": [
                    {
                        "Type": "Vocal",
                        "Lead": {
                            "StartTime": 1.0,
                            "EndTime": 3.0,
                            "Syllables": [
                                {"Text": "한", "StartTime": 1.0, "EndTime": 1.6, "IsPartOfWord": True},
                                {"Text": "국", "StartTime": 1.6, "EndTime": 2.3, "IsPartOfWord": True},
                                {"Text": "어", "StartTime": 2.3, "EndTime": 3.0, "IsPartOfWord": False},
                            ],
                        },
                    }
                ],
            }
        )
        ko_syls = syl_res["Content"][0]["Lead"]["Syllables"]
        self.assertEqual([s["TransliteratedText"] for s in ko_syls], ["han", "gu", "geo"])

    def test_other_non_latin_scripts_romanize_with_combining_marks(self) -> None:
        samples = [
            "Привет мир",
            "Καλημέρα",
            "مرحبا",
            "שלום",
            "नमस्ते",
            "สวัสดี",
            "გამარჯობა",
            "Բարև",
        ]
        res = lyrics_romanize.ensure_lyrics_transliterations(
            {
                "Type": "Static",
                "Lines": [{"Text": s} for s in samples],
            }
        )
        self.assertTrue(res["HasTransliterations"])
        for original, item in zip(samples, res["Lines"], strict=True):
            trans = item["TransliteratedText"]
            self.assertTrue(trans.strip())
            self.assertFalse(lyrics_romanize.contains_non_latin_script(trans), f"Leftover non-Latin in {original} -> {trans}")
        self.assertEqual(res["Lines"][0]["TransliteratedText"], "Privet mir")
        self.assertEqual(res["Lines"][1]["TransliteratedText"], "Kalimera")
        self.assertEqual(res["Lines"][4]["TransliteratedText"], "nmste")
        self.assertEqual(res["Lines"][5]["TransliteratedText"], "swasdi")

    def test_preserves_existing_api_transliterations_and_metadata(self) -> None:
        mixed_line = {
            "Type": "Line",
            "source": "spicy_lyrics",
            "SongWriters": ["Writer A"],
            "UploadAttribution": {"Uploader": {"username": "spikerko"}},
            "Content": [
                {
                    "Type": "Vocal",
                    "OppositeAligned": True,
                    "Text": "夜に駆ける",
                    "TransliteratedText": "API Yoru ni Kakeru",
                    "StartTime": 1.0,
                    "EndTime": 2.0,
                },
                {
                    "Type": "Vocal",
                    "Text": "星を見る",
                    "StartTime": 2.0,
                    "EndTime": 3.0,
                },
            ],
        }
        res = lyrics_romanize.ensure_lyrics_transliterations(mixed_line)
        self.assertTrue(res["HasTransliterations"])
        self.assertEqual(res["source"], "spicy_lyrics")
        self.assertEqual(res["SongWriters"], ["Writer A"])
        self.assertEqual(res["UploadAttribution"]["Uploader"]["username"], "spikerko")
        self.assertTrue(res["Content"][0]["OppositeAligned"])
        self.assertEqual(res["Content"][0]["TransliteratedText"], "API Yoru ni Kakeru")
        self.assertEqual(res["Content"][1]["TransliteratedText"], "hoshi wo miru")

        already_trans_syl = {
            "Type": "Syllable",
            "Content": [
                {
                    "Type": "Vocal",
                    "Lead": {
                        "StartTime": 1.0,
                        "EndTime": 2.0,
                        "TransliteratedText": "Custom Group Reading",
                        "Syllables": [
                            {"Text": "夜", "StartTime": 1.0, "EndTime": 2.0, "IsPartOfWord": False}
                        ],
                    },
                }
            ],
        }
        untouched = lyrics_romanize.ensure_lyrics_transliterations(already_trans_syl)
        self.assertIs(untouched, already_trans_syl)
        self.assertNotIn("TransliteratedText", untouched["Content"][0]["Lead"]["Syllables"][0])

    def test_routes_enrich_fetched_legacy_cached_and_manual_non_latin_lyrics(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            store = LocalStore(Path(tmpdir))
            job_cached = SimpleNamespace(id="job-cached", track_title="Yoru", track_artist="YOASOBI")
            job_fresh = SimpleNamespace(id="job-fresh", track_title="Idol", track_artist="YOASOBI")

            # Legacy cached entry with no HasTransliterations should still return romanized on read.
            store.save_lyrics(
                "job-cached",
                {
                    "status": "found",
                    "track_id": "t-cached",
                    "matched_title": "Yoru",
                    "matched_artist": "YOASOBI",
                    "matched_duration": 200.0,
                    "match_version": lyrics_route.LYRICS_MATCH_VERSION,
                    "query_title": "Yoru",
                    "query_artist": "YOASOBI",
                    "lyrics": {
                        "Type": "Line",
                        "Content": [{"Type": "Vocal", "Text": "夜に駆ける", "StartTime": 1.0, "EndTime": 2.0}],
                    },
                    "cached_at": datetime.now(timezone.utc).isoformat(),
                },
            )

            def fake_resolve(*args, **kwargs):
                return {
                    "status": "found",
                    "track_id": "t-fresh",
                    "matched_title": "Idol",
                    "matched_artist": "YOASOBI",
                    "matched_duration": 210.0,
                    "lyrics": {
                        "Type": "Line",
                        "Content": [{"Type": "Vocal", "Text": "完璧で究極の", "StartTime": 1.0, "EndTime": 2.0}],
                    },
                }

            def fake_get_job(_db, jid):
                return job_cached if jid == "job-cached" else job_fresh

            with (
                patch.dict(os.environ, {"SPICY_LYRICS_CLIENT_KEY": "sl_pk_secret"}, clear=True),
                patch.object(lyrics_route, "get_job", side_effect=fake_get_job),
                patch.object(lyrics_route, "get_store", return_value=store),
                patch.object(lyrics_route, "resolve_track_lyrics_with_fallback", side_effect=fake_resolve),
            ):
                cached_res = json.loads(lyrics_route.get_job_lyrics("job-cached", refresh=False, duration=200.0).body)
                self.assertTrue(cached_res["lyrics"]["HasTransliterations"])
                self.assertEqual(cached_res["lyrics"]["Content"][0]["TransliteratedText"], "yoru ni kake ru")

                fresh_res = json.loads(lyrics_route.get_job_lyrics("job-fresh", refresh=False, duration=210.0).body)
                self.assertTrue(fresh_res["lyrics"]["HasTransliterations"])
                self.assertTrue(fresh_res["lyrics"]["Content"][0]["TransliteratedText"])
                persisted = store.read_lyrics("job-fresh")
                assert persisted is not None
                self.assertTrue(persisted["lyrics"]["HasTransliterations"])

        # Manual import (LRC + TTML with partial x-roman) and pinned track_id routes.
        with (
            patch.dict(os.environ, {"SPICY_LYRICS_CLIENT_KEY": "sl_pk_secret"}, clear=True),
            patch.object(
                lyrics_route,
                "fetch_manual_track_lyrics",
                return_value=(
                    "0QB80KYr6gfXcWg5keXib7",
                    {
                        "Type": "Line",
                        "Content": [{"Type": "Vocal", "Text": "사랑해", "StartTime": 1.0, "EndTime": 2.0}],
                    },
                ),
            ),
        ):
            manual_id_res = json.loads(
                lyrics_route.resolve_manual_lyrics(LyricsManualRequest(track_id="0QB80KYr6gfXcWg5keXib7")).body
            )
            self.assertTrue(manual_id_res["lyrics"]["HasTransliterations"])
            self.assertEqual(manual_id_res["lyrics"]["Content"][0]["TransliteratedText"], "saranghae")

            manual_lrc_res = json.loads(
                lyrics_route.resolve_manual_lyrics(
                    LyricsManualRequest(content="[00:01.00]Привет мир\n", format="lrc")
                ).body
            )
            self.assertTrue(manual_lrc_res["lyrics"]["HasTransliterations"])
            self.assertEqual(manual_lrc_res["lyrics"]["Content"][0]["TransliteratedText"], "Privet mir")

            ttml = """<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
  <body>
    <div>
      <p begin="1.0" end="2.0">星を見る<span ttm:role="x-roman">Custom Hoshi</span></p>
      <p begin="3.0" end="4.0">夜空</p>
    </div>
  </body>
</tt>"""
            manual_ttml_res = json.loads(
                lyrics_route.resolve_manual_lyrics(LyricsManualRequest(content=ttml, format="ttml")).body
            )
            self.assertEqual(manual_ttml_res["lyrics"]["Content"][0]["TransliteratedText"], "Custom Hoshi")
            self.assertEqual(manual_ttml_res["lyrics"]["Content"][1]["TransliteratedText"], "yozora")


class OpenLyricsFallbackAndAdminPinTests(unittest.TestCase):
    def test_falls_back_to_amll_then_lrclib_when_spicy_key_missing_or_errors(self) -> None:
        sample_ttml = """<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
  <body>
    <div>
      <p begin="1.0" end="2.5" ttm:agent="v1">
        <span begin="1.0" end="1.5">Bad</span> <span begin="1.6" end="2.5">Apple</span>
      </p>
    </div>
  </body>
</tt>"""

        def amll_handler(url: str, params, headers):
            if url.endswith("/lyrics/search"):
                return _FakeResponse(
                    200,
                    {
                        "status": 200,
                        "data": {
                            "items": [
                                {
                                    "id": 9001,
                                    "musicNames": ["Bad Apple!!"],
                                    "artistNames": ["nomico", "Alstroemeria Records"],
                                    "albumNames": ["Lovelight"],
                                }
                            ]
                        },
                    },
                )
            if url.endswith("/lyrics/get"):
                return _FakeResponse(
                    200,
                    {"status": 200, "data": {"id": 9001, "lyrics": sample_ttml}},
                )
            raise AssertionError(f"Unexpected URL {url}")

        with (
            patch.dict(os.environ, {}, clear=True),
            patch.object(lyrics_open, "get_client", return_value=_FakeHttpClient(amll_handler)),
        ):
            res = lyrics_open.resolve_track_lyrics_with_fallback(
                None,
                title="Bad Apple!!",
                artist="nomico",
                duration=219.0,
            )
        self.assertEqual(res["status"], "found")
        self.assertEqual(res["track_id"], "amll:9001")
        self.assertEqual(res["lyrics"]["Type"], "Syllable")
        self.assertEqual(res["lyrics"]["source"], "amll")

        # When Spicy errors and AMLL returns empty, fall back to LRCLIB synced lyrics.
        def lrclib_handler(url: str, params, headers):
            if "api.amll.dev" in url:
                return _FakeResponse(200, {"status": 200, "data": {"items": []}})
            if url.endswith("/api/get"):
                return _FakeResponse(
                    200,
                    {
                        "id": 4242,
                        "trackName": "Still Alive",
                        "artistName": "GLaDOS",
                        "duration": 177.0,
                        "syncedLyrics": "[00:01.10] This was a triumph\n[00:03.68] Huge success\n",
                    },
                )
            raise AssertionError(f"Unexpected URL {url}")

        with (
            patch.dict(os.environ, {}, clear=True),
            patch.object(lyrics_open, "resolve_track_lyrics", side_effect=RuntimeError("Spicy 401")),
            patch.object(lyrics_open, "get_client", return_value=_FakeHttpClient(lrclib_handler)),
        ):
            res2 = lyrics_open.resolve_track_lyrics_with_fallback(
                "rejected_key",
                title="Still Alive",
                artist="GLaDOS",
                duration=177.0,
            )
        self.assertEqual(res2["status"], "found")
        self.assertEqual(res2["track_id"], "lrclib:4242")
        self.assertEqual(res2["lyrics"]["Type"], "Line")
        self.assertEqual(res2["lyrics"]["source"], "lrclib")

    def test_manual_search_and_id_lookup_work_without_spicy_key(self) -> None:
        def open_handler(url: str, params, headers):
            if "api.amll.dev" in url and url.endswith("/lyrics/search"):
                return _FakeResponse(
                    200,
                    {
                        "status": 200,
                        "data": {
                            "items": [
                                {
                                    "id": 12345,
                                    "musicNames": ["Still Alive"],
                                    "artistNames": ["GLaDOS"],
                                    "albumNames": ["Portal"],
                                }
                            ]
                        },
                    },
                )
            if "lrclib.net" in url and url.endswith("/search"):
                return _FakeResponse(
                    200,
                    [
                        {
                            "id": 777,
                            "trackName": "Still Alive",
                            "artistName": "GLaDOS",
                            "albumName": "Portal",
                            "duration": 177.0,
                            "syncedLyrics": "[00:01.00] This was a triumph\n",
                        }
                    ],
                )
            if "lrclib.net" in url and url.endswith("/get/777"):
                return _FakeResponse(
                    200,
                    {
                        "id": 777,
                        "trackName": "Still Alive",
                        "artistName": "GLaDOS",
                        "duration": 177.0,
                        "syncedLyrics": "[00:01.00] This was a triumph\n",
                    },
                )
            raise AssertionError(f"Unexpected URL {url}")

        with (
            patch.dict(os.environ, {}, clear=True),
            patch.object(lyrics_open, "get_client", return_value=_FakeHttpClient(open_handler)),
        ):
            search_res = json.loads(
                lyrics_route.search_lyrics_candidates(
                    q=None,
                    title="Still Alive",
                    artist="GLaDOS",
                    duration=177.0,
                    limit=10,
                    probe=True,
                ).body
            )
            ids = [item["id"] for item in search_res["items"]]
            self.assertIn("amll:12345", ids)
            self.assertIn("lrclib:777", ids)

            manual_res = json.loads(
                lyrics_route.resolve_manual_lyrics(LyricsManualRequest(track_id="lrclib:777")).body
            )
            self.assertEqual(manual_res["status"], "found")
            self.assertEqual(manual_res["track_id"], "lrclib:777")
            self.assertEqual(manual_res["lyrics"]["source"], "lrclib")
            self.assertEqual(manual_res["pinned"], False)

    def test_admin_can_pin_ttml_and_clear_server_override_without_api_key(self) -> None:
        ttml = """<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
  <body>
    <div>
      <p begin="1.0" end="2.0" ttm:agent="v1">
        <span begin="1.0" end="1.4">Admin</span> <span begin="1.5" end="2.0">TTML</span>
      </p>
    </div>
  </body>
</tt>"""
        with tempfile.TemporaryDirectory() as tmpdir:
            store = LocalStore(Path(tmpdir))
            job = SimpleNamespace(id="job-pin", track_title="My Song", track_artist="My Artist")

            with (
                patch.dict(os.environ, {"ADMIN_KEY": "secret-admin", "LYRICS_OPEN_FALLBACK": "0"}, clear=True),
                patch.object(lyrics_route, "get_job", return_value=job),
                patch.object(lyrics_route, "get_store", return_value=store),
            ):
                # Reject unauthorized admin requests.
                with self.assertRaises(HTTPException) as ctx:
                    lyrics_route.pin_admin_job_lyrics(
                        "job-pin",
                        LyricsManualRequest(content=ttml, format="ttml"),
                        admin_key="wrong",
                    )
                self.assertEqual(ctx.exception.status_code, 403)

                # Pin canonical TTML on server.
                pinned_res = json.loads(
                    lyrics_route.pin_admin_job_lyrics(
                        "job-pin",
                        LyricsManualRequest(content=ttml, format="ttml"),
                        admin_key="secret-admin",
                    ).body
                )
                self.assertEqual(pinned_res["status"], "found")
                self.assertIs(pinned_res["pinned"], True)
                self.assertEqual(pinned_res["lyrics"]["Type"], "Syllable")
                self.assertEqual(pinned_res["lyrics"]["source"], "admin")

                # GET serves pinned lyrics even with no API key, no open fallback, and refresh=True.
                fetched = json.loads(
                    lyrics_route.get_job_lyrics("job-pin", refresh=True, duration=120.0).body
                )
                self.assertEqual(fetched["status"], "found")
                self.assertIs(fetched["pinned"], True)
                self.assertEqual(fetched["lyrics"]["Type"], "Syllable")

                # Clearing removes the pinned entry so GET falls back cleanly to not_found.
                cleared = json.loads(
                    lyrics_route.clear_admin_job_lyrics("job-pin", admin_key="secret-admin").body
                )
                self.assertEqual(cleared["status"], "cleared")

                after_clear = json.loads(
                    lyrics_route.get_job_lyrics("job-pin", refresh=False, duration=120.0).body
                )
                self.assertEqual(after_clear["status"], "not_found")
                self.assertIs(after_clear["pinned"], False)


if __name__ == "__main__":
    unittest.main()
