# Saahayak — Agentic AI Civic Grievance Redressal System (HackFusion 4.0)

> **HackFusion 4.0 Submission Package (`Team_Vortexa/`):** All organized evaluation deliverables (`01_Source_Code/`, `02_Documentation/`, `03_Demo/Screenshots/`, `04_Test_Cases/`, `05_Presentation/Project_Presentation.pptx`, and `06_Setup_Instructions/`) are available in [`Team_Vortexa/`](Team_Vortexa/02_Documentation/README.md).

Saahayak is a multilingual (Marathi, Hindi, English) voice-and-text Agentic AI Civic Grievance Redressal prototype built for **HackFusion 4.0** using FastAPI, PostgreSQL (Neon) / SQLite, FAISS (`paraphrase-multilingual-MiniLM-L12-v2`), Gemini Multimodal, `edge-tts`, Langfuse observability, Nodemailer, Traccar SMS Gateway, and React + Vite + Tailwind CSS.

> **Synthetic Data Notice:** All seed datasets in `backend/data/` (`grievance_category_master.csv`, `mock_grievance_history.csv`, `department_directory.csv`) are synthetic hackathon demonstration records. Demo department `.invalid` emails, `MOCK-WEBHOOK-*` IDs, and SLA values are never routed to real government systems.

---

## Architecture — 6 Coordinated Agents

1. **Agent 01 (`intake`) — Conversational Intake & Speech-to-Speech:** Accepts English/Hindi/Marathi text, browser microphone audio, and optional photos; extracts structured drafts, preserves incremental edits, normalizes Confirmation Card fields into English, and treats AI image verification as advisory.
2. **Agent 02 (`policy_gate`) — Safety & Policy Gatekeeper:** Reads `sensitive`, `identity_hiding`, and `auto_resolution_allowed` dynamically from `CategoryMaster` (no hardcoded sensitive list). Enforces `never_auto_reject=True`, `legal_liability_assessed=False`, and forces `HUMAN_REVIEW` for sensitive, identity-protected, `< 0.85` confidence, unmapped, or image-flagged complaints.
3. **Agent 03 (`memory_rag`) — Case Memory (RAG):** Encodes complaints with `paraphrase-multilingual-MiniLM-L12-v2` and retrieves top-k precedents from FAISS (`backend/data/history.index`) as supporting evidence without overriding policy flags.
4. **Agent 04 (`duplicate_detector`) — Duplicate Detection & Clustering:** Groups semantically similar complaints (`>= 0.82`) within the same taluka, category, and 72-hour window into an `IncidentCluster` (`INC-...`) for officer confirmation while preserving every citizen's individual `GRV-LIVE-...` reference number.
5. **Agent 05 (`predictive`) — Predictive SLA & Hotspot Detector:** Uses 80th-percentile historical resolution hours and demo `sla_days` to predict SLA breach risk (`>= 75%` pre-emptive alerts) and recurring taluka hotspots.
6. **Agent 06 (`actions`) — Action & Notification Executor:** Assigns demo department/assignee, logs immutable `AI_SYSTEM` / `HUMAN_OFFICER` `AuditLog` entries, records simulated department webhook/email/WhatsApp receipts, and sends tabular HTML Gmail confirmation emails (`Nodemailer`) + SMS (`Traccar` / webhook / simulated fallback) when configured.

---

## Governance & Safety Compliance

- Sensitive cases never auto-close (`allow_auto_close=False`).
- `sensitive` and `identity_hiding` flags are read solely from `grievance_category_master.csv` (`CategoryMaster`).
- Zero automatic grievance rejection or legal liability determination.
- AI summaries, SLA breach scores, retrieved RAG precedents, and photo assessments are advisory recommendations (`HUMAN_REVIEW` fallback).
- Duplicate detection preserves every individual `ticket_id` and allows officer cluster confirmation.
- Public/shared grievance endpoints and Observability trace responses mask PII (citizen names, emails, phone numbers, and precise complainant locations).

---

## Project Structure

