"""2.4.1: nested folders, folder delete, outline, fixed folders, task API, sticky color."""
from conftest import OTHER, SERVICE, USER
from fastapi.testclient import TestClient

from app.auth.session import SESSION_COOKIE, make_token
from main import app


def mk(client, type, name, parent=None, content=""):
    r = client.post("/api/pad", json={"type": type, "name": name, "parent_id": parent, "content": content})
    assert r.status_code == 200, r.text
    return r.json()


def test_nesting_and_depth_cap(browser):
    a = mk(browser, "folder", "A")
    b = mk(browser, "folder", "B", a["id"])
    c = mk(browser, "folder", "C", b["id"])
    d = mk(browser, "folder", "D", c["id"])
    n = mk(browser, "note", "deep note", d["id"])
    assert [x["depth"] for x in (a, b, c, d, n)] == [1, 2, 3, 4, 5]
    r = browser.post("/api/pad", json={"type": "note", "name": "too deep", "parent_id": n["id"]})
    assert r.status_code == 400  # notes can't hold entries
    e = mk(browser, "folder", "E", d["id"])
    r = browser.post("/api/pad", json={"type": "note", "name": "level 6", "parent_id": e["id"]})
    assert r.status_code == 400


def test_folder_names_no_slash(browser):
    r = browser.post("/api/pad", json={"type": "folder", "name": "a/b"})
    assert r.status_code == 400
    f = mk(browser, "folder", "ok")
    assert browser.patch(f"/api/pad/{f['id']}", json={"name": "x/y"}).status_code == 400


def test_move_fixes_depth_and_blocks_cycles(browser):
    top = mk(browser, "folder", "Top")
    sub = mk(browser, "folder", "Sub", top["id"])
    note = mk(browser, "note", "n", sub["id"])
    other = mk(browser, "folder", "Other")
    r = browser.post(f"/api/pad/{top['id']}/move", json={"parent_id": other["id"]})
    assert r.status_code == 200 and r.json()["depth"] == 2
    assert browser.get(f"/api/pad/{note['id']}").json()["depth"] == 4
    # into itself / its own child
    assert browser.post(f"/api/pad/{top['id']}/move", json={"parent_id": sub["id"]}).status_code == 400
    assert browser.post(f"/api/pad/{top['id']}/move", json={"parent_id": top["id"]}).status_code == 400
    # a note can't become top level
    assert browser.post(f"/api/pad/{note['id']}/move", json={"parent_id": None}).status_code == 400


def test_move_rejects_level_six(browser):
    a = mk(browser, "folder", "L1")
    b = mk(browser, "folder", "L2", a["id"])
    c = mk(browser, "folder", "L3", b["id"])
    d = mk(browser, "folder", "L4", c["id"])
    x = mk(browser, "folder", "X")
    mk(browser, "note", "x note", x["id"])  # X is 2 levels tall
    r = browser.post(f"/api/pad/{x['id']}/move", json={"parent_id": d["id"]})
    assert r.status_code == 400 and "level 6" in r.json()["detail"]


def test_folder_delete_cascades(browser):
    f = mk(browser, "folder", "Lists")
    sub = mk(browser, "folder", "Anime", f["id"])
    n1 = mk(browser, "note", "Winter", sub["id"])
    n2 = mk(browser, "note", "Wishlist", f["id"])
    r = browser.delete(f"/api/pad/{f['id']}")
    assert r.status_code == 200 and r.json()["deleted_count"] == 4
    for x in (f, sub, n1, n2):
        assert browser.get(f"/api/pad/{x['id']}").status_code == 404
    assert browser.get("/api/pad/trash").status_code != 200  # no Trash view


def test_single_note_undo_still_works(browser):
    f = mk(browser, "folder", "UndoHere")
    n = mk(browser, "note", "oops", f["id"])
    browser.delete(f"/api/pad/{n['id']}")
    assert browser.post(f"/api/pad/{n['id']}/restore").status_code == 200
    assert browser.get(f"/api/pad/{n['id']}").status_code == 200


