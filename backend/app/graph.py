"""End-to-end Langfuse-traced grievance pipeline with SQLite local trace persistence."""

from __future__ import annotations

import json
import os
import re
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
from app.agents.memory_rag import (
    EMBEDDING_MODEL_NAME,
    encode_text,
    synthesize_case_evidence,
)
from app.clock import get_effective_now
from app.database import BASE_DIR, AgentTrace, AuditLog, CategoryMaster, Department, Grievance
from app.policy_manager import (
    get_active_field_defs,
    resolve_effective_policy,
    validate_answers_against_fields,
)
from app.security import inspect_untrusted_text, sanitize_precedents_for_prompt
from app.verification import register_photo_fingerprint
from app.workflows import create_linked_tasks

load_dotenv(BASE_DIR / ".env", override=False)


def _langfuse_configured() -> bool:
    pub = (os.getenv("LANGFUSE_PUBLIC_KEY") or "").strip()
    sec = (os.getenv("LANGFUSE_SECRET_KEY") or "").strip()
    return bool(
        pub
        and sec
        and not pub.startswith("your_")
        and not sec.startswith("your_")
    )


def _safe_observe(name: str, as_type: str = "span") -> Callable:
    """Apply Langfuse @observe() when keys are configured; gracefully no-op offline."""
    def decorator(func: Callable) -> Callable:
        observed_func = observe(name=name, as_type=as_type)(func)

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


@_safe_observe(name="rag_memory_retrieval", as_type="retriever")
def _step_rag_retrieval(
    query_text: str,
    category_id: str | None,
    k: int = 3,
    taluka: str | None = None,
    location: str | None = None,
    query_language: str | None = None,
) -> dict[str, Any]:
    return case_memory_agent.run(
        query_text=query_text,
        category_id=category_id,
        k=k,
        taluka=taluka,
        location=location,
        query_language=query_language,
    )


@_safe_observe(name="duplicate_clustering", as_type="span")
def _step_duplicate_clustering(
    db: Session,
    query_text: str,
    taluka: str | None,
    category_id: str | None,
    urgency: str,
    summary: str,
    location: str | None = None,
) -> dict[str, Any]:
    embedding = encode_text(query_text)
    return duplicate_detector_agent.run(
        db=db,
        embedding=embedding,
        taluka=taluka,
        category_id=category_id,
        urgency=urgency,
        summary=summary,
        location=location,
    )


@_safe_observe(name="policy_risk_gate", as_type="evaluator")
def _step_policy_gate(
    db: Session,
    category_id: str | None,
    confidence: float,
    similar_cases: list[dict[str, Any]],
    image_advisory_note: str | None = None,
    taluka: str | None = None,
    security_flags: list[dict[str, Any]] | None = None,
):
    return policy_gate_agent.run(
        db=db,
        category_id=category_id,
        confidence=confidence,
        similar_cases=similar_cases,
        image_advisory_note=image_advisory_note,
        taluka=taluka,
        security_flags=security_flags,
    )


@_safe_observe(name="predictive_sla_evaluation", as_type="span")
def _step_predictive_sla(
    db: Session,
    category_id: str | None,
    taluka: str | None,
    sla_days: int,
    created_at: datetime,
    is_resolved: bool,
) -> dict[str, Any]:
    return predictive_agent.run(
        db=db,
        category_id=category_id,
        taluka=taluka,
        sla_days=sla_days,
        created_at=created_at,
        is_resolved=is_resolved,
    )


@_safe_observe(name="action_executor", as_type="tool")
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
) -> dict[str, Any]:
    return action_executor_agent.run(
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
    )


