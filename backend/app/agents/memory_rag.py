"""Agent 03: Case Memory (RAG) — Dense Multilingual Vector Retrieval & Evidence Synthesis."""

from __future__ import annotations

import json
import os
import threading
from collections import Counter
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
REDACTED_PRECEDENT_TEXT = (
    "[Protected sensitive/identity-hidden precedent — details redacted; human officer review required]"
)

_model: Any = None
_faiss_index: Any = None
_history_meta: list[dict[str, Any]] | None = None
_model_lock = threading.Lock()
_history_lock = threading.Lock()


def _parse_bool(value: object) -> bool:
    return str(value).strip().lower() in {"true", "1", "yes"}


def _clean_str(value: object) -> str | None:
    text = str(value).strip()
    return text if text else None


def _compute_resolution_days(item: dict[str, Any]) -> float | None:
    sub = _clean_str(item.get("submission_date"))
    res = _clean_str(item.get("resolution_date"))
    if not sub or not res:
        return None
    try:
        d1 = datetime.strptime(sub[:10], "%Y-%m-%d")
        d2 = datetime.strptime(res[:10], "%Y-%m-%d")
        delta = (d2 - d1).days
        return float(max(0, delta))
    except ValueError:
        return None


def mask_sensitive_precedent(item: dict[str, Any]) -> dict[str, Any]:
    """Redact protected complaint text and precise locality for sensitive/identity-hidden cases."""
    out = dict(item)
    is_sensitive = bool(out.get("sensitive"))
    is_hidden = bool(out.get("identity_hiding"))
    res_days = _compute_resolution_days(out)
    if res_days is not None:
        out["resolution_days"] = int(round(res_days))
    if not out.get("source"):
        gid = str(out.get("grievance_id") or "")
        if gid.startswith("GRV-EXT-"):
            out["source"] = "extended_pack"
        elif gid.startswith("GRV-LIVE-"):
            out["source"] = "live_verified"
        else:
            out["source"] = "historical"
    if is_sensitive or is_hidden:
        taluka = out.get("broad_location_taluka") or "District"
        out["complaint_text"] = REDACTED_PRECEDENT_TEXT
        out["broad_location_locality"] = f"{taluka} Taluka (Broad)"
        out["redacted"] = True
    else:
        out["redacted"] = bool(out.get("redacted", False))
    return out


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


