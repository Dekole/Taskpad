// The Taskpad view: folders + notes on the left, the note editor on the right.
// Requirement numbers refer to projects/taskpad/Requirements_Taskpad.md (v2.2).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { padApi } from "../../lib/api";
import {
  childFolders, defaultFolder, dropError, entryDateLabel, filedFolder, folderPath, inboxFolder,
  joinTitleLine, moveTargets, resolveUniqueName, sortNotes, splitTitleLine, stampNow, subtreeIds,
  todayStamp, treeFolders,
} from "../../lib/notes";
import { DeleteFolderDialog, MoveDialog } from "./Dialogs";
import { FolderPane } from "./FolderPane";
import { LinkedTasks } from "./LinkedTasks";
import { MarkdownEditor } from "./MarkdownEditor";

const AUTOSAVE_MS = 1200; // 6.2
const TOAST_MS = 6000; // 3.2
const LAST_OPEN_KEY = "taskpad_last_open"; // 6.5

const timeLabel = (d = new Date()) =>
  d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

function draftFrom(note, folderId) {
  const { body, hadTitleLine } = splitTitleLine(note.name, note.content);
  return { id: note.id, key: note.id, folderId, name: note.name, body, hadTitleLine, base: note.last_modified };
}

// 2.4.4 N1/N3: a note that isn't saved yet. It's created on the first edit, so an
// untouched one leaves no note behind. `key` stays the same once it gets an id.
let newCount = 0;
function newDraft(folderId, name) {
  newCount += 1;
  return { id: null, key: `new-${newCount}`, folderId, name, body: "", hadTitleLine: true, base: null };
}

function SaveStatus({ status }) {
  const [dot, text] = {
    idle: ["#16a34a", "Saved"],
    saved: ["#16a34a", `Saved · ${status.at}`],
    refreshed: ["#16a34a", `Refreshed · ${status.at}`],
    dirty: ["#d97706", "Unsaved changes…"],
    saving: ["#2563eb", "Saving…"],
    error: ["#dc2626", status.message || "Save failed"],
    conflict: ["#dc2626", "Changed elsewhere"],
  }[status.kind];
  return (
    <div role="status" aria-live="polite"
      className={`flex items-center gap-1.5 whitespace-nowrap text-[13.5px] ${
        status.kind === "error" || status.kind === "conflict" ? "text-[#b42318]" : "text-[#6b717a]"}`}>
      <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: dot }} />
      {text}
    </div>
  );
}

// The whole tree: folders from the outline, then each folder's notes (with content).
async function loadAll() {
  const rows = await padApi.outline();
  const all = treeFolders(rows.filter((r) => r.type === "folder"));
  const lists = await Promise.all(all.map((f) => padApi.listNotes(f.id)));
  return { all, byFolder: Object.fromEntries(all.map((f, i) => [f.id, sortNotes(lists[i])])) };
}

const ancestorsOf = (folders, id) => {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out = [];
  for (let cur = byId.get(id); cur; cur = byId.get(cur.parent_id)) out.push(cur.id);
  return out;
};

