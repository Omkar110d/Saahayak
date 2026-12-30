"""Idempotent database seeder and FAISS historical index builder."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import faiss
import numpy as np
import pandas as pd
from sentence_transformers import SentenceTransformer

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database import (  # noqa: E402
    DATA_DIR,
    CategoryMaster,
    Department,
    HistoricalGrievance,
    SessionLocal,
    init_db,
)

EMBEDDING_MODEL_NAME = "paraphrase-multilingual-MiniLM-L12-v2"


def _parse_bool(value: object) -> bool:
    return str(value).strip().lower() in {"true", "1", "yes"}


def _clean_str(value: object) -> str | None:
    text = str(value).strip()
    return text if text else None


def seed_sqlite() -> dict[str, int]:
    """Read the three CSV datasets and upsert them idempotently into SQLite."""
    init_db()

    dept_df = pd.read_csv(
        DATA_DIR / "department_directory.csv", dtype=str, keep_default_na=False
    )
    cat_df = pd.read_csv(
        DATA_DIR / "grievance_category_master.csv", dtype=str, keep_default_na=False
    )
    hist_df = pd.read_csv(
        DATA_DIR / "mock_grievance_history.csv", dtype=str, keep_default_na=False
    )

    session = SessionLocal()
    try:
        existing_depts = {r[0] for r in session.query(Department.department_id).all()}
        new_depts = []
        for row in dept_df.to_dict(orient="records"):
            did = row["department_id"].strip()
            if did in existing_depts:
                continue
            new_depts.append(
                Department(
                    department_id=did,
                    department_name=row["department_name"].strip(),
                    service_scope=_clean_str(row["service_scope"]),
                    jurisdiction_type=_clean_str(row["jurisdiction_type"]),
                    jurisdiction_mapping=_clean_str(row["jurisdiction_mapping"]),
                    contact_email_demo=_clean_str(row["contact_email_demo"]),
                    contact_channel=_clean_str(row["contact_channel"]),
                    mock_webhook_id=_clean_str(row["mock_webhook_id"]),
                    is_real_contact=_parse_bool(row["is_real_contact"]),
                    notes=_clean_str(row["notes"]),
                )
            )
        if new_depts:
            session.add_all(new_depts)
            session.flush()

        existing_cats = {r[0] for r in session.query(CategoryMaster.category_id).all()}
        new_cats = []
        for row in cat_df.to_dict(orient="records"):
            cid = row["category_id"].strip()
            if cid in existing_cats:
                continue
            new_cats.append(
                CategoryMaster(
                    category_id=cid,
                    category=row["category"].strip(),
                    subcategory=row["subcategory"].strip(),
                    responsible_department_id=row["responsible_department_id"].strip(),
                    responsible_department=row["responsible_department"].strip(),
                    default_assignee=_clean_str(row["default_assignee"]),
                    sla_days=int(row["sla_days"]),
                    sensitive=_parse_bool(row["sensitive"]),
                    identity_hiding=_parse_bool(row["identity_hiding"]),
                    default_priority=_clean_str(row["default_priority"]),
                    auto_resolution_allowed=_parse_bool(row["auto_resolution_allowed"]),
                    policy_note=_clean_str(row["policy_note"]),
                )
            )
        if new_cats:
            session.add_all(new_cats)
            session.flush()

        existing_hist = {r[0] for r in session.query(HistoricalGrievance.grievance_id).all()}
        new_hist = []
        for row in hist_df.to_dict(orient="records"):
            gid = row["grievance_id"].strip()
            if gid in existing_hist:
                continue
            new_hist.append(
                HistoricalGrievance(
                    grievance_id=gid,
                    complaint_text=row["complaint_text"].strip(),
                    category_id=row["category_id"].strip(),
                    category=_clean_str(row["category"]),
                    subcategory=_clean_str(row["subcategory"]),
                    department_id=row["department_id"].strip(),
                    broad_location_taluka=_clean_str(row["broad_location_taluka"]),
                    broad_location_locality=_clean_str(row["broad_location_locality"]),
                    submission_date=_clean_str(row["submission_date"]),
                    resolution_date=_clean_str(row["resolution_date"]),
                    status=_clean_str(row["status"]),
                    resolution_text=_clean_str(row["resolution_text"]),
                    citizen_feedback=_clean_str(row["citizen_feedback"]),
                    priority=_clean_str(row["priority"]),
                    sla_days=int(row["sla_days"]) if row["sla_days"].strip() else None,
                    sensitive=_parse_bool(row["sensitive"]),
                    identity_hiding=_parse_bool(row["identity_hiding"]),
                    resolution_actor=_clean_str(row["resolution_actor"]),
                    ai_auto_closed=_parse_bool(row["ai_auto_closed"]),
                    data_origin=_clean_str(row["data_origin"]),
                )
            )
        if new_hist:
            session.add_all(new_hist)

        session.commit()

        from app.policy_manager import ensure_initial_policy_version

        ensure_initial_policy_version(session)

        counts = {
            "departments": session.query(Department).count(),
            "category_master": session.query(CategoryMaster).count(),
            "historical_grievances": session.query(HistoricalGrievance).count(),
        }
        return counts
    finally:
        session.close()


def seed_extended_precedents(session) -> int:
    """Safely insert C031-C060 precedents whose category_id & department_id exist in the active DB."""
    ext_path = DATA_DIR / "extended_category_precedents.csv"
    if not ext_path.exists():
        return 0
    valid_depts = {r[0] for r in session.query(Department.department_id).all()}
    valid_cats = {r[0] for r in session.query(CategoryMaster.category_id).all()}
    existing_hist = {r[0] for r in session.query(HistoricalGrievance.grievance_id).all()}
    ext_df = pd.read_csv(ext_path, dtype=str, keep_default_na=False)
    added = []
    for row in ext_df.to_dict(orient="records"):
        gid = row["grievance_id"].strip()
        cid = row["category_id"].strip()
        did = row["department_id"].strip()
        if gid in existing_hist or cid not in valid_cats or did not in valid_depts:
            continue
        added.append(
            HistoricalGrievance(
                grievance_id=gid,
                complaint_text=row["complaint_text"].strip(),
                category_id=cid,
                category=_clean_str(row["category"]),
                subcategory=_clean_str(row["subcategory"]),
                department_id=did,
                broad_location_taluka=_clean_str(row["broad_location_taluka"]),
                broad_location_locality=_clean_str(row["broad_location_locality"]),
                submission_date=_clean_str(row["submission_date"]),
                resolution_date=_clean_str(row["resolution_date"]),
                status=_clean_str(row["status"]),
                resolution_text=_clean_str(row["resolution_text"]),
                citizen_feedback=_clean_str(row["citizen_feedback"]),
                priority=_clean_str(row["priority"]),
                sla_days=int(row["sla_days"]) if row["sla_days"].strip() else None,
                sensitive=_parse_bool(row["sensitive"]),
                identity_hiding=_parse_bool(row["identity_hiding"]),
                resolution_actor=_clean_str(row["resolution_actor"]),
                ai_auto_closed=_parse_bool(row["ai_auto_closed"]),
                data_origin=_clean_str(row["data_origin"]),
            )
        )
    if added:
        session.add_all(added)
        session.commit()
    return len(added)


def build_faiss_index() -> dict[str, int | str]:
    """Encode mock_grievance_history.csv + extended_category_precedents.csv and persist FAISS index."""
    from app.agents.memory_rag import rebuild_case_memory_index

    db = SessionLocal()
    try:
        return rebuild_case_memory_index(db=db, include_live=True)
    finally:
        db.close()


def main() -> None:
    db_counts = seed_sqlite()
    print(f"SQLite seeded: {db_counts}")
    faiss_info = build_faiss_index()
    print(f"FAISS index built: {faiss_info}")


if __name__ == "__main__":
    main()