def test_fixed_folders_and_readme(browser):
    roots = browser.get("/api/pad?root_only=true&type=folder").json()
    names = [r["name"] for r in roots]
    for name in ("inbox", "journal", "ctx", "skills"):
        assert names.count(name) == 1
    browser.get("/api/pad?root_only=true&type=folder")  # idempotent
    roots = browser.get("/api/pad?root_only=true&type=folder").json()
    assert [r["name"] for r in roots].count("inbox") == 1
    skills = next(r for r in roots if r["name"] == "skills")
    readme = next(n for n in browser.get(f"/api/pad?parent_id={skills['id']}&type=note").json()
                  if n["name"] == "README")
    assert "quick_note" in readme["content"]
    inbox = next(r for r in roots if r["name"] == "inbox")
    other = mk(browser, "folder", "Elsewhere")
    assert browser.delete(f"/api/pad/{inbox['id']}").status_code == 400
    assert browser.patch(f"/api/pad/{inbox['id']}", json={"name": "Inbox2"}).status_code == 400
    assert browser.post(f"/api/pad/{inbox['id']}/move", json={"parent_id": other["id"]}).status_code == 400
    assert browser.delete(f"/api/pad/{readme['id']}").status_code == 400
    # README text stays editable
    assert browser.patch(f"/api/pad/{readme['id']}", json={"content": "# README\n\nmine"}).status_code == 200


def test_outline_has_everything_without_content(browser):
    f = mk(browser, "folder", "Outline")
    mk(browser, "note", "secret body", f["id"], content="hidden text")
    rows = browser.get("/api/pad/tree").json()
    row = next(r for r in rows if r["name"] == "secret body")
    assert row["parent_id"] == f["id"] and "content" not in row


def test_tasks_accept_service_token_not_bare_user_id(anon):
    assert anon.get(f"/api/tasks?user_id={USER}").status_code == 401
    r = anon.post(f"/api/tasks?user_id={USER}", headers=SERVICE, json={
        "title": "renew passport", "due_date": "2026-12-11", "details": "photo first",
        "added_by": "Claude", "linked_note_ids": ["n-1"]})
    assert r.status_code == 200
    t = r.json()
    assert (t["details"], t["added_by"], t["linked_note_ids"]) == ("photo first", "Claude", ["n-1"])
    active = anon.get(f"/api/tasks?user_id={USER}", headers=SERVICE).json()["active"]
    assert any(x["id"] == t["id"] for x in active)
    linked = anon.get(f"/api/tasks/linked/n-1?user_id={USER}", headers=SERVICE).json()
    assert [x["id"] for x in linked] == [t["id"]]
    r = anon.patch(f"/api/tasks/{t['id']}?user_id={USER}", headers=SERVICE,
                   json={"status": "done", "details": "done at 9"})
    assert r.json()["status"] == "done" and r.json()["details"] == "done at 9"
    # other user can't see it
    assert anon.get(f"/api/tasks/linked/n-1?user_id={OTHER}", headers=SERVICE).json() == []


def test_sticky_color_and_get_task(anon):
    q = f"?user_id={OTHER}"
    assert anon.get(f"/api/tasks/last-color{q}", headers=SERVICE).json()["color"] == "gray"
    page = TestClient(app)
    page.cookies.set(SESSION_COOKIE, make_token(OTHER, 3600))
    page.post("/api/tasks", json={"title": "a", "category": "red"})  # page-made: remembered
    assert anon.get(f"/api/tasks/last-color{q}", headers=SERVICE).json()["color"] == "red"
    t = anon.post(f"/api/tasks{q}", headers=SERVICE, json={"title": "b"}).json()
    assert t["category"] == "red"  # no color given = last used
    got = anon.get(f"/api/tasks/{t['id']}{q}", headers=SERVICE)
    assert got.status_code == 200 and got.json()["title"] == "b"
    assert anon.get(f"/api/tasks/{t['id']}?user_id={USER}", headers=SERVICE).status_code == 404
    assert anon.get(f"/api/tasks/last-color").status_code == 401
