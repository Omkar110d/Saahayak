"""End-to-end Langfuse-traced grievance pipeline with SQLite local trace persistence."""

from __future__ import annotations

import json
import os
import re
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from functools import wraps
from typing import Any, Callable

from dotenv import load_dotenv
from langfuse import get_client, observe
from sqlalchemy.orm import Session

from app.agents import (
    action_executor_agent,
    case_memory_agent,
    duplicate_detector_agent,
    intake_agent,
    policy_gate_agent,
    predictive_agent,
)
from app.agents.duplicate_detector import cache_text_embedding
from app.agents.memory_rag import (
    EMBEDDING_MODEL_NAME,
    encode_text,
    synthesize_case_evidence,
)
from app.clock import get_effective_now
from app.database import BASE_DIR, AgentTrace, CategoryMaster, Department, Grievance
from app.policy_manager import (
    get_active_field_defs,
    resolve_effective_policy,
    validate_answers_against_fields,
)
from app.security import detect_sensitive_cue, inspect_untrusted_text, sanitize_precedents_for_prompt
from app.verification import register_photo_fingerprint
from app.workflows import create_linked_tasks

load_dotenv(BASE_DIR / ".env", override=False)

_PIPELINE_STAGE_CATALOG: list[tuple[str, str]] = [
    ("intake_handoff", "Register Ticket & Intake Hand-Off"),
    ("image_forensics", "Photo Evidence & Anti-Spoofing Check"),
    ("rag_retrieval", "Vector RAG Precedent Lookup"),
    ("duplicate_clustering", "Duplicate & Geo Incident Clustering"),
    ("policy_gate", "Policy Gate & Sensitivity Review"),
    ("predictive_sla", "Predictive SLA Risk Forecast"),
    ("action_executor", "Notifications & Work Queue Dispatch"),
]
_PIPELINE_PROGRESS_LOCK = threading.Lock()
_PIPELINE_PROGRESS: dict[str, dict[str, Any]] = {}


def _prune_pipeline_progress_locked() -> None:
    if len(_PIPELINE_PROGRESS) <= 150:
        return
    ordered = sorted(
        _PIPELINE_PROGRESS.items(),
        key=lambda item: float(item[1].get("_updated_ts") or 0.0),
    )
    for old_tid, _ in ordered[: len(_PIPELINE_PROGRESS) - 100]:
        _PIPELINE_PROGRESS.pop(old_tid, None)


def init_pipeline_progress(ticket_id: str, *, has_image: bool = False) -> dict[str, Any]:
    """Initialize live multi-agent submission progress state for a newly queued ticket."""
    stages = []
    for idx, (key, title) in enumerate(_PIPELINE_STAGE_CATALOG):
        if key == "intake_handoff":
            st = "completed"
            detail = f"Ticket {ticket_id} saved"
        elif key == "image_forensics":
            st = "running" if has_image else "completed"
            detail = (
                "Checking uploaded photo against issue..."
                if has_image
                else "No photo uploaded (advisory skipped)"
            )
        elif idx == 2:
            st = "running"
            detail = "Searching Nanded precedent history..."
        else:
            st = "pending"
            detail = ""
        stages.append(
            {
                "key": key,
                "title": title,
                "status": st,
                "detail": detail,
                "duration_ms": 0.0 if st == "completed" else None,
            }
        )
    entry = {
        "ticket_id": ticket_id,
        "done": False,
        "error": None,
        "current_step": "image_forensics" if has_image else "rag_retrieval",
        "stages": stages,
        "_updated_ts": time.time(),
    }
    with _PIPELINE_PROGRESS_LOCK:
        _PIPELINE_PROGRESS[ticket_id] = entry
        _prune_pipeline_progress_locked()
    return entry


def mark_pipeline_stage(
    ticket_id: str,
    step_key: str,
    *,
    status: str,
    detail: str = "",
    duration_ms: float | None = None,
    done: bool | None = None,
    error: str | None = None,
    meta: dict[str, Any] | None = None,
) -> None:
    """Update one pipeline stage state in thread-safe memory as background execution advances."""
    with _PIPELINE_PROGRESS_LOCK:
        entry = _PIPELINE_PROGRESS.get(ticket_id)
        if entry is None:
            entry = {
                "ticket_id": ticket_id,
                "done": False,
                "error": None,
                "current_step": step_key,
                "stages": [
                    {
                        "key": k,
                        "title": title,
                        "status": "pending",
                        "detail": "",
                        "duration_ms": None,
                    }
                    for k, title in _PIPELINE_STAGE_CATALOG
                ],
                "_updated_ts": time.time(),
            }
            _PIPELINE_PROGRESS[ticket_id] = entry

        for st_obj in entry["stages"]:
            if st_obj["key"] == step_key:
                st_obj["status"] = status
                if detail:
                    st_obj["detail"] = detail
                if duration_ms is not None:
                    st_obj["duration_ms"] = round(float(duration_ms), 1)
                break
        if status == "running":
            entry["current_step"] = step_key
        elif status == "completed":
            next_running = next(
                (s["key"] for s in entry["stages"] if s["status"] == "running"),
                None,
            )
            if not next_running:
                next_pending = next(
                    (s["key"] for s in entry["stages"] if s["status"] == "pending"),
                    None,
                )
                entry["current_step"] = next_pending
        if done is not None:
            entry["done"] = bool(done)
            if entry["done"]:
                for st_obj in entry["stages"]:
                    if st_obj["status"] in {"pending", "running"}:
                        st_obj["status"] = "completed"
                        if str(st_obj.get("detail") or "").endswith("..."):
                            st_obj["detail"] = ""
                    elif st_obj["status"] == "completed" and str(st_obj.get("detail") or "").endswith("..."):
                        st_obj["detail"] = ""
                entry["current_step"] = None
        if error:
            entry["error"] = error
        if meta:
            for k, v in meta.items():
                entry[k] = v
        entry["_updated_ts"] = time.time()


