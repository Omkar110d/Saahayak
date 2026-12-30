"""Agent 03: Case Memory (RAG) — Dense Multilingual Vector Retrieval & Evidence Synthesis."""

from __future__ import annotations

import json
import threading
from datetime import datetime
from typing import TYPE_CHECKING, Any

import numpy as np

from app.agents.base import AgentSpec, BaseAgent
from app.agents.location_utils import (
    are_locations_compatible,
    build_location_profile,
)
from app.database import DATA_DIR

if TYPE_CHECKING:
    import faiss
    from sentence_transformers import SentenceTransformer

EMBEDDING_MODEL_NAME = "paraphrase-multilingual-MiniLM-L12-v2"

_model: Any = None
_faiss_index: Any = None
_history_meta: list[dict[str, Any]] | None = None
_model_lock = threading.Lock()
_history_lock = threading.Lock()


def _get_model() -> "SentenceTransformer":
    global _model
    if _model is None:
        with _model_lock:
            if _model is None:
                from sentence_transformers import SentenceTransformer

                try:
                    _model = SentenceTransformer(EMBEDDING_MODEL_NAME, local_files_only=True)
                except Exception:
                    _model = SentenceTransformer(EMBEDDING_MODEL_NAME)
    return _model


def _get_history_store() -> tuple["faiss.Index", list[dict[str, Any]]]:
    global _faiss_index, _history_meta
    if _faiss_index is None or _history_meta is None:
        with _history_lock:
            if _faiss_index is None:
                import faiss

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
    """Encode text into an L2-normalized float32 embedding vector."""
    model = _get_model()
    vec = model.encode(
        text,
        show_progress_bar=False,
        convert_to_numpy=True,
        normalize_embeddings=True,
    )
    return np.asarray(vec, dtype=np.float32)


def retrieve_similar_cases(
    query_text: str,
    category_id: str | None = None,
    k: int = 3,
    taluka: str | None = None,
    location: str | None = None,
) -> list[dict[str, Any]]:
    """Query history.index and return location-scoped top-k historical cases with cosine similarity."""
    if not query_text or not query_text.strip() or k <= 0:
        return []

    index, metadata = _get_history_store()
    if index.ntotal == 0 or not metadata:
        return []

    query_vec = encode_text(query_text).reshape(1, -1)
    # Scan the full in-memory index (synthetic dataset is small) so local cases are never dropped
    search_k = int(index.ntotal)
    scores, indices = index.search(query_vec, search_k)

    clean_taluka = (taluka or "").strip().lower()
    query_prof = build_location_profile(location, taluka=taluka, fallback_text=query_text)
    has_geo_context = bool(clean_taluka or not query_prof.is_broad)

    local_same_cat: list[dict[str, Any]] = []
    taluka_same_cat: list[dict[str, Any]] = []
    other_cat_local: list[dict[str, Any]] = []
    global_same_cat: list[dict[str, Any]] = []
    global_other_cat: list[dict[str, Any]] = []

    for raw_score, idx in zip(scores[0], indices[0]):
        if idx < 0 or idx >= len(metadata):
            continue
        item = dict(metadata[idx])
        item["similarity_score"] = round(float(np.clip(raw_score, 0.0, 1.0)), 4)
        sub_s = str(item.get("submission_date") or "").strip()[:10]
        res_s = str(item.get("resolution_date") or "").strip()[:10]
        if sub_s and res_s:
            try:
                d1 = datetime.strptime(sub_s, "%Y-%m-%d").date()
                d2 = datetime.strptime(res_s, "%Y-%m-%d").date()
                item["duration_days"] = max(0, (d2 - d1).days)
            except ValueError:
                item["duration_days"] = None
        else:
            item["duration_days"] = None

        same_cat = (not category_id) or (item.get("category_id") == category_id)
        if not has_geo_context:
            if same_cat:
                global_same_cat.append(item)
            else:
                global_other_cat.append(item)
            continue

        cand_taluka = item.get("broad_location_taluka")
        cand_loc = item.get("broad_location_locality")
        geo_ok, loc_matched = are_locations_compatible(
            taluka_a=taluka,
            location_a=location,
            text_a=query_text,
            taluka_b=cand_taluka,
            location_b=cand_loc,
            text_b=item.get("complaint_text"),
            strict_duplicate=False,
        )
        if not geo_ok:
            continue

        if same_cat:
            if loc_matched:
                local_same_cat.append(item)
            elif query_prof.is_broad:
                taluka_same_cat.append(item)
            elif not query_prof.specific and not query_prof.zones and cand_taluka:
                # Facility-only query (e.g. 'Near Bus Stand') matches town-center records without village mismatch
                cand_prof = build_location_profile(cand_loc, taluka=cand_taluka, fallback_text=item.get("complaint_text"))
                if not cand_prof.specific:
                    taluka_same_cat.append(item)
        elif loc_matched:
            other_cat_local.append(item)

    if not has_geo_context:
        if category_id:
            results = global_same_cat[:k]
            if len(results) < k:
                results.extend(global_other_cat[: k - len(results)])
            return results
        return (global_same_cat + global_other_cat)[:k]

    if not query_prof.is_broad:
        # Strict locality/zone/facility enforcement across all talukas & categories
        if local_same_cat:
            return local_same_cat[:k]
        if taluka_same_cat:
            return taluka_same_cat[:k]
        return other_cat_local[:k] if not category_id else []

    # Broad taluka-only fallback when citizen only gave a taluka (no neighborhood/zone/facility)
    return (local_same_cat + taluka_same_cat)[:k]


