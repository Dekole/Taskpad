import uuid
from datetime import datetime, timezone
from sqlalchemy.orm import Session

from app.db.models import Task, User

DATETIME_FMT = "%Y-%m-%dT%H:%M:%SZ"
VALID_STATUSES = {"active", "done", "backlog", "expired"}
VALID_CATEGORIES = {"gray", "green", "yellow", "red", "work", "buy"}  # 2.4.4 W1
# 2.4.4 A3: active/backlog tasks are deleted for good at this many days stale.
DELETE_AFTER_DAYS = 90


def _now_str() -> str:
    return datetime.now(timezone.utc).strftime(DATETIME_FMT)


def _days_stale(last_modified: str) -> int:
    if not last_modified:
        return 0
    try:
        dt = datetime.strptime(last_modified, DATETIME_FMT).replace(tzinfo=timezone.utc)
        return (datetime.now(timezone.utc) - dt).days
    except ValueError:
        return 0


def _serialize(task: Task) -> dict:
    return {
        "id": task.id,
        "title": task.title,
        "category": task.category,
        "due_date": task.due_date or "",
        "status": task.status,
        "order": task.task_order,
        "last_modified": task.last_modified or "",
        "never_stale": task.never_stale,
        "days_stale": _days_stale(task.last_modified),
        "done_at": task.done_at or "",
        "details": task.details or "",
        "added_by": task.added_by,
        "linked_note_ids": list(task.linked_note_ids or []),
    }


def get_all_tasks(db: Session, user_id: str) -> dict:
    tasks = db.query(Task).filter(Task.user_id == user_id).all()

    # 2.4.4 A3/A4: no more 8-day auto-expire; active/backlog tasks are deleted at 90 days
    # stale (never-stale, done and already-expired tasks are left alone).
    keep = []
    for t in tasks:
        if (t.status in ("active", "backlog") and not t.never_stale
                and _days_stale(t.last_modified) >= DELETE_AFTER_DAYS):
            db.delete(t)
        else:
            keep.append(t)
    if len(keep) != len(tasks):
        db.commit()

    serialized = [_serialize(t) for t in keep]
    # 2.4.4 D1/D2: Done = newest done first; tasks done before done_at existed use last_modified.
    done = sorted([t for t in serialized if t["status"] == "done"],
                  key=lambda x: x["done_at"] or x["last_modified"], reverse=True)
    return {
        "active": sorted([t for t in serialized if t["status"] == "active"], key=lambda x: x["order"]),
        "done": done,
        "backlog": sorted([t for t in serialized if t["status"] == "backlog"], key=lambda x: x["order"]),
        "expired": sorted([t for t in serialized if t["status"] == "expired"], key=lambda x: x["order"]),
    }


def create_task(db: Session, user_id: str, title: str, category: str | None = None, due_date: str = "",
                details: str = "", added_by: str | None = None,
                linked_note_ids: list[str] | None = None, remember_color: bool = True) -> dict:
    # Sticky color (2.4.1 G5): no color given = the last one used; a given one is remembered.
    # 2.4.3 T1: only page-made tasks (remember_color) change it; MCP tasks just use it.
    user = db.get(User, user_id)
    if category in VALID_CATEGORIES:
        if user is not None and remember_color:
            user.last_task_color = category
    else:
        category = (user.last_task_color if user is not None else None) or "gray"
    active_tasks = db.query(Task).filter(Task.user_id == user_id, Task.status == "active").all()
    new_order = max((t.task_order for t in active_tasks), default=-1) + 1

    task = Task(
        id=str(uuid.uuid4()),
        user_id=user_id,
        title=title,
        category=category if category in VALID_CATEGORIES else "gray",
        due_date=due_date,
        status="active",
        task_order=new_order,
        last_modified=_now_str(),
        never_stale=False,
        details=details,
        added_by=added_by,
        linked_note_ids=list(linked_note_ids or []),
    )
    db.add(task)
    db.commit()
    db.refresh(task)
    return _serialize(task)


def get_task(db: Session, user_id: str, task_id: str) -> dict | None:
    task = db.query(Task).filter(Task.id == task_id, Task.user_id == user_id).first()
    return _serialize(task) if task else None


def last_color(db: Session, user_id: str) -> str:
    user = db.get(User, user_id)
    return (user.last_task_color if user is not None else None) or "gray"


def update_task(db: Session, user_id: str, task_id: str, updates: dict) -> dict | None:
    task = db.query(Task).filter(Task.id == task_id, Task.user_id == user_id).first()
    if not task:
        return None

    if "title" in updates:
        task.title = updates["title"]
    if "category" in updates and updates["category"] in VALID_CATEGORIES:
        task.category = updates["category"]
    if "due_date" in updates:
        task.due_date = updates["due_date"]
    if "status" in updates and updates["status"] in VALID_STATUSES:
        new_status = updates["status"]
        if new_status == "done" and task.status != "done":
            task.done_at = _now_str()  # 2.4.4 D2
        elif new_status != "done":
            task.done_at = None
        task.status = new_status
    if "never_stale" in updates:
        task.never_stale = updates["never_stale"]
    if "details" in updates:
        task.details = updates["details"]
    if "linked_note_ids" in updates:
        task.linked_note_ids = list(updates["linked_note_ids"])
    task.last_modified = _now_str()

    db.commit()
    db.refresh(task)
    return _serialize(task)


def reset_stale(db: Session, user_id: str, task_id: str) -> dict | None:
    return update_task(db, user_id, task_id, {})


def reorder_tasks(db: Session, user_id: str, status: str, ordered_ids: list[str]) -> None:
    tasks = db.query(Task).filter(Task.user_id == user_id, Task.status == status).all()
    id_to_order = {task_id: idx for idx, task_id in enumerate(ordered_ids)}
    for task in tasks:
        if task.id in id_to_order:
            task.task_order = id_to_order[task.id]
    db.commit()


def delete_task(db: Session, user_id: str, task_id: str) -> bool:
    task = db.query(Task).filter(Task.id == task_id, Task.user_id == user_id).first()
    if not task:
        return False
    db.delete(task)
    db.commit()
    return True


def tasks_linking(db: Session, user_id: str, note_id: str) -> list[dict]:
    """Tasks that link to a note (shown on the note, v2.4 G4)."""
    tasks = db.query(Task).filter(Task.user_id == user_id).all()
    return [_serialize(t) for t in tasks if note_id in (t.linked_note_ids or [])]
