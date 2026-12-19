"""2.4.3: task "notes" renamed to "details", MCP tasks don't change the sticky color."""
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect, text

from app.auth.session import SESSION_COOKIE, make_token
from app.db import database
from conftest import SERVICE, USER
from main import app

OLD_TASKS = """CREATE TABLE tasks (
    id VARCHAR PRIMARY KEY, user_id VARCHAR NOT NULL, title VARCHAR NOT NULL,
    category VARCHAR, due_date VARCHAR, status VARCHAR, task_order INTEGER,
    last_modified VARCHAR, never_stale BOOLEAN, notes TEXT DEFAULT '',
    added_by VARCHAR, linked_note_ids JSON)"""


def test_rename_migration_keeps_data_and_is_idempotent(tmp_path, monkeypatch):
    eng = create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    with eng.begin() as c:
        c.execute(text("CREATE TABLE users (id VARCHAR PRIMARY KEY, email VARCHAR, name VARCHAR)"))
        c.execute(text("INSERT INTO users (id) VALUES ('u')"))
        c.execute(text(OLD_TASKS))
        c.execute(text("INSERT INTO tasks (id, user_id, title, notes) VALUES ('t1', 'u', 'old', 'keep me')"))
    monkeypatch.setattr(database, "engine", eng)
    for _ in range(2):  # second start is a no-op
        database.init_db()
        cols = {c["name"] for c in inspect(eng).get_columns("tasks")}
        assert "details" in cols and "notes" not in cols
        with eng.connect() as c:
            assert c.execute(text("SELECT details FROM tasks WHERE id = 't1'")).scalar() == "keep me"


def test_old_notes_field_rejected(anon):
    r = anon.post(f"/api/tasks?user_id={USER}", headers=SERVICE, json={"title": "x", "notes": "old"})
    assert r.status_code == 422
    t = anon.post(f"/api/tasks?user_id={USER}", headers=SERVICE, json={"title": "x", "details": "new"}).json()
    assert t["details"] == "new" and "notes" not in t
    assert anon.patch(f"/api/tasks/{t['id']}?user_id={USER}", headers=SERVICE, json={"notes": "a"}).status_code == 422


def test_mcp_task_uses_sticky_color_but_never_changes_it(anon):
    page = TestClient(app)
    page.cookies.set(SESSION_COOKIE, make_token(USER, 3600))
    page.post("/api/tasks", json={"title": "mine", "category": "yellow"})
    q = f"?user_id={USER}"
    green = anon.post(f"/api/tasks{q}", headers=SERVICE, json={"title": "AITask - x", "category": "green"}).json()
    assert green["category"] == "green"
    assert anon.get(f"/api/tasks/last-color{q}", headers=SERVICE).json()["color"] == "yellow"
    plain = anon.post(f"/api/tasks{q}", headers=SERVICE, json={"title": "no color"}).json()
    assert plain["category"] == "yellow"


# 2.4.3 F1 (inbox/filed) and its README line were replaced by _internal/filed in 2.4.4 (see test_v244.py).


def test_inbox_listing_is_direct_children_only(browser):
    roots = browser.get("/api/pad?root_only=true&type=folder").json()
    inbox = next(r for r in roots if r["name"] == "inbox")
    sub = browser.post("/api/pad", json={"type": "folder", "name": "sub243", "parent_id": inbox["id"]}).json()
    browser.post("/api/pad", json={"type": "note", "name": "in inbox", "parent_id": inbox["id"], "content": "a"})
    browser.post("/api/pad", json={"type": "note", "name": "deeper", "parent_id": sub["id"], "content": "b"})
    names = [n["name"] for n in browser.get(f"/api/pad?parent_id={inbox['id']}&type=note").json()]
    assert "in inbox" in names and "deeper" not in names
    browser.delete(f"/api/pad/{sub['id']}")


def test_readme_mentions_filing():
    from app.services.pad_service import README_CONTENT
    assert "/taskpad_file" in README_CONTENT
    assert "notes" not in README_CONTENT.split("Tasks:")[1].split("\n")[0].replace("Not notes", "")
