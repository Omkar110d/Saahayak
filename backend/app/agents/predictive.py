"""Predictive SLA breach detector using 80th-percentile historical resolution durations."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np
from sqlalchemy.orm import Session

from app.agents.base import AgentSpec, BaseAgent
from app.database import CategoryMaster, Department, Grievance, HistoricalGrievance, IncidentCluster

SLA_WARNING_FRACTION = 0.75
MIN_SAMPLE_SIZE = 3
RECURRING_HISTORICAL_THRESHOLD = 4


def _parse_iso_date(date_str: str | None) -> datetime | None:
    if not date_str or not str(date_str).strip():
        return None
    try:
        return datetime.strptime(str(date_str).strip()[:10], "%Y-%m-%d").replace(
            tzinfo=timezone.utc
        )
    except ValueError:
        return None


def _extract_durations_hours(records: list[HistoricalGrievance]) -> list[float]:
    durations: list[float] = []
    for rec in records:
        sub_dt = _parse_iso_date(rec.submission_date)
        res_dt = _parse_iso_date(rec.resolution_date)
        if sub_dt is None or res_dt is None or res_dt < sub_dt:
            continue
        hours = (res_dt - sub_dt).total_seconds() / 3600.0
        # Date-only records resolved same day are represented as at least 12h
        durations.append(max(12.0, hours))
    return durations


def compute_historical_p80_hours(
    db: Session, category_id: str | None, taluka: str | None = None
) -> tuple[float, int, str]:
    """
    Calculate the 80th-percentile historical resolution duration (hours) per (category_id, taluka).

    Falls back to category-wide history, then to CategoryMaster SLA if samples are sparse.
    """
    if category_id and taluka:
        scoped = (
            db.query(HistoricalGrievance)
            .filter(
                HistoricalGrievance.category_id == category_id,
                HistoricalGrievance.broad_location_taluka == taluka,
                HistoricalGrievance.resolution_date.isnot(None),
            )
            .all()
        )
        durations = _extract_durations_hours(scoped)
        if len(durations) >= MIN_SAMPLE_SIZE:
            return round(float(np.percentile(durations, 80)), 2), len(durations), "category+taluka"

    if category_id:
        cat_rows = (
            db.query(HistoricalGrievance)
            .filter(
                HistoricalGrievance.category_id == category_id,
                HistoricalGrievance.resolution_date.isnot(None),
            )
            .all()
        )
        durations = _extract_durations_hours(cat_rows)
        if durations:
            return round(float(np.percentile(durations, 80)), 2), len(durations), "category_wide"

        cat = (
            db.query(CategoryMaster)
            .filter(CategoryMaster.category_id == category_id)
            .first()
        )
        if cat:
            return round(float(cat.sla_days) * 24.0 * 0.8, 2), 0, "category_sla_fallback"

    return 72.0, 0, "default_fallback"


def evaluate_sla_risk(
    db: Session,
    category_id: str | None,
    taluka: str | None,
    sla_days: int,
    created_at: datetime | None = None,
    is_resolved: bool = False,
) -> dict[str, Any]:
    """
    Predict SLA breach risk and raise pre-emptive escalation alerts before deadline expiry.

    Rule: if (elapsed_hours + predicted_remaining_hours) >= 0.75 * (sla_days * 24),
    flag escalation_alert_sent = True.
    """
    now_utc = datetime.now(timezone.utc)
    if created_at is None:
        created_utc = now_utc
    elif created_at.tzinfo is None:
        created_utc = created_at.replace(tzinfo=timezone.utc)
    else:
        created_utc = created_at.astimezone(timezone.utc)

    sla_hours = max(1.0, float(sla_days) * 24.0)
    sla_deadline = (created_utc + timedelta(days=sla_days)).isoformat()
    elapsed_hours = max(0.0, (now_utc - created_utc).total_seconds() / 3600.0)

    p80_hours, sample_count, source = compute_historical_p80_hours(
        db=db, category_id=category_id, taluka=taluka
    )
    predicted_remaining_hours = max(0.0, p80_hours - elapsed_hours)
    projected_total_hours = elapsed_hours + predicted_remaining_hours
    threshold_hours = SLA_WARNING_FRACTION * sla_hours

    escalation_alert_sent = (not is_resolved) and (projected_total_hours >= threshold_hours)
    breach_risk = round(min(1.0, projected_total_hours / sla_hours), 4)

    alert_message = None
    if escalation_alert_sent:
        alert_message = (
            f"Pre-emptive SLA breach alert: projected completion {projected_total_hours:.1f}h "
            f"(p80={p80_hours:.1f}h from {sample_count} {source} records) >= 75% of "
            f"{sla_hours:.1f}h SLA ({threshold_hours:.1f}h)."
        )

    return {
        "sla_deadline": sla_deadline,
        "sla_hours": round(sla_hours, 2),
        "elapsed_hours": round(elapsed_hours, 2),
        "p80_duration_hours": p80_hours,
        "predicted_remaining_hours": round(predicted_remaining_hours, 2),
        "projected_total_hours": round(projected_total_hours, 2),
        "threshold_hours": round(threshold_hours, 2),
        "sample_count": sample_count,
        "prediction_source": source,
        "predicted_breach_risk": breach_risk,
        "escalation_alert_sent": escalation_alert_sent,
        "alert_message": alert_message,
    }


def detect_recurring_hotspots(db: Session) -> list[dict[str, Any]]:
    """
    Predict recurring civic issue hotspots from active IncidentClusters and
    historical frequency per (category_id, taluka).
    """
    hotspots: list[dict[str, Any]] = []
    open_clusters = (
        db.query(IncidentCluster)
        .filter(IncidentCluster.status == "OPEN")
        .order_by(IncidentCluster.holistic_priority_score.desc())
        .all()
    )

    for cl in open_clusters:
        if not cl.category_id or not cl.taluka:
            continue
        hist_count = (
            db.query(HistoricalGrievance)
            .filter(
                HistoricalGrievance.category_id == cl.category_id,
                HistoricalGrievance.broad_location_taluka == cl.taluka,
            )
            .count()
        )
        is_recurring = (cl.ticket_count or 1) >= 2 or hist_count >= RECURRING_HISTORICAL_THRESHOLD
        if is_recurring:
            hotspots.append(
                {
                    "incident_id": cl.incident_id,
                    "category_id": cl.category_id,
                    "taluka": cl.taluka,
                    "active_ticket_count": cl.ticket_count or 1,
                    "historical_case_count": hist_count,
                    "holistic_priority_score": cl.holistic_priority_score,
                    "root_summary": cl.root_summary,
                    "alert": (
                        f"Recurring issue hotspot in {cl.taluka} ({cl.category_id}): "
                        f"{cl.ticket_count or 1} active clustered ticket(s) & "
                        f"{hist_count} historical precedent(s)."
                    ),
                }
            )
    return hotspots


def get_supervisor_bottlenecks(db: Session) -> list[dict[str, Any]]:
    """Surface department-level SLA and review backlog bottleneck insights to supervisors."""
    open_tickets = (
        db.query(Grievance)
        .filter(~Grievance.status.in_(["Resolved", "Closed", "AUTO_RESOLVED", "CLOSED"]))
        .all()
    )
    dept_map = {d.department_id: d.department_name for d in db.query(Department).all()}
    grouped: dict[str, dict[str, Any]] = {}

    for t in open_tickets:
        did = t.department_id or "D020"
        bucket = grouped.setdefault(
            did,
            {
                "department_id": did,
                "department_name": dept_map.get(did, did),
                "active_tickets": 0,
                "at_risk_tickets": 0,
                "human_review_backlog": 0,
            },
        )
        bucket["active_tickets"] += 1
        if t.escalation_alert_sent:
            bucket["at_risk_tickets"] += 1
        if t.status in {"Human Review Required", "DISPUTED_REOPENED"}:
            bucket["human_review_backlog"] += 1

    insights = sorted(
        grouped.values(),
        key=lambda x: (x["at_risk_tickets"], x["human_review_backlog"], x["active_tickets"]),
        reverse=True,
    )
    return insights


class PredictiveIntelligenceAgent(BaseAgent):
    """Agent 05: Proactive SLA Breach Escalation & Bottleneck Detector."""

    spec = AgentSpec(
        agent_id="05",
        code_name="predictive",
        display_name="Agent 05: Predictive Intelligence",
        capability="Proactive SLA Breach Escalation",
        tagline="PROACTIVE AI",
        description=(
            "Analyzes historical p80 resolution durations vs configured SLAs, raises pre-emptive "
            "breach escalation alerts, detects recurring hotspots, and surfaces supervisor bottlenecks."
        ),
        tools=("historical_p80_estimator", "sla_breach_predictor", "hotspot_and_bottleneck_scanner"),
    )

    def run(
        self,
        db: Session,
        category_id: str | None,
        taluka: str | None,
        sla_days: int,
        created_at: datetime,
        is_resolved: bool = False,
    ) -> dict[str, Any]:
        return evaluate_sla_risk(
            db=db,
            category_id=category_id,
            taluka=taluka,
            sla_days=sla_days,
            created_at=created_at,
            is_resolved=is_resolved,
        )

    def scan_system(self, db: Session) -> dict[str, Any]:
        return {
            "recurring_hotspots": detect_recurring_hotspots(db),
            "bottlenecks": get_supervisor_bottlenecks(db),
        }


predictive_agent = PredictiveIntelligenceAgent()
