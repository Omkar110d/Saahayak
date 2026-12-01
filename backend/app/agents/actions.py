"""Backend mutation, department assignment, audit logging, and simulated notification actions."""

from __future__ import annotations

import json
import os
import subprocess
import urllib.request
from datetime import datetime, timezone
from typing import Any

from sqlalchemy.orm import Session

from app.agents.base import AgentSpec, BaseAgent
from app.agents.policy_gate import PolicyDecision
from app.database import BASE_DIR, AuditLog, CategoryMaster, Department, Grievance, WebhookReceipt

MAILER_SCRIPT = BASE_DIR.parent / "mailer" / "send_email.mjs"


def _dispatch_nodemailer(to: str, subject: str, text: str) -> dict[str, Any]:
    """Send or simulate an email via Node.js Nodemailer worker."""
    if not MAILER_SCRIPT.exists():
        return {"ok": False, "provider": "nodemailer", "simulated": True, "error": "mailer script missing"}
    try:
        proc = subprocess.run(
            ["node", str(MAILER_SCRIPT)],
            input=json.dumps({"to": to, "subject": subject, "text": text}),
            cwd=str(BASE_DIR.parent),
            capture_output=True,
            text=True,
            timeout=10,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return json.loads(proc.stdout.strip().splitlines()[-1])
        return {
            "ok": False,
            "provider": "nodemailer",
            "simulated": True,
            "error": proc.stderr.strip() or f"exit {proc.returncode}",
        }
    except Exception as exc:
        return {"ok": False, "provider": "nodemailer", "simulated": True, "error": str(exc)}


def _dispatch_webhook(payload: dict[str, Any]) -> dict[str, Any]:
    """Dispatch webhook to optional n8n/Zapier URL if configured, else remain simulated."""
    target_url = (os.getenv("WEBHOOK_TARGET_URL") or "").strip()
    if not target_url or target_url.startswith("your_") or ".invalid" in target_url:
        return {"simulated": True, "target": "mock_webhook_store", "status": "recorded"}
    try:
        req = urllib.request.Request(
            target_url,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            return {"simulated": False, "target": target_url, "status": resp.status}
    except Exception as exc:
        return {"simulated": True, "target": target_url, "error": str(exc)}


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _derive_ticket_status(decision: PolicyDecision) -> str:
    if decision.decision == "AUTO_RESOLVE" and decision.allow_auto_close:
        return "Resolved"
    if decision.decision == "HUMAN_REVIEW":
        return "Human Review Required"
    return "In Progress"


def execute_grievance_actions(
    db: Session,
    grievance: Grievance,
    policy_decision: PolicyDecision,
    sla_prediction: dict[str, Any],
    cluster_info: dict[str, Any],
    similar_cases: list[dict[str, Any]],
    model_name: str = "policy-gate+paraphrase-multilingual-MiniLM-L12-v2",
) -> dict[str, Any]:
    """
    Assign department & assignee, mutate Grievance status, write mandatory AI_SYSTEM
    AuditLog entries, and record simulated Webhook / Email / WhatsApp receipts.
    """
    dept_id = policy_decision.responsible_department_id or "D020"
    dept = db.query(Department).filter(Department.department_id == dept_id).first()
    cat = (
        db.query(CategoryMaster)
        .filter(CategoryMaster.category_id == policy_decision.category_id)
        .first()
        if policy_decision.category_id
        else None
    )

    assignee = (
        (cat.default_assignee if cat and cat.default_assignee else None)
        or policy_decision.default_assignee
        or (f"{dept.department_name} - Duty Officer (Demo)" if dept else "District Duty Officer (Demo)")
    )

    status = _derive_ticket_status(policy_decision)
    resolution_text = grievance.resolution_text
    if status == "Resolved" and similar_cases:
        precedent = similar_cases[0]
        resolution_text = (
            f"Auto-resolved using verified historical precedent ({precedent.get('grievance_id')}): "
            f"{precedent.get('resolution_text')} "
            "[AI-assisted resolution; citizen may dispute or reopen at any time.]"
        )

    grievance.incident_id = cluster_info.get("incident_id")
    grievance.category_id = policy_decision.category_id
    grievance.department_id = dept_id
    grievance.assignee = assignee
    grievance.status = status
    grievance.policy_gate_reason = policy_decision.reason
    grievance.retrieved_precedents = json.dumps(similar_cases, ensure_ascii=False)
    grievance.sla_deadline = sla_prediction.get("sla_deadline")
    grievance.predicted_breach_risk = sla_prediction.get("predicted_breach_risk")
    grievance.escalation_alert_sent = bool(sla_prediction.get("escalation_alert_sent"))
    grievance.resolution_text = resolution_text

    now = _utcnow()

    reasoning_parts = [
        f"PolicyDecision={policy_decision.decision}",
        f"Reason={policy_decision.reason}",
        f"Incident={cluster_info.get('incident_id')} (duplicate={cluster_info.get('is_duplicate')}, count={cluster_info.get('ticket_count')})",
        f"PredictedBreachRisk={sla_prediction.get('predicted_breach_risk')} (p80={sla_prediction.get('p80_duration_hours')}h)",
    ]
    primary_audit = AuditLog(
        ticket_id=grievance.ticket_id,
        actor="AI_SYSTEM",
        model=model_name,
        confidence=policy_decision.confidence,
        timestamp=now,
        reasoning=" | ".join(reasoning_parts),
        action_type=f"INTAKE_{policy_decision.decision}",
    )
    db.add(primary_audit)

    if grievance.escalation_alert_sent and sla_prediction.get("alert_message"):
        sla_audit = AuditLog(
            ticket_id=grievance.ticket_id,
            actor="AI_SYSTEM",
            model="predictive-p80-sla",
            confidence=1.0,
            timestamp=now,
            reasoning=sla_prediction["alert_message"],
            action_type="PREEMPTIVE_SLA_ESCALATION",
        )
        db.add(sla_audit)

    # Simulated Webhook + Email + WhatsApp dispatches
    webhook_id = (
        dept.mock_webhook_id
        if dept and dept.mock_webhook_id
        else f"MOCK-WEBHOOK-{dept_id}"
    )
    dept_email = (
        dept.contact_email_demo
        if dept and dept.contact_email_demo
        else "demo-grievance@example.invalid"
    )
    masked_contact = (
        "REDACTED_IDENTITY_HIDING"
        if policy_decision.identity_hiding
        else (grievance.citizen_contact or "demo-citizen@example.invalid")
    )

    webhook_payload = {
        "simulated": True,
        "ticket_id": grievance.ticket_id,
        "incident_id": grievance.incident_id,
        "department_id": dept_id,
        "department_name": dept.department_name if dept else policy_decision.responsible_department,
        "assignee": assignee,
        "category_id": grievance.category_id,
        "status": status,
        "urgency": grievance.urgency,
        "sensitive": policy_decision.sensitive,
        "identity_hiding": policy_decision.identity_hiding,
        "sla_deadline": grievance.sla_deadline,
        "escalation_alert_sent": grievance.escalation_alert_sent,
    }
    webhook_dispatch = _dispatch_webhook(webhook_payload)
    webhook_payload["simulated"] = webhook_dispatch.get("simulated", True)
    webhook_payload["dispatch"] = webhook_dispatch
    email_subject = f"[{grievance.urgency or 'MEDIUM'}] Grievance {grievance.ticket_id} - {status}"
    email_text = (
        f"Ticket ID: {grievance.ticket_id}\n"
        f"Incident Cluster: {grievance.incident_id}\n"
        f"Department: {dept.department_name if dept else dept_id}\n"
        f"Assignee: {assignee}\n"
        f"Status: {status}\n"
        f"Taluka / Location: {grievance.taluka or 'N/A'} / {grievance.location or 'N/A'}\n"
        f"Summary: {grievance.description or grievance.raw_input}\n"
        f"Policy Note: {policy_decision.reason}\n"
    )
    nodemailer_dept_res = _dispatch_nodemailer(
        to=dept_email, subject=email_subject, text=email_text
    )

    email_payload = {
        "simulated": bool(nodemailer_dept_res.get("simulated", True)),
        "provider": "nodemailer",
        "transport": nodemailer_dept_res.get("transport", "jsonTransport"),
        "message_id": nodemailer_dept_res.get("messageId"),
        "to": dept_email,
        "subject": email_subject,
        "department_id": dept_id,
        "assignee": assignee,
        "summary": grievance.description or grievance.raw_input,
        "nodemailer_result": nodemailer_dept_res,
    }
    whatsapp_payload = {
        "simulated": True,
        "to": masked_contact,
        "language": grievance.language,
        "ticket_id": grievance.ticket_id,
        "status": status,
        "message": (
            f"Your grievance {grievance.ticket_id} has been logged under "
            f"{policy_decision.responsible_department or dept_id} with status '{status}'."
        ),
    }

    receipts = [
        WebhookReceipt(
            ticket_id=grievance.ticket_id,
            webhook_id=webhook_id,
            channel="MOCK_WEBHOOK",
            payload=json.dumps(webhook_payload, ensure_ascii=False),
            timestamp=now,
        ),
        WebhookReceipt(
            ticket_id=grievance.ticket_id,
            webhook_id=dept_email,
            channel="MOCK_EMAIL",
            payload=json.dumps(email_payload, ensure_ascii=False),
            timestamp=now,
        ),
        WebhookReceipt(
            ticket_id=grievance.ticket_id,
            webhook_id=f"MOCK-WHATSAPP-{grievance.ticket_id}",
            channel="MOCK_WHATSAPP",
            payload=json.dumps(whatsapp_payload, ensure_ascii=False),
            timestamp=now,
        ),
    ]
    for receipt in receipts:
        db.add(receipt)

    # Also send citizen acknowledgment via Nodemailer if non-masked email provided
    citizen_contact_val = (grievance.citizen_contact or "").strip()
    if not policy_decision.identity_hiding and "@" in citizen_contact_val:
        citizen_subject = f"Saahayak Ticket {grievance.ticket_id} - {status}"
        citizen_body = whatsapp_payload["message"]
        citizen_mail_res = _dispatch_nodemailer(
            to=citizen_contact_val, subject=citizen_subject, text=citizen_body
        )
        db.add(
            WebhookReceipt(
                ticket_id=grievance.ticket_id,
                webhook_id=citizen_contact_val,
                channel="NODEMAILER_SMTP" if not citizen_mail_res.get("simulated", True) else "MOCK_EMAIL",
                payload=json.dumps(
                    {
                        "simulated": bool(citizen_mail_res.get("simulated", True)),
                        "provider": "nodemailer",
                        "transport": citizen_mail_res.get("transport", "jsonTransport"),
                        "message_id": citizen_mail_res.get("messageId"),
                        "to": citizen_contact_val,
                        "subject": citizen_subject,
                        "nodemailer_result": citizen_mail_res,
                    },
                    ensure_ascii=False,
                ),
                timestamp=now,
            )
        )

    db.commit()
    db.refresh(grievance)

    return {
        "ticket_id": grievance.ticket_id,
        "incident_id": grievance.incident_id,
        "department_id": grievance.department_id,
        "assignee": grievance.assignee,
        "status": grievance.status,
        "escalation_alert_sent": grievance.escalation_alert_sent,
        "dispatched_channels": ["MOCK_WEBHOOK", "MOCK_EMAIL", "MOCK_WHATSAPP"],
    }


def record_status_transition(
    db: Session,
    grievance: Grievance,
    new_status: str,
    actor: str,
    reasoning: str,
    action_type: str,
    resolution_text: str | None = None,
    model: str = "human-workflow",
    confidence: float = 1.0,
) -> Grievance:
    """Apply a human officer update or citizen dispute/reopen with mandatory AuditLog."""
    grievance.status = new_status
    if resolution_text is not None:
        grievance.resolution_text = resolution_text

    now = _utcnow()
    db.add(
        AuditLog(
            ticket_id=grievance.ticket_id,
            actor=actor,
            model=model,
            confidence=confidence,
            timestamp=now,
            reasoning=reasoning,
            action_type=action_type,
        )
    )
    db.commit()
    db.refresh(grievance)
    return grievance


class ActionExecutorAgent(BaseAgent):
    """Agent 06: Autonomous Backend Execution & Channel Notifications."""

    spec = AgentSpec(
        agent_id="06",
        code_name="actions",
        display_name="Agent 06: Real-world Action (Tool Use)",
        capability="Autonomous Backend Execution",
        tagline="AGENTIC TOOLS",
        description=(
            "Applies SQLite status & assignee mutations, logs immutable AI_SYSTEM audit trails, "
            "sends emails via Nodemailer, simulates WhatsApp updates, and dispatches webhooks."
        ),
        tools=("sqlite_ticket_mutator", "audit_logger", "nodemailer_worker", "whatsapp_notifier", "webhook_dispatcher"),
    )

    def run(
        self,
        db: Session,
        grievance: Grievance,
        policy_decision: PolicyDecision,
        sla_prediction: dict[str, Any],
        cluster_info: dict[str, Any],
        similar_cases: list[dict[str, Any]],
        model_name: str,
    ) -> dict[str, Any]:
        return execute_grievance_actions(
            db=db,
            grievance=grievance,
            policy_decision=policy_decision,
            sla_prediction=sla_prediction,
            cluster_info=cluster_info,
            similar_cases=similar_cases,
            model_name=model_name,
        )


action_executor_agent = ActionExecutorAgent()
