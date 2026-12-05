FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app/backend \
    HF_HOME=/root/.cache/huggingface

WORKDIR /app

# System packages: Node.js + npm (for Nodemailer email worker), OpenMP (for faiss-cpu), curl (for healthcheck)
RUN apt-get update && apt-get install -y --no-install-recommends \
    nodejs \
    npm \
    libgomp1 \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Install Node.js Nodemailer dependency at /app/node_modules
COPY package.json package-lock.json* ./
RUN npm install --omit=dev

# Install CPU-only PyTorch first to keep image compact, then Python backend dependencies
COPY backend/requirements.txt ./backend/requirements.txt
RUN pip install --no-cache-dir --extra-index-url https://download.pytorch.org/whl/cpu torch \
    && pip install --no-cache-dir -r backend/requirements.txt

# Copy backend code, CSV datasets / FAISS index, and Nodemailer worker
COPY backend ./backend
COPY mailer ./mailer

RUN mkdir -p /app/backend/storage

EXPOSE 8000

HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=5 \
    CMD curl -fsS http://127.0.0.1:8000/api/health || exit 1

CMD ["python", "/app/backend/docker_entrypoint.py"]
