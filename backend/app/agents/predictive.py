"""Predictive SLA breach detector using 80th-percentile historical resolution durations."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np
from sqlalchemy.orm import Session

from app.agents.base import AgentSpec, BaseAgent
from app.clock import get_effective_now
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
    db: Session,
    category_id: str | None,
    taluka: str | None = None,
    effective_sla_days: int | None = None,
) -> tuple[float, int, str]:
    """
    Calculate the 80th-percentile historical resolution duration (hours) per (category_id, taluka).

    Falls back to category-wide history, then to effective SLA (including LocalRule / officer
    overrides) or CategoryMaster SLA if historical samples are sparse.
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
        if effective_sla_days is not None and int(effective_sla_days) > 0:
            eff_days = int(effective_sla_days)
            source_label = (
                "category_sla_fallback"
                if (cat is not None and int(cat.sla_days) == eff_days)
                else "effective_sla_fallback"
            )
            return round(float(eff_days) * 24.0 * 0.8, 2), 0, source_label
        if cat:
            return round(float(cat.sla_days) * 24.0 * 0.8, 2), 0, "category_sla_fallback"

    if effective_sla_days is not None and int(effective_sla_days) > 0:
        return round(float(effective_sla_days) * 24.0 * 0.8, 2), 0, "effective_sla_fallback"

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
    now_utc = get_effective_now(db)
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
        db=db, category_id=category_id, taluka=taluka, effective_sla_days=sla_days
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
        .filter(~Grievance.status.in_(["Resolved", "Closed", "Not Approved", "Rejected", "AUTO_RESOLVED", "CLOSED"]))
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


_DOMAIN_MAP: dict[str, tuple[str, str, str]] = {
    "C001": ("water_road_infrastructure", "Water Supply & Road Corridor", "Repeated water pipe leaks or subsurface seepage eroding nearby road infrastructure (possible aging main pipe)."),
    "C002": ("water_road_infrastructure", "Water Supply & Road Corridor", "Repeated pavement/footpath and sub-base damage pointing to drainage or pipeline instability."),
    "C003": ("water_road_infrastructure", "Water Supply & Road Corridor", "Repeated pipeline leaks and road repairs over separate months suggest a damaged underground main line requiring inspection."),
    "C004": ("water_road_infrastructure", "Water Supply & Road Corridor", "Recurring supply pressure disruptions across distinct periods indicate chronic distribution network faults."),
    "C008": ("water_road_infrastructure", "Water Supply & Road Corridor", "Recurring drainage blockages alongside water/road repairs indicate structural culvert or main-line failure."),
    "C031": ("water_road_infrastructure", "Water Supply & Road Corridor", "Recurring structural bridge/road corridor faults over time require preventive structural inspection."),
    "C032": ("water_road_infrastructure", "Water Supply & Road Corridor", "Recurring supply interruption patterns suggest chronic main-line or valve instability."),
    "C033": ("water_road_infrastructure", "Water Supply & Road Corridor", "Recurring sewer/drain overflows indicate underlying line obstruction or structural collapse."),
    "C009": ("electrical_grid", "Streetlight & Electrical Distribution", "Repeated streetlight faults on the same feeder suggest aging underground cabling or junction corrosion."),
    "C010": ("electrical_grid", "Streetlight & Electrical Distribution", "Recurring exposed wiring/electrical hazards indicate deteriorated pole insulation needing preventive audit."),
    "C006": ("sanitation_waste", "Sanitation & Solid Waste", "Recurring missed pickups and waste buildup suggest route scheduling gaps or inadequate bin capacity."),
    "C007": ("sanitation_waste", "Sanitation & Solid Waste", "Repeated open dumping across months indicates missing collection points or enforcement gaps."),
}


