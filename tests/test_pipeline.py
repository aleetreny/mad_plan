from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

from bs4 import BeautifulSoup

from tools import build_web_feeds as web
from tools import scrape_all as pipeline
from tools.datos_madrid import _build_available_datetimes
from tools.eventbrite import _listing_date, _listing_events
from tools.madrid_secreto import _parse_spanish_dates
from tools.normalize_categories import classify_event
from tools.fever import _parse_state
from tools.fundacion_mapfre import _extract_card_dates
from tools.normalization import madrid_today, merge_plan_records, normalize_plan_records
from tools.pipeline_snapshots import freshness, parse_records
from tools.rockthesport import _combine_date_time, _visible_price
from tools.teatros_canal import _schedule


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.stage = self.root / "stage"
        (self.stage / "outputs").mkdir(parents=True)
        (self.stage / "tools").mkdir()
        self.enterContext(patch.object(pipeline, "OUTPUTS_DIR", self.root))
        self.job = {"name": "test", "kind": "plan", "timeout": 1}
        self.published = self.root / "eventos_test.json"
        self.staged = self.stage / "outputs" / self.published.name
        self.now = datetime.now(timezone.utc).replace(microsecond=0)
        self.tomorrow = (madrid_today() + timedelta(days=1)).isoformat()
        self.baseline = [self.record(i, self.now - timedelta(days=1)) for i in range(20)]
        self.raw = json.dumps(self.baseline).encode()
        self.published.write_bytes(self.raw)

    def record(self, number, stamp):
        return {
            "id": f"plan:test:{number}", "tipo": "plan", "fuente": "test",
            "titulo": f"Plan {number}", "url": f"https://example.org/{number}",
            "fecha_inicio": self.tomorrow, "scraped_en": stamp.isoformat(),
        }

    def run_job(self, script_body):
        (self.stage / "tools" / "test.py").write_text(
            "from pathlib import Path\nimport json\nfrom datetime import datetime, timezone\n"
            "out = Path('outputs/eventos_test.json')\n" + script_body
        )
        return pipeline._execute_job(
            self.job, stage=self.stage, deadline=time.monotonic() + 5,
            fever_mode="fast", prior={"stale_since": "2026-12-01", "consecutive_failures": 2},
            retries=0,
        )

    def test_no_write_preserves_previous_snapshot_and_increments_failure(self):
        outcome = self.run_job("pass")
        self.assertEqual(outcome["status"], "failed")
        self.assertEqual(outcome["stale_since"], "2026-12-01")
        self.assertEqual(outcome["consecutive_failures"], 3)
        self.assertEqual(self.published.read_bytes(), self.raw)

    def test_partial_file_left_after_failure_is_never_promoted(self):
        outcome = self.run_job('out.write_text("["); raise SystemExit(1)')
        self.assertEqual(outcome["status"], "failed")
        self.assertEqual(self.published.read_bytes(), self.raw)

    def test_shrinking_or_rewritten_old_snapshot_does_not_replace_baseline(self):
        for body in (
            'out.write_text(json.dumps(json.loads(out.read_text()), indent=2))',
            'out.write_text("[]")',
            'data = json.loads(out.read_text())[:2]\n'
            'for rec in data: rec["scraped_en"] = datetime.now(timezone.utc).isoformat()\n'
            'out.write_text(json.dumps(data))',
        ):
            with self.subTest(body=body):
                outcome = self.run_job(body)
                self.assertEqual(outcome["status"], "failed")
                self.assertEqual(self.published.read_bytes(), self.raw)

    def test_success_promotes_and_clears_staleness(self):
        outcome = self.run_job(
            'data = json.loads(out.read_text())\n'
            'for rec in data: rec["scraped_en"] = datetime.now(timezone.utc).isoformat()\n'
            'out.write_text(json.dumps(data))'
        )
        self.assertEqual(outcome["status"], "ok")
        self.assertEqual(outcome["count"], 20)
        self.assertEqual(outcome["consecutive_failures"], 0)
        self.assertNotEqual(self.published.read_bytes(), self.raw)

    def test_expired_rows_do_not_inflate_previous_volume(self):
        for record in self.baseline[2:]:
            record["fecha_inicio"] = "2020-01-01"
        now = datetime.now(timezone.utc)
        candidate = json.dumps([self.record(i, now) for i in range(2)]).encode()
        _, error = pipeline._check_candidate(self.job, candidate, self.raw, self.baseline, self.now)
        self.assertIsNone(error)

    def test_mixed_or_corrupt_snapshots_and_tz_aware_freshness(self):
        self.assertEqual(parse_records('[null, {}]'), [])
        self.assertEqual(
            freshness([{"scraped_en": "2026-12-03T10:00:00+02:00"},
                       {"scraped_en": "2026-12-03T09:00:00Z"}]),
            datetime(2026, 12, 3, 9, tzinfo=timezone.utc),
        )


