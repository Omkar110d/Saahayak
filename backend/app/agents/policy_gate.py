"""Deterministic Policy & Risk Gate using CategoryMaster as the single source of truth."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any

from sqlalchemy.orm import Session

from app.agents.base import AgentSpec, BaseAgent
from app.database import CategoryMaster

CONFIDENCE_THRESHOLD = 0.85
AUTO_RESOLVE_SIMILARITY_THRESHOLD = 0.85


@dataclass
class PolicyDecision:
    """Structured output of the deterministic policy gate."""

    decision: str  # "HUMAN_REVIEW" | "AUTO_RESOLVE" | "ROUTE_TO_DEPARTMENT"
    allow_auto_close: bool
    requires_human_review: bool
    never_auto_reject: bool
    legal_liability_assessed: bool
    category_id: str | None
    category: str | None
    subcategory: str | None
    responsible_department_id: str | None
    responsible_department: str | None
    default_assignee: str | None
    sla_days: int
    default_priority: str
    sensitive: bool
    identity_hiding: bool
    auto_resolution_allowed: bool
    confidence: float
    top_precedent_similarity: float
    reason: str
    policy_note: str | None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def evaluate_policy_gate(
    db: Session,
    category_id: str | None,
    confidence: float,
    similar_cases: list[dict[str, Any]] | None = None,
    image_advisory_note: str | None = None,
) -> PolicyDecision:
    """
    Enforce non-negotiable governance rules against CategoryMaster.

    Hard rules:
    - Never auto-reject any grievance.
    - If category is unknown, sensitive == True, identity_hiding == True, or
      confidence < 0.85 -> strictly route to "HUMAN_REVIEW" and block auto-closure.
    - Only route to "AUTO_RESOLVE" if sensitive == False, identity_hiding == False,
      confidence >= 0.85, auto_resolution_allowed == True, and top RAG precedent
      similarity >= 0.85 (with an existing resolution precedent).
    - Otherwise route to responsible department for officer action without auto-closure.
    """
    cases = similar_cases or []
    top_case = cases[0] if cases else None
    top_similarity = float(top_case.get("similarity_score", 0.0)) if top_case else 0.0
    top_has_resolution = bool(top_case and top_case.get("resolution_text"))

    cat: CategoryMaster | None = None
    if category_id:
        cat = (
            db.query(CategoryMaster)
            .filter(CategoryMaster.category_id == category_id.strip())
            .first()
        )

    if cat is None:
        return PolicyDecision(
            decision="HUMAN_REVIEW",
            allow_auto_close=False,
            requires_human_review=True,
            never_auto_reject=True,
            legal_liability_assessed=False,
            category_id=category_id,
            category=None,
            subcategory=None,
            responsible_department_id="D020",
            responsible_department="District Grievance Coordination Cell",
            default_assignee="District Grievance Coordination Cell - Duty Officer (Demo)",
            sla_days=3,
            default_priority="MEDIUM",
            sensitive=False,
            identity_hiding=False,
            auto_resolution_allowed=False,
            confidence=round(float(confidence), 4),
            top_precedent_similarity=round(top_similarity, 4),
            reason=(
                "Category not found in CategoryMaster; routed to District Coordination "
                "for mandatory HUMAN_REVIEW (auto-closure and auto-rejection blocked)."
            ),
            policy_note="Unmapped category requires human classification.",
        )

    reasons: list[str] = []
    if cat.sensitive:
        reasons.append("sensitive=True")
    if cat.identity_hiding:
        reasons.append("identity_hiding=True")
    if confidence < CONFIDENCE_THRESHOLD:
        reasons.append(f"confidence={confidence:.2f} < {CONFIDENCE_THRESHOLD}")
    if image_advisory_note:
        reasons.append(image_advisory_note)

    if reasons:
        return PolicyDecision(
            decision="HUMAN_REVIEW",
            allow_auto_close=False,
            requires_human_review=True,
            never_auto_reject=True,
            legal_liability_assessed=False,
            category_id=cat.category_id,
            category=cat.category,
            subcategory=cat.subcategory,
            responsible_department_id=cat.responsible_department_id,
            responsible_department=cat.responsible_department,
            default_assignee=cat.default_assignee,
            sla_days=cat.sla_days,
            default_priority=cat.default_priority or "MEDIUM",
            sensitive=bool(cat.sensitive),
            identity_hiding=bool(cat.identity_hiding),
            auto_resolution_allowed=bool(cat.auto_resolution_allowed),
            confidence=round(float(confidence), 4),
            top_precedent_similarity=round(top_similarity, 4),
            reason=(
                f"Mandatory HUMAN_REVIEW triggered ({', '.join(reasons)}); "
                "auto-closure strictly blocked."
            ),
            policy_note=cat.policy_note,
        )

    if (
        cat.auto_resolution_allowed
        and top_similarity >= AUTO_RESOLVE_SIMILARITY_THRESHOLD
        and top_has_resolution
    ):
        return PolicyDecision(
            decision="AUTO_RESOLVE",
            allow_auto_close=True,
            requires_human_review=False,
            never_auto_reject=True,
            legal_liability_assessed=False,
            category_id=cat.category_id,
            category=cat.category,
            subcategory=cat.subcategory,
            responsible_department_id=cat.responsible_department_id,
            responsible_department=cat.responsible_department,
            default_assignee=cat.default_assignee,
            sla_days=cat.sla_days,
            default_priority=cat.default_priority or "MEDIUM",
            sensitive=False,
            identity_hiding=False,
            auto_resolution_allowed=True,
            confidence=round(float(confidence), 4),
            top_precedent_similarity=round(top_similarity, 4),
            reason=(
                f"AUTO_RESOLVE permitted: non-sensitive, identity_hiding=False, "
                f"confidence={confidence:.2f} >= {CONFIDENCE_THRESHOLD}, "
                f"auto_resolution_allowed=True, and top precedent similarity={top_similarity:.4f} >= "
                f"{AUTO_RESOLVE_SIMILARITY_THRESHOLD}."
            ),
            policy_note=cat.policy_note,
        )

    if not cat.auto_resolution_allowed:
        route_reason = (
            "Category policy sets auto_resolution_allowed=False; routed to HUMAN_REVIEW "
            "without auto-closure."
        )
        decision_label = "HUMAN_REVIEW"
    else:
        route_reason = (
            f"Auto-resolution blocked because top RAG precedent similarity={top_similarity:.4f} "
            f"< {AUTO_RESOLVE_SIMILARITY_THRESHOLD} (or lacks precedent resolution); "
            "routed to responsible department officer."
        )
        decision_label = "ROUTE_TO_DEPARTMENT"

    return PolicyDecision(
        decision=decision_label,
        allow_auto_close=False,
        requires_human_review=True,
        never_auto_reject=True,
        legal_liability_assessed=False,
        category_id=cat.category_id,
        category=cat.category,
        subcategory=cat.subcategory,
        responsible_department_id=cat.responsible_department_id,
        responsible_department=cat.responsible_department,
        default_assignee=cat.default_assignee,
        sla_days=cat.sla_days,
        default_priority=cat.default_priority or "MEDIUM",
        sensitive=False,
        identity_hiding=False,
        auto_resolution_allowed=bool(cat.auto_resolution_allowed),
        confidence=round(float(confidence), 4),
        top_precedent_similarity=round(top_similarity, 4),
        reason=route_reason,
        policy_note=cat.policy_note,
    )


class PolicyGateAgent(BaseAgent):
    """Agent 02: Grievance Category Master Gatekeeper."""

    spec = AgentSpec(
        agent_id="02",
        code_name="policy_gate",
        display_name="Agent 02: Safety & Policy Enforcement",
        capability="Grievance Category Master Gatekeeper",
        tagline="SOURCE OF TRUTH",
        description=(
            "Strictly enforces CategoryMaster flags (sensitive, identity_hiding, "
            "auto_resolution_allowed) and confidence >= 0.85 gating; sensitive cases never auto-close."
        ),
        tools=("category_master_lookup", "confidence_threshold_gate", "pii_redaction_policy"),
    )

    def run(
        self,
        db: Session,
        category_id: str | None,
        confidence: float,
        similar_cases: list[dict[str, Any]] | None = None,
        image_advisory_note: str | None = None,
    ) -> PolicyDecision:
        return evaluate_policy_gate(
            db=db,
            category_id=category_id,
            confidence=confidence,
            similar_cases=similar_cases,
            image_advisory_note=image_advisory_note,
        )


policy_gate_agent = PolicyGateAgent()
