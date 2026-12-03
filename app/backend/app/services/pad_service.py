import uuid
from datetime import datetime, timedelta, timezone
from sqlalchemy.orm import Session

from app.db.models import Pad

DATETIME_FMT = "%Y-%m-%dT%H:%M:%S.{ms:03d}Z"  # e.g. 2026-12-02T18:04:05.123Z
MAX_DEPTH = 5


class VersionConflict(Exception):
    """The note changed on the server since the client loaded it (req 6.7)."""

    def __init__(self, current: dict):
        super().__init__("Note changed elsewhere")
        self.current = current


def _live(query):
    return query.filter(Pad.deleted_at.is_(None))


def _now_str(previous: str | None = None) -> str:
    """UTC timestamp in milliseconds; strictly later than `previous` when given.

    last_modified doubles as the note's version for the save check (req 6.7),
    so two saves must never get the same value, even within one millisecond.
    """
    now = datetime.now(timezone.utc)
    stamp = now.strftime(DATETIME_FMT).format(ms=now.microsecond // 1000)
    if previous and stamp <= previous:
        try:
            prev = datetime.strptime(previous, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc)
        except ValueError:  # older second-resolution value
            prev = datetime.strptime(previous, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
        nxt = prev + timedelta(milliseconds=1)
        stamp = nxt.strftime(DATETIME_FMT).format(ms=nxt.microsecond // 1000)
    return stamp


def _serialize(pad: Pad) -> dict:
    return {
        "id": pad.id,
        "user_id": pad.user_id,
        "parent_id": pad.parent_id,
        "type": pad.type,
        "name": pad.name,
        "depth": pad.depth,
        "content": pad.content or "",
        "summary": pad.summary,
        "summary_updated_at": pad.summary_updated_at,
        "metadata_json": pad.metadata_json or {},
        "last_modified": pad.last_modified or "",
    }


def create_pad(db: Session, user_id: str, parent_id: str | None, type: str, name: str,
                content: str = "", metadata_json: dict | None = None) -> dict | None:
    depth = 1
    if parent_id is not None:
        parent = _live(db.query(Pad).filter(Pad.id == parent_id, Pad.user_id == user_id)).first()
        if not parent:
            return None
        depth = parent.depth + 1
        if depth > MAX_DEPTH:
            raise ValueError(f"Depth {depth} exceeds max of {MAX_DEPTH}")

    pad = Pad(
        id=str(uuid.uuid4()),
        user_id=user_id,
        parent_id=parent_id,
        type=type,
        name=name,
        depth=depth,
        content=content,
        metadata_json=metadata_json or {},
        last_modified=_now_str(),
    )
    db.add(pad)
    db.commit()
    db.refresh(pad)
    return _serialize(pad)


def list_pad(db: Session, user_id: str, type: str | None = None, parent_id: str | None = None,
             root_only: bool = False) -> list[dict]:
    query = _live(db.query(Pad).filter(Pad.user_id == user_id))
    if root_only:
        query = query.filter(Pad.parent_id.is_(None))
    elif parent_id is not None:
        query = query.filter(Pad.parent_id == parent_id)
    if type is not None:
        query = query.filter(Pad.type == type)
    return [_serialize(p) for p in query.all()]


def get_pad_with_children(db: Session, user_id: str, pad_id: str) -> dict | None:
    pad = _live(db.query(Pad).filter(Pad.id == pad_id, Pad.user_id == user_id)).first()
    if not pad:
        return None
    children = _live(db.query(Pad).filter(Pad.parent_id == pad_id, Pad.user_id == user_id)).all()
    result = _serialize(pad)
    result["children"] = [_serialize(c) for c in children]
    return result


def get_pad_tree(db: Session, user_id: str, root_id: str) -> dict | None:
    root = _live(db.query(Pad).filter(Pad.id == root_id, Pad.user_id == user_id)).first()
    if not root:
        return None

    def build(node: Pad) -> dict:
        d = _serialize(node)
        kids = _live(db.query(Pad).filter(Pad.parent_id == node.id, Pad.user_id == user_id)).all()
        d["children"] = [build(k) for k in kids]
        return d

    return build(root)


def search_pad(db: Session, user_id: str, q: str, parent_id: str | None = None) -> list[dict]:
    query = _live(db.query(Pad).filter(Pad.user_id == user_id))
    if parent_id is not None:
        query = query.filter(Pad.parent_id == parent_id)
    like = f"%{q}%"
    query = query.filter(
        (Pad.name.ilike(like)) | (Pad.content.ilike(like)) | (Pad.summary.ilike(like))
    )
    return [_serialize(p) for p in query.all()]


def update_pad(db: Session, user_id: str, pad_id: str, updates: dict,
               expected_last_modified: str | None = None) -> dict | None:
    pad = _live(db.query(Pad).filter(Pad.id == pad_id, Pad.user_id == user_id)).first()
    if not pad:
        return None
    if expected_last_modified is not None and expected_last_modified != (pad.last_modified or ""):
        raise VersionConflict(_serialize(pad))
    if "name" in updates:
        pad.name = updates["name"]
    if "content" in updates:
        pad.content = updates["content"]
    if "metadata_json" in updates:
        pad.metadata_json = updates["metadata_json"]
    pad.last_modified = _now_str(pad.last_modified)
    db.commit()
    db.refresh(pad)
    return _serialize(pad)


def update_pad_summary(db: Session, user_id: str, pad_id: str, summary: str) -> dict | None:
    pad = _live(db.query(Pad).filter(Pad.id == pad_id, Pad.user_id == user_id)).first()
    if not pad:
        return None
    pad.summary = summary
    pad.summary_updated_at = _now_str()
    db.commit()
    db.refresh(pad)
    return _serialize(pad)


def move_pad(db: Session, user_id: str, pad_id: str, new_parent_id: str | None) -> dict | None:
    # Note: does not cascade depth updates to descendants. Not exercised this round
    # (no client calls /move yet) - revisit if move_pad becomes a real MCP tool.
    pad = _live(db.query(Pad).filter(Pad.id == pad_id, Pad.user_id == user_id)).first()
    if not pad:
        return None
    depth = 1
    if new_parent_id is not None:
        parent = _live(db.query(Pad).filter(Pad.id == new_parent_id, Pad.user_id == user_id)).first()
        if not parent:
            return None
        depth = parent.depth + 1
        if depth > MAX_DEPTH:
            raise ValueError(f"Depth {depth} exceeds max of {MAX_DEPTH}")
    pad.parent_id = new_parent_id
    pad.depth = depth
    pad.last_modified = _now_str()
    db.commit()
    db.refresh(pad)
    return _serialize(pad)


def delete_pad(db: Session, user_id: str, pad_id: str) -> dict | None:
    """Soft-delete a note so Undo can restore it (req 3.2). Folders can't be deleted."""
    pad = _live(db.query(Pad).filter(Pad.id == pad_id, Pad.user_id == user_id)).first()
    if not pad:
        return None
    if pad.type != "note":
        raise ValueError("Only notes can be deleted")
    pad.deleted_at = _now_str()
    db.commit()
    db.refresh(pad)
    return _serialize(pad)


def restore_pad(db: Session, user_id: str, pad_id: str) -> dict | None:
    """Undo a delete: same id, content and last_modified, so it returns to its place."""
    pad = db.query(Pad).filter(
        Pad.id == pad_id, Pad.user_id == user_id, Pad.deleted_at.is_not(None)
    ).first()
    if not pad:
        return None
    pad.deleted_at = None
    db.commit()
    db.refresh(pad)
    return _serialize(pad)
