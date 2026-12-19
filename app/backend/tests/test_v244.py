"""2.4.4: 90-day cleanup timer, done_at sort, work/buy colors, _internal/filed."""
import uuid
from datetime import datetime, timedelta, timezone

from app.db.database import SessionLocal
from app.db.models import Pad, Task
from app.services import pad_service
from conftest import USER


def _aged(browser, title, days, **updates):
    t = browser.post("/api/tasks", json={"title": title}).json()
    if updates:
        browser.patch(f"/api/tasks/{t['id']}", json=updates)
    db = SessionLocal()
    row = db.get(Task, t["id"])
    row.last_modified = (datetime.now(timezone.utc) - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    db.commit()
    db.close()
    return t["id"]


def _all(browser):
    lists = browser.get("/api/tasks").json()
    return {t["id"]: (status, t) for status, ts in lists.items() for t in ts}


def test_timer_deletes_at_90_not_89_and_no_auto_expire(browser):
    a89 = _aged(browser, "t89", 89)
    a90 = _aged(browser, "t90", 90)
    b90 = _aged(browser, "b90", 95, status="backlog")
    a20 = _aged(browser, "t20", 20)
    never = _aged(browser, "never", 200, never_stale=True)
    done = _aged(browser, "done", 200, status="done")
    expired = _aged(browser, "exp", 200, status="expired")
    tasks = _all(browser)
    assert a90 not in tasks and b90 not in tasks
    assert tasks[a89][0] == "active" and tasks[a89][1]["days_stale"] == 89
    assert tasks[a20][0] == "active"  # A4: no 8-day expire any more
    assert tasks[never][0] == "active" and tasks[done][0] == "done" and tasks[expired][0] == "expired"
    assert browser.get(f"/api/tasks/{a90}").status_code == 404


def test_done_at_set_cleared_and_sorted(browser):
    first = browser.post("/api/tasks", json={"title": "d1"}).json()["id"]
    second = browser.post("/api/tasks", json={"title": "d2"}).json()["id"]
    old = _aged(browser, "d-old", 3, status="done")  # done before done_at: falls back to last_modified
    db = SessionLocal()
    db.get(Task, old).done_at = None
    db.commit()
    db.close()
    browser.patch(f"/api/tasks/{first}", json={"status": "done"})
    import time
    time.sleep(1.1)
    t2 = browser.patch(f"/api/tasks/{second}", json={"status": "done"}).json()
    assert t2["done_at"]
    # Editing a done task doesn't move its done time.
    assert browser.patch(f"/api/tasks/{second}", json={"title": "d2!"}).json()["done_at"] == t2["done_at"]
    order = [t["id"] for t in browser.get("/api/tasks").json()["done"]]
    assert order.index(second) < order.index(first) < order.index(old)
    back = browser.patch(f"/api/tasks/{second}", json={"status": "active"}).json()
    assert back["done_at"] == ""


def test_work_and_buy_colors(browser, anon):
    from conftest import SERVICE
    w = browser.post("/api/tasks", json={"title": "w", "category": "work"}).json()
    assert w["category"] == "work"
    assert browser.get("/api/tasks/last-color").json()["color"] == "work"
    b = anon.post(f"/api/tasks?user_id={USER}", headers=SERVICE, json={"title": "b", "category": "buy"}).json()
    assert b["category"] == "buy"
    assert browser.patch(f"/api/tasks/{w['id']}", json={"category": "buy"}).json()["category"] == "buy"
    assert browser.post("/api/tasks", json={"title": "x", "category": "pink"}).json()["category"] == "work"


def _roots(browser):
    return {r["name"]: r for r in browser.get("/api/pad?root_only=true&type=folder").json()}


def _kids(browser, parent_id, type=None):
    q = f"&type={type}" if type else ""
    return browser.get(f"/api/pad?parent_id={parent_id}{q}").json()


def test_internal_filed_created_once_and_protected(browser):
    roots = _roots(browser)
    internal = roots["_internal"]
    filed = [k for k in _kids(browser, internal["id"]) if k["name"] == "filed"]
    assert len(filed) == 1
    browser.get("/api/pad/tree")
    assert len([k for k in _kids(browser, internal["id"]) if k["name"] == "filed"]) == 1
    other = browser.post("/api/pad", json={"type": "folder", "name": "Elsewhere244"}).json()
    for pad in (internal, filed[0]):
        assert browser.delete(f"/api/pad/{pad['id']}").status_code == 400
        assert browser.patch(f"/api/pad/{pad['id']}", json={"name": "zz"}).status_code == 400
        assert browser.post(f"/api/pad/{pad['id']}/move", json={"parent_id": other["id"]}).status_code == 400
    # No inbox/filed any more.
    assert not [k for k in _kids(browser, roots["inbox"]["id"], "folder") if k["name"] == "filed"]


def _add(db, parent, type, name, content=""):
    p = Pad(id=str(uuid.uuid4()), user_id=parent.user_id, parent_id=parent.id, type=type, name=name,
            depth=parent.depth + 1, content=content, metadata_json={}, last_modified="2026-12-01T00:00:00.000Z")
    db.add(p)
    db.flush()
    return p


def test_old_inbox_filed_moves_and_is_idempotent(browser):
    roots = _roots(browser)
    db = SessionLocal()
    inbox = db.get(Pad, roots["inbox"]["id"])
    old = _add(db, inbox, "folder", "filed")
    _add(db, old, "note", "Filing log", "- 12/01 old line")
    _add(db, old, "note", "20261201 9:00 AM", "orig")
    sub = _add(db, old, "folder", "sub")
    _add(db, sub, "note", "deep", "d")
    db.commit()
    for _ in range(2):
        pad_service.ensure_system_folders(db, USER)
    internal = db.query(Pad).filter(Pad.id == roots["_internal"]["id"]).one()
    filed = db.query(Pad).filter(Pad.parent_id == internal.id, Pad.name == "filed", Pad.deleted_at.is_(None)).one()
    names = {p.name: p for p in db.query(Pad).filter(Pad.parent_id == filed.id, Pad.deleted_at.is_(None))}
    assert {"Filing log", "20261201 9:00 AM", "sub"} <= set(names)
    assert names["Filing log"].depth == 3 and names["sub"].depth == 3
    deep = db.query(Pad).filter(Pad.parent_id == names["sub"].id).one()
    assert deep.depth == 4
    assert db.get(Pad, old.id).deleted_at is not None
    # An old filer recreates inbox/filed with a second Filing log: its lines are appended.
    old2 = _add(db, inbox, "folder", "filed")
    _add(db, old2, "note", "Filing log", "- 12/19 late line")
    db.commit()
    pad_service.ensure_system_folders(db, USER)
    logs = db.query(Pad).filter(Pad.parent_id == filed.id, Pad.name == "Filing log", Pad.deleted_at.is_(None)).all()
    assert len(logs) == 1 and "old line" in logs[0].content and "late line" in logs[0].content
    db.close()


def test_readme_points_to_internal_filed():
    assert "_internal/filed" in pad_service.README_CONTENT
    assert "inbox/filed" not in pad_service.README_CONTENT
