"""FastAPI server exposing the HackFusion Agentic Grievance Redressal APIs."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import sys
import threading
import urllib.parse
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import BackgroundTasks, Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.agents import get_agent_catalog  # noqa: E402
from app.agents.actions import (  # noqa: E402
    _dispatch_webhook,
    notify_citizen_status_update,
    notify_department_supervisor_prebreach,
    record_in_app_chat_update,
    record_status_transition,
    send_password_reset_email,
    send_password_reset_sms,
    send_signup_otp_email,
    send_signup_otp_sms,
)
from app.agents.intake import (  # noqa: E402
    IMAGE_REQUIRED_CATEGORIES,
    TALUKA_LIST,
    category_requires_image,
    reply_to_ticket_followup,
    resolve_dataset_priority,
    reverse_geocode_device_location,
    synthesize_speech_base64,
    verify_grievance_image,
)
from app.agents.predictive import (  # noqa: E402
    analyze_hotspots_and_root_causes,
    detect_recurring_hotspots,
    evaluate_sla_risk,
    get_supervisor_bottlenecks,
)
from app.clock import advance_clock, get_clock_status, get_effective_now, reset_clock, set_clock  # noqa: E402
from app.database import (  # noqa: E402
    AI_SYSTEM_ACTOR,
    AgentTrace,
    AuditLog,
    CategoryMaster,
    Department,
    FieldDefinition,
    Grievance,
    GrievanceTask,
    HistoricalGrievance,
    IncidentCluster,
    IntakeDraftSession,
    LocalRule,
    PasswordResetCode,
    PolicyVersion,
    PolicyVersionLog,
    SessionLocal,
    SignupOtpCode,
    TaskTransferLog,
    User,
    WebhookReceipt,
    build_audit_log,
    get_db,
    init_db,
)
from app.graph import (  # noqa: E402
    get_pipeline_progress,
    init_pipeline_progress,
    mark_pipeline_stage,
    run_grievance_pipeline,
    run_intake_agent,
)
from app.policy_manager import (  # noqa: E402
    CLOSED_STATUSES,
    activate_policy_bundle,
    activate_preset_pack,
    ensure_initial_policy_version,
    evaluate_policy_cases,
    get_active_field_defs,
    get_active_policy_version,
    resolve_effective_policy,
    validate_answers_against_fields,
)
from app.security import (  # noqa: E402
    create_auth_token,
    create_password_reset_token,
    verify_auth_token,
    verify_draft_token,
    verify_password_reset_token,
)
from app.verification import verify_repair_evidence  # noqa: E402
from app.workflows import (  # noqa: E402
    create_linked_tasks,
    evaluate_deadlines_and_silence,
    list_incomplete_tasks,
    serialize_task,
    transfer_task_with_loop_guard,
    trigger_dispute_escalation,
    update_task_status,
)

REDACTED_VALUE = "[REDACTED - IDENTITY PROTECTED]"


def _warmup_ml_stores() -> None:
    """Pre-load MiniLM encoder and FAISS Case Memory index in background after server boot."""
    try:
        from app.agents.memory_rag import _get_history_store, _get_model

        _get_model()
        _get_history_store()
    except Exception:
        pass


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    with SessionLocal() as db:
        if db.query(Department).count() == 0:
            from app.seed import seed_sqlite

            seed_sqlite()
        ensure_initial_policy_version(db)
        _ensure_demo_officers(db, verify_passwords=True)
    threading.Thread(target=_warmup_ml_stores, daemon=True).start()
    yield


app = FastAPI(
    title="HackFusion Agentic AI Grievance Redressal API",
    version="1.0.0",
    lifespan=lifespan,
)

_default_origins = ["http://localhost:5173", "http://127.0.0.1:5173"]
_extra_origins = [
    o.strip().rstrip("/")
    for o in (os.getenv("CORS_ORIGINS") or "").split(",")
    if o.strip()
]
_allow_origins = list(dict.fromkeys(_default_origins + _extra_origins))

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allow_origins,
    allow_credentials=("*" not in _allow_origins),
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


class DeviceLocationInput(BaseModel):
    lat: float | None = None
    lon: float | None = None
    accuracy_m: float | None = None
    address: str | None = None
    landmark: str | None = None
    taluka: str | None = None


class ReverseGeocodeRequest(BaseModel):
    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    accuracy_m: float | None = None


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
    device_location: DeviceLocationInput | None = None
    language_hint: str | None = None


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
    landmark: str = ""
    taluka: str = ""
    urgency: str = "MEDIUM"
    sentiment: str = "CONCERNED"
    confidence: float = Field(default=0.85, ge=0.0, le=1.0)
    model_used: str = "deterministic-offline-fallback"
    image_base64: str | None = None
    image_mime_type: str | None = None
    attachments: list[AttachmentMeta] = Field(default_factory=list)
    answers_json: dict[str, Any] | str | None = None
    idempotency_key: str | None = None
    draft_id: str | None = None
    draft_token: str | None = None
    async_pipeline: bool = False


class FollowUpAnswersRequest(BaseModel):
    answers_json: dict[str, Any] | str


class TicketChatRequest(BaseModel):
    message: str = ""
    language: str = "en"
    audio_base64: str | None = None
    audio_mime_type: str | None = None
    image_base64: str | None = None
    image_mime_type: str | None = None
    attachments: list[AttachmentMeta] = Field(default_factory=list)
    voice_reply: bool = False
    history: list[dict[str, Any]] = Field(default_factory=list)


class PolicyActivateRequest(BaseModel):
    pack_name: str | None = None
    invalid_override_file: str | None = None
    version_id: str | None = None
    department_csv: str | None = None
    category_csv: str | None = None
    fields_csv: str | None = None
    local_rules_csv: str | None = None


class PolicyEvaluateCasesRequest(BaseModel):
    version_pack: str | None = None
    limit: int = Field(default=25, ge=1, le=500)
    demo_date: str = "2026-12-29"


class TaskSpecInput(BaseModel):
    key: str | None = None
    title: str = Field(..., min_length=2)
    owner_department_id: str
    owner_assignee: str | None = None
    depends_on_key: str | None = None
    depends_on_task_id: str | None = None
    deadline_hours: float = 48.0
    notes: str | None = None


class CreateTasksRequest(BaseModel):
    preset: str | None = None
    tasks: list[TaskSpecInput] = Field(default_factory=list)
    officer_name: str = "District Duty Officer"


class UpdateTaskStatusRequest(BaseModel):
    status: str
    notes: str | None = None
    officer_name: str = "District Duty Officer"


class TransferTaskRequest(BaseModel):
    to_department_id: str
    reason: str = Field(..., min_length=2)
    progress_made: bool = False
    officer_name: str = "Department Officer"


class SubmitRepairRequest(BaseModel):
    after_image_base64: str | None = None
    after_mime_type: str | None = None
    before_image_base64: str | None = None
    before_mime_type: str | None = None
    officer_note: str = ""
    officer_name: str = "Field Officer"
    human_verified_override: bool = False


class DraftSaveRequest(BaseModel):
    draft_id: str | None = None
    user_email: str | None = None
    messages: list[dict[str, Any]] = Field(default_factory=list)
    draft: dict[str, Any] = Field(default_factory=dict)
    answers: dict[str, Any] = Field(default_factory=dict)
    attachments_meta: list[dict[str, Any]] = Field(default_factory=list)


class ClockControlRequest(BaseModel):
    action: str = Field(..., description="advance | set | reset")
    hours: float | None = None
    iso_or_date: str | None = None


class HotspotApproveRequest(BaseModel):
    taluka: str
    locality: str | None = None
    domain_label: str | None = None
    cited_case_ids: list[str] = Field(default_factory=list)
    notes: str = "Preventive field inspection approved by officer."
    officer_name: str = "Senior District Officer"


class SignupOtpRequest(BaseModel):
    name: str = Field(..., min_length=2)
    email: str = Field(..., min_length=4)
    contact: str | None = None
    password: str = Field(..., min_length=4)
    role: str = Field(default="citizen")
    taluka: str | None = None


class SignupRequest(BaseModel):
    name: str = Field(..., min_length=2)
    email: str = Field(..., min_length=4)
    contact: str | None = None
    password: str = Field(..., min_length=4)
    role: str = Field(default="citizen")
    taluka: str | None = None
    otp_code: str | None = None


class LoginRequest(BaseModel):
    email: str = Field(..., min_length=4)
    password: str = Field(..., min_length=4)
    expected_role: str | None = None


class ForgotPasswordRequest(BaseModel):
    email: str = Field(..., min_length=4)
    expected_role: str | None = None


class ResetPasswordRequest(BaseModel):
    email: str | None = None
    code: str | None = None
    reset_token: str | None = None
    new_password: str = Field(..., min_length=4)
    expected_role: str | None = None


class DemoAuthRequest(BaseModel):
    role: str = Field(default="citizen")
    department_id: str | None = None


class DisputeRequest(BaseModel):
    reason: str = Field(..., min_length=3)
    citizen_feedback: str | None = None


class ConfirmResolutionRequest(BaseModel):
    citizen_feedback: str | None = None


class ClusterConfirmRequest(BaseModel):
    officer_name: str = "District Duty Officer"
    notes: str = "Human officer confirmed suggested incident cluster."


class OfficerActionRequest(BaseModel):
    status: str = Field(..., min_length=2)
    resolution_text: str | None = None
    officer_name: str = "Duty Officer (Demo)"
    notes: str = "Reviewed by human officer."
    human_verified_override: bool = False


class ReassignRequest(BaseModel):
    department_id: str | None = None
    assignee: str | None = None
    officer_name: str = "District Duty Officer"
    notes: str = "Reassigned via Officer Command Centre."


class UpdateSlaDaysRequest(BaseModel):
    sla_days: int = Field(..., ge=1, le=90)
    reason: str = ""
    officer_name: str = "Department Duty Officer"


class WorkOrderRequest(BaseModel):
    ticket_id: str = Field(..., min_length=3)
    department_id: str | None = None
    title: str | None = None
    instructions: str = Field(..., min_length=3)
    priority: str = Field(default="HIGH")
    officer_name: str = "District Duty Officer"


def _mask_email(email: str) -> str:
    val = (email or "").strip()
    if "@" not in val or val.endswith(".invalid"):
        return val
    local, domain = val.split("@", 1)
    if len(local) <= 2:
        masked_local = "*" * len(local)
    else:
        masked_local = local[:2] + ("*" * min(6, len(local) - 2))
    return f"{masked_local}@{domain}"


def _mask_phone(phone: str) -> str:
    val = (phone or "").strip()
    digits = re.sub(r"\D", "", val)
    if len(digits) < 6:
        return val
    return f"{'*' * max(4, len(digits) - 4)}{digits[-4:]}"


def _mask_pii_in_text(text: str | None) -> str | None:
    if not text:
        return text
    masked = re.sub(
        r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}",
        lambda m: _mask_email(m.group(0)),
        text,
    )
    masked = re.sub(
        r"(?<!\d)(?:\+?\d[\d\-\s]{7,}\d)(?!\d)",
        lambda m: _mask_phone(m.group(0)),
        masked,
    )
    return masked


def _sanitize_trace_value(value: Any) -> Any:
    """Recursively redact citizen emails and phone numbers from trace/webhook outputs."""
    if isinstance(value, str):
        if "@" in value and not value.endswith(".invalid"):
            return _mask_pii_in_text(value)
        return _mask_pii_in_text(value)
    if isinstance(value, list):
        return [_sanitize_trace_value(v) for v in value]
    if isinstance(value, dict):
        cleaned: dict[str, Any] = {}
        for k, v in value.items():
            if k in {"citizen_name", "citizen_contact"} and isinstance(v, str):
                cleaned[k] = "[REDACTED - PERSONAL DATA]"
            else:
                cleaned[k] = _sanitize_trace_value(v)
        return cleaned
    return value


_TERMINAL_NO_ALERT_STATUSES = {
    "resolved",
    "closed",
    "not approved",
    "rejected",
    "declined",
    "auto_resolved",
}


def _is_terminal_no_alert_status(status: str | None) -> bool:
    """Return True for finished or declined statuses that must never display active SLA alerts."""
    return str(status or "").strip().lower() in _TERMINAL_NO_ALERT_STATUSES


def _derive_approval_state(g: Grievance) -> tuple[str, str]:
    """Compute clear human/policy approval state for Main Officer & department queues."""
    st = str(g.status or "").strip().lower()
    if st in {"not approved", "rejected", "declined"}:
        return "NOT_APPROVED", "Not Approved"
    if st in {"human review required", "disputed_reopened"} or bool(g.human_intervention_required):
        return "PENDING_APPROVAL", "Pending Approval"
    if st in {"approved", "resolved", "closed", "auto_resolved"}:
        return "APPROVED", "Approved"
    if bool(g.review_required):
        return "PENDING_APPROVAL", "Pending Approval"
    return "APPROVED", "Approved (In Progress)"


def _serialize_grievance(
    g: Grievance,
    cat_map: dict[str, CategoryMaster],
    dept_map: dict[str, Department],
    cluster_map: dict[str, IncidentCluster],
    *,
    include_pii: bool = False,
    is_owner: bool = False,
) -> dict[str, Any]:
    cat = cat_map.get(g.category_id or "")
    dept = dept_map.get(g.department_id or "")
    cluster = cluster_map.get(g.incident_id or "")

    identity_hiding = bool(cat.identity_hiding) if cat else False
    sensitive = bool(cat.sensitive) if cat else False
    broad_taluka = g.taluka or "Nanded"

    if identity_hiding:
        safe_name = REDACTED_VALUE
        safe_contact = REDACTED_VALUE
        safe_location = f"[REDACTED - BROAD TALUKA ONLY: {broad_taluka}]"
        safe_raw_input = REDACTED_VALUE
    elif not include_pii:
        safe_name = "Citizen (Protected)"
        safe_contact = "[REDACTED - PUBLIC VIEW]"
        safe_location = f"{broad_taluka} Taluka (Broad Location)"
        safe_raw_input = _mask_pii_in_text(g.raw_input)
    else:
        safe_name = g.citizen_name
        safe_contact = g.citizen_contact
        safe_location = g.location
        safe_raw_input = g.raw_input

    try:
        precedents = json.loads(g.retrieved_precedents) if g.retrieved_precedents else []
    except json.JSONDecodeError:
        precedents = []

    try:
        fallback_precedents = json.loads(g.fallback_precedents_json) if g.fallback_precedents_json else []
    except json.JSONDecodeError:
        fallback_precedents = []

    try:
        from app.agents.memory_rag import mask_sensitive_precedent

        precedents = [mask_sensitive_precedent(p) for p in precedents if isinstance(p, dict)]
        fallback_precedents = [mask_sensitive_precedent(p) for p in fallback_precedents if isinstance(p, dict)]
    except Exception:
        pass

    try:
        attachments = json.loads(g.attachments_json) if g.attachments_json else []
    except json.JSONDecodeError:
        attachments = []

    def _safe_load_json(raw: str | None, default: Any):
        if not raw:
            return default
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            return default

    return {
        "ticket_id": g.ticket_id,
        "incident_id": g.incident_id,
        "incident_ticket_count": cluster.ticket_count if cluster else 1,
        "holistic_priority_score": cluster.holistic_priority_score if cluster else None,
        "citizen_name": safe_name,
        "citizen_contact": safe_contact,
        "raw_input": safe_raw_input,
        "language": g.language,
        "description": g.description,
        "location": safe_location,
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
        "approval_status": _derive_approval_state(g)[0],
        "approval_label": _derive_approval_state(g)[1],
        "sensitive": sensitive,
        "identity_hiding": identity_hiding,
        "sla_days": g.sla_days_override if g.sla_days_override is not None else (cat.sla_days if cat else None),
        "sla_days_override": g.sla_days_override,
        "policy_version": g.policy_version or "V1",
        "answers": _safe_load_json(g.answers_json, {}),
        "missing_fields": _safe_load_json(g.missing_fields_json, []),
        "evidence_mode": g.evidence_mode or (cat.evidence_mode if cat else None),
        "escalation_hours": g.escalation_hours or (cat.escalation_hours if cat else "24|12"),
        "review_required": bool(g.review_required),
        "escalation_level": int(g.escalation_level or 1),
        "escalation_owner": g.escalation_owner or g.assignee,
        "level_deadline_at": g.level_deadline_at or g.sla_deadline,
        "human_intervention_required": bool(g.human_intervention_required),
        "processed_triggers": _safe_load_json(g.processed_triggers_json, []),
        "repair_verification": _safe_load_json(g.repair_verification_json, None),
        "security_flags": _safe_load_json(g.security_flags_json, []),
        "idempotency_key": g.idempotency_key,
        "citizen_reminder_sent_at": g.citizen_reminder_sent_at.isoformat() if g.citizen_reminder_sent_at else None,
        "policy_gate_reason": g.policy_gate_reason,
        "evidence_rationale": g.evidence_rationale,
        "retrieved_precedents": precedents,
        "fallback_precedents": fallback_precedents,
        "sla_deadline": g.sla_deadline,
        "predicted_breach_risk": g.predicted_breach_risk,
        "escalation_alert_sent": False if _is_terminal_no_alert_status(g.status) else g.escalation_alert_sent,
        "resolution_text": g.resolution_text,
        "attachments": attachments,
        "is_owner": is_owner,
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


MAIN_OFFICER_EMAIL = "tsgomkar19@gmail.com"
DEMO_OFFICER_PASSWORD = "demo1234"


def _is_main_officer_email(email: str | None) -> bool:
    return (email or "").strip().lower() == MAIN_OFFICER_EMAIL


def _department_officer_presets(db: Session, *, include_inactive: bool = False) -> list[dict[str, Any]]:
    """Build department officer demo logins from department_directory (contact_email_demo)."""
    presets: list[dict[str, Any]] = [
        {
            "email": "demo-officer@saahayak.local",
            "name": "District Grievance Coordinator",
            "department_id": None,
            "department_label": "All Departments (District Oversight)",
            "taluka": "Nanded",
        }
    ]
    q = db.query(Department).order_by(Department.department_id)
    if not include_inactive:
        q = q.filter(or_(Department.active_in_version.is_(True), Department.active_in_version.is_(None)))
    seen_emails: set[str] = {presets[0]["email"]}
    for d in q.all():
        did = str(d.department_id or "").strip()
        if not did:
            continue
        raw_email = (d.contact_email_demo or f"demo-{did.lower()}@example.invalid").strip().lower()
        if raw_email in seen_emails:
            raw_email = f"demo-{did.lower()}@example.invalid"
        seen_emails.add(raw_email)
        dept_label = str(d.department_name or did).strip()
        base_name = dept_label[:-len(" Department")].strip() if dept_label.endswith(" Department") else dept_label
        presets.append(
            {
                "email": raw_email,
                "name": f"{base_name} Officer",
                "department_id": did,
                "department_label": dept_label,
                "taluka": "Nanded",
            }
        )
    return presets


def _ensure_demo_officers(db: Session, *, verify_passwords: bool = False) -> None:
    """Seed idempotent pre-provisioned officer logins from all departments in department_directory."""
    presets = _department_officer_presets(db, include_inactive=True)
    officer_rows = db.query(User).filter(User.role == "officer").all()
    by_email = {str(u.email or "").strip().lower(): u for u in officer_rows}
    pw_hash_cache: str | None = None

    def get_pw_hash() -> str:
        nonlocal pw_hash_cache
        if pw_hash_cache is None:
            pw_hash_cache = _hash_password(DEMO_OFFICER_PASSWORD)
        return pw_hash_cache

    changed = False
    for preset in presets:
        dept_id = preset["department_id"]
        email = preset["email"]
        user = by_email.get(email)
        if user is None:
            user = db.query(User).filter(User.email == email).first()
            if user is not None:
                by_email[email] = user
        if user is None and dept_id:
            legacy = next(
                (
                    u
                    for u in officer_rows
                    if u.department_id == dept_id
                    and str(u.email or "").endswith("@saahayak.local")
                    and u.email != "demo-officer@saahayak.local"
                    and not _is_main_officer_email(u.email)
                ),
                None,
            )
            if legacy is not None:
                legacy.email = email
                legacy.name = preset["name"]
                legacy.contact = email
                legacy.password_hash = get_pw_hash()
                by_email[email] = legacy
                user = legacy
                changed = True
        if user is None:
            new_user = User(
                name=preset["name"],
                email=email,
                contact=email if dept_id else "demo-grievance@example.invalid",
                password_hash=get_pw_hash(),
                role="officer",
                department_id=dept_id,
                taluka=preset["taluka"],
            )
            db.add(new_user)
            by_email[email] = new_user
            changed = True
        elif user.role == "officer":
            if user.department_id != dept_id:
                user.department_id = dept_id
                changed = True
            if user.name != preset["name"] and not _is_main_officer_email(email):
                user.name = preset["name"]
                changed = True
            if (
                verify_passwords
                and not _is_main_officer_email(email)
                and not _verify_password(DEMO_OFFICER_PASSWORD, user.password_hash)
            ):
                user.password_hash = get_pw_hash()
                changed = True

    main_user = by_email.get(MAIN_OFFICER_EMAIL) or db.query(User).filter(User.email == MAIN_OFFICER_EMAIL).first()
    if main_user is not None and (main_user.role != "officer" or main_user.department_id is not None):
        main_user.role = "officer"
        main_user.department_id = None
        changed = True
    if changed:
        db.commit()


def _serialize_user(user: User, db: Session | None = None) -> dict[str, Any]:
    is_main = user.role == "officer" and _is_main_officer_email(user.email)
    dept_id = None if is_main else getattr(user, "department_id", None)
    dept_name = "All Departments (Main Officer)" if is_main else None
    if dept_id and db is not None:
        d = db.query(Department).filter(Department.department_id == dept_id).first()
        dept_name = d.department_name if d else dept_id
    return {
        "id": user.id,
        "name": user.name,
        "email": user.email,
        "contact": user.contact,
        "role": user.role,
        "department_id": dept_id,
        "department_name": dept_name,
        "is_main_officer": is_main,
        "taluka": user.taluka,
    }


def _get_officer_dept_scope(claims: dict[str, Any] | None) -> str | None:
    """Return assigned department_id if claims represent a department-scoped officer; None means District/Main Oversight."""
    if not claims or claims.get("role") != "officer":
        return None
    if _is_main_officer_email(claims.get("email")):
        return None
    dept_id = str(claims.get("department_id") or "").strip()
    if not dept_id or dept_id.upper() in {"ALL", "NONE"}:
        return None
    return dept_id


def _get_dept_visible_ticket_ids(db: Session, dept_id: str) -> set[str]:
    direct = {
        r[0]
        for r in db.query(Grievance.ticket_id).filter(Grievance.department_id == dept_id).all()
    }
    via_tasks = {
        r[0]
        for r in db.query(GrievanceTask.ticket_id)
        .filter(GrievanceTask.owner_department_id == dept_id)
        .all()
    }
    return direct | via_tasks


def _require_ticket_dept_scope(
    claims: dict[str, Any] | None, db: Session, grievance: Grievance
) -> str | None:
    """Ensure a department-scoped officer only acts on grievances involving their department."""
    officer_dept = _get_officer_dept_scope(claims)
    if not officer_dept:
        return None
    if grievance.department_id == officer_dept:
        return officer_dept
    has_task = (
        db.query(GrievanceTask.task_id)
        .filter(
            GrievanceTask.ticket_id == grievance.ticket_id,
            GrievanceTask.owner_department_id == officer_dept,
        )
        .first()
    )
    if not has_task:
        raise HTTPException(
            status_code=403,
            detail=(
                f"Access denied: ticket {grievance.ticket_id} is routed to {grievance.department_id} "
                f"with no task assigned to your department ({officer_dept})."
            ),
        )
    return officer_dept


def _auto_link_multi_department_tasks(db: Session, ticket: Grievance) -> list[GrievanceTask]:
    """Delegate compound multi-department task generation to policy-aware graph coordinator."""
    from app.graph import maybe_link_multi_department_tasks

    return maybe_link_multi_department_tasks(
        db,
        ticket,
        actor="MULTI_DEPT_ROUTER",
        audit_actor=AI_SYSTEM_ACTOR,
    )


def _get_auth_claims(
    authorization: str | None = Header(default=None),
    db: Session = Depends(get_db),
) -> dict[str, Any] | None:
    if not authorization:
        return None
    return verify_auth_token(authorization, db=db)


def _require_officer_claims(
    claims: dict[str, Any] | None,
    db: Session,
    *,
    action_label: str,
    ticket_id: str | None = None,
) -> dict[str, Any]:
    """Enforce verified officer bearer token; block unauthorized or injected role escalation."""
    if not claims or claims.get("role") != "officer":
        db.add(
            AuditLog(
                ticket_id=ticket_id,
                actor=AI_SYSTEM_ACTOR,
                model="rbac-token-verifier",
                confidence=1.0,
                timestamp=get_effective_now(db),
                reasoning=(
                    f"Blocked unauthorized '{action_label}' attempt by "
                    f"{claims.get('role') if claims else 'unauthenticated'} caller."
                ),
                action_type="UNAUTHORIZED_ACTION_BLOCKED",
            )
        )
        db.commit()
        raise HTTPException(
            status_code=403,
            detail="Officer authorization required. Citizen accounts or prompt text cannot perform officer actions.",
        )
    return claims


def _validate_signup_preconditions(db: Session, role: str, email: str) -> str:
    """Enforce citizen-only self-registration and reject duplicate/synthetic emails."""
    requested_role = str(role or "citizen").strip().lower()
    if requested_role == "officer":
        raise HTTPException(
            status_code=403,
            detail="Officer accounts cannot be self-registered. Please sign in with department credentials.",
        )
    clean_email = email.strip().lower()
    if "@" not in clean_email or "." not in clean_email.split("@")[-1]:
        raise HTTPException(status_code=400, detail="Please enter a valid email address.")
    existing = db.query(User).filter(User.email == clean_email).first()
    if existing:
        raise HTTPException(status_code=409, detail="An account with this email already exists.")
    return clean_email


def _verify_signup_otp_or_raise(db: Session, email: str, otp_code: str | None) -> SignupOtpCode:
    """Validate a 6-digit Sign-Up OTP against expiry and retry limits."""
    clean_code = (otp_code or "").strip()
    if len(clean_code) < 4:
        raise HTTPException(
            status_code=400,
            detail="Please enter the 6-digit OTP verification code sent to your email.",
        )
    otp_row = (
        db.query(SignupOtpCode)
        .filter(
            SignupOtpCode.email == email,
            SignupOtpCode.used.is_(False),
        )
        .order_by(SignupOtpCode.id.desc())
        .first()
    )
    if otp_row is None or bool(otp_row.used):
        raise HTTPException(
            status_code=400,
            detail="Sign-up OTP code is invalid, expired, or has already been used. Please request a new code.",
        )
    now_utc = datetime.now(timezone.utc)
    exp_utc = (
        otp_row.expires_at.replace(tzinfo=timezone.utc)
        if otp_row.expires_at and otp_row.expires_at.tzinfo is None
        else otp_row.expires_at
    )
    if exp_utc is None or now_utc > exp_utc or int(otp_row.attempts or 0) >= 5:
        otp_row.used = True
        db.commit()
        raise HTTPException(
            status_code=400,
            detail="Sign-up OTP code expired. Please request a new verification code.",
        )
    if not _verify_password(clean_code, otp_row.code_hash):
        otp_row.attempts = int(otp_row.attempts or 0) + 1
        if otp_row.attempts >= 5:
            otp_row.used = True
        db.commit()
        raise HTTPException(status_code=400, detail="Invalid Sign-Up OTP verification code.")
    return otp_row


@app.post("/api/auth/signup/request-otp")
def request_signup_otp(
    payload: SignupOtpRequest,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Send a 6-digit OTP verification code via email (and backup SMS) before Citizen Sign Up."""
    email = _validate_signup_preconditions(db, payload.role, payload.email)
    code = f"{secrets.randbelow(1_000_000):06d}"
    now_utc = datetime.now(timezone.utc)

    db.query(SignupOtpCode).filter(
        SignupOtpCode.email == email,
        SignupOtpCode.used.is_(False),
    ).update({"used": True})

    otp_entry = SignupOtpCode(
        email=email,
        code_hash=_hash_password(code),
        attempts=0,
        used=False,
        expires_at=now_utc + timedelta(minutes=15),
        created_at=now_utc,
    )
    db.add(otp_entry)
    db.commit()
    db.refresh(otp_entry)

    mail_res = send_signup_otp_email(
        to_email=email,
        recipient_name=payload.name.strip() or "Citizen",
        code=code,
        expires_minutes=15,
    )
    smtp_configured = bool(
        (os.getenv("SMTP_HOST") or "").strip()
        and (os.getenv("SMTP_USER") or "").strip()
        and (os.getenv("SMTP_PASS") or "").strip()
    )
    if smtp_configured and not mail_res.get("ok"):
        otp_entry.used = True
        db.commit()
        raise HTTPException(
            status_code=502,
            detail=f"Failed to send verification email ({mail_res.get('error') or 'SMTP delivery failed'}). Please retry.",
        )

    sms_res = send_signup_otp_sms(
        to_contact=payload.contact,
        code=code,
        expires_minutes=15,
    )
    email_sent = bool(mail_res.get("ok") and not mail_res.get("simulated"))
    sms_sent = bool(sms_res.get("ok") and not sms_res.get("simulated"))

    if email_sent and sms_sent:
        msg = f"6-digit Sign-Up OTP sent to {email} and your mobile number via SMS."
    elif email_sent:
        msg = f"6-digit Sign-Up OTP sent to {email}. Check Spam/Promotions if not in Primary inbox."
    else:
        msg = f"6-digit Sign-Up verification OTP issued for {email}."

    resp: dict[str, Any] = {
        "ok": True,
        "email": email,
        "message": msg,
        "expires_in_minutes": 15,
        "email_sent": email_sent,
        "sms_sent": sms_sent,
    }
    if mail_res.get("simulated") and not smtp_configured:
        resp["simulated"] = True
        resp["preview_code"] = code
    return resp