def get_pipeline_progress(db: Session, ticket_id: str) -> dict[str, Any]:
    """Return live submission pipeline stages from active memory or committed AgentTrace spans."""
    with _PIPELINE_PROGRESS_LOCK:
        mem = _PIPELINE_PROGRESS.get(ticket_id)
        mem_copy = json.loads(json.dumps(mem)) if mem is not None else None

    if mem_copy is not None and not mem_copy.get("done"):
        stages = mem_copy["stages"]
        completed_count = sum(1 for s in stages if s["status"] == "completed")
        return {
            "ticket_id": ticket_id,
            "done": False,
            "error": mem_copy.get("error"),
            "current_step": mem_copy.get("current_step"),
            "completed_count": completed_count,
            "total_count": len(stages),
            "incident_id": mem_copy.get("incident_id"),
            "status": mem_copy.get("status"),
            "stages": stages,
        }

    if mem_copy is not None and mem_copy.get("done"):
        stages = mem_copy["stages"]
        return {
            "ticket_id": ticket_id,
            "done": True,
            "error": mem_copy.get("error"),
            "current_step": None,
            "completed_count": len(stages),
            "total_count": len(stages),
            "incident_id": mem_copy.get("incident_id"),
            "status": mem_copy.get("status"),
            "stages": stages,
        }

    ticket = db.query(Grievance).filter(Grievance.ticket_id == ticket_id).first()
    traces = (
        db.query(AgentTrace)
        .filter(AgentTrace.ticket_id == ticket_id)
        .order_by(AgentTrace.id.asc())
        .all()
    )
    by_step = {t.step_name: t for t in traces if t.step_name}
    all_committed = "action_executor" in by_step or bool(ticket and ticket.incident_id)
    stages_out: list[dict[str, Any]] = []
    for key, title in _PIPELINE_STAGE_CATALOG:
        tr = by_step.get(key)
        if tr is not None:
            detail = ""
            try:
                out_obj = json.loads(tr.output_json or "{}")
            except Exception:
                out_obj = {}
            if key == "rag_retrieval":
                detail = f"{int(out_obj.get('match_count') or 0)} similar case match(es)"
            elif key == "duplicate_clustering" and out_obj.get("incident_id"):
                detail = f"Cluster {out_obj.get('incident_id')}"
            elif key == "policy_gate":
                detail = str(out_obj.get("decision") or "")
            elif key == "predictive_sla" and out_obj.get("sla_days") is not None:
                detail = f"{out_obj.get('sla_days')}d SLA window"
            elif key == "action_executor" and out_obj.get("status"):
                detail = str(out_obj.get("status"))
            stages_out.append(
                {
                    "key": key,
                    "title": title,
                    "status": "completed",
                    "detail": detail,
                    "duration_ms": tr.duration_ms,
                }
            )
        elif key == "intake_handoff" and ticket is not None:
            stages_out.append(
                {
                    "key": key,
                    "title": title,
                    "status": "completed",
                    "detail": f"Ticket {ticket_id} registered",
                    "duration_ms": 0.0,
                }
            )
        elif key == "image_forensics" and ticket is not None and all_committed:
            stages_out.append(
                {
                    "key": key,
                    "title": title,
                    "status": "completed",
                    "detail": "Evidence check complete",
                    "duration_ms": 0.0,
                }
            )
        else:
            stages_out.append(
                {
                    "key": key,
                    "title": title,
                    "status": "completed" if all_committed else "pending",
                    "detail": "",
                    "duration_ms": None,
                }
            )

    completed_count = sum(1 for s in stages_out if s["status"] == "completed")
    return {
        "ticket_id": ticket_id,
        "done": all_committed,
        "error": None,
        "current_step": None if all_committed else next(
            (s["key"] for s in stages_out if s["status"] != "completed"), None
        ),
        "completed_count": completed_count,
        "total_count": len(stages_out),
        "incident_id": ticket.incident_id if ticket else None,
        "status": ticket.status if ticket else None,
        "stages": stages_out,
    }


def _langfuse_configured() -> bool:
    pub = (os.getenv("LANGFUSE_PUBLIC_KEY") or "").strip()
    sec = (os.getenv("LANGFUSE_SECRET_KEY") or "").strip()
    return bool(
        pub
        and sec
        and not pub.startswith("your_")
        and not sec.startswith("your_")
    )


def _safe_observe(
    name: str,
    as_type: str = "span",
    *,
    capture_input: bool = True,
    capture_output: bool = True,
) -> Callable:
    """Apply Langfuse @observe() when keys are configured; gracefully no-op offline."""
    def decorator(func: Callable) -> Callable:
        observed_func = observe(
            name=name,
            as_type=as_type,
            capture_input=capture_input,
            capture_output=capture_output,
        )(func)

        @wraps(func)
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            if _langfuse_configured():
                try:
                    return observed_func(*args, **kwargs)
                except Exception:
                    return func(*args, **kwargs)
            return func(*args, **kwargs)

        return wrapper

    return decorator


def _update_langfuse_span(
    *,
    input_data: Any | None = None,
    output_data: Any | None = None,
    metadata: dict[str, Any] | None = None,
) -> None:
    """Attach clean structured JSON (PII-safe, zero db objects) to active Langfuse span."""
    if not _langfuse_configured():
        return
    try:
        client = get_client()
        kwargs: dict[str, Any] = {}
        if input_data is not None:
            kwargs["input"] = input_data
        if output_data is not None:
            kwargs["output"] = output_data
        if metadata is not None:
            kwargs["metadata"] = metadata
        if kwargs:
            client.update_current_span(**kwargs)
    except Exception:
        pass


def _redact_text_pii(text: str | None) -> str:
    cleaned = str(text or "").strip()
    if not cleaned:
        return ""
    cleaned = re.sub(
        r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b",
        "[REDACTED_EMAIL]",
        cleaned,
    )
    cleaned = re.sub(r"(?<!\w)(?:\+?91[-\s]?)?\d{10}\b", "[REDACTED_PHONE]", cleaned)
    return cleaned


def _current_langfuse_info() -> tuple[str | None, str | None]:
    if not _langfuse_configured():
        return None, None
    try:
        client = get_client()
        trace_id = client.get_current_trace_id()
        host = (
            os.getenv("LANGFUSE_BASE_URL")
            or os.getenv("LANGFUSE_HOST")
            or "https://cloud.langfuse.com"
        ).rstrip("/")
        url = f"{host}/trace/{trace_id}" if trace_id else None
        return trace_id, url
    except Exception:
        return None, None


def _record_span(
    db: Session,
    trace_id: str,
    ticket_id: str | None,
    langfuse_url: str | None,
    step_name: str,
    agent_name: str,
    input_data: Any,
    output_data: Any,
    duration_ms: float,
    status: str = "SUCCESS",
) -> None:
    span = AgentTrace(
        trace_id=trace_id,
        ticket_id=ticket_id,
        langfuse_url=langfuse_url,
        step_name=step_name,
        agent_name=agent_name,
        status=status,
        duration_ms=round(duration_ms, 2),
        input_json=json.dumps(input_data, default=str, ensure_ascii=False),
        output_json=json.dumps(output_data, default=str, ensure_ascii=False),
        timestamp=datetime.now(timezone.utc),
    )
    db.add(span)


