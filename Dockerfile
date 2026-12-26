FROM node:22-slim AS web

WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM python:3.11-slim

WORKDIR /app

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    curl \
    libpq-dev \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt requirements-local.txt ./
RUN pip install --no-cache-dir -r requirements-local.txt

COPY . .
COPY --from=web /web/dist ./web/dist

EXPOSE 8000 8501

# Without the access log, which would keep every visitor's address. The app reads proxy headers itself (TRUSTED_PROXIES).
CMD ["sh", "-c", "uvicorn src.api.main:app --host 0.0.0.0 --port 8000 --no-access-log --no-proxy-headers & streamlit run app.py --server.port 8501 --server.address 0.0.0.0"]