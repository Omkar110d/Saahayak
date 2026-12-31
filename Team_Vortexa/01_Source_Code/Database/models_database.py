"""SQLite database setup and SQLAlchemy ORM models for the grievance backend."""

from __future__ import annotations

import json
import os
import socket
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    create_engine,
    inspect,
    text,
)
from sqlalchemy.orm import declarative_base, relationship, sessionmaker

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
load_dotenv(BASE_DIR / ".env", override=False)

DEFAULT_DB_PATH = BASE_DIR / "grievances.db"
DATABASE_URL = (os.getenv("DATABASE_URL") or "").strip() or f"sqlite:///{DEFAULT_DB_PATH}"
if DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = "postgresql+psycopg2://" + DATABASE_URL[len("postgres://") :]
elif DATABASE_URL.startswith("postgresql://"):
    DATABASE_URL = "postgresql+psycopg2://" + DATABASE_URL[len("postgresql://") :]

def _pg_connect_args(db_url: str) -> dict[str, str]:
    """Resolve IPv4 via DNS-over-HTTPS fallback if local hotspot DNS refuses deep CNAME lookups."""
    parsed = urllib.parse.urlsplit(db_url)
    host = parsed.hostname
    port = parsed.port or 5432
    if not host or "hostaddr=" in (parsed.query or ""):
        return {}
    try:
        socket.getaddrinfo(host, port, socket.AF_INET)
        return {}
    except socket.gaierror:
        pass

    for doh_url, headers in (
        (f"https://dns.google/resolve?name={urllib.parse.quote(host)}&type=A", {}),
        (
            f"https://cloudflare-dns.com/dns-query?name={urllib.parse.quote(host)}&type=A",
            {"Accept": "application/dns-json"},
        ),
    ):
        try:
            req = urllib.request.Request(doh_url, headers=headers)
            with urllib.request.urlopen(req, timeout=4) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            for ans in data.get("Answer") or []:
                if ans.get("type") == 1 and ans.get("data"):
                    return {"hostaddr": str(ans["data"])}
        except Exception:
            continue
    return {}


