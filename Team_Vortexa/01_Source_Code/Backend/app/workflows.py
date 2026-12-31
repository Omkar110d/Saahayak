"""Workflow orchestration for multi-team task DAGs, loop breaking, silence reminders, and SLA escalations (Extensions 03, 05, 07)."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy.orm import Session

from app.clock import get_effective_now
from app.database import (
    AuditLog,
    CategoryMaster,
    Department,
    Grievance,
    GrievanceTask,
    IntakeDraftSession,
    TaskTransferLog,
    WebhookReceipt,
)
from app.policy_manager import CLOSED_STATUSES, DEFAULT_ESCALATION_HOURS


def _emit_chat_update_if_hidden(
    db: Session,
    grievance: Grievance,
    *,
    message: str,
    timestamp: datetime,
    channel_tag: str,
    identity_hidden_ids: set[str] | None = None,
) -> None:
    is_hidden = False
    cid = grievance.category_id or ""
    if identity_hidden_ids is not None:
        is_hidden = cid in identity_hidden_ids
    elif cid:
        cat = db.query(CategoryMaster).filter(CategoryMaster.category_id == cid).first()
        is_hidden = bool(cat and cat.identity_hiding)
    if not is_hidden:
        return
    from app.agents.actions import record_in_app_chat_update

    record_in_app_chat_update(
        db,
        ticket_id=grievance.ticket_id,
        actor="AI_SYSTEM",
        language=grievance.language,
        channel_tag=channel_tag,
        confidence=1.0,
        timestamp=timestamp,
        message=message,
    )


def _to_utc(dt: datetime | None) -> datetime:
    if dt is None:
        return datetime.now(timezone.utc)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _parse_iso_dt(raw: str | None) -> datetime | None:
    if not raw or not str(raw).strip():
        return None
    txt = str(raw).strip()
    if txt.endswith("Z"):
        txt = txt[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(txt)
        return _to_utc(dt)
    except Exception:
        return None


def parse_escalation_hours(raw: str | None) -> tuple[float, float]:
    """Return (supervisor_hours, senior_officer_hours) from 'sup|senior' specification."""
    val = (raw or DEFAULT_ESCALATION_HOURS).strip()
    parts = [p.strip() for p in val.split("|")]
    if len(parts) == 2:
        try:
            sup_h = float(parts[0])
            sen_h = float(parts[1])
            if sup_h > 0 and sen_h > 0:
                return sup_h, sen_h
        except ValueError:
            pass
    return 24.0, 12.0


def _owner_for_level(level: int, base_assignee: str | None, dept_name: str | None) -> str:
    if level <= 1:
        return base_assignee or f"{dept_name or 'Assigned Department'} - Duty Officer (Demo)"
    if level == 2:
        return f"Sub-Divisional Supervisor ({dept_name or 'District Oversight'})"
    return "Senior District Grievance Officer"


def _load_triggers(raw: str | None) -> list[str]:
    if not raw:
        return []
    try:
        loaded = json.loads(raw)
        return [str(x) for x in loaded] if isinstance(loaded, list) else []
    except Exception:
        return []


# ---------------------------------------------------------------------------
# Extension 03: Department Dependencies & Hand-Off Loop Detection
# ---------------------------------------------------------------------------

def serialize_task(task: GrievanceTask, dept_map: dict[str, Department] | None = None) -> dict[str, Any]:
    d = dept_map.get(task.owner_department_id) if dept_map else None
    return {
        "task_id": task.task_id,
        "ticket_id": task.ticket_id,
        "title": task.title,
        "owner_department_id": task.owner_department_id,
        "owner_department_name": d.department_name if d else task.owner_department_id,
        "owner_assignee": task.owner_assignee,
        "depends_on_task_id": task.depends_on_task_id,
        "deadline": task.deadline,
        "status": task.status,
        "can_start_now": task.status in {"READY", "IN_PROGRESS"},
        "is_blocked": task.status == "BLOCKED",
        "transfer_count": int(task.transfer_count or 0),
        "transfer_locked": bool(task.transfer_locked),
        "escalated_owner": task.escalated_owner,
        "progress_notes": task.progress_notes,
        "created_at": task.created_at.isoformat() if task.created_at else None,
        "completed_at": task.completed_at.isoformat() if task.completed_at else None,
    }


def create_linked_tasks(
    db: Session,
    *,
    ticket: Grievance,
    tasks_spec: list[dict[str, Any]],
    actor: str = "Officer",
    audit_actor: str | None = None,
) -> list[GrievanceTask]:
    """Create linked tasks with dependency status (READY vs BLOCKED) under one grievance."""
    now_eff = get_effective_now(db)
    dept_map = {d.department_id: d for d in db.query(Department).all()}

    key_to_task_id: dict[str, str] = {}
    existing_tasks = {
        t.task_id: t for t in db.query(GrievanceTask).filter(GrievanceTask.ticket_id == ticket.ticket_id).all()
    }
    created: list[GrievanceTask] = []

    for idx, item in enumerate(tasks_spec):
        tid = f"TSK-{uuid.uuid4().hex[:8].upper()}"
        alias = str(item.get("key") or f"task_{idx + 1}")
        key_to_task_id[alias] = tid

        dept_id = (item.get("owner_department_id") or ticket.department_id or "D020").strip()
        dept = dept_map.get(dept_id)
        assignee = (item.get("owner_assignee") or "").strip() or (
            f"{dept.department_name} - Duty Officer (Demo)" if dept else f"{dept_id} Duty Officer"
        )
        sla_hours = float(item.get("deadline_hours") or 48)
        deadline_iso = str(item.get("deadline") or (now_eff + timedelta(hours=sla_hours)).isoformat())

        dep_ref = item.get("depends_on_key") or item.get("depends_on_task_id")
        resolved_dep = key_to_task_id.get(str(dep_ref), str(dep_ref)) if dep_ref else None

        status = "READY"
        if resolved_dep:
            dep_task = existing_tasks.get(resolved_dep) or next(
                (x for x in created if x.task_id == resolved_dep), None
            )
            if dep_task is None or dep_task.status != "COMPLETED":
                status = "BLOCKED"

        task = GrievanceTask(
            task_id=tid,
            ticket_id=ticket.ticket_id,
            title=str(item.get("title") or "Coordinated department action").strip(),
            owner_department_id=dept_id,
            owner_assignee=assignee,
            depends_on_task_id=resolved_dep,
            deadline=deadline_iso,
            status=status,
            progress_notes=str(item.get("notes") or "").strip() or None,
            created_at=now_eff,
        )
        db.add(task)
        created.append(task)
        existing_tasks[tid] = task

    resolved_audit_actor = audit_actor or (
        "AI_SYSTEM"
        if actor in {"AI Workflow Coordinator", "MULTI_DEPT_ROUTER", "AI_SYSTEM"}
        else "HUMAN_OFFICER"
    )
    db.add(
        AuditLog(
            ticket_id=ticket.ticket_id,
            actor=resolved_audit_actor,
            model="multi-team-workflow",
            confidence=1.0,
            timestamp=now_eff,
            reasoning=(
                f"{actor} created {len(created)} coordinated department task(s): "
                + ", ".join(f"{t.task_id} ({t.title}: {t.status})" for t in created)
            ),
            action_type="MULTI_TEAM_TASKS_CREATED",
        )
    )
    db.flush()
    return created


def update_task_status(
    db: Session,
    *,
    task: GrievanceTask,
    new_status: str,
    notes: str | None = None,
    actor: str = "Officer",
) -> dict[str, Any]:
    """Update a linked task status, blocking premature work on unmet dependencies and unblocking children on completion."""
    now_eff = get_effective_now(db)
    target = new_status.strip().upper()
    if target not in {"READY", "IN_PROGRESS", "COMPLETED", "BLOCKED"}:
        raise ValueError(f"Unsupported task status '{new_status}'.")

    if task.depends_on_task_id and target in {"IN_PROGRESS", "COMPLETED"}:
        parent = (
            db.query(GrievanceTask)
            .filter(GrievanceTask.task_id == task.depends_on_task_id)
            .first()
        )
        if parent and parent.status != "COMPLETED":
            raise ValueError(
                f"Task {task.task_id} ('{task.title}') is BLOCKED until prerequisite task "
                f"{parent.task_id} ('{parent.title}') is COMPLETED."
            )

    task.status = target
    if notes:
        task.progress_notes = notes.strip()
    if target == "COMPLETED":
        task.completed_at = now_eff

    unblocked: list[str] = []
    if target == "COMPLETED":
        dependents = (
            db.query(GrievanceTask)
            .filter(
                GrievanceTask.ticket_id == task.ticket_id,
                GrievanceTask.depends_on_task_id == task.task_id,
                GrievanceTask.status == "BLOCKED",
            )
            .all()
        )
        for child in dependents:
            child.status = "READY"
            unblocked.append(child.task_id)

    db.add(
        AuditLog(
            ticket_id=task.ticket_id,
            actor="HUMAN_OFFICER",
            model="multi-team-workflow",
            confidence=1.0,
            timestamp=now_eff,
            reasoning=(
                f"{actor} marked task {task.task_id} ({task.title}) -> {target}."
                + (f" Unblocked dependent task(s): {', '.join(unblocked)}." if unblocked else "")
                + (f" Note: {notes}" if notes else "")
            ),
            action_type=f"TASK_{target}",
        )
    )
    db.flush()
    return {"task": task, "unblocked_task_ids": unblocked}


def transfer_task_with_loop_guard(
    db: Session,
    *,
    task: GrievanceTask,
    to_department_id: str,
    reason: str,
    progress_made: bool = False,
    actor: str = "Department Officer",
) -> dict[str, Any]:
    """
    Transfer a task between departments while catching A -> B -> A no-progress ping-pong loops.
    When an unchanged loop is detected, stop further transfers, alert a senior officer, and preserve history.
    """
    now_eff = get_effective_now(db)
    target_dept = (to_department_id or "").strip()
    if not target_dept:
        raise ValueError("Target department_id is required.")

    if task.transfer_locked:
        raise ValueError(
            f"Transfers are locked on task {task.task_id} due to a previous hand-off loop. "
            f"Current responsible owner: {task.escalated_owner or task.owner_assignee}."
        )

    from_dept = task.owner_department_id
    if target_dept == from_dept:
        raise ValueError(f"Task {task.task_id} is already owned by department {from_dept}.")

    dept_map = {d.department_id: d for d in db.query(Department).all()}
    if target_dept not in dept_map:
        raise ValueError(f"Unknown department_id '{target_dept}'.")

    history = (
        db.query(TaskTransferLog)
        .filter(TaskTransferLog.task_id == task.task_id)
        .order_by(TaskTransferLog.id.asc())
        .all()
    )

    visited_since_progress: set[str] = {from_dept}
    for entry in reversed(history):
        if entry.progress_made:
            break
        visited_since_progress.add(entry.from_department_id)
        visited_since_progress.add(entry.to_department_id)

    is_unchanged_loop = (not progress_made) and (target_dept in visited_since_progress) and len(history) >= 1

    log_row = TaskTransferLog(
        task_id=task.task_id,
        ticket_id=task.ticket_id,
        from_department_id=from_dept,
        to_department_id=target_dept,
        reason=reason.strip(),
        progress_made=bool(progress_made),
        actor=actor,
        blocked_loop=is_unchanged_loop,
        timestamp=now_eff,
    )
    db.add(log_row)

    if is_unchanged_loop:
        senior_owner = "Senior District Grievance Officer (Hand-Off Loop Arbitration)"
        task.transfer_locked = True
        task.escalated_owner = senior_owner
        task.owner_assignee = senior_owner
        grievance = db.query(Grievance).filter(Grievance.ticket_id == task.ticket_id).first()
        if grievance:
            grievance.human_intervention_required = True
            grievance.escalation_alert_sent = True
            grievance.escalation_level = max(int(grievance.escalation_level or 1), 3)
            grievance.escalation_owner = senior_owner

        chain = [f"{e.from_department_id}->{e.to_department_id}" for e in history] + [f"{from_dept}->{target_dept} (BLOCKED)"]
        db.add(
            AuditLog(
                ticket_id=task.ticket_id,
                actor="AI_SYSTEM",
                model="handoff-loop-detector",
                confidence=1.0,
                timestamp=now_eff,
                reasoning=(
                    f"Hand-off loop detected on task {task.task_id} ({' | '.join(chain)}) without progress. "
                    f"Transfers stopped and responsibility escalated to {senior_owner}."
                ),
                action_type="TASK_HANDOFF_LOOP_STOPPED",
            )
        )
        db.flush()
        return {
            "loop_stopped": True,
            "transfer_locked": True,
            "responsible_owner": senior_owner,
            "message": (
                f"Transfer loop ({from_dept} -> {target_dept}) detected with no progress. "
                f"Further transfers stopped; {senior_owner} assigned responsibility."
            ),
        }

    dest_dept_obj = dept_map[target_dept]
    task.owner_department_id = target_dept
    task.owner_assignee = f"{dest_dept_obj.department_name} - Duty Officer (Demo)"
    task.transfer_count = int(task.transfer_count or 0) + 1
    if progress_made and reason:
        task.progress_notes = reason.strip()

    db.add(
        AuditLog(
            ticket_id=task.ticket_id,
            actor="HUMAN_OFFICER",
            model="multi-team-workflow",
            confidence=1.0,
            timestamp=now_eff,
            reasoning=(
                f"{actor} transferred task {task.task_id}: {from_dept} -> {target_dept} "
                f"({dest_dept_obj.department_name}), progress_made={bool(progress_made)}. Reason: {reason}"
            ),
            action_type="TASK_TRANSFERRED",
        )
    )
    db.flush()
    return {
        "loop_stopped": False,
        "transfer_locked": False,
        "responsible_owner": task.owner_assignee,
        "message": f"Task {task.task_id} transferred from {from_dept} to {target_dept}.",
    }


def list_incomplete_tasks(db: Session, ticket_id: str) -> list[GrievanceTask]:
    return (
        db.query(GrievanceTask)
        .filter(GrievanceTask.ticket_id == ticket_id, GrievanceTask.status != "COMPLETED")
        .all()
    )


# ---------------------------------------------------------------------------
# Extension 07: Reopening, Simulated Clock Escalations & Silence Handling
# ---------------------------------------------------------------------------

def trigger_dispute_escalation(
    db: Session,
    *,
    grievance: Grievance,
    reason: str,
    citizen_feedback: str | None = None,
) -> dict[str, Any]:
    """Reopen the SAME grievance and escalate one ownership level with a fresh level timer."""
    now_eff = get_effective_now(db)
    sup_h, sen_h = parse_escalation_hours(grievance.escalation_hours)

    prev_level = int(grievance.escalation_level or 1)
    prev_deadline = grievance.level_deadline_at or grievance.sla_deadline
    next_level = min(3, prev_level + 1)
    window_h = sup_h if next_level == 2 else sen_h
    next_deadline_iso = (now_eff + timedelta(hours=window_h)).isoformat()

    dept = (
        db.query(Department)
        .filter(Department.department_id == grievance.department_id)
        .first()
        if grievance.department_id
        else None
    )
    new_owner = _owner_for_level(next_level, grievance.assignee, dept.department_name if dept else grievance.department_id)

    triggers = _load_triggers(grievance.processed_triggers_json)
    dispute_cycle = sum(1 for t in triggers if t.startswith("DISPUTE_L")) + 1
    trigger_id = f"DISPUTE_L{prev_level}_TO_L{next_level}_{dispute_cycle}"
    triggers.append(trigger_id)

    grievance.status = "DISPUTED_REOPENED"
    grievance.escalation_level = next_level
    grievance.escalation_owner = new_owner
    grievance.assignee = new_owner
    grievance.level_deadline_at = next_deadline_iso
    grievance.escalation_alert_sent = True
    grievance.last_citizen_reply_at = now_eff
    if prev_level >= 3:
        grievance.human_intervention_required = True
    grievance.processed_triggers_json = json.dumps(triggers)
    grievance.policy_gate_reason = (
        f"DISPUTED_REOPENED -> Level {next_level} ({new_owner}). "
        f"Reason: {reason}" + (f" | Feedback: {citizen_feedback}" if citizen_feedback else "")
    )

    orig_age_note = grievance.created_at.isoformat() if grievance.created_at else now_eff.isoformat()
    db.add(
        AuditLog(
            ticket_id=grievance.ticket_id,
            actor="AI_SYSTEM",
            model="dispute-escalation-ladder",
            confidence=1.0,
            timestamp=now_eff,
            reasoning=(
                f"Citizen disputed resolution on SAME ID {grievance.ticket_id} (original created_at={orig_age_note} preserved). "
                f"Escalated Level {prev_level} -> Level {next_level} ({new_owner}); "
                f"previous_deadline={prev_deadline}; next_level_deadline={next_deadline_iso} (+{window_h:g}h). "
                f"Reason: {reason}"
            ),
            action_type="DISPUTE_ESCALATED_LEVEL",
        )
    )
    db.add(
        WebhookReceipt(
            ticket_id=grievance.ticket_id,
            webhook_id=new_owner,
            channel="ESCALATION_NOTICE",
            payload=json.dumps(
                {
                    "trigger": trigger_id,
                    "from_level": prev_level,
                    "to_level": next_level,
                    "new_owner": new_owner,
                    "next_deadline": next_deadline_iso,
                    "previous_deadline": prev_deadline,
                    "original_created_at": orig_age_note,
                    "reason": reason,
                },
                ensure_ascii=False,
            ),
            timestamp=now_eff,
        )
    )
    db.flush()
    return {
        "from_level": prev_level,
        "to_level": next_level,
        "new_owner": new_owner,
        "level_deadline_at": next_deadline_iso,
        "window_hours": window_h,
        "trigger_id": trigger_id,
    }


def evaluate_deadlines_and_silence(db: Session, *, reminder_after_hours: float = 24.0) -> dict[str, Any]:
    """
    Advance missed SLA/level deadlines by at most one trigger per fired event,
    send missing-reply reminders, and flag urgent silent cases without auto-confirming silence.
    """
    now_eff = get_effective_now(db)
    dept_map = {d.department_id: d.department_name for d in db.query(Department).all()}
    hidden_cat_ids = {
        c.category_id
        for c in db.query(CategoryMaster).filter(CategoryMaster.identity_hiding.is_(True)).all()
    }
    open_tickets = (
        db.query(Grievance)
        .filter(~Grievance.status.in_(list(CLOSED_STATUSES)))
        .all()
    )

    escalations_fired: list[dict[str, Any]] = []
    reminders_sent: list[str] = []
    urgent_silent_flagged: list[str] = []

    for g in open_tickets:
        sup_h, sen_h = parse_escalation_hours(g.escalation_hours)
        triggers = _load_triggers(g.processed_triggers_json)
        lvl = int(g.escalation_level or 1)
        active_deadline_dt = _parse_iso_dt(g.level_deadline_at or g.sla_deadline)

        # 1. Check escalation ladder (process each trigger once!)
        if active_deadline_dt and now_eff >= active_deadline_dt:
            if lvl == 1 and "SLA_MISS_L1_TO_L2" not in triggers:
                new_owner = _owner_for_level(2, g.assignee, dept_map.get(g.department_id or ""))
                next_dl = (now_eff + timedelta(hours=sup_h)).isoformat()
                triggers.append("SLA_MISS_L1_TO_L2")
                prev_dl = g.level_deadline_at or g.sla_deadline
                g.escalation_level = 2
                g.escalation_owner = new_owner
                g.assignee = new_owner
                g.level_deadline_at = next_dl
                g.escalation_alert_sent = True
                g.processed_triggers_json = json.dumps(triggers)
                if g.status == "Submitted":
                    g.status = "In Progress"
                db.add(
                    AuditLog(
                        ticket_id=g.ticket_id,
                        actor="AI_SYSTEM",
                        model="sla-escalation-ladder",
                        confidence=1.0,
                        timestamp=now_eff,
                        reasoning=(
                            f"Level 1 deadline missed ({prev_dl}). Auto-escalated Level 1 -> Level 2 ({new_owner}); "
                            f"new supervisor deadline={next_dl} (+{sup_h:g}h). Original created_at preserved."
                        ),
                        action_type="SLA_ESCALATED_L1_TO_L2",
                    )
                )
                db.add(
                    WebhookReceipt(
                        ticket_id=g.ticket_id,
                        webhook_id=new_owner,
                        channel="ESCALATION_NOTICE",
                        payload=json.dumps({"trigger": "SLA_MISS_L1_TO_L2", "new_owner": new_owner, "next_deadline": next_dl}),
                        timestamp=now_eff,
                    )
                )
                _emit_chat_update_if_hidden(
                    db,
                    g,
                    timestamp=now_eff,
                    channel_tag="identity-protected-escalation",
                    identity_hidden_ids=hidden_cat_ids,
                    message=f"SLA Escalation Update ({g.ticket_id}): Escalated to Supervisor review ({new_owner}); updated status: {g.status}.",
                )
                escalations_fired.append({"ticket_id": g.ticket_id, "trigger": "SLA_MISS_L1_TO_L2", "owner": new_owner})

            elif lvl == 2 and "SLA_MISS_L2_TO_L3" not in triggers:
                new_owner = _owner_for_level(3, g.assignee, dept_map.get(g.department_id or ""))
                next_dl = (now_eff + timedelta(hours=sen_h)).isoformat()
                triggers.append("SLA_MISS_L2_TO_L3")
                prev_dl = g.level_deadline_at or g.sla_deadline
                g.escalation_level = 3
                g.escalation_owner = new_owner
                g.assignee = new_owner
                g.level_deadline_at = next_dl
                g.escalation_alert_sent = True
                g.processed_triggers_json = json.dumps(triggers)
                db.add(
                    AuditLog(
                        ticket_id=g.ticket_id,
                        actor="AI_SYSTEM",
                        model="sla-escalation-ladder",
                        confidence=1.0,
                        timestamp=now_eff,
                        reasoning=(
                            f"Supervisor Level 2 deadline missed ({prev_dl}). Auto-escalated Level 2 -> Level 3 "
                            f"({new_owner}); senior deadline={next_dl} (+{sen_h:g}h)."
                        ),
                        action_type="SLA_ESCALATED_L2_TO_L3",
                    )
                )
                db.add(
                    WebhookReceipt(
                        ticket_id=g.ticket_id,
                        webhook_id=new_owner,
                        channel="ESCALATION_NOTICE",
                        payload=json.dumps({"trigger": "SLA_MISS_L2_TO_L3", "new_owner": new_owner, "next_deadline": next_dl}),
                        timestamp=now_eff,
                    )
                )
                _emit_chat_update_if_hidden(
                    db,
                    g,
                    timestamp=now_eff,
                    channel_tag="identity-protected-escalation",
                    identity_hidden_ids=hidden_cat_ids,
                    message=f"SLA Escalation Update ({g.ticket_id}): Escalated to Senior Officer review ({new_owner}).",
                )
                escalations_fired.append({"ticket_id": g.ticket_id, "trigger": "SLA_MISS_L2_TO_L3", "owner": new_owner})

            elif lvl >= 3 and "TOP_LEVEL_OVERDUE_L3" not in triggers:
                triggers.append("TOP_LEVEL_OVERDUE_L3")
                g.human_intervention_required = True
                g.escalation_alert_sent = True
                g.processed_triggers_json = json.dumps(triggers)
                db.add(
                    AuditLog(
                        ticket_id=g.ticket_id,
                        actor="AI_SYSTEM",
                        model="sla-escalation-ladder",
                        confidence=1.0,
                        timestamp=now_eff,
                        reasoning=(
                            f"Senior Officer Level 3 deadline missed ({g.level_deadline_at}). "
                            "Flagged for immediate HUMAN INTERVENTION."
                        ),
                        action_type="TOP_LEVEL_HUMAN_INTERVENTION_REQUIRED",
                    )
                )
                _emit_chat_update_if_hidden(
                    db,
                    g,
                    timestamp=now_eff,
                    channel_tag="identity-protected-escalation",
                    identity_hidden_ids=hidden_cat_ids,
                    message=f"Priority Review Alert ({g.ticket_id}): Flagged for immediate senior human officer attention.",
                )
                escalations_fired.append({"ticket_id": g.ticket_id, "trigger": "TOP_LEVEL_OVERDUE_L3", "owner": g.escalation_owner})

        # 2. Check silent citizen missing replies (Extension 05)
        try:
            missing = json.loads(g.missing_fields_json) if g.missing_fields_json else []
        except Exception:
            missing = []
        if missing:
            ref_time = _to_utc(g.last_citizen_reply_at or g.created_at)
            silent_hours = (now_eff - ref_time).total_seconds() / 3600.0
            if silent_hours >= reminder_after_hours and g.citizen_reminder_sent_at is None:
                g.citizen_reminder_sent_at = now_eff
                reminders_sent.append(g.ticket_id)
                db.add(
                    WebhookReceipt(
                        ticket_id=g.ticket_id,
                        webhook_id="CITIZEN_SILENCE_REMINDER",
                        channel="CITIZEN_REMINDER",
                        payload=json.dumps(
                            {
                                "ticket_id": g.ticket_id,
                                "missing_fields": [m.get("field_id") for m in missing if isinstance(m, dict)],
                                "note": "Citizen follow-up reminder dispatched; silence never marks ticket resolved.",
                            }
                        ),
                        timestamp=now_eff,
                    )
                )
                db.add(
                    AuditLog(
                        ticket_id=g.ticket_id,
                        actor="AI_SYSTEM",
                        model="connectivity-silence-policy",
                        confidence=1.0,
                        timestamp=now_eff,
                        reasoning=(
                            f"Citizen silent for {silent_hours:.1f}h on missing fields "
                            f"{[m.get('field_id') for m in missing if isinstance(m, dict)]}; reminder sent."
                        ),
                        action_type="CITIZEN_REMINDER_SENT",
                    )
                )
                _emit_chat_update_if_hidden(
                    db,
                    g,
                    timestamp=now_eff,
                    channel_tag="identity-protected-reminder",
                    identity_hidden_ids=hidden_cat_ids,
                    message=f"Follow-up Reminder ({g.ticket_id}): Please submit the requested additional details above or reply here whenever ready.",
                )
                if (g.urgency or "").upper() in {"CRITICAL", "HIGH"}:
                    g.human_intervention_required = True
                    g.status = "Human Review Required"
                    urgent_silent_flagged.append(g.ticket_id)
                    db.add(
                        AuditLog(
                            ticket_id=g.ticket_id,
                            actor="AI_SYSTEM",
                            model="connectivity-silence-policy",
                            confidence=1.0,
                            timestamp=now_eff,
                            reasoning=(
                                f"Urgent ({g.urgency}) ticket awaiting silent citizen reply flagged for human officer attention."
                            ),
                            action_type="SILENT_URGENT_HUMAN_FLAGGED",
                        )
                    )

    # Also check unfinished server-saved drafts for silence reminders & urgent flags
    open_drafts = db.query(IntakeDraftSession).filter(IntakeDraftSession.status == "OPEN").all()
    for ds in open_drafts:
        ref = _to_utc(ds.last_citizen_reply_at or ds.updated_at or ds.created_at)
        silent_hours = (now_eff - ref).total_seconds() / 3600.0
        if silent_hours >= reminder_after_hours and ds.reminder_sent_at is None:
            ds.reminder_sent_at = now_eff
            reminders_sent.append(ds.draft_id)
            try:
                draft_obj = json.loads(ds.draft_json or "{}")
            except Exception:
                draft_obj = {}
            if str(draft_obj.get("urgency", "")).upper() in {"CRITICAL", "HIGH"}:
                ds.flagged_for_human_at = now_eff
                urgent_silent_flagged.append(ds.draft_id)

    db.commit()
    return {
        "effective_now": now_eff.isoformat(),
        "escalations_fired": escalations_fired,
        "reminders_sent": reminders_sent,
        "urgent_silent_flagged": urgent_silent_flagged,
        "silence_never_counts_as_agreement": True,
    }
