import uuid
from datetime import datetime, timedelta, timezone
from sqlalchemy.orm import Session

from app.db.models import Pad

DATETIME_FMT = "%Y-%m-%dT%H:%M:%S.{ms:03d}Z"  # e.g. 2026-12-02T18:04:05.123Z
MAX_DEPTH = 5

# 2.4.1 S1/S2: fixed top-level folders, created when missing and never deleted,
# renamed or moved. README (in skills) maps the structure for every AI.
# 2.4.4 F1: _internal is fixed too; the page shows it last (the one "_" folder shown).
SYSTEM_FOLDERS = ("inbox", "journal", "ctx", "skills", "_internal")
# 2.4.4 F1: _internal/filed holds filed quick notes and the Filing log (was inbox/filed in 2.4.3).
FILED_PARENT = "_internal"
FILED_FOLDER = "filed"
OLD_FILED_PARENT = "inbox"  # 2.4.4 F3: inbox/filed is moved into _internal/filed, then removed
FILING_LOG = "Filing log"
README_FOLDER = "skills"
README_NAME = "README"
README_CONTENT = """# README

Map of this Taskpad, for every AI. Read this before your first write.

- Tasks: the Tasks page. Use list_tasks, get_task, add_task, update_task, complete_task, delete_task. Not notes. A task's long text is its "details".
- inbox: quick notes. "Take a note", "note that", "remember this" = quick_note (always a new note).
- _internal/filed: quick notes already filed by /taskpad_file ("file my inbox"), plus the note "Filing log" (what went where). Not in list_folders or searches; name it by path. Filing rules: ctx/ctx_taskpadfile; how-to: skills/taskpad_file.
- journal: one note per day, titled YYYY-MM-DD. Use add_journal only when Peter says journal, diary or today's entry.
- ctx: Peter's context (memory) notes, named ctx_{topic}.
- skills: how-to notes, one per skill, first line "Use when: ...". This README lives here.
- Other folders: Peter's own notes, up to 5 levels. Use the normal note tools and name the folder by path, e.g. "Work/First Resonance".
- Adding a task: pass session (a short name for this chat) so Peter sees who added it.
"""


class VersionConflict(Exception):
    """The note changed on the server since the client loaded it (req 6.7)."""

    def __init__(self, current: dict):
        super().__init__("Note changed elsewhere")
        self.current = current


def _live(query):
    return query.filter(Pad.deleted_at.is_(None))


def _check_name(type: str, name: str) -> None:
    """Folder names can't contain "/": MCP addresses folders by path (v2.4 A8)."""
    if type == "folder" and "/" in name:
        raise ValueError('Folder names can\'t contain "/"')


def _is_protected(db: Session, pad: Pad) -> bool:
    if pad.parent_id is None and pad.type == "folder" and pad.name in SYSTEM_FOLDERS:
        return True
    if pad.type == "folder" and pad.name == FILED_FOLDER and pad.parent_id is not None:
        parent = db.query(Pad).filter(Pad.id == pad.parent_id).first()
        return bool(parent and parent.parent_id is None and parent.type == "folder" and parent.name == FILED_PARENT)
    if pad.type == "note" and pad.name == README_NAME and pad.parent_id is not None:
        parent = db.query(Pad).filter(Pad.id == pad.parent_id).first()
        return bool(parent and parent.parent_id is None and parent.name == README_FOLDER)
    return False


def ensure_system_folders(db: Session, user_id: str) -> None:
    """Create any missing fixed folder, _internal/filed and the README note; move inbox/filed (idempotent)."""
    roots = {p.name: p for p in _live(db.query(Pad).filter(
        Pad.user_id == user_id, Pad.parent_id.is_(None), Pad.type == "folder")).all()}
    changed = False
    for name in SYSTEM_FOLDERS:
        if name not in roots:
            roots[name] = Pad(id=str(uuid.uuid4()), user_id=user_id, parent_id=None, type="folder",
                              name=name, depth=1, content="", metadata_json={}, last_modified=_now_str())
            db.add(roots[name])
            changed = True
    if changed:
        db.flush()
    internal = roots[FILED_PARENT]
    filed = _live(db.query(Pad).filter(Pad.user_id == user_id, Pad.parent_id == internal.id,
                                       Pad.type == "folder", Pad.name == FILED_FOLDER)).first()
    if not filed:
        filed = Pad(id=str(uuid.uuid4()), user_id=user_id, parent_id=internal.id, type="folder",
                    name=FILED_FOLDER, depth=2, content="", metadata_json={}, last_modified=_now_str())
        db.add(filed)
        db.flush()
        changed = True
    if _move_old_filed(db, user_id, roots[OLD_FILED_PARENT], filed):
        changed = True
    home = roots[README_FOLDER]
    has_readme = _live(db.query(Pad).filter(Pad.user_id == user_id, Pad.parent_id == home.id,
                                            Pad.type == "note", Pad.name == README_NAME)).first()
    if not has_readme:
        db.add(Pad(id=str(uuid.uuid4()), user_id=user_id, parent_id=home.id, type="note",
                   name=README_NAME, depth=2, content=README_CONTENT, metadata_json={},
                   last_modified=_now_str()))
        changed = True
    if changed:
        db.commit()


