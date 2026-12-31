"""Verification tests for Agent 05 (Predictive Intelligence) improvements."""

from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

_TMP_DIR = tempfile.TemporaryDirectory(prefix="saahayak_pred_test_", ignore_cleanup_errors=True)
os.environ["DATABASE_URL"] = f"sqlite:///{Path(_TMP_DIR.name) / 'test_predictive.db'}"
os.environ["GEMINI_API_KEY"] = ""
os.environ["GOOGLE_API_KEY"] = ""
os.environ["SMTP_USER"] = ""
os.environ["SMTP_PASS"] = ""
os.environ["LANGFUSE_PUBLIC_KEY"] = ""
os.environ["LANGFUSE_SECRET_KEY"] = ""

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from fastapi.testclient import TestClient  # noqa: E402

from app.agents.predictive import (  # noqa: E402
    analyze_hotspots_and_root_causes,
    detect_recurring_hotspots,
    evaluate_sla_risk,
    get_supervisor_bottlenecks,
)
from app.database import SessionLocal, WebhookReceipt, engine  # noqa: E402
from app.main import app  # noqa: E402


def run_predictive_tests() -> None:
    with TestClient(app) as client:
        off_res = client.post("/api/auth/demo", json={"role": "officer"})
        assert off_res.status_code == 200, off_res.text
        off_headers = {"Authorization": f"Bearer {off_res.json()['token']}"}

        # Deterministic starting date
        assert (
            client.post(
                "/api/clock",
                json={"action": "set", "iso_or_date": "2026-12-20T09:00:00+00:00"},
                headers=off_headers,
            ).status_code
            == 200
        )

        # 1. Declined ("Not Approved") ticket must NOT be scanned or included in bottlenecks
        r_decl = client.post(
            "/api/grievances/confirm",
            json={
                "citizen_name": "Citizen One",
                "citizen_contact": "+91-9800011101",
                "raw_input": "Test duplicate streetlight report in Kinwat",
                "language": "en",
                "category_id": "C009",
                "description": "Streetlight report in Kinwat",
                "location": "Main Bazar",
                "taluka": "Kinwat",
                "urgency": "LOW",
                "sentiment": "CONCERNED",
                "confidence": 0.78,
            },
        )
        assert r_decl.status_code == 200, r_decl.text
        decl_tid = r_decl.json()["ticket"]["ticket_id"]

        r_not_app = client.post(
            f"/api/grievances/{decl_tid}/officer-action",
            json={"status": "Not Approved", "notes": "Declined duplicate entry"},
            headers=off_headers,
        )
        assert r_not_app.status_code == 200, r_not_app.text

        # 2. Confirmed IncidentCluster must stay visible in detect_recurring_hotspots
        for idx in range(2):
            r_dup = client.post(
                "/api/grievances/confirm",
                json={
                    "citizen_name": f"Road Citizen {idx}",
                    "citizen_contact": f"+91-980002220{idx}",
                    "raw_input": "Deep potholes on Ardhapur main road near Bus Stand",
                    "language": "en",
                    "category_id": "C001",
                    "description": "Deep potholes on Ardhapur main road near Bus Stand",
                    "location": "Bus Stand Road",
                    "taluka": "Ardhapur",
                    "urgency": "HIGH",
                    "sentiment": "URGENT",
                    "confidence": 0.78,
                },
            )
            assert r_dup.status_code == 200, r_dup.text
            inc_id = r_dup.json()["ticket"]["incident_id"]

        assert (
            client.post(
                f"/api/incidents/{inc_id}/confirm",
                json={"officer_name": "Duty Officer", "notes": "Confirmed group"},
                headers=off_headers,
            ).status_code
            == 200
        )
        with SessionLocal() as db:
            hs_list = detect_recurring_hotspots(db)
            matched_hs = next((h for h in hs_list if h["incident_id"] == inc_id), None)
            assert matched_hs is not None and matched_hs["status"] == "CONFIRMED", hs_list

        # 3. Queue congestion + blocked tasks + L2/L3 level_deadline_at proximity + supervisor pre-breach notice
        elec_tids: list[str] = []
        for idx in range(4):
            r_el = client.post(
                "/api/grievances/confirm",
                json={
                    "citizen_name": f"Elec Citizen {idx}",
                    "citizen_contact": f"+91-980003330{idx}",
                    "raw_input": f"Streetlight out near Umri Ward {idx + 1}",
                    "language": "en",
                    "category_id": "C009",
                    "description": f"Streetlight pole dark near Umri Ward {idx + 1}",
                    "location": f"Ward {idx + 1}",
                    "taluka": "Umri",
                    "urgency": "MEDIUM",
                    "sentiment": "CONCERNED",
                    "confidence": 0.78,
                },
            )
            assert r_el.status_code == 200, r_el.text
            elec_tids.append(r_el.json()["ticket"]["ticket_id"])

        # Add a multi-department blocked task on one ticket for bottleneck tracking
        r_tasks = client.post(
            f"/api/grievances/{elec_tids[0]}/tasks",
            json={"preset": "burst_pipe_multi_team"},
            headers=off_headers,
        )
        assert r_tasks.status_code == 200, r_tasks.text

        # Advance clock +96h (makes D005 C009 backlog overdue/at risk)
        assert (
            client.post(
                "/api/clock",
                json={"action": "advance", "hours": 96},
                headers=off_headers,
            ).status_code
            == 200
        )

        # Also activate V4 and create a C042 ticket (sla_days=4, 96h, zero mock history -> safe at t=0),
        # then advance +76h so it crosses >= 75% (72h) mid-flight and triggers a new pre-breach alert on scan!
        assert (
            client.post("/api/policies/activate", json={"pack_name": "V4"}, headers=off_headers).status_code
            == 200
        )
        r_c042 = client.post(
            "/api/grievances/confirm",
            json={
                "citizen_name": "Tap Citizen",
                "citizen_contact": "+91-9800055501",
                "raw_input": "Broken public tap in Degloor Ward 3",
                "language": "en",
                "category_id": "C042",
                "description": "Broken public tap in Degloor Ward 3",
                "location": "Ward 3",
                "taluka": "Degloor",
                "urgency": "MEDIUM",
                "sentiment": "CONCERNED",
                "confidence": 0.78,
            },
        )
        assert r_c042.status_code == 200, r_c042.text
        c042_tid = r_c042.json()["ticket"]["ticket_id"]
        assert r_c042.json()["ticket"]["escalation_alert_sent"] is False, r_c042.json()["sla_prediction"]

        assert (
            client.post(
                "/api/clock",
                json={"action": "advance", "hours": 76},
                headers=off_headers,
            ).status_code
            == 200
        )

        scan_res = client.post("/api/predictive/scan")
        assert scan_res.status_code == 200, scan_res.text
        scan_body = scan_res.json()

        alert_tids = {a["ticket_id"] for a in scan_body["alerts"]}
        assert decl_tid not in alert_tids
        assert elec_tids[0] in alert_tids
        assert c042_tid in alert_tids
        assert c042_tid in scan_body["newly_escalated_tickets"], scan_body
        assert any(s["department_id"] == "D022" for s in scan_body["supervisor_notifications"]), scan_body

        with SessionLocal() as db:
            # Verify queue congestion adds delay hours to evaluate_sla_risk
            sla_cong = evaluate_sla_risk(
                db=db,
                category_id="C009",
                taluka="Umri",
                sla_days=5,
                department_id="D005",
            )
            assert sla_cong["backlog_count"] >= 4, sla_cong
            assert sla_cong["congestion_hours"] > 0, sla_cong

            # Verify L2 level_deadline_at proximity (>= 75% elapsed triggers alert even for short level window)
            sla_lvl = evaluate_sla_risk(
                db=db,
                category_id="C009",
                taluka="Umri",
                sla_days=5,
                department_id="D005",
                level_deadline_at="2026-12-27T15:00:00+00:00",  # 2h left of 12h window from 2026-12-27T13:00 -> 83% elapsed!
                escalation_hours="12|6",
                escalation_level=2,
            )
            assert sla_lvl["level_risk"] >= 0.75, sla_lvl
            assert sla_lvl["escalation_alert_sent"] is True, sla_lvl

            # Verify enriched bottlenecks include blocked tasks, overdue count, age, and category/taluka slices
            bns = get_supervisor_bottlenecks(db)
            d005_bn = next((b for b in bns if b["department_id"] == "D005"), None)
            assert d005_bn is not None, bns
            assert d005_bn["active_tickets"] >= 4
            assert d005_bn["avg_age_hours"] >= 90.0
            assert d005_bn["oldest_ticket_id"] is not None
            assert len(d005_bn["top_bottleneck_categories"]) >= 1
            assert len(d005_bn["top_bottleneck_talukas"]) >= 1
            d001_bn = next((b for b in bns if b["department_id"] == "D001"), None)
            assert d001_bn is not None and d001_bn["blocked_tasks"] >= 1, bns

            # Verify supervisor pre-breach receipt recorded
            assert (
                db.query(WebhookReceipt)
                .filter(WebhookReceipt.channel == "SUPERVISOR_PREEMPTIVE_ALERT")
                .count()
                >= 1
            )

        # 4. Verify expanded _DOMAIN_MAP (C005) & real AuditLog resolution date in analyze_hotspots_and_root_causes
        client.post("/api/clock", json={"action": "set", "iso_or_date": "2026-08-05T10:00:00+00:00"}, headers=off_headers)
        r_c005_1 = client.post(
            "/api/grievances/confirm",
            json={
                "citizen_name": "Water Citizen 1",
                "citizen_contact": "+91-9800044401",
                "raw_input": "Dirty water quality in Biloli Ward 2",
                "language": "en",
                "category_id": "C005",
                "description": "Dirty water in Biloli Ward 2",
                "location": "Ward 2",
                "taluka": "Biloli",
                "urgency": "HIGH",
                "sentiment": "CONCERNED",
                "confidence": 0.78,
            },
        ).json()["ticket"]["ticket_id"]

        client.post("/api/clock", json={"action": "set", "iso_or_date": "2026-08-09T14:00:00+00:00"}, headers=off_headers)
        assert (
            client.post(
                f"/api/grievances/{r_c005_1}/officer-action",
                json={"status": "Resolved", "resolution_text": "Flushed line", "human_verified_override": True},
                headers=off_headers,
            ).status_code
            == 200
        )

        for dt_iso in ("2026-10-10T10:00:00+00:00", "2026-12-12T10:00:00+00:00"):
            client.post("/api/clock", json={"action": "set", "iso_or_date": dt_iso}, headers=off_headers)
            assert (
                client.post(
                    "/api/grievances/confirm",
                    json={
                        "citizen_name": "Water Citizen",
                        "citizen_contact": "+91-9800044402",
                        "raw_input": "Dirty water quality in Biloli Ward 2 again",
                        "language": "en",
                        "category_id": "C005",
                        "description": "Dirty water in Biloli Ward 2",
                        "location": "Ward 2",
                        "taluka": "Biloli",
                        "urgency": "HIGH",
                        "sentiment": "CONCERNED",
                        "confidence": 0.78,
                    },
                ).status_code
                == 200
            )

        with SessionLocal() as db:
            ha = analyze_hotspots_and_root_causes(db)
            biloli_rc = next(
                (r for r in ha["recurring_root_causes"] if r["taluka"] == "Biloli"),
                None,
            )
            assert biloli_rc is not None, ha
            c1 = next((c for c in biloli_rc["cited_cases"] if c["case_id"] == r_c005_1), None)
            assert c1 is not None
            assert c1["submitted_date"] == "2026-08-05"
            assert c1["resolution_date"] == "2026-08-09", c1

    print("ALL PREDICTIVE INTELLIGENCE TESTS PASSED!")


if __name__ == "__main__":
    try:
        run_predictive_tests()
    finally:
        engine.dispose()