@_safe_observe(name="conversational_intake", as_type="agent")
def run_intake_agent(
    db: Session,
    raw_input: str,
    audio_base64: str | None = None,
    audio_mime_type: str | None = None,
    conversation_history: list[dict[str, str]] | None = None,
    image_base64: str | None = None,
    image_mime_type: str | None = None,
    current_draft: dict[str, Any] | None = None,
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
    return create_linked_tasks(db, ticket=ticket, tasks_spec=tasks_spec, actor=actor)


@_safe_observe(name="grievance_agentic_pipeline", as_type="agent")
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
) -> dict[str, Any]:
    """
    Orchestrate the full pipeline:
    Security Check -> RAG -> Duplicate Clustering -> Policy Gate -> Predictive SLA -> Action Executor
    """
    lf_trace_id, langfuse_url = _current_langfuse_info()
    trace_id = lf_trace_id or f"TRC-{uuid.uuid4().hex[:12].upper()}"
    now = get_effective_now(db)

    inj_raw = inspect_untrusted_text(raw_input, source="citizen_raw_input")
    inj_desc = inspect_untrusted_text(description, source="citizen_description")
    security_flags: list[dict[str, Any]] = list(inj_raw["findings"]) + list(inj_desc["findings"])

    safe_desc = inj_desc["sanitized_text"] if inj_desc["detected"] else description
    safe_raw = inj_raw["sanitized_text"] if inj_raw["detected"] else raw_input
    query_text = (safe_desc or safe_raw).strip()
    buffered_spans: list[tuple[str, str, Any, Any, float]] = []

    # 1. RAG Case Memory (Agent 03) + Prompt-Injection Sanitization BEFORE Evidence Synthesis
    with _timed_step() as t1:
        rag_result = _step_rag_retrieval(
            query_text=query_text,
            category_id=category_id,
            k=3,
            taluka=taluka,
            location=location,
            query_language=language,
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
    buffered_spans.append((
        "rag_retrieval",
        case_memory_agent.display_name,
        {
            "raw_input_preview": (safe_raw or "")[:240],
            "query_text": query_text,
            "language": language,
            "embedding_model": EMBEDDING_MODEL_NAME,
            "category_id": category_id,
            "taluka": taluka,
            "location": location,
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
    with _timed_step() as t2:
        cluster_info = _step_duplicate_clustering(
            db=db,
            query_text=query_text,
            taluka=taluka,
            location=location,
            category_id=category_id,
            urgency=urgency,
            summary=safe_desc or safe_raw,
        )
    buffered_spans.append((
        "duplicate_clustering",
        duplicate_detector_agent.display_name,
        {"taluka": taluka, "location": location, "category_id": category_id, "urgency": urgency},
        cluster_info,
        t2["ms"],
    ))

    # 3. Policy Gate (Agent 02) respecting active PolicyVersion + LocalRule + Security Guardrails
    eff_policy = resolve_effective_policy(db, category_id=category_id, taluka=taluka)
    field_defs = get_active_field_defs(db, eff_policy["version_id"])
    field_map = {f["field_id"]: f for f in field_defs}
    ans_validation = validate_answers_against_fields(
        answers_json,
        "|".join(eff_policy["required_fields"]),
        field_map,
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
            "security_flags": security_flags,
        },
        policy_decision.to_dict(),
        t3["ms"],
    ))

    # 4. Predictive SLA (Agent 05) using effective policy SLA days
    is_auto_resolved = policy_decision.decision == "AUTO_RESOLVE" and policy_decision.allow_auto_close
    sla_days = int(eff_policy["sla_days"] or policy_decision.sla_days)

    with _timed_step() as t4:
        sla_prediction = _step_predictive_sla(
            db=db,
            category_id=category_id,
            taluka=taluka,
            sla_days=sla_days,
            created_at=now,
            is_resolved=is_auto_resolved,
        )
    buffered_spans.append((
        "predictive_sla",
        predictive_agent.display_name,
        {"category_id": category_id, "taluka": taluka, "sla_days": sla_days},
        sla_prediction,
        t4["ms"],
    ))

    # Create and flush Grievance BEFORE writing AgentTrace rows with ticket_id FK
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
    maybe_link_multi_department_tasks(db, grievance, actor="AI Workflow Coordinator")
    db.commit()

    return {
        "ticket": grievance,
        "trace_id": trace_id,
        "langfuse_url": langfuse_url,
        "evidence_rationale": evidence_rationale,
        "similar_cases": similar_cases,
        "fallback_cases": fallback_cases,
        "cluster_info": cluster_info,
        "policy_decision": policy_decision.to_dict(),
        "sla_prediction": sla_prediction,
        "action_result": action_result,
        "security_flags": security_flags,
        "missing_fields": ans_validation["missing_fields"],
    }
