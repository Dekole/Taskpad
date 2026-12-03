#!/usr/bin/env python3
"""Add sample folders and notes to the local dev database (.dev/dev.db).

Run after signing in once at http://localhost:3000 (scripts/dev-local.sh).
Seeds every user who has no folders yet; never touches the VPS.
"""
import os
import sqlite3
import sys
import uuid
from datetime import datetime, timedelta, timezone

DB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".dev", "dev.db")
if not os.path.exists(DB):
    sys.exit("No .dev/dev.db yet: start scripts/dev-local.sh and sign in first.")

NOTES = {
    "journal": [
        ("2026-10-29", "Older entry.\n\n- one thing\n- another"),
        ("2026-11-05 Career", "## Done\n- Reviewed the **Taskpad** design\n\n## Next\n- Try it on my phone"),
        ("2026-11-19", "## Today\n\nSome **bold** and *italic* text.\n\n- first\n- second\n\n"
                       "| Priority | Task | Due |\n|---|---|---|\n| **High** | Taskpad GUI | 12/05 |\n| Low | Gift list | 12/15 |"),
    ],
    "Scratchpad": [("Groceries", "- milk\n- eggs"), ("Ideas", "Visual MCP? icon + default selector")],
    "skills": [],
}

db = sqlite3.connect(DB)
users = [r[0] for r in db.execute("SELECT id FROM users")]
if not users:
    sys.exit("No users yet: sign in at http://localhost:3000 first.")
base = datetime.now(timezone.utc) - timedelta(days=30)
for user in users:
    if db.execute("SELECT 1 FROM pad WHERE user_id=? AND type='folder'", (user,)).fetchone():
        print(f"{user}: already has folders, skipped")
        continue
    for i, (folder, notes) in enumerate(NOTES.items()):
        fid = str(uuid.uuid4())
        db.execute("INSERT INTO pad (id, user_id, parent_id, type, name, depth, content, metadata_json, last_modified)"
                   " VALUES (?, ?, NULL, 'folder', ?, 1, '', '{}', ?)", (fid, user, folder, base.isoformat()))
        for j, (title, body) in enumerate(notes):
            stamp = (base + timedelta(days=i * 3 + j)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
            db.execute("INSERT INTO pad (id, user_id, parent_id, type, name, depth, content, metadata_json, last_modified)"
                       " VALUES (?, ?, ?, 'note', ?, 2, ?, '{}', ?)",
                       (str(uuid.uuid4()), user, fid, title, f"# {title}\n\n{body}\n", stamp))
    print(f"{user}: seeded {sum(len(n) for n in NOTES.values())} notes in {len(NOTES)} folders")
db.commit()
print("Reload the Taskpad tab.")
