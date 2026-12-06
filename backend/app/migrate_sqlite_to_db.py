"""Idempotent migration helper to copy tickets, users, clusters, and logs from SQLite into a shared database."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database import (  # noqa: E402
    DEFAULT_DB_PATH,
    AgentTrace,
    AuditLog,
    Department,
    Grievance,
    IncidentCluster,
    SessionLocal,
    User,
    WebhookReceipt,
    init_db,
)
from app.seed import seed_sqlite  # noqa: E402


def _normalize_target_url(raw_url: str | None) -> str | None:
    if not raw_url:
        return None
    url = raw_url.strip()
    if url.startswith("postgres://"):
        return "postgresql+psycopg2://" + url[len("postgres://") :]
    if url.startswith("postgresql://"):
        return "postgresql+psycopg2://" + url[len("postgresql://") :]
    return url


def migrate_sqlite_to_target(
    source_sqlite_path: Path,
    target_session_factory=SessionLocal,
    target_init_fn=init_db,
    target_seed_fn=seed_sqlite,
) -> dict[str, int]:
    """Copy runtime tables from a local SQLite file into the configured target DB without duplicates."""
    src_path = Path(source_sqlite_path).resolve()
    if not src_path.exists():
        raise FileNotFoundError(f"Source SQLite database not found: {src_path}")

    src_engine = create_engine(
        f"sqlite:///{src_path}", connect_args={"check_same_thread": False}
    )
    SrcSession = sessionmaker(autocommit=False, autoflush=False, bind=src_engine)

    target_init_fn()
    counts = {
        "users": 0,
        "incident_clusters": 0,
        "grievances": 0,
        "audit_logs": 0,
        "webhook_receipts": 0,
        "agent_traces": 0,
    }

    with SrcSession() as src, target_session_factory() as dst:
        if dst.query(Department).count() == 0:
            target_seed_fn()

        existing_emails = {e[0].lower() for e in dst.query(User.email).all() if e[0]}
        for u in src.query(User).order_by(User.id).all():
            email_key = (u.email or "").strip().lower()
            if not email_key or email_key in existing_emails:
                continue
            dst.add(
                User(
                    name=u.name,
                    email=email_key,
                    contact=u.contact,
                    password_hash=u.password_hash,
                    role=u.role,
                    taluka=u.taluka,
                    created_at=u.created_at,
                )
            )
            existing_emails.add(email_key)
            counts["users"] += 1

        existing_clusters = {
            c[0] for c in dst.query(IncidentCluster.incident_id).all() if c[0]
        }
        for cl in src.query(IncidentCluster).all():
            if cl.incident_id in existing_clusters:
                continue
            dst.add(
                IncidentCluster(
                    incident_id=cl.incident_id,
                    root_summary=cl.root_summary,
                    taluka=cl.taluka,
                    category_id=cl.category_id,
                    ticket_count=cl.ticket_count,
                    holistic_priority_score=cl.holistic_priority_score,
                    status=cl.status,
                )
            )
            existing_clusters.add(cl.incident_id)
            counts["incident_clusters"] += 1
        dst.flush()

        existing_tickets = {t[0] for t in dst.query(Grievance.ticket_id).all() if t[0]}
        for g in src.query(Grievance).order_by(Grievance.created_at).all():
            if g.ticket_id in existing_tickets:
                continue
            dst.add(
                Grievance(
                    ticket_id=g.ticket_id,
                    incident_id=g.incident_id,
                    citizen_name=g.citizen_name,
                    citizen_contact=g.citizen_contact,
                    raw_input=g.raw_input,
                    language=g.language,
                    description=g.description,
                    location=g.location,
                    taluka=g.taluka,
                    category_id=g.category_id,
                    department_id=g.department_id,
                    assignee=g.assignee,
                    urgency=g.urgency,
                    sentiment=g.sentiment,
                    confidence=g.confidence,
                    status=g.status,
                    policy_gate_reason=g.policy_gate_reason,
                    retrieved_precedents=g.retrieved_precedents,
                    sla_deadline=g.sla_deadline,
                    predicted_breach_risk=g.predicted_breach_risk,
                    escalation_alert_sent=g.escalation_alert_sent,
                    resolution_text=g.resolution_text,
                    attachments_json=g.attachments_json,
                    created_at=g.created_at,
                )
            )
            existing_tickets.add(g.ticket_id)
            counts["grievances"] += 1
        dst.flush()

        existing_audits = {
            (a.ticket_id, a.action_type, str(a.timestamp)[:19])
            for a in dst.query(AuditLog.ticket_id, AuditLog.action_type, AuditLog.timestamp).all()
        }
        for a in src.query(AuditLog).order_by(AuditLog.id).all():
            sig = (a.ticket_id, a.action_type, str(a.timestamp)[:19])
            if sig in existing_audits:
                continue
            dst.add(
                AuditLog(
                    ticket_id=a.ticket_id,
                    actor=a.actor,
                    model=a.model,
                    confidence=a.confidence,
                    timestamp=a.timestamp,
                    reasoning=a.reasoning,
                    action_type=a.action_type,
                )
            )
            existing_audits.add(sig)
            counts["audit_logs"] += 1

        existing_webhooks = {
            (w.ticket_id, w.channel, w.webhook_id, str(w.timestamp)[:19])
            for w in dst.query(
                WebhookReceipt.ticket_id,
                WebhookReceipt.channel,
                WebhookReceipt.webhook_id,
                WebhookReceipt.timestamp,
            ).all()
        }
        for w in src.query(WebhookReceipt).order_by(WebhookReceipt.id).all():
            sig = (w.ticket_id, w.channel, w.webhook_id, str(w.timestamp)[:19])
            if sig in existing_webhooks:
                continue
            dst.add(
                WebhookReceipt(
                    ticket_id=w.ticket_id,
                    webhook_id=w.webhook_id,
                    channel=w.channel,
                    payload=w.payload,
                    timestamp=w.timestamp,
                )
            )
            existing_webhooks.add(sig)
            counts["webhook_receipts"] += 1

        existing_traces = {
            (t.trace_id, t.ticket_id, t.step_name, str(t.timestamp)[:19])
            for t in dst.query(
                AgentTrace.trace_id,
                AgentTrace.ticket_id,
                AgentTrace.step_name,
                AgentTrace.timestamp,
            ).all()
        }
        for t in src.query(AgentTrace).order_by(AgentTrace.id).all():
            sig = (t.trace_id, t.ticket_id, t.step_name, str(t.timestamp)[:19])
            if sig in existing_traces:
                continue
            dst.add(
                AgentTrace(
                    trace_id=t.trace_id,
                    ticket_id=t.ticket_id,
                    langfuse_url=t.langfuse_url,
                    step_name=t.step_name,
                    agent_name=t.agent_name,
                    status=t.status,
                    duration_ms=t.duration_ms,
                    input_json=t.input_json,
                    output_json=t.output_json,
                    timestamp=t.timestamp,
                )
            )
            existing_traces.add(sig)
            counts["agent_traces"] += 1

        dst.commit()

    src_engine.dispose()
    return counts


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Copy local SQLite tickets, users, clusters, and logs into the configured target DB."
    )
    parser.add_argument(
        "--source",
        default=str(DEFAULT_DB_PATH),
        help="Path to source SQLite file (default: backend/grievances.db)",
    )
    parser.add_argument(
        "--target-url",
        default="",
        help="Optional target SQLAlchemy URL (defaults to DATABASE_URL from backend/.env)",
    )
    args = parser.parse_args()

    target_url = _normalize_target_url(args.target_url)
    if target_url:
        from app.database import Base
        from app.seed import seed_sqlite as _default_seed

        dst_engine = create_engine(
            target_url,
            connect_args={"check_same_thread": False} if target_url.startswith("sqlite") else {},
            pool_pre_ping=True,
        )
        DstSession = sessionmaker(autocommit=False, autoflush=False, bind=dst_engine)

        def _custom_init() -> None:
            Base.metadata.create_all(bind=dst_engine)

        def _custom_seed() -> None:
            import app.database as db_mod
            import app.seed as seed_mod

            orig_session = db_mod.SessionLocal
            orig_seed_session = seed_mod.SessionLocal
            orig_init = seed_mod.init_db
            try:
                db_mod.SessionLocal = DstSession
                seed_mod.SessionLocal = DstSession
                seed_mod.init_db = _custom_init
                _default_seed()
            finally:
                db_mod.SessionLocal = orig_session
                seed_mod.SessionLocal = orig_seed_session
                seed_mod.init_db = orig_init

        inserted = migrate_sqlite_to_target(
            source_sqlite_path=Path(args.source),
            target_session_factory=DstSession,
            target_init_fn=_custom_init,
            target_seed_fn=_custom_seed,
        )
        dst_engine.dispose()
    else:
        inserted = migrate_sqlite_to_target(source_sqlite_path=Path(args.source))

    print(f"Migration complete (inserted rows): {inserted}")


if __name__ == "__main__":
    main()
