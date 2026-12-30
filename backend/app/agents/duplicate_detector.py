"""Agent 04: Duplicate Detection & Grouping (Semantic, Temporal & Geo Clustering)."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np
from sqlalchemy.orm import Session

from app.agents.base import AgentSpec, BaseAgent
<<<<<<< HEAD
from app.clock import get_effective_now
=======
from app.agents.location_utils import are_locations_compatible
>>>>>>> 7116d3e18b4ec758139e044766069de336085f47
from app.database import Grievance, IncidentCluster

DUPLICATE_SIMILARITY_THRESHOLD = 0.82
DUPLICATE_WINDOW_HOURS = 72
OPEN_STATUSES = {
    "Submitted",
    "In Progress",
    "Approved",
    "Human Review Required",
    "Reopened",
    "DISPUTED_REOPENED",
    "OPEN",
}


def _compute_holistic_priority(urgency: str, ticket_count: int) -> float:
    """Compute holistic incident priority score from severity, population impact, and count."""
    severity_map = {
        "CRITICAL": 100.0,
        "HIGH": 75.0,
        "MEDIUM": 50.0,
        "LOW": 25.0,
    }
    severity_score = severity_map.get((urgency or "MEDIUM").strip().upper(), 50.0)
    affected_population_score = min(100.0, 20.0 + (ticket_count - 1) * 18.0)
    report_count_score = min(100.0, ticket_count * 15.0)
    score = (
        0.50 * severity_score
        + 0.25 * affected_population_score
        + 0.25 * report_count_score
    )
    return round(score, 2)


def _as_naive_utc(dt: datetime | None) -> datetime:
    if dt is None:
        return datetime.now(timezone.utc).replace(tzinfo=None)
    if dt.tzinfo is not None:
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


def cluster_duplicate(
    db: Session,
    embedding: np.ndarray | list[float],
    taluka: str | None,
    category_id: str | None,
    urgency: str,
    summary: str | None = None,
    location: str | None = None,
) -> dict[str, Any]:
    """
    Multi-factor clustering (semantic >= 0.82 + same taluka + compatible locality + same category + 72h window).

    Links related reports into one IncidentCluster while ALWAYS preserving a unique
    ticket_id for every citizen (zero silent merges or drops).
    """
    query_vec = np.asarray(embedding, dtype=np.float32).reshape(-1)
    norm = float(np.linalg.norm(query_vec))
    if norm > 0:
        query_vec = query_vec / norm

<<<<<<< HEAD
    eff_now = get_effective_now(db)
    cutoff = _as_naive_utc(eff_now) - timedelta(hours=DUPLICATE_WINDOW_HOURS)
    normalized_taluka = (taluka or "").strip().lower()

=======
    cutoff = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(
        hours=DUPLICATE_WINDOW_HOURS
    )
>>>>>>> 7116d3e18b4ec758139e044766069de336085f47
    candidates_query = db.query(Grievance).filter(Grievance.status.in_(OPEN_STATUSES))
    if category_id:
        candidates_query = candidates_query.filter(Grievance.category_id == category_id)

    candidates: list[Grievance] = []
<<<<<<< HEAD
    if normalized_taluka:
        for ticket in candidates_query.all():
            created = _as_naive_utc(ticket.created_at)
            if created < cutoff:
                continue
            ticket_taluka = (ticket.taluka or "").strip().lower()
            if ticket_taluka != normalized_taluka:
                continue
            candidates.append(ticket)
=======
    for ticket in candidates_query.all():
        created = _as_naive_utc(ticket.created_at)
        if created < cutoff:
            continue
        geo_ok, _ = are_locations_compatible(
            taluka_a=taluka,
            location_a=location,
            text_a=summary,
            taluka_b=ticket.taluka,
            location_b=ticket.location,
            text_b=(ticket.description or ticket.raw_input),
            strict_duplicate=True,
        )
        if not geo_ok:
            continue
        candidates.append(ticket)
>>>>>>> 7116d3e18b4ec758139e044766069de336085f47

    best_ticket: Grievance | None = None
    best_similarity = 0.0

    if candidates:
        from app.agents.memory_rag import _get_model

        candidate_texts = [
            (t.description or t.raw_input or "").strip() for t in candidates
        ]
        model = _get_model()
        cand_vecs = model.encode(
            candidate_texts,
            show_progress_bar=False,
            convert_to_numpy=True,
            normalize_embeddings=True,
        )
        cand_vecs = np.asarray(cand_vecs, dtype=np.float32)
        similarities = cand_vecs @ query_vec
        ranked_indices = np.argsort(-similarities)
        for idx in ranked_indices:
            sim_val = float(np.clip(similarities[int(idx)], 0.0, 1.0))
            if sim_val < DUPLICATE_SIMILARITY_THRESHOLD:
                break
            cand_ticket = candidates[int(idx)]
            # Also confirm the candidate's existing cluster doesn't belong to a conflicting locality
            if cand_ticket.incident_id:
                siblings = (
                    db.query(Grievance)
                    .filter(Grievance.incident_id == cand_ticket.incident_id)
                    .all()
                )
                if any(
                    not are_locations_compatible(
                        taluka_a=taluka,
                        location_a=location,
                        text_a=summary,
                        taluka_b=sib.taluka,
                        location_b=sib.location,
                        text_b=(sib.description or sib.raw_input),
                        strict_duplicate=True,
                    )[0]
                    for sib in siblings
                ):
                    continue
            best_ticket = cand_ticket
            best_similarity = sim_val
            break
        if best_ticket is None and len(ranked_indices) > 0:
            best_similarity = float(np.clip(similarities[int(ranked_indices[0])], 0.0, 1.0))

    if best_ticket is not None:
        cluster = None
        if best_ticket.incident_id:
            cluster = (
                db.query(IncidentCluster)
                .filter(IncidentCluster.incident_id == best_ticket.incident_id)
                .first()
            )

        if cluster is None:
            new_inc_id = f"INC-{eff_now.strftime('%Y%m%d')}-{uuid.uuid4().hex[:6].upper()}"
            cluster = IncidentCluster(
                incident_id=new_inc_id,
                root_summary=summary or best_ticket.description or best_ticket.raw_input,
                taluka=taluka or best_ticket.taluka,
                category_id=category_id or best_ticket.category_id,
                ticket_count=2,
                holistic_priority_score=_compute_holistic_priority(urgency, 2),
                status="OPEN",
            )
            db.add(cluster)
            best_ticket.incident_id = new_inc_id
        else:
            cluster.ticket_count = (cluster.ticket_count or 1) + 1
            cluster.holistic_priority_score = _compute_holistic_priority(
                urgency, cluster.ticket_count
            )

        db.flush()
        return {
            "incident_id": cluster.incident_id,
            "is_duplicate": True,
            "matched_ticket_id": best_ticket.ticket_id,
            "similarity_score": round(best_similarity, 4),
            "ticket_count": cluster.ticket_count,
            "holistic_priority_score": cluster.holistic_priority_score,
            "root_summary": cluster.root_summary,
        }

    new_inc_id = f"INC-{eff_now.strftime('%Y%m%d')}-{uuid.uuid4().hex[:6].upper()}"
    priority_score = _compute_holistic_priority(urgency, 1)
    cluster = IncidentCluster(
        incident_id=new_inc_id,
        root_summary=summary or "Citizen grievance incident",
        taluka=taluka,
        category_id=category_id,
        ticket_count=1,
        holistic_priority_score=priority_score,
        status="OPEN",
    )
    db.add(cluster)
    db.flush()

    return {
        "incident_id": cluster.incident_id,
        "is_duplicate": False,
        "matched_ticket_id": None,
        "similarity_score": round(best_similarity, 4),
        "ticket_count": 1,
        "holistic_priority_score": priority_score,
        "root_summary": cluster.root_summary,
    }


class DuplicateDetectorAgent(BaseAgent):
    """Agent 04: Multi-factor Semantic, Temporal & Geo Duplicate Clustering."""

    spec = AgentSpec(
        agent_id="04",
        code_name="duplicate_detector",
        display_name="Agent 04: Duplicate Detection & Grouping",
        capability="Semantic, Temporal & Geo Clustering",
        tagline="NO SILENT DROPS",
        description=(
            "Clusters related grievances (cosine >= 0.82, matching taluka & category, 72h window) "
            "into root IncidentClusters while preserving every citizen's unique ticket_id."
        ),
        tools=("semantic_cosine_matcher", "geo_taluka_filter", "temporal_window_clusterer"),
    )

    def run(
        self,
        db: Session,
        embedding: np.ndarray | list[float],
        taluka: str | None,
        category_id: str | None,
        urgency: str,
        summary: str | None = None,
        location: str | None = None,
    ) -> dict[str, Any]:
        return cluster_duplicate(
            db=db,
            embedding=embedding,
            taluka=taluka,
            category_id=category_id,
            urgency=urgency,
            summary=summary,
            location=location,
        )


duplicate_detector_agent = DuplicateDetectorAgent()