engine = create_engine(
    DATABASE_URL,
    connect_args=(
        {"check_same_thread": False}
        if DATABASE_URL.startswith("sqlite")
        else _pg_connect_args(DATABASE_URL)
    ),
    pool_pre_ping=True,
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Department(Base):
    """Synthetic department routing directory matching department_directory.csv."""

    __tablename__ = "departments"

    department_id = Column(String, primary_key=True, index=True)
    department_name = Column(String, nullable=False)
    service_scope = Column(Text, nullable=True)
    jurisdiction_type = Column(String, nullable=True)
    jurisdiction_mapping = Column(Text, nullable=True)
    contact_email_demo = Column(String, nullable=True)
    contact_channel = Column(String, nullable=True)
    mock_webhook_id = Column(String, nullable=True)
    is_real_contact = Column(Boolean, default=False)
    notes = Column(Text, nullable=True)
    active_in_version = Column(Boolean, default=True)


class CategoryMaster(Base):
    """Grievance category & policy master matching grievance_category_master.csv."""

    __tablename__ = "category_master"

    category_id = Column(String, primary_key=True, index=True)
    category = Column(String, nullable=False)
    subcategory = Column(String, nullable=False)
    responsible_department_id = Column(
        String, ForeignKey("departments.department_id"), nullable=False, index=True
    )
    responsible_department = Column(String, nullable=False)
    default_assignee = Column(String, nullable=True)
    sla_days = Column(Integer, nullable=False)
    sensitive = Column(Boolean, default=False)
    identity_hiding = Column(Boolean, default=False)
    default_priority = Column(String, nullable=True)
    auto_resolution_allowed = Column(Boolean, default=True)
    policy_note = Column(Text, nullable=True)
    required_fields = Column(Text, nullable=True)
    evidence_mode = Column(String, nullable=True)
    escalation_hours = Column(String, nullable=True)
    active_in_version = Column(Boolean, default=True)

    department = relationship("Department")


class HistoricalGrievance(Base):
    """Historical synthetic grievance records matching mock_grievance_history.csv."""

    __tablename__ = "historical_grievances"

    grievance_id = Column(String, primary_key=True, index=True)
    complaint_text = Column(Text, nullable=False)
    category_id = Column(
        String, ForeignKey("category_master.category_id"), nullable=False, index=True
    )
    category = Column(String, nullable=True)
    subcategory = Column(String, nullable=True)
    department_id = Column(
        String, ForeignKey("departments.department_id"), nullable=False, index=True
    )
    broad_location_taluka = Column(String, nullable=True, index=True)
    broad_location_locality = Column(String, nullable=True)
    submission_date = Column(String, nullable=True)
    resolution_date = Column(String, nullable=True)
    status = Column(String, nullable=True, index=True)
    resolution_text = Column(Text, nullable=True)
    citizen_feedback = Column(String, nullable=True)
    priority = Column(String, nullable=True)
    sla_days = Column(Integer, nullable=True)
    sensitive = Column(Boolean, default=False)
    identity_hiding = Column(Boolean, default=False)
    resolution_actor = Column(String, nullable=True)
    ai_auto_closed = Column(Boolean, default=False)
    data_origin = Column(String, nullable=True)

    category_ref = relationship("CategoryMaster")
    department_ref = relationship("Department")


class IncidentCluster(Base):
    """Cluster of related active citizen grievances."""

    __tablename__ = "incident_clusters"

    incident_id = Column(String, primary_key=True, index=True)
    root_summary = Column(Text, nullable=True)
    taluka = Column(String, nullable=True, index=True)
    category_id = Column(
        String, ForeignKey("category_master.category_id"), nullable=True, index=True
    )
    ticket_count = Column(Integer, default=1)
    holistic_priority_score = Column(Float, default=0.0)
    status = Column(String, default="OPEN", index=True)


class Grievance(Base):
    """Live citizen grievance tickets processed by the agent pipeline."""

    __tablename__ = "grievances"

    ticket_id = Column(String, primary_key=True, index=True)
    incident_id = Column(
        String, ForeignKey("incident_clusters.incident_id"), nullable=True, index=True
    )
    citizen_name = Column(String, nullable=True)
    citizen_contact = Column(String, nullable=True)
    raw_input = Column(Text, nullable=False)
    language = Column(String, default="en")
    description = Column(Text, nullable=True)
    location = Column(String, nullable=True)
    taluka = Column(String, nullable=True, index=True)
    category_id = Column(
        String, ForeignKey("category_master.category_id"), nullable=True, index=True
    )
    department_id = Column(
        String, ForeignKey("departments.department_id"), nullable=True, index=True
    )
    assignee = Column(String, nullable=True)
    urgency = Column(String, nullable=True)
    sentiment = Column(String, nullable=True)
    confidence = Column(Float, nullable=True)
    status = Column(String, default="Submitted", index=True)
    policy_gate_reason = Column(Text, nullable=True)
    retrieved_precedents = Column(Text, nullable=True)
    evidence_rationale = Column(Text, nullable=True)
    fallback_precedents_json = Column(Text, nullable=True)
    sla_deadline = Column(String, nullable=True)
    sla_days_override = Column(Integer, nullable=True)
    predicted_breach_risk = Column(Float, nullable=True)
    escalation_alert_sent = Column(Boolean, default=False)
    resolution_text = Column(Text, nullable=True)
    attachments_json = Column(Text, nullable=True)
    policy_version = Column(String, default="V1")
    answers_json = Column(Text, nullable=True)
    missing_fields_json = Column(Text, nullable=True)
    evidence_mode = Column(String, nullable=True)
    escalation_hours = Column(String, nullable=True)
    review_required = Column(Boolean, default=False)
    idempotency_key = Column(String, nullable=True, index=True)
    escalation_level = Column(Integer, default=1)
    escalation_owner = Column(String, nullable=True)
    level_deadline_at = Column(String, nullable=True)
    human_intervention_required = Column(Boolean, default=False)
    processed_triggers_json = Column(Text, nullable=True)
    last_citizen_reply_at = Column(DateTime, nullable=True)
    citizen_reminder_sent_at = Column(DateTime, nullable=True)
    repair_verification_json = Column(Text, nullable=True)
    security_flags_json = Column(Text, nullable=True)
    embedding_json = Column(Text, nullable=True)
    created_at = Column(DateTime, default=_utcnow)


class User(Base):
    """Registered Citizen or Officer account for Saahayak portal auth."""

    __tablename__ = "users"

    id = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(String, nullable=False)
    email = Column(String, nullable=False, unique=True, index=True)
    contact = Column(String, nullable=True)
    password_hash = Column(String, nullable=False)
    role = Column(String, nullable=False, default="citizen")
    department_id = Column(String, nullable=True, index=True)
    taluka = Column(String, nullable=True)
    created_at = Column(DateTime, default=_utcnow)


AI_SYSTEM_ACTOR = "AI_SYSTEM"
HUMAN_OFFICER_ACTOR = "HUMAN_OFFICER"
CITIZEN_ACTOR = "CITIZEN"


class PasswordResetCode(Base):
    """Short-lived password reset OTP codes for Sign In account recovery."""

    __tablename__ = "password_reset_codes"

    id = Column(Integer, primary_key=True, autoincrement=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    email = Column(String, nullable=False, index=True)
    role = Column(String, nullable=False)
    code_hash = Column(String, nullable=False)
    attempts = Column(Integer, default=0)
    used = Column(Boolean, default=False)
    expires_at = Column(DateTime, nullable=False)
    created_at = Column(DateTime, default=_utcnow)


class SignupOtpCode(Base):
    """Short-lived 6-digit OTP codes for verifying new Citizen Sign Up emails."""

    __tablename__ = "signup_otp_codes"

    id = Column(Integer, primary_key=True, autoincrement=True)
    email = Column(String, nullable=False, index=True)
    code_hash = Column(String, nullable=False)
    attempts = Column(Integer, default=0)
    used = Column(Boolean, default=False)
    expires_at = Column(DateTime, nullable=False)
    created_at = Column(DateTime, default=_utcnow)


class AuditLog(Base):
    """Immutable audit trail for AI and human grievance decisions."""

    __tablename__ = "audit_logs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    ticket_id = Column(
        String, ForeignKey("grievances.ticket_id"), nullable=True, index=True
    )
    actor = Column(String, nullable=False, default=AI_SYSTEM_ACTOR)
    model = Column(String, nullable=True)
    confidence = Column(Float, nullable=True)
    timestamp = Column(DateTime, default=_utcnow)
    reasoning = Column(Text, nullable=True)
    action_type = Column(String, nullable=False)


def build_audit_log(
    *,
    action_type: str,
    reasoning: str,
    actor: str = AI_SYSTEM_ACTOR,
    ticket_id: str | None = None,
    model: str | None = None,
    confidence: float | None = 1.0,
    timestamp: datetime | None = None,
) -> AuditLog:
    """Create a standardized AuditLog record with clamped confidence and reserved actor defaults."""
    norm_conf = (
        None
        if confidence is None
        else round(max(0.0, min(1.0, float(confidence))), 4)
    )
    return AuditLog(
        ticket_id=ticket_id,
        actor=actor or AI_SYSTEM_ACTOR,
        model=model,
        confidence=norm_conf,
        timestamp=timestamp or _utcnow(),
        reasoning=reasoning,
        action_type=action_type,
    )


class WebhookReceipt(Base):
    """Recorded mock webhook dispatches to departments."""

    __tablename__ = "webhook_receipts"

    id = Column(Integer, primary_key=True, autoincrement=True)
    ticket_id = Column(
        String, ForeignKey("grievances.ticket_id"), nullable=True, index=True
    )
    webhook_id = Column(String, nullable=False)
    channel = Column(String, nullable=True)
    payload = Column(Text, nullable=True)
    timestamp = Column(DateTime, default=_utcnow)


class AgentTrace(Base):
    """Local SQLite trace spans mirroring Langfuse agent-to-agent execution."""

    __tablename__ = "agent_traces"

    id = Column(Integer, primary_key=True, autoincrement=True)
    trace_id = Column(String, nullable=False, index=True)
    ticket_id = Column(
        String, ForeignKey("grievances.ticket_id"), nullable=True, index=True
    )
    langfuse_url = Column(String, nullable=True)
    step_name = Column(String, nullable=False)
    agent_name = Column(String, nullable=False)
    status = Column(String, nullable=False, default="SUCCESS")
    duration_ms = Column(Float, nullable=True)
    input_json = Column(Text, nullable=True)
    output_json = Column(Text, nullable=True)
    timestamp = Column(DateTime, default=_utcnow)


class PolicyVersion(Base):
    """Registered live policy snapshot versions (V1, V2, V3, V4, custom)."""

    __tablename__ = "policy_versions"

    version_id = Column(String, primary_key=True, index=True)
    is_active = Column(Boolean, default=False, index=True)
    activated_at = Column(DateTime, nullable=True)
    source_label = Column(String, nullable=True)
    department_count = Column(Integer, default=0)
    category_count = Column(Integer, default=0)
    field_count = Column(Integer, default=0)
    local_rule_count = Column(Integer, default=0)
    summary_json = Column(Text, nullable=True)


class PolicyVersionLog(Base):
    """Immutable log of valid and rejected live policy import attempts (PII-free)."""

    __tablename__ = "policy_version_logs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    version_id = Column(String, nullable=False, index=True)
    source_label = Column(String, nullable=True)
    action = Column(String, nullable=False)
    status = Column(String, nullable=False)
    error_row = Column(Integer, nullable=True)
    error_cause = Column(Text, nullable=True)
    details_json = Column(Text, nullable=True)
    timestamp = Column(DateTime, default=_utcnow)


class FieldDefinition(Base):
    """Dynamic complaint schema fields loaded from fields.csv per policy version."""

    __tablename__ = "field_definitions"

    id = Column(Integer, primary_key=True, autoincrement=True)
    version_id = Column(String, nullable=False, index=True)
    field_id = Column(String, nullable=False, index=True)
    prompt = Column(Text, nullable=False)
    field_type = Column(String, nullable=False)
    constraint = Column(Text, nullable=True)
    sort_order = Column(Integer, default=0)


class LocalRule(Base):
    """Exact (category_id, taluka) policy overrides from local_rules.csv."""

    __tablename__ = "local_rules"

    id = Column(Integer, primary_key=True, autoincrement=True)
    version_id = Column(String, nullable=False, index=True)
    category_id = Column(String, nullable=False, index=True)
    taluka = Column(String, nullable=False, index=True)
    department_id = Column(String, nullable=False)
    sla_days = Column(Integer, nullable=False)
    require_review = Column(Boolean, default=False)


class GrievanceTask(Base):
    """Linked multi-department task DAG under a parent grievance (Extension 03)."""

    __tablename__ = "grievance_tasks"

    task_id = Column(String, primary_key=True, index=True)
    ticket_id = Column(
        String, ForeignKey("grievances.ticket_id"), nullable=False, index=True
    )
    title = Column(Text, nullable=False)
    owner_department_id = Column(String, nullable=False)
    owner_assignee = Column(String, nullable=True)
    depends_on_task_id = Column(String, nullable=True, index=True)
    deadline = Column(String, nullable=True)
    status = Column(String, default="READY", index=True)
    transfer_count = Column(Integer, default=0)
    transfer_locked = Column(Boolean, default=False)
    escalated_owner = Column(String, nullable=True)
    progress_notes = Column(Text, nullable=True)
    created_at = Column(DateTime, default=_utcnow)
    completed_at = Column(DateTime, nullable=True)


class TaskTransferLog(Base):
    """Full department-to-department transfer audit log for loop detection."""

    __tablename__ = "task_transfer_logs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    task_id = Column(
        String, ForeignKey("grievance_tasks.task_id"), nullable=False, index=True
    )
    ticket_id = Column(String, nullable=False, index=True)
    from_department_id = Column(String, nullable=False)
    to_department_id = Column(String, nullable=False)
    reason = Column(Text, nullable=True)
    progress_made = Column(Boolean, default=False)
    actor = Column(String, nullable=True)
    blocked_loop = Column(Boolean, default=False)
    timestamp = Column(DateTime, default=_utcnow)