@contextmanager
def _timed_step():
    start = time.perf_counter()
    timing = {"ms": 0.0}
    try:
        yield timing
    finally:
        timing["ms"] = (time.perf_counter() - start) * 1000.0


@_safe_observe(name="intake_agent_handoff", as_type="agent", capture_input=False, capture_output=False)
def _step_intake_handoff(
    *,
    ticket_id: str,
    raw_input_safe: str,
    description_safe: str,
    language: str,
    category_id: str,
    taluka: str,
    location_safe: str,
    urgency: str,
    sentiment: str,
    confidence: float,
    model_used: str,
    security_flags: list[dict[str, Any]],
    image_advisory_note: str | None,
) -> dict[str, Any]:
    input_payload = {
        "ticket_id": ticket_id,
        "raw_input": raw_input_safe,
        "language": language,
        "model_used": model_used,
    }
    output_payload = {
        "handoff_target": "Agent 03 (RAG) & Agent 02 (Policy Gate)",
        "extracted_structured_draft": {
            "category_id": category_id,
            "description": description_safe,
            "taluka": taluka,
            "location": location_safe,
            "urgency": urgency,
            "sentiment": sentiment,
            "confidence": round(float(confidence), 4),
            "language": language,
        },
        "security_flags": security_flags,
        "image_advisory_note": image_advisory_note,
    }
    _update_langfuse_span(input_data=input_payload, output_data=output_payload)
    return output_payload


@_safe_observe(name="rag_memory_retrieval", as_type="retriever", capture_input=False, capture_output=False)
def _step_rag_retrieval(
    query_text: str,
    category_id: str | None,
    k: int = 3,
    taluka: str | None = None,
    location: str | None = None,
    query_language: str | None = None,
    db: Any = None,
    exclude_ticket_id: str | None = None,
) -> dict[str, Any]:
    result = case_memory_agent.run(
        query_text=query_text,
        category_id=category_id,
        k=k,
        taluka=taluka,
        location=location,
        query_language=query_language,
        db=db,
        exclude_ticket_id=exclude_ticket_id,
    )
    cases = result.get("similar_cases") or []
    fb_cases = result.get("fallback_cases") or []
    _update_langfuse_span(
        input_data={
            "query_text": _redact_text_pii(query_text),
            "category_id": category_id,
            "taluka": taluka,
            "location": _redact_text_pii(location),
            "k": k,
        },
        output_data={
            "match_count": len(cases),
            "advisory_fallback_count": len(fb_cases),
            "top_similarity_score": (
                cases[0].get("similarity_score", 0.0)
                if cases
                else (fb_cases[0].get("similarity_score", 0.0) if fb_cases else 0.0)
            ),
            "retrieved_cases": [
                {
                    "grievance_id": c.get("grievance_id"),
                    "category_id": c.get("category_id"),
                    "taluka": c.get("broad_location_taluka"),
                    "locality": c.get("broad_location_locality"),
                    "similarity_score": c.get("similarity_score"),
                    "resolution_actor": c.get("resolution_actor"),
                    "duration_days": c.get("duration_days"),
                    "citizen_feedback": c.get("citizen_feedback"),
                    "resolution_text": c.get("resolution_text"),
                }
                for c in cases
            ],
            "advisory_fallback_cases": [
                {
                    "grievance_id": c.get("grievance_id"),
                    "match_scope": c.get("match_scope"),
                    "category_id": c.get("category_id"),
                    "taluka": c.get("broad_location_taluka"),
                    "locality": c.get("broad_location_locality"),
                    "similarity_score": c.get("similarity_score"),
                    "status": c.get("status"),
                    "resolution_text": c.get("resolution_text"),
                }
                for c in fb_cases
            ],
            "evidence_rationale": result.get("evidence_rationale"),
        },
    )
    return result


@_safe_observe(name="duplicate_clustering", as_type="span", capture_input=False, capture_output=False)
def _step_duplicate_clustering(
    db: Session,
    query_text: str,
    taluka: str | None,
    category_id: str | None,
    urgency: str,
    summary: str,
    location: str | None = None,
    precomputed_embedding: Any | None = None,
    exclude_ticket_id: str | None = None,
) -> dict[str, Any]:
    embedding = precomputed_embedding if precomputed_embedding is not None else encode_text(query_text)
    embedding_json = cache_text_embedding(query_text, embedding)
    result = duplicate_detector_agent.run(
        db=db,
        embedding=embedding,
        taluka=taluka,
        category_id=category_id,
        urgency=urgency,
        summary=summary,
        location=location,
        exclude_ticket_id=exclude_ticket_id,
    )
    _update_langfuse_span(
        input_data={
            "taluka": taluka,
            "location": _redact_text_pii(location),
            "category_id": category_id,
            "urgency": urgency,
        },
        output_data=dict(result),
    )
    result["_embedding_json"] = embedding_json
    return result


@_safe_observe(name="policy_risk_gate", as_type="evaluator", capture_input=False, capture_output=False)
def _step_policy_gate(
    db: Session,
    category_id: str | None,
    confidence: float,
    similar_cases: list[dict[str, Any]],
    image_advisory_note: str | None = None,
    taluka: str | None = None,
    security_flags: list[dict[str, Any]] | None = None,
    intake_handoff: dict[str, Any] | None = None,
    sensitive_cue_note: str | None = None,
    draft_advisory_note: str | None = None,
    effective_policy: dict[str, Any] | None = None,
):
    decision = policy_gate_agent.run(
        db=db,
        category_id=category_id,
        confidence=confidence,
        similar_cases=similar_cases,
        image_advisory_note=image_advisory_note,
        taluka=taluka,
        security_flags=security_flags,
        sensitive_cue_note=sensitive_cue_note,
        draft_advisory_note=draft_advisory_note,
        effective_policy=effective_policy,
    )
    top_case = similar_cases[0] if similar_cases else None
    _update_langfuse_span(
        input_data={
            "from_intake_agent": intake_handoff or {
                "category_id": category_id,
                "confidence": round(float(confidence), 4),
                "taluka": taluka,
            },
            "from_rag_agent": {
                "match_count": len(similar_cases),
                "top_precedent_id": top_case.get("grievance_id") if top_case else None,
                "top_precedent_similarity": decision.top_precedent_similarity,
                "has_documented_resolution": bool(top_case and top_case.get("resolution_text")),
            },
            "image_advisory_note": image_advisory_note,
            "sensitive_cue_note": sensitive_cue_note,
            "draft_advisory_note": draft_advisory_note,
            "security_flags": security_flags or [],
        },
        output_data=decision.to_dict(),
    )
    return decision