@app.post("/api/auth/signup/verify")
@app.post("/api/auth/signup")
def signup_user(payload: SignupRequest, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Verify Sign-Up 6-digit OTP and create the verified Citizen account."""
    email = _validate_signup_preconditions(db, payload.role, payload.email)
    otp_row = _verify_signup_otp_or_raise(db, email, payload.otp_code)

    user = User(
        name=payload.name.strip(),
        email=email,
        contact=(payload.contact or "").strip() or None,
        password_hash=_hash_password(payload.password),
        role="citizen",
        taluka=(payload.taluka or "").strip() or None,
    )
    otp_row.used = True
    db.add(user)
    db.commit()
    db.refresh(user)
    return {"user": _serialize_user(user, db), "token": create_auth_token(user, db=db)}


@app.post("/api/auth/login")
def login_user(payload: LoginRequest, db: Session = Depends(get_db)) -> dict[str, Any]:
    email = payload.email.strip().lower()
    user = db.query(User).filter(User.email == email).first()
    if user is None and (email.endswith("@example.invalid") or email == "demo-officer@saahayak.local"):
        _ensure_demo_officers(db)
        user = db.query(User).filter(User.email == email).first()
    if user is None or not _verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Invalid email or password.")
    if _is_main_officer_email(user.email) and (user.role != "officer" or user.department_id is not None):
        user.role = "officer"
        user.department_id = None
        db.commit()
        db.refresh(user)
    if payload.expected_role in {"citizen", "officer"} and user.role != payload.expected_role:
        target_portal = "Officer Command Portal" if user.role == "officer" else "Citizen Portal"
        raise HTTPException(
            status_code=403,
            detail=f"This account is registered as '{user.role}'. Please sign in through the {target_portal}.",
        )
    return {"user": _serialize_user(user, db), "token": create_auth_token(user, db=db)}


def _resolve_frontend_base_url(request: Request) -> str:
    configured = (os.getenv("FRONTEND_URL") or "").strip()
    if configured:
        return configured.rstrip("/")
    origin = (request.headers.get("origin") or "").strip()
    if origin.startswith("http://") or origin.startswith("https://"):
        return origin.rstrip("/")
    referer = (request.headers.get("referer") or "").strip()
    if referer.startswith("http://") or referer.startswith("https://"):
        parts = urllib.parse.urlsplit(referer)
        if parts.scheme and parts.netloc:
            return f"{parts.scheme}://{parts.netloc}"
    return "http://localhost:5173"


@app.post("/api/auth/forgot-password")
def forgot_password(
    payload: ForgotPasswordRequest,
    request: Request,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Issue a 6-digit password reset OTP + email verification link to the registered user."""
    email = payload.email.strip().lower()
    expected_role = str(payload.expected_role or "").strip().lower()

    if email.endswith(".invalid") or email == "demo-officer@saahayak.local":
        raise HTTPException(
            status_code=400,
            detail="Synthetic demo department accounts (@example.invalid) do not receive email codes — use password 'demo1234' or the 1-click officer list.",
        )

    generic_resp: dict[str, Any] = {
        "ok": True,
        "message": f"If an account exists for {email}, a verification email with a Reset Password link and 6-digit OTP code has been sent.",
        "expires_in_minutes": 15,
    }

    user = db.query(User).filter(User.email == email).first()
    if user is None:
        raise HTTPException(
            status_code=404,
            detail=f"No registered account found for {email}. Please check the email spelling or Sign Up first.",
        )
    if expected_role in {"citizen", "officer"} and user.role != expected_role:
        portal_name = "Officer Command Console" if user.role == "officer" else "Citizen Portal"
        raise HTTPException(
            status_code=400,
            detail=(
                f"{email} is registered as a {user.role.title()} account. "
                f"Please switch to the {portal_name} and use Forgot Password there."
            ),
        )

    code = f"{secrets.randbelow(1_000_000):06d}"
    now_utc = datetime.now(timezone.utc)

    # Invalidate prior active reset codes for this user
    db.query(PasswordResetCode).filter(
        PasswordResetCode.user_id == user.id,
        PasswordResetCode.used.is_(False),
    ).update({"used": True})

    reset_entry = PasswordResetCode(
        user_id=user.id,
        email=email,
        role=user.role,
        code_hash=_hash_password(code),
        attempts=0,
        used=False,
        expires_at=now_utc + timedelta(minutes=15),
        created_at=now_utc,
    )
    db.add(reset_entry)
    db.commit()
    db.refresh(reset_entry)

    reset_token = create_password_reset_token(
        reset_id=reset_entry.id,
        user=user,
        code=code,
        db=db,
        ttl_seconds=900,
    )
    frontend_base = _resolve_frontend_base_url(request)
    portal_path = "/officer" if user.role == "officer" else "/citizen"
    reset_url = f"{frontend_base}{portal_path}?reset_token={urllib.parse.quote(reset_token)}"

    mail_res = send_password_reset_email(
        to_email=email,
        recipient_name=user.name or "User",
        code=code,
        role=user.role,
        expires_minutes=15,
        reset_url=reset_url,
    )
    smtp_configured = bool(
        (os.getenv("SMTP_HOST") or "").strip()
        and (os.getenv("SMTP_USER") or "").strip()
        and (os.getenv("SMTP_PASS") or "").strip()
    )
    if smtp_configured and not mail_res.get("ok"):
        reset_entry.used = True
        db.commit()
        raise HTTPException(
            status_code=502,
            detail=f"Failed to send reset email ({mail_res.get('error') or 'SMTP delivery failed'}). Please retry.",
        )

    sms_res = send_password_reset_sms(
        to_contact=user.contact,
        code=code,
        expires_minutes=15,
    )
    email_sent = bool(mail_res.get("ok") and not mail_res.get("simulated"))
    sms_sent = bool(sms_res.get("ok") and not sms_res.get("simulated"))

    if email_sent and sms_sent:
        msg = f"Reset password link and 6-digit OTP sent to your email ({email}) and registered mobile via SMS."
    elif email_sent:
        msg = f"Reset password link and 6-digit OTP sent to {email}. Check Spam/Promotions if not in Primary inbox."
    else:
        msg = generic_resp["message"]

    generic_resp["message"] = msg
    generic_resp["email_sent"] = email_sent
    generic_resp["sms_sent"] = sms_sent
    if mail_res.get("simulated") and not smtp_configured and user.role == "citizen":
        generic_resp["simulated"] = True
        generic_resp["preview_code"] = code
        generic_resp["preview_reset_token"] = reset_token
    return generic_resp


def _validate_reset_row_usable(db: Session, reset_row: PasswordResetCode | None) -> PasswordResetCode:
    if reset_row is None or bool(reset_row.used):
        raise HTTPException(
            status_code=400,
            detail="Verification link or OTP code is invalid, expired, or has already been used.",
        )
    now_utc = datetime.now(timezone.utc)
    exp_utc = (
        reset_row.expires_at.replace(tzinfo=timezone.utc)
        if reset_row.expires_at and reset_row.expires_at.tzinfo is None
        else reset_row.expires_at
    )
    if exp_utc is None or now_utc > exp_utc or int(reset_row.attempts or 0) >= 5:
        reset_row.used = True
        db.commit()
        raise HTTPException(
            status_code=400,
            detail="Verification code or reset link expired. Please request a new one.",
        )
    return reset_row


@app.get("/api/auth/reset-token/verify")
def verify_reset_token_endpoint(
    token: str = Query(..., min_length=10),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Validate an email password-reset link token before showing the New Password form."""
    claims = verify_password_reset_token(token, db=db)
    if not claims:
        raise HTTPException(
            status_code=400,
            detail="Password reset link is invalid or expired. Please request a new reset email.",
        )
    rid = claims.get("rid")
    uid = claims.get("uid")
    reset_row = (
        db.query(PasswordResetCode)
        .filter(
            PasswordResetCode.id == rid,
            PasswordResetCode.user_id == uid,
        )
        .first()
    )
    _validate_reset_row_usable(db, reset_row)
    user = db.query(User).filter(User.id == uid).first()
    if user is None:
        raise HTTPException(status_code=400, detail="Account not found for reset link.")
    return {
        "valid": True,
        "email": user.email,
        "role": user.role,
    }


@app.post("/api/auth/reset-password")
def reset_password(
    payload: ResetPasswordRequest,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Verify either an email reset link token OR 6-digit OTP code and update the password."""
    clean_token = (payload.reset_token or "").strip()
    if clean_token:
        claims = verify_password_reset_token(clean_token, db=db)
        if not claims:
            raise HTTPException(
                status_code=400,
                detail="Password reset link is invalid or expired. Please request a new one.",
            )
        rid = claims.get("rid")
        uid = claims.get("uid")
        token_code = str(claims.get("code") or "")
        user = db.query(User).filter(User.id == uid).first()
        if user is None:
            raise HTTPException(status_code=400, detail="Invalid or expired reset link.")
        reset_row = _validate_reset_row_usable(
            db,
            db.query(PasswordResetCode)
            .filter(
                PasswordResetCode.id == rid,
                PasswordResetCode.user_id == user.id,
            )
            .first(),
        )
        if not _verify_password(token_code, reset_row.code_hash):
            raise HTTPException(status_code=400, detail="Invalid or expired reset link.")
    else:
        email = (payload.email or "").strip().lower()
        clean_code = (payload.code or "").strip()
        expected_role = str(payload.expected_role or "").strip().lower()

        if not email or len(clean_code) < 4:
            raise HTTPException(status_code=400, detail="Provide your email and 6-digit verification code.")
        if email.endswith(".invalid") or email == "demo-officer@saahayak.local":
            raise HTTPException(
                status_code=400,
                detail="Synthetic demo department accounts cannot be reset via OTP.",
            )

        user = db.query(User).filter(User.email == email).first()
        if user is None or (expected_role in {"citizen", "officer"} and user.role != expected_role):
            raise HTTPException(status_code=400, detail="Invalid or expired verification code.")

        reset_row = _validate_reset_row_usable(
            db,
            db.query(PasswordResetCode)
            .filter(
                PasswordResetCode.user_id == user.id,
                PasswordResetCode.used.is_(False),
            )
            .order_by(PasswordResetCode.id.desc())
            .first(),
        )
        if not _verify_password(clean_code, reset_row.code_hash):
            reset_row.attempts = int(reset_row.attempts or 0) + 1
            if reset_row.attempts >= 5:
                reset_row.used = True
            db.commit()
            raise HTTPException(status_code=400, detail="Invalid or expired verification code.")

    user.password_hash = _hash_password(payload.new_password)
    reset_row.used = True
    db.commit()
    return {
        "ok": True,
        "email": user.email,
        "role": user.role,
        "message": "Password updated successfully. You can now sign in with your new password.",
    }


@app.get("/api/auth/demo-officers")
def list_demo_officers(db: Session = Depends(get_db)) -> dict[str, Any]:
    """List pre-provisioned department officer demo logins from department_directory plus ticket counts."""
    _ensure_demo_officers(db)
    presets = _department_officer_presets(db, include_inactive=False)
    all_tickets = db.query(Grievance).all()
    all_tasks = db.query(GrievanceTask).all()

    task_depts_by_ticket: dict[str, set[str]] = {}
    for tk in all_tasks:
        task_depts_by_ticket.setdefault(tk.ticket_id, set()).add(tk.owner_department_id)

    officers: list[dict[str, Any]] = []
    for preset in presets:
        did = preset["department_id"]
        direct_cnt = 0
        multi_cnt = 0
        for g in all_tickets:
            t_depts = task_depts_by_ticket.get(g.ticket_id, set())
            involved = ({g.department_id} if g.department_id else set()) | t_depts
            is_multi = len(involved) > 1
            if did is None:
                direct_cnt += 1
                if is_multi:
                    multi_cnt += 1
            else:
                if g.department_id == did:
                    direct_cnt += 1
                if did in involved and is_multi:
                    multi_cnt += 1
        visible_total = (
            len(all_tickets)
            if did is None
            else sum(
                1
                for g in all_tickets
                if g.department_id == did or did in task_depts_by_ticket.get(g.ticket_id, set())
            )
        )
        officers.append(
            {
                "email": preset["email"],
                "name": preset["name"],
                "department_id": did,
                "department_name": preset["department_label"],
                "direct_count": direct_cnt,
                "multi_dept_count": multi_cnt,
                "total_visible_count": visible_total,
                "demo_password": DEMO_OFFICER_PASSWORD,
            }
        )
    return {"count": len(officers), "officers": officers}


@app.post("/api/auth/demo")
def demo_login(payload: DemoAuthRequest, db: Session = Depends(get_db)) -> dict[str, Any]:
    role = payload.role if payload.role in {"citizen", "officer"} else "citizen"
    dept_req = str(payload.department_id or "").strip().upper()
    if dept_req in {"", "ALL", "NONE"}:
        dept_req = ""

    if role == "officer":
        _ensure_demo_officers(db)

    if role == "officer" and dept_req:
        presets = _department_officer_presets(db, include_inactive=True)
        preset = next((x for x in presets if x["department_id"] == dept_req), None)
        if preset is None:
            raise HTTPException(status_code=404, detail=f"Department '{dept_req}' not found.")
        email = preset["email"]
        user = db.query(User).filter(User.email == email).first()
        if user is None:
            user = User(
                name=preset["name"],
                email=email,
                contact=email,
                password_hash=_hash_password(DEMO_OFFICER_PASSWORD),
                role="officer",
                department_id=dept_req,
                taluka="Nanded",
            )
            db.add(user)
            db.commit()
            db.refresh(user)
        return {"user": _serialize_user(user, db), "token": create_auth_token(user, db=db)}

    email = f"demo-{role}@saahayak.local"
    user = db.query(User).filter(User.email == email).first()
    if user is None:
        user = User(
            name="Aarav Patil" if role == "citizen" else "District Grievance Coordinator",
            email=email,
            contact="+91-9890011223" if role == "citizen" else "demo-grievance@example.invalid",
            password_hash=_hash_password(DEMO_OFFICER_PASSWORD),
            role=role,
            department_id=None,
            taluka="Ardhapur" if role == "citizen" else "Nanded",
        )
        db.add(user)
        db.commit()
        db.refresh(user)
    return {"user": _serialize_user(user, db), "token": create_auth_token(user, db=db)}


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
    active_ver = get_active_policy_version(db)
    categories = (
        db.query(CategoryMaster)
        .filter(CategoryMaster.active_in_version == True)  # noqa: E712
        .order_by(CategoryMaster.category_id)
        .all()
    )
    if not categories:
        categories = db.query(CategoryMaster).order_by(CategoryMaster.category_id).all()
    departments = (
        db.query(Department)
        .filter(Department.active_in_version == True)  # noqa: E712
        .order_by(Department.department_id)
        .all()
    )
    if not departments:
        departments = db.query(Department).order_by(Department.department_id).all()
    fields = get_active_field_defs(db, active_ver)
    return {
        "active_policy_version": active_ver,
        "clock": get_clock_status(db),
        "talukas": TALUKA_LIST,
        "image_required_categories": sorted(IMAGE_REQUIRED_CATEGORIES.keys()),
        "image_verification_criteria": IMAGE_REQUIRED_CATEGORIES,
        "fields": fields,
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
                "required_fields": [f.strip() for f in (c.required_fields or "").split("|") if f.strip()],
                "evidence_mode": c.evidence_mode,
                "escalation_hours": c.escalation_hours or "24|12",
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


@app.post("/api/location/reverse-geocode")
def reverse_geocode_endpoint(payload: ReverseGeocodeRequest) -> dict[str, Any]:
    """Resolve browser/device GPS coordinates into street address, landmark, and taluka."""
    return reverse_geocode_device_location(
        payload.lat,
        payload.lon,
        accuracy_m=payload.accuracy_m,
    )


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
        device_location=payload.device_location.model_dump() if payload.device_location else None,
        language_hint=payload.language_hint,
    )
    draft = intake_result["draft"]
    reply_text = _default_assistant_reply(draft)
    if not draft.get("assistant_reply"):
        draft["assistant_reply"] = reply_text

    # Defer TTS generation so Confirmation Card renders immediately; frontend calls /api/intake/tts asynchronously when voice playback is enabled.
    tts: dict[str, Any] = {"audio_base64": None, "mime_type": None, "voice": None}

    draft_summary = _mask_pii_in_text(
        str(draft.get("description") or payload.raw_input or "")[:160]
    ) or "(no summary)"
    db.add(
        build_audit_log(
            ticket_id=None,
            actor=AI_SYSTEM_ACTOR,
            model=str(draft.get("model_used") or "intake-agent"),
            confidence=float(draft.get("confidence") or 0.0),
            timestamp=get_effective_now(db),
            reasoning=(
                f"Intake draft analyzed: category={draft.get('category_id')}, "
                f"taluka={draft.get('taluka')}, urgency={draft.get('urgency')}, "
                f"lang={draft.get('language')}, is_complaint={draft.get('is_complaint', True)}, "
                f"missing_details={draft.get('missing_details') or []} | {draft_summary}"
            ),
            action_type="INTAKE_DRAFT_ANALYZED",
        )
    )
    db.commit()

    return {
        "draft": draft,
        "trace_id": intake_result["trace_id"],
        "langfuse_url": intake_result["langfuse_url"],
        "requires_citizen_confirmation": bool(draft.get("is_complaint", True)),
        "reply_audio_base64": tts.get("audio_base64"),
        "reply_audio_mime_type": tts.get("mime_type"),
        "tts_voice": tts.get("voice"),
        "tts_deferred": bool(payload.voice_reply or payload.audio_base64),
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
    res = verify_grievance_image(
        db=db,
        category_id=payload.category_id,
        description=payload.description,
        image_base64=payload.image_base64,
        image_mime_type=payload.image_mime_type,
    )
    db.add(
        build_audit_log(
            ticket_id=None,
            actor=AI_SYSTEM_ACTOR,
            model=str(res.get("model_used") or "structural-validator"),
            confidence=float(res.get("confidence") or 0.0),
            timestamp=get_effective_now(db),
            reasoning=(
                f"Intake photo verification (verified={res.get('verified')}, "
                f"real={res.get('is_real_photo')}, match={res.get('matches_complaint')}): "
                f"{res.get('detected_subject')} — {res.get('reason')}"
            ),
            action_type="INTAKE_IMAGE_VERIFIED",
        )
    )
    db.commit()
    return res


def _evaluate_verified_draft(
    verified: dict[str, Any], client_conf: float, submitted_cat: str
) -> tuple[float, str | None]:
    srv_conf = min(client_conf, float(verified["confidence"]))
    srv_cat = str(verified.get("category_id") or "").strip()
    if srv_cat and submitted_cat != srv_cat:
        return (
            min(srv_conf, 0.75),
            f"citizen manually changed category on confirmation ({srv_cat} -> {submitted_cat})",
        )
    return srv_conf, None


def _resolve_verified_confidence(
    db: Session, payload: GrievanceConfirmRequest
) -> tuple[float, str | None]:
    """
    Validate server-signed draft confidence rather than trusting client-supplied values.
    Forces HUMAN_REVIEW (< 0.85) if draft token is missing, tampered, or category was edited.
    """
    client_conf = max(0.0, min(1.0, float(payload.confidence)))
    submitted_cat = (payload.category_id or "").strip()

    raw_token = (payload.draft_token or "").strip()
    if raw_token:
        verified = verify_draft_token(raw_token, db)
        if verified is None:
            return 0.0, "invalid or expired intake draft token; mandatory HUMAN_REVIEW"
        return _evaluate_verified_draft(verified, client_conf, submitted_cat)

    if payload.draft_id:
        draft_row = (
            db.query(IntakeDraftSession)
            .filter(IntakeDraftSession.draft_id == payload.draft_id.strip())
            .first()
        )
        if draft_row and draft_row.draft_json:
            try:
                saved = json.loads(draft_row.draft_json)
            except json.JSONDecodeError:
                saved = {}
            saved_token = str(saved.get("draft_token") or "").strip()
            if saved_token:
                verified = verify_draft_token(saved_token, db)
                if verified is not None:
                    return _evaluate_verified_draft(verified, client_conf, submitted_cat)
            if saved.get("confidence") is not None:
                try:
                    conf, note = _evaluate_verified_draft(
                        {"category_id": saved.get("category_id"), "confidence": saved["confidence"]},
                        client_conf,
                        submitted_cat,
                    )
                    return min(conf, 0.79), note
                except (TypeError, ValueError):
                    pass

    return min(client_conf, 0.79), None


def _evaluate_submission_image(
    *,
    db: Session,
    category_id: str,
    description: str,
    raw_input: str,
    image_base64: str | None,
    image_mime_type: str | None,
) -> tuple[dict[str, Any] | None, str | None]:
    """Run advisory vision check on submission photo or flag omitted mandatory evidence."""
    img_verification: dict[str, Any] | None = None
    image_advisory_note: str | None = None
    if image_base64:
        img_verification = verify_grievance_image(
            db=db,
            category_id=category_id,
            description=description or raw_input,
            image_base64=image_base64,
            image_mime_type=image_mime_type,
        )
        if not img_verification["verified"]:
            if img_verification.get("is_ai_generated"):
                image_advisory_note = (
                    "AI image forensics flagged synthetic/AI-generated cues (advisory only; routed to Human Review)"
                )
            elif img_verification.get("has_watermark_or_stock"):
                image_advisory_note = (
                    "Stock/watermarked image cues detected (advisory only; routed to Human Review)"
                )
            else:
                image_advisory_note = (
                    "AI image assessment flagged uncertainty/mismatch (recommendation only, never auto-rejected)"
                )
    elif category_requires_image(category_id):
        image_advisory_note = (
            "Physical evidence photo omitted (advisory recommendation only; requires field/human verification)"
        )
    return img_verification, image_advisory_note


def _attach_submission_artifacts(
    *,
    db: Session,
    ticket: Grievance,
    attachments: list[AttachmentMeta],
    img_verification: dict[str, Any] | None,
    eff_now: datetime,
    draft_id: str | None,
) -> None:
    """Attach verification logs, attachment metadata, draft completion, and multi-dept tasks."""
    attachment_records = [a.model_dump() for a in attachments]
    if img_verification is not None:
        db.add(
            build_audit_log(
                ticket_id=ticket.ticket_id,
                actor=AI_SYSTEM_ACTOR,
                model=str(img_verification.get("model_used") or "structural-validator"),
                confidence=float(img_verification.get("confidence") or 0.0),
                timestamp=eff_now,
                reasoning=(
                    f"Submission photo verification (verified={img_verification.get('verified')}, "
                    f"real={img_verification.get('is_real_photo')}, match={img_verification.get('matches_complaint')}): "
                    f"{img_verification.get('detected_subject')} — {img_verification.get('reason')}"
                ),
                action_type="INTAKE_IMAGE_VERIFIED",
            )
        )
        attachment_records.append(
            {
                "name": "photo_verification",
                "type": "image/verification",
                "size": 0,
                "note": (
                    f"{'ADVISORY MATCH' if img_verification['verified'] else 'ADVISORY FLAG (HUMAN REVIEW)'}: "
                    f"{img_verification['detected_subject']} ({img_verification['confidence']:.0%})"
                ),
            }
        )

    if attachment_records:
        ticket.attachments_json = json.dumps(attachment_records, ensure_ascii=False)

    if draft_id:
        draft_row = db.query(IntakeDraftSession).filter(IntakeDraftSession.draft_id == draft_id).first()
        if draft_row:
            draft_row.status = "SUBMITTED"
            draft_row.updated_at = eff_now

    _auto_link_multi_department_tasks(db, ticket)


def _run_background_submission_pipeline(
    *,
    ticket_id: str,
    payload_dict: dict[str, Any],
    combined_contact: str | None,
    combined_location: str,
    effective_confidence: float,
    effective_urgency: str,
    draft_advisory_note: str | None,
) -> None:
    """Execute the full 6-agent pipeline asynchronously after instant citizen ticket creation."""
    db = SessionLocal()
    try:
        grievance = db.query(Grievance).filter(Grievance.ticket_id == ticket_id).first()
        if grievance is None:
            return

        payload = GrievanceConfirmRequest(**payload_dict)
        eff_now = get_effective_now(db)
        if payload.image_base64:
            mark_pipeline_stage(
                ticket_id,
                "image_forensics",
                status="running",
                detail="Running anti-spoofing & visual match verification...",
            )
        t_img0 = time.perf_counter()
        img_verification, image_advisory_note = _evaluate_submission_image(
            db=db,
            category_id=payload.category_id,
            description=payload.description,
            raw_input=payload.raw_input,
            image_base64=payload.image_base64,
            image_mime_type=payload.image_mime_type,
        )
        mark_pipeline_stage(
            ticket_id,
            "image_forensics",
            status="completed",
            detail=(
                f"Photo check: {img_verification.get('detected_subject') or 'complete'}"
                if img_verification
                else "No photo uploaded (advisory skipped)"
            ),
            duration_ms=(time.perf_counter() - t_img0) * 1000.0,
        )
        result = run_grievance_pipeline(
            db=db,
            ticket_id=ticket_id,
            citizen_name=payload.citizen_name,
            citizen_contact=combined_contact,
            raw_input=payload.raw_input,
            language=payload.language,
            description=payload.description,
            location=combined_location,
            taluka=payload.taluka,
            category_id=payload.category_id,
            urgency=effective_urgency,
            sentiment=payload.sentiment,
            confidence=effective_confidence,
            model_used=payload.model_used,
            citizen_email=payload.citizen_email,
            citizen_phone=payload.citizen_phone,
            image_advisory_note=image_advisory_note,
            answers_json=payload.answers_json,
            idempotency_key=(payload.idempotency_key or "").strip() or None,
            image_base64=payload.image_base64,
            draft_advisory_note=draft_advisory_note,
            existing_grievance=grievance,
            async_notifications=False,
        )
        _attach_submission_artifacts(
            db=db,
            ticket=result["ticket"],
            attachments=payload.attachments,
            img_verification=img_verification,
            eff_now=eff_now,
            draft_id=payload.draft_id,
        )
        db.commit()
    except Exception as exc:
        db.rollback()
        mark_pipeline_stage(
            ticket_id,
            "action_executor",
            status="completed",
            done=True,
            error=str(exc)[:180],
        )
        try:
            g = db.query(Grievance).filter(Grievance.ticket_id == ticket_id).first()
            if g is not None:
                g.status = "Human Review Required"
                g.review_required = True
                g.policy_gate_reason = f"Background pipeline encountered an error ({str(exc)[:180]}); routed safely to Human Review."
                db.commit()
        except Exception:
            db.rollback()
    finally:
        db.close()


@app.post("/api/grievances/confirm")
def confirm_grievance(
    payload: GrievanceConfirmRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Execute the full agent pipeline (sync for API callers or background-queued for instant citizen UX)."""
    idem_key = (payload.idempotency_key or "").strip()
    if idem_key:
        existing_ticket = db.query(Grievance).filter(Grievance.idempotency_key == idem_key).first()
        if existing_ticket is not None:
            return {
                "ticket": _serialize_single_grievance(db, existing_ticket, include_pii=True),
                "replayed": True,
                "idempotency_key": idem_key,
                "message": f"Offline retry matched existing ticket {existing_ticket.ticket_id}; zero duplicate grievances or work orders created.",
            }

    raw_draft_token = (payload.draft_token or "").strip()
    verified_tok = verify_draft_token(raw_draft_token, db) if raw_draft_token else None
    if raw_draft_token:
        client_conf = max(0.0, min(1.0, float(payload.confidence)))
        submitted_cat = (payload.category_id or "").strip()
        if verified_tok is None:
            effective_confidence, draft_advisory_note = (
                0.0,
                "invalid or expired intake draft token; mandatory HUMAN_REVIEW",
            )
            effective_urgency = resolve_dataset_priority(db, payload.category_id)
        else:
            effective_confidence, draft_advisory_note = _evaluate_verified_draft(
                verified_tok, client_conf, submitted_cat
            )
            if verified_tok.get("category_id") == submitted_cat:
                effective_urgency = verified_tok.get("urgency") or resolve_dataset_priority(
                    db, payload.category_id
                )
            else:
                effective_urgency = resolve_dataset_priority(db, payload.category_id)
    else:
        effective_confidence, draft_advisory_note = _resolve_verified_confidence(db, payload)
        effective_urgency = (
            resolve_dataset_priority(db, payload.category_id)
            if payload.draft_id
            else payload.urgency
        )

    eff_now = get_effective_now(db)
    ticket_id = f"GRV-LIVE-{eff_now.strftime('%Y%m%d')}-{uuid.uuid4().hex[:6].upper()}"

    combined_contact = (
        payload.citizen_contact
        or " | ".join(filter(None, [(payload.citizen_phone or "").strip(), (payload.citizen_email or "").strip()]))
        or None
    )

    clean_loc = (payload.location or "").strip()
    clean_landmark = (payload.landmark or "").strip()
    combined_location = clean_loc
    if clean_landmark and clean_landmark.lower() not in clean_loc.lower():
        combined_location = (
            f"{clean_loc} (Landmark: {clean_landmark})" if clean_loc else clean_landmark
        )

    if payload.async_pipeline:
        cat_row = (
            db.query(CategoryMaster)
            .filter(
                CategoryMaster.category_id == (payload.category_id or "").strip(),
                CategoryMaster.active_in_version.isnot(False),
            )
            .first()
        )
        dept_id = cat_row.responsible_department_id if cat_row else "D020"
        dept_row = db.query(Department).filter(Department.department_id == dept_id).first()
        initial_review = bool(
            (cat_row and (cat_row.sensitive or cat_row.identity_hiding))
            or effective_confidence < 0.85
            or payload.image_base64
            or draft_advisory_note
        )
        grievance = Grievance(
            ticket_id=ticket_id,
            citizen_name=payload.citizen_name,
            citizen_contact=combined_contact,
            raw_input=payload.raw_input,
            language=payload.language,
            description=payload.description,
            location=combined_location,
            taluka=payload.taluka,
            category_id=cat_row.category_id if cat_row else payload.category_id,
            department_id=dept_id,
            assignee=(cat_row.default_assignee if cat_row and cat_row.default_assignee else "District Duty Officer (Demo)"),
            urgency=effective_urgency,
            sentiment=payload.sentiment,
            confidence=effective_confidence,
            status="Human Review Required" if initial_review else "Submitted",
            policy_gate_reason="Background AI verification, RAG precedent retrieval, clustering, SLA prediction, and notifications running.",
            sla_deadline=(eff_now + timedelta(days=int(cat_row.sla_days if cat_row else 3))).isoformat(),
            escalation_hours="24|12",
            escalation_level=1,
            review_required=initial_review,
            idempotency_key=idem_key or None,
            attachments_json=json.dumps([a.model_dump() for a in payload.attachments], ensure_ascii=False) if payload.attachments else None,
            last_citizen_reply_at=eff_now,
            created_at=eff_now,
        )
        db.add(grievance)
        if payload.draft_id:
            draft_row = db.query(IntakeDraftSession).filter(IntakeDraftSession.draft_id == payload.draft_id).first()
            if draft_row:
                draft_row.status = "SUBMITTED"
                draft_row.updated_at = eff_now
        db.commit()
        db.refresh(grievance)

        background_tasks.add_task(
            _run_background_submission_pipeline,
            ticket_id=ticket_id,
            payload_dict=payload.model_dump(),
            combined_contact=combined_contact,
            combined_location=combined_location,
            effective_confidence=effective_confidence,
            effective_urgency=effective_urgency,
            draft_advisory_note=draft_advisory_note,
        )
        init_pipeline_progress(ticket_id, has_image=bool(payload.image_base64))

        cat_map = {cat_row.category_id: cat_row} if cat_row else {}
        dept_map = {dept_row.department_id: dept_row} if dept_row else {}
        serialized_ticket = _serialize_grievance(grievance, cat_map, dept_map, {}, include_pii=True)
        return {
            "ticket": serialized_ticket,
            "replayed": False,
            "background_processing": True,
            "idempotency_key": idem_key or None,
            "message": f"Ticket {ticket_id} submitted immediately; AI analysis, clustering, SLA forecasting, and notifications are completing in the background.",
        }

    img_verification, image_advisory_note = _evaluate_submission_image(
        db=db,
        category_id=payload.category_id,
        description=payload.description,
        raw_input=payload.raw_input,
        image_base64=payload.image_base64,
        image_mime_type=payload.image_mime_type,
    )

    result = run_grievance_pipeline(
        db=db,
        ticket_id=ticket_id,
        citizen_name=payload.citizen_name,
        citizen_contact=combined_contact,
        raw_input=payload.raw_input,
        language=payload.language,
        description=payload.description,
        location=combined_location,
        taluka=payload.taluka,
        category_id=payload.category_id,
        urgency=effective_urgency,
        sentiment=payload.sentiment,
        confidence=effective_confidence,
        model_used=payload.model_used,
        citizen_email=payload.citizen_email,
        citizen_phone=payload.citizen_phone,
        image_advisory_note=image_advisory_note,
        answers_json=payload.answers_json,
        idempotency_key=idem_key or None,
        image_base64=payload.image_base64,
        draft_advisory_note=draft_advisory_note,
    )

    _attach_submission_artifacts(
        db=db,
        ticket=result["ticket"],
        attachments=payload.attachments,
        img_verification=img_verification,
        eff_now=eff_now,
        draft_id=payload.draft_id,
    )

    db.commit()
    db.refresh(result["ticket"])

    return {
        "ticket": _serialize_single_grievance(db, result["ticket"], include_pii=True),
        "replayed": False,
        "trace_id": result["trace_id"],
        "langfuse_url": result["langfuse_url"],
        "evidence_rationale": result.get("evidence_rationale"),
        "policy_decision": result["policy_decision"],
        "cluster_info": result["cluster_info"],
        "sla_prediction": result["sla_prediction"],
        "similar_cases": result["similar_cases"],
        "fallback_cases": result.get("fallback_cases", []),
        "action_result": result["action_result"],
        "security_flags": result.get("security_flags", []),
        "missing_fields": result.get("missing_fields", []),
    }


def _enrich_serialized_tasks(db: Session, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not items:
        return items
    ticket_ids = [i["ticket_id"] for i in items]
    all_tasks = db.query(GrievanceTask).filter(GrievanceTask.ticket_id.in_(ticket_ids)).all()
    dept_map = {d.department_id: d for d in db.query(Department).all()}
    chat_counts: dict[str, int] = {}
    owner_tids = [i["ticket_id"] for i in items if i.get("is_owner")]
    if owner_tids:
        chat_rows = (
            db.query(AuditLog.ticket_id, func.count(AuditLog.id))
            .filter(
                AuditLog.ticket_id.in_(owner_tids),
                AuditLog.action_type == "OFFICER_CHAT_UPDATE",
            )
            .group_by(AuditLog.ticket_id)
            .all()
        )
        chat_counts = {tid: int(cnt) for tid, cnt in chat_rows}
    grouped: dict[str, list[dict[str, Any]]] = {}
    for t in all_tasks:
        grouped.setdefault(t.ticket_id, []).append(serialize_task(t, dept_map))
    for i in items:
        tlist = grouped.get(i["ticket_id"], [])
        i["tasks"] = tlist
        if i.get("is_owner"):
            i["chat_update_count"] = chat_counts.get(i["ticket_id"], 0)
        ordered_depts: list[str] = []
        if i.get("department_id"):
            ordered_depts.append(i["department_id"])
        for t in tlist:
            od = t.get("owner_department_id")
            if od and od not in ordered_depts:
                ordered_depts.append(od)
        i["involved_departments"] = [
            {
                "department_id": did,
                "department_name": dept_map[did].department_name if did in dept_map else did,
            }
            for did in ordered_depts
        ]
        i["is_multi_department"] = len(ordered_depts) > 1
    return items


@app.get("/api/grievances")
def list_grievances(
    status: str | None = Query(default=None),
    taluka: str | None = Query(default=None),
    category_id: str | None = Query(default=None),
    department_id: str | None = Query(default=None),
    viewer_role: str = Query(default="public"),
    viewer_email: str | None = Query(default=None),
    viewer_contact: str | None = Query(default=None),
    claims: dict[str, Any] | None = Depends(_get_auth_claims),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """List tickets with verified role PII checks, department isolation + multi-dept involvement, and identity redaction."""
    query = db.query(Grievance)
    if status:
        query = query.filter(Grievance.status == status)
    if taluka:
        query = query.filter(Grievance.taluka == taluka)
    if category_id:
        query = query.filter(Grievance.category_id == category_id)
    if department_id:
        dept_task_ids = {
            r[0]
            for r in db.query(GrievanceTask.ticket_id)
            .filter(GrievanceTask.owner_department_id == department_id)
            .all()
        }
        if dept_task_ids:
            query = query.filter(
                (Grievance.department_id == department_id)
                | (Grievance.ticket_id.in_(dept_task_ids))
            )
        else:
            query = query.filter(Grievance.department_id == department_id)

    officer_dept = _get_officer_dept_scope(claims)
    if officer_dept:
        visible_ids = _get_dept_visible_ticket_ids(db, officer_dept)
        if not visible_ids:
            return {"count": 0, "grievances": [], "scoped_department_id": officer_dept}
        query = query.filter(Grievance.ticket_id.in_(visible_ids))

    tickets = query.order_by(Grievance.created_at.desc()).all()
    cat_map = {c.category_id: c for c in db.query(CategoryMaster).all()}
    dept_map = {d.department_id: d for d in db.query(Department).all()}
    cluster_map = {cl.incident_id: cl for cl in db.query(IncidentCluster).all()}

    # Only verified signed bearer token with role=='officer' elevates officer PII visibility
    is_officer = bool(claims and claims.get("role") == "officer")
    v_email = ((claims.get("email") if claims else None) or viewer_email or "").strip().lower()
    v_contact = (viewer_contact or "").strip().lower()

    items: list[dict[str, Any]] = []
    for g in tickets:
        contact_lower = (g.citizen_contact or "").lower()
        is_own_ticket = bool(
            (v_email and v_email in contact_lower)
            or (v_contact and len(v_contact) >= 6 and v_contact in contact_lower)
        )
        items.append(
            _serialize_grievance(
                g,
                cat_map,
                dept_map,
                cluster_map,
                include_pii=is_officer or is_own_ticket,
                is_owner=is_own_ticket,
            )
        )
    _enrich_serialized_tasks(db, items)
    return {
        "count": len(items),
        "grievances": items,
        "scoped_department_id": officer_dept,
    }


def _record_department_webhook_event(
    db: Session,
    grievance: Grievance,
    event_name: str,
    extra_payload: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Dispatch department webhook (mock or configured WEBHOOK_TARGET_URL) and store receipt."""
    dept = (
        db.query(Department)
        .filter(Department.department_id == grievance.department_id)
        .first()
        if grievance.department_id
        else None
    )
    webhook_id = (
        dept.mock_webhook_id
        if dept and dept.mock_webhook_id
        else f"MOCK-WEBHOOK-{grievance.department_id or 'D020'}"
    )
    payload: dict[str, Any] = {
        "event": event_name,
        "ticket_id": grievance.ticket_id,
        "incident_id": grievance.incident_id,
        "department_id": grievance.department_id,
        "department_name": dept.department_name if dept else grievance.department_id,
        "status": grievance.status,
    }
    if extra_payload:
        payload.update(extra_payload)
    dispatch_res = _dispatch_webhook(payload)
    payload["simulated"] = bool(dispatch_res.get("simulated", True))
    payload["dispatch"] = dispatch_res
    db.add(
        WebhookReceipt(
            ticket_id=grievance.ticket_id,
            webhook_id=webhook_id,
            channel="MOCK_WEBHOOK",
            payload=json.dumps(payload, ensure_ascii=False),
            timestamp=get_effective_now(db),
        )
    )
    return dispatch_res


@app.get("/api/grievances/{ticket_id}/progress")
def get_grievance_submission_progress(
    ticket_id: str,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Return live execution progress across the 7 grievance submission & AI pipeline stages."""
    grievance = db.query(Grievance).filter(Grievance.ticket_id == ticket_id).first()
    if grievance is None:
        raise HTTPException(status_code=404, detail=f"Ticket {ticket_id} not found")
    return get_pipeline_progress(db, ticket_id)


@app.post("/api/grievances/{ticket_id}/dispute")
def dispute_grievance(
    ticket_id: str, payload: DisputeRequest, db: Session = Depends(get_db)
) -> dict[str, Any]:
    """Allow citizen to dispute a resolution, reopening the same ID and escalating one level (Extension 07)."""
    grievance = db.query(Grievance).filter(Grievance.ticket_id == ticket_id).first()
    if grievance is None:
        raise HTTPException(status_code=404, detail=f"Ticket {ticket_id} not found")

    esc_info = trigger_dispute_escalation(
        db=db,
        grievance=grievance,
        reason=payload.reason,
        citizen_feedback=payload.citizen_feedback,
    )
    _record_department_webhook_event(
        db=db,
        grievance=grievance,
        event_name="DISPUTED_REOPENED",
        extra_payload={"routed_to": "HUMAN_REVIEW", "reason": payload.reason, **esc_info},
    )
    cat_row = (
        db.query(CategoryMaster).filter(CategoryMaster.category_id == grievance.category_id).first()
        if grievance.category_id
        else None
    )
    if cat_row and cat_row.identity_hiding:
        record_in_app_chat_update(
            db,
            ticket_id=grievance.ticket_id,
            actor="AI_SYSTEM",
            language=grievance.language,
            channel_tag="identity-protected-dispute",
            message=(
                f"Dispute Reopened ({grievance.ticket_id}): Escalated to Level {esc_info['to_level']} "
                f"({esc_info['new_owner']}). Reason recorded: {payload.reason}"
            ),
        )
    db.commit()
    db.refresh(grievance)

    return {
        "ticket": _serialize_single_grievance(db, grievance, include_pii=True),
        "routing_state": "HUMAN_REVIEW",
        "escalation": esc_info,
        "message": (
            f"Ticket {ticket_id} reopened into DISPUTED_REOPENED and escalated to Level "
            f"{esc_info['to_level']} ({esc_info['new_owner']})."
        ),
    }


@app.post("/api/grievances/{ticket_id}/confirm-resolution")
def confirm_resolution(
    ticket_id: str,
    payload: ConfirmResolutionRequest,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Allow citizen to confirm a resolution and close the grievance cleanly."""
    grievance = db.query(Grievance).filter(Grievance.ticket_id == ticket_id).first()
    if grievance is None:
        raise HTTPException(status_code=404, detail=f"Ticket {ticket_id} not found")

    feedback = (payload.citizen_feedback or "").strip() or "Confirmed resolved by citizen."
    existing_res = (grievance.resolution_text or "").strip()
    next_res = (
        f"{existing_res} [Confirmed by Citizen: {feedback}]"
        if existing_res
        else f"Confirmed by Citizen: {feedback}"
    )
    grievance.escalation_alert_sent = False

    updated = record_status_transition(
        db=db,
        grievance=grievance,
        new_status="Closed",
        actor="CITIZEN",
        reasoning=f"Citizen confirmed resolution: {feedback}",
        action_type="CITIZEN_CONFIRMED_RESOLUTION",
        resolution_text=next_res,
        model="citizen-portal",
        confidence=1.0,
    )
    _record_department_webhook_event(
        db=db,
        grievance=updated,
        event_name="CITIZEN_CONFIRMED_RESOLUTION",
        extra_payload={"citizen_feedback": feedback},
    )
    db.commit()

    memory_index_result = None
    try:
        from app.agents.memory_rag import append_live_precedent

        cat_row = db.query(CategoryMaster).filter(CategoryMaster.category_id == updated.category_id).first()
        memory_index_result = append_live_precedent(updated, cat=cat_row)
    except Exception:
        memory_index_result = {"indexed": False, "reason": "embedding_unavailable"}

    return {
        "ticket": _serialize_single_grievance(db, updated, include_pii=True),
        "message": "Resolution confirmed by citizen and ticket marked Closed.",
        "case_memory_indexed": memory_index_result,
    }


def _serialize_single_grievance(
    db: Session, grievance: Grievance, *, include_pii: bool = True
) -> dict[str, Any]:
    cat_map = {c.category_id: c for c in db.query(CategoryMaster).all()}
    dept_map = {d.department_id: d for d in db.query(Department).all()}
    cluster_map = {cl.incident_id: cl for cl in db.query(IncidentCluster).all()}
    item = _serialize_grievance(grievance, cat_map, dept_map, cluster_map, include_pii=include_pii)
    _enrich_serialized_tasks(db, [item])
    return item


def _apply_officer_ticket_action(
    db: Session,
    claims: dict[str, Any] | None,
    grievance: Grievance,
    payload: OfficerActionRequest,
) -> dict[str, Any]:
    """Validate locks/scope and apply an officer update + citizen Email/SMS notification on one ticket."""
    _require_ticket_dept_scope(claims, db, grievance)

    req_status = str(payload.status or "").strip()
    action_type = "HUMAN_OFFICER_UPDATE"
    res_text = payload.resolution_text
    if req_status.lower() in {"not approved", "rejected", "declined"}:
        req_status = "Not Approved"
        reason_note = (payload.resolution_text or payload.notes or "").strip()
        if not reason_note or reason_note == "Reviewed by human officer.":
            raise HTTPException(
                status_code=400,
                detail="Please enter an inspection reason/note before marking a complaint as Not Approved.",
            )
        res_text = reason_note
        grievance.human_intervention_required = False
        grievance.escalation_alert_sent = False
        action_type = "HUMAN_OFFICER_NOT_APPROVED"
    elif req_status.lower() == "approved":
        req_status = "Approved"
        grievance.human_intervention_required = False
        action_type = "HUMAN_OFFICER_APPROVED"
    elif req_status in CLOSED_STATUSES:
        incomplete = list_incomplete_tasks(db, grievance.ticket_id)
        if incomplete:
            raise HTTPException(
                status_code=400,
                detail=(
                    "Grievance must remain open until all linked department tasks are COMPLETED: "
                    + ", ".join(f"{t.task_id} ({t.title} [{t.status}])" for t in incomplete)
                ),
            )
        if grievance.evidence_mode == "before_after" and not payload.human_verified_override:
            try:
                rep_ver = json.loads(grievance.repair_verification_json or "{}")
            except Exception:
                rep_ver = {}
            if not rep_ver:
                raise HTTPException(
                    status_code=400,
                    detail="Active policy requires before/after repair photo verification (or explicit human sign-off override) before resolving.",
                )
            if rep_ver.get("requires_human_review"):
                raise HTTPException(
                    status_code=400,
                    detail="Repair evidence flagged suspicious/uncertain findings and requires explicit Human Sign-Off override before resolving.",
                )
        grievance.human_intervention_required = False
        grievance.escalation_alert_sent = False

    updated = record_status_transition(
        db=db,
        grievance=grievance,
        new_status=req_status,
        actor="HUMAN_OFFICER",
        reasoning=f"{payload.officer_name}: {payload.notes}",
        action_type=action_type,
        resolution_text=res_text,
        model="human-officer-console",
        confidence=1.0,
    )
    notifications = notify_citizen_status_update(
        db=db,
        grievance=updated,
        officer_name=payload.officer_name,
        notes=payload.notes,
    )
    webhook_res = _record_department_webhook_event(
        db=db,
        grievance=updated,
        event_name="OFFICER_RESOLVED" if updated.status == "Resolved" else "OFFICER_STATUS_UPDATE",
        extra_payload={
            "officer_name": payload.officer_name,
            "notes": payload.notes,
            "resolution_text": updated.resolution_text,
        },
    )
    db.commit()

    memory_index_result = None
    if updated.status in CLOSED_STATUSES:
        try:
            from app.agents.memory_rag import append_live_precedent

            cat_row = db.query(CategoryMaster).filter(CategoryMaster.category_id == updated.category_id).first()
            memory_index_result = append_live_precedent(updated, cat=cat_row)
        except Exception:
            memory_index_result = {"indexed": False, "reason": "embedding_unavailable"}

    return {
        "ticket": _serialize_single_grievance(db, updated, include_pii=True),
        "notifications": notifications,
        "webhook": webhook_res,
        "case_memory_indexed": memory_index_result,
    }


@app.post("/api/grievances/{ticket_id}/officer-action")
def officer_action(
    ticket_id: str,
    payload: OfficerActionRequest,
    claims: dict[str, Any] | None = Depends(_get_auth_claims),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Allow authorized human officer to update status or resolve a ticket while enforcing task DAG & evidence locks."""
    _require_officer_claims(claims, db, action_label="officer-action", ticket_id=ticket_id)
    grievance = db.query(Grievance).filter(Grievance.ticket_id == ticket_id).first()
    if grievance is None:
        raise HTTPException(status_code=404, detail=f"Ticket {ticket_id} not found")
    return _apply_officer_ticket_action(db, claims, grievance, payload)


@app.patch("/api/grievances/{ticket_id}/assign")
def reassign_grievance(
    ticket_id: str,
    payload: ReassignRequest,
    claims: dict[str, Any] | None = Depends(_get_auth_claims),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Allow an authorized officer to reassign department and/or assignee with an audit entry."""
    _require_officer_claims(claims, db, action_label="reassign-grievance", ticket_id=ticket_id)
    grievance = db.query(Grievance).filter(Grievance.ticket_id == ticket_id).first()
    if grievance is None:
        raise HTTPException(status_code=404, detail=f"Ticket {ticket_id} not found")
    _require_ticket_dept_scope(claims, db, grievance)

    prev_dept = grievance.department_id
    prev_assignee = grievance.assignee
    if payload.department_id:
        dept = db.query(Department).filter(Department.department_id == payload.department_id).first()
        if dept is None:
            raise HTTPException(status_code=404, detail=f"Department {payload.department_id} not found")
        grievance.department_id = dept.department_id
        if not payload.assignee:
            cat_match = (
                db.query(CategoryMaster)
                .filter(CategoryMaster.responsible_department_id == dept.department_id)
                .first()
            )
            grievance.assignee = (
                (cat_match.default_assignee if cat_match and cat_match.default_assignee else None)
                or f"{dept.department_name} Duty Officer"
            )
    if payload.assignee is not None and payload.assignee.strip():
        grievance.assignee = payload.assignee.strip()

    db.add(
        AuditLog(
            ticket_id=grievance.ticket_id,
            actor="HUMAN_OFFICER",
            model="human-officer-console",
            confidence=1.0,
            timestamp=get_effective_now(db),
            reasoning=(
                f"{payload.officer_name}: Reassigned department {prev_dept} -> {grievance.department_id}, "
                f"assignee {prev_assignee} -> {grievance.assignee}. {payload.notes}"
            ),
            action_type="HUMAN_OFFICER_REASSIGN",
        )
    )
    cat_row = (
        db.query(CategoryMaster).filter(CategoryMaster.category_id == grievance.category_id).first()
        if grievance.category_id
        else None
    )
    if cat_row and cat_row.identity_hiding:
        new_dept = (
            db.query(Department).filter(Department.department_id == grievance.department_id).first()
            if grievance.department_id
            else None
        )
        dept_label = new_dept.department_name if new_dept else (grievance.department_id or "Assigned Department")
        record_in_app_chat_update(
            db,
            ticket_id=grievance.ticket_id,
            actor="HUMAN_OFFICER",
            language=grievance.language,
            channel_tag="identity-protected-reassign",
            message=(
                f"Department Update ({grievance.ticket_id}): Assigned to {dept_label} "
                f"by {payload.officer_name}."
                + (f" Note: {payload.notes}" if payload.notes else "")
            ),
        )
    db.commit()
    db.refresh(grievance)
    return {"ticket": _serialize_single_grievance(db, grievance, include_pii=True)}


def _format_sla_update_chat_message(
    *,
    lang: str,
    dept_name: str,
    officer_name: str,
    prev_sla_days: int,
    new_sla_days: int,
    deadline_date: str,
    reason: str,
) -> str:
    """Build localized complaint-chat update message when a department changes SLA days."""
    clean_reason = reason.strip()
    if lang == "mr":
        base = (
            f"विभाग SLA कालमर्यादा अद्यतन ({dept_name} — {officer_name}): "
            f"या तक्रारीचा निवारण कालावधी {prev_sla_days} दिवसांवरून {new_sla_days} दिवसांपर्यंत बदलला आहे "
            f"(नवीन अंतिम मुदत: {deadline_date})."
        )
        return f"{base} कारण: {clean_reason}" if clean_reason else base
    if lang == "hi":
        base = (
            f"विभाग SLA समयसीमा अपडेट ({dept_name} — {officer_name}): "
            f"इस शिकायत की समाधान अवधि {prev_sla_days} दिन से बदलकर {new_sla_days} दिन कर दी गई है "
            f"(नई अंतिम तिथि: {deadline_date})।"
        )
        return f"{base} कारण: {clean_reason}" if clean_reason else base
    base = (
        f"Department SLA Update ({dept_name} — {officer_name}): "
        f"Resolution timeline changed from {prev_sla_days} day(s) to {new_sla_days} day(s) "
        f"(new target deadline: {deadline_date})."
    )
    return f"{base} Reason: {clean_reason}" if clean_reason else base


@app.patch("/api/grievances/{ticket_id}/sla-days")
def update_grievance_sla_days(
    ticket_id: str,
    payload: UpdateSlaDaysRequest,
    claims: dict[str, Any] | None = Depends(_get_auth_claims),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Allow an authorized department officer to change SLA days on a grievance and notify citizen via Email + Chat."""
    _require_officer_claims(claims, db, action_label="update-sla-days", ticket_id=ticket_id)
    grievance = db.query(Grievance).filter(Grievance.ticket_id == ticket_id).first()
    if grievance is None:
        raise HTTPException(status_code=404, detail=f"Ticket {ticket_id} not found")
    _require_ticket_dept_scope(claims, db, grievance)

    eff = resolve_effective_policy(
        db,
        category_id=grievance.category_id,
        taluka=grievance.taluka,
        version_id=grievance.policy_version,
    )
    prev_sla_days = int(
        grievance.sla_days_override
        if grievance.sla_days_override is not None
        else (eff.get("sla_days") or 5)
    )
    new_sla_days = int(payload.sla_days)

    orig_created = grievance.created_at or get_effective_now(db)
    if orig_created.tzinfo is None:
        orig_created = orig_created.replace(tzinfo=timezone.utc)
    else:
        orig_created = orig_created.astimezone(timezone.utc)

    now_eff = get_effective_now(db)
    new_deadline_dt = orig_created + timedelta(days=new_sla_days)
    new_deadline_iso = new_deadline_dt.isoformat()
    deadline_date = new_deadline_dt.date().isoformat()
    is_closed = _is_terminal_no_alert_status(grievance.status)
    is_overdue = (not is_closed) and (now_eff >= new_deadline_dt)

    sla_info = evaluate_sla_risk(
        db=db,
        category_id=grievance.category_id,
        taluka=grievance.taluka,
        sla_days=new_sla_days,
        created_at=orig_created,
        is_resolved=is_closed,
    )

    grievance.sla_days_override = new_sla_days
    grievance.sla_deadline = new_deadline_iso
    if int(grievance.escalation_level or 1) <= 1:
        grievance.level_deadline_at = new_deadline_iso
    grievance.predicted_breach_risk = sla_info["predicted_breach_risk"]
    grievance.escalation_alert_sent = False if is_closed else bool(is_overdue or sla_info["escalation_alert_sent"])

    dept = (
        db.query(Department)
        .filter(Department.department_id == grievance.department_id)
        .first()
        if grievance.department_id
        else None
    )
    dept_name = dept.department_name if dept else (eff.get("department_name") or grievance.department_id or "Assigned Department")
    officer_name = (
        (payload.officer_name or "").strip()
        or (claims.get("name") if isinstance(claims, dict) else None)
        or "Department Duty Officer"
    )
    reason_note = (payload.reason or "").strip() or (
        f"Department adjusted SLA timeline from {prev_sla_days} day(s) to {new_sla_days} day(s)."
    )

    lang = str(grievance.language or "en").strip().lower()[:2]
    if lang not in {"en", "mr", "hi"}:
        lang = "en"
    chat_update_text = _format_sla_update_chat_message(
        lang=lang,
        dept_name=dept_name,
        officer_name=officer_name,
        prev_sla_days=prev_sla_days,
        new_sla_days=new_sla_days,
        deadline_date=deadline_date,
        reason=reason_note,
    )

    db.add(
        AuditLog(
            ticket_id=grievance.ticket_id,
            actor="HUMAN_OFFICER",
            model="human-officer-console",
            confidence=1.0,
            timestamp=now_eff,
            reasoning=(
                f"{officer_name} ({dept_name}) updated SLA days from {prev_sla_days}d to {new_sla_days}d "
                f"(deadline from {orig_created.date().isoformat()}: {deadline_date}). Reason: {reason_note}"
            ),
            action_type="OFFICER_SLA_DAYS_UPDATED",
        )
    )
    db.add(
        AuditLog(
            ticket_id=grievance.ticket_id,
            actor="HUMAN_OFFICER",
            model=f"officer-sla-update|{lang}",
            confidence=1.0,
            timestamp=now_eff,
            reasoning=chat_update_text,
            action_type="OFFICER_CHAT_UPDATE",
        )
    )

    notifications = notify_citizen_status_update(
        db=db,
        grievance=grievance,
        officer_name=officer_name,
        notes=reason_note,
        custom_subject=f"Saahayak SLA Update: {grievance.ticket_id} Timeline Changed ({prev_sla_days}d -> {new_sla_days}d)",
        custom_header_title="Complaint SLA Timeline Updated",
        custom_intro_text=(
            f"{officer_name} ({dept_name}) updated the target SLA resolution window for your grievance "
            f"({grievance.ticket_id}) from {prev_sla_days} day(s) to {new_sla_days} day(s). "
            f"Your updated target deadline (counted from original submission) is {deadline_date}."
        ),
        custom_sms_body=(
            f"Saahayak SLA Update ({grievance.ticket_id}): {dept_name} updated resolution window "
            f"from {prev_sla_days}d to {new_sla_days}d (Due {deadline_date})."
        ),
        emit_chat_update=False,
    )
    webhook_res = _record_department_webhook_event(
        db=db,
        grievance=grievance,
        event_name="OFFICER_SLA_DAYS_UPDATED",
        extra_payload={
            "officer_name": officer_name,
            "previous_sla_days": prev_sla_days,
            "new_sla_days": new_sla_days,
            "new_deadline": new_deadline_iso,
            "reason": reason_note,
        },
    )
    db.commit()
    db.refresh(grievance)
    return {
        "ticket": _serialize_single_grievance(db, grievance, include_pii=True),
        "previous_sla_days": prev_sla_days,
        "new_sla_days": new_sla_days,
        "chat_message": chat_update_text,
        "notifications": notifications,
        "webhook": webhook_res,
    }


@app.post("/api/work-orders")
def dispatch_work_order(
    payload: WorkOrderRequest,
    claims: dict[str, Any] | None = Depends(_get_auth_claims),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Create a synthetic field work-order dispatch receipt and audit entry for officers."""
    _require_officer_claims(claims, db, action_label="dispatch-work-order", ticket_id=payload.ticket_id)
    grievance = db.query(Grievance).filter(Grievance.ticket_id == payload.ticket_id).first()
    if grievance is None:
        raise HTTPException(status_code=404, detail=f"Ticket {payload.ticket_id} not found")
    _require_ticket_dept_scope(claims, db, grievance)

    target_dept_id = payload.department_id or grievance.department_id
    dept = (
        db.query(Department).filter(Department.department_id == target_dept_id).first()
        if target_dept_id
        else None
    )
    if payload.department_id and dept is None:
        raise HTTPException(status_code=404, detail=f"Department {payload.department_id} not found")

    work_order_id = f"WO-{uuid.uuid4().hex[:8].upper()}"
    dept_name = dept.department_name if dept else (target_dept_id or "District Field Team")
    title = (payload.title or f"Field Inspection & Action: {grievance.ticket_id}").strip()
    now = get_effective_now(db)

    work_order_payload = {
        "work_order_id": work_order_id,
        "ticket_id": grievance.ticket_id,
        "incident_id": grievance.incident_id,
        "department_id": target_dept_id,
        "department_name": dept_name,
        "taluka": grievance.taluka,
        "title": title,
        "instructions": payload.instructions.strip(),
        "priority": (payload.priority or "HIGH").upper(),
        "dispatched_by": payload.officer_name,
        "simulated": True,
        "created_at": now.isoformat(),
    }
    db.add(
        WebhookReceipt(
            ticket_id=grievance.ticket_id,
            webhook_id=(dept.mock_webhook_id if dept and dept.mock_webhook_id else "mock://work-orders"),
            channel="MOCK_WORK_ORDER",
            payload=json.dumps(work_order_payload, ensure_ascii=False),
            timestamp=now,
        )
    )
    db.add(
        AuditLog(
            ticket_id=grievance.ticket_id,
            actor="HUMAN_OFFICER",
            model="human-officer-console",
            confidence=1.0,
            timestamp=now,
            reasoning=(
                f"{payload.officer_name} dispatched work order {work_order_id} to {dept_name} "
                f"({work_order_payload['priority']}): {payload.instructions.strip()}"
            ),
            action_type="WORK_ORDER_DISPATCHED",
        )
    )
    db.commit()
    return {"work_order": _sanitize_trace_value(work_order_payload), "ticket_id": grievance.ticket_id}


@app.post("/api/predictive/scan")
def run_predictive_sla_scan(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Run proactive SLA breach detection, supervisor alerts, deadline escalations, and root-cause analysis."""
    all_tickets = db.query(Grievance).all()
    active_tickets: list[Grievance] = []
    for t in all_tickets:
        if _is_terminal_no_alert_status(t.status):
            if t.escalation_alert_sent:
                t.escalation_alert_sent = False
            continue
        if t.status not in CLOSED_STATUSES:
            active_tickets.append(t)
    active_ver = get_active_policy_version(db)
    alerts: list[dict[str, Any]] = []
    newly_escalated: list[str] = []
    newly_alerted_items: list[dict[str, Any]] = []
    now = get_effective_now(db)

    for ticket in active_tickets:
        eff = resolve_effective_policy(
            db, category_id=ticket.category_id, taluka=ticket.taluka, version_id=active_ver
        )
        sla_days = int(
            ticket.sla_days_override
            if ticket.sla_days_override is not None
            else eff["sla_days"]
        )
        dept_id = ticket.department_id or eff["department_id"]
        sla_info = evaluate_sla_risk(
            db=db,
            category_id=ticket.category_id,
            taluka=ticket.taluka,
            sla_days=sla_days,
            created_at=ticket.created_at,
            is_resolved=False,
            department_id=dept_id,
            level_deadline_at=ticket.level_deadline_at or ticket.sla_deadline,
            escalation_hours=ticket.escalation_hours or eff["escalation_hours"],
            escalation_level=int(ticket.escalation_level or 1),
        )
        ticket.predicted_breach_risk = sla_info["predicted_breach_risk"]
        was_alerted = bool(ticket.escalation_alert_sent)
        is_alerted = bool(sla_info["escalation_alert_sent"])

        if is_alerted:
            ticket.escalation_alert_sent = True
            alert_row = {
                "ticket_id": ticket.ticket_id,
                "department_id": dept_id,
                "category_id": ticket.category_id,
                "taluka": ticket.taluka,
                "predicted_breach_risk": sla_info["predicted_breach_risk"],
                "p80_duration_hours": sla_info["p80_duration_hours"],
                "backlog_count": sla_info["backlog_count"],
                "congestion_hours": sla_info["congestion_hours"],
                "level_risk": sla_info["level_risk"],
                "sla_hours": sla_info["sla_hours"],
                "alert_message": sla_info["alert_message"],
            }
            alerts.append(alert_row)
            if not was_alerted:
                newly_escalated.append(ticket.ticket_id)
                newly_alerted_items.append(alert_row)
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
                        webhook_id=f"MOCK-ESCALATION-{dept_id or 'D020'}",
                        channel="MOCK_WEBHOOK",
                        payload=json.dumps(
                            {
                                "simulated": True,
                                "event": "SLA_BREACH_RISK_ALERT",
                                "ticket_id": ticket.ticket_id,
                                "department_id": dept_id,
                                "predicted_breach_risk": sla_info["predicted_breach_risk"],
                                "backlog_count": sla_info["backlog_count"],
                                "congestion_hours": sla_info["congestion_hours"],
                                "message": sla_info["alert_message"],
                            },
                            ensure_ascii=False,
                        ),
                        timestamp=now,
                    )
                )

    db.commit()
    supervisor_notifications = notify_department_supervisor_prebreach(db, newly_alerted_items)
    esc_tick = evaluate_deadlines_and_silence(db)
    recurring_hotspots = detect_recurring_hotspots(db)
    bottlenecks = get_supervisor_bottlenecks(db)
    hotspot_analysis = analyze_hotspots_and_root_causes(db)
    return {
        "scanned_count": len(active_tickets),
        "at_risk_count": len(alerts),
        "newly_escalated_tickets": newly_escalated,
        "supervisor_notifications": supervisor_notifications,
        "alerts": alerts,
        "recurring_hotspots": recurring_hotspots,
        "bottlenecks": bottlenecks,
        "hotspot_analysis": hotspot_analysis,
        "escalation_tick": esc_tick,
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


def _serialize_audit_log(a: AuditLog) -> dict[str, Any]:
    """Serialize an AuditLog row in the canonical audit actor format."""
    return {
        "id": a.id,
        "ticket_id": a.ticket_id,
        "actor": a.actor,
        "model": a.model,
        "confidence": a.confidence,
        "timestamp": a.timestamp.isoformat() if a.timestamp else None,
        "reasoning": _mask_pii_in_text(a.reasoning),
        "action_type": a.action_type,
    }


@app.get("/api/observability/traces")
def get_observability_traces(
    ticket_id: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    claims: dict[str, Any] | None = Depends(_get_auth_claims),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Return agent-to-agent execution spans, audit logs, webhook receipts, and clusters (scoped by department if officer)."""
    trace_q = db.query(AgentTrace)
    audit_q = db.query(AuditLog)
    webhook_q = db.query(WebhookReceipt)

    officer_dept = _get_officer_dept_scope(claims)
    visible_ticket_ids: set[str] | None = None
    visible_incident_ids: set[str] | None = None
    if officer_dept:
        visible_ticket_ids = _get_dept_visible_ticket_ids(db, officer_dept)
        if visible_ticket_ids:
            trace_q = trace_q.filter(AgentTrace.ticket_id.in_(visible_ticket_ids))
            audit_q = audit_q.filter(AuditLog.ticket_id.in_(visible_ticket_ids))
            webhook_q = webhook_q.filter(WebhookReceipt.ticket_id.in_(visible_ticket_ids))
            visible_incident_ids = {
                r[0]
                for r in db.query(Grievance.incident_id)
                .filter(
                    Grievance.ticket_id.in_(visible_ticket_ids),
                    Grievance.incident_id.isnot(None),
                )
                .all()
            }
        else:
            visible_incident_ids = set()

    if ticket_id:
        trace_q = trace_q.filter(AgentTrace.ticket_id == ticket_id)
        audit_q = audit_q.filter(AuditLog.ticket_id == ticket_id)
        webhook_q = webhook_q.filter(WebhookReceipt.ticket_id == ticket_id)

    if officer_dept and visible_ticket_ids == set():
        traces, audits, receipts, clusters = [], [], [], []
    else:
        traces = trace_q.order_by(AgentTrace.id.desc()).limit(limit).all()
        audits = audit_q.order_by(AuditLog.id.desc()).limit(limit).all()
        receipts = webhook_q.order_by(WebhookReceipt.id.desc()).limit(limit).all()
        cluster_q = db.query(IncidentCluster)
        if visible_incident_ids is not None:
            if visible_incident_ids:
                cluster_q = cluster_q.filter(IncidentCluster.incident_id.in_(visible_incident_ids))
            else:
                cluster_q = cluster_q.filter(False)
        clusters = (
            cluster_q.order_by(IncidentCluster.holistic_priority_score.desc())
            .limit(limit)
            .all()
        )
    cluster_ids = [c.incident_id for c in clusters if c.incident_id]
    cluster_ticket_ids: dict[str, list[str]] = {cid: [] for cid in cluster_ids}
    if cluster_ids:
        inc_rows = (
            db.query(Grievance.incident_id, Grievance.ticket_id)
            .filter(Grievance.incident_id.in_(cluster_ids))
            .order_by(Grievance.created_at.desc())
            .all()
        )
        for inc_id, t_id in inc_rows:
            if visible_ticket_ids is not None and t_id not in visible_ticket_ids:
                continue
            if inc_id in cluster_ticket_ids:
                cluster_ticket_ids[inc_id].append(t_id)

    def _safe_json(raw: str | None) -> Any:
        if not raw:
            return None
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            return raw

    bottlenecks_raw = get_supervisor_bottlenecks(db)
    hotspots_raw = detect_recurring_hotspots(db)
    hotspot_analysis_raw = analyze_hotspots_and_root_causes(db)
    if officer_dept:
        bottlenecks_raw = [b for b in bottlenecks_raw if b.get("department_id") == officer_dept]
        if visible_incident_ids is not None:
            hotspots_raw = [h for h in hotspots_raw if h.get("incident_id") in visible_incident_ids]
            hotspot_analysis_raw = {
                **hotspot_analysis_raw,
                "single_event_bursts": [
                    b for b in hotspot_analysis_raw.get("single_event_bursts", [])
                    if b.get("incident_id") in visible_incident_ids
                ],
                "recurring_root_causes": [
                    rc for rc in hotspot_analysis_raw.get("recurring_root_causes", [])
                    if any(
                        (c.get("case_id") or c.get("ticket_id")) in (visible_ticket_ids or set())
                        for c in (rc.get("cited_cases") or [])
                    )
                    or (rc.get("department_id") == officer_dept)
                ],
            }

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
                "input": _sanitize_trace_value(_safe_json(t.input_json)),
                "output": _sanitize_trace_value(_safe_json(t.output_json)),
                "timestamp": t.timestamp.isoformat() if t.timestamp else None,
            }
            for t in traces
        ],
        "audit_logs": [_serialize_audit_log(a) for a in audits],
        "webhook_receipts": [
            {
                "id": w.id,
                "ticket_id": w.ticket_id,
                "webhook_id": _mask_pii_in_text(w.webhook_id),
                "channel": w.channel,
                "payload": _sanitize_trace_value(_safe_json(w.payload)),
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
                "ticket_ids": cluster_ticket_ids.get(c.incident_id, []),
            }
            for c in clusters
        ],
        "recurring_hotspots": _sanitize_trace_value(hotspots_raw),
        "bottlenecks": _sanitize_trace_value(bottlenecks_raw),
        "hotspot_analysis": _sanitize_trace_value(hotspot_analysis_raw),
        "active_policy_version": get_active_policy_version(db),
        "clock": get_clock_status(db),
        "agents": _serialize_agent_catalog(db),
        "scoped_department_id": officer_dept,
    }


@app.post("/api/incidents/{incident_id}/confirm")
def confirm_incident_cluster(
    incident_id: str,
    payload: ClusterConfirmRequest,
    claims: dict[str, Any] | None = Depends(_get_auth_claims),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Allow authorized human officer to confirm an AI-suggested duplicate group while preserving individual ticket IDs."""
    _require_officer_claims(claims, db, action_label="confirm-incident-cluster")
    cluster = (
        db.query(IncidentCluster)
        .filter(IncidentCluster.incident_id == incident_id)
        .first()
    )
    if cluster is None:
        raise HTTPException(status_code=404, detail=f"Incident cluster {incident_id} not found")

    cluster.status = "CONFIRMED"
    linked_ticket = (
        db.query(Grievance)
        .filter(Grievance.incident_id == incident_id)
        .order_by(Grievance.created_at.desc())
        .first()
    )
    if linked_ticket is not None:
        db.add(
            AuditLog(
                ticket_id=linked_ticket.ticket_id,
                actor="HUMAN_OFFICER",
                model="human-officer-console",
                confidence=1.0,
                timestamp=get_effective_now(db),
                reasoning=f"{payload.officer_name} confirmed suggested incident cluster {incident_id} ({cluster.ticket_count} linked tickets). {payload.notes}",
                action_type="DUPLICATE_CLUSTER_CONFIRMED",
            )
        )
    db.commit()
    db.refresh(cluster)
    return {
        "incident_id": cluster.incident_id,
        "status": cluster.status,
        "ticket_count": cluster.ticket_count,
    }


@app.post("/api/incidents/{incident_id}/status")
def update_incident_cluster_status(
    incident_id: str,
    payload: OfficerActionRequest,
    claims: dict[str, Any] | None = Depends(_get_auth_claims),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Fan out an officer status update/resolution across every ticket in an IncidentCluster with individual citizen notifications."""
    _require_officer_claims(claims, db, action_label="update-incident-cluster")
    cluster = (
        db.query(IncidentCluster)
        .filter(IncidentCluster.incident_id == incident_id)
        .first()
    )
    if cluster is None:
        raise HTTPException(status_code=404, detail=f"Incident cluster {incident_id} not found")

    linked_tickets = (
        db.query(Grievance)
        .filter(Grievance.incident_id == incident_id)
        .order_by(Grievance.created_at.asc())
        .all()
    )
    if not linked_tickets:
        raise HTTPException(status_code=404, detail=f"No grievances linked to cluster {incident_id}")

    updated_tickets: list[dict[str, Any]] = []
    skipped_tickets: list[dict[str, Any]] = []
    target_is_terminal = str(payload.status or "").strip() in CLOSED_STATUSES

    for grievance in linked_tickets:
        if (grievance.status or "") in CLOSED_STATUSES and not target_is_terminal:
            skipped_tickets.append(
                {
                    "ticket_id": grievance.ticket_id,
                    "status_code": 409,
                    "reason": f"Ticket is already in terminal status '{grievance.status}'.",
                }
            )
            continue
        try:
            res = _apply_officer_ticket_action(db, claims, grievance, payload)
            updated_tickets.append(
                {
                    "ticket_id": res["ticket"]["ticket_id"],
                    "status": res["ticket"]["status"],
                    "notifications": res["notifications"],
                    "webhook": res["webhook"],
                }
            )
        except HTTPException as exc:
            skipped_tickets.append(
                {
                    "ticket_id": grievance.ticket_id,
                    "status_code": exc.status_code,
                    "reason": str(exc.detail),
                }
            )

    refreshed = (
        db.query(Grievance)
        .filter(Grievance.incident_id == incident_id)
        .all()
    )
    if refreshed and all((g.status or "") in CLOSED_STATUSES for g in refreshed):
        cluster.status = "RESOLVED"
    elif updated_tickets and (cluster.status or "OPEN") == "OPEN":
        cluster.status = "CONFIRMED"

    db.commit()
    db.refresh(cluster)
    return {
        "incident_id": cluster.incident_id,
        "cluster_status": cluster.status,
        "total_linked": len(linked_tickets),
        "updated_count": len(updated_tickets),
        "skipped_count": len(skipped_tickets),
        "updated_tickets": updated_tickets,
        "skipped_tickets": skipped_tickets,
    }


@app.get("/api/categories")
def list_categories(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Read active CategoryMaster policy source of truth."""
    categories = (
        db.query(CategoryMaster)
        .filter(CategoryMaster.active_in_version == True)  # noqa: E712
        .order_by(CategoryMaster.category_id)
        .all()
    )
    if not categories:
        categories = db.query(CategoryMaster).order_by(CategoryMaster.category_id).all()
    return {
        "count": len(categories),
        "active_policy_version": get_active_policy_version(db),
        "categories": [
            {
                "category_id": c.category_id,
                "category": c.category,
                "subcategory": c.subcategory,
                "responsible_department_id": c.responsible_department_id,
                "responsible_department": c.responsible_department,
                "default_assignee": c.default_assignee,
                "sla_days": c.sla_days,
                "sensitive": c.sensitive,
                "identity_hiding": c.identity_hiding,
                "default_priority": c.default_priority,
                "auto_resolution_allowed": c.auto_resolution_allowed,
                "policy_note": c.policy_note,
                "required_fields": [f.strip() for f in (c.required_fields or "").split("|") if f.strip()],
                "evidence_mode": c.evidence_mode,
                "escalation_hours": c.escalation_hours or "24|12",
            }
            for c in categories
        ],
    }


@app.get("/api/departments")
def list_departments(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Read active DepartmentDirectory routing targets."""
    departments = (
        db.query(Department)
        .filter(Department.active_in_version == True)  # noqa: E712
        .order_by(Department.department_id)
        .all()
    )
    if not departments:
        departments = db.query(Department).order_by(Department.department_id).all()
    return {
        "count": len(departments),
        "active_policy_version": get_active_policy_version(db),
        "departments": [
            {
                "department_id": d.department_id,
                "department_name": d.department_name,
                "service_scope": d.service_scope,
                "jurisdiction_type": d.jurisdiction_type,
                "jurisdiction_mapping": d.jurisdiction_mapping,
                "contact_email_demo": d.contact_email_demo,
                "contact_channel": d.contact_channel,
                "mock_webhook_id": d.mock_webhook_id,
            }
            for d in departments
        ],
    }


def _calc_history_duration_days(sub_date: str | None, res_date: str | None) -> int | None:
    if not sub_date or not res_date:
        return None
    try:
        d1 = datetime.strptime(str(sub_date).strip()[:10], "%Y-%m-%d").date()
        d2 = datetime.strptime(str(res_date).strip()[:10], "%Y-%m-%d").date()
        return max(0, (d2 - d1).days)
    except ValueError:
        return None


@app.get("/api/grievances/history")
def search_grievance_history(
    q: str | None = Query(default=None),
    category_id: str | None = Query(default=None),
    taluka: str | None = Query(default=None),
    resolution_actor: str | None = Query(default=None),
    include_extended: bool = Query(default=False),
    limit: int = Query(default=20, ge=1, le=200),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Search or retrieve synthetic historical grievances from mock_grievance_history with actor & duration tags."""
    base_query = db.query(HistoricalGrievance)
    if not include_extended and not (category_id and str(category_id).strip().upper() >= "C031"):
        base_query = base_query.filter(
            or_(
                HistoricalGrievance.data_origin.is_(None),
                HistoricalGrievance.data_origin != "EXTENDED_PACK_DEMO",
            )
        )
    if category_id:
        base_query = base_query.filter(HistoricalGrievance.category_id == category_id)
    if taluka:
        base_query = base_query.filter(HistoricalGrievance.broad_location_taluka == taluka)
    if q and q.strip():
        like = f"%{q.strip()}%"
        base_query = base_query.filter(
            or_(
                HistoricalGrievance.grievance_id.ilike(like),
                HistoricalGrievance.complaint_text.ilike(like),
                HistoricalGrievance.broad_location_locality.ilike(like),
                HistoricalGrievance.resolution_text.ilike(like),
            )
        )

    actor_rows = (
        base_query.with_entities(
            HistoricalGrievance.resolution_actor,
            func.count(HistoricalGrievance.grievance_id),
        )
        .group_by(HistoricalGrievance.resolution_actor)
        .all()
    )
    actor_breakdown = {str(actor or "UNKNOWN"): int(cnt) for actor, cnt in actor_rows}
    filtered_total = sum(actor_breakdown.values())

    query = base_query
    if resolution_actor and resolution_actor.strip().upper() not in {"", "ALL"}:
        query = query.filter(HistoricalGrievance.resolution_actor == resolution_actor.strip())

    matching_count = query.count()
    rows = query.order_by(HistoricalGrievance.grievance_id).limit(limit).all()
    return {
        "count": len(rows),
        "total": matching_count,
        "filtered_total": filtered_total,
        "actor_breakdown": actor_breakdown,
        "history": [
            {
                "grievance_id": r.grievance_id,
                "complaint_text": r.complaint_text,
                "category_id": r.category_id,
                "category": r.category,
                "subcategory": r.subcategory,
                "department_id": r.department_id,
                "broad_location_taluka": r.broad_location_taluka,
                "broad_location_locality": r.broad_location_locality,
                "submission_date": r.submission_date,
                "resolution_date": r.resolution_date,
                "duration_days": _calc_history_duration_days(r.submission_date, r.resolution_date),
                "status": r.status,
                "resolution_text": r.resolution_text,
                "citizen_feedback": r.citizen_feedback,
                "priority": r.priority,
                "sla_days": r.sla_days,
                "sensitive": r.sensitive,
                "identity_hiding": r.identity_hiding,
                "resolution_actor": r.resolution_actor,
                "ai_auto_closed": r.ai_auto_closed,
                "data_origin": r.data_origin,
            }
            for r in rows
        ],
    }


@app.get("/api/audit-logs")
def list_audit_logs(
    ticket_id: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """View AI_SYSTEM and HUMAN_OFFICER audit trail records."""
    query = db.query(AuditLog)
    if ticket_id:
        query = query.filter(AuditLog.ticket_id == ticket_id)
    rows = query.order_by(AuditLog.id.desc()).limit(limit).all()
    return {
        "count": len(rows),
        "audit_logs": [_serialize_audit_log(a) for a in rows],
    }


# ---------------------------------------------------------------------------
# Extension 01: Live Policy Packs, Validation Logs, Batch Eval & Answers
# ---------------------------------------------------------------------------

@app.get("/api/policies/state")
def get_policy_state(db: Session = Depends(get_db)) -> dict[str, Any]:
    active_ver = get_active_policy_version(db)
    versions = db.query(PolicyVersion).order_by(PolicyVersion.version_id.asc()).all()
    logs = db.query(PolicyVersionLog).order_by(PolicyVersionLog.id.desc()).limit(30).all()
    fields = get_active_field_defs(db, active_ver)
    rules = (
        db.query(LocalRule)
        .filter(LocalRule.version_id == active_ver)
        .order_by(LocalRule.category_id.asc(), LocalRule.taluka.asc())
        .all()
    )
    return {
        "active_version": active_ver,
        "available_presets": [
            "V1",
            "V2",
            "V3",
            "V4",
            "invalid_V3/duplicate_id.csv",
            "invalid_V3/unknown_department.csv",
            "invalid_V3/unknown_field.csv",
            "invalid_V3/unsafe_closure.csv",
        ],
        "versions": [
            {
                "version_id": v.version_id,
                "is_active": bool(v.is_active),
                "activated_at": v.activated_at.isoformat() if v.activated_at else None,
                "source_label": v.source_label,
                "department_count": v.department_count,
                "category_count": v.category_count,
                "field_count": v.field_count,
                "local_rule_count": v.local_rule_count,
            }
            for v in versions
        ],
        "fields": fields,
        "local_rules_count": len(rules),
        "local_rules_sample": [
            {
                "category_id": r.category_id,
                "taluka": r.taluka,
                "department_id": r.department_id,
                "sla_days": r.sla_days,
                "require_review": bool(r.require_review),
            }
            for r in rules[:40]
        ],
        "version_logs": [
            {
                "id": lg.id,
                "version_id": lg.version_id,
                "source_label": lg.source_label,
                "action": lg.action,
                "status": lg.status,
                "error_row": lg.error_row,
                "error_cause": lg.error_cause,
                "details": json.loads(lg.details_json) if lg.details_json else None,
                "timestamp": lg.timestamp.isoformat() if lg.timestamp else None,
            }
            for lg in logs
        ],
    }


@app.post("/api/policies/activate")
def activate_live_policy(
    payload: PolicyActivateRequest,
    claims: dict[str, Any] | None = Depends(_get_auth_claims),
    db: Session = Depends(get_db),
):
    _require_officer_claims(claims, db, action_label="activate-policy")
    if payload.pack_name:
        try:
            res = activate_preset_pack(
                db,
                pack_name=payload.pack_name,
                invalid_override_file=payload.invalid_override_file,
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
    elif (
        payload.version_id
        and payload.department_csv
        and payload.category_csv
        and payload.fields_csv is not None
        and payload.local_rules_csv is not None
    ):
        res = activate_policy_bundle(
            db,
            version_id=payload.version_id,
            department_csv=payload.department_csv,
            category_csv=payload.category_csv,
            fields_csv=payload.fields_csv,
            local_rules_csv=payload.local_rules_csv,
        )
    else:
        raise HTTPException(
            status_code=400,
            detail="Provide either pack_name (e.g. V2, invalid_V3/duplicate_id.csv) or all 4 CSV payloads.",
        )

    if not res.get("ok"):
        return JSONResponse(
            status_code=400,
            content={
                **res,
                "detail": res.get("error", {}).get("message") or "Policy validation failed.",
            },
        )
    _ensure_demo_officers(db)
    try:
        from app.seed import seed_extended_precedents

        seed_extended_precedents(db)
    except Exception:
        pass
    return res


@app.get("/api/memory/stats")
def memory_stats() -> dict[str, Any]:
    """Return active Case Memory (FAISS) statistics and source breakdown."""
    from app.agents.memory_rag import get_case_memory_stats

    try:
        return get_case_memory_stats()
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post("/api/memory/rebuild")
def memory_rebuild(
    claims: dict[str, Any] | None = Depends(_get_auth_claims),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Rebuild FAISS Case Memory index from base CSV, extended pack CSV, and verified non-sensitive live tickets."""
    _require_officer_claims(claims, db, action_label="memory-rebuild")
    from app.agents.memory_rag import rebuild_case_memory_index
    from app.seed import seed_extended_precedents

    ext_seeded = seed_extended_precedents(db)
    stats = rebuild_case_memory_index(db=db, include_live=True)
    return {
        "ok": True,
        "extended_rows_seeded": ext_seeded,
        **stats,
    }


@app.post("/api/policies/evaluate-cases")
def evaluate_policy_test_cases(
    payload: PolicyEvaluateCasesRequest,
    claims: dict[str, Any] | None = Depends(_get_auth_claims),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    _require_officer_claims(claims, db, action_label="evaluate-policy-cases")
    return evaluate_policy_cases(
        db,
        version_pack=payload.version_pack,
        limit=payload.limit,
        demo_date=payload.demo_date,
    )


@app.post("/api/grievances/{ticket_id}/answers")
def submit_followup_answers(
    ticket_id: str,
    payload: FollowUpAnswersRequest,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Allow citizen to supply only missing/invalid dynamic fields on an open ticket without starting over."""
    grievance = db.query(Grievance).filter(Grievance.ticket_id == ticket_id).first()
    if grievance is None:
        raise HTTPException(status_code=404, detail=f"Ticket {ticket_id} not found")

    try:
        existing_ans = json.loads(grievance.answers_json or "{}")
        if not isinstance(existing_ans, dict):
            existing_ans = {}
    except Exception:
        existing_ans = {}

    if isinstance(payload.answers_json, str):
        try:
            incoming = json.loads(payload.answers_json)
            if not isinstance(incoming, dict):
                raise ValueError("answers_json must be a JSON object")
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Invalid JSON answers: {exc}") from exc
    else:
        incoming = dict(payload.answers_json)

    merged_answers = {**existing_ans, **incoming}
    active_ver = get_active_policy_version(db)
    eff = resolve_effective_policy(
        db, category_id=grievance.category_id, taluka=grievance.taluka, version_id=active_ver
    )
    field_map = {f["field_id"]: f for f in get_active_field_defs(db, active_ver)}
    val = validate_answers_against_fields(
        merged_answers, "|".join(eff["required_fields"]), field_map
    )

    now_eff = get_effective_now(db)
    grievance.answers_json = json.dumps(val["answers"], ensure_ascii=False)
    grievance.missing_fields_json = json.dumps(val["missing_fields"], ensure_ascii=False)
    grievance.last_citizen_reply_at = now_eff
    grievance.citizen_reminder_sent_at = None

    db.add(
        AuditLog(
            ticket_id=ticket_id,
            actor="CITIZEN",
            model="dynamic-schema-followup",
            confidence=1.0,
            timestamp=now_eff,
            reasoning=(
                f"Citizen submitted follow-up fields on same ID {ticket_id}: {list(incoming.keys())}. "
                f"Remaining missing/invalid: {[m['field_id'] for m in val['missing_fields']]}."
            ),
            action_type="CITIZEN_FOLLOWUP_ANSWERS",
        )
    )
    db.commit()
    db.refresh(grievance)
    return {
        "ticket": _serialize_single_grievance(db, grievance, include_pii=True),
        "valid": val["valid"],
        "missing_fields": val["missing_fields"],
    }


def _load_ticket_chat_messages(db: Session, ticket_id: str) -> list[dict[str, Any]]:
    rows = (
        db.query(AuditLog)
        .filter(
            AuditLog.ticket_id == ticket_id,
            AuditLog.action_type.in_(
                ["CITIZEN_CHAT_FOLLOWUP", "CITIZEN_CHAT_REPLY", "OFFICER_CHAT_UPDATE"]
            ),
        )
        .order_by(AuditLog.timestamp.asc(), AuditLog.id.asc())
        .all()
    )
    out: list[dict[str, Any]] = []
    for r in rows:
        role = "user" if r.action_type == "CITIZEN_CHAT_FOLLOWUP" else "assistant"
        model_str = str(r.model or "en")
        lang = model_str.split("|")[-1] if "|" in model_str else model_str
        if lang not in {"en", "mr", "hi"}:
            lang = "en"
        out.append(
            {
                "id": r.id,
                "role": role,
                "actor": r.actor,
                "action_type": r.action_type,
                "text": r.reasoning or "",
                "language": lang,
                "timestamp": r.timestamp.isoformat() if r.timestamp else None,
            }
        )
    return out


@app.get("/api/grievances/{ticket_id}/chat")
def get_ticket_chat_history(
    ticket_id: str,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Return follow-up conversation messages scoped strictly to one grievance ticket."""
    grievance = db.query(Grievance).filter(Grievance.ticket_id == ticket_id).first()
    if grievance is None:
        raise HTTPException(status_code=404, detail=f"Ticket {ticket_id} not found")
    return {
        "ticket_id": ticket_id,
        "messages": _load_ticket_chat_messages(db, ticket_id),
    }


@app.post("/api/grievances/{ticket_id}/chat")
def post_ticket_chat_message(
    ticket_id: str,
    payload: TicketChatRequest,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Append a citizen follow-up message/attachment directly onto an existing ticket."""
    grievance = db.query(Grievance).filter(Grievance.ticket_id == ticket_id).first()
    if grievance is None:
        raise HTTPException(status_code=404, detail=f"Ticket {ticket_id} not found")

    if not (payload.message or "").strip() and not payload.audio_base64 and not payload.attachments and not payload.image_base64:
        raise HTTPException(status_code=400, detail="Please provide a message, voice note, or attachment.")

    now_eff = get_effective_now(db)
    serialized = _serialize_single_grievance(db, grievance, include_pii=True)
    updated_details: list[str] = []

    try:
        existing_atts = json.loads(grievance.attachments_json or "[]")
        if not isinstance(existing_atts, list):
            existing_atts = []
    except Exception:
        existing_atts = []

    if payload.attachments:
        existing_names = {str(a.get("name") or "") for a in existing_atts if isinstance(a, dict)}
        for att in payload.attachments:
            dumped = att.model_dump()
            if dumped.get("name") not in existing_names:
                existing_atts.append(dumped)
                existing_names.add(str(dumped.get("name") or ""))
        updated_details.append(f"attached {len(payload.attachments)} file(s)")

    if payload.image_base64:
        vr = verify_grievance_image(
            db=db,
            category_id=grievance.category_id or "C028",
            description=grievance.description or grievance.raw_input or payload.message,
            image_base64=payload.image_base64,
            image_mime_type=payload.image_mime_type,
        )
        existing_atts.append(
            {
                "name": f"followup_photo_{now_eff.strftime('%H%M%S')}",
                "type": "image/verification",
                "size": 0,
                "note": (
                    f"{'ADVISORY MATCH' if vr['verified'] else 'ADVISORY FLAG (HUMAN REVIEW)'}: "
                    f"{vr['detected_subject']} ({vr['confidence']:.0%})"
                ),
            }
        )
        updated_details.append("updated photo verification evidence")

    if updated_details:
        grievance.attachments_json = json.dumps(existing_atts, ensure_ascii=False)

    ticket_context = {
        "ticket_id": serialized["ticket_id"],
        "status": serialized["status"],
        "approval_label": serialized.get("approval_label"),
        "category": serialized.get("category"),
        "department_id": serialized.get("department_id"),
        "department_name": serialized.get("department_name"),
        "assignee": serialized.get("assignee"),
        "escalation_level": serialized.get("escalation_level"),
        "escalation_owner": serialized.get("escalation_owner"),
        "level_deadline_at": serialized.get("level_deadline_at"),
        "sla_deadline": serialized.get("sla_deadline"),
        "location": grievance.location,
        "taluka": grievance.taluka,
        "description": grievance.description,
        "missing_fields": serialized.get("missing_fields") or [],
        "resolution_text": serialized.get("resolution_text"),
    }

    pref_lang_clean = (payload.language or "").strip().lower()
    if pref_lang_clean in {"", "auto", "detect"}:
        pref_lang_clean = (grievance.language or "en")[:2]
    else:
        pref_lang_clean = pref_lang_clean.split("-")[0][:2]

    reply_res = reply_to_ticket_followup(
        ticket_context=ticket_context,
        message=payload.message,
        preferred_lang=pref_lang_clean,
        audio_base64=payload.audio_base64,
        audio_mime_type=payload.audio_mime_type,
        history=payload.history,
        updated_details=updated_details or None,
    )

    if reply_res.get("security_flags"):
        try:
            existing_flags = json.loads(grievance.security_flags_json or "[]")
            if not isinstance(existing_flags, list):
                existing_flags = []
        except Exception:
            existing_flags = []
        existing_flags.extend(reply_res["security_flags"])
        grievance.security_flags_json = json.dumps(existing_flags, ensure_ascii=False)
        db.add(
            AuditLog(
                ticket_id=ticket_id,
                actor=AI_SYSTEM_ACTOR,
                model="prompt-injection-classifier",
                confidence=1.0,
                timestamp=now_eff,
                reasoning="Untrusted instruction text neutralized in citizen follow-up chat on existing ticket.",
                action_type="ADVERSARIAL_INPUT_GUARD",
            )
        )

    grievance.last_citizen_reply_at = now_eff
    grievance.citizen_reminder_sent_at = None

    user_msg = reply_res["user_message"]
    assistant_msg = reply_res["assistant_reply"]
    lang = reply_res["language"]
    used_model = reply_res["model_used"]

    db.add(
        AuditLog(
            ticket_id=ticket_id,
            actor="CITIZEN",
            model=lang,
            confidence=1.0,
            timestamp=now_eff,
            reasoning=user_msg,
            action_type="CITIZEN_CHAT_FOLLOWUP",
        )
    )
    db.add(
        AuditLog(
            ticket_id=ticket_id,
            actor=AI_SYSTEM_ACTOR,
            model=f"{used_model}|{lang}",
            confidence=1.0,
            timestamp=now_eff,
            reasoning=assistant_msg,
            action_type="CITIZEN_CHAT_REPLY",
        )
    )
    db.commit()
    db.refresh(grievance)

    tts_res = {"audio_base64": None, "mime_type": None}

    return {
        "ticket": _serialize_single_grievance(db, grievance, include_pii=True),
        "user_message": user_msg,
        "spoken_transcript": reply_res.get("spoken_transcript") or "",
        "assistant_reply": assistant_msg,
        "language": lang,
        "messages": _load_ticket_chat_messages(db, ticket_id),
        "reply_audio_base64": tts_res.get("audio_base64"),
        "reply_audio_mime_type": tts_res.get("mime_type"),
        "tts_deferred": bool(payload.voice_reply or payload.audio_base64),
    }


# ---------------------------------------------------------------------------
# Extension 03: Multi-Department Tasks, Dependencies & Hand-Off Loop Guard
# ---------------------------------------------------------------------------

@app.get("/api/grievances/{ticket_id}/tasks")
def get_ticket_tasks(ticket_id: str, db: Session = Depends(get_db)) -> dict[str, Any]:
    grievance = db.query(Grievance).filter(Grievance.ticket_id == ticket_id).first()
    if grievance is None:
        raise HTTPException(status_code=404, detail=f"Ticket {ticket_id} not found")
    tasks = (
        db.query(GrievanceTask)
        .filter(GrievanceTask.ticket_id == ticket_id)
        .order_by(GrievanceTask.created_at.asc())
        .all()
    )
    transfers = (
        db.query(TaskTransferLog)
        .filter(TaskTransferLog.ticket_id == ticket_id)
        .order_by(TaskTransferLog.id.asc())
        .all()
    )
    dept_map = {d.department_id: d for d in db.query(Department).all()}
    return {
        "ticket_id": ticket_id,
        "tasks": [serialize_task(t, dept_map) for t in tasks],
        "transfer_history": [
            {
                "id": tr.id,
                "task_id": tr.task_id,
                "from_department_id": tr.from_department_id,
                "from_department_name": dept_map[tr.from_department_id].department_name if tr.from_department_id in dept_map else tr.from_department_id,
                "to_department_id": tr.to_department_id,
                "to_department_name": dept_map[tr.to_department_id].department_name if tr.to_department_id in dept_map else tr.to_department_id,
                "reason": tr.reason,
                "progress_made": bool(tr.progress_made),
                "actor": tr.actor,
                "blocked_loop": bool(tr.blocked_loop),
                "timestamp": tr.timestamp.isoformat() if tr.timestamp else None,
            }
            for tr in transfers
        ],
    }


@app.post("/api/grievances/{ticket_id}/tasks")
def create_ticket_tasks(
    ticket_id: str,
    payload: CreateTasksRequest,
    claims: dict[str, Any] | None = Depends(_get_auth_claims),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    _require_officer_claims(claims, db, action_label="create-linked-tasks", ticket_id=ticket_id)
    grievance = db.query(Grievance).filter(Grievance.ticket_id == ticket_id).first()
    if grievance is None:
        raise HTTPException(status_code=404, detail=f"Ticket {ticket_id} not found")
    _require_ticket_dept_scope(claims, db, grievance)

    if payload.preset == "burst_pipe_multi_team":
        specs = [
            {
                "key": "pipe_repair",
                "title": "Water Supply: Repair burst pipe and shut off leak",
                "owner_department_id": "D002",
                "deadline_hours": 24,
            },
            {
                "key": "light_inspect",
                "title": "Electricity: Inspect damaged streetlight in parallel",
                "owner_department_id": "D005",
                "deadline_hours": 24,
            },
            {
                "key": "road_repair",
                "title": "Public Works: Repair damaged road (waits for pipe fix)",
                "owner_department_id": "D001",
                "depends_on_key": "pipe_repair",
                "deadline_hours": 72,
            },
        ]
    else:
        specs = [t.model_dump() for t in payload.tasks]
    if not specs:
        raise HTTPException(status_code=400, detail="Provide tasks list or preset='burst_pipe_multi_team'.")

    created = create_linked_tasks(db, ticket=grievance, tasks_spec=specs, actor=payload.officer_name)
    db.commit()
    dept_map = {d.department_id: d for d in db.query(Department).all()}
    return {
        "ticket": _serialize_single_grievance(db, grievance, include_pii=True),
        "created_tasks": [serialize_task(t, dept_map) for t in created],
    }


@app.patch("/api/tasks/{task_id}/status")
def patch_task_status(
    task_id: str,
    payload: UpdateTaskStatusRequest,
    claims: dict[str, Any] | None = Depends(_get_auth_claims),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    task = db.query(GrievanceTask).filter(GrievanceTask.task_id == task_id).first()
    if task is None:
        raise HTTPException(status_code=404, detail=f"Task {task_id} not found")
    _require_officer_claims(claims, db, action_label="update-task-status", ticket_id=task.ticket_id)
    officer_dept = _get_officer_dept_scope(claims)
    if officer_dept and task.owner_department_id != officer_dept:
        raise HTTPException(
            status_code=403,
            detail=f"Task {task.task_id} belongs to department {task.owner_department_id}; your session ({officer_dept}) cannot alter it.",
        )
    try:
        res = update_task_status(
            db, task=task, new_status=payload.status, notes=payload.notes, actor=payload.officer_name
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    db.commit()
    dept_map = {d.department_id: d for d in db.query(Department).all()}
    grievance = db.query(Grievance).filter(Grievance.ticket_id == task.ticket_id).first()
    return {
        "task": serialize_task(task, dept_map),
        "unblocked_task_ids": res["unblocked_task_ids"],
        "ticket": _serialize_single_grievance(db, grievance, include_pii=True) if grievance else None,
    }


@app.post("/api/tasks/{task_id}/transfer")
def post_task_transfer(
    task_id: str,
    payload: TransferTaskRequest,
    claims: dict[str, Any] | None = Depends(_get_auth_claims),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    task = db.query(GrievanceTask).filter(GrievanceTask.task_id == task_id).first()
    if task is None:
        raise HTTPException(status_code=404, detail=f"Task {task_id} not found")
    _require_officer_claims(claims, db, action_label="transfer-task", ticket_id=task.ticket_id)
    officer_dept = _get_officer_dept_scope(claims)
    if officer_dept and task.owner_department_id != officer_dept:
        raise HTTPException(
            status_code=403,
            detail=f"Task {task.task_id} belongs to department {task.owner_department_id}; your session ({officer_dept}) cannot transfer it.",
        )
    try:
        res = transfer_task_with_loop_guard(
            db,
            task=task,
            to_department_id=payload.to_department_id,
            reason=payload.reason,
            progress_made=payload.progress_made,
            actor=payload.officer_name,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    db.commit()
    dept_map = {d.department_id: d for d in db.query(Department).all()}
    grievance = db.query(Grievance).filter(Grievance.ticket_id == task.ticket_id).first()
    return {
        **res,
        "task": serialize_task(task, dept_map),
        "ticket": _serialize_single_grievance(db, grievance, include_pii=True) if grievance else None,
    }


# ---------------------------------------------------------------------------
# Extension 04: Field Repair Anti-Spoofing Verification
# ---------------------------------------------------------------------------

@app.post("/api/grievances/{ticket_id}/submit-repair")
def submit_repair_verification(
    ticket_id: str,
    payload: SubmitRepairRequest,
    claims: dict[str, Any] | None = Depends(_get_auth_claims),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    _require_officer_claims(claims, db, action_label="submit-repair", ticket_id=ticket_id)
    grievance = db.query(Grievance).filter(Grievance.ticket_id == ticket_id).first()
    if grievance is None:
        raise HTTPException(status_code=404, detail=f"Ticket {ticket_id} not found")
    _require_ticket_dept_scope(claims, db, grievance)

    if payload.after_image_base64 or payload.officer_note:
        incomplete = list_incomplete_tasks(db, ticket_id)
        # Note: verification report can still run and store findings, but closure remains locked if tasks open!
        report = verify_repair_evidence(
            db,
            ticket=grievance,
            after_image_base64=payload.after_image_base64,
            after_mime_type=payload.after_mime_type,
            before_image_base64=payload.before_image_base64,
            before_mime_type=payload.before_mime_type,
            officer_note=payload.officer_note,
        )
    else:
        raise HTTPException(status_code=400, detail="Provide an after-repair photo or officer field note.")

    now_eff = get_effective_now(db)
    grievance.repair_verification_json = json.dumps(report, ensure_ascii=False)
    if report["requires_human_review"] and not payload.human_verified_override:
        grievance.status = "Human Review Required"
        grievance.human_intervention_required = True
        grievance.policy_gate_reason = (
            f"Repair evidence sent to Human Reviewer: "
            + "; ".join(report["suspicious"] or report["uncertain"] or [report["what_changed"]])
        )
    elif not incomplete:
        grievance.status = "Resolved"
        grievance.resolution_text = payload.officer_note.strip() or report["what_changed"]
        grievance.human_intervention_required = False
        grievance.escalation_alert_sent = False

    db.add(
        AuditLog(
            ticket_id=ticket_id,
            actor=AI_SYSTEM_ACTOR,
            model=str(report.get("model_used") or "anti-spoof-forensics"),
            confidence=float(report.get("confidence", 0.9)),
            timestamp=now_eff,
            reasoning=(
                f"Repair comparison ({report['decision']}): {report['what_changed']} | "
                f"Matched={len(report['matched'])}, Suspicious={report['suspicious']}, Uncertain={report['uncertain']}."
            ),
            action_type="REPAIR_EVIDENCE_VERIFIED" if not report["requires_human_review"] else "REPAIR_EVIDENCE_FLAGGED_HUMAN_REVIEW",
        )
    )
    cat_row = (
        db.query(CategoryMaster).filter(CategoryMaster.category_id == grievance.category_id).first()
        if grievance.category_id
        else None
    )
    if cat_row and cat_row.identity_hiding:
        record_in_app_chat_update(
            db,
            ticket_id=grievance.ticket_id,
            actor="HUMAN_OFFICER" if not report["requires_human_review"] else "AI_SYSTEM",
            language=grievance.language,
            channel_tag="identity-protected-repair",
            timestamp=now_eff,
            message=(
                f"Complaint Update ({grievance.ticket_id}): Status is now '{grievance.status}'. "
                f"{payload.officer_note.strip() or report['what_changed']}"
            ),
        )
    db.commit()
    db.refresh(grievance)
    return {
        "ticket": _serialize_single_grievance(db, grievance, include_pii=True),
        "verification": report,
        "incomplete_tasks_blocking_closure": [t.task_id for t in incomplete],
    }


# ---------------------------------------------------------------------------
# Extension 05: Unfinished Draft Save/Resume + Manual Scheduler Tick
# ---------------------------------------------------------------------------

@app.post("/api/drafts")
def save_citizen_draft(payload: DraftSaveRequest, db: Session = Depends(get_db)) -> dict[str, Any]:
    now_eff = get_effective_now(db)
    draft_id = (payload.draft_id or "").strip() or f"DRF-{uuid.uuid4().hex[:8].upper()}"
    row = db.query(IntakeDraftSession).filter(IntakeDraftSession.draft_id == draft_id).first()
    if row is None:
        row = IntakeDraftSession(
            draft_id=draft_id,
            user_email=(payload.user_email or "").strip().lower() or None,
            messages_json=json.dumps(payload.messages, ensure_ascii=False),
            draft_json=json.dumps(payload.draft, ensure_ascii=False),
            answers_json=json.dumps(payload.answers, ensure_ascii=False),
            attachments_meta_json=json.dumps(payload.attachments_meta, ensure_ascii=False),
            status="OPEN",
            last_citizen_reply_at=now_eff,
            created_at=now_eff,
            updated_at=now_eff,
        )
        db.add(row)
    else:
        row.user_email = (payload.user_email or row.user_email or "").strip().lower() or None
        row.messages_json = json.dumps(payload.messages, ensure_ascii=False)
        row.draft_json = json.dumps(payload.draft, ensure_ascii=False)
        row.answers_json = json.dumps(payload.answers, ensure_ascii=False)
        row.attachments_meta_json = json.dumps(payload.attachments_meta, ensure_ascii=False)
        row.last_citizen_reply_at = now_eff
        row.reminder_sent_at = None
        row.updated_at = now_eff
    db.commit()
    return {
        "draft_id": row.draft_id,
        "status": row.status,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


@app.get("/api/drafts")
def list_citizen_drafts(
    user_email: str | None = Query(default=None),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    q = db.query(IntakeDraftSession).filter(IntakeDraftSession.status == "OPEN")
    if user_email and user_email.strip():
        q = q.filter(IntakeDraftSession.user_email == user_email.strip().lower())
    rows = q.order_by(IntakeDraftSession.updated_at.desc()).limit(20).all()
    return {
        "count": len(rows),
        "drafts": [
            {
                "draft_id": r.draft_id,
                "user_email": r.user_email,
                "messages": json.loads(r.messages_json or "[]"),
                "draft": json.loads(r.draft_json or "{}"),
                "answers": json.loads(r.answers_json or "{}"),
                "attachments_meta": json.loads(r.attachments_meta_json or "[]"),
                "reminder_sent_at": r.reminder_sent_at.isoformat() if r.reminder_sent_at else None,
                "flagged_for_human_at": r.flagged_for_human_at.isoformat() if r.flagged_for_human_at else None,
                "updated_at": r.updated_at.isoformat() if r.updated_at else None,
            }
            for r in rows
        ],
    }


@app.delete("/api/drafts/{draft_id}")
def delete_citizen_draft(draft_id: str, db: Session = Depends(get_db)) -> dict[str, Any]:
    row = db.query(IntakeDraftSession).filter(IntakeDraftSession.draft_id == draft_id).first()
    if row:
        db.delete(row)
        db.commit()
    return {"ok": True, "draft_id": draft_id}


# ---------------------------------------------------------------------------
# Extension 06 & 07: Simulated Clock, Escalation Tick, Unified Timeline & Inspections
# ---------------------------------------------------------------------------

@app.get("/api/clock")
def get_clock_state_api(db: Session = Depends(get_db)) -> dict[str, Any]:
    return get_clock_status(db)


@app.post("/api/clock")
def update_clock_state_api(
    payload: ClockControlRequest,
    claims: dict[str, Any] | None = Depends(_get_auth_claims),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    _require_officer_claims(claims, db, action_label="clock-control")
    act = (payload.action or "").strip().lower()
    if act == "advance":
        clock_state = advance_clock(db, hours=float(payload.hours or 0))
    elif act == "set":
        if not payload.iso_or_date:
            raise HTTPException(status_code=400, detail="iso_or_date required for action='set'.")
        clock_state = set_clock(db, payload.iso_or_date)
    elif act == "reset":
        clock_state = reset_clock(db)
    else:
        raise HTTPException(status_code=400, detail="action must be 'advance', 'set', or 'reset'.")

    tick = evaluate_deadlines_and_silence(db)
    return {"clock": clock_state, "tick_result": tick}


@app.post("/api/scheduler/tick")
def run_scheduler_tick(
    claims: dict[str, Any] | None = Depends(_get_auth_claims),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    _require_officer_claims(claims, db, action_label="scheduler-tick")
    return evaluate_deadlines_and_silence(db)


@app.get("/api/grievances/{ticket_id}/timeline")
def get_ticket_unified_timeline(
    ticket_id: str,
    claims: dict[str, Any] | None = Depends(_get_auth_claims),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Complete audit, policy, task-transfer, and escalation timeline under ONE ticket_id."""
    grievance = db.query(Grievance).filter(Grievance.ticket_id == ticket_id).first()
    if grievance is None:
        raise HTTPException(status_code=404, detail=f"Ticket {ticket_id} not found")

    is_officer = bool(claims and claims.get("role") == "officer")
    audits = (
        db.query(AuditLog)
        .filter(AuditLog.ticket_id == ticket_id)
        .order_by(AuditLog.timestamp.asc(), AuditLog.id.asc())
        .all()
    )
    transfers = (
        db.query(TaskTransferLog)
        .filter(TaskTransferLog.ticket_id == ticket_id)
        .order_by(TaskTransferLog.timestamp.asc(), TaskTransferLog.id.asc())
        .all()
    )
    receipts = (
        db.query(WebhookReceipt)
        .filter(WebhookReceipt.ticket_id == ticket_id)
        .order_by(WebhookReceipt.timestamp.asc(), WebhookReceipt.id.asc())
        .all()
    )
    return {
        "ticket": _serialize_single_grievance(db, grievance, include_pii=is_officer),
        "audit_timeline": [_serialize_audit_log(a) for a in audits],
        "transfer_timeline": [
            {
                "id": tr.id,
                "task_id": tr.task_id,
                "from_department_id": tr.from_department_id,
                "to_department_id": tr.to_department_id,
                "reason": tr.reason,
                "progress_made": bool(tr.progress_made),
                "blocked_loop": bool(tr.blocked_loop),
                "timestamp": tr.timestamp.isoformat() if tr.timestamp else None,
            }
            for tr in transfers
        ],
        "notifications_timeline": [
            {
                "id": w.id,
                "channel": w.channel,
                "webhook_id": _mask_pii_in_text(w.webhook_id),
                "timestamp": w.timestamp.isoformat() if w.timestamp else None,
            }
            for w in receipts
        ],
    }


@app.post("/api/hotspots/approve-inspection")
def approve_preventive_inspection(
    payload: HotspotApproveRequest,
    claims: dict[str, Any] | None = Depends(_get_auth_claims),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Approve an Extension 06 proposed preventive infrastructure inspection as a tracked work order."""
    _require_officer_claims(claims, db, action_label="approve-preventive-inspection")
    now_eff = get_effective_now(db)
    wo_id = f"WO-PREV-{uuid.uuid4().hex[:6].upper()}"
    candidate_anchor = payload.cited_case_ids[0] if payload.cited_case_ids else None
    anchor_ticket_id = (
        candidate_anchor
        if (candidate_anchor and db.query(Grievance.ticket_id).filter(Grievance.ticket_id == candidate_anchor).first())
        else None
    )

    wo_payload = {
        "work_order_id": wo_id,
        "type": "PREVENTIVE_ROOT_CAUSE_INSPECTION",
        "taluka": payload.taluka,
        "locality": payload.locality,
        "domain_label": payload.domain_label,
        "cited_case_ids": payload.cited_case_ids,
        "notes": payload.notes,
        "approved_by": payload.officer_name,
        "created_at": now_eff.isoformat(),
    }
    db.add(
        WebhookReceipt(
            ticket_id=anchor_ticket_id,
            webhook_id=f"MOCK-PREVENTIVE-{payload.taluka.upper()}",
            channel="PREVENTIVE_INSPECTION_WO",
            payload=json.dumps(wo_payload, ensure_ascii=False),
            timestamp=now_eff,
        )
    )
    db.add(
        AuditLog(
            ticket_id=anchor_ticket_id,
            actor="HUMAN_OFFICER",
            model="root-cause-hotspot-analyzer",
            confidence=1.0,
            timestamp=now_eff,
            reasoning=(
                f"{payload.officer_name} approved preventive inspection {wo_id} for {payload.domain_label or 'infrastructure'} "
                f"in {payload.locality or payload.taluka} (cited={payload.cited_case_ids}). {payload.notes}"
            ),
            action_type="PREVENTIVE_INSPECTION_APPROVED",
        )
    )
    db.commit()
    return {"ok": True, "work_order": wo_payload}


FRONTEND_DIST_DIR = BACKEND_DIR.parent / "frontend" / "dist"
if (FRONTEND_DIST_DIR / "index.html").exists():
    assets_dir = FRONTEND_DIST_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="frontend-assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_frontend_spa(full_path: str):
        if full_path.startswith("api/") or full_path == "api":
            raise HTTPException(status_code=404, detail="API route not found")
        candidate = (FRONTEND_DIST_DIR / full_path).resolve()
        if full_path and candidate.is_file() and FRONTEND_DIST_DIR.resolve() in candidate.parents:
            return FileResponse(str(candidate))
        return FileResponse(str(FRONTEND_DIST_DIR / "index.html"))
