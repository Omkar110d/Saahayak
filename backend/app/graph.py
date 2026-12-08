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
from app.database import BASE_DIR, AgentTrace, CategoryMaster, Grievance

load_dotenv(BASE_DIR / ".env", override=True)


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
):
    return policy_gate_agent.run(
        db=db,
        category_id=category_id,
        confidence=confidence,
        similar_cases=similar_cases,
        image_advisory_note=image_advisory_note,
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
) -> dict[str, Any]:
    """
    Orchestrate the full pipeline:
    RAG -> Duplicate Clustering -> Policy Gate -> Predictive SLA -> Action Executor
    """
    lf_trace_id, langfuse_url = _current_langfuse_info()
    trace_id = lf_trace_id or f"TRC-{uuid.uuid4().hex[:12].upper()}"
    now = datetime.now(timezone.utc)

    query_text = (description or raw_input).strip()
    buffered_spans: list[tuple[str, str, Any, Any, float]] = []

    # 1. RAG Case Memory (Agent 03)
    with _timed_step() as t1:
        rag_result = _step_rag_retrieval(query_text=query_text, category_id=category_id, k=3)
        similar_cases = rag_result["similar_cases"]
        evidence_rationale = rag_result["evidence_rationale"]
    buffered_spans.append((
        "rag_retrieval",
        case_memory_agent.display_name,
        {"query_text": query_text, "category_id": category_id, "k": 3},
        {
            "match_count": len(similar_cases),
            "evidence_rationale": evidence_rationale,
            "top_matches": similar_cases,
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
            summary=description or raw_input,
        )
    buffered_spans.append((
        "duplicate_clustering",
        duplicate_detector_agent.display_name,
        {"taluka": taluka, "category_id": category_id, "urgency": urgency},
        cluster_info,
        t2["ms"],
    ))

    # 3. Policy Gate (Agent 02)
    with _timed_step() as t3:
        policy_decision = _step_policy_gate(
            db=db,
            category_id=category_id,
            confidence=confidence,
            similar_cases=similar_cases,
            image_advisory_note=image_advisory_note,
        )
    buffered_spans.append((
        "policy_gate",
        policy_gate_agent.display_name,
        {
            "category_id": category_id,
            "confidence": confidence,
            "top_precedent_similarity": similar_cases[0]["similarity_score"] if similar_cases else 0.0,
            "image_advisory_note": image_advisory_note,
        },
        policy_decision.to_dict(),
        t3["ms"],
    ))

    # 4. Predictive SLA (Agent 05)
    is_auto_resolved = policy_decision.decision == "AUTO_RESOLVE" and policy_decision.allow_auto_close
    cat_row = (
        db.query(CategoryMaster)
        .filter(CategoryMaster.category_id == category_id)
        .first()
    )
    sla_days = cat_row.sla_days if cat_row else policy_decision.sla_days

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
    # (PostgreSQL enforces foreign key constraints immediately on flush).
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
        created_at=now,
    )
    db.add(grievance)
    db.flush()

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
    }
