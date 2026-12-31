# Saahayak — Agentic AI Civic Grievance Redressal System (`Team_Vortexa`)

> **HackFusion 4.0 Submission Repository (`Team_Vortexa/`)**
> Built with FastAPI, SQLAlchemy (SQLite / PostgreSQL Neon), FAISS (`paraphrase-multilingual-MiniLM-L12-v2`), Google Gemini & Groq Whisper/LLM pipelines, `edge-tts`, Langfuse observability, Nodemailer, Traccar SMS Gateway, and React + Vite + Tailwind CSS.

> **Synthetic Data Notice:** Seed records (`department_directory.csv`, `grievance_category_master.csv`, `mock_grievance_history.csv`, `extended_category_precedents.csv`, `policy_packs/`) use synthetic demonstration datasets and RFC-reserved `.invalid` department emails. No real government systems are contacted.

---

## Repository Structure (`Team_Vortexa/`)

```text
Team_Vortexa/
├── 01_Source_Code/
│   ├── Frontend/                   # React 18 + Vite + Tailwind CSS UI
│   ├── Backend/                    # FastAPI app, 6-agent pipeline, policy packs, tests
│   ├── Database/                   # SQLAlchemy models, DDL schema.sql, seeder, CSV datasets
│   └── Other_Files/                # Nodemailer mailer, unified launchers, root configs
├── 02_Documentation/
│   ├── README.md                   # Complete architecture & Extensions 01-07 walkthrough
│   ├── Project_Overview.pdf        # Executive & technical architecture report
│   └── Architecture_Diagram.png    # High-resolution system & pipeline diagram
├── 03_Demo/
│   └── Screenshots/                # 11 live UI screenshots (Citizen & Officer flows)
├── 04_Test_Cases/
│   ├── Test_Cases.pdf              # Verified QA report (all 4 suites passing, Exit 0)
│   └── Sample_Test_Data/           # Sample JSON payloads, CSV excerpts & test summary
├── 05_Presentation/
│   └── Project_Presentation.pptx   # 10-slide hackathon pitch & technical deck
└── 06_Setup_Instructions/
    ├── Installation_Guide.md       # Complete installation & run instructions
    ├── Requirements.txt            # Python & Node dependency manifest
    └── Environment_Configuration.md# .env variables, external credentials & offline fallbacks
```

---

## Quick Links for Evaluators

- **Full Technical Documentation:** [`Team_Vortexa/02_Documentation/README.md`](Team_Vortexa/02_Documentation/README.md) & [`Project_Overview.pdf`](Team_Vortexa/02_Documentation/Project_Overview.pdf)
- **System Architecture Diagram:** [`Architecture_Diagram.png`](Team_Vortexa/02_Documentation/Architecture_Diagram.png)
- **All 7 HackFusion Extensions & Verified Tests:** [`Test_Cases.pdf`](Team_Vortexa/04_Test_Cases/Test_Cases.pdf) & [`Sample_Test_Data/`](Team_Vortexa/04_Test_Cases/Sample_Test_Data)
- **Live Screenshots & Pitch Deck:** [`Screenshots/`](Team_Vortexa/03_Demo/Screenshots) & [`Project_Presentation.pptx`](Team_Vortexa/05_Presentation/Project_Presentation.pptx)
- **Setup & Environment Credentials:** [`Installation_Guide.md`](Team_Vortexa/06_Setup_Instructions/Installation_Guide.md) & [`Environment_Configuration.md`](Team_Vortexa/06_Setup_Instructions/Environment_Configuration.md)

---

## Quick Run (From Clean Clone)

1. **Backend (`Team_Vortexa/01_Source_Code/Backend/`):**
   ```bash
   cd Team_Vortexa/01_Source_Code/Backend
   python -m venv .venv
   # Activate venv, then:
   pip install -r requirements.txt
   cp .env.example .env   # Optional: runs 100% locally with zero API keys too
   python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
   ```
2. **Frontend (`Team_Vortexa/01_Source_Code/Frontend/`):**
   ```bash
   cd Team_Vortexa/01_Source_Code/Frontend
   npm install
   npm run dev
   ```
3. **Run All 4 Verification Suites (`Team_Vortexa/01_Source_Code/Backend/`):**
   ```bash
   python test_policy_gate_safeguards.py
   python test_audit_actor_compliance.py
   python test_predictive_intelligence.py
   python test_extensions.py
   ```