def synthesize_case_evidence(
    similar_cases: list[dict[str, Any]],
    *,
    taluka: str | None = None,
    location: str | None = None,
) -> str:
    """Synthesize top-k RAG precedents into an explainable rationale for agents and reviewers."""
    if not similar_cases:
        if location or taluka:
            area = ", ".join(p for p in [location, taluka] if p)
            return (
                f"No location-matching historical precedents found in Case Memory for '{area}' "
                "(unrelated talukas and distant neighborhoods excluded)."
            )
        return "No historical precedents retrieved from Case Memory (FAISS)."

    top = similar_cases[0]
    resolved_count = sum(1 for c in similar_cases if c.get("resolution_text"))
    ai_count = sum(1 for c in similar_cases if c.get("resolution_actor") == "AI_SYSTEM_DEMO")
    human_count = sum(1 for c in similar_cases if c.get("resolution_actor") == "HUMAN_OFFICER")
    top_actor = top.get("resolution_actor") or "UNKNOWN"
    top_dur = f", {top['duration_days']}d" if top.get("duration_days") is not None else ""
    top_fb = f", feedback={top['citizen_feedback']}" if top.get("citizen_feedback") else ""
    parts = [
        f"Retrieved {len(similar_cases)} historical precedent(s); top match {top.get('grievance_id')} "
        f"({top.get('category_id')} in {top.get('broad_location_locality') or 'N/A'}, {top.get('broad_location_taluka')}, "
        f"similarity={top.get('similarity_score')}, actor={top_actor}{top_dur}{top_fb}).",
        f"{resolved_count}/{len(similar_cases)} precedent(s) resolved "
        f"(HUMAN_OFFICER={human_count}, AI_SYSTEM_DEMO={ai_count}).",
    ]
    if top.get("resolution_text"):
        parts.append(f"Top precedent action ({top_actor}): {top.get('resolution_text')}")
    return " ".join(parts)


class CaseMemoryRAGAgent(BaseAgent):
    """Agent 03: Vector Store Semantic Retrieval & Evidence Synthesis."""

    spec = AgentSpec(
        agent_id="03",
        code_name="memory_rag",
        display_name="Agent 03: Case Memory (RAG)",
        capability="Vector Store Semantic Retrieval",
        tagline="EVIDENCE-BASED",
        description=(
            "Embeds inbound grievances via MiniLM-L12-v2, retrieves top-k precedents from FAISS "
            "history.index, and synthesizes an explainable evidence rationale."
        ),
        tools=("sentence_transformer_encoder", "faiss_vector_search", "evidence_synthesizer"),
    )

    def run(
        self,
        query_text: str,
        category_id: str | None = None,
        k: int = 3,
        taluka: str | None = None,
        location: str | None = None,
    ) -> dict[str, Any]:
        similar_cases = retrieve_similar_cases(
            query_text=query_text,
            category_id=category_id,
            k=k,
            taluka=taluka,
            location=location,
        )
        evidence_rationale = synthesize_case_evidence(
            similar_cases, taluka=taluka, location=location
        )
        return {
            "similar_cases": similar_cases,
            "evidence_rationale": evidence_rationale,
        }


case_memory_agent = CaseMemoryRAGAgent()


# Backward-compatible re-export for existing callers importing from memory_rag
from app.agents.duplicate_detector import cluster_duplicate  # noqa: E402, F401
