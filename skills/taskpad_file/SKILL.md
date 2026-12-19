---
name: taskpad_file
description: File Peter's Taskpad inbox quick notes into their topics, per the rules note ctx/ctx_taskpadfile. Use when Peter types /taskpad_file (also "/taskpad_file preview" and "/taskpad_file undo {note}"), says "file my inbox", "file my quick notes", or "undo filing of {note}".
---

# /taskpad_file: file the Taskpad inbox (2.4.4)

Use when: Peter says "file my inbox", "/taskpad_file", "/taskpad_file preview", or "undo filing of {note}".

Taskpad MCP tools only (the `taskpad` server). Modes:
- `/taskpad_file` (or "file my inbox"): file everything, then report.
- `/taskpad_file preview`: steps 1-4 only, print the plan, write nothing (no notes, tasks, log, export or vault copy).
- `/taskpad_file undo {note}` (or "undo filing of {note}"): see Undo below.

## Guardrails (always)
- Never call `delete_note` or `delete_folder`. `delete_task` is never used (undo closes tasks instead).
- Only remove text that the Filing log says the filer added (undo), and ticked `- [x]` lines in `AITask - Buy list`.
- Ticks mean nothing to you except those Buy list lines. Never act on any other done or ticked task.
- Never read or file anything inside `_internal/filed`.
- Every task you add: title starts `AITask - ` (green; the Buy list task is `buy`) or `AIFile - ` (gray), `session: "taskpad_file"`, `link` to the topic note.
- Keep Peter's words. File the text as written; when splitting, only drop the parts that belong to another topic, and a leading topic label ("Lesson:", "Journal:").
- If a tool call fails, stop filing that note, leave it in `inbox`, and say so in the report. Log what was already done.

## Run
1. **Rules.** `get_note(folder: "ctx", title: "ctx_taskpadfile")`. Follow its General instructions and Topic filing details. If missing, stop and tell Peter.
2. **Inbox.** `list_notes(folder: "inbox")`, then `get_note` each one. Order oldest first by the title stamp (`YYYYMMDD h:mm AM`, a ` (2)` suffix sorts after the same stamp; a date-only title `YYYYMMDD`, today's note from the Notes page, counts as 12:00 AM that day); notes without a stamp go last, oldest edit first. The stamp is the note's time for journal entries and dated lines.
3. **Plan each note.** Find its topic(s); split it into parts, one per topic; for each part pick the destination and the exact text to add per the topic's row. Use the note's stamp for dates (`YYYY-MM-DD`).
4. **Checks before writing.**
   - Unknown topic (K3): plan the new topic per General instructions (folder, running note, "pending review" rule, `AIFile - New topic "{Topic}"?` gray task).
   - Can't make sense of the note (K4): it stays in `inbox`; plan `AIFile - Review note "{title}"` gray, linked to `inbox/{title}`, unless a task with that title already exists in any status.
   - Tasks (K5): `list_tasks(status: "all")` once. For each planned task, an open (active or backlog) task with the same title, case ignored, is updated (`update_task`, details: old details plus the new line) instead of added.
   - `preview` mode: stop here and print the plan (table: note · part · goes to · exact text · task added/updated). Write nothing.
5. **File each note**, oldest first:
   1. `move_note(folder: "inbox", title: {title}, to_folder: "_internal/filed")` (so Task-topic tasks can link to the original).
   2. For each part, per its topic row:
      - running note: if the folder or note is missing, `create_folder` / `create_note` (title line only, plus the table header for `Health/Weight`), then `append_to_note`;
      - journal: `add_journal(text, at: {stamp})`;
      - ctx fact: `get_note`, insert the line at the end of `## Facts`, `update_note` with the whole content;
      - task: `add_task(title, color, details, session: "taskpad_file", link)` or `update_task` per step 4;
      - Buy list item: get or create `AITask - Buy list` (color `buy`, link `_internal/filed/{title}`), add `- [ ] {item}` to its details with `update_task`.
   3. New topic: add its row to the index and details tables of `ctx/ctx_taskpadfile` (status "pending review") with `update_note`, and add a Change log line.
6. **Buy list ticks (K6).** `get_task` on `AITask - Buy list` (if it exists); drop every `- [x]` / `- [X]` line; `update_task` with the rest. Log each removed line.
7. **Filing log (K7).** Append one block per note to `_internal/filed/Filing log` (create it with `create_note(folder: "_internal/filed", title: "Filing log", content: "Each /taskpad_file run adds blocks here. Undo reads them.")` if missing). Exact format:
   ```
   ### {note title} (filed {run stamp})
   → moved inbox → _internal/filed
   → {folder/note}: "{exact text added}"
   → journal/{YYYY-MM-DD}: "{exact entry text}" at {stamp}
   → created {folder} | created note {folder/note}
   → task added "{title}" (id {id})
   → task updated "{title}" (id {id}): "{exact line added}"
   → topic added "{Topic}" (pending review)
   ```
   A note left in `inbox`: `### {note title} (left in inbox, {run stamp})` plus its `AIFile -` task line.
   Buy list cleanup: `### Buy list ticks ({run stamp})` and one `→ removed "{line}"` per line.
   `{run stamp}` = now, Pacific, `YYYYMMDD h:mm AM`. Use `append_to_note` once per block.
8. **After filing (K8).**
   1. Vault copy (C3): write the rules note's content to `~/projects/default/ai_working/context/ctx_taskpadfile.md`, with this first line added above it: `Read-only copy; the master is Taskpad ctx/ctx_taskpadfile; edits here are overwritten`. Then run `~/projects/default/.sync/sync.sh` (exit 2 = conflict: report it, don't force).
   2. Export (L2): run the `taskpad-notes-sync` skill (writes `~/TaskpadNotes/{folder path}/{note title}.md`).
   3. Commit (L3): `cd ~/TaskpadNotes && git add -A && (git diff --cached --quiet || git commit -q -m "taskpad_file {YYYY-MM-DD HH:MM}: {n} notes filed")`. Never push.
   4. Report in chat, short:
      - `Filed {n} notes.` (or "Nothing in inbox.")
      - New topics (pending your review): names.
      - Tasks made or updated: titles.
      - Left in inbox: titles, and why.
      - Problems, if any.
      - Check: Tasks page `AITask -` / `AIFile -` tasks; log `_internal/filed/Filing log`.

## Undo `{note}`
1. `get_note(folder: "_internal/filed", title: "Filing log")`; take the last `### {note} (filed …)` block that has no later `### undo {note}` block. None: say so and stop.
2. Reverse each line, last first:
   - `→ {folder/note}: "{text}"` / ctx fact: `get_note`, remove exactly that text once (the whole line it added), `update_note`. Text not found: report it, carry on.
   - `→ journal/{date}: …`: remove that entry (the `- {stamp}` line and its indented lines) from the journal note.
   - `→ task added`: `complete_task(id)` (Peter's spec: undo closes its AI tasks).
   - `→ task updated … : "{line}"`: `get_task`, remove that line from details, `update_task`.
   - `→ created …` and `→ topic added …`: keep (never delete); list them in the report so Peter can remove them.
   - `→ moved inbox → _internal/filed` (older blocks say `inbox/filed`; same folder, moved in 2.4.4): `move_note(folder: "_internal/filed", title: {note}, to_folder: "inbox")`.
3. Append `### undo {note} ({run stamp})` with one `→ undone: …` line per reversed line to the Filing log.
4. Then step 8 (vault copy, export, commit `taskpad_file {date time}: undo {note}`) and report what was reversed and anything that could not be.
