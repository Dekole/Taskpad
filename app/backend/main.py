import os
import time
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from dotenv import load_dotenv

from app.routers import auth, tasks, pad
from app.routers import import_csv

load_dotenv()

app = FastAPI(title="Task App API", version="1.0.0")

# Login is a cookie now, so only the app's own page may make credentialed calls.
# In production the page and API share one origin; this matters for local dev.
_origins = [os.getenv("FRONTEND_URL", "http://localhost:3000")]
_origins += [o.strip() for o in os.getenv("CORS_EXTRA_ORIGINS", "").split(",") if o.strip()]

app.add_middleware(
    CORSMiddleware,
    allow_origins=_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router, prefix="/api/auth", tags=["auth"])
app.include_router(tasks.router, prefix="/api/tasks", tags=["tasks"])
app.include_router(import_csv.router, prefix="/api/import/csv", tags=["import"])
app.include_router(pad.router, prefix="/api/pad", tags=["pad"])


@app.on_event("startup")
def startup():
    from app.db.database import init_db
    for attempt in range(10):
        try:
            init_db()
            break
        except Exception as e:
            if attempt == 9:
                raise RuntimeError(f"Could not connect to database after 10 attempts: {e}")
            time.sleep(2)
    _ensure_folders_for_all_users()


def _ensure_folders_for_all_users():
    """2.4.4 F1/F3: create _internal/filed and move inbox/filed into it at deploy, for every
    user (it also runs on each user's first folder listing, so a failure here is only logged)."""
    from app.db.database import SessionLocal
    from app.db.models import User
    from app.services.pad_service import ensure_system_folders
    db = SessionLocal()
    try:
        for (uid,) in db.query(User.id).all():
            ensure_system_folders(db, uid)
    except Exception as e:  # never block startup on this
        db.rollback()
        print(f"startup: ensure_system_folders failed: {e}", flush=True)
    finally:
        db.close()


@app.get("/api/health")
def health():
    return {"status": "ok"}
