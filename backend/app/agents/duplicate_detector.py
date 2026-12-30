"""Agent 04: Duplicate Detection & Grouping (Semantic, Temporal & Geo Clustering)."""

from __future__ import annotations

import hashlib
import json
import threading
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
CROSS_CATEGORY_SIMILARITY_THRESHOLD = 0.78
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

_URGENCY_RANK: dict[str, int] = {
    "LOW": 1,
    "MEDIUM": 2,
    "HIGH": 3,
    "CRITICAL": 4,
}

# Physical co-occurring incident families (allows one root failure like a burst pipe or storm
# to group across related infrastructure categories without merging unrelated domains).
_COOCCURRING_CATEGORY_FAMILIES: tuple[frozenset[str], ...] = (
    frozenset({"C001", "C002", "C003", "C004", "C005", "C008", "C027"}),
    frozenset({"C006", "C007", "C008", "C012"}),
    frozenset({"C009", "C010"}),
)

_EMBEDDING_CACHE: dict[str, np.ndarray] = {}
_EMBEDDING_CACHE_LOCK = threading.Lock()
_MAX_EMBEDDING_CACHE = 2048


def _highest_urgency(*urgencies: str | None) -> str:
    best_label = "MEDIUM"
    best_rank = 0
    for u in urgencies:
        clean = (u or "").strip().upper()
        rank = _URGENCY_RANK.get(clean, 0)
        if rank > best_rank:
            best_rank = rank
            best_label = clean
    return best_label


def _eligible_categories_for(category_id: str | None) -> set[str]:
    if not category_id:
        return set()
    eligible = {category_id}
    for fam in _COOCCURRING_CATEGORY_FAMILIES:
        if category_id in fam:
            eligible.update(fam)
    return eligible


def _categories_compatible_for_incident(
    cat_a: str | None, cat_b: str | None
) -> tuple[bool, bool]:
    """Return (compatible, is_cross_category) for duplicate incident clustering."""
    ca = (cat_a or "").strip().upper()
    cb = (cat_b or "").strip().upper()
    if not ca or not cb or ca == cb:
        return True, False
    for fam in _COOCCURRING_CATEGORY_FAMILIES:
        if ca in fam and cb in fam:
            return True, True
    return False, False


def _embed_cache_key(text: str) -> str:
    return hashlib.sha1((text or "").strip().encode("utf-8")).hexdigest()


def _normalize_vec(raw: Any) -> np.ndarray:
    arr = np.asarray(raw, dtype=np.float32).reshape(-1)
    norm = float(np.linalg.norm(arr))
    if norm > 0:
        arr = arr / norm
    return arr


def serialize_embedding_vec(vec: np.ndarray | list[float]) -> str:
    normed = _normalize_vec(vec)
    return json.dumps([round(float(x), 6) for x in normed.tolist()])


def cache_text_embedding(text: str, vec: np.ndarray | list[float]) -> str:
    """Cache normalized vector in memory and return JSON string for persistence."""
    normed = _normalize_vec(vec)
    clean_text = (text or "").strip()
    if clean_text and normed.size > 0:
        key = _embed_cache_key(clean_text)
        with _EMBEDDING_CACHE_LOCK:
            if len(_EMBEDDING_CACHE) >= _MAX_EMBEDDING_CACHE:
                _EMBEDDING_CACHE.clear()
            _EMBEDDING_CACHE[key] = normed
    return json.dumps([round(float(x), 6) for x in normed.tolist()])


def _parse_stored_embedding(raw_json: str | None, expected_dim: int) -> np.ndarray | None:
    if not raw_json:
        return None
    try:
        vals = json.loads(raw_json)
        if not isinstance(vals, list) or len(vals) != expected_dim:
            return None
        vec = _normalize_vec(vals)
        return vec if float(np.linalg.norm(vec)) > 0 else None
    except Exception:
        return None