def _search_scored_candidates(
    query_text: str,
    category_id: str | None = None,
    taluka: str | None = None,
    location: str | None = None,
) -> dict[str, Any]:
    """Scan FAISS history.index and bucket candidates by strict locality and category tiers."""
    index, metadata = _get_history_store()
    if index.ntotal == 0 or not metadata:
        return {
            "has_geo_context": False,
            "query_prof": build_location_profile(location, taluka=taluka, fallback_text=query_text),
            "local_same_cat": [],
            "taluka_same_cat": [],
            "same_cat_other_taluka": [],
            "other_cat_local": [],
            "global_same_cat": [],
            "global_other_cat": [],
        }

    query_vec = encode_text(query_text).reshape(1, -1)
    search_k = int(index.ntotal)
    scores, indices = index.search(query_vec, search_k)

    clean_taluka = (taluka or "").strip().lower()
    query_prof = build_location_profile(location, taluka=taluka, fallback_text=query_text)
    has_geo_context = bool(clean_taluka or not query_prof.is_broad)

    local_same_cat: list[dict[str, Any]] = []
    taluka_same_cat: list[dict[str, Any]] = []
    same_cat_other_taluka: list[dict[str, Any]] = []
    other_cat_local: list[dict[str, Any]] = []
    global_same_cat: list[dict[str, Any]] = []
    global_other_cat: list[dict[str, Any]] = []

    for raw_score, idx in zip(scores[0], indices[0]):
        if idx < 0 or idx >= len(metadata):
            continue
        raw_item = metadata[idx]
        item = mask_sensitive_precedent(raw_item)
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
            item["match_scope"] = "GLOBAL"
            if same_cat:
                global_same_cat.append(item)
            else:
                global_other_cat.append(item)
            continue

        cand_taluka = raw_item.get("broad_location_taluka")
        cand_loc = raw_item.get("broad_location_locality")
        geo_ok, loc_matched = are_locations_compatible(
            taluka_a=taluka,
            location_a=location,
            text_a=query_text,
            taluka_b=cand_taluka,
            location_b=cand_loc,
            text_b=raw_item.get("complaint_text"),
            strict_duplicate=False,
        )
        if not geo_ok:
            if same_cat:
                same_taluka = bool(clean_taluka and (cand_taluka or "").strip().lower() == clean_taluka)
                fb = dict(item)
                fb["match_scope"] = "TALUKA_FALLBACK" if same_taluka else "CATEGORY_WIDE_FALLBACK"
                fb["advisory_only"] = True
                same_cat_other_taluka.append(fb)
            continue

        if same_cat:
            if loc_matched:
                item["match_scope"] = "LOCAL"
                local_same_cat.append(item)
            elif query_prof.is_broad:
                item["match_scope"] = "TALUKA"
                taluka_same_cat.append(item)
            elif not query_prof.specific and not query_prof.zones and cand_taluka:
                cand_prof = build_location_profile(
                    cand_loc, taluka=cand_taluka, fallback_text=raw_item.get("complaint_text")
                )
                if not cand_prof.specific:
                    item["match_scope"] = "TALUKA"
                    taluka_same_cat.append(item)
        elif loc_matched:
            item["match_scope"] = "LOCAL"
            other_cat_local.append(item)

    return {
        "has_geo_context": has_geo_context,
        "query_prof": query_prof,
        "local_same_cat": local_same_cat,
        "taluka_same_cat": taluka_same_cat,
        "same_cat_other_taluka": same_cat_other_taluka,
        "other_cat_local": other_cat_local,
        "global_same_cat": global_same_cat,
        "global_other_cat": global_other_cat,
    }


_COOCCURRING_RAG_FAMILIES: tuple[frozenset[str], ...] = (
    frozenset({"C001", "C002", "C003", "C004", "C005", "C008", "C027"}),
    frozenset({"C006", "C007", "C008", "C012"}),
    frozenset({"C009", "C010"}),
    frozenset({"C026", "C027"}),
)


