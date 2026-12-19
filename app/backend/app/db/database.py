import os
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import sessionmaker, DeclarativeBase

DATABASE_URL = os.getenv("DATABASE_URL", "postgresql://taskapp:dekoletaskapp@db:5432/taskapp")

engine = create_engine(DATABASE_URL)
SessionLocal = sessionmaker(bind=engine)


class Base(DeclarativeBase):
    pass


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


# Columns renamed after a table already existed in production (2.4.3 R1).
# Runs before ADDED_COLUMNS so the new name is never added as an empty column.
RENAMED_COLUMNS = [
    ("tasks", "notes", "details"),
]

# Columns added after a table already existed in production. create_all() only
# creates missing tables, never missing columns, so add them here (idempotent).
ADDED_COLUMNS = [
    ("pad", "deleted_at", "VARCHAR"),
    ("users", "last_task_color", "VARCHAR"),
    ("tasks", "details", "TEXT DEFAULT ''"),
    ("tasks", "added_by", "VARCHAR"),
    ("tasks", "linked_note_ids", "JSONB" if engine.dialect.name == "postgresql" else "JSON"),
    ("tasks", "done_at", "VARCHAR"),
]


def init_db():
    from app.db import models  # noqa: ensure models are registered
    Base.metadata.create_all(bind=engine)
    with engine.begin() as conn:
        inspector = inspect(conn)
        for table, old, new in RENAMED_COLUMNS:
            existing = {c["name"] for c in inspector.get_columns(table)}
            if old in existing and new not in existing:
                conn.execute(text(f"ALTER TABLE {table} RENAME COLUMN {old} TO {new}"))
        inspector = inspect(conn)
        for table, column, sql_type in ADDED_COLUMNS:
            existing = {c["name"] for c in inspector.get_columns(table)}
            if column not in existing:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {sql_type}"))
