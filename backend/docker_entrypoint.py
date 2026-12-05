"""Container entrypoint: ensures SQLite schema/seed & FAISS index exist, then launches Uvicorn."""

from __future__ import annotations

import os
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database import DATA_DIR, DEFAULT_DB_PATH, Department, SessionLocal, init_db  # noqa: E402


def ensure_ready() -> None:
    db_url = os.getenv("DATABASE_URL", "")
    if db_url.startswith("sqlite:///"):
        db_file = Path(db_url.replace("sqlite:///", "", 1))
        db_file.parent.mkdir(parents=True, exist_ok=True)
    else:
        DEFAULT_DB_PATH.parent.mkdir(parents=True, exist_ok=True)

    init_db()
    with SessionLocal() as db:
        dept_count = db.query(Department).count()

    index_exists = (DATA_DIR / "history.index").exists() and (DATA_DIR / "history_meta.json").exists()

    if dept_count == 0:
        from app.seed import build_faiss_index, seed_sqlite

        print("[docker-entrypoint] Empty database detected — seeding SQLite datasets...", flush=True)
        counts = seed_sqlite()
        print(f"[docker-entrypoint] Seeded SQLite: {counts}", flush=True)
        if not index_exists:
            vec_count = build_faiss_index()
            print(f"[docker-entrypoint] Built FAISS index ({vec_count} vectors).", flush=True)
    elif not index_exists:
        from app.seed import build_faiss_index

        vec_count = build_faiss_index()
        print(f"[docker-entrypoint] Built FAISS index ({vec_count} vectors).", flush=True)


if __name__ == "__main__":
    ensure_ready()
    os.execvp(
        sys.executable,
        [
            sys.executable,
            "-m",
            "uvicorn",
            "app.main:app",
            "--app-dir",
            str(BACKEND_DIR),
            "--host",
            "0.0.0.0",
            "--port",
            "8000",
        ],
    )