def _find_live_matching_grievances(
    db: Any,
    *,
    query_text: str,
    query_vec: np.ndarray,
    category_id: str | None,
    taluka: str | None,
    location: str | None,
    exclude_ticket_id: str | None = None,
    k: int = 3,
) -> list[dict[str, Any]]:
    """Retrieve matching non-sensitive live DB tickets (open or resolved) across languages for advisory RAG."""
    if db is None or not (query_text or "").strip():
        return []
    try:
        from app.database import CategoryMaster, Grievance

        cat_map = {c.category_id: c for c in db.query(CategoryMaster).all()}
        cid_clean = (category_id or "").strip().upper()
        eligible_cats = {cid_clean} if cid_clean else set()
        if cid_clean:
            for fam in _COOCCURRING_RAG_FAMILIES:
                if cid_clean in fam:
                    eligible_cats.update(fam)
        q = db.query(Grievance)
        if eligible_cats:
            q = q.filter(Grievance.category_id.in_(eligible_cats))
        if exclude_ticket_id:
            q = q.filter(Grievance.ticket_id != exclude_ticket_id)
        live_rows = q.order_by(Grievance.created_at.desc()).limit(400).all()
    except Exception:
        return []

    matches: list[dict[str, Any]] = []
    for g in live_rows:
        cat = cat_map.get(g.category_id)
        if cat and (cat.sensitive or cat.identity_hiding):
            continue
        status_lower = str(g.status or "").strip().lower()
        if status_lower in {"not approved", "rejected", "declined"}:
            continue
        g_cid = (g.category_id or "").strip().upper()
        same_cat = (not cid_clean) or (g_cid == cid_clean)
        cand_text = (g.description or g.raw_input or "").strip()
        if not cand_text:
            continue

        geo_ok, loc_matched = are_locations_compatible(
            taluka_a=taluka,
            location_a=location,
            text_a=query_text,
            taluka_b=g.taluka,
            location_b=g.location,
            text_b=cand_text,
            strict_duplicate=False,
        )
        if not geo_ok:
            continue
        # Co-occurring related categories require explicit locality overlap (never taluka-only)
        if not same_cat and not loc_matched:
            continue

        cand_vec: np.ndarray | None = None
        if getattr(g, "embedding_json", None):
            try:
                raw_vals = json.loads(g.embedding_json)
                arr = np.asarray(raw_vals, dtype=np.float32).reshape(-1)
                if arr.shape[0] == query_vec.shape[0]:
                    norm = float(np.linalg.norm(arr))
                    cand_vec = (arr / norm) if norm > 0 else None
            except Exception:
                cand_vec = None
        if cand_vec is None:
            cand_vec = encode_text(cand_text)

        sim = float(np.clip(float(cand_vec @ query_vec), 0.0, 1.0))
        # Exact same locality & category uses a lower threshold (0.20) so Marathi/Hindi/English
        # phrasing still surfaces together; broader taluka or co-occurring family uses 0.45.
        min_sim = 0.20 if (same_cat and loc_matched) else 0.45
        if sim < min_sim:
            continue

        is_closed = status_lower in {"resolved", "closed", "auto_resolved"}
        created_at = getattr(g, "created_at", None)
        sub_date = created_at.strftime("%Y-%m-%d") if created_at else ""
        res_summary = (g.resolution_text or "").strip() or (
            f"Active citizen report at same locality (status: {g.status}"
            + (f", incident cluster: {g.incident_id}" if g.incident_id else "")
            + ")"
        )
        if not same_cat:
            scope = "LIVE_RELATED_LOCAL"
        elif is_closed:
            scope = "LIVE_RESOLVED"
        elif loc_matched:
            scope = "LIVE_LOCAL_MATCH"
        else:
            scope = "LIVE_TALUKA_MATCH"

        matches.append(
            {
                "grievance_id": g.ticket_id,
                "complaint_text": cand_text,
                "category_id": g.category_id or "",
                "category": cat.category if cat else "",
                "subcategory": cat.subcategory if cat else "",
                "department_id": g.department_id or "",
                "broad_location_taluka": g.taluka or "",
                "broad_location_locality": g.location or g.taluka or "",
                "submission_date": sub_date,
                "resolution_date": None,
                "status": g.status,
                "resolution_text": res_summary,
                "citizen_feedback": "Live matching report",
                "priority": g.urgency or "MEDIUM",
                "sla_days": cat.sla_days if cat else None,
                "sensitive": False,
                "identity_hiding": False,
                "resolution_actor": "HUMAN_OFFICER" if is_closed else "NOT_RESOLVED",
                "ai_auto_closed": False,
                "source": "live_verified" if is_closed else "live_active",
                "match_scope": scope,
                "advisory_only": True,
                "similarity_score": round(sim, 4),
                "duration_days": None,
                "_rank_tier": 0 if (same_cat and loc_matched) else (1 if loc_matched else 2),
            }
        )

    matches.sort(key=lambda item: (item.pop("_rank_tier", 9), -item["similarity_score"]))
    return matches[:k]