class PublicationTests(unittest.TestCase):
    def test_rejected_news_leaves_both_existing_feeds_untouched(self):
        with tempfile.TemporaryDirectory() as temp:
            event_file = Path(temp) / "eventos_web.json"
            news_file = Path(temp) / "noticias_web.json"
            event_file.write_text("[]")
            news_file.write_text("[]")
            event = {"id": "e", "titulo": "Evento", "url": "https://example.org",
                     "categoria_principal_norm": "Cultura", "fecha_inicio": madrid_today().isoformat()}
            with patch.multiple(web, EVENTS_WEB_FILE=event_file, NEWS_WEB_FILE=news_file):
                result = web.build_web_feeds([event], [])
            self.assertTrue(result["errors"])
            self.assertEqual(event_file.read_text(), "[]")
            self.assertEqual(news_file.read_text(), "[]")

    def test_expired_sessions_are_not_reinserted(self):
        record = {"modo_fecha": "multiple", "sesiones": [{"fecha": "2020-01-01"}]}
        self.assertEqual(web._slim_sessions(record, madrid_today()), [])

    def test_zero_price_and_review_urls_survive_merge_correctly(self):
        tomorrow = (madrid_today() + timedelta(days=1)).isoformat()
        first = {"id": "1", "titulo": "Pieza", "url": "https://feverup.com/m/9",
                 "fecha_inicio": tomorrow, "precio": 0}
        second = {**first, "url": "https://feverup.com/m/9/reviews/", "precio": 15}
        records = normalize_plan_records([first], source="matadero") + normalize_plan_records(
            [second], source="fever",
        )
        merged = merge_plan_records(records)
        self.assertEqual(len(merged), 1)
        self.assertEqual(merged[0]["precio"], 0)
        self.assertTrue(merged[0]["es_gratis"])


class LiveMarkupRegressions(unittest.TestCase):
    def test_fever_current_transfer_state_id_and_mapfre_card_dates(self):
        soup = BeautifulSoup('<script id="serverapp-state">{"ok": true}</script>', "html.parser")
        self.assertEqual(_parse_state(soup), {"ok": True})
        self.assertEqual(_extract_card_dates("24.SEP.2026 10.ENE.2027"), ("2026-09-24", "2027-01-10"))

    def test_canal_schema_boundaries_are_madrid_days_and_showtime_is_visible(self):
        soup = BeautifulSoup('<p class="field--name-field-dates-times">11 de diciembre. 12.30 h</p>', "html.parser")
        schema = {"startDate": "2026-12-10T23:00:00+00:00", "endDate": "2026-12-11T22:59:00+00:00"}
        self.assertEqual(_schedule(schema, soup), ("2026-12-11T12:30", None, []))

    def test_rockthesport_combines_local_date_and_clock(self):
        self.assertEqual(
            _combine_date_time("2026-12-06T00:00:00", "09:30:00"),
            "2026-12-06T09:30:00+01:00",
        )

    def test_municipal_recurrence_excludes_spanish_semicolon_dates(self):
        with patch("tools.datos_madrid.madrid_today", return_value=datetime(2026, 12, 22).date()):
            sessions = _build_available_datetimes({
                "dtstart": "2026-12-01 00:00:00.0", "dtend": "2027-01-06 23:59:00.0",
                "recurrence": {"days": "TU,WE,TH,FR,SA,SU", "frequency": "WEEKLY", "interval": 1},
                "excluded-days": "24/12/2026;31/12/2026;",
            })
        days = {session[:10] for session in sessions}
        self.assertIn("2026-12-23", days)
        self.assertNotIn("2026-12-24", days)
        self.assertNotIn("2026-12-31", days)

    def test_madrid_secreto_span_crosses_new_year(self):
        self.assertEqual(
            _parse_spanish_dates("del 3 de diciembre de 2026 al 10 de enero de 2027")[:2],
            ("2026-12-03", "2027-01-10"),
        )

    def test_eventbrite_listing_has_local_clock_absent_from_jsonld(self):
        item = {"id": "123", "start_date": "2026-12-03", "start_time": "19:00", "timezone": "Europe/Madrid"}
        data = {"search_data": {"events": {"results": [item]}}}
        soup = BeautifulSoup(f"<script>window.__SERVER_DATA__ = {json.dumps(data)};</script>", "html.parser")
        self.assertEqual(_listing_date(_listing_events(soup)["123"], "start", None), "2026-12-03T19:00")

    def test_paid_tariff_cents_are_not_a_free_admission(self):
        html = b'<div class="well-custom-tarifas"><div class="tarifa free">15<small>,00</small>&nbsp;&euro;</div></div>'
        with patch("requests.Session.get") as get:
            get.return_value.content = html
            from requests import Session
            self.assertEqual(_visible_price(Session(), "https://example.org"), 15.0)
        self.assertEqual(classify_event({"titulo": "XLV Trofeo Akiles", "fuente": "rockthesport"})[0],
                         "Deportes y Aventura")

    def test_explicit_midnight_is_a_time(self):
        tomorrow = (madrid_today() + timedelta(days=1)).isoformat()
        record = normalize_plan_records([{
            "id": "1", "titulo": "Club", "fecha_inicio": f"{tomorrow}T23:59",
            "hora_explicita": True,
        }], source="sala_el_sol")[0]
        self.assertIn("T23:59", record["datetime_inicio"])
        self.assertEqual(record["modo_fecha"], "puntual_con_hora")


if __name__ == "__main__":
    unittest.main()