```text
hackfusion-grievance/
├── README.md
├── package.json
├── start.bat / start.ps1 / stop.bat / start.mjs
├── mailer/
│   └── send_email.mjs
├── frontend/
│   └── src/
│       ├── api.js
│       ├── App.jsx
│       └── components/
└── backend/
    ├── .env.example
    ├── requirements.txt
    ├── app/
    │   ├── main.py
    │   ├── graph.py
    │   ├── database.py
    │   ├── seed.py
    │   └── agents/
    └── data/
        ├── department_directory.csv       (20 records: D001-D020)
        ├── grievance_category_master.csv  (30 records: C001-C030)
        └── mock_grievance_history.csv     (800 records: GRV-00001-GRV-00800)
```

---

## Quick Start

### 1. Configure Environment (`backend/.env`)
Copy `backend/.env.example` to `backend/.env` and set keys:
- **Required for live AI & Tracing:** `GEMINI_API_KEY`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL` / `LANGFUSE_HOST`
- **Optional Shared Cloud Database:** `DATABASE_URL` (`postgresql://...` from Supabase / Neon; empty tables auto-seed from the 3 CSVs on startup; leave empty for local SQLite)
- **Optional Public HTTPS CORS & Single-Server SPA:** `CORS_ORIGINS` (comma-separated allowed origins). If `frontend/dist` is built (`npm run build`), FastAPI also serves `/`, `/citizen`, and `/officer` directly on one URL.
- **Optional Live Email (Nodemailer + Python `smtplib` fallback):** `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` (falls back to Python `smtplib` if Node isn't installed; `.invalid` demo emails always stay simulated)
- **Optional Live SMS (Traccar / Android SMS Gateway / Webhook):** `SMS_WEBHOOK_URL`, `SMS_WEBHOOK_TOKEN` (or `SMS_WEBHOOK_USER` / `SMS_WEBHOOK_PASS`), `SMS_WEBHOOK_FORMAT`, `SMS_DEFAULT_COUNTRY_CODE`

### 2. Install & Run
On Windows (opens separate FastAPI & React terminals):
```powershell
npm start
```
Or single-terminal dev runner (Windows / macOS / Linux):
```bash
npm run dev
```
Stop servers on Windows:
```powershell
npm run stop
```
Manual backend + frontend commands:
```bash
python -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000
npm run frontend
```
URLs:
- Frontend UI: `http://localhost:5173/`
- Backend API: `http://127.0.0.1:8000/`
- Swagger Docs: `http://127.0.0.1:8000/docs`

---

## Mock & Agentic REST APIs

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Health status and seeded CSV row counts |
| `GET` | `/api/metadata` | Talukas, photo recommendation hints, `categories`, and `departments` |
| `GET` | `/api/categories` | Read `CategoryMaster` policy flags (`sensitive`, `identity_hiding`, `sla_days`, `auto_resolution_allowed`) |
| `GET` | `/api/departments` | Read `Department` mock directory & webhook IDs |
| `GET` | `/api/grievances/history` | Search/retrieve synthetic historical grievances (`?q=`, `?category_id=`, `?taluka=`) |
| `POST` | `/api/intake/draft` | Run Agent 01 text/voice/image draft extraction (+ optional neural TTS) |
| `POST` | `/api/intake/verify-image` | Advisory Gemini Vision check on uploaded photo evidence |
| `POST` | `/api/intake/tts` | Synthesize Marathi, Hindi, or English audio reply (`edge-tts`) |
| `POST` | `/api/grievances/confirm` | Execute full 6-agent pipeline and persist ticket + audit logs + notifications |
| `GET` | `/api/grievances` | List grievances (masks PII & precise locations on public views; redacts `identity_hiding=True`) |
| `POST` | `/api/grievances/{ticket_id}/officer-action` | Human officer triage/resolution update with `HUMAN_OFFICER` audit record |
| `POST` | `/api/grievances/{ticket_id}/dispute` | Citizen dispute reopen into `DISPUTED_REOPENED` / `HUMAN_REVIEW` |
| `POST` | `/api/incidents/{incident_id}/confirm` | Confirm AI-suggested duplicate incident group while preserving individual ticket IDs |
| `POST` | `/api/predictive/scan` | Run proactive SLA breach & recurring hotspot scan |
| `GET` | `/api/audit-logs` | View `AI_SYSTEM` and `HUMAN_OFFICER` audit trail (PII redacted) |
| `GET` | `/api/observability/traces` | Return sanitized agent spans, Langfuse URLs, audit logs, webhook receipts, and clusters |
| `GET` | `/api/agents` | List the 6 registered agents with execution counts and average latency |
