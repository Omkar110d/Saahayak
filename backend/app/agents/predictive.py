"""Predictive SLA breach detector using 80th-percentile historical durations, queue congestion, and escalation tracking."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np
from sqlalchemy.orm import Session

from app.agents.base import AgentSpec, BaseAgent
from app.clock import get_effective_now
from app.database import (
    AuditLog,
    CategoryMaster,
    Department,
    Grievance,
    GrievanceTask,
    HistoricalGrievance,
    IncidentCluster,
)
from app.policy_manager import CLOSED_STATUSES, DEFAULT_ESCALATION_HOURS

SLA_WARNING_FRACTION = 0.75
MIN_SAMPLE_SIZE = 3
RECURRING_HISTORICAL_THRESHOLD = 4
RESOLVED_LIVE_STATUSES = {"Resolved", "Closed", "AUTO_RESOLVED", "CLOSED"}


def _parse_iso_date(date_str: str | None) -> datetime | None:
    if not date_str or not str(date_str).strip():
        return None
    try:
        return datetime.strptime(str(date_str).strip()[:10], "%Y-%m-%d").replace(
            tzinfo=timezone.utc
        )
    except ValueError:
        return None


def _parse_iso_dt(raw: str | None) -> datetime | None:
    if not raw or not str(raw).strip():
        return None
    txt = str(raw).strip()
    if txt.endswith("Z"):
        txt = txt[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(txt)
        return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)
    except ValueError:
        return _parse_iso_date(txt)


def _as_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


def _parse_escalation_hours(raw: str | None) -> tuple[float, float]:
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


def _get_live_resolution_map(db: Session, ticket_ids: list[str]) -> dict[str, datetime]:
    """Return latest resolution AuditLog UTC timestamp per ticket_id."""
    if not ticket_ids:
        return {}
    logs = (
        db.query(AuditLog)
        .filter(
            AuditLog.ticket_id.in_(ticket_ids),
            AuditLog.action_type.in_(
                ["HUMAN_OFFICER_UPDATE", "INTAKE_AUTO_RESOLVE", "CITIZEN_CONFIRMED_RESOLUTION"]
            ),
        )
        .order_by(AuditLog.timestamp.desc())
        .all()
    )
    res_map: dict[str, datetime] = {}
    for lg in logs:
        if lg.ticket_id and lg.ticket_id not in res_map and lg.timestamp is not None:
            res_map[lg.ticket_id] = _as_utc(lg.timestamp) or datetime.now(timezone.utc)
    return res_map


def _extract_live_resolved_durations(
    db: Session, category_id: str, taluka: str | None = None
) -> list[float]:
    q = db.query(Grievance).filter(
        Grievance.category_id == category_id,
        Grievance.status.in_(list(RESOLVED_LIVE_STATUSES)),
    )
    if taluka:
        q = q.filter(Grievance.taluka == taluka)
    tickets = q.all()
    if not tickets:
        return []
    res_map = _get_live_resolution_map(db, [t.ticket_id for t in tickets])

    durations: list[float] = []
    for t in tickets:
        sub_dt = _as_utc(t.created_at)
        res_dt = res_map.get(t.ticket_id)
        if sub_dt is None or res_dt is None or res_dt <= sub_dt:
            continue
        hours = (res_dt - sub_dt).total_seconds() / 3600.0
        if hours >= 0.5:
            durations.append(max(1.0, hours))
    return durations


def compute_historical_p80_hours(
    db: Session,
    category_id: str | None,
    taluka: str | None = None,
    effective_sla_days: int | None = None,
) -> tuple[float, int, str]:
    """
    Calculate the 80th-percentile resolution duration (hours) per (category_id, taluka)
    combining Mock Grievance History and resolved live tickets.

    Falls back to category-wide history, then to effective SLA (including LocalRule / officer
    overrides) or CategoryMaster SLA if historical samples are sparse.
    """
    if category_id:
        cat_rows = (
            db.query(HistoricalGrievance)
            .filter(
                HistoricalGrievance.category_id == category_id,
                HistoricalGrievance.resolution_date.isnot(None),
            )
            .all()
        )
        live_rows = _extract_live_resolved_durations(db, category_id, taluka) if taluka else []

        if taluka:
            tal_lower = taluka.strip().lower()
            scoped = [
                r
                for r in cat_rows
                if (r.broad_location_taluka or "").strip().lower() == tal_lower
            ]
            scoped_durations = _extract_durations_hours(scoped) + live_rows
            if len(scoped_durations) >= MIN_SAMPLE_SIZE:
                return round(float(np.percentile(scoped_durations, 80)), 2), len(scoped_durations), "category+taluka"

        live_all = _extract_live_resolved_durations(db, category_id, None) if not taluka else live_rows
        if taluka and len(_extract_durations_hours(cat_rows)) < MIN_SAMPLE_SIZE:
            live_all = _extract_live_resolved_durations(db, category_id, None)
        durations = _extract_durations_hours(cat_rows) + live_all
        if len(durations) >= MIN_SAMPLE_SIZE:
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
            return round(float(eff_days) * 24.0 * 0.6, 2), 0, source_label
        if cat:
            return round(float(cat.sla_days) * 24.0 * 0.6, 2), 0, "category_sla_fallback"

    if effective_sla_days is not None and int(effective_sla_days) > 0:
        return round(float(effective_sla_days) * 24.0 * 0.6, 2), 0, "effective_sla_fallback"

    return 72.0, 0, "default_fallback"


def _compute_department_queue_pressure(
    db: Session,
    department_id: str | None,
    sla_hours: float,
    now_utc: datetime,
) -> tuple[int, int, float]:
    """Estimate delay pressure from open and overdue backlog in the responsible department."""
    if not department_id:
        return 0, 0, 0.0
    open_rows = (
        db.query(Grievance)
        .filter(
            Grievance.department_id == department_id,
            ~Grievance.status.in_(list(CLOSED_STATUSES)),
        )
        .all()
    )
    backlog_count = len(open_rows)
    overdue_count = 0
    for row in open_rows:
        dl_dt = _parse_iso_dt(row.level_deadline_at or row.sla_deadline)
        if dl_dt and now_utc >= dl_dt:
            overdue_count += 1

    raw_congestion = max(0, backlog_count - 2) * 2.5 + overdue_count * 6.0
    congestion_hours = round(min(sla_hours * 0.35, raw_congestion), 2)
    return backlog_count, overdue_count, congestion_hours


def evaluate_sla_risk(
    db: Session,
    category_id: str | None,
    taluka: str | None,
    sla_days: int,
    created_at: datetime | None = None,
    is_resolved: bool = False,
    department_id: str | None = None,
    level_deadline_at: str | None = None,
    escalation_hours: str | None = None,
    escalation_level: int = 1,
) -> dict[str, Any]:
    """
    Predict SLA breach risk and raise pre-emptive escalation alerts before deadline expiry.

    Combines historical p80 resolution durations, live department queue congestion, and
    active escalation-level deadline proximity (>= 75% threshold).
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
    backlog_count, overdue_backlog_count, congestion_hours = _compute_department_queue_pressure(
        db=db, department_id=department_id, sla_hours=sla_hours, now_utc=now_utc
    )

    predicted_remaining_hours = max(0.0, p80_hours - elapsed_hours) + congestion_hours
    projected_total_hours = elapsed_hours + predicted_remaining_hours
    threshold_hours = SLA_WARNING_FRACTION * sla_hours
    sla_risk = min(1.0, projected_total_hours / sla_hours)

    # Also measure proximity to active L1/L2/L3 escalation deadline
    level_risk = 0.0
    level_dl_dt = _parse_iso_dt(level_deadline_at)
    if level_dl_dt is not None and escalation_level >= 2:
        sup_h, sen_h = _parse_escalation_hours(escalation_hours)
        level_window_h = sup_h if escalation_level == 2 else sen_h
        remaining_level_h = (level_dl_dt - now_utc).total_seconds() / 3600.0
        elapsed_in_level = max(0.0, level_window_h - remaining_level_h)
        level_risk = min(1.0, elapsed_in_level / max(1.0, level_window_h))

    breach_risk = round(max(sla_risk, level_risk), 4)
    escalation_alert_sent = (not is_resolved) and (
        projected_total_hours >= threshold_hours or level_risk >= SLA_WARNING_FRACTION
    )

    alert_message = None
    if escalation_alert_sent:
        reasons: list[str] = []
        if projected_total_hours >= threshold_hours:
            cong_note = (
                f" + {congestion_hours:.1f}h queue congestion ({backlog_count} open)"
                if congestion_hours > 0
                else ""
            )
            reasons.append(
                f"projected completion {projected_total_hours:.1f}h (p80={p80_hours:.1f}h from {sample_count} {source} records{cong_note}) >= 75% of {sla_hours:.1f}h SLA ({threshold_hours:.1f}h)"
            )
        if level_risk >= SLA_WARNING_FRACTION:
            reasons.append(
                f"Level {escalation_level} deadline at {level_risk:.0%} elapsed"
            )
        alert_message = "Pre-emptive SLA breach alert: " + "; ".join(reasons) + "."

    return {
        "sla_deadline": sla_deadline,
        "sla_hours": round(sla_hours, 2),
        "elapsed_hours": round(elapsed_hours, 2),
        "p80_duration_hours": p80_hours,
        "backlog_count": backlog_count,
        "overdue_backlog_count": overdue_backlog_count,
        "congestion_hours": congestion_hours,
        "level_risk": round(level_risk, 4),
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
    Predict recurring civic issue hotspots from active/confirmed IncidentClusters and
    historical frequency per (category_id, taluka).
    """
    hotspots: list[dict[str, Any]] = []
    open_clusters = (
        db.query(IncidentCluster)
        .filter(IncidentCluster.status.in_(["OPEN", "CONFIRMED"]))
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
                    "status": cl.status,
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
    """Surface rich department-level SLA, escalation, task-block, and category/taluka bottlenecks to supervisors."""
    now_eff = get_effective_now(db)
    open_tickets = (
        db.query(Grievance)
        .filter(~Grievance.status.in_(list(CLOSED_STATUSES)))
        .all()
    )
    dept_map = {d.department_id: d.department_name for d in db.query(Department).all()}
    cat_map = {
        c.category_id: f"{c.category} — {c.subcategory}"
        for c in db.query(CategoryMaster).all()
    }
    blocked_task_rows = (
        db.query(GrievanceTask)
        .filter(
            GrievanceTask.status != "COMPLETED",
            (GrievanceTask.status == "BLOCKED") | (GrievanceTask.transfer_locked == True),  # noqa: E712
        )
        .all()
    )
    blocked_by_dept: dict[str, int] = {}
    for tk in blocked_task_rows:
        did = tk.owner_department_id or "D020"
        blocked_by_dept[did] = blocked_by_dept.get(did, 0) + 1

    grouped: dict[str, dict[str, Any]] = {}
    age_accum: dict[str, list[tuple[str, float]]] = {}
    cat_counts: dict[str, dict[str, dict[str, Any]]] = {}
    tal_counts: dict[str, dict[str, dict[str, Any]]] = {}

    for t in open_tickets:
        did = t.department_id or "D020"
        bucket = grouped.setdefault(
            did,
            {
                "department_id": did,
                "department_name": dept_map.get(did, did),
                "active_tickets": 0,
                "at_risk_tickets": 0,
                "overdue_tickets": 0,
                "escalated_l2_l3": 0,
                "human_review_backlog": 0,
                "blocked_tasks": blocked_by_dept.get(did, 0),
                "avg_age_hours": 0.0,
                "oldest_ticket_id": None,
                "oldest_age_hours": 0.0,
                "top_bottleneck_categories": [],
                "top_bottleneck_talukas": [],
            },
        )
        bucket["active_tickets"] += 1
        if t.escalation_alert_sent:
            bucket["at_risk_tickets"] += 1
        if t.status in {"Human Review Required", "DISPUTED_REOPENED"}:
            bucket["human_review_backlog"] += 1
        if int(t.escalation_level or 1) >= 2 or bool(t.human_intervention_required):
            bucket["escalated_l2_l3"] += 1

        dl_dt = _parse_iso_dt(t.level_deadline_at or t.sla_deadline)
        if dl_dt and now_eff >= dl_dt:
            bucket["overdue_tickets"] += 1

        created_utc = _as_utc(t.created_at)
        if created_utc:
            age_h = max(0.0, (now_eff - created_utc).total_seconds() / 3600.0)
            age_accum.setdefault(did, []).append((t.ticket_id, age_h))

        cid = t.category_id or "UNMAPPED"
        c_entry = cat_counts.setdefault(did, {}).setdefault(
            cid,
            {"category_id": cid, "label": cat_map.get(cid, cid), "count": 0, "at_risk": 0},
        )
        c_entry["count"] += 1
        if t.escalation_alert_sent:
            c_entry["at_risk"] += 1

        tal = (t.taluka or "Unspecified").strip()
        t_entry = tal_counts.setdefault(did, {}).setdefault(
            tal,
            {"taluka": tal, "count": 0, "at_risk": 0},
        )
        t_entry["count"] += 1
        if t.escalation_alert_sent:
            t_entry["at_risk"] += 1

    # Include departments that only have blocked tasks even if primary grievance dept differs
    for did, blk_count in blocked_by_dept.items():
        if did not in grouped and blk_count > 0:
            grouped[did] = {
                "department_id": did,
                "department_name": dept_map.get(did, did),
                "active_tickets": 0,
                "at_risk_tickets": 0,
                "overdue_tickets": 0,
                "escalated_l2_l3": 0,
                "human_review_backlog": 0,
                "blocked_tasks": blk_count,
                "avg_age_hours": 0.0,
                "oldest_ticket_id": None,
                "oldest_age_hours": 0.0,
                "top_bottleneck_categories": [],
                "top_bottleneck_talukas": [],
            }

    for did, bucket in grouped.items():
        ages = age_accum.get(did, [])
        if ages:
            bucket["avg_age_hours"] = round(sum(a for _, a in ages) / len(ages), 1)
            oldest_tid, oldest_h = max(ages, key=lambda x: x[1])
            bucket["oldest_ticket_id"] = oldest_tid
            bucket["oldest_age_hours"] = round(oldest_h, 1)
        bucket["top_bottleneck_categories"] = sorted(
            cat_counts.get(did, {}).values(),
            key=lambda x: (x["at_risk"], x["count"]),
            reverse=True,
        )[:3]
        bucket["top_bottleneck_talukas"] = sorted(
            tal_counts.get(did, {}).values(),
            key=lambda x: (x["at_risk"], x["count"]),
            reverse=True,
        )[:3]

    insights = sorted(
        grouped.values(),
        key=lambda x: (
            x["overdue_tickets"],
            x["at_risk_tickets"],
            x["blocked_tasks"] + x["human_review_backlog"],
            x["active_tickets"],
        ),
        reverse=True,
    )
    return insights


_DOMAIN_MAP: dict[str, tuple[str, str, str]] = {
    "C001": ("water_road_infrastructure", "Water Supply & Road Corridor", "Repeated water pipe leaks or subsurface seepage eroding nearby road infrastructure (possible aging main pipe)."),
    "C002": ("water_road_infrastructure", "Water Supply & Road Corridor", "Repeated pavement/footpath and sub-base damage pointing to drainage or pipeline instability."),
    "C003": ("water_road_infrastructure", "Water Supply & Road Corridor", "Repeated pipeline leaks and road repairs over separate months suggest a damaged underground main line requiring inspection."),
    "C004": ("water_road_infrastructure", "Water Supply & Road Corridor", "Recurring supply pressure disruptions across distinct periods indicate chronic distribution network faults."),
    "C005": ("water_road_infrastructure", "Water Supply & Road Corridor", "Recurring water quality contamination reports suggest corroded distribution joints or cross-seepage."),
    "C008": ("water_road_infrastructure", "Water Supply & Road Corridor", "Recurring drainage blockages alongside water/road repairs indicate structural culvert or main-line failure."),
    "C023": ("water_road_infrastructure", "Water Supply & Road Corridor", "Recurring irrigation canal leaks or blockages suggest structural bund or lining deterioration."),
    "C031": ("water_road_infrastructure", "Water Supply & Road Corridor", "Recurring structural bridge/road corridor faults over time require preventive structural inspection."),
    "C032": ("water_road_infrastructure", "Water Supply & Road Corridor", "Recurring supply interruption patterns suggest chronic main-line or valve instability."),
    "C033": ("water_road_infrastructure", "Water Supply & Road Corridor", "Recurring sewer/drain overflows indicate underlying line obstruction or structural collapse."),
    "C041": ("water_road_infrastructure", "Water Supply & Road Corridor", "Repeated culvert structural failures suggest chronic drainage overload or foundation erosion."),
    "C042": ("water_road_infrastructure", "Water Supply & Road Corridor", "Repeated public tap and distribution valve failures indicate aging ward plumbing."),
    "C043": ("water_road_infrastructure", "Water Supply & Road Corridor", "Recurring missing/damaged manhole covers indicate severe sewer corridor maintenance gaps."),
    "C051": ("water_road_infrastructure", "Water Supply & Road Corridor", "Repeated unsealed road excavations point to uncoordinated utility trenching."),
    "C052": ("water_road_infrastructure", "Water Supply & Road Corridor", "Recurring water meter/joint leaks suggest pressure surges or faulty fittings."),
    "C053": ("water_road_infrastructure", "Water Supply & Road Corridor", "Recurring drain backflows indicate downstream trunk line blockage."),
    "C009": ("electrical_grid", "Streetlight & Electrical Distribution", "Repeated streetlight faults on the same feeder suggest aging underground cabling or junction corrosion."),
    "C010": ("electrical_grid", "Streetlight & Electrical Distribution", "Recurring exposed wiring/electrical hazards indicate deteriorated pole insulation needing preventive audit."),
    "C006": ("sanitation_waste", "Sanitation & Solid Waste", "Recurring missed pickups and waste buildup suggest route scheduling gaps or inadequate bin capacity."),
    "C007": ("sanitation_waste", "Sanitation & Solid Waste", "Repeated open dumping across months indicates missing collection points or enforcement gaps."),
    "C034": ("urban_forestry", "Urban Forestry & Tree Hazards", "Repeated tree-fall incidents along corridors indicate aging/unstable roadside canopy."),
    "C044": ("urban_forestry", "Urban Forestry & Tree Hazards", "Recurring dangerous overhang reports suggest periodic pruning schedule gaps."),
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
    live_res_map = _get_live_resolution_map(
        db,
        [g.ticket_id for g in live_rows if g.status in RESOLVED_LIVE_STATUSES],
    )
    for g in live_rows:
        tal = (g.taluka or "").strip()
        if not tal or not g.created_at:
            continue
        g_dt = g.created_at.replace(tzinfo=timezone.utc) if g.created_at.tzinfo is None else g.created_at.astimezone(timezone.utc)
        domain_key, domain_label, hypothesis = _DOMAIN_MAP[g.category_id]
        loc = (g.location or tal).strip()
        res_dt = live_res_map.get(g.ticket_id) if g.status in RESOLVED_LIVE_STATUSES else None
        grouped_events.setdefault((tal, domain_key), []).append(
            {
                "case_id": g.ticket_id,
                "category_id": g.category_id,
                "taluka": tal,
                "locality": loc,
                "submitted_date": g_dt.date().isoformat(),
                "resolution_date": (res_dt or g_dt).date().isoformat() if g.status in RESOLVED_LIVE_STATUSES else None,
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

        # Focus citations on the locality with active live recurring incidents first, else highest historical count
        loc_counts: dict[str, int] = {}
        for ev in events_sorted:
            weight = 4 if ev["source"] == "live" else 1
            loc_counts[ev["locality"]] = loc_counts.get(ev["locality"], 0) + weight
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
        department_id: str | None = None,
        level_deadline_at: str | None = None,
        escalation_hours: str | None = None,
        escalation_level: int = 1,
    ) -> dict[str, Any]:
        return evaluate_sla_risk(
            db=db,
            category_id=category_id,
            taluka=taluka,
            sla_days=sla_days,
            created_at=created_at,
            is_resolved=is_resolved,
            department_id=department_id,
            level_deadline_at=level_deadline_at,
            escalation_hours=escalation_hours,
            escalation_level=escalation_level,
        )

    def scan_system(self, db: Session) -> dict[str, Any]:
        return {
            "recurring_hotspots": detect_recurring_hotspots(db),
            "bottlenecks": get_supervisor_bottlenecks(db),
        }


predictive_agent = PredictiveIntelligenceAgent()
