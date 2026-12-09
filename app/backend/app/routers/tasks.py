from fastapi import APIRouter, HTTPException, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.auth.session import pad_user_id as current_user_id
from app.db.database import get_db
from app.services import task_service

# Callers: the browser (login session cookie) or the MCP (X-Service-Token + ?user_id=),
# same rule as /api/pad (req 0.2, v2.4 G2). ?user_id= alone is never trusted.
router = APIRouter()


class CreateTaskRequest(BaseModel):
    title: str
    category: str | None = None  # None = last color used (2.4.1 G5)
    due_date: str = ""
    notes: str = ""
    added_by: str | None = None
    linked_note_ids: list[str] = []


class UpdateTaskRequest(BaseModel):
    title: str | None = None
    category: str | None = None
    due_date: str | None = None
    status: str | None = None
    never_stale: bool | None = None
    notes: str | None = None
    linked_note_ids: list[str] | None = None


class ReorderRequest(BaseModel):
    status: str
    ordered_ids: list[str]


@router.get("")
def get_tasks(db: Session = Depends(get_db), user_id: str = Depends(current_user_id)):
    return task_service.get_all_tasks(db, user_id)


@router.post("")
def create_task(body: CreateTaskRequest, db: Session = Depends(get_db), user_id: str = Depends(current_user_id)):
    return task_service.create_task(db, user_id, body.title, body.category, body.due_date,
                                    body.notes, body.added_by, body.linked_note_ids)


@router.get("/last-color")
def get_last_color(db: Session = Depends(get_db), user_id: str = Depends(current_user_id)):
    return {"color": task_service.last_color(db, user_id)}


@router.get("/linked/{note_id}")
def linked_tasks(note_id: str, db: Session = Depends(get_db), user_id: str = Depends(current_user_id)):
    return task_service.tasks_linking(db, user_id, note_id)


@router.get("/{task_id}")
def get_task(task_id: str, db: Session = Depends(get_db), user_id: str = Depends(current_user_id)):
    task = task_service.get_task(db, user_id, task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    return task


@router.patch("/{task_id}")
def update_task(task_id: str, body: UpdateTaskRequest, db: Session = Depends(get_db), user_id: str = Depends(current_user_id)):
    updates = body.model_dump(exclude_none=True)
    task = task_service.update_task(db, user_id, task_id, updates)
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    return task


@router.post("/{task_id}/reset-stale")
def reset_stale(task_id: str, db: Session = Depends(get_db), user_id: str = Depends(current_user_id)):
    task = task_service.reset_stale(db, user_id, task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    return task


@router.post("/reorder")
def reorder(body: ReorderRequest, db: Session = Depends(get_db), user_id: str = Depends(current_user_id)):
    task_service.reorder_tasks(db, user_id, body.status, body.ordered_ids)
    return {"status": "ok"}


@router.delete("/{task_id}")
def delete_task(task_id: str, db: Session = Depends(get_db), user_id: str = Depends(current_user_id)):
    deleted = task_service.delete_task(db, user_id, task_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Task not found")
    return {"status": "deleted"}
