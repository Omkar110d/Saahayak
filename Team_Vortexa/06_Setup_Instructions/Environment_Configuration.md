# Environment Configuration Guide (`Saahayak` — Team_Vortexa)

> **Security Note:** Real API keys, passwords, and `.env` files are intentionally excluded from version control and from this submission repository. Copy `01_Source_Code/Backend/.env.example` to `.env` locally and populate your own credentials.

---

## 1. Environment Variables Reference (`backend/.env`)

| Variable | Required? | Purpose | Offline / Fallback Behavior When Unset |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | Optional (Recommended for live AI) | Primary Gemini multimodal key for Marathi/Hindi/English conversational intake extraction, follow-up Q&A, and text drafting | Falls back deterministically to keyword/dataset rules + `paraphrase-multilingual-MiniLM-L12-v2` semantic routing |
| `GEMINI_VISION_API_KEY` | Optional | Dedicated 2nd Gemini key for uploaded grievance & after-repair photo forensics + automatic key failover | Falls back to local PIL EXIF, resolution grid, perceptual `dHash`, and noise/ELA pixel forensics (`UNCERTAIN_NEEDS_REVIEW` -> Human Review) |
| `GEMINI_API_KEYS` | Optional | Comma-separated pool of backup Gemini keys rotated on quota/rate-limit errors | Uses single primary key or local deterministic fallback |
| `GROQ_API_KEY` | Optional | Ultra-fast Groq API key for speech-to-text audio transcription and rapid structured intake normalization | Falls back to Gemini audio multimodal intake or local rule extraction |
| `GROQ_STT_MODEL` | Optional (Default: `whisper-large-v3-turbo`) | Groq Whisper model used for voice complaint transcription (`.webm`, `.wav`, `.mp3`, etc.) | Uses `whisper-large-v3-turbo` if unset when `GROQ_API_KEY` is provided |
| `GROQ_CHAT_MODEL` | Optional (Default: `openai/gpt-oss-20b`) | Groq LLM model used for fast structured JSON field extraction after STT | Uses `openai/gpt-oss-20b` if unset when `GROQ_API_KEY` is provided |
| `LANGFUSE_PUBLIC_KEY` | Optional | Langfuse project public key for agent-to-agent Chain-of-Thought tracing | Runs offline cleanly; all spans still persist locally in SQLite/Postgres `agent_traces` |
| `LANGFUSE_SECRET_KEY` | Optional | Langfuse project secret key | Same local trace fallback |
| `LANGFUSE_BASE_URL` / `LANGFUSE_HOST` | Optional (Default: `https://cloud.langfuse.com`) | Langfuse cloud or self-hosted endpoint URL | Defaults to `https://cloud.langfuse.com` |
| `DATABASE_URL` | Optional | PostgreSQL connection URL (`postgresql://...` or Neon/Supabase pooler URI); tables auto-initialize & auto-seed on startup | Defaults to local SQLite (`backend/grievances.db`) |
| `CORS_ORIGINS` | Optional | Comma-separated HTTPS frontend origins allowed for CORS (e.g., `https://saahayak.vercel.app`) | Local Vite proxy (`http://localhost:5173` -> `http://127.0.0.1:8000`) & local origins work out of the box |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Optional | Live SMTP credentials for real citizen confirmation, SLA change, and password-reset emails via `mailer/send_email.mjs` (or Python `smtplib` fallback) | Uses Nodemailer `jsonTransport` simulation; mock `.invalid` department addresses are always simulated |
| `WEBHOOK_TARGET_URL` | Optional | External n8n / Zapier HTTP endpoint receiving department assignment & escalation payloads | Recorded as simulated `WebhookReceipt` entries in SQLite/PostgreSQL |
| `SMS_WEBHOOK_URL`, `SMS_WEBHOOK_TOKEN`, `SMS_WEBHOOK_USER`, `SMS_WEBHOOK_PASS`, `SMS_WEBHOOK_FORMAT`, `SMS_DEFAULT_COUNTRY_CODE` | Optional | Live Android SMS Gateway / Traccar / webhook SMS notifications (default format `auto`, country code `+91`) | Simulated in DB (`simulated: true`) and inspectable in officer drawer & `webhook_receipts` |

---

## 2. Features Requiring External Credentials & Graceful Fallbacks

The core system, 6-agent pipeline, FAISS RAG search (`paraphrase-multilingual-MiniLM-L12-v2`), Policy Gate, all 7 HackFusion extensions, SQLite/Postgres storage, and full React Citizen/Officer UIs work **100% locally with zero external API keys**. External credentials unlock live cloud enhancements:

1. **Live Generative AI Voice/Vision Understanding (`GEMINI_API_KEY` / `GEMINI_VISION_API_KEY` / `GROQ_API_KEY`)**:
   - Required for live Whisper voice transcription (`whisper-large-v3-turbo`), complex unstructured multilingual extraction (Marathi/Hindi/English), and Gemini Vision semantic inspection of site photos.
   - Without keys: intake still runs deterministically using word-boundary keywords + multilingual embeddings + pixel/EXIF/perceptual-hash forensics, flagging uncertain cases for Human Review.
2. **Real Outbound Email (`SMTP_*`) & Live SMS (`SMS_WEBHOOK_*`)**:
   - Required only when sending actual emails to real Gmail/SMTP recipients or real SMS messages via Traccar/Android SMS Gateway.
   - Password reset also provides an offline demo fallback only where SMTP is unconfigured; real production email delivery requires SMTP credentials.
   - Department demo addresses in `department_directory.csv` use `.invalid` RFC-reserved domains and remain safely simulated at all times.
3. **Cloud Observability (`LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY`)**:
   - Required to push OpenTelemetry/Langfuse spans to Langfuse Cloud (`cloud.langfuse.com`). Without keys, spans are still saved locally in `agent_traces` and viewable via `/api/observability/traces`.
4. **Shared Cloud PostgreSQL (`DATABASE_URL`)**:
   - Optional for Neon / Supabase multi-user persistence. Without `DATABASE_URL`, SQLite (`grievances.db`) runs zero-config locally.
5. **External Webhooks (`WEBHOOK_TARGET_URL`)**:
   - Optional external integration; receipts are stored locally when unset.

---

## 3. Sample `.env` Template

```env
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_VISION_API_KEY=
GEMINI_API_KEYS=
GROQ_API_KEY=
GROQ_STT_MODEL=whisper-large-v3-turbo
GROQ_CHAT_MODEL=openai/gpt-oss-20b
LANGFUSE_PUBLIC_KEY=your_langfuse_public_key_here
LANGFUSE_SECRET_KEY=your_langfuse_secret_key_here
LANGFUSE_BASE_URL=https://cloud.langfuse.com
LANGFUSE_HOST=https://cloud.langfuse.com
DATABASE_URL=
CORS_ORIGINS=
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASS=
SMTP_FROM=
WEBHOOK_TARGET_URL=
SMS_WEBHOOK_URL=
SMS_WEBHOOK_TOKEN=
SMS_WEBHOOK_USER=
SMS_WEBHOOK_PASS=
SMS_WEBHOOK_FORMAT=auto
SMS_DEFAULT_COUNTRY_CODE=+91
```
