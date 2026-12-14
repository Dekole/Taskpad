// A task on its own screen (2.4.1 G2-G4). Design: canvas "Taskpad v2.4", task detail.
// Title, due date, color, who added it, linked notes, and a Markdown details area that autosaves.
import { useEffect, useRef, useState } from "react";
import { api, padApi } from "../lib/api";
import { CategoryPicker } from "./CategoryDot";
import { MarkdownEditor } from "./taskpad/MarkdownEditor";

const AUTOSAVE_MS = 1200;
const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#2563eb]";

export function TaskDetail({ taskId, onBack, onChanged, onOpenNote, onUnauthorized }) {
  const [task, setTask] = useState(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("Saved");
  const [noteTitles, setNoteTitles] = useState({});
  const [picker, setPicker] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const timer = useRef(null);
  const pending = useRef(null);

  const fail = (e) => {
    if (e?.status === 401) onUnauthorized?.();
    setError(e.message || String(e));
  };

  useEffect(() => {
    let live = true;
    api.getTask(taskId).then((t) => { if (live) setTask(t); }).catch(fail);
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId]);

  // Titles for linked notes (ids are stored on the task).
  useEffect(() => {
    if (!task) return;
    const missing = (task.linked_note_ids || []).filter((id) => !(id in noteTitles));
    missing.forEach((id) => {
      padApi.getNote(id)
        .then((n) => setNoteTitles((p) => ({ ...p, [id]: n.name })))
        .catch(() => setNoteTitles((p) => ({ ...p, [id]: null })));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.linked_note_ids]);

  const patch = async (body) => {
    try {
      setStatus("Saving…");
      const updated = await api.updateTask(taskId, body);
      setTask((t) => ({ ...updated, details: pending.current ?? updated.details ?? t?.details }));
      onChanged?.(updated);
      setStatus("Saved");
    } catch (e) {
      fail(e);
      setStatus("Save failed");
    }
  };

  const flushDetails = async () => {
    clearTimeout(timer.current);
    if (pending.current === null) return;
    const details = pending.current;
    pending.current = null;
    await patch({ details });
  };

  useEffect(() => () => { clearTimeout(timer.current); if (pending.current !== null) api.updateTask(taskId, { details: pending.current }).catch(() => {}); }, [taskId]);

  const onDetails = (details) => {
    pending.current = details;
    setStatus("Unsaved changes…");
    clearTimeout(timer.current);
    timer.current = setTimeout(flushDetails, AUTOSAVE_MS);
  };

  // Search notes to link (2.4.1 G3).
  useEffect(() => {
    if (!picker || !query.trim()) { setResults([]); return; }
    const t = setTimeout(() => {
      padApi.search(query.trim())
        .then((rows) => setResults(rows.filter((r) => r.type === "note").slice(0, 8)))
        .catch(() => setResults([]));
    }, 250);
    return () => clearTimeout(t);
  }, [query, picker]);

  const link = (note) => {
    const ids = task.linked_note_ids || [];
    if (!ids.includes(note.id)) {
      setNoteTitles((p) => ({ ...p, [note.id]: note.name }));
      patch({ linked_note_ids: [...ids, note.id] });
    }
    setPicker(false);
    setQuery("");
  };
  const unlink = (id) => patch({ linked_note_ids: (task.linked_note_ids || []).filter((x) => x !== id) });

  const back = async () => { await flushDetails(); onBack(); };

  if (error && !task) return <p className="text-sm text-[#b42318]">Couldn&apos;t load the task: {error}</p>;
  if (!task) return <p className="text-sm text-[#6b717a]">Loading task…</p>;

  const done = task.status === "done";
  const byAI = Boolean(task.added_by);

  return (
    <section aria-label="Task detail" className="rounded-[10px] border border-[#e6e8eb] bg-white px-6 pt-4 pb-5 max-[760px]:p-3.5">
      <div className="flex items-center gap-3 border-b border-[#f0f1f3] pb-3">
        <button type="button" onClick={back} aria-label="Close task and show the list"
          className={`rounded-md border border-[#d6d9de] bg-white px-3 py-1.5 text-[14px] text-[#1f2328] hover:bg-[#f6f7f9] ${ring}`}>
          ‹ Tasks
        </button>
        <div className="flex-1" />
        <span role="status" className="text-[13px] text-[#6b717a]">{status}</span>
      </div>

      <div className="flex items-start gap-3 pt-4">
        <input type="checkbox" checked={done} aria-label={done ? "Mark not done" : "Mark done"}
          onChange={() => patch({ status: done ? "active" : "done" })}
          className="mt-2 h-5 w-5 cursor-pointer accent-[#2563eb]" />
        <label htmlFor="td-title" className="sr-only">Task title</label>
        <input id="td-title" defaultValue={task.title} key={task.id}
          onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== task.title) patch({ title: v }); }}
          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
          className={`min-w-0 flex-1 border-0 bg-transparent p-0 text-[24px] font-bold text-[#1f2328] outline-none rounded focus-visible:ring-2 focus-visible:ring-[#bfd3fb] ${done ? "line-through text-[#8b919a]" : ""}`} />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-[14px] text-[#3a3f47]">
        <label className="flex items-center gap-2">
          <span className="text-[#6b717a]">Due</span>
          <input type="date" value={task.due_date || ""} aria-label="Due date"
            onChange={(e) => patch({ due_date: e.target.value })}
            className="rounded border border-[#e6e8eb] px-2 py-0.5 text-[13.5px]" />
        </label>
        <div className="flex items-center gap-2">
          <span className="text-[#6b717a]">Color</span>
          <CategoryPicker value={task.category} onChange={(c) => patch({ category: c })} />
        </div>
        {byAI ? (
          <span title="Added by an AI session"
            className="inline-flex items-center gap-1.5 rounded-full border border-[#ddd0fb] bg-[#f1ebff] px-2.5 py-0.5 text-[13px] text-[#5b21b6]">
            ✦ Added by AI{task.added_by && task.added_by !== "AI" ? ` · ${task.added_by}` : ""}
          </span>
        ) : (
          <span className="text-[13px] text-[#6b717a]">Added by you</span>
        )}
      </div>

      <div className="mt-5">
        <div className="mb-1.5 text-[12px] font-semibold tracking-[0.7px] text-[#6b717a]">LINKED NOTES</div>
        <div className="flex flex-wrap items-center gap-2">
          {(task.linked_note_ids || []).map((id) => (
            <span key={id} className="inline-flex items-center gap-1 rounded-full border border-[#e6e8eb] bg-[#f6f7f9] py-0.5 pl-2.5 pr-1 text-[13.5px]">
              <button type="button" onClick={async () => { await flushDetails(); onOpenNote(id); }}
                disabled={noteTitles[id] === null}
                className={`hover:underline disabled:no-underline disabled:text-[#8b919a] ${ring}`}>
                📄 {noteTitles[id] === null ? "(deleted note)" : noteTitles[id] || "…"}
              </button>
              <button type="button" onClick={() => unlink(id)} aria-label={`Unlink ${noteTitles[id] || "note"}`}
                className={`rounded-full px-1 text-[#6b717a] hover:bg-[#e6e8eb] ${ring}`}>×</button>
            </span>
          ))}
          {!picker && (
            <button type="button" onClick={() => setPicker(true)}
              className={`rounded-full border border-dashed border-[#c4c8ce] px-2.5 py-0.5 text-[13.5px] text-[#2563eb] hover:bg-[#e8eefc] ${ring}`}>
              + Link note
            </button>
          )}
        </div>
        {picker && (
          <div className="mt-2 max-w-[420px] rounded-md border border-[#e6e8eb] p-2">
            <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search notes to link"
              onKeyDown={(e) => { if (e.key === "Escape") { setPicker(false); setQuery(""); } }}
              placeholder="Search notes…"
              className="w-full rounded border border-[#e6e8eb] px-2 py-1 text-[14px] outline-none focus:border-[#2563eb]" />
            <ul className="mt-1">
              {results.map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => link(r)}
                    className={`block w-full truncate rounded px-2 py-1 text-left text-[14px] hover:bg-[#f6f7f9] ${ring}`}>
                    📄 {r.name}
                  </button>
                </li>
              ))}
              {query.trim() && !results.length && <li className="px-2 py-1 text-[13px] text-[#6b717a]">No matching notes.</li>}
            </ul>
          </div>
        )}
      </div>

      <div className="mt-5">
        <div className="mb-1 text-[12px] font-semibold tracking-[0.7px] text-[#6b717a]">DETAILS</div>
        <div className="rounded-md border border-[#f0f1f3] px-2 pt-1">
          <MarkdownEditor docKey={task.id} value={task.details || ""} onChange={onDetails} onSave={flushDetails} />
        </div>
        <p className="mt-1.5 text-[12.5px] text-[#6b717a]">Markdown, formatted as you type, like the notes editor. Autosaves.</p>
      </div>
      {error && <p role="alert" className="mt-2 text-[13px] text-[#b42318]">{error}</p>}
    </section>
  );
}
