import os
import time
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from dotenv import load_dotenv

from app.routers import auth, tasks, pad, todo_ai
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
app.include_router(todo_ai.router, prefix="/api/todo-ai", tags=["todo-ai"])


@app.on_event("startup")
def startup():
    from app.db.database import init_db
    for attempt in range(10):
        try:
            init_db()
            return
        except Exception as e:
            if attempt == 9:
                raise RuntimeError(f"Could not connect to database after 10 attempts: {e}")
            time.sleep(2)


@app.get("/api/health")
def health():
    return {"status": "ok"}
