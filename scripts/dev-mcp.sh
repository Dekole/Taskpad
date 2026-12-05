#!/usr/bin/env bash
# Run the Taskpad MCP server locally against the local backend from dev-local.sh,
# so Claude Code can talk to your local notes (never the VPS).
#
#   1. scripts/dev-local.sh            (terminal 1) and sign in once at http://localhost:3000
#   2. scripts/dev-mcp.sh              (terminal 2) prints the `claude mcp add` line to run once
#   3. In a NEW Claude Code session:   "list my taskpad-local projects", "save a note to Scratchpad"
#      then reload http://localhost:3000 to see the change.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEV="$ROOT/.dev"
[ -f "$DEV/dev.db" ] || { echo "Start scripts/dev-local.sh and sign in first." >&2; exit 1; }

if ! command -v node >/dev/null 2>&1; then
  export PATH="$DEV/node-v22.12.0-linux-x64/bin:$PATH"
fi
command -v node >/dev/null || { echo "Run scripts/dev-local.sh once first (it installs Node)." >&2; exit 1; }

cd "$ROOT/mcp"
if [ ! -d node_modules/@modelcontextprotocol ]; then
  echo "Installing MCP packages (first run)…"
  npm install --no-package-lock --no-audit --no-fund
fi
npm run build --silent

USER_ID="$(python3 -c "import sqlite3,sys; r=sqlite3.connect(sys.argv[1]).execute('SELECT id FROM users LIMIT 1').fetchone(); print(r[0] if r else '')" "$DEV/dev.db")"
[ -n "$USER_ID" ] || { echo "No user yet: sign in at http://localhost:3000 first." >&2; exit 1; }

[ -f "$DEV/mcp_token" ] || python3 -c "import secrets; print(secrets.token_urlsafe(24))" > "$DEV/mcp_token"
TOKEN="$(cat "$DEV/mcp_token")"

echo
echo "  Local MCP: http://localhost:3003/mcp  (notes of the user who signed in locally)"
echo "  Connect Claude Code once (user scope, so any folder works):"
echo "    claude mcp add --scope user --transport http taskpad-local http://localhost:3003/mcp --header \"Authorization: Bearer $TOKEN\""
echo "  Then open a new Claude Code session and ask it to use taskpad-local."
echo

PORT=3003 \
MCP_AUTH_TOKEN="$TOKEN" \
MCP_JWT_SECRET="local-dev-only-$(cat "$DEV/session_secret")" \
PUBLIC_BASE_URL="http://localhost:3003" \
OAUTH_DIR="$DEV/oauth" \
TASKPAD_API_URL="http://localhost:8080/api" \
TASKPAD_SERVICE_TOKEN="local-dev-only" \
TASKPAD_USER_ID="$USER_ID" \
exec node dist/index.js
