"""Verification tests for Intake & Policy Gate safeguards (draft tokens, active policy filter, sensitive cues)."""

from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

_TMP_DIR = tempfile.TemporaryDirectory(prefix="saahayak_pg_test_", ignore_cleanup_errors=True)
os.environ["DATABASE_URL"] = f"sqlite:///{Path(_TMP_DIR.name) / 'test_safeguards.db'}"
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

from app.agents.policy_gate import evaluate_policy_gate  # noqa: E402
from app.database import SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.security import detect_sensitive_cue  # noqa: E402


def run_safeguard_tests() -> None:
    # Unit checks for detect_sensitive_cue precision (no false positives on routine complaints)
    assert detect_sensitive_cue("Streetlight not working near Kinwat current chowk")["detected"] is False
    assert detect_sensitive_cue("Children unable to drink water at school washroom")["detected"] is False
    assert detect_sensitive_cue("Live wire hanging near school gate and sparking")["detected"] is True
    assert detect_sensitive_cue("Clerk demanded a bribe to process ration card")["detected"] is True
    assert detect_sensitive_cue("Woman facing harassment near bus stand")["detected"] is True

    with TestClient(app) as client:
        off_res = client.post("/api/auth/demo", json={"role": "officer"})
        assert off_res.status_code == 200, off_res.text
        off_headers = {"Authorization": f"Bearer {off_res.json()['token']}"}

        # 1a. Vague intake issues a signed draft_token with low confidence (< 0.85);
        #     client cannot inflate confidence on /api/grievances/confirm.
        r_vague = client.post("/api/intake/draft", json={"raw_input": "problem"})
        assert r_vague.status_code == 200, r_vague.text
        vague_draft = r_vague.json()["draft"]
        assert vague_draft["confidence"] < 0.85
        assert vague_draft.get("draft_token")

        r_inflate = client.post(
            "/api/grievances/confirm",
            json={
                "citizen_name": "Test Citizen",
                "citizen_contact": "+91-9876543210",
                "raw_input": "problem",
                "language": "en",
                "category_id": vague_draft["category_id"],
                "description": "vague problem",
                "location": "Ward 1",
                "taluka": "Nanded",
                "urgency": "LOW",
                "sentiment": "CONCERNED",
                "confidence": 0.99,  # attempted inflation!
                "draft_token": vague_draft["draft_token"],
            },
        )
        assert r_inflate.status_code == 200, r_inflate.text
        inflate_body = r_inflate.json()
        assert inflate_body["ticket"]["confidence"] < 0.85
        assert inflate_body["policy_decision"]["decision"] == "HUMAN_REVIEW"
        assert inflate_body["policy_decision"]["allow_auto_close"] is False

        # 1b. High-confidence intake retains verified confidence if unchanged,
        #     but manual category change on Confirmation Card triggers HUMAN_REVIEW.
        r_clear = client.post(
            "/api/intake/draft",
            json={
                "raw_input": "Pipeline leakage with water leaking near Vazirabad Ward 4, Nanded near Bus Stand"
            },
        )
        assert r_clear.status_code == 200, r_clear.text
        clear_draft = r_clear.json()["draft"]
        assert clear_draft["category_id"] == "C003"
        assert clear_draft["confidence"] >= 0.85
        assert clear_draft.get("draft_token")

        r_unchanged = client.post(
            "/api/grievances/confirm",
            json={
                "citizen_name": "Test Citizen",
                "citizen_contact": "+91-9876543210",
                "raw_input": "Pipeline leakage with water leaking near Vazirabad Ward 4, Nanded near Bus Stand",
                "language": "en",
                "category_id": clear_draft["category_id"],
                "description": clear_draft["description"],
                "location": "Vazirabad Ward 4",
                "landmark": "Bus Stand",
                "taluka": "Nanded",
                "urgency": "HIGH",
                "sentiment": "URGENT",
                "confidence": 0.99,  # should still clamp to exact server-signed confidence
                "draft_token": clear_draft["draft_token"],
            },
        )
        assert r_unchanged.status_code == 200, r_unchanged.text
        assert r_unchanged.json()["ticket"]["confidence"] == clear_draft["confidence"]

        r_saved_draft = client.post(
            "/api/drafts",
            json={
                "user_email": "test@citizen.local",
                "messages": [{"role": "user", "text": "Pipeline leak"}],
                "draft": clear_draft,
                "answers": {},
            },
        )
        assert r_saved_draft.status_code == 200, r_saved_draft.text
        saved_draft_id = r_saved_draft.json()["draft_id"]

        r_via_draft_id = client.post(
            "/api/grievances/confirm",
            json={
                "citizen_name": "Test Citizen",
                "citizen_contact": "+91-9876543210",
                "raw_input": "Pipeline leakage with water leaking near Vazirabad Ward 4, Nanded near Bus Stand",
                "language": "en",
                "category_id": clear_draft["category_id"],
                "description": clear_draft["description"],
                "location": "Vazirabad Ward 4",
                "landmark": "Bus Stand",
                "taluka": "Nanded",
                "urgency": "HIGH",
                "sentiment": "URGENT",
                "confidence": 0.99,
                "draft_id": saved_draft_id,
            },
        )
        assert r_via_draft_id.status_code == 200, r_via_draft_id.text
        assert r_via_draft_id.json()["ticket"]["confidence"] == clear_draft["confidence"]

        r_changed_cat = client.post(
            "/api/grievances/confirm",
            json={
                "citizen_name": "Test Citizen",
                "citizen_contact": "+91-9876543210",
                "raw_input": "Pipeline leakage with water leaking near Vazirabad Ward 4, Nanded",
                "language": "en",
                "category_id": "C004",  # manually changed from C003
                "description": clear_draft["description"],
                "location": "Vazirabad Ward 4",
                "landmark": "Bus Stand",
                "taluka": "Nanded",
                "urgency": "HIGH",
                "sentiment": "URGENT",
                "confidence": clear_draft["confidence"],
                "draft_token": clear_draft["draft_token"],
            },
        )
        assert r_changed_cat.status_code == 200, r_changed_cat.text
        chg_body = r_changed_cat.json()
        assert chg_body["ticket"]["confidence"] <= 0.75
        assert chg_body["policy_decision"]["decision"] == "HUMAN_REVIEW"
        assert "changed category" in chg_body["policy_decision"]["reason"].lower()

        # 1c. Tampered draft_token forces confidence 0.0 and HUMAN_REVIEW.
        r_tampered = client.post(
            "/api/grievances/confirm",
            json={
                "citizen_name": "Test Citizen",
                "citizen_contact": "+91-9876543210",
                "raw_input": "Broken tap in Ardhapur",
                "language": "en",
                "category_id": "C003",
                "description": "Broken tap in Ardhapur",
                "location": "Main Road",
                "taluka": "Ardhapur",
                "urgency": "MEDIUM",
                "sentiment": "CONCERNED",
                "confidence": 0.99,
                "draft_token": "shd1.tampered.badsignature",
            },
        )
        assert r_tampered.status_code == 200, r_tampered.text
        tamp_body = r_tampered.json()
        assert tamp_body["ticket"]["confidence"] == 0.0
        assert tamp_body["policy_decision"]["decision"] == "HUMAN_REVIEW"
        assert "invalid or expired intake draft token" in tamp_body["policy_decision"]["reason"].lower()

        # 1d. Direct API call without draft_token caps confidence <= 0.79 -> HUMAN_REVIEW.
        r_direct = client.post(
            "/api/grievances/confirm",
            json={
                "citizen_name": "Test Citizen",
                "citizen_contact": "+91-9876543210",
                "raw_input": "Pothole near Loha Chowk",
                "language": "en",
                "category_id": "C001",
                "description": "Pothole near Loha Chowk",
                "location": "Loha Chowk",
                "taluka": "Loha",
                "urgency": "HIGH",
                "sentiment": "CONCERNED",
                "confidence": 0.99,
            },
        )
        assert r_direct.status_code == 200, r_direct.text
        assert r_direct.json()["ticket"]["confidence"] <= 0.79
        assert r_direct.json()["policy_decision"]["decision"] == "HUMAN_REVIEW"

        # 2. Inactive category from deactivated policy version must be treated as unmapped -> D020 HUMAN_REVIEW.
        assert client.post("/api/policies/activate", json={"pack_name": "V4"}, headers=off_headers).status_code == 200
        assert client.post("/api/policies/activate", json={"pack_name": "V1"}, headers=off_headers).status_code == 200

        with SessionLocal() as db:
            inactive_decision = evaluate_policy_gate(
                db=db,
                category_id="C042",  # active in V4 only, inactive in V1
                confidence=0.96,
                similar_cases=[{"similarity_score": 0.95, "resolution_text": "Fixed"}],
            )
            assert inactive_decision.decision == "HUMAN_REVIEW"
            assert inactive_decision.allow_auto_close is False
            assert inactive_decision.responsible_department_id == "D020"

            # 3. Sensitive-cue safety net prevents auto-closure even when category_id is non-sensitive
            #    and confidence + RAG precedent similarity are both >= 0.85.
            cue_res = detect_sensitive_cue("Official demanded a bribe before fixing the streetlight")
            assert cue_res["detected"] is True
            net_decision = evaluate_policy_gate(
                db=db,
                category_id="C009",  # Streetlight (non-sensitive in master)
                confidence=0.96,
                similar_cases=[{"similarity_score": 0.95, "resolution_text": "Replaced bulb"}],
                sensitive_cue_note=cue_res["note"],
            )
            assert net_decision.decision == "HUMAN_REVIEW"
            assert net_decision.allow_auto_close is False
            assert net_decision.sensitive is True

        # End-to-end confirm check for sensitive cue in misclassified non-sensitive category
        r_cue_e2e = client.post(
            "/api/grievances/confirm",
            json={
                "citizen_name": "Test Citizen",
                "citizen_contact": "+91-9876543210",
                "raw_input": "Live wire hanging near streetlight pole in Vazirabad, Nanded",
                "language": "en",
                "category_id": "C009",  # non-sensitive streetlight category
                "description": "Live wire hanging near streetlight pole",
                "location": "Vazirabad",
                "taluka": "Nanded",
                "urgency": "HIGH",
                "sentiment": "URGENT",
                "confidence": clear_draft["confidence"],
                "draft_token": clear_draft["draft_token"],
            },
        )
        assert r_cue_e2e.status_code == 200, r_cue_e2e.text
        cue_body = r_cue_e2e.json()
        assert cue_body["policy_decision"]["decision"] == "HUMAN_REVIEW"
        assert cue_body["policy_decision"]["allow_auto_close"] is False
        assert cue_body["policy_decision"]["sensitive"] is True
        assert "sensitive safety cue detected" in cue_body["policy_decision"]["reason"].lower()

    print("ALL SAFEGUARD TESTS PASSED!")


if __name__ == "__main__":
    try:
        run_safeguard_tests()
    finally:
        engine.dispose()
