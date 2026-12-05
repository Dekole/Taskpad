"""v2.4: nested folders, folder delete/restore, outline, trash, task tools, Todo_AI."""
from conftest import OTHER, SERVICE, USER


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


def test_folder_delete_and_restore_cascade(browser):
    f = mk(browser, "folder", "Lists")
    sub = mk(browser, "folder", "Anime", f["id"])
    n1 = mk(browser, "note", "Winter", sub["id"])
    n2 = mk(browser, "note", "Wishlist", f["id"])
    gone = mk(browser, "note", "deleted earlier", f["id"])
    browser.delete(f"/api/pad/{gone['id']}")

    r = browser.delete(f"/api/pad/{f['id']}")
    assert r.status_code == 200 and r.json()["deleted_count"] == 4
    for x in (f, sub, n1, n2):
        assert browser.get(f"/api/pad/{x['id']}").status_code == 404
    names = [t["name"] for t in browser.get("/api/pad/trash").json()]
    assert "Lists" in names and "Winter" not in names  # listed once, under its folder

    # a child can't be restored while its folder is deleted
    assert browser.post(f"/api/pad/{n1['id']}/restore").status_code == 400
    r = browser.post(f"/api/pad/{f['id']}/restore")
    assert r.status_code == 200 and r.json()["restored_count"] == 4
    for x in (f, sub, n1, n2):
        assert browser.get(f"/api/pad/{x['id']}").status_code == 200
    assert browser.get(f"/api/pad/{gone['id']}").status_code == 404  # stays deleted


def test_outline_has_everything_without_content(browser):
    f = mk(browser, "folder", "Outline")
    mk(browser, "note", "secret body", f["id"], content="hidden text")
    rows = browser.get("/api/pad/tree").json()
    row = next(r for r in rows if r["name"] == "secret body")
    assert row["parent_id"] == f["id"] and "content" not in row


def test_tasks_accept_service_token_not_bare_user_id(anon):
    assert anon.get(f"/api/tasks?user_id={USER}").status_code == 401
    r = anon.post(f"/api/tasks?user_id={USER}", headers=SERVICE, json={
        "title": "renew passport", "due_date": "2026-12-11", "notes": "photo first",
        "added_by": "Claude", "linked_note_ids": ["n-1"]})
    assert r.status_code == 200
    t = r.json()
    assert (t["notes"], t["added_by"], t["linked_note_ids"]) == ("photo first", "Claude", ["n-1"])
    active = anon.get(f"/api/tasks?user_id={USER}", headers=SERVICE).json()["active"]
    assert any(x["id"] == t["id"] for x in active)
    linked = anon.get(f"/api/tasks/linked/n-1?user_id={USER}", headers=SERVICE).json()
    assert [x["id"] for x in linked] == [t["id"]]
    r = anon.patch(f"/api/tasks/{t['id']}?user_id={USER}", headers=SERVICE,
                   json={"status": "done", "notes": "done at 9"})
    assert r.json()["status"] == "done" and r.json()["notes"] == "done at 9"
    # other user can't see it
    assert anon.get(f"/api/tasks/linked/n-1?user_id={OTHER}", headers=SERVICE).json() == []


def test_todo_ai_thread(browser, anon):
    r = anon.post(f"/api/todo-ai?user_id={USER}", headers=SERVICE,
                  json={"author": "Claude", "text": "File 'USB speakers' under Wishlist?"})
    item = r.json()
    assert item["state"] == "open"
    r = browser.post(f"/api/todo-ai/{item['id']}/reply", json={"text": "yes"})
    assert r.json()["state"] == "answered" and r.json()["replies"][0]["author"] == "Peter"
    answered = anon.get(f"/api/todo-ai?user_id={USER}&state=answered", headers=SERVICE).json()
    assert any(x["id"] == item["id"] for x in answered)
    r = anon.post(f"/api/todo-ai/{item['id']}/reply?user_id={USER}", headers=SERVICE,
                  json={"author": "Claude", "text": "Filed."})
    assert r.json()["state"] == "open"
    assert browser.patch(f"/api/todo-ai/{item['id']}", json={"state": "done"}).json()["state"] == "done"
    assert browser.patch(f"/api/todo-ai/{item['id']}", json={"state": "nope"}).status_code == 400
    assert anon.get("/api/todo-ai").status_code == 401
