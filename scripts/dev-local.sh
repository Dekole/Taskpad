#!/usr/bin/env bash
# Run Taskpad on this machine without Docker, to try a branch before deploying.
#
#   scripts/dev-local.sh          then open http://localhost:3000 and sign in with Google
#   scripts/dev-seed.py           (in a second terminal) adds sample notes for whoever signed in
#   scripts/dev-mcp.sh            (optional) local MCP server so Claude Code can use these notes
#
# Backend: http://localhost:8080 on a throwaway SQLite file (.dev/dev.db), never the VPS data.
# Frontend: http://localhost:3000 (Vite, reloads on save). Ctrl+C stops both.
# Needs: python3, and secrets/client_secret.json (Google allows the localhost:8080 callback).
# Node is downloaded into .dev/ the first time if it isn't installed.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEV="$ROOT/.dev"
mkdir -p "$DEV"

SECRETS="$ROOT/secrets/client_secret.json"
[ -f "$SECRETS" ] || SECRETS="$(git -C "$ROOT" worktree list | head -1 | awk '{print $1}')/secrets/client_secret.json"
[ -f "$SECRETS" ] || { echo "Missing secrets/client_secret.json" >&2; exit 1; }

# Python
if [ ! -x "$DEV/venv/bin/uvicorn" ]; then
  echo "Setting up Python packages (first run)…"
  python3 -m venv "$DEV/venv"
  "$DEV/venv/bin/pip" install -q -r "$ROOT/app/backend/requirements.txt"
fi

# Node (the Windows npm on WSL's PATH doesn't work here, so require a Linux node)
if ! command -v node >/dev/null 2>&1; then
  NODE_DIR="$DEV/node-v22.12.0-linux-x64"
  if [ ! -x "$NODE_DIR/bin/node" ]; then
    echo "Downloading Node 22 into .dev/ (first run)…"
    curl -fsSL https://nodejs.org/dist/v22.12.0/node-v22.12.0-linux-x64.tar.xz | tar -xJ -C "$DEV"
  fi
  export PATH="$NODE_DIR/bin:$PATH"
fi
if [ ! -d "$ROOT/app/frontend/node_modules/@codemirror" ]; then
  echo "Installing frontend packages (first run)…"
  (cd "$ROOT/app/frontend" && npm install --no-package-lock --no-audit --no-fund)
fi

[ -f "$DEV/session_secret" ] || python3 -c "import secrets; print(secrets.token_urlsafe(48))" > "$DEV/session_secret"

export DATABASE_URL="sqlite:///$DEV/dev.db"
export SESSION_SECRET="$(cat "$DEV/session_secret")"
export FRONTEND_URL="http://localhost:3000"
export GOOGLE_CLIENT_SECRETS_FILE="$SECRETS"
export GOOGLE_REDIRECT_URI="http://localhost:8080/api/auth/callback"
export TASKPAD_SERVICE_TOKEN="local-dev-only"
export OAUTHLIB_INSECURE_TRANSPORT=1   # Google login over plain http://localhost
export VITE_API_URL="http://localhost:8080"

(cd "$ROOT/app/backend" && exec "$DEV/venv/bin/uvicorn" main:app --host 127.0.0.1 --port 8080) &
BACKEND=$!
trap 'kill $BACKEND 2>/dev/null' EXIT

echo
echo "  Open http://localhost:3000 and sign in with Google."
echo "  Sample notes: run scripts/dev-seed.py after signing in."
echo
cd "$ROOT/app/frontend" && npx vite --port 3000 --strictPort
