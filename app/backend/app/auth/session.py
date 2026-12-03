"""Signed-cookie login sessions (requirement 0.2).

The browser proves who it is with an HMAC-signed, HttpOnly cookie set at the
end of Google login. The user ID is never taken from the URL.

Uses only the standard library, so the backend image needs no new package.
"""
import base64
import hashlib
import hmac
import os
import secrets
import time

from fastapi import Depends, Header, HTTPException, Query, Request, Response
from sqlalchemy.orm import Session

from app.db.database import get_db
from app.db.models import User

SESSION_COOKIE = "taskpad_session"
STATE_COOKIE = "taskpad_oauth_state"
SESSION_TTL_SECONDS = 30 * 24 * 3600
STATE_TTL_SECONDS = 600


def _secret() -> bytes:
    secret = os.getenv("SESSION_SECRET", "")
    if len(secret) < 32:
        raise HTTPException(
            status_code=500,
            detail="Server misconfigured: SESSION_SECRET must be set (32+ characters).",
        )
    return secret.encode()


def _sign(payload: str) -> str:
    return hmac.new(_secret(), payload.encode(), hashlib.sha256).hexdigest()


def make_token(value: str, ttl_seconds: int) -> str:
    payload = f"{value}|{int(time.time()) + ttl_seconds}"
    encoded = base64.urlsafe_b64encode(payload.encode()).decode().rstrip("=")
    return f"{encoded}.{_sign(payload)}"


def read_token(token: str | None) -> str | None:
    """Return the signed value, or None if the token is missing, forged or expired."""
    if not token or "." not in token:
        return None
    encoded, signature = token.rsplit(".", 1)
    try:
        payload = base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)).decode()
        value, expires = payload.rsplit("|", 1)
        expires_at = int(expires)
    except (ValueError, UnicodeDecodeError):
        return None
    if not hmac.compare_digest(signature, _sign(payload)):
        return None
    if expires_at < time.time():
        return None
    return value


def _cookie_secure() -> bool:
    explicit = os.getenv("COOKIE_SECURE")
    if explicit is not None:
        return explicit.lower() in ("1", "true", "yes")
    # Local development runs over plain http://localhost.
    return not os.getenv("FRONTEND_URL", "").startswith("http://")


def _set_cookie(response: Response, name: str, value: str, max_age: int) -> None:
    response.set_cookie(
        name, value, max_age=max_age, path="/",
        httponly=True, secure=_cookie_secure(), samesite="lax",
    )


def set_session(response: Response, user_id: str) -> None:
    _set_cookie(response, SESSION_COOKIE, make_token(user_id, SESSION_TTL_SECONDS), SESSION_TTL_SECONDS)


def clear_session(response: Response) -> None:
    response.delete_cookie(SESSION_COOKIE, path="/")


def set_oauth_state(response: Response, state: str) -> None:
    _set_cookie(response, STATE_COOKIE, make_token(state, STATE_TTL_SECONDS), STATE_TTL_SECONDS)


def check_oauth_state(request: Request, state: str | None) -> bool:
    expected = read_token(request.cookies.get(STATE_COOKIE))
    return bool(state and expected and hmac.compare_digest(state, expected))


def clear_oauth_state(response: Response) -> None:
    response.delete_cookie(STATE_COOKIE, path="/")


def _require_user(db: Session, user_id: str | None) -> str:
    if not user_id or not db.get(User, user_id):
        raise HTTPException(status_code=401, detail="Not authenticated. Please log in.")
    return user_id


def current_user_id(request: Request, db: Session = Depends(get_db)) -> str:
    """The logged-in browser user. 401 without a valid session cookie."""
    return _require_user(db, read_token(request.cookies.get(SESSION_COOKIE)))


def pad_user_id(
    request: Request,
    x_service_token: str | None = Header(default=None),
    user_id: str | None = Query(default=None),
    db: Session = Depends(get_db),
) -> str:
    """Browser session, or the MCP's service token plus ?user_id=."""
    if x_service_token is not None:
        expected = os.getenv("TASKPAD_SERVICE_TOKEN", "")
        if not expected or not secrets.compare_digest(x_service_token, expected):
            raise HTTPException(status_code=401, detail="Invalid service token")
        return _require_user(db, user_id)
    return current_user_id(request, db)
