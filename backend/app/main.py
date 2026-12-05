"""FastAPI server exposing the HackFusion Agentic Grievance Redressal APIs."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import sys
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.agents import get_agent_catalog  # noqa: E402
from app.agents.actions import record_status_transition  # noqa: E402
from app.agents.intake import (  # noqa: E402
    IMAGE_REQUIRED_CATEGORIES,
    TALUKA_LIST,
    category_requires_image,
    synthesize_speech_base64,
    verify_grievance_image,
)
from app.agents.predictive import (  # noqa: E402
    detect_recurring_hotspots,
    evaluate_sla_risk,
    get_supervisor_bottlenecks,
)
from app.database import (  # noqa: E402
    AgentTrace,
    AuditLog,
    CategoryMaster,
    Department,
    Grievance,
    HistoricalGrievance,
    IncidentCluster,
    User,
    WebhookReceipt,
    get_db,
    init_db,
)
from app.graph import run_grievance_pipeline, run_intake_agent  # noqa: E402

REDACTED_VALUE = "[REDACTED - IDENTITY PROTECTED]"
CLOSED_STATUSES = {"Resolved", "Closed", "AUTO_RESOLVED", "CLOSED"}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


app = FastAPI(
    title="HackFusion Agentic AI Grievance Redressal API",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class AttachmentMeta(BaseModel):
    name: str
    type: str = "application/octet-stream"
    size: int = 0
    note: str | None = None


class ChatTurn(BaseModel):
    role: str
    text: str


class IntakeDraftRequest(BaseModel):
    raw_input: str = Field(default="")
    citizen_name: str | None = None
    citizen_contact: str | None = None
    audio_base64: str | None = None
    audio_mime_type: str | None = None
    image_base64: str | None = None
    image_mime_type: str | None = None
    voice_reply: bool = False
    attachments: list[AttachmentMeta] = Field(default_factory=list)
    conversation_history: list[ChatTurn] = Field(default_factory=list)
    current_draft: dict[str, Any] | None = None


class TTSRequest(BaseModel):
    text: str = Field(..., min_length=1)
    language: str = "en"


class ImageVerifyRequest(BaseModel):
    category_id: str
    description: str = ""
    image_base64: str
    image_mime_type: str | None = None


class GrievanceConfirmRequest(BaseModel):
    citizen_name: str | None = "Anonymous Citizen"
    citizen_contact: str | None = None
    citizen_email: str | None = None
    citizen_phone: str | None = None
    raw_input: str = Field(..., min_length=1)
    language: str = "en"
    category_id: str
    description: str
    location: str = ""
    taluka: str = ""
    urgency: str = "MEDIUM"
    sentiment: str = "CONCERNED"
    confidence: float = Field(default=0.85, ge=0.0, le=1.0)
    model_used: str = "deterministic-offline-fallback"
    image_base64: str | None = None
    image_mime_type: str | None = None
    attachments: list[AttachmentMeta] = Field(default_factory=list)


class SignupRequest(BaseModel):
    name: str = Field(..., min_length=2)
    email: str = Field(..., min_length=4)
    contact: str | None = None
    password: str = Field(..., min_length=4)
    role: str = Field(default="citizen")
    taluka: str | None = None


class LoginRequest(BaseModel):
    email: str = Field(..., min_length=4)
    password: str = Field(..., min_length=4)


class DemoAuthRequest(BaseModel):
    role: str = Field(default="citizen")


class DisputeRequest(BaseModel):
    reason: str = Field(..., min_length=3)
    citizen_feedback: str | None = None


class OfficerActionRequest(BaseModel):
    status: str = Field(..., min_length=2)
    resolution_text: str | None = None
    officer_name: str = "Duty Officer (Demo)"
    notes: str = "Reviewed by human officer."


def _serialize_grievance(
    g: Grievance,
    cat_map: dict[str, CategoryMaster],
    dept_map: dict[str, Department],
    cluster_map: dict[str, IncidentCluster],
) -> dict[str, Any]:
    cat = cat_map.get(g.category_id or "")
    dept = dept_map.get(g.department_id or "")
    cluster = cluster_map.get(g.incident_id or "")

    identity_hiding = bool(cat.identity_hiding) if cat else False
    sensitive = bool(cat.sensitive) if cat else False

    try:
        precedents = json.loads(g.retrieved_precedents) if g.retrieved_precedents else []
    except json.JSONDecodeError:
        precedents = []

    try:
        attachments = json.loads(g.attachments_json) if g.attachments_json else []
    except json.JSONDecodeError:
        attachments = []

    return {
        "ticket_id": g.ticket_id,
        "incident_id": g.incident_id,
        "incident_ticket_count": cluster.ticket_count if cluster else 1,
        "holistic_priority_score": cluster.holistic_priority_score if cluster else None,
        "citizen_name": REDACTED_VALUE if identity_hiding else g.citizen_name,
        "citizen_contact": REDACTED_VALUE if identity_hiding else g.citizen_contact,
        "raw_input": g.raw_input,
        "language": g.language,
        "description": g.description,
        "location": g.location,
        "taluka": g.taluka,
        "category_id": g.category_id,
        "category": cat.category if cat else None,
        "subcategory": cat.subcategory if cat else None,
        "department_id": g.department_id,
        "department_name": dept.department_name if dept else None,
        "assignee": g.assignee,
        "urgency": g.urgency,
        "sentiment": g.sentiment,
        "confidence": g.confidence,
        "status": g.status,
        "sensitive": sensitive,
        "identity_hiding": identity_hiding,
        "sla_days": cat.sla_days if cat else None,
        "policy_gate_reason": g.policy_gate_reason,
        "retrieved_precedents": precedents,
        "sla_deadline": g.sla_deadline,
        "predicted_breach_risk": g.predicted_breach_risk,
        "escalation_alert_sent": g.escalation_alert_sent,
        "resolution_text": g.resolution_text,
        "attachments": attachments,
        "created_at": g.created_at.isoformat() if g.created_at else None,
    }


def _hash_password(password: str, salt: str | None = None) -> str:
    salt_hex = salt or os.urandom(16).hex()
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt_hex.encode("utf-8"), 100_000)
    return f"{salt_hex}${dk.hex()}"


def _verify_password(password: str, stored_hash: str) -> bool:
    if "$" not in stored_hash:
        return False
    salt_hex, expected_hex = stored_hash.split("$", 1)
    candidate = _hash_password(password, salt_hex).split("$", 1)[1]
    return hmac.compare_digest(candidate, expected_hex)


def _serialize_user(user: User) -> dict[str, Any]:
    return {
        "id": user.id,
        "name": user.name,
        "email": user.email,
        "contact": user.contact,
        "role": user.role,
        "taluka": user.taluka,
    }


@app.post("/api/auth/signup")
def signup_user(payload: SignupRequest, db: Session = Depends(get_db)) -> dict[str, Any]:
    email = payload.email.strip().lower()
    existing = db.query(User).filter(User.email == email).first()
    if existing:
        raise HTTPException(status_code=409, detail="An account with this email already exists.")
    role = payload.role if payload.role in {"citizen", "officer"} else "citizen"
    user = User(
        name=payload.name.strip(),
        email=email,
        contact=(payload.contact or "").strip() or None,
        password_hash=_hash_password(payload.password),
        role=role,
        taluka=(payload.taluka or "").strip() or None,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return {"user": _serialize_user(user), "token": f"saahayak-{uuid.uuid4().hex}"}


@app.post("/api/auth/login")
def login_user(payload: LoginRequest, db: Session = Depends(get_db)) -> dict[str, Any]:
    email = payload.email.strip().lower()
    user = db.query(User).filter(User.email == email).first()
    if user is None or not _verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Invalid email or password.")
    return {"user": _serialize_user(user), "token": f"saahayak-{uuid.uuid4().hex}"}


@app.post("/api/auth/demo")
def demo_login(payload: DemoAuthRequest, db: Session = Depends(get_db)) -> dict[str, Any]:
    role = payload.role if payload.role in {"citizen", "officer"} else "citizen"
    email = f"demo-{role}@saahayak.local"
    user = db.query(User).filter(User.email == email).first()
    if user is None:
        user = User(
            name="Aarav Patil" if role == "citizen" else "District Duty Officer",
            email=email,
            contact="+91-9890011223" if role == "citizen" else "demo-grievance@example.invalid",
            password_hash=_hash_password("demo1234"),
            role=role,
            taluka="Ardhapur" if role == "citizen" else "Nanded",
        )
        db.add(user)
        db.commit()
        db.refresh(user)
    return {"user": _serialize_user(user), "token": f"saahayak-demo-{uuid.uuid4().hex}"}


@app.get("/api/health")
def health_check(db: Session = Depends(get_db)) -> dict[str, Any]:
    return {
        "status": "ok",
        "departments": db.query(Department).count(),
        "categories": db.query(CategoryMaster).count(),
        "historical_grievances": db.query(HistoricalGrievance).count(),
        "active_grievances": db.query(Grievance).count(),
    }


@app.get("/api/metadata")
def get_metadata(db: Session = Depends(get_db)) -> dict[str, Any]:
    categories = db.query(CategoryMaster).order_by(CategoryMaster.category_id).all()
    departments = db.query(Department).order_by(Department.department_id).all()
    return {
        "talukas": TALUKA_LIST,
        "image_required_categories": sorted(IMAGE_REQUIRED_CATEGORIES.keys()),
        "image_verification_criteria": IMAGE_REQUIRED_CATEGORIES,
        "categories": [
            {
                "category_id": c.category_id,
                "category": c.category,
                "subcategory": c.subcategory,
                "responsible_department_id": c.responsible_department_id,
                "responsible_department": c.responsible_department,
                "sla_days": c.sla_days,
                "sensitive": c.sensitive,
                "identity_hiding": c.identity_hiding,
                "default_priority": c.default_priority,
                "auto_resolution_allowed": c.auto_resolution_allowed,
                "policy_note": c.policy_note,
            }
            for c in categories
        ],
        "departments": [
            {
                "department_id": d.department_id,
                "department_name": d.department_name,
                "service_scope": d.service_scope,
                "contact_channel": d.contact_channel,
                "mock_webhook_id": d.mock_webhook_id,
            }
            for d in departments
        ],
    }


def _default_assistant_reply(draft: dict[str, Any]) -> str:
    if draft.get("assistant_reply"):
        return str(draft["assistant_reply"])
    lang = (draft.get("language") or "en").lower()
    cat_id = draft.get("category_id") or "C028"
    cat_name = draft.get("category") or "Civic Service"
    needs_photo = bool(draft.get("requires_image_verification"))
    if lang.startswith("mr"):
        base = f"तुमच्या तक्रारीचा मसुदा तयार आहे ({cat_id}: {cat_name}). कृपया खालील तपशील तपासून सबमिट करा."
        return base + (" कृपया पडताळणीसाठी समस्येचा खरा फोटो अपलोड करा." if needs_photo else "")
    if lang.startswith("hi"):
        base = f"आपकी शिकायत का ड्राफ्ट तैयार है ({cat_id}: {cat_name})। कृपया नीचे विवरण जांचकर सबमिट करें।"
        return base + (" कृपया सत्यापन के लिए समस्या की असली फोटो अपलोड करें।" if needs_photo else "")
    base = f"I prepared your grievance draft under {cat_id}: {cat_name}. Please review and confirm below."
    return base + (" Please upload a real photo of the issue for verification." if needs_photo else "")


@app.post("/api/intake/draft")
def create_intake_draft(
    payload: IntakeDraftRequest, db: Session = Depends(get_db)
) -> dict[str, Any]:
    """Run Agent 01 (Conversational Intake) and return structured draft + optional neural TTS audio."""
    if not payload.raw_input.strip() and not payload.audio_base64 and not payload.image_base64:
        raise HTTPException(
            status_code=400,
            detail="Please provide a message, voice recording, or photo.",
        )

    intake_result = run_intake_agent(
        db=db,
        raw_input=payload.raw_input,
        audio_base64=payload.audio_base64,
        audio_mime_type=payload.audio_mime_type,
        conversation_history=[t.model_dump() for t in payload.conversation_history],
        image_base64=payload.image_base64,
        image_mime_type=payload.image_mime_type,
        current_draft=payload.current_draft,
    )
    draft = intake_result["draft"]
    reply_text = _default_assistant_reply(draft)
    if not draft.get("assistant_reply"):
        draft["assistant_reply"] = reply_text

    tts: dict[str, Any] = {"audio_base64": None, "mime_type": None, "voice": None}
    if payload.voice_reply or payload.audio_base64:
        tts = synthesize_speech_base64(reply_text, draft.get("language", "en"))

    return {
        "draft": draft,
        "trace_id": intake_result["trace_id"],
        "langfuse_url": intake_result["langfuse_url"],
        "requires_citizen_confirmation": bool(draft.get("is_complaint", True)),
        "reply_audio_base64": tts.get("audio_base64"),
        "reply_audio_mime_type": tts.get("mime_type"),
        "tts_voice": tts.get("voice"),
    }


@app.post("/api/intake/tts")
def synthesize_intake_tts(payload: TTSRequest) -> dict[str, Any]:
    """Synthesize spoken Marathi, Hindi, or English audio for an assistant reply."""
    return synthesize_speech_base64(text=payload.text, language=payload.language)


@app.post("/api/intake/verify-image")
def verify_intake_image(
    payload: ImageVerifyRequest, db: Session = Depends(get_db)
) -> dict[str, Any]:
    """Verify that an uploaded photo is real and visually matches the reported civic issue."""
    return verify_grievance_image(
        db=db,
        category_id=payload.category_id,
        description=payload.description,
        image_base64=payload.image_base64,
        image_mime_type=payload.image_mime_type,
    )


@app.post("/api/grievances/confirm")
def confirm_grievance(
    payload: GrievanceConfirmRequest, db: Session = Depends(get_db)
) -> dict[str, Any]:
    """Execute the full agent pipeline after citizen confirmation and mandatory photo verification."""
    img_verification: dict[str, Any] | None = None
    if category_requires_image(payload.category_id) or payload.image_base64:
        img_verification = verify_grievance_image(
            db=db,
            category_id=payload.category_id,
            description=payload.description or payload.raw_input,
            image_base64=payload.image_base64,
            image_mime_type=payload.image_mime_type,
        )
        if category_requires_image(payload.category_id) and not img_verification["verified"]:
            raise HTTPException(
                status_code=400,
                detail=img_verification["reason"]
                or "Real image verification is required before this grievance can be confirmed or accepted.",
            )

    ticket_id = f"GRV-LIVE-{datetime.now(timezone.utc).strftime('%Y%m%d')}-{uuid.uuid4().hex[:6].upper()}"

    combined_contact = (
        payload.citizen_contact
        or " | ".join(filter(None, [(payload.citizen_phone or "").strip(), (payload.citizen_email or "").strip()]))
        or None
    )

    result = run_grievance_pipeline(
        db=db,
        ticket_id=ticket_id,
        citizen_name=payload.citizen_name,
        citizen_contact=combined_contact,
        raw_input=payload.raw_input,
        language=payload.language,
        description=payload.description,
        location=payload.location,
        taluka=payload.taluka,
        category_id=payload.category_id,
        urgency=payload.urgency,
        sentiment=payload.sentiment,
        confidence=payload.confidence,
        model_used=payload.model_used,
        citizen_email=payload.citizen_email,
        citizen_phone=payload.citizen_phone,
    )

    attachment_records = [a.model_dump() for a in payload.attachments]
    if img_verification is not None:
        attachment_records.append(
            {
                "name": "photo_verification",
                "type": "image/verification",
                "size": 0,
                "note": (
                    f"{'VERIFIED' if img_verification['verified'] else 'UNVERIFIED'}: "
                    f"{img_verification['detected_subject']} ({img_verification['confidence']:.0%})"
                ),
            }
        )

    if attachment_records:
        result["ticket"].attachments_json = json.dumps(
            attachment_records, ensure_ascii=False
        )
        db.commit()
        db.refresh(result["ticket"])

    cat_map = {c.category_id: c for c in db.query(CategoryMaster).all()}
    dept_map = {d.department_id: d for d in db.query(Department).all()}
    cluster_map = {cl.incident_id: cl for cl in db.query(IncidentCluster).all()}

    return {
        "ticket": _serialize_grievance(result["ticket"], cat_map, dept_map, cluster_map),
        "trace_id": result["trace_id"],
        "langfuse_url": result["langfuse_url"],
        "evidence_rationale": result.get("evidence_rationale"),
        "policy_decision": result["policy_decision"],
        "cluster_info": result["cluster_info"],
        "sla_prediction": result["sla_prediction"],
        "similar_cases": result["similar_cases"],
        "action_result": result["action_result"],
    }


@app.get("/api/grievances")
def list_grievances(
    status: str | None = Query(default=None),
    taluka: str | None = Query(default=None),
    category_id: str | None = Query(default=None),
    department_id: str | None = Query(default=None),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """List tickets with automatic PII redaction when identity_hiding == True."""
    query = db.query(Grievance)
    if status:
        query = query.filter(Grievance.status == status)
    if taluka:
        query = query.filter(Grievance.taluka == taluka)
    if category_id:
        query = query.filter(Grievance.category_id == category_id)
    if department_id:
        query = query.filter(Grievance.department_id == department_id)

    tickets = query.order_by(Grievance.created_at.desc()).all()
    cat_map = {c.category_id: c for c in db.query(CategoryMaster).all()}
    dept_map = {d.department_id: d for d in db.query(Department).all()}
    cluster_map = {cl.incident_id: cl for cl in db.query(IncidentCluster).all()}

    items = [_serialize_grievance(g, cat_map, dept_map, cluster_map) for g in tickets]
    return {"count": len(items), "grievances": items}


@app.post("/api/grievances/{ticket_id}/dispute")
def dispute_grievance(
    ticket_id: str, payload: DisputeRequest, db: Session = Depends(get_db)
) -> dict[str, Any]:
    """Allow citizen to dispute a resolution, reopening into DISPUTED_REOPENED / HUMAN_REVIEW."""
    grievance = db.query(Grievance).filter(Grievance.ticket_id == ticket_id).first()
    if grievance is None:
        raise HTTPException(status_code=404, detail=f"Ticket {ticket_id} not found")

    reopen_reason = (
        f"DISPUTED_REOPENED -> HUMAN_REVIEW: Citizen disputed resolution. "
        f"Reason: {payload.reason}"
    )
    if payload.citizen_feedback:
        reopen_reason += f" | Feedback: {payload.citizen_feedback}"

    grievance.policy_gate_reason = reopen_reason
    grievance.escalation_alert_sent = True

    updated = record_status_transition(
        db=db,
        grievance=grievance,
        new_status="DISPUTED_REOPENED",
        actor="AI_SYSTEM",
        reasoning=reopen_reason,
        action_type="DISPUTE_REOPENED_HUMAN_REVIEW",
        model="citizen-dispute-policy-gate",
        confidence=1.0,
    )

    dept = (
        db.query(Department)
        .filter(Department.department_id == updated.department_id)
        .first()
    )
    db.add(
        WebhookReceipt(
            ticket_id=updated.ticket_id,
            webhook_id=dept.mock_webhook_id if dept and dept.mock_webhook_id else "MOCK-WEBHOOK-D020",
            channel="MOCK_WEBHOOK",
            payload=json.dumps(
                {
                    "simulated": True,
                    "event": "DISPUTED_REOPENED",
                    "ticket_id": updated.ticket_id,
                    "routed_to": "HUMAN_REVIEW",
                    "reason": payload.reason,
                },
                ensure_ascii=False,
            ),
            timestamp=datetime.now(timezone.utc),
        )
    )
    db.commit()

    cat_map = {c.category_id: c for c in db.query(CategoryMaster).all()}
    dept_map = {d.department_id: d for d in db.query(Department).all()}
    cluster_map = {cl.incident_id: cl for cl in db.query(IncidentCluster).all()}

    return {
        "ticket": _serialize_grievance(updated, cat_map, dept_map, cluster_map),
        "routing_state": "HUMAN_REVIEW",
        "message": "Ticket reopened into DISPUTED_REOPENED and escalated to HUMAN_REVIEW.",
    }


@app.post("/api/grievances/{ticket_id}/officer-action")
def officer_action(
    ticket_id: str, payload: OfficerActionRequest, db: Session = Depends(get_db)
) -> dict[str, Any]:
    """Allow human officer to update status or resolve a ticket with an audit entry."""
    grievance = db.query(Grievance).filter(Grievance.ticket_id == ticket_id).first()
    if grievance is None:
        raise HTTPException(status_code=404, detail=f"Ticket {ticket_id} not found")

    updated = record_status_transition(
        db=db,
        grievance=grievance,
        new_status=payload.status,
        actor="HUMAN_OFFICER",
        reasoning=f"{payload.officer_name}: {payload.notes}",
        action_type="HUMAN_OFFICER_UPDATE",
        resolution_text=payload.resolution_text,
        model="human-officer-console",
        confidence=1.0,
    )

    cat_map = {c.category_id: c for c in db.query(CategoryMaster).all()}
    dept_map = {d.department_id: d for d in db.query(Department).all()}
    cluster_map = {cl.incident_id: cl for cl in db.query(IncidentCluster).all()}
    return {"ticket": _serialize_grievance(updated, cat_map, dept_map, cluster_map)}


@app.post("/api/predictive/scan")
def run_predictive_sla_scan(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Run proactive SLA breach detection across all active tickets."""
    active_tickets = (
        db.query(Grievance)
        .filter(~Grievance.status.in_(CLOSED_STATUSES))
        .all()
    )
    cat_map = {c.category_id: c for c in db.query(CategoryMaster).all()}

    alerts: list[dict[str, Any]] = []
    newly_escalated: list[str] = []
    now = datetime.now(timezone.utc)

    for ticket in active_tickets:
        cat = cat_map.get(ticket.category_id or "")
        sla_days = cat.sla_days if cat else 5
        sla_info = evaluate_sla_risk(
            db=db,
            category_id=ticket.category_id,
            taluka=ticket.taluka,
            sla_days=sla_days,
            created_at=ticket.created_at,
            is_resolved=False,
        )
        ticket.predicted_breach_risk = sla_info["predicted_breach_risk"]
        was_alerted = bool(ticket.escalation_alert_sent)
        is_alerted = bool(sla_info["escalation_alert_sent"])

        if is_alerted:
            ticket.escalation_alert_sent = True
            alerts.append(
                {
                    "ticket_id": ticket.ticket_id,
                    "category_id": ticket.category_id,
                    "taluka": ticket.taluka,
                    "predicted_breach_risk": sla_info["predicted_breach_risk"],
                    "p80_duration_hours": sla_info["p80_duration_hours"],
                    "sla_hours": sla_info["sla_hours"],
                    "alert_message": sla_info["alert_message"],
                }
            )
            if not was_alerted:
                newly_escalated.append(ticket.ticket_id)
                db.add(
                    AuditLog(
                        ticket_id=ticket.ticket_id,
                        actor="AI_SYSTEM",
                        model="predictive-p80-sla",
                        confidence=1.0,
                        timestamp=now,
                        reasoning=sla_info["alert_message"],
                        action_type="PREEMPTIVE_SLA_SCAN_ALERT",
                    )
                )
                db.add(
                    WebhookReceipt(
                        ticket_id=ticket.ticket_id,
                        webhook_id=f"MOCK-ESCALATION-{ticket.department_id or 'D020'}",
                        channel="MOCK_WEBHOOK",
                        payload=json.dumps(
                            {
                                "simulated": True,
                                "event": "SLA_BREACH_RISK_ALERT",
                                "ticket_id": ticket.ticket_id,
                                "predicted_breach_risk": sla_info["predicted_breach_risk"],
                                "message": sla_info["alert_message"],
                            },
                            ensure_ascii=False,
                        ),
                        timestamp=now,
                    )
                )

    db.commit()
    recurring_hotspots = detect_recurring_hotspots(db)
    bottlenecks = get_supervisor_bottlenecks(db)
    return {
        "scanned_count": len(active_tickets),
        "at_risk_count": len(alerts),
        "newly_escalated_tickets": newly_escalated,
        "alerts": alerts,
        "recurring_hotspots": recurring_hotspots,
        "bottlenecks": bottlenecks,
    }


