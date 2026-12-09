// "Linked tasks" under a note (2.4.1 G3): tasks that link to it, tick to finish, add one.
import { useEffect, useState } from "react";
import { api } from "../../lib/api";

const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#2563eb]";

export function LinkedTasks({ noteId, onOpenTask }) {
  const [tasks, setTasks] = useState([]);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    setTasks([]);
    api.linkedTasks(noteId).then((t) => live && setTasks(t)).catch(() => {});
    return () => { live = false; };
  }, [noteId]);

  const toggle = async (t) => {
    try {
      const updated = await api.updateTask(t.id, { status: t.status === "done" ? "active" : "done" });
      setTasks((prev) => prev.map((x) => (x.id === t.id ? updated : x)));
    } catch (e) { setError(e.message); }
  };

  const add = async () => {
    const title = draft.trim();
    if (!title) return;
    try {
      const created = await api.createTask({ title, linked_note_ids: [noteId] });
      setTasks((prev) => [...prev, created]);
      setDraft("");
    } catch (e) { setError(e.message); }
  };

  return (
    <div className="mt-3 border-t border-[#f0f1f3] pt-3">
      <div className="mb-1.5 text-[12px] font-semibold tracking-[0.7px] text-[#6b717a]">LINKED TASKS</div>
      <ul>
        {tasks.map((t) => {
          const done = t.status === "done";
          return (
            <li key={t.id} className="flex items-center gap-2 py-0.5">
              <input type="checkbox" checked={done} onChange={() => toggle(t)}
                aria-label={done ? `Mark ${t.title} not done` : `Mark ${t.title} done`}
                className="h-[15px] w-[15px] cursor-pointer accent-[#2563eb]" />
              <button type="button" onClick={() => onOpenTask?.(t.id)}
                className={`min-w-0 truncate text-left text-[14.5px] hover:underline ${ring} ${done ? "text-[#8b919a] line-through" : "text-[#1f2328]"}`}>
                {t.title}
              </button>
            </li>
          );
        })}
      </ul>
      <div className="mt-1.5 flex items-center gap-2">
        <label htmlFor={`lt-${noteId}`} className="sr-only">New task linked to this note</label>
        <input id={`lt-${noteId}`} value={draft} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
          placeholder="Add a task for this note…"
          className="min-w-0 flex-1 rounded-md border border-[#e6e8eb] px-2.5 py-1 text-[14px] outline-none focus:border-[#2563eb]" />
        <button type="button" onClick={add} disabled={!draft.trim()}
          className={`rounded-md border border-[#d6d9de] bg-white px-3 py-1 text-[14px] text-[#2563eb] hover:bg-[#e8eefc] disabled:opacity-50 ${ring}`}>
          Add
        </button>
      </div>
      {error && <p role="alert" className="mt-1 text-[13px] text-[#b42318]">{error}</p>}
    </div>
  );
}
