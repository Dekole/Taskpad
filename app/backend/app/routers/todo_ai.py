from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.auth.session import pad_user_id
from app.db.database import get_db
from app.services import todo_ai_service

# Todo_AI thread (v2.4 G5/G6). Browser session or MCP service token, like /api/pad.
router = APIRouter()


class CreateItem(BaseModel):
    text: str
    author: str = "AI"
    task_id: str | None = None
    note_id: str | None = None


class Reply(BaseModel):
    text: str
    author: str = todo_ai_service.OWNER


class SetState(BaseModel):
    state: str


@router.get("")
def list_items(state: str | None = None, db: Session = Depends(get_db),
               user_id: str = Depends(pad_user_id)):
    return todo_ai_service.list_items(db, user_id, state)


@router.post("")
def create_item(body: CreateItem, db: Session = Depends(get_db),
                user_id: str = Depends(pad_user_id)):
    if not body.text.strip():
        raise HTTPException(status_code=400, detail="Text must not be empty")
    return todo_ai_service.create_item(db, user_id, body.author, body.text, body.task_id, body.note_id)


@router.post("/{item_id}/reply")
def reply(item_id: str, body: Reply, db: Session = Depends(get_db),
          user_id: str = Depends(pad_user_id)):
    if not body.text.strip():
        raise HTTPException(status_code=400, detail="Text must not be empty")
    item = todo_ai_service.reply(db, user_id, item_id, body.author, body.text)
    if not item:
        raise HTTPException(status_code=404, detail="Item not found")
    return item


@router.patch("/{item_id}")
def set_state(item_id: str, body: SetState, db: Session = Depends(get_db),
              user_id: str = Depends(pad_user_id)):
    try:
        item = todo_ai_service.set_state(db, user_id, item_id, body.state)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not item:
        raise HTTPException(status_code=404, detail="Item not found")
    return item