@_safe_observe(name="decision_outcome", as_type="evaluator", capture_input=False, capture_output=False)
def _step_decision_outcome(
    *,
    policy_decision: Any,
    eff_policy: dict[str, Any],
    similar_cases: list[dict[str, Any]],
    image_advisory_note: str | None,
    security_flags: list[dict[str, Any]],
) -> dict[str, Any]:
    approved = bool(
        policy_decision.decision == "AUTO_RESOLVE" and policy_decision.allow_auto_close
    )
    if approved:
        final_route = "AUTO_RESOLVED"
        verdict = (
            f"APPROVED AUTO-RESOLUTION: Safe non-sensitive category ({policy_decision.category_id}), "
            f"confidence={policy_decision.confidence:.2f} >= 0.85, and verified historical RAG precedent "
            f"({policy_decision.top_precedent_similarity:.4f} >= 0.85). {policy_decision.reason}"
        )
    elif policy_decision.decision == "HUMAN_REVIEW":
        final_route = "HUMAN_REVIEW_QUEUE"
        verdict = (
            f"REJECTED AUTO-RESOLUTION -> Routed to Human Review Queue: {policy_decision.reason}"
        )
    else:
        final_route = "DEPARTMENT_OFFICER_QUEUE"
        verdict = (
            f"REJECTED AUTO-RESOLUTION -> Routed to Department Officer Queue "
            f"({policy_decision.responsible_department_id}): {policy_decision.reason}"
        )

    checks = {
        "category_active_master_found": policy_decision.category is not None,
        "non_sensitive": not policy_decision.sensitive,
        "identity_hiding_off": not policy_decision.identity_hiding,
        "category_auto_resolution_allowed": bool(policy_decision.auto_resolution_allowed),
        "local_require_review_off": not bool(eff_policy.get("local_require_review")),
        "confidence_ge_0_85": float(policy_decision.confidence) >= 0.85,
        "rag_precedent_similarity_ge_0_85": float(policy_decision.top_precedent_similarity) >= 0.85,
        "rag_precedent_has_resolution": bool(similar_cases and similar_cases[0].get("resolution_text")),
        "no_image_advisory_flag": not bool(image_advisory_note),
        "no_prompt_injection_flag": not bool(security_flags),
    }
    outcome = {
        "policy_decision": policy_decision.decision,
        "final_route": final_route,
        "auto_resolution_approved": approved,
        "requires_human_review": bool(policy_decision.requires_human_review),
        "verdict_summary": verdict,
        "checks": checks,
        "assigned_department_id": policy_decision.responsible_department_id,
        "assigned_department": policy_decision.responsible_department,
        "sla_days": int(eff_policy.get("sla_days") or policy_decision.sla_days),
    }
    _update_langfuse_span(
        input_data={
            "policy_gate_decision": policy_decision.decision,
            "category_id": policy_decision.category_id,
            "confidence": policy_decision.confidence,
            "top_precedent_similarity": policy_decision.top_precedent_similarity,
        },
        output_data=outcome,
    )
    return outcome


@_safe_observe(name="predictive_sla_evaluation", as_type="span", capture_input=False, capture_output=False)
def _step_predictive_sla(
    db: Session,
    category_id: str | None,
    taluka: str | None,
    sla_days: int,
    created_at: datetime,
    is_resolved: bool,
    department_id: str | None = None,
) -> dict[str, Any]:
    pred = predictive_agent.run(
        db=db,
        category_id=category_id,
        taluka=taluka,
        sla_days=sla_days,
        created_at=created_at,
        is_resolved=is_resolved,
        department_id=department_id,
    )
    _update_langfuse_span(
        input_data={
            "category_id": category_id,
            "taluka": taluka,
            "sla_days": sla_days,
            "is_auto_resolved": is_resolved,
        },
        output_data=pred,
    )
    return pred


@_safe_observe(name="action_executor", as_type="tool", capture_input=False, capture_output=False)
def _step_execute_actions(
    db: Session,
    grievance: Grievance,
    policy_decision: Any,
    sla_prediction: dict[str, Any],
    cluster_info: dict[str, Any],
    similar_cases: list[dict[str, Any]],
    model_name: str,
    citizen_email: str | None = None,
    citizen_phone: str | None = None,
    security_flags: list[dict[str, Any]] | None = None,
    effective_policy: dict[str, Any] | None = None,
    evidence_rationale: str | None = None,
    fallback_cases: list[dict[str, Any]] | None = None,
    async_notifications: bool = True,
) -> dict[str, Any]:
    action_res = action_executor_agent.run(
        db=db,
        grievance=grievance,
        policy_decision=policy_decision,
        sla_prediction=sla_prediction,
        cluster_info=cluster_info,
        similar_cases=similar_cases,
        model_name=model_name,
        citizen_email=citizen_email,
        citizen_phone=citizen_phone,
        security_flags=security_flags,
        effective_policy=effective_policy,
        evidence_rationale=evidence_rationale,
        fallback_cases=fallback_cases,
        async_notifications=async_notifications,
    )
    notif = action_res.get("notifications") or {}
    email_meta = notif.get("email") if isinstance(notif.get("email"), dict) else {}
    sms_meta = notif.get("sms") if isinstance(notif.get("sms"), dict) else {}
    _update_langfuse_span(
        input_data={
            "ticket_id": grievance.ticket_id,
            "incident_id": action_res.get("incident_id"),
            "policy_decision": policy_decision.decision,
            "department_id": policy_decision.responsible_department_id,
            "sensitive": bool(policy_decision.sensitive),
            "identity_hiding": bool(policy_decision.identity_hiding),
        },
        output_data={
            "ticket_id": action_res.get("ticket_id"),
            "incident_id": action_res.get("incident_id"),
            "department_id": action_res.get("department_id"),
            "assignee": action_res.get("assignee"),
            "status": action_res.get("status"),
            "escalation_alert_sent": action_res.get("escalation_alert_sent"),
            "dispatched_channels": action_res.get("dispatched_channels"),
            "citizen_notifications": {
                "email_channel": email_meta.get("channel"),
                "email_sent": bool(email_meta.get("channel")) and email_meta.get("channel") != "SKIPPED_NO_EMAIL",
                "sms_channel": sms_meta.get("channel"),
                "sms_sent": bool(sms_meta.get("channel")) and sms_meta.get("channel") != "SKIPPED_NO_PHONE",
                "pii_redacted": bool(policy_decision.identity_hiding),
            },
        },
    )
    return action_res


