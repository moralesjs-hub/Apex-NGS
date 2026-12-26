import os

# Set before anything imports src.db.session, so tests can never reach a real database.
os.environ["DATABASE_URL"] = "sqlite://"
os.environ["GEMINI_API_KEY"] = ""