def _serialize_agent_catalog(db: Session) -> list[dict[str, Any]]:
    """Enrich the 6 registered agents with live execution counts and average latency."""
    catalog = get_agent_catalog()
    step_map = {
        "intake": "conversational_intake",
        "policy_gate": "policy_gate",
        "memory_rag": "rag_retrieval",
        "duplicate_detector": "duplicate_clustering",
        "predictive": "predictive_sla",
        "actions": "action_executor",
    }
    all_traces = db.query(AgentTrace).order_by(AgentTrace.id.desc()).all()
    for item in catalog:
        step = step_map.get(item["code_name"])
        matching = [
            t
            for t in all_traces
            if t.step_name == step or t.agent_name == item["display_name"]
        ]
        durations = [t.duration_ms for t in matching if t.duration_ms is not None]
        item["executions"] = len(matching)
        item["avg_duration_ms"] = round(sum(durations) / len(durations), 2) if durations else 0.0
        item["last_run_at"] = matching[0].timestamp.isoformat() if matching and matching[0].timestamp else None
        item["last_status"] = matching[0].status if matching else "READY"
    return catalog


@app.get("/api/agents")
def list_agents(db: Session = Depends(get_db)) -> dict[str, Any]:
    """List all 6 autonomous HackFusion agents, capabilities, tools, and live execution metrics."""
    agents = _serialize_agent_catalog(db)
    return {
        "count": len(agents),
        "agents": agents,
    }


