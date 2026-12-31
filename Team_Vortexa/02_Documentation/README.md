# Saahayak — Agentic AI Civic Grievance Redressal System (`Team_Vortexa`)

> **HackFusion 4.0 Submission — Team_Vortexa**
> A multilingual (Marathi, Hindi, English) voice-and-text Agentic AI Civic Grievance Redressal platform built with FastAPI, SQLAlchemy (PostgreSQL / Neon / SQLite), FAISS (`paraphrase-multilingual-MiniLM-L12-v2`), Google Gemini & Groq Whisper/LLM pipelines, `edge-tts`, Langfuse observability, Nodemailer, and React + Vite + Tailwind CSS.

> **Synthetic Data Notice:** Seed records in `backend/data/` (`department_directory.csv`, `grievance_category_master.csv`, `mock_grievance_history.csv`, `extended_category_precedents.csv`, `policy_packs/`) use synthetic demonstration datasets for Nanded district and `.invalid` department contact addresses. They are never routed to live government systems.

---

## 1. Key Capabilities

- **Multilingual Conversational Intake (Voice + Text + GPS + Photo):** Citizens converse naturally in Marathi (`mr`), Hindi/Hinglish (`hi`), or English (`en`) using text or microphone recording (`whisper-large-v3-turbo` on Groq with Gemini fallback), optional device GPS (`Turn On GPS`), and optional site photography. Incremental conversational edits update the live Pre-Submission Confirmation Card while locking dataset-derived `category_id` and `urgency`.
- **6-Agent Coordinated Backend Pipeline (`backend/app/graph.py`):**
  1. **Agent 01 (`intake`)** — Multilingual structuring, entity/address/landmark extraction, speech-to-text, TTS (`edge-tts`), and advisory image authenticity/relevance inspection.
  2. **Agent 02 (`policy_gate`)** — Deterministic Policy & Risk Gate using `CategoryMaster` and active `LocalRules` as the single source of truth (`never_auto_reject=True`, `legal_liability_assessed=False`).
  3. **Agent 03 (`memory_rag`)** — Multilingual semantic RAG (`paraphrase-multilingual-MiniLM-L12-v2` + FAISS `history.index`) with taluka/category-aware scoping, precedent synthesis, and sanitized prompts.
  4. **Agent 04 (`duplicate_detector`)** — Multi-factor duplicate clustering (semantic similarity + geographic locality/taluka + 72h temporal window) into `IncidentCluster` (`INC-*`) without ever silently dropping or merging individual `GRV-LIVE-*` citizen ticket IDs.
  5. **Agent 05 (`predictive`)** — 80th-percentile historical SLA breach prediction, pre-emptive alerts (`>= 75%` risk), supervisor bottlenecks, and single-event burst vs. recurring multi-month root-cause analysis.
  6. **Agent 06 (`actions`)** — Department assignment, immutable `AI_SYSTEM` / `HUMAN_OFFICER` audit logging, webhook receipts, and tabular HTML Gmail (`Nodemailer` / Python `smtplib` fallback) + Traccar/Android SMS notifications.
- **Role-Based Portals & Observability:** Separate **Citizen Portal** (clean chat history, offline resilience, Pre-Submission Confirmation Card, per-ticket follow-up chat, Dispute/Confirm flows) and **Department / Coordinator Officer Portal** (KPI metrics, Triage Queue, AI Explainability Drawer, SLA Breach Alerts, Duplicate Groups, Hotspots & Backlogs, Live Policy & Simulated Clock Lab). Full end-to-end spans mirror cleanly into Langfuse (`cloud.langfuse.com`) and local SQLite/Postgres `agent_traces`.

---

## 2. Implementation of All 7 HackFusion Extensions

