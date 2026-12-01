"""Backend mutation, department assignment, audit logging, and simulated notification actions."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

from sqlalchemy.orm import Session

from app.agents.policy_gate import PolicyDecision
from app.database import AuditLog, CategoryMaster, Department, Grievance, WebhookReceipt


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
    email_payload = {
        "simulated": True,
        "to": dept_email,
        "subject": f"[{grievance.urgency or 'MEDIUM'}] Grievance {grievance.ticket_id} - {status}",
        "department_id": dept_id,
        "assignee": assignee,
        "summary": grievance.description or grievance.raw_input,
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
