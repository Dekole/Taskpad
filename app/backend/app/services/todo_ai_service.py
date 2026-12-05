import uuid
from sqlalchemy.orm import Session

from app.db.models import TodoAI
from app.services.pad_service import _now_str

STATES = {"open", "answered", "done"}
OWNER = "Peter"


def _serialize(item: TodoAI) -> dict:
    return {
        "id": item.id, "author": item.author, "text": item.text,
        "task_id": item.task_id, "note_id": item.note_id, "state": item.state,
        "replies": list(item.replies or []),
        "created_at": item.created_at, "updated_at": item.updated_at,
    }


def list_items(db: Session, user_id: str, state: str | None = None) -> list[dict]:
    q = db.query(TodoAI).filter(TodoAI.user_id == user_id)
    if state:
        q = q.filter(TodoAI.state == state)
    return [_serialize(i) for i in sorted(q.all(), key=lambda i: i.created_at, reverse=True)]


def create_item(db: Session, user_id: str, author: str, text: str,
                task_id: str | None = None, note_id: str | None = None) -> dict:
    now = _now_str()
    item = TodoAI(id=str(uuid.uuid4()), user_id=user_id, author=author.strip() or "AI",
                  text=text.strip(), task_id=task_id, note_id=note_id, state="open",
                  replies=[], created_at=now, updated_at=now)
    db.add(item)
    db.commit()
    db.refresh(item)
    return _serialize(item)


def _get(db: Session, user_id: str, item_id: str) -> TodoAI | None:
    return db.query(TodoAI).filter(TodoAI.id == item_id, TodoAI.user_id == user_id).first()


def reply(db: Session, user_id: str, item_id: str, author: str, text: str) -> dict | None:
    """Peter's reply marks the item answered; an AI's reply re-opens it for Peter."""
    item = _get(db, user_id, item_id)
    if not item:
        return None
    now = _now_str(item.updated_at)
    item.replies = list(item.replies or []) + [{"author": author, "text": text.strip(), "at": now}]
    item.state = "answered" if author == OWNER else "open"
    item.updated_at = now
    db.commit()
    db.refresh(item)
    return _serialize(item)


def set_state(db: Session, user_id: str, item_id: str, state: str) -> dict | None:
    if state not in STATES:
        raise ValueError(f"state must be one of {sorted(STATES)}")
    item = _get(db, user_id, item_id)
    if not item:
        return None
    item.state = state
    item.updated_at = _now_str(item.updated_at)
    db.commit()
    db.refresh(item)
    return _serialize(item)