@_safe_observe(name="conversational_intake", as_type="agent", capture_input=False, capture_output=False)
def run_intake_agent(
    db: Session,
    raw_input: str,
    audio_base64: str | None = None,
    audio_mime_type: str | None = None,
    conversation_history: list[dict[str, str]] | None = None,
    image_base64: str | None = None,
    image_mime_type: str | None = None,
    current_draft: dict[str, Any] | None = None,
    device_location: dict[str, Any] | None = None,
    language_hint: str | None = None,
) -> dict[str, Any]:
    """Execute Agent 01 (Conversational Intake) with Langfuse + SQLite tracing."""
    lf_trace_id, langfuse_url = _current_langfuse_info()
    trace_id = lf_trace_id or f"TRC-{uuid.uuid4().hex[:12].upper()}"

    with _timed_step() as t0:
        draft = intake_agent.run(
            db=db,
            raw_input=raw_input,
            audio_base64=audio_base64,
            audio_mime_type=audio_mime_type,
            conversation_history=conversation_history,
            image_base64=image_base64,
            image_mime_type=image_mime_type,
            current_draft=current_draft,
            device_location=device_location,
            language_hint=language_hint,
        )
    _update_langfuse_span(
        input_data={
            "raw_input_preview": _redact_text_pii((raw_input or "")[:200]),
            "has_audio": bool(audio_base64),
            "has_image": bool(image_base64),
            "has_gps": bool(device_location and (device_location.get("lat") is not None)),
        },
        output_data={
            "category_id": draft.get("category_id"),
            "taluka": draft.get("taluka"),
            "language": draft.get("language"),
            "urgency": draft.get("urgency"),
            "confidence": draft.get("confidence"),
            "missing_details": draft.get("missing_details"),
            "model_used": draft.get("model_used"),
        },
    )

    _record_span(
        db,
        trace_id,
        None,
        langfuse_url,
        step_name="conversational_intake",
        agent_name=intake_agent.display_name,
        input_data={
            "raw_input_preview": (raw_input or "")[:200],
            "has_audio": bool(audio_base64),
            "has_image": bool(image_base64),
        },
        output_data={
            "category_id": draft.get("category_id"),
            "taluka": draft.get("taluka"),
            "language": draft.get("language"),
            "urgency": draft.get("urgency"),
            "confidence": draft.get("confidence"),
            "missing_details": draft.get("missing_details"),
            "model_used": draft.get("model_used"),
        },
        duration_ms=t0["ms"],
    )
    db.commit()

    return {
        "draft": draft,
        "trace_id": trace_id,
        "langfuse_url": langfuse_url,
    }


def _resolve_domain_dept_id(
    db: Session,
    *,
    category_id: str,
    taluka: str | None,
    version_id: str | None,
    preferred_dept_ids: set[str],
    primary_dept_id: str | None,
    fallback_dept_id: str,
) -> str:
    """Resolve the active department_id for a domain respecting V1-V4 local policy overrides."""
    if primary_dept_id and primary_dept_id in preferred_dept_ids:
        return primary_dept_id
    eff = resolve_effective_policy(db, category_id=category_id, taluka=taluka, version_id=version_id)
    return str(eff.get("department_id") or fallback_dept_id).strip()


def maybe_link_multi_department_tasks(
    db: Session,
    ticket: Grievance,
    *,
    actor: str = "AI Workflow Coordinator",
    audit_actor: str | None = None,
) -> list[Any]:
    """Build and link policy-aware multi-department tasks when a complaint impacts multiple infrastructure teams."""
    existing = db.query(CategoryMaster).first()  # keep import usage clean
    _ = existing
    from app.database import GrievanceTask

    if db.query(GrievanceTask.task_id).filter(GrievanceTask.ticket_id == ticket.ticket_id).first() is not None:
        return []

    lowered = f"{ticket.raw_input or ''} {ticket.description or ''}".lower()
    active_depts = {d.department_id: d for d in db.query(Department).all()}
    taluka = ticket.taluka
    ver = ticket.policy_version
    primary_dept = ticket.department_id

    has_water = bool(
        re.search(
            r"\b(burst pipe|burst water|water pipe|water line|water leak|water main|drinking water|water supply|pipeline|leak)\b",
            lowered,
        )
        or any(w in lowered for w in ("पाईप", "पाणी", "पाइप"))
    )
    has_sanitation = bool(
        re.search(
            r"\b(sewer|sewage|overflowing drain|blocked drain|drainage|garbage dump|sanitation waste)\b",
            lowered,
        )
    )
    has_light = bool(
        re.search(
            r"\b(streetlight|street light|electric|electricity|power line|live wire|transformer|power pole|lamp|wire)\b",
            lowered,
        )
        or any(w in lowered for w in ("दिवा", "बिजली", "लाइट"))
    )
    has_road = bool(
        re.search(
            r"\b(road|pothole|pavement|footpath|asphalt|culvert|highway)\b",
            lowered,
        )
        or any(w in lowered for w in ("रस्ता", "सड़क", "गड्ढ"))
    )

    domain_depts: list[tuple[str, str]] = []
    if has_water:
        wid = _resolve_domain_dept_id(
            db,
            category_id="C003",
            taluka=taluka,
            version_id=ver,
            preferred_dept_ids={"D002", "D022"},
            primary_dept_id=primary_dept,
            fallback_dept_id="D002",
        )
        if wid in active_depts:
            domain_depts.append(("water", wid))
    if has_sanitation:
        sid = _resolve_domain_dept_id(
            db,
            category_id="C008",
            taluka=taluka,
            version_id=ver,
            preferred_dept_ids={"D003", "D023"},
            primary_dept_id=primary_dept,
            fallback_dept_id="D003",
        )
        if sid in active_depts:
            domain_depts.append(("sanitation", sid))
    if has_light:
        eid = _resolve_domain_dept_id(
            db,
            category_id="C009",
            taluka=taluka,
            version_id=ver,
            preferred_dept_ids={"D005"},
            primary_dept_id=primary_dept,
            fallback_dept_id="D005",
        )
        if eid in active_depts:
            domain_depts.append(("electricity", eid))
    if has_road:
        rid = _resolve_domain_dept_id(
            db,
            category_id="C001",
            taluka=taluka,
            version_id=ver,
            preferred_dept_ids={"D001", "D021"},
            primary_dept_id=primary_dept,
            fallback_dept_id="D001",
        )
        if rid in active_depts:
            domain_depts.append(("road", rid))

    seen_ids = {d for _, d in domain_depts}
    if len(seen_ids) < 2:
        return []

    if primary_dept and primary_dept in active_depts and primary_dept not in seen_ids:
        domain_depts.insert(0, ("primary", primary_dept))

    upstream_key = next((k for k, d in domain_depts if d in {"D002", "D022", "D003", "D023"}), None)
    tasks_spec: list[dict[str, Any]] = []
    emitted_depts: set[str] = set()
    for key, dept_id in domain_depts:
        if dept_id in emitted_depts:
            continue
        emitted_depts.add(dept_id)
        dept_obj = active_depts.get(dept_id)
        dept_label = dept_obj.department_name if dept_obj else dept_id
        if key == "road" and upstream_key and upstream_key != key:
            tasks_spec.append(
                {
                    "key": key,
                    "title": f"{dept_label}: Surface & road restoration (waits for utility fix)",
                    "owner_department_id": dept_id,
                    "depends_on_key": upstream_key,
                    "deadline_hours": 72,
                }
            )
        else:
            tasks_spec.append(
                {
                    "key": key,
                    "title": f"{dept_label}: Field inspection & repair for {ticket.location or ticket.taluka or 'site'}",
                    "owner_department_id": dept_id,
                    "deadline_hours": 24,
                }
            )
    if len(tasks_spec) < 2:
        return []
    return create_linked_tasks(db, ticket=ticket, tasks_spec=tasks_spec, actor=actor, audit_actor=audit_actor)