def _move_old_filed(db: Session, user_id: str, inbox: Pad, filed: Pad) -> bool:
    """2.4.4 F3: move everything in inbox/filed into _internal/filed, then remove inbox/filed.
    Idempotent: does nothing once inbox/filed is gone. If both hold a Filing log (an old
    filer wrote to inbox/filed after the move), the old log's lines are appended, not lost."""
    old = _live(db.query(Pad).filter(Pad.user_id == user_id, Pad.parent_id == inbox.id,
                                     Pad.type == "folder", Pad.name == FILED_FOLDER)).first()
    if not old:
        return False
    kids = _live(db.query(Pad).filter(Pad.user_id == user_id, Pad.parent_id == old.id)).all()
    delta = filed.depth - old.depth
    for kid in kids:
        if kid.type == "note" and kid.name == FILING_LOG:
            log = _live(db.query(Pad).filter(Pad.user_id == user_id, Pad.parent_id == filed.id,
                                             Pad.type == "note", Pad.name == FILING_LOG)).first()
            if log is not None:
                log.content = (log.content or "").rstrip("\n") + "\n" + (kid.content or "")
                log.last_modified = _now_str(log.last_modified)
                kid.deleted_at = _now_str()
                continue
        for d in _descendants(db, user_id, kid.id):
            d.depth += delta
        kid.parent_id = filed.id
        kid.depth += delta
    db.flush()
    old.deleted_at = _now_str()
    return True


def _descendants(db: Session, user_id: str, pad_id: str, deleted_at: str | None = None) -> list[Pad]:
    """Everything below pad_id: live rows, or rows deleted with exactly `deleted_at`."""
    out: list[Pad] = []
    frontier = [pad_id]
    while frontier:
        q = db.query(Pad).filter(Pad.user_id == user_id, Pad.parent_id.in_(frontier))
        q = _live(q) if deleted_at is None else q.filter(Pad.deleted_at == deleted_at)
        kids = q.all()
        out.extend(kids)
        frontier = [k.id for k in kids]
    return out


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
    _check_name(type, name)
    depth = 1
    if parent_id is not None:
        parent = _live(db.query(Pad).filter(Pad.id == parent_id, Pad.user_id == user_id)).first()
        if not parent:
            return None
        if parent.type != "folder":
            raise ValueError("Only folders can contain other entries")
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


def outline(db: Session, user_id: str) -> list[dict]:
    """Every live folder and note, without content: the whole tree in one call (v2.4 A3)."""
    rows = _live(db.query(Pad).filter(Pad.user_id == user_id)).all()
    return [{"id": p.id, "parent_id": p.parent_id, "type": p.type, "name": p.name,
             "depth": p.depth, "last_modified": p.last_modified or ""} for p in rows]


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
        _check_name(pad.type, updates["name"])
        if updates["name"] != pad.name and _is_protected(db, pad):
            raise ValueError(f'"{pad.name}" is a fixed entry and can\'t be renamed')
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
    """Move an entry; everything inside it moves too and gets its depth fixed (v2.4 A2)."""
    pad = _live(db.query(Pad).filter(Pad.id == pad_id, Pad.user_id == user_id)).first()
    if not pad:
        return None
    if _is_protected(db, pad):
        raise ValueError(f'"{pad.name}" is a fixed entry and can\'t be moved')
    inside = _descendants(db, user_id, pad.id)
    depth = 1
    if new_parent_id is not None:
        parent = _live(db.query(Pad).filter(Pad.id == new_parent_id, Pad.user_id == user_id)).first()
        if not parent:
            return None
        if parent.type != "folder":
            raise ValueError("Only folders can contain other entries")
        if parent.id == pad.id or parent.id in {d.id for d in inside}:
            raise ValueError("Can't move a folder into itself")
        depth = parent.depth + 1
    if pad.type == "note" and new_parent_id is None:
        raise ValueError("A note must be inside a folder")
    delta = depth - pad.depth
    deepest = max([pad.depth] + [d.depth for d in inside]) + delta
    if deepest > MAX_DEPTH:
        raise ValueError(f"Move would put entries at level {deepest}; the limit is {MAX_DEPTH}")
    pad.parent_id = new_parent_id
    pad.depth = depth
    for d in inside:
        d.depth += delta
    pad.last_modified = _now_str(pad.last_modified)
    db.commit()
    db.refresh(pad)
    return _serialize(pad)


def delete_pad(db: Session, user_id: str, pad_id: str) -> dict | None:
    """Soft delete (req 3.2). A folder takes everything inside with it (2.4.1 B1).
    Fixed folders and the README can't be deleted."""
    pad = _live(db.query(Pad).filter(Pad.id == pad_id, Pad.user_id == user_id)).first()
    if not pad:
        return None
    if _is_protected(db, pad):
        raise ValueError(f'"{pad.name}" is a fixed entry and can\'t be deleted')
    stamp = _now_str()
    inside = _descendants(db, user_id, pad.id) if pad.type == "folder" else []
    pad.deleted_at = stamp
    for d in inside:
        d.deleted_at = stamp
    db.commit()
    db.refresh(pad)
    result = _serialize(pad)
    result["deleted_count"] = 1 + len(inside)
    return result


def restore_pad(db: Session, user_id: str, pad_id: str) -> dict | None:
    """Undo a note delete (the page's Undo toast): same id, content and last_modified.
    Folder restore isn't offered anywhere (2.4.1), but stays consistent if called."""
    pad = db.query(Pad).filter(
        Pad.id == pad_id, Pad.user_id == user_id, Pad.deleted_at.is_not(None)
    ).first()
    if not pad:
        return None
    if pad.parent_id is not None:
        parent = db.query(Pad).filter(Pad.id == pad.parent_id).first()
        if parent is not None and parent.deleted_at is not None:
            raise ValueError("Its folder is deleted too; restore the folder first")
    inside = _descendants(db, user_id, pad.id, deleted_at=pad.deleted_at)
    pad.deleted_at = None
    for d in inside:
        d.deleted_at = None
    db.commit()
    db.refresh(pad)
    result = _serialize(pad)
    result["restored_count"] = 1 + len(inside)
    return result

