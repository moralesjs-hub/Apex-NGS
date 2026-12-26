# Apex-NGS

NFL Next Gen Stats (NGS) Scouting & Efficiency Intelligence Engine. Analyzes tracking metrics, computes custom efficiency scores, and generates automated scouting dossiers powered by Gemini fallback inference.

## Tech Stack
- **Language:** Python 3.11
- **Database:** PostgreSQL 16 with `pgvector`
- **Containerization:** Docker & Docker Compose
- **Core Libraries:** SQLAlchemy, Pandas

## Getting Started

### Prerequisites
- Docker & Docker Compose
- Python 3.11+

### 1. Environment Setup
Copy the example environment file and fill in your keys:
```bash
cp .env.example .env
```

### 2. Run Database & Services
```bash
docker compose up -d
```

### 3. Load Seasons & Seed Data
```bash
python -m src.ingestion.ngs_loader            # 2024, 2025 and 2026
python -m src.ingestion.ngs_loader 2026       # or refresh specific seasons
python seed_index.py                          # indexes the latest loaded season
```

### 4. Run Application
```bash
python app.py
```
