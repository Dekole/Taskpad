from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.auth.session import pad_user_id
from app.db.database import get_db
from app.services import pad_service

# Callers: the browser (login session cookie) or the MCP server
# (X-Service-Token + ?user_id=). See pad_user_id and req 0.2.
router = APIRouter()


class CreatePadRequest(BaseModel):
    parent_id: str | None = None
    type: str
    name: str
    content: str = ""
    metadata_json: dict = {}


class UpdatePadRequest(BaseModel):
    name: str | None = None
    content: str | None = None
    metadata_json: dict | None = None
    # Optional version check (req 6.7): the last_modified the client loaded.
    expected_last_modified: str | None = None


class UpdateSummaryRequest(BaseModel):
    summary: str


class MoveRequest(BaseModel):
    parent_id: str | None = None


# Static-suffix routes (/tree, /search) must be registered before the dynamic
# /{pad_id} route below, or FastAPI will match "tree"/"search" as a pad_id.

@router.get("/tree")
def get_tree(root_id: str | None = None, db: Session = Depends(get_db),
        user_id: str = Depends(pad_user_id)):
    """With root_id: that subtree with content. Without: every live folder and note,
    no content (one call for the sidebar and the MCP, v2.4 A3)."""
    if root_id is None:
        pad_service.ensure_system_folders(db, user_id)
        return pad_service.outline(db, user_id)
    tree = pad_service.get_pad_tree(db, user_id, root_id)
    if not tree:
        raise HTTPException(status_code=404, detail="Pad entry not found")
    return tree


@router.get("/search")
def search(q: str, parent_id: str | None = None, db: Session = Depends(get_db),
        user_id: str = Depends(pad_user_id)):
    return pad_service.search_pad(db, user_id, q, parent_id)


@router.get("")
def list_pad(type: str | None = None, parent_id: str | None = None,
             root_only: bool = False, db: Session = Depends(get_db),
        user_id: str = Depends(pad_user_id)):
    if root_only:  # the page and the MCP both start here (2.4.1 S1)
        pad_service.ensure_system_folders(db, user_id)
    return pad_service.list_pad(db, user_id, type, parent_id, root_only)


@router.post("")
def create_pad(body: CreatePadRequest, db: Session = Depends(get_db),
        user_id: str = Depends(pad_user_id)):
    try:
        pad = pad_service.create_pad(db, user_id, body.parent_id, body.type, body.name,
                                      body.content, body.metadata_json)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not pad:
        raise HTTPException(status_code=404, detail="Parent not found")
    return pad


@router.get("/{pad_id}")
def get_pad(pad_id: str, db: Session = Depends(get_db),
        user_id: str = Depends(pad_user_id)):
    pad = pad_service.get_pad_with_children(db, user_id, pad_id)
    if not pad:
        raise HTTPException(status_code=404, detail="Pad entry not found")
    return pad


@router.patch("/{pad_id}")
def update_pad(pad_id: str, body: UpdatePadRequest, db: Session = Depends(get_db),
        user_id: str = Depends(pad_user_id)):
    updates = body.model_dump(exclude_none=True)
    expected = updates.pop("expected_last_modified", None)
    try:
        pad = pad_service.update_pad(db, user_id, pad_id, updates, expected)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except pad_service.VersionConflict as conflict:
        return JSONResponse(status_code=409, content={
            "detail": "Note changed elsewhere", "current": conflict.current,
        })
    if not pad:
        raise HTTPException(status_code=404, detail="Pad entry not found")
    return pad


@router.patch("/{pad_id}/summary")
def update_summary(pad_id: str, body: UpdateSummaryRequest, db: Session = Depends(get_db),
        user_id: str = Depends(pad_user_id)):
    pad = pad_service.update_pad_summary(db, user_id, pad_id, body.summary)
    if not pad:
        raise HTTPException(status_code=404, detail="Pad entry not found")
    return pad


@router.post("/{pad_id}/move")
def move_pad(pad_id: str, body: MoveRequest, db: Session = Depends(get_db),
        user_id: str = Depends(pad_user_id)):
    try:
        pad = pad_service.move_pad(db, user_id, pad_id, body.parent_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not pad:
        raise HTTPException(status_code=404, detail="Pad entry or new parent not found")
    return pad


@router.delete("/{pad_id}")
def delete_pad(pad_id: str, db: Session = Depends(get_db),
        user_id: str = Depends(pad_user_id)):
    try:
        pad = pad_service.delete_pad(db, user_id, pad_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not pad:
        raise HTTPException(status_code=404, detail="Pad entry not found")
    return pad


@router.post("/{pad_id}/restore")
def restore_pad(pad_id: str, db: Session = Depends(get_db),
        user_id: str = Depends(pad_user_id)):
    try:
        pad = pad_service.restore_pad(db, user_id, pad_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not pad:
        raise HTTPException(status_code=404, detail="No deleted entry with that id")
    return pad
