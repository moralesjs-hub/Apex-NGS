# Apex-NGS

NFL Next Gen Stats (NGS) Scouting & Efficiency Intelligence Engine. Analyzes tracking metrics, computes custom efficiency scores, and generates automated scouting dossiers powered by Gemini fallback inference.

## Tech Stack
- **Language:** Python 3.11
- **Database:** PostgreSQL 16 with `pgvector`
- **Containerization:** Docker & Docker Compose
- **Core Libraries:** SQLAlchemy, Pandas
- **Web app:** React, TypeScript, Vite (in `web/`)

## Getting Started

### Prerequisites
- Docker & Docker Compose
- Python 3.11 (only for [running without the app container](#local-development))
- A [Gemini API key](https://aistudio.google.com/apikey) (optional: needed for AI-written dossiers and semantic search)

### 1. Environment Setup
Copy the example environment file and fill in your keys:
```bash
cp .env.example .env
```

`DATABASE_URL` is required: the API, ingestion, and seeding scripts stop with an error if it is not set. Never commit real credentials; `.env` is git-ignored.

### 2. Run Database & Services
```bash
docker compose up -d --build --wait
```
This starts PostgreSQL with `pgvector` on `localhost:5433`, the web app and API on port 8000, and the older Streamlit dashboard on port 8501. The app container always uses this bundled database, whatever `DATABASE_URL` is set to in `.env`.

### 3. Load Data
Create the tables and download the Next Gen Stats (needs internet access):
```bash
docker compose exec apex-ngs python -m src.ingestion.ngs_loader
```

Pass specific seasons to refresh only those, for example `python -m src.ingestion.ngs_loader 2026`. The default is 2024, 2025 and 2026.

Then, if you set `GEMINI_API_KEY`, build the semantic search index for the latest loaded season:
```bash
docker compose exec apex-ngs python seed_index.py
```

### 4. Open the App
- Web app: http://localhost:8000
- Older Streamlit dashboard: http://localhost:8501
- API docs: http://localhost:8000/docs

Stop everything with `docker compose down`. Add `-v` to also delete the loaded data.

## Local Development

To run the app outside Docker, start only the database. If the app container is running, stop it first with `docker compose stop apex-ngs` to free ports 8000 and 8501.

```bash
docker compose up -d --wait db

python3.11 -m venv .venv         # Windows: py -3.11 -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt

python -m src.ingestion.ngs_loader
python seed_index.py             # needs GEMINI_API_KEY
```

Run the API and the dashboard in separate terminals, with the virtual environment active in both:
```bash
uvicorn src.api.main:app --port 8000
```
```bash
streamlit run app.py
```

The web app needs Node 22 or newer. For development, with the API running, start it with hot reload on http://localhost:5173:
```bash
cd web
npm install
npm run dev
```

To have the API serve it on port 8000 instead, as Docker does, run `npm run build` and restart the API. `npm test` runs its tests.

In VS Code, the "Launch Apex-NGS (Full Stack)" configuration starts all three.
