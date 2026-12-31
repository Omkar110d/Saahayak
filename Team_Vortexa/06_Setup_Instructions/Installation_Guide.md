# Installation & Launch Guide (`Saahayak` — Team_Vortexa)

This guide explains how to set up and run **Saahayak** both from the root development workspace and from the organized `Team_Vortexa/01_Source_Code/` submission tree.

---

## Prerequisites

- **Python**: `3.10+` (verified on Python 3.14)
- **Node.js & npm**: Node `18+` / `npm 9+` (verified on Node `v25.6.1`)
- **Browser**: Modern Chromium / Edge / Firefox browser (Web Speech / MediaRecorder microphone capture supported over `localhost` or HTTPS)

---

## Option A — Run from `Team_Vortexa/01_Source_Code/` (Evaluation Layout)

### 1. Create & Activate Python Virtual Environment
```bash
cd Team_Vortexa/01_Source_Code/Backend
python -m venv .venv
```
- **Windows (PowerShell):**
  ```powershell
  .\.venv\Scripts\Activate.ps1
  ```
- **macOS / Linux:**
  ```bash
  source .venv/bin/activate
  ```

### 2. Install Backend Dependencies
```bash
pip install -r requirements.txt
```

### 3. Configure Environment Variables
```bash
cp .env.example .env
```
Edit `.env` if you want live Gemini/Groq/Langfuse/SMTP/Postgres credentials, or leave optional fields blank for zero-config SQLite + offline deterministic execution. See `06_Setup_Instructions/Environment_Configuration.md`.

### 4. Seed Synthetic Datasets & FAISS Vector Index (Automatic on Startup, Optional Manual Run)
```bash
python -m app.seed
```
This initializes the database (`grievances.db` or `DATABASE_URL`) from `data/` (20 departments, 30 categories, 800 synthetic historical grievances, policy packs `V1–V4` + `invalid_V3`, and demo officer accounts) and builds the multilingual FAISS index (`data/history.index`).

### 5. Install Node Dependencies (Mailer + Frontend)
In `01_Source_Code/Other_Files/` (for `mailer/send_email.mjs`):
```bash
cd ../Other_Files
npm install
```
In `01_Source_Code/Frontend/`:
```bash
cd ../Frontend
npm install
```

### 6. Start Backend & Frontend Servers
**Terminal 1 — FastAPI Backend (`http://127.0.0.1:8000`):**
```bash
cd Team_Vortexa/01_Source_Code/Backend
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

**Terminal 2 — React + Vite Frontend (`http://localhost:5173`):**
```bash
cd Team_Vortexa/01_Source_Code/Frontend
npm run dev
```

*(Optional Single-Server Mode: Run `npm run build` in `Frontend/` so FastAPI serves the production SPA directly on `http://127.0.0.1:8000/`.)*

---

## Option B — Quick Start from Repository Root

If running from the repository root (which contains `package.json`, `start.mjs`, `start.bat`, `start.ps1`):
```bash
npm install
npm --prefix frontend install
npm run dev
```
- **Windows multi-window launcher**: `npm start` (runs `start.bat`) or `npm run start:ps` (`start.ps1`)
- **Stop Windows servers**: `npm run stop` (`stop.bat`)

---

## Service URLs

| Service | URL |
| --- | --- |
| Citizen & Officer Web UI | `http://localhost:5173/` |
| FastAPI REST API | `http://127.0.0.1:8000/` |
| Interactive Swagger API Docs | `http://127.0.0.1:8000/docs` |
| Backend Health Endpoint | `http://127.0.0.1:8000/api/health` |

---

## Running Automated Verification Suites

All test suites isolate themselves using temporary SQLite databases (`DATABASE_URL`) and deterministic offline fixtures so live user data is never modified:

```bash
cd Team_Vortexa/01_Source_Code/Backend
python test_policy_gate_safeguards.py
python test_audit_actor_compliance.py
python test_predictive_intelligence.py
python test_extensions.py
```

---

## Demo Logins

- **Citizen Portal**: Sign up any citizen account on `/citizen`, or switch between Citizen Sign In / Sign Up.
- **Officer & Department Portals**: Open `/officer` and use the built-in **Demo Department & Main Officer Quick Login** selector (covers all departments `D001–D028` and the District Coordinator account — configured for synthetic demo evaluation; see `backend/app/main.py` for provisioned demo accounts).