def retrieve_similar_cases_with_fallback(
    query_text: str,
    category_id: str | None = None,
    k: int = 3,
    taluka: str | None = None,
    location: str | None = None,
    db: Any = None,
    exclude_ticket_id: str | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """
    Return (strict_similar_cases, advisory_fallback_precedents).

    - strict_similar_cases preserves strict locality isolation (LOCAL / TALUKA / GLOBAL).
    - advisory_fallback_precedents surfaces nearby/same-category history plus matching live
      DB reports (strictly labeled advisory_only=True so policy_gate never auto-closes on them).
    """
    if not query_text or not query_text.strip() or k <= 0:
        return [], []

    buckets = _search_scored_candidates(
        query_text=query_text, category_id=category_id, taluka=taluka, location=location
    )
    has_geo_context = buckets["has_geo_context"]
    query_prof = buckets["query_prof"]

    strict_cases: list[dict[str, Any]] = []
    fb_cases: list[dict[str, Any]] = []

    if not has_geo_context:
        if category_id:
            strict_cases = buckets["global_same_cat"][:k]
            if len(strict_cases) < k:
                strict_cases.extend(buckets["global_other_cat"][: k - len(strict_cases)])
        else:
            strict_cases = (buckets["global_same_cat"] + buckets["global_other_cat"])[:k]
    elif not query_prof.is_broad:
        if buckets["local_same_cat"]:
            strict_cases = buckets["local_same_cat"][:k]
        elif buckets["taluka_same_cat"]:
            strict_cases = buckets["taluka_same_cat"][:k]
        elif not category_id and buckets["other_cat_local"]:
            strict_cases = buckets["other_cat_local"][:k]
        else:
            fb_pool = sorted(
                buckets["same_cat_other_taluka"],
                key=lambda x: (0 if x.get("match_scope") == "TALUKA_FALLBACK" else 1, -x.get("similarity_score", 0.0)),
            )
            fb_cases = fb_pool[:k]
    else:
        broad_matches = (buckets["local_same_cat"] + buckets["taluka_same_cat"])[:k]
        if broad_matches:
            strict_cases = broad_matches
        else:
            fb_pool = sorted(
                buckets["same_cat_other_taluka"],
                key=lambda x: (0 if x.get("match_scope") == "TALUKA_FALLBACK" else 1, -x.get("similarity_score", 0.0)),
            )
            fb_cases = fb_pool[:k]

    if db is not None:
        query_vec = encode_text(query_text).reshape(-1)
        seen_ids = {c.get("grievance_id") for c in strict_cases + fb_cases}
        live_matches = [
            m
            for m in _find_live_matching_grievances(
                db=db,
                query_text=query_text,
                query_vec=query_vec,
                category_id=category_id,
                taluka=taluka,
                location=location,
                exclude_ticket_id=exclude_ticket_id,
                k=k,
            )
            if m.get("grievance_id") not in seen_ids
        ]
        if live_matches:
            fb_cases = (live_matches + fb_cases)[: max(k, len(live_matches) + 2)]

    return strict_cases, fb_cases


def _summarize_precedent_set(cases: list[dict[str, Any]]) -> str:
    """Build deterministic multi-case synthesis covering resolutions, duration, and feedback."""
    total = len(cases)
    resolved_cases = [
        c for c in cases
        if (
            str(c.get("status") or "").strip().lower() in {"resolved", "closed", "auto_resolved"}
            or (
                c.get("source") != "live_active"
                and str(c.get("status") or "").strip().lower()
                not in {"human review required", "submitted", "in progress", "reopened", "disputed_reopened", "open"}
                and bool(c.get("resolution_text"))
            )
        )
    ]
    unresolved_count = total - len(resolved_cases)

    durations = [
        float(c["resolution_days"] if c.get("resolution_days") is not None else c["duration_days"])
        for c in cases
        if c.get("resolution_days") is not None or c.get("duration_days") is not None
    ]
    avg_days_str = f"avg resolution ~{sum(durations) / len(durations):.1f}d" if durations else None

    feedback_counts = Counter(
        str(c.get("citizen_feedback") or "").strip()
        for c in cases
        if str(c.get("citizen_feedback") or "").strip()
        and str(c.get("citizen_feedback") or "").strip().lower() != "not yet provided"
    )
    fb_str = (
        "citizen feedback: " + ", ".join(f"{k} ({v})" for k, v in feedback_counts.most_common(3))
        if feedback_counts
        else None
    )

    actions: list[str] = []
    seen_actions: set[str] = set()
    for c in resolved_cases:
        txt = str(c.get("resolution_text") or "").strip()
        if txt and txt.lower() not in seen_actions:
            seen_actions.add(txt.lower())
            actions.append(txt[:160])
        if len(actions) >= 2:
            break

    redacted_count = sum(1 for c in cases if c.get("redacted"))

    summary_parts = [f"{len(resolved_cases)}/{total} resolved ({unresolved_count} open/pending)"]
    if avg_days_str:
        summary_parts.append(avg_days_str)
    if fb_str:
        summary_parts.append(fb_str)
    if redacted_count:
        summary_parts.append(f"{redacted_count} privacy-redacted")

    text = "; ".join(summary_parts) + "."
    if actions:
        text += " Documented action(s): " + " | ".join(actions)
    return text


def synthesize_case_evidence(
    similar_cases: list[dict[str, Any]],
    *,
    taluka: str | None = None,
    location: str | None = None,
    fallback_cases: list[dict[str, Any]] | None = None,
    query_language: str | None = None,
) -> str:
    """Synthesize top-k RAG precedents into an explainable deterministic rationale."""
    fb = fallback_cases or []
    lang_note = f" [input lang: {query_language}]" if query_language and query_language != "en" else ""

    if not similar_cases:
        area = ", ".join(p for p in [location, taluka] if p)
        base_msg = (
            f"No exact location-matching historical precedents found in Case Memory for '{area}' "
            "(unrelated talukas and distant neighborhoods excluded from auto-resolution)."
            if area
            else "No historical precedents retrieved from Case Memory (FAISS)."
        )
        if fb:
            top_fb = fb[0]
            fb_scope = top_fb.get("match_scope") or "CATEGORY_WIDE_FALLBACK"
            fb_stats = _summarize_precedent_set(fb)
            live_count = sum(1 for c in fb if c.get("source") in {"live_active", "live_verified"})
            live_local_count = sum(
                1
                for c in fb
                if c.get("match_scope") in {"LIVE_LOCAL_MATCH", "LIVE_RESOLVED", "LIVE_RELATED_LOCAL"}
            )
            if live_local_count:
                return (
                    f"Live Case Memory match(es) found in '{area or 'this locality'}' "
                    f"({live_local_count} matching live ticket(s), {len(fb)} total contextual record(s); "
                    f"advisory only — NOT used for auto-resolution; top {top_fb.get('grievance_id')} "
                    f"in {top_fb.get('broad_location_locality') or 'N/A'}, {top_fb.get('broad_location_taluka')}, "
                    f"sim={top_fb.get('similarity_score')}): {fb_stats}{lang_note}"
                )
            scope_note = (
                f"including {live_count} matching live ticket(s) — NOT used for auto-resolution"
                if live_count
                else "from nearby/other areas — NOT used for auto-resolution"
            )
            return (
                f"{base_msg} Advisory {fb_scope} context ({len(fb)} same-category case(s) "
                f"{scope_note}; top {top_fb.get('grievance_id')} "
                f"in {top_fb.get('broad_location_locality') or 'N/A'}, {top_fb.get('broad_location_taluka')}, "
                f"sim={top_fb.get('similarity_score')}): {fb_stats}{lang_note}"
            )
        return base_msg + lang_note

    top = similar_cases[0]
    scopes = sorted({str(c.get("match_scope") or "LOCAL") for c in similar_cases})
    scope_label = "/".join(scopes)
    stats = _summarize_precedent_set(similar_cases)
    top_actor = top.get("resolution_actor") or "UNKNOWN"
    top_days = (
        top.get("resolution_days")
        if top.get("resolution_days") is not None
        else top.get("duration_days")
    )
    top_dur = f", {int(round(float(top_days)))}d" if top_days is not None else ""
    top_fb = f", feedback={top['citizen_feedback']}" if top.get("citizen_feedback") else ""
    return (
        f"Retrieved {len(similar_cases)} historical precedent(s) [scope: {scope_label}]; "
        f"top match {top.get('grievance_id')} ({top.get('category_id')} in "
        f"{top.get('broad_location_locality') or 'N/A'}, {top.get('broad_location_taluka')}, "
        f"sim={top.get('similarity_score')}, actor={top_actor}{top_dur}{top_fb}). {stats}{lang_note}"
    )


def _row_to_metadata(row: dict[str, Any], source: str) -> dict[str, Any]:
    return {
        "grievance_id": str(row["grievance_id"]).strip(),
        "complaint_text": str(row["complaint_text"]).strip(),
        "category_id": str(row["category_id"]).strip(),
        "category": str(row.get("category") or "").strip(),
        "subcategory": str(row.get("subcategory") or "").strip(),
        "department_id": str(row.get("department_id") or "").strip(),
        "broad_location_taluka": str(row.get("broad_location_taluka") or "").strip(),
        "broad_location_locality": str(row.get("broad_location_locality") or "").strip(),
        "submission_date": str(row.get("submission_date") or "").strip(),
        "resolution_date": _clean_str(row.get("resolution_date")),
        "status": str(row.get("status") or "").strip(),
        "resolution_text": _clean_str(row.get("resolution_text")),
        "citizen_feedback": str(row.get("citizen_feedback") or "Not yet provided").strip(),
        "priority": str(row.get("priority") or "MEDIUM").strip(),
        "sla_days": int(row["sla_days"]) if str(row.get("sla_days") or "").strip() else None,
        "sensitive": _parse_bool(row.get("sensitive")),
        "identity_hiding": _parse_bool(row.get("identity_hiding")),
        "resolution_actor": str(row.get("resolution_actor") or "").strip(),
        "ai_auto_closed": _parse_bool(row.get("ai_auto_closed")),
        "source": source,
    }


def rebuild_case_memory_index(db: Any = None, include_live: bool = True) -> dict[str, Any]:
    """Rebuild history.index + history_meta.json from base CSV, extended pack CSV, and verified live tickets."""
    import faiss
    import pandas as pd

    metadata: list[dict[str, Any]] = []
    seen_ids: set[str] = set()

    base_csv = DATA_DIR / "mock_grievance_history.csv"
    if base_csv.exists():
        df = pd.read_csv(base_csv, dtype=str, keep_default_na=False)
        for row in df.to_dict(orient="records"):
            item = _row_to_metadata(row, source="historical")
            if item["grievance_id"] and item["grievance_id"] not in seen_ids:
                metadata.append(item)
                seen_ids.add(item["grievance_id"])

    ext_csv = DATA_DIR / "extended_category_precedents.csv"
    if ext_csv.exists():
        ext_df = pd.read_csv(ext_csv, dtype=str, keep_default_na=False)
        for row in ext_df.to_dict(orient="records"):
            item = _row_to_metadata(row, source="extended_pack")
            if item["grievance_id"] and item["grievance_id"] not in seen_ids:
                metadata.append(item)
                seen_ids.add(item["grievance_id"])

    live_added = 0
    if include_live and db is not None:
        from app.database import CategoryMaster, Grievance

        cat_map = {c.category_id: c for c in db.query(CategoryMaster).all()}
        resolved_live = (
            db.query(Grievance)
            .filter(Grievance.status.in_(["Resolved", "Closed", "AUTO_RESOLVED", "CLOSED"]))
            .all()
        )
        for g in resolved_live:
            if not g.ticket_id or g.ticket_id in seen_ids:
                continue
            if not (g.resolution_text or "").strip():
                continue
            cat = cat_map.get(g.category_id)
            if cat and (cat.sensitive or cat.identity_hiding):
                # Never index sensitive/identity-protected live grievances into shared vector store
                continue
            sub_date = g.created_at.strftime("%Y-%m-%d") if g.created_at else datetime.utcnow().strftime("%Y-%m-%d")
            item = {
                "grievance_id": g.ticket_id,
                "complaint_text": (g.description or g.raw_input or "").strip(),
                "category_id": g.category_id or "",
                "category": cat.category if cat else "",
                "subcategory": cat.subcategory if cat else "",
                "department_id": g.department_id or "",
                "broad_location_taluka": g.taluka or "",
                "broad_location_locality": g.location or g.taluka or "",
                "submission_date": sub_date,
                "resolution_date": datetime.utcnow().strftime("%Y-%m-%d"),
                "status": g.status,
                "resolution_text": (g.resolution_text or "").strip(),
                "citizen_feedback": "Verified live resolution",
                "priority": g.urgency or "MEDIUM",
                "sla_days": cat.sla_days if cat else None,
                "sensitive": False,
                "identity_hiding": False,
                "resolution_actor": "HUMAN_OFFICER",
                "ai_auto_closed": False,
                "source": "live_verified",
            }
            if item["complaint_text"]:
                metadata.append(item)
                seen_ids.add(item["grievance_id"])
                live_added += 1

    texts = [m["complaint_text"] for m in metadata]
    model = _get_model()
    embeddings = model.encode(
        texts,
        batch_size=64,
        show_progress_bar=False,
        convert_to_numpy=True,
        normalize_embeddings=True,
    )
    vectors = np.asarray(embeddings, dtype=np.float32)
    index = faiss.IndexFlatIP(vectors.shape[1])
    index.add(vectors)

    index_path = DATA_DIR / "history.index"
    meta_path = DATA_DIR / "history_meta.json"

    with _history_lock:
        global _faiss_index, _history_meta
        faiss.write_index(index, str(index_path))
        meta_path.write_text(json.dumps(metadata, indent=2, ensure_ascii=False), encoding="utf-8")
        _faiss_index = index
        _history_meta = metadata

    source_counts = Counter(m.get("source") or "historical" for m in metadata)
    return {
        "indexed_vectors": int(index.ntotal),
        "dimension": int(vectors.shape[1]),
        "unique_categories": len({m.get("category_id") for m in metadata if m.get("category_id")}),
        "source_breakdown": dict(source_counts),
        "live_added": live_added,
        "index_path": str(index_path),
        "meta_path": str(meta_path),
    }


def append_live_precedent(grievance: Any, cat: Any = None) -> dict[str, Any]:
    """Incrementally index a verified, non-sensitive resolved live ticket into FAISS Case Memory."""
    if os.getenv("SAAHAYAK_DISABLE_LIVE_MEMORY_INDEX", "").strip().lower() in {"1", "true", "yes"}:
        return {"indexed": False, "reason": "disabled_by_env"}
    if not grievance or not getattr(grievance, "ticket_id", None):
        return {"indexed": False, "reason": "missing_ticket"}
    if str(getattr(grievance, "status", "")).strip() not in {"Resolved", "Closed", "AUTO_RESOLVED", "CLOSED"}:
        return {"indexed": False, "reason": "not_resolved"}
    if not str(getattr(grievance, "resolution_text", "") or "").strip():
        return {"indexed": False, "reason": "missing_resolution_text"}
    if cat is not None and (getattr(cat, "sensitive", False) or getattr(cat, "identity_hiding", False)):
        return {"indexed": False, "reason": "excluded_sensitive_or_identity_hiding"}

    text = str(getattr(grievance, "description", "") or getattr(grievance, "raw_input", "") or "").strip()
    if not text:
        return {"indexed": False, "reason": "empty_text"}

    index, metadata = _get_history_store()
    ticket_id = str(grievance.ticket_id)
    if any(m.get("grievance_id") == ticket_id for m in metadata):
        return {"indexed": False, "reason": "already_indexed", "grievance_id": ticket_id}

    vec = encode_text(text).reshape(1, -1)
    created_at = getattr(grievance, "created_at", None)
    sub_date = created_at.strftime("%Y-%m-%d") if created_at else datetime.utcnow().strftime("%Y-%m-%d")
    item = {
        "grievance_id": ticket_id,
        "complaint_text": text,
        "category_id": str(getattr(grievance, "category_id", "") or ""),
        "category": str(getattr(cat, "category", "") if cat else ""),
        "subcategory": str(getattr(cat, "subcategory", "") if cat else ""),
        "department_id": str(getattr(grievance, "department_id", "") or ""),
        "broad_location_taluka": str(getattr(grievance, "taluka", "") or ""),
        "broad_location_locality": str(getattr(grievance, "location", "") or getattr(grievance, "taluka", "") or ""),
        "submission_date": sub_date,
        "resolution_date": datetime.utcnow().strftime("%Y-%m-%d"),
        "status": str(grievance.status),
        "resolution_text": str(grievance.resolution_text).strip(),
        "citizen_feedback": "Verified live resolution",
        "priority": str(getattr(grievance, "urgency", "") or "MEDIUM"),
        "sla_days": getattr(cat, "sla_days", None) if cat else None,
        "sensitive": False,
        "identity_hiding": False,
        "resolution_actor": "HUMAN_OFFICER",
        "ai_auto_closed": False,
        "source": "live_verified",
    }

    with _history_lock:
        import faiss

        if any(m.get("grievance_id") == ticket_id for m in metadata):
            return {"indexed": False, "reason": "already_indexed", "grievance_id": ticket_id}
        index.add(vec)
        metadata.append(item)
        faiss.write_index(index, str(DATA_DIR / "history.index"))
        (DATA_DIR / "history_meta.json").write_text(
            json.dumps(metadata, indent=2, ensure_ascii=False), encoding="utf-8"
        )

    return {"indexed": True, "grievance_id": ticket_id, "total_vectors": int(index.ntotal)}


def get_case_memory_stats() -> dict[str, Any]:
    """Return summary counts of the active FAISS Case Memory store."""
    index, metadata = _get_history_store()
    source_counts = Counter(
        m.get("source")
        or ("extended_pack" if str(m.get("grievance_id", "")).startswith("GRV-EXT-") else "historical")
        for m in metadata
    )
    resolved_count = sum(
        1 for m in metadata
        if str(m.get("status") or "").lower() in {"resolved", "closed"} or m.get("resolution_text")
    )
    sensitive_count = sum(1 for m in metadata if m.get("sensitive") or m.get("identity_hiding"))
    categories = sorted({str(m.get("category_id") or "") for m in metadata if m.get("category_id")})
    return {
        "indexed_vectors": int(index.ntotal),
        "unique_categories": len(categories),
        "resolved_precedents": resolved_count,
        "sensitive_masked_count": sensitive_count,
        "source_breakdown": dict(source_counts),
        "embedding_model": EMBEDDING_MODEL_NAME,
    }


class CaseMemoryRAGAgent(BaseAgent):
    """Agent 03: Vector Store Semantic Retrieval & Evidence Synthesis."""

    spec = AgentSpec(
        agent_id="03",
        code_name="memory_rag",
        display_name="Agent 03: Case Memory (RAG)",
        capability="Vector Store Semantic Retrieval",
        tagline="EVIDENCE-BASED",
        description=(
            "Embeds inbound grievances via MiniLM-L12-v2, retrieves location-scoped top-k precedents "
            "(plus labeled advisory fallback) from FAISS history.index, masks sensitive entries, "
            "and synthesizes an explainable evidence rationale."
        ),
        tools=(
            "sentence_transformer_encoder",
            "faiss_vector_search",
            "privacy_masker",
            "evidence_synthesizer",
        ),
    )

    def run(
        self,
        query_text: str,
        category_id: str | None = None,
        k: int = 3,
        taluka: str | None = None,
        location: str | None = None,
        query_language: str | None = None,
        db: Any = None,
        exclude_ticket_id: str | None = None,
    ) -> dict[str, Any]:
        similar_cases, fallback_cases = retrieve_similar_cases_with_fallback(
            query_text=query_text,
            category_id=category_id,
            k=k,
            taluka=taluka,
            location=location,
            db=db,
            exclude_ticket_id=exclude_ticket_id,
        )
        evidence_rationale = synthesize_case_evidence(
            similar_cases,
            taluka=taluka,
            location=location,
            fallback_cases=fallback_cases,
            query_language=query_language,
        )
        return {
            "similar_cases": similar_cases,
            "fallback_cases": fallback_cases,
            "evidence_rationale": evidence_rationale,
        }


case_memory_agent = CaseMemoryRAGAgent()