def _get_candidate_embeddings(
    candidates: list[Grievance], expected_dim: int
) -> np.ndarray:
    """Resolve candidate embeddings via DB column -> in-memory cache -> batched MiniLM encode."""
    vectors: list[np.ndarray | None] = [None] * len(candidates)
    missing_indices: list[int] = []
    missing_texts: list[str] = []

    for i, cand in enumerate(candidates):
        txt = (cand.description or cand.raw_input or "").strip()
        stored = _parse_stored_embedding(getattr(cand, "embedding_json", None), expected_dim)
        if stored is not None:
            vectors[i] = stored
            if txt:
                with _EMBEDDING_CACHE_LOCK:
                    _EMBEDDING_CACHE[_embed_cache_key(txt)] = stored
            continue

        if txt:
            key = _embed_cache_key(txt)
            with _EMBEDDING_CACHE_LOCK:
                cached = _EMBEDDING_CACHE.get(key)
            if cached is not None and cached.shape[0] == expected_dim:
                vectors[i] = cached
                cand.embedding_json = json.dumps([round(float(x), 6) for x in cached.tolist()])
                continue

        missing_indices.append(i)
        missing_texts.append(txt)

    if missing_indices:
        from app.agents.memory_rag import _get_model

        model = _get_model()
        encoded = model.encode(
            missing_texts,
            show_progress_bar=False,
            convert_to_numpy=True,
            normalize_embeddings=True,
        )
        encoded_arr = np.asarray(encoded, dtype=np.float32)
        for pos, idx in enumerate(missing_indices):
            vec = _normalize_vec(encoded_arr[pos])
            vectors[idx] = vec
            txt = missing_texts[pos]
            if txt:
                candidates[idx].embedding_json = cache_text_embedding(txt, vec)

    return np.vstack([v for v in vectors if v is not None]).astype(np.float32)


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
    Multi-factor clustering (same-category >= 0.82 or co-occurring infra cross-category >= 0.78
    with strict locality overlap + same taluka + 72h window).

    Links related reports into one IncidentCluster while ALWAYS preserving a unique
    ticket_id for every citizen (zero silent merges or drops) and preserving max cluster urgency.
    """
    query_vec = _normalize_vec(embedding)
    if summary:
        cache_text_embedding(summary, query_vec)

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
    eligible_cats = _eligible_categories_for(category_id)
    if eligible_cats:
        candidates_query = candidates_query.filter(Grievance.category_id.in_(eligible_cats))

<<<<<<< HEAD
    # Track (ticket, is_cross_category, loc_matched)
    candidates: list[tuple[Grievance, bool, bool]] = []
=======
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
>>>>>>> 6cea9086de49ca381605912c1d9d4c37e23507cf
    for ticket in candidates_query.all():
        created = _as_naive_utc(ticket.created_at)
        if created < cutoff:
            continue
        cat_ok, is_cross_cat = _categories_compatible_for_incident(category_id, ticket.category_id)
        if not cat_ok:
            continue
        geo_ok, loc_matched = are_locations_compatible(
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
<<<<<<< HEAD
        # Cross-category grouping strictly requires named locality/landmark/zone overlap (never broad taluka-only)
        if is_cross_cat and not loc_matched:
            continue
        candidates.append((ticket, is_cross_cat, loc_matched))
=======
        candidates.append(ticket)
>>>>>>> 7116d3e18b4ec758139e044766069de336085f47
>>>>>>> 6cea9086de49ca381605912c1d9d4c37e23507cf

    best_ticket: Grievance | None = None
    best_similarity = 0.0
    best_is_cross_cat = False

    if candidates:
        cand_tickets = [item[0] for item in candidates]
        cand_vecs = _get_candidate_embeddings(cand_tickets, query_vec.shape[0])
        similarities = cand_vecs @ query_vec
        ranked_indices = np.argsort(-similarities)
        for idx_raw in ranked_indices:
            idx = int(idx_raw)
            sim_val = float(np.clip(similarities[idx], 0.0, 1.0))
            cand_ticket, is_cross_cat, _ = candidates[idx]
            min_threshold = (
                CROSS_CATEGORY_SIMILARITY_THRESHOLD
                if is_cross_cat
                else DUPLICATE_SIMILARITY_THRESHOLD
            )
            if sim_val < min_threshold:
                continue

            # Confirm candidate's existing cluster doesn't belong to a conflicting locality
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
            best_is_cross_cat = is_cross_cat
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
<<<<<<< HEAD
            new_inc_id = f"INC-{datetime.now(timezone.utc).strftime('%Y%m%d')}-{uuid.uuid4().hex[:6].upper()}"
            top_urgency = _highest_urgency(best_ticket.urgency, urgency)
=======
            new_inc_id = f"INC-{eff_now.strftime('%Y%m%d')}-{uuid.uuid4().hex[:6].upper()}"
>>>>>>> 6cea9086de49ca381605912c1d9d4c37e23507cf
            cluster = IncidentCluster(
                incident_id=new_inc_id,
                root_summary=summary or best_ticket.description or best_ticket.raw_input,
                taluka=taluka or best_ticket.taluka,
                category_id=category_id or best_ticket.category_id,
                ticket_count=2,
                holistic_priority_score=_compute_holistic_priority(top_urgency, 2),
                status="OPEN",
            )
            db.add(cluster)
            best_ticket.incident_id = new_inc_id
        else:
            siblings = (
                db.query(Grievance)
                .filter(Grievance.incident_id == cluster.incident_id)
                .all()
            )
            new_count = max(len(siblings) + 1, (cluster.ticket_count or 1) + 1)
            top_urgency = _highest_urgency(
                urgency, best_ticket.urgency, *(s.urgency for s in siblings)
            )
            cluster.ticket_count = new_count
            cluster.holistic_priority_score = _compute_holistic_priority(
                top_urgency, new_count
            )

        db.flush()
        return {
            "incident_id": cluster.incident_id,
            "is_duplicate": True,
            "cross_category_match": best_is_cross_cat,
            "matched_ticket_id": best_ticket.ticket_id,
            "similarity_score": round(best_similarity, 4),
            "ticket_count": cluster.ticket_count,
            "cluster_max_urgency": top_urgency,
            "holistic_priority_score": cluster.holistic_priority_score,
            "root_summary": cluster.root_summary,
        }

<<<<<<< HEAD
    new_inc_id = f"INC-{datetime.now(timezone.utc).strftime('%Y%m%d')}-{uuid.uuid4().hex[:6].upper()}"
    top_urgency = _highest_urgency(urgency)
    priority_score = _compute_holistic_priority(top_urgency, 1)
=======
    new_inc_id = f"INC-{eff_now.strftime('%Y%m%d')}-{uuid.uuid4().hex[:6].upper()}"
    priority_score = _compute_holistic_priority(urgency, 1)
>>>>>>> 6cea9086de49ca381605912c1d9d4c37e23507cf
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
        "cross_category_match": False,
        "matched_ticket_id": None,
        "similarity_score": round(best_similarity, 4),
        "ticket_count": 1,
        "cluster_max_urgency": top_urgency,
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
            "Clusters related grievances (same-category cosine >= 0.82 or co-occurring infra >= 0.78 "
            "with matching locality, taluka & 72h window) into root IncidentClusters while preserving "
            "every citizen's unique ticket_id and caching embeddings."
        ),
        tools=("semantic_cosine_matcher", "geo_taluka_filter", "temporal_window_clusterer", "embedding_cache"),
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
