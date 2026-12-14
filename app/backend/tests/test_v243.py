"""2.4.3: task "notes" renamed to "details", MCP tasks don't change the sticky color, inbox/filed."""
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


def _filed(browser):
    roots = browser.get("/api/pad?root_only=true&type=folder").json()
    inbox = next(r for r in roots if r["name"] == "inbox")
    kids = browser.get(f"/api/pad?parent_id={inbox['id']}&type=folder").json()
    assert [k["name"] for k in kids].count("filed") == 1
    return inbox, next(k for k in kids if k["name"] == "filed")


def test_inbox_filed_created_once_and_protected(browser):
    inbox, filed = _filed(browser)
    browser.get("/api/pad/tree")  # also ensures; still one
    inbox, filed = _filed(browser)
    other = browser.post("/api/pad", json={"type": "folder", "name": "Elsewhere243"}).json()
    assert browser.delete(f"/api/pad/{filed['id']}").status_code == 400
    assert browser.patch(f"/api/pad/{filed['id']}", json={"name": "done"}).status_code == 400
    assert browser.post(f"/api/pad/{filed['id']}/move", json={"parent_id": other["id"]}).status_code == 400
    # A folder named "filed" anywhere else is a normal folder.
    sub = browser.post("/api/pad", json={"type": "folder", "name": "filed", "parent_id": other["id"]}).json()
    assert browser.delete(f"/api/pad/{sub['id']}").status_code == 200
    # Notes inside it can be added and moved back to inbox (undo).
    n = browser.post("/api/pad", json={"type": "note", "name": "20261213 9:00 AM", "parent_id": filed["id"],
                                       "content": "x"}).json()
    assert browser.post(f"/api/pad/{n['id']}/move", json={"parent_id": inbox["id"]}).status_code == 200


def test_inbox_listing_is_direct_children_only(browser):
    inbox, filed = _filed(browser)
    browser.post("/api/pad", json={"type": "note", "name": "in inbox", "parent_id": inbox["id"], "content": "a"})
    browser.post("/api/pad", json={"type": "note", "name": "already filed", "parent_id": filed["id"], "content": "b"})
    names = [n["name"] for n in browser.get(f"/api/pad?parent_id={inbox['id']}&type=note").json()]
    assert "in inbox" in names and "already filed" not in names


def test_readme_mentions_filing():
    from app.services.pad_service import README_CONTENT
    assert "inbox/filed" in README_CONTENT and "/taskpad_file" in README_CONTENT
    assert "notes" not in README_CONTENT.split("Tasks:")[1].split("\n")[0].replace("Not notes", "")