class PhotoFingerprint(Base):
    """Perceptual/crypto hashes and EXIF GPS/time metadata for anti-spoofing (Extension 04)."""

    __tablename__ = "photo_fingerprints"

    id = Column(Integer, primary_key=True, autoincrement=True)
    ticket_id = Column(String, nullable=True, index=True)
    role = Column(String, nullable=False, default="intake")
    sha256 = Column(String, nullable=False, index=True)
    dhash = Column(String, nullable=False, index=True)
    crop_hashes_json = Column(Text, nullable=True)
    exif_datetime = Column(String, nullable=True)
    gps_lat = Column(Float, nullable=True)
    gps_lon = Column(Float, nullable=True)
    camera_model = Column(String, nullable=True)
    created_at = Column(DateTime, default=_utcnow)


class IntakeDraftSession(Base):
    """Saved unfinished citizen report drafts for resume and silence reminders (Extension 05)."""

    __tablename__ = "intake_draft_sessions"

    draft_id = Column(String, primary_key=True, index=True)
    user_email = Column(String, nullable=True, index=True)
    messages_json = Column(Text, nullable=True)
    draft_json = Column(Text, nullable=True)
    answers_json = Column(Text, nullable=True)
    attachments_meta_json = Column(Text, nullable=True)
    status = Column(String, default="OPEN", index=True)
    last_citizen_reply_at = Column(DateTime, default=_utcnow)
    reminder_sent_at = Column(DateTime, nullable=True)
    flagged_for_human_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=_utcnow)
    updated_at = Column(DateTime, default=_utcnow)