@app.get("/api/observability/traces")
def get_observability_traces(
    ticket_id: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Return full agent-to-agent execution spans, audit logs, webhook receipts, and clusters."""
    trace_q = db.query(AgentTrace)
    audit_q = db.query(AuditLog)
    webhook_q = db.query(WebhookReceipt)

    if ticket_id:
        trace_q = trace_q.filter(AgentTrace.ticket_id == ticket_id)
        audit_q = audit_q.filter(AuditLog.ticket_id == ticket_id)
        webhook_q = webhook_q.filter(WebhookReceipt.ticket_id == ticket_id)

    traces = trace_q.order_by(AgentTrace.id.desc()).limit(limit).all()
    audits = audit_q.order_by(AuditLog.id.desc()).limit(limit).all()
    receipts = webhook_q.order_by(WebhookReceipt.id.desc()).limit(limit).all()
    clusters = (
        db.query(IncidentCluster)
        .order_by(IncidentCluster.holistic_priority_score.desc())
        .limit(limit)
        .all()
    )

    def _safe_json(raw: str | None) -> Any:
        if not raw:
            return None
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            return raw

    return {
        "traces": [
            {
                "id": t.id,
                "trace_id": t.trace_id,
                "ticket_id": t.ticket_id,
                "langfuse_url": t.langfuse_url,
                "step_name": t.step_name,
                "agent_name": t.agent_name,
                "status": t.status,
                "duration_ms": t.duration_ms,
                "input": _safe_json(t.input_json),
                "output": _safe_json(t.output_json),
                "timestamp": t.timestamp.isoformat() if t.timestamp else None,
            }
            for t in traces
        ],
        "audit_logs": [
            {
                "id": a.id,
                "ticket_id": a.ticket_id,
                "actor": a.actor,
                "model": a.model,
                "confidence": a.confidence,
                "timestamp": a.timestamp.isoformat() if a.timestamp else None,
                "reasoning": a.reasoning,
                "action_type": a.action_type,
            }
            for a in audits
        ],
        "webhook_receipts": [
            {
                "id": w.id,
                "ticket_id": w.ticket_id,
                "webhook_id": w.webhook_id,
                "channel": w.channel,
                "payload": _safe_json(w.payload),
                "timestamp": w.timestamp.isoformat() if w.timestamp else None,
            }
            for w in receipts
        ],
        "incident_clusters": [
            {
                "incident_id": c.incident_id,
                "root_summary": c.root_summary,
                "taluka": c.taluka,
                "category_id": c.category_id,
                "ticket_count": c.ticket_count,
                "holistic_priority_score": c.holistic_priority_score,
                "status": c.status,
            }
            for c in clusters
        ],
        "agents": _serialize_agent_catalog(db),
    }
