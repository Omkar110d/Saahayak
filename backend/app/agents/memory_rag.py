"""Agent 03: Case Memory (RAG) — Dense Multilingual Vector Retrieval & Evidence Synthesis."""

from __future__ import annotations

import json
import threading
from typing import TYPE_CHECKING, Any

import numpy as np

from app.agents.base import AgentSpec, BaseAgent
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


def synthesize_case_evidence(similar_cases: list[dict[str, Any]]) -> str:
    """Synthesize top-k RAG precedents into an explainable rationale for agents and reviewers."""
    if not similar_cases:
        return "No historical precedents retrieved from Case Memory (FAISS)."

    top = similar_cases[0]
    resolved_count = sum(1 for c in similar_cases if c.get("resolution_text"))
    parts = [
        f"Retrieved {len(similar_cases)} historical precedent(s); top match {top.get('grievance_id')} "
        f"({top.get('category_id')} in {top.get('broad_location_taluka')}, similarity={top.get('similarity_score')}).",
        f"{resolved_count}/{len(similar_cases)} retrieved case(s) contain documented resolutions.",
    ]
    if top.get("resolution_text"):
        parts.append(f"Top precedent action: {top.get('resolution_text')}")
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
    ) -> dict[str, Any]:
        similar_cases = retrieve_similar_cases(query_text=query_text, category_id=category_id, k=k)
        evidence_rationale = synthesize_case_evidence(similar_cases)
        return {
            "similar_cases": similar_cases,
            "evidence_rationale": evidence_rationale,
        }


case_memory_agent = CaseMemoryRAGAgent()


# Backward-compatible re-export for existing callers importing from memory_rag
from app.agents.duplicate_detector import cluster_duplicate  # noqa: E402, F401
