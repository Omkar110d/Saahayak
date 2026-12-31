# Database Layer, Schema & Synthetic Seed Datasets (`Team_Vortexa`)

This directory documents and mirrors the relational schema, SQLAlchemy models, idempotent seeder, and synthetic datasets used by **Saahayak**.

---

## Contents

- `schema.sql` — Exact DDL (`CREATE TABLE` / `CREATE INDEX` statements exported directly from SQLAlchemy `Base.metadata`).
- `models_database.py` — Reference copy of `backend/app/database.py` (SQLAlchemy ORM models + safe migration helper + SQLite/PostgreSQL Neon/Supabase connector).
- `seed_database.py` — Reference copy of `backend/app/seed.py` (idempotent CSV seeder + `paraphrase-multilingual-MiniLM-L12-v2` FAISS `history.index` builder).
- `seed_data/` — Ground-truth synthetic seed CSVs (`department_directory.csv`, `grievance_category_master.csv`, `mock_grievance_history.csv`, `extended_category_precedents.csv`) and policy packs (`V1`–`V4` + `invalid_V3/` validation fixtures).

---

## Core Relational Tables (16 Tables)

1. `departments` — Synthetic civic departments (`D001–D028`), jurisdictions, demo emails, and webhook IDs.
2. `category_master` — Ground-truth categories (`C001–C042+`), responsible departments, SLAs, `sensitive`, `identity_hiding`, `auto_resolution_allowed`, required dynamic fields, `evidence_mode`, and `escalation_hours`.
3. `historical_grievances` — 800+ anonymized synthetic historical complaints feeding FAISS semantic RAG and predictive p80 duration models.
4. `incident_clusters` — Grouped multi-factor duplicate clusters (`INC-*`) linked to active tickets without dropping individual citizen references.
5. `grievances` — Active citizen grievance tickets, confidence scores, policy gate rationale, precedents, SLA deadlines, `escalation_level`, `idempotency_key`, `repair_verification_json`, `security_flags_json`, and `embedding_json`.
6. `users` & `password_reset_codes` — Citizen accounts, provisioned demo department/coordinator accounts, and expiring OTP reset tokens.
7. `audit_logs` — Immutable `AI_SYSTEM`, `HUMAN_OFFICER`, and `CITIZEN` decision log entries.
8. `webhook_receipts` — Recorded department notifications, SLA/dispute escalation notices, silence reminders, and preventive inspection work orders.
9. `agent_traces` — Local SQLite/PostgreSQL mirror of Langfuse agent spans.
10. `policy_versions`, `policy_version_logs`, `field_definitions`, `local_rules` — Extension 01 versioned policy packs, atomic validation rejection audit, dynamic field schemas, and `(category_id, taluka)` overrides.
11. `grievance_tasks` & `task_transfer_logs` — Extension 03 prerequisite child task DAGs (`READY`/`BLOCKED`/`COMPLETED`) and loop-detection transfer audit trail.
12. `photo_fingerprints` — Extension 04 SHA-256, 64-bit `dHash`, 5 sub-crop perceptual hashes, and EXIF datetime/GPS coordinates.
13. `intake_draft_sessions` & `system_state` — Extension 05 server-persisted incomplete drafts and Extension 01/07 active policy version + simulated clock state.

> Runtime database files (`backend/grievances.db`) and `.env` credentials are excluded from the repository; running `python -m app.seed` or starting FastAPI creates and seeds all tables automatically.
