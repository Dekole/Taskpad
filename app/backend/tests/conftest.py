"""Backend tests run on a throwaway SQLite file, no Docker or Postgres needed.

Run from app/backend:  python -m pytest -q
"""
import os
import sys
import tempfile

import pytest

_DB = os.path.join(tempfile.mkdtemp(), "test.db")
os.environ["DATABASE_URL"] = f"sqlite:///{_DB}"
os.environ["SESSION_SECRET"] = "x" * 40
os.environ["TASKPAD_SERVICE_TOKEN"] = "service-token-for-tests"
os.environ["FRONTEND_URL"] = "http://localhost:3000"
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from fastapi.testclient import TestClient  # noqa: E402

from app.auth.session import SESSION_COOKIE, make_token  # noqa: E402
from app.db.database import SessionLocal  # noqa: E402
from app.db.models import User  # noqa: E402
from main import app  # noqa: E402

USER = "user-1"
OTHER = "user-2"
SERVICE = {"X-Service-Token": "service-token-for-tests"}


@pytest.fixture(scope="session", autouse=True)
def _users():
    with TestClient(app):  # runs startup -> init_db
        pass
    db = SessionLocal()
    for uid in (USER, OTHER):
        if not db.get(User, uid):
            db.add(User(id=uid, email=f"{uid}@example.com", name=uid))
    db.commit()
    db.close()


@pytest.fixture
def anon():
    return TestClient(app)


@pytest.fixture
def browser():
    """A logged-in browser for USER."""
    client = TestClient(app)
    client.cookies.set(SESSION_COOKIE, make_token(USER, 3600))
    return client


@pytest.fixture
def folder(browser):
    import uuid
    return browser.post("/api/pad", json={"type": "folder", "name": f"f-{uuid.uuid4()}"}).json()
