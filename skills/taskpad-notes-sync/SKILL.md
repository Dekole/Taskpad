---
name: taskpad-notes-sync
description: Pull all Taskpad notes into local markdown files, one file per note, mirroring the Taskpad folder tree in ~/TaskpadNotes (a local git repo). Use when the user asks to sync, export, pull, or refresh their local copy of Taskpad notes. Also run by /taskpad_file after filing.
---

# Taskpad notes sync (2.4.3 L2; 2.4.4 `_internal/filed`)

One-way mirror: Taskpad → `~/TaskpadNotes/`. Never write local edits back to Taskpad; local
files are overwritten on the next sync. `~/TaskpadNotes` is a local git repo (never pushed).

Layout: `~/TaskpadNotes/{folder path}/{note title}.md`, e.g. `Health/Weight.md`,
`_internal/filed/Filing log.md`, `journal/2026-12-12.md`. A `/` in a note title becomes `-`.

## Steps
1. Target: `~/TaskpadNotes/` (or the place the user names). If it isn't a git repo yet,
   `git init` it (local only). Manifest: `{target}/.taskpad-export.json`
   (`{note id: {"path": "...", "edited": "..."}}`; empty if missing).
2. `list_folders` (the `taskpad` MCP connector), plus `_internal/filed` (list_folders skips
   `_internal`, so add it by name), then `list_notes(folder)` for each folder path.
   Each line gives `[folder] title (id: …) · edited {time}`. Take only notes directly in that
   folder (the `[folder]` matches exactly).
3. For each note: path = `{folder}/{title}.md`. If the manifest has the same id with the same
   path and edit time and the file exists, skip it. Otherwise `get_note(folder, title)` and write
   the file (create folders as needed), with this first line, then a blank line, then the note
   content (the `get_note` body after its `(folder: …)` line):
   `<!-- Taskpad export {ISO 8601 time}. Edits here are overwritten on the next sync. -->`
   If the id had another path before (renamed or moved), delete the old file.
4. Prune: delete every `.md` file under the target (skip `.git/`, `.obsidian/`) that is not
   a path from step 3, then remove empty folders. Write the new manifest.
5. Report briefly: files written, renamed, pruned. (`/taskpad_file` commits afterwards;
   when run alone, commit too: `git add -A && (git diff --cached --quiet || git commit -q -m "taskpad sync {YYYY-MM-DD HH:MM}")`.)

## Notes
- Connector session expired: refresh with ToolSearch once, then retry before giving up.
- This is a snapshot at sync time, not a live view.
