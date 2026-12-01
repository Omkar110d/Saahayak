# HackFusion Grievance System

Civic grievance intake, routing, and tracking backend powered by Gemini and Langfuse observability.

## Project Structure

```text
hackfusion-grievance/
├── README.md
└── backend/
    ├── .env.example
    ├── app/
    │   ├── __init__.py
    │   └── agents/
    │       └── __init__.py
    └── data/
        ├── department_directory.csv
        ├── grievance_category_master.csv
        └── mock_grievance_history.csv
```

## Setup Instructions

1. **Navigate to the backend directory:**
   ```bash
   cd backend
   ```

2. **Create and activate a Python virtual environment:**
   ```bash
   python -m venv .venv
   # Windows (PowerShell):
   .venv\Scripts\Activate.ps1
   # macOS / Linux:
   source .venv/bin/activate
   ```

3. **Configure environment variables:**
   Copy `.env.example` to `.env` and fill in your API keys:
   ```bash
   cp .env.example .env
   ```
   Required variables:
   - `GEMINI_API_KEY`
   - `LANGFUSE_PUBLIC_KEY`
   - `LANGFUSE_SECRET_KEY`
   - `LANGFUSE_HOST` (defaults to `https://cloud.langfuse.com`)

4. **Data Files:**
   Seed/reference datasets are located in `backend/data/`:
   - `department_directory.csv` — Synthetic department directory & routing targets (`D001`–`D020`)
   - `grievance_category_master.csv` — Category/subcategory master with SLAs, sensitivity, and policy notes (`C001`–`C030`)
   - `mock_grievance_history.csv` — Sample historical grievances (`GRV-00001`–`GRV-00800`)
