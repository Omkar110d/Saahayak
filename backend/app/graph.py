"""End-to-end Langfuse-traced grievance pipeline with SQLite local trace persistence."""

from __future__ import annotations

import json
import os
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
from app.agents.memory_rag import encode_text
from app.clock import get_effective_now
from app.database import BASE_DIR, AgentTrace, AuditLog, CategoryMaster, Grievance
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
def _step_rag_retrieval(query_text: str, category_id: str | None, k: int = 3) -> dict[str, Any]:
    return case_memory_agent.run(query_text=query_text, category_id=category_id, k=k)


@_safe_observe(name="duplicate_clustering", as_type="span")
def _step_duplicate_clustering(
    db: Session,
    query_text: str,
    taluka: str | None,
    category_id: str | None,
    urgency: str,
    summary: str,
) -> dict[str, Any]:
    embedding = encode_text(query_text)
    return duplicate_detector_agent.run(
        db=db,
        embedding=embedding,
        taluka=taluka,
        category_id=category_id,
        urgency=urgency,
        summary=summary,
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


def _maybe_build_multi_team_tasks(text: str, category_id: str | None) -> list[dict[str, Any]]:
    """Create coordinated multi-department task DAGs when complaint impacts multiple assets."""
    lowered = (text or "").lower()
    has_pipe_leak = any(w in lowered for w in ("pipe", "pipeline", "water", "leak", "burst", "पाईप", "पाणी", "पाइप"))
    has_road_damage = any(w in lowered for w in ("road", "pothole", "asphalt", "surface", "रस्ता", "सड़क", "गड्ढ"))
    has_light_damage = any(w in lowered for w in ("streetlight", "street light", "light", "pole", "lamp", "wire", "दिवा", "बिजली", "लाइट"))

    if has_pipe_leak and (has_road_damage or has_light_damage):
        tasks: list[dict[str, Any]] = [
            {
                "key": "pipe_repair",
                "title": "Water Supply: Repair burst pipe and stop leakage",
                "owner_department_id": "D002",
                "deadline_hours": 24,
            }
        ]
        if has_light_damage:
            tasks.append(
                {
                    "key": "light_inspect",
                    "title": "Electricity: Inspect damaged streetlight wiring (parallel)",
                    "owner_department_id": "D005",
                    "deadline_hours": 24,
                }
            )
        if has_road_damage:
            tasks.append(
                {
                    "key": "road_repair",
                    "title": "Public Works: Repair road surface (blocked until pipe fixed)",
                    "owner_department_id": "D001",
                    "depends_on_key": "pipe_repair",
                    "deadline_hours": 72,
                }
            )
        return tasks
    return []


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

    # 1. RAG Case Memory (Agent 03) + Prompt-Injection Sanitization of Retrieved Precedents
    with _timed_step() as t1:
        rag_result = _step_rag_retrieval(query_text=query_text, category_id=category_id, k=3)
        raw_similar_cases = rag_result["similar_cases"]
        similar_cases, rag_findings = sanitize_precedents_for_prompt(raw_similar_cases)
        if rag_findings:
            security_flags.extend(rag_findings)
        evidence_rationale = rag_result["evidence_rationale"]
    buffered_spans.append((
        "rag_retrieval",
        case_memory_agent.display_name,
        {"query_text": query_text, "category_id": category_id, "k": 3},
        {
            "match_count": len(similar_cases),
            "evidence_rationale": evidence_rationale,
            "top_matches": similar_cases,
            "rag_injection_blocked": len(rag_findings),
        },
        t1["ms"],
    ))

    # 2. Duplicate Clustering (Agent 04)
    with _timed_step() as t2:
        cluster_info = _step_duplicate_clustering(
            db=db,
            query_text=query_text,
            taluka=taluka,
            category_id=category_id,
            urgency=urgency,
            summary=safe_desc or safe_raw,
        )
    buffered_spans.append((
        "duplicate_clustering",
        duplicate_detector_agent.display_name,
        {"taluka": taluka, "category_id": category_id, "urgency": urgency},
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

    auto_tasks = _maybe_build_multi_team_tasks(f"{raw_input} {description}", category_id)
    if auto_tasks:
        create_linked_tasks(db, ticket=grievance, tasks_spec=auto_tasks, actor="AI Workflow Coordinator")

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
    db.commit()

    return {
        "ticket": grievance,
        "trace_id": trace_id,
        "langfuse_url": langfuse_url,
        "evidence_rationale": evidence_rationale,
        "similar_cases": similar_cases,
        "cluster_info": cluster_info,
        "policy_decision": policy_decision.to_dict(),
        "sla_prediction": sla_prediction,
        "action_result": action_result,
        "security_flags": security_flags,
        "missing_fields": ans_validation["missing_fields"],
    }
