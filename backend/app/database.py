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
load_dotenv(BASE_DIR / ".env", override=True)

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
    sla_deadline = Column(String, nullable=True)
    predicted_breach_risk = Column(Float, nullable=True)
    escalation_alert_sent = Column(Boolean, default=False)
    resolution_text = Column(Text, nullable=True)
    attachments_json = Column(Text, nullable=True)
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
    taluka = Column(String, nullable=True)
    created_at = Column(DateTime, default=_utcnow)


class AuditLog(Base):
    """Immutable audit trail for AI and human grievance decisions."""

    __tablename__ = "audit_logs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    ticket_id = Column(
        String, ForeignKey("grievances.ticket_id"), nullable=True, index=True
    )
    actor = Column(String, nullable=False, default="AI_SYSTEM")
    model = Column(String, nullable=True)
    confidence = Column(Float, nullable=True)
    timestamp = Column(DateTime, default=_utcnow)
    reasoning = Column(Text, nullable=True)
    action_type = Column(String, nullable=False)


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


def init_db() -> None:
    """Create all DB tables if they do not exist and apply safe column migrations."""
    Base.metadata.create_all(bind=engine)
    inspector = inspect(engine)
    if inspector.has_table("grievances"):
        cols = [col["name"] for col in inspector.get_columns("grievances")]
        if "attachments_json" not in cols:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE grievances ADD COLUMN attachments_json TEXT"))


def get_db():
    """FastAPI dependency yielding a SQLAlchemy session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
