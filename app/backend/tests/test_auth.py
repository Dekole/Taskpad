from app.auth.session import STATE_COOKIE, make_token, read_token

from conftest import OTHER, SERVICE, USER


def test_token_round_trip_and_tamper():
    token = make_token("abc", 60)
    assert read_token(token) == "abc"
    assert read_token(token[:-1] + ("0" if token[-1] != "0" else "1")) is None
    assert read_token(make_token("abc", -1)) is None
    assert read_token("garbage") is None
    assert read_token(None) is None


def test_user_id_in_url_is_no_longer_enough(anon):
    # The old hole: any existing user_id in the URL was trusted.
    assert anon.get(f"/api/tasks?user_id={USER}").status_code == 401
    assert anon.post(f"/api/tasks?user_id={USER}", json={"title": "x"}).status_code == 401
    assert anon.get(f"/api/pad?user_id={USER}").status_code == 401
    assert anon.post(f"/api/import/csv?user_id={USER}",
                     files={"file": ("a.csv", b"title\nx\n")}).status_code == 401


def test_session_cookie_gives_access(browser):
    assert browser.get("/api/tasks").status_code == 200
    me = browser.get("/api/auth/me").json()
    assert me == {"user_id": USER, "email": f"{USER}@example.com", "name": USER}


def test_session_ignores_user_id_in_url(browser):
    browser.post("/api/tasks", json={"title": "mine"})
    other = browser.get(f"/api/tasks?user_id={OTHER}").json()
    titles = [t["title"] for section in other.values() for t in section]
    assert "mine" in titles  # still USER's tasks, not OTHER's


def test_forged_cookie_rejected(anon):
    anon.cookies.set("taskpad_session", "dXNlci0xfDk5OTk5OTk5OTk.deadbeef")
    assert anon.get("/api/tasks").status_code == 401


def test_logout_clears_cookie(browser):
    res = browser.post("/api/auth/logout")
    assert res.status_code == 200
    cookie = res.headers["set-cookie"]
    assert cookie.startswith('taskpad_session=""') and "Max-Age=0" in cookie


def test_callback_rejects_missing_or_wrong_state(anon):
    assert anon.get("/api/auth/callback?code=c&state=s").status_code == 400
    anon.cookies.set(STATE_COOKIE, make_token("expected", 600))
    assert anon.get("/api/auth/callback?code=c&state=other").status_code == 400


def test_service_token_still_works_for_mcp(anon):
    res = anon.get(f"/api/pad?user_id={USER}&root_only=true", headers=SERVICE)
    assert res.status_code == 200
    bad = anon.get(f"/api/pad?user_id={USER}", headers={"X-Service-Token": "wrong"})
    assert bad.status_code == 401
    assert anon.get("/api/pad", headers=SERVICE).status_code == 401  # token but no user


def test_csv_import_uses_session(browser):
    res = browser.post("/api/import/csv", files={"file": ("a.csv", b"title\nfrom csv\n")})
    assert res.status_code == 200, res.text