class SystemState(Base):
    """Runtime key-value state for active policy version and simulated demo clock."""

    __tablename__ = "system_state"

    key = Column(String, primary_key=True)
    value = Column(Text, nullable=True)
    updated_at = Column(DateTime, default=_utcnow)


def _ensure_columns(table_name: str, column_defs: list[tuple[str, str]]) -> None:
    inspector = inspect(engine)
    if not inspector.has_table(table_name):
        return
    existing = {col["name"] for col in inspector.get_columns(table_name)}
    missing = [(name, sql_type) for name, sql_type in column_defs if name not in existing]
    if not missing:
        return
    with engine.begin() as conn:
        for name, sql_type in missing:
            conn.execute(text(f"ALTER TABLE {table_name} ADD COLUMN {name} {sql_type}"))


def init_db() -> None:
    """Create all DB tables if they do not exist and apply safe column migrations."""
    Base.metadata.create_all(bind=engine)
    bool_default_true = "BOOLEAN DEFAULT TRUE" if engine.dialect.name != "sqlite" else "BOOLEAN DEFAULT 1"
    bool_default_false = "BOOLEAN DEFAULT FALSE" if engine.dialect.name != "sqlite" else "BOOLEAN DEFAULT 0"

    _ensure_columns("departments", [("active_in_version", bool_default_true)])
    _ensure_columns("users", [("department_id", "VARCHAR")])
    _ensure_columns(
        "category_master",
        [
            ("required_fields", "TEXT"),
            ("evidence_mode", "VARCHAR"),
            ("escalation_hours", "VARCHAR"),
            ("active_in_version", bool_default_true),
        ],
    )
    _ensure_columns(
        "grievances",
        [
            ("attachments_json", "TEXT"),
            ("policy_version", "VARCHAR DEFAULT 'V1'"),
            ("answers_json", "TEXT"),
            ("missing_fields_json", "TEXT"),
            ("evidence_mode", "VARCHAR"),
            ("escalation_hours", "VARCHAR"),
            ("review_required", bool_default_false),
            ("idempotency_key", "VARCHAR"),
            ("escalation_level", "INTEGER DEFAULT 1"),
            ("escalation_owner", "VARCHAR"),
            ("level_deadline_at", "VARCHAR"),
            ("human_intervention_required", bool_default_false),
            ("processed_triggers_json", "TEXT"),
            ("last_citizen_reply_at", "TIMESTAMP"),
            ("citizen_reminder_sent_at", "TIMESTAMP"),
            ("repair_verification_json", "TEXT"),
            ("security_flags_json", "TEXT"),
            ("sla_days_override", "INTEGER"),
            ("evidence_rationale", "TEXT"),
            ("fallback_precedents_json", "TEXT"),
            ("embedding_json", "TEXT"),
        ],
    )
    with engine.begin() as conn:
        conn.execute(
            text(
                "CREATE UNIQUE INDEX IF NOT EXISTS ix_grievances_idempotency_unique "
                "ON grievances (idempotency_key) WHERE idempotency_key IS NOT NULL"
            )
        )


def get_db():
    """FastAPI dependency yielding a SQLAlchemy session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