@_safe_observe(name="grievance_agentic_pipeline", as_type="agent", capture_input=False, capture_output=False)
def run_grievance_pipeline(
    db: Session,
    ticket_id: str,
    citizen_name: str | None,
    citizen_contact: str | None,
    raw_input: str,
    language: str,
    description: str,
    location: str,
    taluka: str,
    category_id: str,
    urgency: str,
    sentiment: str,
    confidence: float,
    model_used: str = "deterministic-offline-fallback",
    citizen_email: str | None = None,
    citizen_phone: str | None = None,
    image_advisory_note: str | None = None,
    answers_json: dict[str, Any] | str | None = None,
    idempotency_key: str | None = None,
    image_base64: str | None = None,
    draft_advisory_note: str | None = None,
    existing_grievance: Grievance | None = None,
    async_notifications: bool = True,
) -> dict[str, Any]:
    """
    Orchestrate the full pipeline with structured Chain-of-Thought Langfuse spans:
    Intake Handoff -> Vector RAG -> Duplicate Clustering -> Policy Gate -> Decision Outcome -> Predictive SLA -> Action Executor
    """
    lf_trace_id, langfuse_url = _current_langfuse_info()
    trace_id = lf_trace_id or f"TRC-{uuid.uuid4().hex[:12].upper()}"
    now = get_effective_now(db)

    inj_raw = inspect_untrusted_text(raw_input, source="citizen_raw_input")
    inj_desc = inspect_untrusted_text(description, source="citizen_description")
    security_flags: list[dict[str, Any]] = list(inj_raw["findings"]) + list(inj_desc["findings"])

    safe_desc = inj_desc["sanitized_text"] if inj_desc["detected"] else description
    safe_raw = inj_raw["sanitized_text"] if inj_raw["detected"] else raw_input
    sensitive_check = detect_sensitive_cue(f"{safe_raw}\n{safe_desc}")
    query_text = (safe_desc or safe_raw).strip()
    buffered_spans: list[tuple[str, str, Any, Any, float]] = []

    eff_policy = resolve_effective_policy(db, category_id=category_id, taluka=taluka)
    is_identity_protected = bool(eff_policy.get("identity_hiding"))
    trace_raw = (
        "[REDACTED - IDENTITY PROTECTED]"
        if is_identity_protected
        else _redact_text_pii(safe_raw)
    )
    trace_desc = _redact_text_pii(safe_desc)
    trace_loc = (
        f"[REDACTED - BROAD TALUKA ONLY: {taluka or 'Nanded'}]"
        if is_identity_protected
        else _redact_text_pii(location)
    )

    _update_langfuse_span(
        input_data={
            "ticket_id": ticket_id,
            "taluka": taluka,
            "location": trace_loc,
            "category_id": category_id,
            "policy_version": eff_policy["version_id"],
            "language": language,
            "urgency": urgency,
            "confidence": round(float(confidence), 4),
            "intake_model": model_used,
            "identity_protected": is_identity_protected,
        }
    )

    # 0. Intake Agent -> Policy Agent Structured Hand-Off Span
    mark_pipeline_stage(ticket_id, "intake_handoff", status="running", detail="Validating structured grievance payload...")
    with _timed_step() as t0:
        intake_handoff = _step_intake_handoff(
            ticket_id=ticket_id,
            raw_input_safe=trace_raw,
            description_safe=trace_desc,
            language=language,
            category_id=category_id,
            taluka=taluka,
            location_safe=trace_loc,
            urgency=urgency,
            sentiment=sentiment,
            confidence=confidence,
            model_used=model_used,
            security_flags=list(security_flags),
            image_advisory_note=image_advisory_note,
        )
    mark_pipeline_stage(
        ticket_id,
        "intake_handoff",
        status="completed",
        detail=f"Ticket {ticket_id} hand-off prepared",
        duration_ms=t0["ms"],
    )
    buffered_spans.append((
        "intake_handoff",
        intake_agent.display_name,
        {"ticket_id": ticket_id, "language": language, "model_used": model_used},
        intake_handoff,
        t0["ms"],
    ))

    shared_embedding = encode_text(query_text) if query_text else None

    # 1. RAG Case Memory (Agent 03) + Prompt-Injection Sanitization BEFORE Evidence Synthesis
    mark_pipeline_stage(
        ticket_id,
        "rag_retrieval",
        status="running",
        detail=f"Retrieving matching {category_id} precedents...",
    )
    with _timed_step() as t1:
        rag_result = _step_rag_retrieval(
            query_text=query_text,
            category_id=category_id,
            k=3,
            taluka=taluka,
            location=trace_loc if is_identity_protected else location,
            query_language=language,
            db=db,
            exclude_ticket_id=ticket_id,
        )
        raw_similar_cases = rag_result["similar_cases"]
        raw_fallback_cases = rag_result.get("fallback_cases") or []
        similar_cases, rag_findings = sanitize_precedents_for_prompt(raw_similar_cases)
        fallback_cases, fb_findings = sanitize_precedents_for_prompt(raw_fallback_cases)
        if rag_findings or fb_findings:
            security_flags.extend(rag_findings + fb_findings)
        # Re-synthesize rationale STRICTLY from sanitized precedents so injections cannot leak into rationale
        evidence_rationale = synthesize_case_evidence(
            similar_cases,
            taluka=taluka,
            location=location,
            fallback_cases=fallback_cases,
            query_language=language,
        )
    mark_pipeline_stage(
        ticket_id,
        "rag_retrieval",
        status="completed",
        detail=f"{len(similar_cases)} similar precedent match(es) retrieved",
        duration_ms=t1["ms"],
    )
    buffered_spans.append((
        "rag_retrieval",
        case_memory_agent.display_name,
        {
            "raw_input_preview": (trace_raw or "")[:240],
            "query_text": trace_desc or trace_raw,
            "language": language,
            "embedding_model": EMBEDDING_MODEL_NAME,
            "category_id": category_id,
            "taluka": taluka,
            "location": trace_loc,
            "k": 3,
        },
        {
            "match_count": len(similar_cases),
            "fallback_count": len(fallback_cases),
            "match_scopes": sorted({str(c.get("match_scope") or "LOCAL") for c in similar_cases}),
            "evidence_rationale": evidence_rationale,
            "top_matches": similar_cases,
            "advisory_fallback_matches": fallback_cases,
            "rag_injection_blocked": len(rag_findings) + len(fb_findings),
        },
        t1["ms"],
    ))

    # 2. Duplicate Clustering (Agent 04)
    mark_pipeline_stage(
        ticket_id,
        "duplicate_clustering",
        status="running",
        detail=f"Checking semantic + geo proximity in {taluka or 'Nanded'}...",
    )
    with _timed_step() as t2:
        cluster_info = _step_duplicate_clustering(
            db=db,
            query_text=query_text,
            taluka=taluka,
            location=location,
            category_id=category_id,
            urgency=urgency,
            summary=safe_desc or safe_raw,
            precomputed_embedding=shared_embedding,
            exclude_ticket_id=ticket_id if existing_grievance is not None else None,
        )
        embedding_json_val = cluster_info.pop("_embedding_json", None)
    mark_pipeline_stage(
        ticket_id,
        "duplicate_clustering",
        status="completed",
        detail=f"Linked {cluster_info.get('incident_id') or 'cluster'} ({cluster_info.get('ticket_count', 1)} ticket(s))",
        duration_ms=t2["ms"],
    )
    buffered_spans.append((
        "duplicate_clustering",
        duplicate_detector_agent.display_name,
        {"taluka": taluka, "location": trace_loc, "category_id": category_id, "urgency": urgency},
        cluster_info,
        t2["ms"],
    ))

    # 3. Policy Gate (Agent 02) respecting active PolicyVersion + LocalRule + Security Guardrails
    field_defs = get_active_field_defs(db, eff_policy["version_id"])
    field_map = {f["field_id"]: f for f in field_defs}
    ans_validation = validate_answers_against_fields(
        answers_json,
        "|".join(eff_policy["required_fields"]),
        field_map,
    )

    sensitive_cue_note = (
        sensitive_check["note"]
        if (sensitive_check["detected"] and not eff_policy["sensitive"])
        else None
    )

    mark_pipeline_stage(
        ticket_id,
        "policy_gate",
        status="running",
        detail=f"Evaluating {eff_policy['version_id']} policy rules & sensitivity...",
    )
    with _timed_step() as t3:
        policy_decision = _step_policy_gate(
            db=db,
            category_id=category_id,
            confidence=confidence,
            similar_cases=similar_cases,
            image_advisory_note=image_advisory_note,
            taluka=taluka,
            security_flags=security_flags or None,
            intake_handoff=intake_handoff.get("extracted_structured_draft"),
            sensitive_cue_note=sensitive_cue_note,
            draft_advisory_note=draft_advisory_note,
            effective_policy=eff_policy,
        )
    buffered_spans.append((
        "policy_gate",
        policy_gate_agent.display_name,
        {
            "category_id": category_id,
            "taluka": taluka,
            "policy_version": eff_policy["version_id"],
            "confidence": confidence,
            "top_precedent_similarity": similar_cases[0]["similarity_score"] if similar_cases else 0.0,
            "image_advisory_note": image_advisory_note,
            "sensitive_cue_note": sensitive_cue_note,
            "draft_advisory_note": draft_advisory_note,
            "security_flags": security_flags,
        },
        policy_decision.to_dict(),
        t3["ms"],
    ))

    # 4. Explicit Decision Outcome (Auto-Resolve Approved vs Rejected -> Human Queue)
    with _timed_step() as t_dec:
        decision_outcome = _step_decision_outcome(
            policy_decision=policy_decision,
            eff_policy=eff_policy,
            similar_cases=similar_cases,
            image_advisory_note=image_advisory_note,
            security_flags=security_flags,
        )
    mark_pipeline_stage(
        ticket_id,
        "policy_gate",
        status="completed",
        detail=f"{policy_decision.decision} • priority {urgency}",
        duration_ms=t3["ms"] + t_dec["ms"],
    )
    buffered_spans.append((
        "decision_outcome",
        policy_gate_agent.display_name,
        {"policy_decision": policy_decision.decision, "confidence": confidence},
        decision_outcome,
        t_dec["ms"],
    ))

    # 4. Predictive SLA (Agent 05) using effective policy SLA days
    is_auto_resolved = policy_decision.decision == "AUTO_RESOLVE" and policy_decision.allow_auto_close
    sla_days = int(eff_policy["sla_days"] or policy_decision.sla_days)

    mark_pipeline_stage(
        ticket_id,
        "predictive_sla",
        status="running",
        detail=f"Forecasting p75 SLA risk ({sla_days}d window)...",
    )
    with _timed_step() as t4:
        sla_prediction = _step_predictive_sla(
            db=db,
            category_id=category_id,
            taluka=taluka,
            sla_days=sla_days,
            created_at=now,
            is_resolved=is_auto_resolved,
            department_id=eff_policy["department_id"],
        )
    mark_pipeline_stage(
        ticket_id,
        "predictive_sla",
        status="completed",
        detail=f"{sla_days}d SLA • {int(round(float(sla_prediction.get('breach_risk_score') or 0) * 100))}% risk",
        duration_ms=t4["ms"],
    )
    buffered_spans.append((
        "predictive_sla",
        predictive_agent.display_name,
        {
            "category_id": category_id,
            "taluka": taluka,
            "department_id": eff_policy["department_id"],
            "sla_days": sla_days,
        },
        sla_prediction,
        t4["ms"],
    ))

    # Reuse pre-persisted Grievance when running in background, else create and flush
    if existing_grievance is not None:
        grievance = existing_grievance
        grievance.category_id = category_id
        grievance.urgency = urgency
        grievance.sentiment = sentiment
        grievance.confidence = confidence
        grievance.policy_version = eff_policy["version_id"]
        grievance.answers_json = json.dumps(ans_validation["answers"], ensure_ascii=False)
        grievance.missing_fields_json = json.dumps(ans_validation["missing_fields"], ensure_ascii=False)
        grievance.evidence_mode = eff_policy["evidence_mode"]
        grievance.escalation_hours = eff_policy["escalation_hours"]
        grievance.review_required = bool(eff_policy["review_required"] or policy_decision.requires_human_review)
        grievance.security_flags_json = json.dumps(security_flags, ensure_ascii=False) if security_flags else None
        grievance.embedding_json = embedding_json_val
        if not grievance.last_citizen_reply_at:
            grievance.last_citizen_reply_at = now
        if not grievance.created_at:
            grievance.created_at = now
    else:
        grievance = Grievance(
            ticket_id=ticket_id,
            citizen_name=citizen_name,
            citizen_contact=citizen_contact,
            raw_input=raw_input,
            language=language,
            description=description,
            location=location,
            taluka=taluka,
            category_id=category_id,
            urgency=urgency,
            sentiment=sentiment,
            confidence=confidence,
            policy_version=eff_policy["version_id"],
            answers_json=json.dumps(ans_validation["answers"], ensure_ascii=False),
            missing_fields_json=json.dumps(ans_validation["missing_fields"], ensure_ascii=False),
            evidence_mode=eff_policy["evidence_mode"],
            escalation_hours=eff_policy["escalation_hours"],
            review_required=bool(eff_policy["review_required"] or policy_decision.requires_human_review),
            idempotency_key=(idempotency_key or "").strip() or None,
            security_flags_json=json.dumps(security_flags, ensure_ascii=False) if security_flags else None,
            embedding_json=embedding_json_val,
            last_citizen_reply_at=now,
            created_at=now,
        )
        db.add(grievance)
    db.flush()

    if image_base64:
        register_photo_fingerprint(db, ticket_id=ticket_id, role="before", image_base64=image_base64)

    for step_name, agent_name, input_data, output_data, duration_ms in buffered_spans:
        _record_span(
            db,
            trace_id,
            ticket_id,
            langfuse_url,
            step_name=step_name,
            agent_name=agent_name,
            input_data=input_data,
            output_data=output_data,
            duration_ms=duration_ms,
        )

    # 5. Action Executor (Agent 06)
    mark_pipeline_stage(
        ticket_id,
        "action_executor",
        status="running",
        detail=(
            "Recording in-app confidential alert & department queue..."
            if is_identity_protected
            else "Assigning department owner & sending Email/SMS confirmations..."
        ),
    )
    with _timed_step() as t5:
        action_result = _step_execute_actions(
            db=db,
            grievance=grievance,
            policy_decision=policy_decision,
            sla_prediction=sla_prediction,
            cluster_info=cluster_info,
            similar_cases=similar_cases,
            model_name=f"{model_used}+paraphrase-multilingual-MiniLM-L12-v2",
            citizen_email=citizen_email,
            citizen_phone=citizen_phone,
            security_flags=security_flags or None,
            effective_policy=eff_policy,
            evidence_rationale=evidence_rationale,
            fallback_cases=fallback_cases,
            async_notifications=async_notifications,
        )
    _record_span(
        db,
        trace_id,
        ticket_id,
        langfuse_url,
        step_name="action_executor",
        agent_name=action_executor_agent.display_name,
        input_data={"ticket_id": ticket_id, "policy_decision": policy_decision.decision},
        output_data=action_result,
        duration_ms=t5["ms"],
    )
    maybe_link_multi_department_tasks(
        db,
        grievance,
        actor="AI Workflow Coordinator",
        audit_actor="AI_SYSTEM",
    )
    db.commit()
    mark_pipeline_stage(
        ticket_id,
        "action_executor",
        status="completed",
        detail=(
            "In-app confidential alert recorded"
            if is_identity_protected
            else f"Dispatched ({action_result.get('status')})"
        ),
        duration_ms=t5["ms"],
        done=True,
        meta={
            "incident_id": cluster_info.get("incident_id"),
            "status": action_result.get("status"),
        },
    )

    _update_langfuse_span(
        output_data={
            "ticket_id": ticket_id,
            "incident_id": cluster_info.get("incident_id"),
            "pipeline_flow": "Intake Handoff -> Vector RAG Retrieval -> Policy Gate -> Decision Outcome -> Action Executor",
            "auto_resolution_approved": decision_outcome["auto_resolution_approved"],
            "final_route": decision_outcome["final_route"],
            "verdict_summary": decision_outcome["verdict_summary"],
            "retrieved_case_ids": [c.get("grievance_id") for c in similar_cases],
            "status": action_result.get("status"),
            "department_id": action_result.get("department_id"),
            "dispatched_channels": action_result.get("dispatched_channels"),
            "langfuse_url": langfuse_url,
        }
    )

    return {
        "ticket": grievance,
        "trace_id": trace_id,
        "langfuse_url": langfuse_url,
        "evidence_rationale": evidence_rationale,
        "similar_cases": similar_cases,
        "fallback_cases": fallback_cases,
        "cluster_info": cluster_info,
        "policy_decision": policy_decision.to_dict(),
        "decision_outcome": decision_outcome,
        "sla_prediction": sla_prediction,
        "action_result": action_result,
        "security_flags": security_flags,
        "missing_fields": ans_validation["missing_fields"],
    }