def analyze_hotspots_and_root_causes(db: Session) -> dict[str, Any]:
    """
    Distinguish single-event report bursts (IncidentClusters) from true recurring
    area problems separated over time after earlier repairs (Extension 06).
    """
    # 1. Single-event bursts (several reports of one active incident within 72h)
    single_event_bursts: list[dict[str, Any]] = []
    open_clusters = (
        db.query(IncidentCluster)
        .filter(IncidentCluster.status.in_(["OPEN", "CONFIRMED"]))
        .order_by(IncidentCluster.holistic_priority_score.desc())
        .all()
    )
    for cl in open_clusters:
        if (cl.ticket_count or 1) < 2:
            continue
        linked = (
            db.query(Grievance)
            .filter(Grievance.incident_id == cl.incident_id)
            .order_by(Grievance.created_at.asc())
            .all()
        )
        dates = [g.created_at for g in linked if g.created_at]
        span_hours = (
            (max(dates) - min(dates)).total_seconds() / 3600.0 if len(dates) >= 2 else 0.0
        )
        single_event_bursts.append(
            {
                "pattern_type": "SINGLE_EVENT_BURST",
                "incident_id": cl.incident_id,
                "taluka": cl.taluka,
                "category_id": cl.category_id,
                "report_count": cl.ticket_count or len(linked),
                "span_hours": round(span_hours, 1),
                "holistic_priority_score": cl.holistic_priority_score,
                "root_summary": cl.root_summary,
                "cited_case_ids": [g.ticket_id for g in linked],
                "interpretation": (
                    f"{cl.ticket_count or len(linked)} report(s) of ONE active incident within {max(0.1, span_hours):.1f}h "
                    "(clustered for single crew dispatch; does NOT indicate a separate multi-month systemic pattern)."
                ),
            }
        )

    # 2. Temporal recurring problems in same taluka/locality across separate dates after prior repairs
    grouped_events: dict[tuple[str, str], list[dict[str, Any]]] = {}

    hist_rows = (
        db.query(HistoricalGrievance)
        .filter(HistoricalGrievance.category_id.in_(list(_DOMAIN_MAP.keys())))
        .all()
    )
    for h in hist_rows:
        tal = (h.broad_location_taluka or "").strip()
        if not tal:
            continue
        sub_dt = _parse_iso_date(h.submission_date)
        if not sub_dt:
            continue
        domain_key, domain_label, hypothesis = _DOMAIN_MAP[h.category_id]
        loc = (h.broad_location_locality or tal).strip()
        grouped_events.setdefault((tal, domain_key), []).append(
            {
                "case_id": h.grievance_id,
                "category_id": h.category_id,
                "taluka": tal,
                "locality": loc,
                "submitted_date": sub_dt.date().isoformat(),
                "resolution_date": h.resolution_date[:10] if h.resolution_date else None,
                "status": h.status or "Resolved",
                "source": "historical",
                "dt": sub_dt,
                "domain_label": domain_label,
                "hypothesis": hypothesis,
            }
        )

    live_rows = (
        db.query(Grievance)
        .filter(Grievance.category_id.in_(list(_DOMAIN_MAP.keys())))
        .all()
    )
    for g in live_rows:
        tal = (g.taluka or "").strip()
        if not tal or not g.created_at:
            continue
        g_dt = g.created_at.replace(tzinfo=timezone.utc) if g.created_at.tzinfo is None else g.created_at.astimezone(timezone.utc)
        domain_key, domain_label, hypothesis = _DOMAIN_MAP[g.category_id]
        loc = (g.location or tal).strip()
        grouped_events.setdefault((tal, domain_key), []).append(
            {
                "case_id": g.ticket_id,
                "category_id": g.category_id,
                "taluka": tal,
                "locality": loc,
                "submitted_date": g_dt.date().isoformat(),
                "resolution_date": g_dt.date().isoformat() if g.status in {"Resolved", "Closed"} else None,
                "status": g.status,
                "source": "live",
                "dt": g_dt,
                "domain_label": domain_label,
                "hypothesis": hypothesis,
            }
        )

    recurring_root_causes: list[dict[str, Any]] = []
    for (taluka, domain_key), events in grouped_events.items():
        if len(events) < 3:
            continue
        events_sorted = sorted(events, key=lambda x: x["dt"])
        # Prioritize localities that have both earlier repaired cases and recurring later cases
        resolved_prior = [e for e in events_sorted if str(e["status"]).lower() in {"resolved", "closed"}]
        distinct_months = sorted({e["submitted_date"][:7] for e in events_sorted})
        span_days = (events_sorted[-1]["dt"] - events_sorted[0]["dt"]).days
        if len(distinct_months) < 2 or span_days < 14 or not resolved_prior:
            continue

        # Focus citations on the locality with most recurring incidents (or live tickets first)
        loc_counts: dict[str, int] = {}
        for ev in events_sorted:
            loc_counts[ev["locality"]] = loc_counts.get(ev["locality"], 0) + 1
        top_locality = max(loc_counts.items(), key=lambda kv: kv[1])[0]
        local_events = [e for e in events_sorted if e["locality"] == top_locality]
        if len(local_events) >= 2 and (local_events[-1]["dt"] - local_events[0]["dt"]).days >= 14:
            cited_pool = local_events
            focus_loc = top_locality
        else:
            cited_pool = events_sorted
            focus_loc = f"{taluka} ({top_locality} & nearby)"

        live_first = [e for e in cited_pool if e["source"] == "live"] + [
            e for e in cited_pool if e["source"] == "historical"
        ][:6]
        seen_ids: set[str] = set()
        cited_cases: list[dict[str, Any]] = []
        for e in live_first:
            if e["case_id"] in seen_ids:
                continue
            seen_ids.add(e["case_id"])
            cited_cases.append(
                {
                    "case_id": e["case_id"],
                    "category_id": e["category_id"],
                    "locality": e["locality"],
                    "submitted_date": e["submitted_date"],
                    "resolution_date": e["resolution_date"],
                    "status": e["status"],
                }
            )
            if len(cited_cases) >= 6:
                break

        sample_ev = cited_pool[-1]
        recurring_root_causes.append(
            {
                "pattern_type": "RECURRING_AREA_ROOT_CAUSE",
                "taluka": taluka,
                "locality": focus_loc,
                "domain_key": domain_key,
                "domain_label": sample_ev["domain_label"],
                "total_incidents": len(events_sorted),
                "prior_repaired_count": len(resolved_prior),
                "distinct_months": len(distinct_months),
                "span_days": span_days,
                "earliest_date": events_sorted[0]["submitted_date"],
                "latest_date": events_sorted[-1]["submitted_date"],
                "possible_root_cause": sample_ev["hypothesis"],
                "uncertainty_note": (
                    f"Uncertainty: Observational correlation across {len(distinct_months)} distinct months ({span_days} days apart) "
                    f"including {len(resolved_prior)} earlier repair(s) suggests an underlying fault, but physical site inspection is required to confirm root cause."
                ),
                "proposed_inspection": (
                    f"Preventive inspection proposed for {sample_ev['domain_label']} in {focus_loc}, {taluka} "
                    "(requires human officer approval before field work order)."
                ),
                "requires_officer_approval": True,
                "cited_cases": cited_cases,
            }
        )

    recurring_root_causes.sort(key=lambda r: (r["distinct_months"], r["total_incidents"]), reverse=True)
    return {
        "single_event_bursts": single_event_bursts,
        "recurring_root_causes": recurring_root_causes[:15],
    }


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
