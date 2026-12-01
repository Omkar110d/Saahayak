"""Case memory RAG retrieval and duplicate incident clustering using FAISS + MiniLM."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

import faiss
import numpy as np
from sentence_transformers import SentenceTransformer
from sqlalchemy.orm import Session

from app.database import DATA_DIR, Grievance, IncidentCluster

EMBEDDING_MODEL_NAME = "paraphrase-multilingual-MiniLM-L12-v2"
DUPLICATE_SIMILARITY_THRESHOLD = 0.82
DUPLICATE_WINDOW_HOURS = 72
OPEN_STATUSES = {"Submitted", "In Progress", "Human Review Required", "Reopened", "OPEN"}

_model: SentenceTransformer | None = None
_faiss_index: faiss.Index | None = None
_history_meta: list[dict[str, Any]] | None = None


def _get_model() -> SentenceTransformer:
    global _model
    if _model is None:
        try:
            _model = SentenceTransformer(EMBEDDING_MODEL_NAME, local_files_only=True)
        except Exception:
            _model = SentenceTransformer(EMBEDDING_MODEL_NAME)
    return _model


def _get_history_store() -> tuple[faiss.Index, list[dict[str, Any]]]:
    global _faiss_index, _history_meta
    if _faiss_index is None:
        index_path = DATA_DIR / "history.index"
        if not index_path.exists():
            raise FileNotFoundError(
                f"FAISS index not found at {index_path}. Run backend/app/seed.py first."
            )
        _faiss_index = faiss.read_index(str(index_path))
    if _history_meta is None:
        meta_path = DATA_DIR / "history_meta.json"
        if not meta_path.exists():
            raise FileNotFoundError(
                f"History metadata not found at {meta_path}. Run backend/app/seed.py first."
            )
        _history_meta = json.loads(meta_path.read_text(encoding="utf-8"))
    return _faiss_index, _history_meta


def encode_text(text: str) -> np.ndarray:
    """Encode text into a L2-normalized float32 embedding vector."""
    model = _get_model()
    vec = model.encode(
        text,
        show_progress_bar=False,
        convert_to_numpy=True,
        normalize_embeddings=True,
    )
    return np.asarray(vec, dtype=np.float32)


def retrieve_similar_cases(
    query_text: str, category_id: str | None = None, k: int = 3
) -> list[dict[str, Any]]:
    """Query history.index and return top-k historical cases with cosine similarity."""
    if not query_text or not query_text.strip() or k <= 0:
        return []

    index, metadata = _get_history_store()
    if index.ntotal == 0 or not metadata:
        return []

    query_vec = encode_text(query_text).reshape(1, -1)
    search_k = min(int(index.ntotal), max(k * 20, 60))
    scores, indices = index.search(query_vec, search_k)

    same_category: list[dict[str, Any]] = []
    other_category: list[dict[str, Any]] = []

    for raw_score, idx in zip(scores[0], indices[0]):
        if idx < 0 or idx >= len(metadata):
            continue
        item = dict(metadata[idx])
        item["similarity_score"] = round(float(np.clip(raw_score, 0.0, 1.0)), 4)

        if category_id and item.get("category_id") == category_id:
            same_category.append(item)
        else:
            other_category.append(item)

    if category_id:
        results = same_category[:k]
        if len(results) < k:
            results.extend(other_category[: k - len(results)])
        return results

    return (same_category + other_category)[:k]


def _compute_holistic_priority(urgency: str, ticket_count: int) -> float:
    """Compute holistic incident priority score from severity, population impact, and count."""
    severity_map = {
        "CRITICAL": 100.0,
        "HIGH": 75.0,
        "MEDIUM": 50.0,
        "LOW": 25.0,
    }
    severity_score = severity_map.get((urgency or "MEDIUM").strip().upper(), 50.0)
    # Estimate affected population footprint from repeated citizen reports in same taluka/category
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
) -> dict[str, Any]:
    """
    Search open tickets from the last 72h in the same taluka and category_id.

    If cosine similarity >= 0.82, link to the existing IncidentCluster and increment
    ticket_count while preserving a unique ticket_id for every citizen.
    """
    query_vec = np.asarray(embedding, dtype=np.float32).reshape(-1)
    norm = float(np.linalg.norm(query_vec))
    if norm > 0:
        query_vec = query_vec / norm

    cutoff = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(
        hours=DUPLICATE_WINDOW_HOURS
    )
    normalized_taluka = (taluka or "").strip().lower()

    candidates_query = db.query(Grievance).filter(Grievance.status.in_(OPEN_STATUSES))
    if category_id:
        candidates_query = candidates_query.filter(Grievance.category_id == category_id)

    candidates: list[Grievance] = []
    for ticket in candidates_query.all():
        created = _as_naive_utc(ticket.created_at)
        if created < cutoff:
            continue
        ticket_taluka = (ticket.taluka or "").strip().lower()
        if normalized_taluka and ticket_taluka != normalized_taluka:
            continue
        candidates.append(ticket)

    best_ticket: Grievance | None = None
    best_similarity = 0.0

    if candidates:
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
        best_idx = int(np.argmax(similarities))
        best_similarity = float(np.clip(similarities[best_idx], 0.0, 1.0))
        if best_similarity >= DUPLICATE_SIMILARITY_THRESHOLD:
            best_ticket = candidates[best_idx]

    if best_ticket is not None:
        cluster = None
        if best_ticket.incident_id:
            cluster = (
                db.query(IncidentCluster)
                .filter(IncidentCluster.incident_id == best_ticket.incident_id)
                .first()
            )

        if cluster is None:
            new_inc_id = f"INC-{datetime.now(timezone.utc).strftime('%Y%m%d')}-{uuid.uuid4().hex[:6].upper()}"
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

    # Create a new standalone IncidentCluster (ticket_count=1) so future duplicates can link cleanly
    new_inc_id = f"INC-{datetime.now(timezone.utc).strftime('%Y%m%d')}-{uuid.uuid4().hex[:6].upper()}"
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