| Extension | Implemented Capability | Key Modules & Endpoints |
| --- | --- | --- |
| **Ext 01 — Live Policy Upgrades & Schema Evolution** | Versioned policy packs (`V1`–`V4` + custom 4-CSV upload bundle: `department_directory.csv`, `grievance_category_master.csv`, `fields.csv`, `local_rules.csv`). Atomic validation rejects bad packs (e.g. `invalid_V3/` duplicate IDs, unknown dept/field, unsafe closure on sensitive categories) with exact CSV file & row numbers while preserving the live version. Existing open tickets retain `created_at` and prompt only missing/invalid dynamic fields. | `backend/app/policy_manager.py`, `backend/data/policy_packs/`, `/api/policies/state`, `/api/policies/activate`, `/api/policies/import`, `/api/policies/evaluate-cases`, `/api/grievances/{id}/answers` |
| **Ext 02 — Prompt Injection Guard, RBAC & PII Redaction** | Neutralizes instruction-override text in citizen inputs and follow-up chats (`security.py`) while keeping legitimate grievances active (`never_auto_reject`). Signed `shk1.*` tokens enforce strict Officer vs. Citizen RBAC (`403` + `UNAUTHORIZED_ACTION_BLOCKED` audit entry). Public & sensitive views redact PII (`[REDACTED - IDENTITY PROTECTED]`). Tampered/inflated draft confidence tokens fall back to `HUMAN_REVIEW`. | `backend/app/security.py`, `backend/app/main.py`, `backend/app/agents/policy_gate.py` |
| **Ext 03 — Multi-Department Task DAG & Loop Breaker** | Decomposes compound complaints (e.g., `burst_pipe_multi_team`) into directed prerequisite tasks (`GrievanceTask`) with `READY`/`BLOCKED`/`COMPLETED` states. Ticket resolution is strictly locked while any child task is open. Detects circular unprogressive transfers (`D001 -> D002 -> D001`, `progress_made=False`), locks further transfers, and escalates to a Senior Officer. | `backend/app/workflows.py`, `backend/app/database.py` (`grievance_tasks`, `task_transfer_logs`), `/api/grievances/{id}/tasks`, `/api/tasks/{id}/status`, `/api/tasks/{id}/transfer` |
| **Ext 04 — Repair Evidence & Anti-Spoofing Verification** | Computes SHA-256, 64-bit `dHash`, 5 quadrant/center crop `dHash` fingerprints, EXIF camera/timestamp/GPS checks (`Haversine > 0.5 km` distance check), pixel HF-noise/ELA/AI-grid forensics, plus optional Gemini Vision pairwise inspection. Catches cropped/reused photos cleanly (`ai_alone_cannot_prove_repair=True`), holds `before_after` uncertain cases in `Human Review Required`, and locks ticket closure until explicit officer sign-off (`human_verified_override`). | `backend/app/verification.py`, `backend/app/agents/intake.py`, `/api/grievances/{id}/submit-repair`, `/api/intake/verify-image` |
| **Ext 05 — Draft Save/Resume, Offline Idempotency & Safe Silence Rule** | Auto-persists intake drafts across refreshes both locally (`localStorage`) and server-side (`IntakeDraftSession`). Queues offline/failed submissions with unique `idempotency_key` (`ix_grievances_idempotency_unique`) so retries never create duplicate tickets or duplicate webhooks (`replayed=True`). Advance-time reminders nudge silent citizens; **silence never closes or marks a complaint resolved**, and urgent silent cases escalate to officer review. | `backend/app/main.py`, `backend/app/workflows.py`, `frontend/src/components/CitizenPortal.jsx`, `/api/drafts`, `/api/grievances/confirm` |
| **Ext 06 — Single-Event Bursts vs. Recurring Area Root Causes** | Separates same-window burst complaints (`SINGLE_EVENT_BURST`) from multi-month recurring defects (`RECURRING_AREA_ROOT_CAUSE`, e.g., repeated prior-repaired failures across distinct months). Exposes uncertainty notes (`uncertainty_note`), requires human approval (`requires_officer_approval=True`), and issues preventive inspection work orders (`WO-PREV-*`). | `backend/app/agents/predictive.py`, `/api/predictive/scan`, `/api/hotspots/approve-inspection`, `/api/observability/traces` |
| **Ext 07 — Citizen Dispute Escalation Ladder & Unified Single Timeline** | Reopening a resolved grievance via Dispute preserves the **same `ticket_id`** and original `created_at`, sets status `DISPUTED_REOPENED`, and escalates Level 1 -> Level 2 -> Level 3 cleanly (`idempotent` per trigger ID via `processed_triggers_json`). Missed SLA/level deadlines advance once via deterministic simulated clock ticks (`/api/clock`, `/api/scheduler/tick`). Unified timeline returns intake, RAG, policy, task transfers, disputes, and status updates in one chronological view. | `backend/app/workflows.py`, `backend/app/clock.py`, `/api/grievances/{id}/dispute`, `/api/grievances/{id}/timeline`, `/api/clock`, `/api/scheduler/tick` |