export function TaskpadView({ onUnauthorized, onOpenTask, openNoteRequest }) {
  const [folders, setFolders] = useState([]);
  const [notesByFolder, setNotesByFolder] = useState({});
  const [openFolderId, setOpenFolderId] = useState(null);
  const [expanded, setExpanded] = useState(() => new Set());
  const [draft, setDraft] = useState(null);
  const [editorKey, setEditorKey] = useState(0);
  const [status, setStatus] = useState({ kind: "idle" });
  const [conflict, setConflict] = useState(null);
  const [toast, setToast] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [paneOpen, setPaneOpen] = useState(false); // mobile drawer (2.8)
  const [creatingFolder, setCreatingFolder] = useState(null); // { parentId } (2.10, A3)
  const [renamingId, setRenamingId] = useState(null);
  const [moveDlg, setMoveDlg] = useState(null); // { kind, id, name, parentId }
  const [deleteDlg, setDeleteDlg] = useState(null); // { folder, notes, folders }

  // Refs mirror state for the async save logic, so it never reads stale values.
  const draftRef = useRef(null);
  const notesRef = useRef({});
  const dirtyRef = useRef(false);
  const conflictRef = useRef(null);
  const savingRef = useRef(null);
  const timerRef = useRef(null);
  const toastTimerRef = useRef(null);
  const editorRef = useRef(null);
  const titleRef = useRef(null);
  const focusAfterOpen = useRef(null);

  const setDraftBoth = (d) => { draftRef.current = d; setDraft(d); };
  const foldersRef = useRef([]);
  foldersRef.current = folders;
  const setNotesBoth = (updater) => {
    setNotesByFolder((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      notesRef.current = next;
      return next;
    });
  };
  const setConflictBoth = (c) => { conflictRef.current = c; setConflict(c); };

  const handleError = useCallback((e) => {
    if (e?.status === 401) onUnauthorized?.();
    return e;
  }, [onUnauthorized]);

  const replaceNote = (folderId, note) => {
    setNotesBoth((prev) => ({
      ...prev,
      [folderId]: sortNotes((prev[folderId] || []).map((n) => (n.id === note.id ? note : n))),
    }));
  };

  // ---- Saving (6.2-6.4, 6.7, 4.3, 4.4) ----

  const save = useCallback(async ({ force = false } = {}) => {
    clearTimeout(timerRef.current);
    while (savingRef.current) await savingRef.current; // one save at a time
    const d = draftRef.current;
    if (!d || (!dirtyRef.current && !force)) return true;
    if (conflictRef.current && !force) return false;

    const siblings = (notesRef.current[d.folderId] || []).filter((n) => n.id !== d.id);
    const wanted = d.name.trim() || "Untitled";
    const name = resolveUniqueName(siblings.map((n) => n.name), wanted);
    const content = joinTitleLine(name, d.body, d.hadTitleLine);

    dirtyRef.current = false;
    setStatus({ kind: "saving" });
    const run = (async () => {
      try {
        let updated;
        if (d.id) {
          updated = await padApi.updateNote(d.id, { name, content, expected_last_modified: d.base });
          replaceNote(d.folderId, updated);
        } else {
          // First edit of a new note (2.4.4 N1/N3): create it now.
          updated = await padApi.createNote(d.folderId, name, content);
          setNotesBoth((prev) => ({ ...prev, [d.folderId]: sortNotes([...(prev[d.folderId] || []), updated]) }));
          localStorage.setItem(LAST_OPEN_KEY, JSON.stringify({ folderId: d.folderId, noteId: updated.id }));
        }
        const cur = draftRef.current;
        if (cur && cur.key === d.key) {
          const renamed = name !== d.name && cur.name === d.name;
          setDraftBoth({ ...cur, id: updated.id, base: updated.last_modified, ...(renamed ? { name } : {}) });
        }
        setStatus(dirtyRef.current ? { kind: "dirty" } : { kind: "saved", at: timeLabel() });
        return true;
      } catch (e) {
        handleError(e);
        dirtyRef.current = true;
        if (e.status === 409) {
          setConflictBoth(e.body?.current || null);
          setStatus({ kind: "conflict" });
        } else {
          setStatus({ kind: "error", message: `Save failed: ${e.message}` });
        }
        return false;
      } finally {
        savingRef.current = null;
      }
    })();
    savingRef.current = run;
    return run;
  }, [handleError]);

  const markDirty = (patch) => {
    const d = draftRef.current;
    if (!d) return;
    setDraftBoth({ ...d, ...patch });
    dirtyRef.current = true;
    if (!conflictRef.current) setStatus({ kind: "dirty" });
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => save(), AUTOSAVE_MS);
  };

  // ---- Opening notes ----

  // note: a saved note, a newDraft(), or null.
  const showNote = (note, folderId, { focus } = {}) => {
    clearTimeout(timerRef.current);
    dirtyRef.current = false;
    setConflictBoth(null);
    setDraftBoth(note ? (note.key ? note : draftFrom(note, folderId)) : null);
    setEditorKey((k) => k + 1);
    setStatus({ kind: "idle" });
    setOpenFolderId(folderId);
    focusAfterOpen.current = focus || null;
    if (folderId) setExpanded((prev) => new Set([...prev, ...ancestorsOf(foldersRef.current, folderId)]));
    if (!note || note.id) localStorage.setItem(LAST_OPEN_KEY, JSON.stringify({ folderId, noteId: note?.id || null }));
  };

  // Flush the current note first (6.2); stay put if that save fails.
  const openNote = async (note, folderId, opts) => {
    if (draftRef.current && draftRef.current.id === note?.id) { setPaneOpen(false); return; }
    if (!(await save())) return;
    showNote(note, folderId, opts);
    setPaneOpen(false);
  };

  useEffect(() => {
    // Wait for the editor to exist: the first note is chosen while "Loading notes…" shows (N1).
    if (!focusAfterOpen.current || !draft || loading) return;
    const where = focusAfterOpen.current;
    focusAfterOpen.current = null;
    // Next tick: a freshly mounted editor may still be replaced (React dev double mount).
    setTimeout(() => {
      if (where === "body") editorRef.current?.focusEnd();
      if (where === "title") { titleRef.current?.focus(); titleRef.current?.select(); }
    }, 0);
  }, [editorKey, draft, loading]);

  // ---- Initial load (6.5) ----

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { all, byFolder } = await loadAll();
        if (cancelled) return;
        setFolders(all);
        setNotesBoth(byFolder);

        // 2.4.4 N1: open today's inbox note (title YYYYMMDD, Pacific), ready to write.
        const inbox = inboxFolder(all);
        if (inbox) {
          const title = todayStamp();
          const today = (byFolder[inbox.id] || []).find((n) => n.name === title);
          setExpanded(new Set([inbox.id]));
          showNote(today || newDraft(inbox.id, title), inbox.id, { focus: "body" });
          return;
        }
        let last = null;
        try { last = JSON.parse(localStorage.getItem(LAST_OPEN_KEY) || "null"); } catch { /* ignore */ }
        let folder = all.find((f) => f.id === last?.folderId) || defaultFolder(all);
        if (!folder) { setLoading(false); return; }
        const notes = byFolder[folder.id] || [];
        const note = notes.find((n) => n.id === last?.noteId) || notes[0] || null;
        setExpanded(new Set(ancestorsOf(all, folder.id)));
        showNote(note, folder.id);
      } catch (e) {
        handleError(e);
        if (!cancelled) setLoadError(e.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Save before the tab closes or the page is hidden (best effort).
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === "hidden") save(); };
    const onUnload = (e) => {
      if (dirtyRef.current) { save(); e.preventDefault(); e.returnValue = ""; }
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("beforeunload", onUnload);
      clearTimeout(timerRef.current);
      clearTimeout(toastTimerRef.current);
    };
  }, [save]);

  // ---- Folder actions (2.4, 3.1) ----

  const onFolderClick = async (folder) => {
    if (folder.id === openFolderId) {
      setExpanded((prev) => {
        const next = new Set(prev);
        next.has(folder.id) ? next.delete(folder.id) : next.add(folder.id);
        return next;
      });
      return;
    }
    if (!(await save())) return;
    setExpanded((prev) => new Set(prev).add(folder.id));
    const latest = (notesRef.current[folder.id] || [])[0] || null;
    showNote(latest, folder.id);
    if (latest) setPaneOpen(false);
  };

  // 2.4.4 N3: "+" opens a new note titled with the stamp, selected so typing replaces it.
  // It's saved on the first edit (title or body).
  const onCreate = async (folder) => {
    if (!(await save())) return;
    const notes = notesRef.current[folder.id] || [];
    const name = resolveUniqueName(notes.map((n) => n.name), stampNow());
    setExpanded((prev) => new Set(prev).add(folder.id));
    showNote(newDraft(folder.id, name), folder.id, { focus: "title" });
    setPaneOpen(false);
  };

  // ---- New folder (2.10) ----

  const startFolder = (parentId = null) => {
    setCreatingFolder({ parentId });
    setPaneOpen(true);
    if (parentId) setExpanded((prev) => new Set(prev).add(parentId));
  };

  const onCreateFolder = async (raw, parentId = null) => {
    // "_" folders are hidden (2.2), so strip a leading underscore.
    const wanted = raw.trim().replace(/^_+/, "").trim();
    if (!wanted) return false;
    if (!(await save())) return false;
    const name = resolveUniqueName(childFolders(folders, parentId).map((f) => f.name), wanted);
    try {
      const created = await padApi.createFolder(name, parentId);
      setFolders((prev) => [...prev, created]);
      setNotesBoth((prev) => ({ ...prev, [created.id]: [] }));
      setExpanded((prev) => new Set(prev).add(created.id));
      showNote(null, created.id);
      return true;
    } catch (e) {
      handleError(e);
      setStatus({ kind: "error", message: `Couldn't create folder: ${e.message}` });
      return false;
    }
  };

  // ---- Folder menu: subfolder, move, rename, delete (2.4.1 A3, B2) ----

  // Reload the tree after a move; keep the open note (it may now be in another folder).
  const reloadTree = async () => {
    const { all, byFolder } = await loadAll();
    setFolders(all);
    setNotesBoth(byFolder);
    const d = draftRef.current;
    if (d && d.id) {
      const fid = Object.keys(byFolder).find((k) => byFolder[k].some((n) => n.id === d.id));
      if (fid && fid !== d.folderId) {
        setDraftBoth({ ...d, folderId: fid });
        setOpenFolderId(fid);
        setExpanded((prev) => new Set([...prev, ...ancestorsOf(all, fid)]));
      }
    }
  };

  const onFolderAction = (key, folder) => {
    if (key === "subfolder") startFolder(folder.id);
    if (key === "rename") setRenamingId(folder.id);
    if (key === "move") setMoveDlg({ kind: "folder", id: folder.id, name: folder.name, parentId: folder.parent_id || null });
    if (key === "delete") {
      const ids = subtreeIds(folders, folder.id);
      const notes = ids.reduce((sum, id) => sum + (notesRef.current[id] || []).length, 0);
      setDeleteDlg({ folder, notes, folders: ids.length - 1 });
    }
  };

  const onRename = async (folder, raw) => {
    const wanted = raw.trim().replace(/^_+/, "").trim();
    if (!wanted) return false;
    const siblings = childFolders(folders, folder.parent_id || null).filter((f) => f.id !== folder.id);
    const name = resolveUniqueName(siblings.map((f) => f.name), wanted);
    try {
      const updated = await padApi.rename(folder.id, name);
      setFolders((prev) => prev.map((f) => (f.id === folder.id ? { ...f, name: updated.name } : f)));
      return true;
    } catch (e) {
      handleError(e);
      setStatus({ kind: "error", message: `Couldn't rename: ${e.message}` });
      return false;
    }
  };

  const startMoveNote = () => {
    const d = draftRef.current;
    if (d) setMoveDlg({ kind: "note", id: d.id, name: d.name || "Untitled", parentId: d.folderId });
  };

  // Returns an error message, or null when done.
  const onMove = async (targetId) => {
    const m = moveDlg;
    if (m.kind === "note" && draftRef.current?.id === m.id && !(await save())) return "Save the note first.";
    try {
      await padApi.move(m.id, targetId);
    } catch (e) {
      handleError(e);
      return e.message;
    }
    setMoveDlg(null);
    try {
      await reloadTree();
      if (targetId) setExpanded((prev) => new Set([...prev, targetId]));
    } catch (e) {
      handleError(e);
    }
    return null;
  };

  const onDeleteFolder = async () => {
    const { folder } = deleteDlg;
    const ids = new Set(subtreeIds(folders, folder.id));
    if (draftRef.current && ids.has(draftRef.current.folderId) && !(await save())) return "Save the open note first.";
    try {
      await padApi.deleteFolder(folder.id);
    } catch (e) {
      handleError(e);
      return e.message;
    }
    setDeleteDlg(null);
    setFolders((prev) => prev.filter((f) => !ids.has(f.id)));
    setNotesBoth((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => !ids.has(k))));
    if (draftRef.current && ids.has(draftRef.current.folderId)) {
      dirtyRef.current = false;
      showNote(null, folder.parent_id || null);
    }
    return null;
  };

  // 2.4.4 N7: drag and drop in the tree. item: { kind, id, parentId }; targetId null = top level.
  // Same checks and error text as the Move dialog; the server checks again.
  const onDrop = async (item, targetId) => {
    const why = dropError(folders, notesRef.current, item, targetId);
    if (why) { setStatus({ kind: "error", message: `Can't move there: ${why}` }); return; }
    if (item.kind === "note" && draftRef.current?.id === item.id && !(await save())) return;
    try {
      await padApi.move(item.id, targetId);
      await reloadTree();
      if (targetId) setExpanded((prev) => new Set([...prev, targetId]));
      setStatus({ kind: "saved", at: timeLabel() });
    } catch (e) {
      handleError(e);
      setStatus({ kind: "error", message: `Couldn't move: ${e.message}` });
    }
  };

  // 2.4.4 N8: Archive an inbox note into _internal/filed, with the Undo toast.
  const onArchive = async () => {
    const d = draftRef.current;
    const filed = filedFolder(foldersRef.current);
    if (!d?.id || !filed) return;
    if (!(await save())) return;
    const list = notesRef.current[d.folderId] || [];
    const index = list.findIndex((n) => n.id === d.id);
    const note = list[index];
    try {
      await padApi.move(d.id, filed.id);
    } catch (e) {
      handleError(e);
      setStatus({ kind: "error", message: `Couldn't archive: ${e.message}` });
      return;
    }
    const moved = { ...note, parent_id: filed.id };
    const remaining = list.filter((n) => n.id !== d.id);
    setNotesBoth((prev) => ({
      ...prev, [d.folderId]: remaining, [filed.id]: sortNotes([...(prev[filed.id] || []), moved]),
    }));
    showNote(remaining[index] || remaining[index - 1] || null, d.folderId);
    clearTimeout(toastTimerRef.current);
    setToast({ kind: "archive", note: moved, folderId: d.folderId, filedId: filed.id });
    toastTimerRef.current = setTimeout(() => setToast(null), TOAST_MS);
  };

  // Open a note asked for from elsewhere (a task's linked note, 2.4.1 G3).
  useEffect(() => {
    if (!openNoteRequest || loading) return;
    const byFolder = notesRef.current;
    const fid = Object.keys(byFolder).find((k) => byFolder[k].some((n) => n.id === openNoteRequest.id));
    if (!fid) return;
    setExpanded((prev) => new Set([...prev, ...ancestorsOf(folders, fid)]));
    openNote(byFolder[fid].find((n) => n.id === openNoteRequest.id), fid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openNoteRequest, loading]);

  // ---- Delete + Undo (3.2, 3.3) ----

  const onDeleteNote = async (note) => {
    const folderId = Object.keys(notesRef.current).find((fid) =>
      notesRef.current[fid].some((n) => n.id === note.id));
    const wasCurrent = draftRef.current?.id === note.id;
    if (wasCurrent && !(await save())) return; // so Undo brings back the latest text
    const list = notesRef.current[folderId] || [];
    const index = list.findIndex((n) => n.id === note.id);
    try {
      await padApi.deleteNote(note.id);
    } catch (e) {
      handleError(e);
      setStatus({ kind: "error", message: `Couldn't delete: ${e.message}` });
      return;
    }
    const remaining = list.filter((n) => n.id !== note.id);
    setNotesBoth((prev) => ({ ...prev, [folderId]: remaining }));
    if (wasCurrent) showNote(remaining[index] || remaining[index - 1] || null, folderId);

    clearTimeout(toastTimerRef.current);
    setToast({ note: list[index], folderId, wasCurrent });
    toastTimerRef.current = setTimeout(() => setToast(null), TOAST_MS);
  };

  const onUndo = async () => {
    const t = toast;
    if (!t) return;
    clearTimeout(toastTimerRef.current);
    setToast(null);
    if (t.kind === "archive") {
      try {
        await padApi.move(t.note.id, t.folderId);
        await reloadTree();
        const back = (notesRef.current[t.folderId] || []).find((n) => n.id === t.note.id);
        if (back && (await save())) showNote(back, t.folderId);
      } catch (e) {
        handleError(e);
        setStatus({ kind: "error", message: `Couldn't undo: ${e.message}` });
      }
      return;
    }
    try {
      const restored = await padApi.restoreNote(t.note.id);
      setNotesBoth((prev) => ({ ...prev, [t.folderId]: sortNotes([...(prev[t.folderId] || []), restored]) }));
      if (t.wasCurrent && (await save())) showNote(restored, t.folderId);
    } catch (e) {
      handleError(e);
      setStatus({ kind: "error", message: `Couldn't undo: ${e.message}` });
    }
  };

  // ---- Toolbar (4.1, 6.3) ----

  const folderNotes = draft ? notesByFolder[draft.folderId] || [] : [];
  // Arrows and "N of M" run oldest -> newest: ‹ is the previous (older) entry.
  const chronological = useMemo(() => [...folderNotes].reverse(), [folderNotes]);
  const position = draft ? chronological.findIndex((n) => n.id === draft.id) : -1;
  const folderName = folders.find((f) => f.id === (draft?.folderId || openFolderId))?.name || "";
  const inInbox = !!draft && draft.folderId === inboxFolder(folders)?.id && !!filedFolder(folders);

  const onRefresh = async () => {
    const d = draftRef.current;
    if (!d) return;
    clearTimeout(timerRef.current);
    while (savingRef.current) await savingRef.current; // one save at a time
    try {
      const fresh = await padApi.getNote(d.id);
      replaceNote(d.folderId, fresh);
      dirtyRef.current = false;
      setConflictBoth(null);
      setDraftBoth(draftFrom(fresh, d.folderId));
      setEditorKey((k) => k + 1);
      setStatus({ kind: "refreshed", at: timeLabel() });
    } catch (e) {
      handleError(e);
      setStatus({ kind: "error", message: `Refresh failed: ${e.message}` });
    }
  };

  const onKeepMine = async () => {
    const current = conflictRef.current;
    const d = draftRef.current;
    if (!d) return;
    setDraftBoth({ ...d, base: current?.last_modified ?? d.base });
    setConflictBoth(null);
    dirtyRef.current = true;
    await save({ force: true });
  };

  const onReloadTheirs = () => {
    const current = conflictRef.current;
    const d = draftRef.current;
    if (!current || !d) return onRefresh();
    replaceNote(d.folderId, current);
    dirtyRef.current = false;
    setConflictBoth(null);
    setDraftBoth(draftFrom(current, d.folderId));
    setEditorKey((k) => k + 1);
    setStatus({ kind: "refreshed", at: timeLabel() });
  };

  // ---- Render (visual design: Claude Design canvas "Taskpad") ----

  const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#2563eb]";
  const outlineBtn = `rounded-md border border-[#d6d9de] bg-white px-[13px] py-1.5 text-[14.5px] text-[#1f2328] hover:bg-[#f6f7f9] disabled:opacity-50 disabled:cursor-not-allowed ${ring}`;
  const arrowBtn = `h-8 w-8 rounded-md border border-[#e6e8eb] bg-white p-0 text-[18px] leading-none text-[#1f2328] disabled:text-[#c4c8ce] disabled:cursor-default ${ring}`;
  const card = "rounded-[10px] border border-[#e6e8eb] bg-white";

  const page = (children) => (
    <main className="mx-auto max-w-[1180px] px-4 pt-5 pb-[60px] max-[760px]:px-3 max-[760px]:pt-3.5 max-[760px]:pb-10">
      {children}
    </main>
  );
  if (loading) return page(<p className="text-sm text-[#6b717a]">Loading notes…</p>);
  if (loadError) return page(<p className="text-sm text-[#b42318]">Couldn&apos;t load notes: {loadError}</p>);

  const pathText = folderPath(folders, draft?.folderId || openFolderId).join(" / ") || folderName;
  const crumb = draft && position >= 0
    ? `${pathText} · ${position + 1} of ${chronological.length}`
    : pathText ? `${pathText} · empty` : "";

  return page(
    <>
      <div className="flex items-start gap-5 max-[760px]:flex-col max-[760px]:gap-3">
        {/* Sidebar card. On phones it opens inline above the note via "☰ Notes" (2.8). */}
        <nav
          id="taskpad-folders"
          aria-label="Folders and notes"
          className={`${card} flex-none w-[260px] sticky top-3 max-h-[calc(100vh-24px)] overflow-y-auto px-2 py-2.5
            max-[760px]:static max-[760px]:w-auto max-[760px]:self-stretch max-[760px]:max-h-[60vh]
            ${paneOpen ? "" : "max-[760px]:hidden"}`}
        >
          <FolderPane
            folders={folders}
            notesByFolder={notesByFolder}
            openFolderId={openFolderId}
            expanded={expanded}
            currentId={draft?.id}
            creatingFolder={creatingFolder}
            renamingId={renamingId}
            onStartFolder={startFolder}
            onCreateFolder={onCreateFolder}
            onCancelFolder={() => setCreatingFolder(null)}
            onFolderAction={onFolderAction}
            onRename={onRename}
            onCancelRename={() => setRenamingId(null)}
            onFolderClick={onFolderClick}
            onCreate={onCreate}
            onOpenNote={(note) => {
              const fid = Object.keys(notesRef.current).find((k) => notesRef.current[k].some((n) => n.id === note.id));
              openNote(note, fid);
            }}
            onDeleteNote={onDeleteNote}
            onDrop={onDrop}
          />
        </nav>

        <section aria-label="Note" className="flex-1 min-w-0 self-stretch">
          <div className={`${card} px-[26px] pt-4 pb-5 max-[760px]:p-3.5`}>
            {/* Toolbar (4.1) */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 border-b border-[#f0f1f3] pb-3">
              <button type="button" onClick={() => setPaneOpen((o) => !o)}
                aria-expanded={paneOpen} aria-controls="taskpad-folders"
                className={`hidden max-[760px]:inline-flex items-center gap-1.5 rounded-md border border-[#d6d9de] bg-white px-3 py-1.5 text-[14px] text-[#1f2328] ${ring}`}>
                ☰ Notes
              </button>
              <div className="flex items-center gap-1.5">
                <button type="button" className={arrowBtn} aria-label="Previous entry"
                  disabled={position <= 0}
                  onClick={() => openNote(chronological[position - 1], draft.folderId)}>‹</button>
                <button type="button" className={arrowBtn} aria-label="Next entry"
                  disabled={position < 0 || position >= chronological.length - 1}
                  onClick={() => openNote(chronological[position + 1], draft.folderId)}>›</button>
                <span className="whitespace-nowrap text-[13.5px] text-[#6b717a]">{crumb}</span>
              </div>
              <div className="flex-1" />
              <SaveStatus status={status} />
              {/* 2.4.4 N2: no Save button; autosave + Ctrl/⌘+S. N8: Archive on inbox notes. */}
              <div className="flex gap-2">
                {inInbox && (
                  <button type="button" className={outlineBtn} onClick={onArchive} disabled={!draft?.id}
                    title="Move this note to _internal/filed">Archive</button>
                )}
                <button type="button" className={outlineBtn} onClick={startMoveNote} disabled={!draft?.id}>Move…</button>
                <button type="button" className={outlineBtn} onClick={onRefresh} disabled={!draft?.id}>↻ Refresh</button>
              </div>
            </div>

            {conflict && (
              <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-[#f4c7c3] bg-[#fdecec] px-3 py-2 text-[14px] text-[#8a1c14]">
                This note changed elsewhere.
                <button type="button" className={outlineBtn} onClick={onReloadTheirs}>Reload</button>
                <button type="button" className={outlineBtn} onClick={onKeepMine}>Keep mine</button>
              </div>
            )}

            {draft ? (
              <>
                {/* Title + date (4.2) */}
                <div className="pt-4 pb-2.5">
                  <label htmlFor="tp-title" className="sr-only">Note title</label>
                  <input
                    id="tp-title"
                    ref={titleRef}
                    value={draft.name}
                    onChange={(e) => markDirty({ name: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === "ArrowDown") { e.preventDefault(); editorRef.current?.focusStart(); }
                      if ((e.metaKey || e.ctrlKey) && e.key === "s") { e.preventDefault(); save({ force: true }); }
                    }}
                    placeholder="Untitled"
                    className="w-full border-0 bg-transparent p-0 text-[28px] font-bold tracking-[-0.3px] text-[#1f2328] placeholder:text-[#8b919a] outline-none rounded focus-visible:ring-2 focus-visible:ring-[#bfd3fb] max-[760px]:text-[21px]"
                  />
                  <div className="mt-1 text-[13.5px] text-[#6b717a]">📅 {entryDateLabel(draft.name)}</div>
                </div>
                <MarkdownEditor
                  ref={editorRef}
                  docKey={`${draft.key}:${editorKey}`}
                  value={draft.body}
                  onChange={(body) => markDirty({ body })}
                  onSave={() => save({ force: true })}
                  onExitTop={() => titleRef.current?.focus()}
                />
                <div className="border-t border-[#f0f1f3] pt-2 text-[12.5px] text-[#6b717a]">
                  Formats as you type, like Obsidian: the line you&apos;re on shows Markdown, the rest renders. Autosaves · Ctrl/⌘+S saves now.
                </div>
                {draft.id && <LinkedTasks noteId={draft.id} onOpenTask={onOpenTask} />}
              </>
            ) : (
              <div className="px-2.5 py-[60px] text-center text-[15px] text-[#6b717a]">
                {openFolderId ? (
                  <>This folder is empty. Use <strong className="text-[#2563eb]">+</strong> next to the folder to add a note.</>
                ) : (
                  <>
                    <p>No folders yet. Create one to start writing.</p>
                    <button type="button" onClick={() => startFolder(null)}
                      className={`mt-4 rounded-md bg-[#2563eb] px-4 py-2 text-[14.5px] font-medium text-white hover:bg-[#1d4ed8] ${ring}`}>
                      + New folder
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      {moveDlg && (
        <MoveDialog
          name={moveDlg.name}
          targets={moveTargets(folders, notesByFolder, moveDlg).filter((t) => moveDlg.kind === "folder" || t.id !== null)}
          onMove={onMove}
          onClose={() => setMoveDlg(null)}
        />
      )}
      {deleteDlg && (
        <DeleteFolderDialog
          name={deleteDlg.folder.name}
          notes={deleteDlg.notes}
          folders={deleteDlg.folders}
          onDelete={onDeleteFolder}
          onClose={() => setDeleteDlg(null)}
        />
      )}

      {toast && (
        <div role="status"
          className="fixed bottom-5 left-1/2 z-20 flex max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-3.5 rounded-lg bg-[#1f2328] py-2.5 pl-4 pr-3 text-[14.5px] text-white shadow-[0_6px_20px_rgba(0,0,0,0.18)]">
          <span className="truncate">{toast.kind === "archive" ? "Archived" : "Deleted"} &ldquo;{toast.note.name || "Untitled"}&rdquo;</span>
          <button type="button" onClick={onUndo}
            className="rounded-md border border-[#6b717a] bg-transparent px-3 py-1 text-[14px] font-semibold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-white">
            Undo
          </button>
        </div>
      )}
    </>
  );
}
