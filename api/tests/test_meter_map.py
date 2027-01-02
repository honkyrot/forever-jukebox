from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException

from api.models import MeterMapPinRequest, MeterPresetUpsertRequest
from api.routes import meter_map as meter_map_route
from api.storage import LocalStore, discard_job_files


class MeterMapApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.store = LocalStore(self.root)
        self.job = SimpleNamespace(
            id="job-gilded-runner",
            track_title="Gilded Runner",
            track_artist="HOYO-MIX",
        )

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_get_meter_map_handles_missing_job_and_unpinned_job(self) -> None:
        with patch.object(meter_map_route, "get_job", return_value=None):
            with self.assertRaises(HTTPException) as ctx:
                meter_map_route.get_job_meter_map("missing-job")
            self.assertEqual(ctx.exception.status_code, 404)

        with (
            patch.object(meter_map_route, "get_job", return_value=self.job),
            patch.object(meter_map_route, "get_store", return_value=self.store),
        ):
            resp = meter_map_route.get_job_meter_map(self.job.id)
            body = json.loads(resp.body)
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(body["status"], "not_found")
            self.assertFalse(body["pinned"])
            self.assertEqual(body["sections"], [])

    def test_admin_pin_roundtrip_and_auth_enforcement(self) -> None:
        payload = MeterMapPinRequest(
            name="Fibonacci -> 21/8",
            note="Gilded Runner Fibonacci cycle",
            recommendedAlignment="context",
            sections=[
                {
                    "startTimeSec": 12.5,
                    "startBeat": 32,
                    "numerator": 1,
                    "denominator": 8,
                    "label": "Fibonacci",
                    "pattern": [
                        {"numerator": 1, "denominator": 8},
                        {"numerator": 2, "denominator": 8},
                        {"numerator": 3, "denominator": 8},
                        {"numerator": 5, "denominator": 8, "grouping": "2+3"},
                        {"numerator": 8, "denominator": 8},
                        {"numerator": 13, "denominator": 8},
                        {"numerator": 21, "denominator": 8, "grouping": [3, 3, 3, 3, 3, 3, 3]},
                    ],
                }
            ],
        )

        # Reject invalid or missing admin key.
        with patch.dict(os.environ, {"ADMIN_KEY": "secret-key"}, clear=False):
            with self.assertRaises(HTTPException) as ctx:
                meter_map_route.pin_admin_job_meter_map(self.job.id, payload, admin_key="wrong")
            self.assertEqual(ctx.exception.status_code, 403)

            with (
                patch.object(meter_map_route, "get_job", return_value=self.job),
                patch.object(meter_map_route, "get_store", return_value=self.store),
            ):
                saved_resp = meter_map_route.pin_admin_job_meter_map(
                    self.job.id, payload, admin_key="secret-key"
                )
                saved = json.loads(saved_resp.body)
                self.assertEqual(saved["status"], "found")
                self.assertTrue(saved["pinned"])
                self.assertEqual(saved["name"], "Fibonacci -> 21/8")
                self.assertEqual(saved["recommendedAlignment"], "context")
                self.assertEqual(len(saved["sections"]), 1)
                pattern = saved["sections"][0]["pattern"]
                self.assertEqual(len(pattern), 7)
                self.assertEqual(pattern[3]["grouping"], [2, 3])
                self.assertEqual(pattern[6]["numerator"], 21)

                # Subsequent GET returns the persisted pin automatically.
                fetched = json.loads(meter_map_route.get_job_meter_map(self.job.id).body)
                self.assertEqual(fetched["status"], "found")
                self.assertEqual(fetched["sections"][0]["startBeat"], 32)

                # Clearing deletes the stored pin.
                cleared = json.loads(
                    meter_map_route.clear_admin_job_meter_map(
                        self.job.id, admin_key="secret-key"
                    ).body
                )
                self.assertEqual(cleared["status"], "cleared")
                after = json.loads(meter_map_route.get_job_meter_map(self.job.id).body)
                self.assertEqual(after["status"], "not_found")

    def test_custom_presets_crud_and_discard_job_cleanup(self) -> None:
        upsert = MeterPresetUpsertRequest(
            name="Gilded Runner Fib",
            dsl="fib(1..21)/8",
            sections=[
                {
                    "startTimeSec": 0,
                    "numerator": 1,
                    "denominator": 8,
                    "pattern": [
                        {"numerator": 1, "denominator": 8},
                        {"numerator": 2, "denominator": 8},
                        {"numerator": 3, "denominator": 8},
                        {"numerator": 5, "denominator": 8},
                        {"numerator": 8, "denominator": 8},
                        {"numerator": 13, "denominator": 8},
                        {"numerator": 21, "denominator": 8},
                    ],
                }
            ],
        )

        with (
            patch.dict(os.environ, {"ADMIN_KEY": "secret-key"}, clear=False),
            patch.object(meter_map_route, "get_store", return_value=self.store),
        ):
            created = json.loads(
                meter_map_route.upsert_admin_meter_preset(upsert, admin_key="secret-key").body
            )
            self.assertEqual(created["item"]["id"], "gilded-runner-fib")
            self.assertEqual(len(created["items"]), 1)

            listed = json.loads(meter_map_route.list_meter_presets().body)
            self.assertEqual(len(listed["items"]), 1)
            self.assertEqual(listed["items"][0]["dsl"], "fib(1..21)/8")

            deleted = json.loads(
                meter_map_route.delete_admin_meter_preset(
                    "gilded-runner-fib", admin_key="secret-key"
                ).body
            )
            self.assertEqual(deleted["status"], "deleted")
            self.assertEqual(deleted["items"], [])

        # Verify discard_job_files cleans up per-job meter map files too.
        self.store.save_meter_map(self.job.id, {"pinned": True, "sections": [{"startTimeSec": 0, "numerator": 5, "denominator": 4}]})
        self.assertIsNotNone(self.store.read_meter_map(self.job.id))
        discard_job_files(self.store, self.job.id, analysis=True)
        self.assertIsNone(self.store.read_meter_map(self.job.id))


if __name__ == "__main__":
    unittest.main()