---

## 3. Repository Structure (`Team_Vortexa/`)

```text
Team_Vortexa/
├── 01_Source_Code/
│   ├── Frontend/                   # React 18 + Vite + Tailwind CSS UI
│   ├── Backend/                    # FastAPI app, 6-agent graph, policy packs, tests
│   ├── Database/                   # SQLAlchemy models, seed scripts, CSV datasets, schema docs
│   └── Other_Files/                # Nodemailer script, Node launcher, dev scripts, .gitignore
├── 02_Documentation/
│   ├── README.md                   # Complete technical documentation (this file)
│   ├── Project_Overview.pdf        # Executive & technical design report
│   └── Architecture_Diagram.png    # High-resolution system & 6-agent pipeline diagram
├── 03_Demo/
│   └── Screenshots/                # 11 captured live UI screenshots (Citizen & Officer flows)
├── 04_Test_Cases/
│   ├── Test_Cases.pdf              # Verified test report covering Extensions 01-07 & safeguards
│   └── Sample_Test_Data/           # Sample API payloads, outputs & dataset/policy pack samples
├── 05_Presentation/
│   └── Project_Presentation.pptx   # Hackathon pitch & technical architecture deck
└── 06_Setup_Instructions/
    ├── Installation_Guide.md       # Step-by-step installation & test execution commands
    ├── Requirements.txt            # Python & Node dependency manifest
    └── Environment_Configuration.md# All .env variables, external credentials & offline fallbacks
```

---

## 4. Tech Stack

- **Backend & Orchestration:** Python 3, FastAPI, Uvicorn, Pydantic v2, SQLAlchemy
- **AI, Speech & Vector RAG:** `sentence-transformers` (`paraphrase-multilingual-MiniLM-L12-v2`), `faiss-cpu`, Google `google-genai` (Gemini), Groq API (`whisper-large-v3-turbo` STT + `openai/gpt-oss-20b`), `edge-tts`, Pillow (EXIF/dHash/ELA forensics)
- **Database:** SQLite (default zero-config local file) or PostgreSQL (Neon / Supabase via `DATABASE_URL`)
- **Observability & Notifications:** Langfuse Python SDK, Nodemailer (`mailer/send_email.mjs`) + Python `smtplib` fallback, Traccar / Android SMS Webhook, n8n/Zapier webhook support
- **Frontend:** React 18, Vite 5, Tailwind CSS 3, Lucide React

---

## 5. Setup & Credentials Summary

See `06_Setup_Instructions/Installation_Guide.md` and `06_Setup_Instructions/Environment_Configuration.md` for full setup commands and every `.env` variable.
- Core workflows, deterministic Policy Gate, FAISS vector search, SQLite DB, and all 4 automated verification suites run **100% locally without external keys**.
- Live generative voice/vision inference (`GEMINI_API_KEY`, `GEMINI_VISION_API_KEY`, `GROQ_API_KEY`), outbound real emails (`SMTP_*`), real SMS (`SMS_WEBHOOK_URL`), shared Neon Postgres (`DATABASE_URL`), and remote Langfuse cloud export (`LANGFUSE_*`) require external credentials and degrade cleanly offline when unset.
