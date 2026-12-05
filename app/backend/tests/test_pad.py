from conftest import OTHER, SERVICE, USER


def _note(client, folder, name="n", content="body"):
    res = client.post("/api/pad", json={"type": "note", "name": name,
                                        "parent_id": folder["id"], "content": content})
    assert res.status_code == 200, res.text
    return res.json()


def _list(client, folder):
    return client.get(f"/api/pad?parent_id={folder['id']}&type=note").json()


def test_browser_create_list_update(browser, folder):
    note = _note(browser, folder)
    assert [n["id"] for n in _list(browser, folder)] == [note["id"]]
    res = browser.patch(f"/api/pad/{note['id']}", json={"name": "renamed", "content": "new"})
    assert res.status_code == 200
    assert res.json()["name"] == "renamed" and res.json()["id"] == note["id"]


def test_other_user_cannot_see_notes(anon, browser, folder):
    note = _note(browser, folder)
    res = anon.get(f"/api/pad/{note['id']}?user_id={OTHER}", headers=SERVICE)
    assert res.status_code == 404


def test_soft_delete_hides_everywhere_and_restore_brings_back(browser, anon, folder):
    note = _note(browser, folder, name="keepme", content="findme-xyz")
    before = note["last_modified"]
    assert browser.delete(f"/api/pad/{note['id']}").status_code == 200
    assert _list(browser, folder) == []
    assert browser.get(f"/api/pad/{note['id']}").status_code == 404
    assert browser.get("/api/pad/search?q=findme-xyz").json() == []
    mcp = anon.get(f"/api/pad?user_id={USER}&parent_id={folder['id']}&type=note", headers=SERVICE)
    assert mcp.json() == []
    assert browser.patch(f"/api/pad/{note['id']}", json={"content": "x"}).status_code == 404

    restored = browser.post(f"/api/pad/{note['id']}/restore")
    assert restored.status_code == 200
    body = restored.json()
    assert body["id"] == note["id"] and body["content"] == "findme-xyz"
    assert body["last_modified"] == before  # back in its old place
    assert browser.post(f"/api/pad/{note['id']}/restore").status_code == 404  # not deleted now


def test_empty_folder_can_be_deleted_and_restored(browser, folder):
    # v2.4 B1: folders delete too (was refused in v2.3); full cascade tests in test_v24.py
    assert browser.delete(f"/api/pad/{folder['id']}").json()["deleted_count"] == 1
    assert browser.post(f"/api/pad/{folder['id']}/restore").status_code == 200


def test_version_check(browser, folder):
    note = _note(browser, folder)
    loaded = note["last_modified"]
    ok = browser.patch(f"/api/pad/{note['id']}",
                       json={"content": "a", "expected_last_modified": loaded})
    assert ok.status_code == 200
    stale = browser.patch(f"/api/pad/{note['id']}",
                          json={"content": "b", "expected_last_modified": "2000-01-01T00:00:00Z"})
    assert stale.status_code == 409
    assert stale.json()["current"]["content"] == "a"
    # Without the field (the MCP today) saves are unconditional, as before.
    assert browser.patch(f"/api/pad/{note['id']}", json={"content": "c"}).status_code == 200


def test_init_db_adds_deleted_at_to_an_existing_pad_table(tmp_path, monkeypatch):
    from sqlalchemy import create_engine, inspect, text
    import app.db.database as database

    old = create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    with old.begin() as conn:  # the production schema before this change
        conn.execute(text("CREATE TABLE users (id VARCHAR PRIMARY KEY, email VARCHAR, name VARCHAR)"))
        conn.execute(text(
            "CREATE TABLE pad (id VARCHAR PRIMARY KEY, user_id VARCHAR NOT NULL, parent_id VARCHAR,"
            " type VARCHAR NOT NULL, name VARCHAR NOT NULL, depth INTEGER NOT NULL, content TEXT,"
            " summary TEXT, summary_updated_at VARCHAR, metadata_json JSON, last_modified VARCHAR)"))
        conn.execute(text("INSERT INTO pad (id, user_id, type, name, depth) VALUES ('p', 'u', 'note', 'n', 1)"))
    monkeypatch.setattr(database, "engine", old)
    database.init_db()
    database.init_db()  # idempotent
    assert "deleted_at" in {c["name"] for c in inspect(old).get_columns("pad")}
    with old.connect() as conn:
        assert conn.execute(text("SELECT deleted_at FROM pad WHERE id='p'")).scalar() is None


def test_back_to_back_saves_get_distinct_versions(browser, folder):
    note = _note(browser, folder)
    stamps = [note["last_modified"]]
    for i in range(5):  # same millisecond is likely; versions must still differ
        stamps.append(browser.patch(f"/api/pad/{note['id']}", json={"content": str(i)}).json()["last_modified"])
    assert len(set(stamps)) == len(stamps)
    assert stamps == sorted(stamps)
    stale = browser.patch(f"/api/pad/{note['id']}", json={"content": "x", "expected_last_modified": stamps[-2]})
    assert stale.status_code == 409


def test_stamp_after_old_second_resolution_value():
    from app.services.pad_service import _now_str
    assert _now_str("2999-01-01T00:00:00Z") == "2999-01-01T00:00:00.001Z"
    assert _now_str("2999-01-01T00:00:00.999Z") == "2999-01-01T00:00:01.000Z"
