"""Deterministic Policy & Risk Gate using CategoryMaster as the single source of truth."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any

from sqlalchemy.orm import Session

from app.agents.base import AgentSpec, BaseAgent
from app.database import CategoryMaster
from app.policy_manager import resolve_effective_policy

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
    taluka: str | None = None,
    security_flags: list[dict[str, Any]] | None = None,
    sensitive_cue_note: str | None = None,
    draft_advisory_note: str | None = None,
    effective_policy: dict[str, Any] | None = None,
) -> PolicyDecision:
    """
    Enforce non-negotiable governance rules against active CategoryMaster & LocalRules.

    Hard rules:
    - Never auto-reject any grievance.
    - Only categories active in the current PolicyVersion are trusted for auto-routing.
    - Respect local_rules.csv department/SLA overrides; local require_review=False
      cannot weaken master protections.
    - Adversarial / prompt-injection attempts and sensitive text cues never allow auto-closure.
    """
    cases = [c for c in (similar_cases or []) if not c.get("advisory_only")]
    top_case = cases[0] if cases else None
    top_similarity = float(top_case.get("similarity_score", 0.0)) if top_case else 0.0
    top_scope = str(top_case.get("match_scope") or "").upper() if top_case else ""
    top_scope_allowed = top_scope in {"", "LOCAL", "TALUKA", "GLOBAL"}
    top_has_resolution = bool(
        top_case and top_case.get("resolution_text") and not top_case.get("redacted")
    )

    cat: CategoryMaster | None = None
    if category_id:
        cat = (
            db.query(CategoryMaster)
            .filter(
                CategoryMaster.category_id == category_id.strip(),
                CategoryMaster.active_in_version.isnot(False),
            )
            .first()
        )

    eff = effective_policy or resolve_effective_policy(db, category_id=category_id, taluka=taluka)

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
            responsible_department_id=eff["department_id"],
            responsible_department=eff["department_name"],
            default_assignee=eff["assignee"],
            sla_days=eff["sla_days"],
            default_priority="MEDIUM",
            sensitive=bool(sensitive_cue_note),
            identity_hiding=False,
            auto_resolution_allowed=False,
            confidence=round(float(confidence), 4),
            top_precedent_similarity=round(top_similarity, 4),
            reason=(
                "Category not found or inactive in active CategoryMaster; routed to District Coordination "
                "for mandatory HUMAN_REVIEW (auto-closure and auto-rejection blocked)."
                + (f" Additional trigger: {sensitive_cue_note}" if sensitive_cue_note else "")
            ),
            policy_note="Unmapped or inactive category requires human classification.",
        )

    reasons: list[str] = []
    if not getattr(cat, "active_in_version", True):
        reasons.append("inactive_in_current_policy_version")
    if cat.sensitive:
        reasons.append("sensitive=True")
    if cat.identity_hiding:
        reasons.append("identity_hiding=True")
    if sensitive_cue_note:
        reasons.append(sensitive_cue_note)
    if draft_advisory_note:
        reasons.append(draft_advisory_note)
    if eff.get("local_require_review"):
        reasons.append("local_rule require_review=True")
    if confidence < CONFIDENCE_THRESHOLD:
        reasons.append(f"confidence={confidence:.2f} < {CONFIDENCE_THRESHOLD}")
    if image_advisory_note:
        reasons.append(image_advisory_note)
    if security_flags:
        codes = sorted({str(f.get("code") or "SECURITY_FLAG") for f in security_flags})
        reasons.append(f"security_guard={','.join(codes)}")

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
            responsible_department_id=eff["department_id"],
            responsible_department=eff["department_name"],
            default_assignee=eff["assignee"],
            sla_days=eff["sla_days"],
            default_priority=cat.default_priority or "MEDIUM",
            sensitive=bool(cat.sensitive or sensitive_cue_note),
            identity_hiding=bool(cat.identity_hiding),
            auto_resolution_allowed=bool(cat.auto_resolution_allowed) and not bool(sensitive_cue_note),
            confidence=round(float(confidence), 4),
            top_precedent_similarity=round(top_similarity, 4),
            reason=(
                f"Mandatory HUMAN_REVIEW triggered ({', '.join(reasons)}); "
                + (f"Local rule applied ({taluka} -> {eff['department_id']}, {eff['sla_days']}d). " if eff.get("local_rule_applied") else "")
                + "auto-closure strictly blocked."
            ),
            policy_note=cat.policy_note,
        )

    if (
        cat.auto_resolution_allowed
        and eff["auto_resolution_allowed"]
        and top_scope_allowed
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
            responsible_department_id=eff["department_id"],
            responsible_department=eff["department_name"],
            default_assignee=eff["assignee"],
            sla_days=eff["sla_days"],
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

    if not cat.auto_resolution_allowed or not eff.get("auto_resolution_allowed", True):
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
        if eff.get("local_rule_applied"):
            route_reason = f"Local rule applied ({taluka} -> {eff['department_id']}, {eff['sla_days']}d). " + route_reason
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
        responsible_department_id=eff["department_id"],
        responsible_department=eff["department_name"],
        default_assignee=eff["assignee"],
        sla_days=eff["sla_days"],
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
        taluka: str | None = None,
        security_flags: list[dict[str, Any]] | None = None,
        sensitive_cue_note: str | None = None,
        draft_advisory_note: str | None = None,
        effective_policy: dict[str, Any] | None = None,
    ) -> PolicyDecision:
        return evaluate_policy_gate(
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


policy_gate_agent = PolicyGateAgent()
