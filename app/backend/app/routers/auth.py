import os
from fastapi import APIRouter, HTTPException, Depends, Request
from fastapi.responses import RedirectResponse, JSONResponse
from sqlalchemy.orm import Session

from app.auth.oauth import get_flow
from app.auth.session import (
    check_oauth_state, clear_oauth_state, clear_session, current_user_id,
    set_oauth_state, set_session,
)
from app.db.database import get_db
from app.db.models import User

router = APIRouter()


@router.get("/login")
def login():
    flow = get_flow()
    auth_url, state = flow.authorization_url(prompt="select_account")
    response = RedirectResponse(auth_url)
    set_oauth_state(response, state)
    return response


@router.get("/callback")
def callback(request: Request, code: str, state: str | None = None, db: Session = Depends(get_db)):
    if not check_oauth_state(request, state):
        raise HTTPException(status_code=400, detail="Login expired or invalid. Please log in again.")
    flow = get_flow()
    try:
        flow.fetch_token(code=code)
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"OAuth error: {e}")

    creds = flow.credentials

    import google.oauth2.id_token
    import google.auth.transport.requests

    request = google.auth.transport.requests.Request()
    id_info = google.oauth2.id_token.verify_oauth2_token(
        creds.id_token, request, clock_skew_in_seconds=10
    )

    user_id = id_info["sub"]
    email = id_info.get("email", "")
    name = id_info.get("name", "")

    # Upsert user into DB
    user = db.get(User, user_id)
    if user:
        user.email = email
        user.name = name
    else:
        user = User(id=user_id, email=email, name=name)
        db.add(user)
    db.commit()

    frontend_url = os.getenv("FRONTEND_URL", "http://localhost:3000")
    response = RedirectResponse(frontend_url)
    clear_oauth_state(response)
    set_session(response, user_id)
    return response


@router.get("/me")
def me(user_id: str = Depends(current_user_id), db: Session = Depends(get_db)):
    user = db.get(User, user_id)
    return {"user_id": user.id, "email": user.email, "name": user.name}


@router.post("/logout")
def logout():
    response = JSONResponse({"status": "logged out"})
    clear_session(response)
    return response
