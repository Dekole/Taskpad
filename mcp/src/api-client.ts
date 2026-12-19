// Drop-in replacement for storage.ts - same exported functions/signatures,
// backed by task-app's /api/pad instead of the local filesystem. server.ts
// only needs one import line changed to switch between them.

import { normalizeForMatch, resolveUniqueName } from "./noteNaming.js";

export const DEFAULT_FOLDER = "default";
export const INBOX = "inbox"; // 2.4.1 Q4: where create_note goes with no folder
export const WEB_URL = (process.env.PUBLIC_BASE_URL ?? "https://taskpad.duckdns.org").replace(/\/$/, "");
export const TASKS_URL = `${WEB_URL}/?view=tasks`;

const API_URL = process.env.TASKPAD_API_URL;
const SERVICE_TOKEN = process.env.TASKPAD_SERVICE_TOKEN;
const USER_ID = process.env.TASKPAD_USER_ID;

if (!API_URL || !SERVICE_TOKEN || !USER_ID) {
  throw new Error(
    "TASKPAD_API_URL, TASKPAD_SERVICE_TOKEN, and TASKPAD_USER_ID must all be set."
  );
}

export interface NoteSummary {
  folder: string;
  title: string;
  filename: string; // no filesystem name anymore - holds "(id: ...)" instead
  lastModified?: string;
}

export interface Note extends NoteSummary {
  content: string;
}

export interface SearchResult extends NoteSummary {
  snippet: string;
}

interface PadEntry {
  id: string;
  parent_id: string | null;
  type: string;
  name: string;
  content: string;
  metadata_json: Record<string, unknown>;
  last_modified?: string;
}

async function apiFetch(pathAndQuery: string, init?: RequestInit): Promise<any> {
  const res = await fetch(`${API_URL}${pathAndQuery}`, {
    ...init,
    headers: {
      "X-Service-Token": SERVICE_TOKEN as string,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`API error ${res.status}: ${body}`);
  }
  return res.json();
}

function normalizeFolder(folder?: string): string {
  const trimmed = folder?.trim();
  return trimmed ? trimmed : DEFAULT_FOLDER;
}

// Folders are addressed by path, e.g. "Work/First Resonance" (2.4.1 A4).
interface FolderRow { id: string; parent_id: string | null; type: string; name: string; depth: number; path?: string }

// "_" folders are hidden from the AI, except _internal when named by path (2.4.4 F4):
// list_folders and searches across all folders still skip it.
const INTERNAL_ROOT = "_internal";

async function allFolders(includeInternal = false): Promise<FolderRow[]> {
  // The root listing also creates the fixed folders when missing (2.4.1 S1).
  await apiFetch(`/pad?user_id=${encodeURIComponent(USER_ID as string)}&root_only=true&type=folder`);
  const rows: FolderRow[] = await apiFetch(`/pad/tree?user_id=${encodeURIComponent(USER_ID as string)}`);
  const folders = rows.filter((r) => r.type === "folder");
  const byId = new Map(folders.map((f) => [f.id, f]));
  for (const f of folders) {
    const names: string[] = [];
    for (let cur: FolderRow | undefined = f; cur; cur = cur.parent_id ? byId.get(cur.parent_id) : undefined) names.unshift(cur.name);
    f.path = names.join("/");
  }
  return folders.filter((f) => {
    const parts = f.path!.split("/");
    if (includeInternal && f.parent_id === null && parts[0] === INTERNAL_ROOT) return true;
    if (includeInternal && parts[0] === INTERNAL_ROOT) return !parts.slice(1).some((n) => n.startsWith("_"));
    return !parts.some((n) => n.startsWith("_"));
  });
}

function splitPath(folder: string): string[] {
  return folder.split("/").map((p) => p.trim()).filter(Boolean);
}

function resolvePath(folders: FolderRow[], folder: string): FolderRow | null {
  let parent: string | null = null;
  let found: FolderRow | null = null;
  for (const part of splitPath(folder)) {
    const siblings = folders.filter((f) => (f.parent_id ?? null) === parent);
    found = siblings.find((f) => f.name === part)
      ?? siblings.find((f) => normalizeForMatch(f.name) === normalizeForMatch(part)) ?? null;
    if (!found) return null;
    parent = found.id;
  }
  return found;
}

async function listRootFolders(): Promise<PadEntry[]> {
  // Every folder, named by its path, so listing and search cover subfolders too.
  return (await allFolders()).map((f) => ({ id: f.id, parent_id: f.parent_id, type: "folder", name: f.path!, content: "", metadata_json: {} }));
}

async function findRootFolder(folder: string): Promise<PadEntry | null> {
  const f = resolvePath(await allFolders(true), folder);
  return f ? { id: f.id, parent_id: f.parent_id, type: "folder", name: f.path!, content: "", metadata_json: {} } : null;
}

async function listNotesIn(folderId: string): Promise<PadEntry[]> {
  return apiFetch(
    `/pad?user_id=${encodeURIComponent(USER_ID as string)}&parent_id=${encodeURIComponent(folderId)}&type=note`
  );
}

function findByTitle(notes: PadEntry[], query: string): PadEntry | undefined {
  const target = normalizeForMatch(query);
  return (
    notes.find((n) => normalizeForMatch(n.name) === target) ??
    notes.find((n) => normalizeForMatch(n.name).startsWith(target))
  );
}

export async function listFolders(): Promise<string[]> {
  const folders = await allFolders();
  return folders.map((f) => f.path!).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

// Creates any missing folders along the path (2.4.1 A4). Returns the full path.
export async function createFolder(folder: string): Promise<string> {
  const parts = splitPath(normalizeFolder(folder));
  if (!parts.length) throw new Error("Folder name must not be empty.");
  const folders = await allFolders(true);
  let parent: string | null = null;
  const done: string[] = [];
  for (const part of parts) {
    done.push(part);
    const hit = resolvePath(folders, done.join("/"));
    if (hit) { parent = hit.id; continue; }
    const created: PadEntry = await apiFetch(`/pad?user_id=${encodeURIComponent(USER_ID as string)}`, {
      method: "POST",
      body: JSON.stringify({ type: "folder", name: part, parent_id: parent }),
    });
    folders.push({ id: created.id, parent_id: parent, type: "folder", name: part, depth: done.length, path: done.join("/") });
    parent = created.id;
  }
  return (resolvePath(folders, parts.join("/"))?.path) ?? parts.join("/");
}

export async function moveNote(params: { folder?: string; title: string; toFolder: string }): Promise<NoteSummary> {
  const folder = normalizeFolder(params.folder);
  const { note } = await findNoteExact(folder, params.title);
  const target = await findRootFolder(params.toFolder);
  if (!target) throw new Error(`Folder "${params.toFolder}" does not exist. Create it first with create_folder.`);
  await apiFetch(`/pad/${encodeURIComponent(note.id)}/move?user_id=${encodeURIComponent(USER_ID as string)}`, {
    method: "POST", body: JSON.stringify({ parent_id: target.id }),
  });
  return { folder: target.name, title: note.name, filename: `(id: ${note.id})` };
}

// to = "" moves the folder to the top level.
export async function moveFolder(folder: string, to: string): Promise<string> {
  const dir = await findRootFolder(folder);
  if (!dir) throw new Error(`Folder "${folder}" does not exist.`);
  let parentId: string | null = null;
  if (to.trim()) {
    const target = await findRootFolder(to);
    if (!target) throw new Error(`Folder "${to}" does not exist.`);
    parentId = target.id;
  }
  await apiFetch(`/pad/${encodeURIComponent(dir.id)}/move?user_id=${encodeURIComponent(USER_ID as string)}`, {
    method: "POST", body: JSON.stringify({ parent_id: parentId }),
  });
  const leaf = splitPath(dir.name).pop()!;
  return to.trim() ? `${splitPath(to).join("/")}/${leaf}` : leaf;
}

export async function saveNote(params: {
  folder?: string;
  title: string;
  content: string;
}): Promise<NoteSummary> {
  const title = params.title.trim();
  if (!title) {
    throw new Error("Note title must not be empty.");
  }
  const folder = normalizeFolder(params.folder);
  let dir = await findRootFolder(folder);
  if (!dir) {
    await createFolder(folder);
    dir = await findRootFolder(folder);
  }
  if (!dir) {
    throw new Error(`Could not create or find folder "${folder}".`);
  }

  const siblings = await listNotesIn(dir.id);
  const name = resolveUniqueName(siblings.map((s) => s.name), title);

  const body = params.content.trim();
  const fileContent = body.startsWith("#") ? `${body}\n` : `# ${title}\n\n${body}\n`;

  const created: PadEntry = await apiFetch(`/pad?user_id=${encodeURIComponent(USER_ID as string)}`, {
    method: "POST",
    body: JSON.stringify({ type: "note", name, parent_id: dir.id, content: fileContent }),
  });
  return { folder, title, filename: `(id: ${created.id})` };
}

export async function getNote(params: { folder?: string; title: string }): Promise<Note> {
  const folder = normalizeFolder(params.folder);
  const dir = await findRootFolder(folder);
  if (!dir) {
    throw new Error(`Folder "${folder}" does not exist.`);
  }

  const notes = await listNotesIn(dir.id);
  const match = findByTitle(notes, params.title);
  if (!match) {
    throw new Error(`No note matching "${params.title}" in folder "${folder}".`);
  }

  return { folder, title: match.name, filename: `(id: ${match.id})`, content: match.content };
}

export async function listNotes(params: { folder?: string }): Promise<NoteSummary[]> {
  const folders = params.folder ? [await findRootFolder(normalizeFolder(params.folder))] : await listRootFolders();
  const results: NoteSummary[] = [];

  for (const dir of folders) {
    if (!dir) continue;
    const notes = await listNotesIn(dir.id);
    // Newest first, matching the Taskpad page (Requirements_Taskpad 8.3 / 6.6).
    const newestFirst = notes.sort((a, b) =>
      (b.last_modified ?? "").localeCompare(a.last_modified ?? "") || a.name.localeCompare(b.name));
    for (const n of newestFirst) {
      results.push({
        folder: dir.name, title: n.name, filename: `(id: ${n.id})`, lastModified: n.last_modified,
      });
    }
  }
  return results;
}

export async function getFolderAllNotes(folder?: string): Promise<{ folder: string; content: string }> {
  const folderName = normalizeFolder(folder);
  const dir = await findRootFolder(folderName);
  if (!dir) {
    throw new Error(`Folder "${folderName}" does not exist.`);
  }

  const notes = await listNotesIn(dir.id);
  // Always prepend "# {name}" explicitly rather than trusting each note's own
  // content to already have a reliable top-level heading - some notes start
  // with a sub-heading ("## ...") or a hashtag-style tag ("#tag ..."), both of
  // which pass saveNote's naive `startsWith("#")` check without actually being
  // the note's own title line, which would otherwise blend into the previous
  // note's section with no boundary.
  const combined = notes
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((n) => {
      const trimmed = (n.content ?? "").trim();
      const ownTitleLine = `# ${n.name}`;
      // Strip an exact-match leading title line before re-adding it, so most
      // notes (whose content already embeds "# {name}") don't get a visibly
      // duplicated header. Doesn't fire for the sub-heading/hashtag edge
      // cases above, or for deduped names ("X (2)") whose embedded heading
      // still says the pre-dedup title - acceptable, rare, still bounded.
      const body = trimmed.startsWith(ownTitleLine)
        ? trimmed.slice(ownTitleLine.length).trimStart()
        : trimmed;
      return `# ${n.name}\n\n${body}`;
    })
    .join("\n\n");

  return { folder: folderName, content: combined };
}

export async function searchNotes(params: { query: string; folder?: string }): Promise<SearchResult[]> {
  const folders = params.folder ? [await findRootFolder(normalizeFolder(params.folder))] : await listRootFolders();
  const needle = params.query.toLowerCase();
  const results: SearchResult[] = [];

  for (const dir of folders) {
    if (!dir) continue;
    const notes = await listNotesIn(dir.id);
    for (const n of notes.sort((a, b) => a.name.localeCompare(b.name))) {
      const content = n.content ?? "";
      const idx = content.toLowerCase().indexOf(needle);
      if (idx === -1) continue;
      const start = Math.max(0, idx - 40);
      const end = Math.min(content.length, idx + needle.length + 40);
      const snippet = `${start > 0 ? "…" : ""}${content.slice(start, end).replace(/\n/g, " ")}${
        end < content.length ? "…" : ""
      }`;
      results.push({ folder: dir.name, title: n.name, filename: `(id: ${n.id})`, snippet });
    }
  }
  return results;
}

// Exact (normalized) title match only. Unlike getNote's prefix fallback, a
// near-miss must never edit or delete a different note.
async function findNoteExact(folder: string, title: string): Promise<{ dir: PadEntry; note: PadEntry; siblings: PadEntry[] }> {
  const dir = await findRootFolder(folder);
  if (!dir) throw new Error(`Folder "${folder}" does not exist.`);
  const notes = await listNotesIn(dir.id);
  const target = normalizeForMatch(title);
  const note = notes.find((n) => normalizeForMatch(n.name) === target);
  if (!note) throw new Error(`No note titled "${title}" in folder "${folder}".`);
  return { dir, note, siblings: notes.filter((n) => n.id !== note.id) };
}

function withTitleLine(title: string, body: string): string {
  const trimmed = body.trim();
  return trimmed.startsWith("#") ? `${trimmed}\n` : `# ${title}\n\n${trimmed}\n`;
}

// Edit a note in place (Requirements_Taskpad 8.1): new content and/or a new title.
export async function updateNote(params: {
  folder?: string;
  title: string;
  content?: string;
  newTitle?: string;
}): Promise<NoteSummary> {
  const folder = normalizeFolder(params.folder);
  const { note, siblings } = await findNoteExact(folder, params.title);
  const body: Record<string, string> = {};

  let name = note.name;
  if (params.newTitle !== undefined) {
    const wanted = params.newTitle.trim();
    if (!wanted) throw new Error("New title must not be empty.");
    name = resolveUniqueName(siblings.map((s) => s.name), wanted);
    body.name = name;
  }
  if (params.content !== undefined) {
    body.content = withTitleLine(name, params.content);
  } else if (name !== note.name) {
    // Keep the note's own "# Title" line in step with a rename.
    const oldLine = `# ${note.name}`;
    const current = note.content ?? "";
    if (current === oldLine || current.startsWith(`${oldLine}\n`)) {
      body.content = `# ${name}${current.slice(oldLine.length)}`;
    }
  }
  if (!Object.keys(body).length) throw new Error("Nothing to change: give content and/or new_title.");

  const updated: PadEntry = await apiFetch(
    `/pad/${encodeURIComponent(note.id)}?user_id=${encodeURIComponent(USER_ID as string)}`,
    { method: "PATCH", body: JSON.stringify(body) }
  );
  return { folder, title: updated.name, filename: `(id: ${updated.id})`, lastModified: updated.last_modified };
}

// Delete a note (Requirements_Taskpad 8.2). Soft delete: restorable from the Taskpad page's Undo.
export async function deleteNote(params: { folder?: string; title: string }): Promise<NoteSummary> {
  const folder = normalizeFolder(params.folder);
  const { note } = await findNoteExact(folder, params.title);
  await apiFetch(
    `/pad/${encodeURIComponent(note.id)}?user_id=${encodeURIComponent(USER_ID as string)}`,
    { method: "DELETE" }
  );
  return { folder, title: note.name, filename: `(id: ${note.id})` };
}


// ---------------------------------------------------------------------------
// 2.4.1 additions: quick notes, journal, append, folder delete, tasks.
// ---------------------------------------------------------------------------

const PACIFIC = "America/Los_Angeles";
const q = () => `user_id=${encodeURIComponent(USER_ID as string)}`;

function pacificParts(d = new Date()): Record<string, string> {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: PACIFIC, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "numeric", minute: "2-digit", hour12: true,
  }).formatToParts(d);
  return Object.fromEntries(parts.map((p) => [p.type, p.value]));
}

// "20261205 9:41 AM" (Pacific), the quick-note and journal stamp (2.4.1 Q2).
export function stamp(d = new Date()): string {
  const p = pacificParts(d);
  return `${p.year}${p.month}${p.day} ${p.hour}:${p.minute} ${p.dayPeriod}`;
}

export function pacificDate(d = new Date()): string {
  const p = pacificParts(d);
  return `${p.year}-${p.month}-${p.day}`;
}

async function folderOrCreate(name: string): Promise<PadEntry> {
  let dir = await findRootFolder(name);
  if (!dir) {
    await createFolder(name);
    dir = await findRootFolder(name);
  }
  if (!dir) throw new Error(`Could not create or find folder "${name}".`);
  return dir;
}

// Always a new note in inbox, titled by the stamp. No lookup, no merging (2.4.1 Q1).
export async function quickNote(text: string): Promise<NoteSummary> {
  const body = text.trim();
  if (!body) throw new Error("Note text must not be empty.");
  const dir = await folderOrCreate(INBOX);
  const siblings = await listNotesIn(dir.id);
  const name = resolveUniqueName(siblings.map((s) => s.name), stamp());
  const created: PadEntry = await apiFetch(`/pad?${q()}`, {
    method: "POST",
    body: JSON.stringify({ type: "note", name, parent_id: dir.id, content: `# ${name}\n\n${body}\n` }),
  });
  return { folder: INBOX, title: name, filename: `(id: ${created.id})` };
}

function entry(text: string, at: string): string {
  const lines = text.trim().split("\n");
  return `- ${at}\n\t- ${lines.join("\n\t  ")}`;
}

// "20261205 9:41 AM" -> sortable key "202612050941" and date "2026-12-05" (2.4.3 T3).
const STAMP_RE = /^(\d{4})(\d{2})(\d{2}) (\d{1,2}):(\d{2}) (AM|PM)$/i;

export function parseStamp(at: string): { stamp: string; date: string; key: string } | null {
  const m = STAMP_RE.exec(at.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, ap] = m;
  const hour = Number(h), minute = Number(mi), month = Number(mo), day = Number(d);
  if (hour < 1 || hour > 12 || minute > 59 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const h24 = (hour % 12) + (ap.toUpperCase() === "PM" ? 12 : 0);
  return {
    stamp: `${y}${mo}${d} ${hour}:${mi} ${ap.toUpperCase()}`,
    date: `${y}-${mo}-${d}`,
    key: `${y}${mo}${d}${String(h24).padStart(2, "0")}${mi}`,
  };
}

// Put a journal entry in time order among the note's entries ("- {stamp}" lines).
export function insertEntry(content: string, block: string, key: string): string {
  const lines = content.replace(/\s+$/, "").split("\n");
  const at = lines.findIndex((l) => {
    const m = /^- (.+)$/.exec(l);
    const p = m ? parseStamp(m[1]) : null;
    return p !== null && p.key > key;
  });
  if (at === -1) return `${lines.join("\n")}\n${block}\n`;
  lines.splice(at, 0, ...block.split("\n"));
  return `${lines.join("\n")}\n`;
}

// Add a stamped entry to a journal note, creating it if missing (2.4.1 Q5).
// at = the quick note's stamp: the entry goes to that date's note, in time order (2.4.3 T3).
export async function addJournal(text: string, at?: string): Promise<NoteSummary> {
  if (!text.trim()) throw new Error("Journal text must not be empty.");
  let when = { stamp: stamp(), date: pacificDate(), key: "" };
  if (at !== undefined && at.trim()) {
    const p = parseStamp(at);
    if (!p) throw new Error(`at must look like "20261205 9:41 AM", got "${at}".`);
    when = p;
  }
  const dir = await folderOrCreate("journal");
  const day = when.date;
  const notes = await listNotesIn(dir.id);
  const note = notes.find((n) => n.name === day) ?? notes.find((n) => n.name.startsWith(day));
  const block = entry(text, when.stamp);
  if (!note) {
    const created: PadEntry = await apiFetch(`/pad?${q()}`, {
      method: "POST",
      body: JSON.stringify({ type: "note", name: day, parent_id: dir.id,
        content: `# ${day}\n\n${block}\n` }),
    });
    return { folder: "journal", title: day, filename: `(id: ${created.id})` };
  }
  const current = note.content ?? "";
  const content = when.key ? insertEntry(current, block, when.key) : `${current.replace(/\s+$/, "")}\n${block}\n`;
  await apiFetch(`/pad/${encodeURIComponent(note.id)}?${q()}`, {
    method: "PATCH", body: JSON.stringify({ content }),
  });
  return { folder: "journal", title: note.name, filename: `(id: ${note.id})` };
}

// Add text to the end of a note; a table row goes in as the table's first row (2.4.1 H2).
export function appendText(content: string, text: string): string {
  const add = text.trim();
  const lines = content.replace(/\s+$/, "").split("\n");
  if (add.startsWith("|")) {
    const sep = lines.findIndex((l, i) => i > 0 && /^\s*\|?\s*:?-{3,}/.test(l) && lines[i - 1].trim().startsWith("|"));
    if (sep !== -1) {
      lines.splice(sep + 1, 0, add);
      return `${lines.join("\n")}\n`;
    }
  }
  return `${lines.join("\n")}\n${add}\n`;
}

export async function appendToNote(params: { folder?: string; title: string; text: string }): Promise<NoteSummary> {
  if (!params.text.trim()) throw new Error("Text must not be empty.");
  const folder = normalizeFolder(params.folder);
  const { note } = await findNoteExact(folder, params.title);
  await apiFetch(`/pad/${encodeURIComponent(note.id)}?${q()}`, {
    method: "PATCH", body: JSON.stringify({ content: appendText(note.content ?? "", params.text) }),
  });
  return { folder, title: note.name, filename: `(id: ${note.id})` };
}

function countTree(node: any): { folders: number; notes: number } {
  let folders = 0, notes = 0;
  for (const c of node.children ?? []) {
    if (c.type === "folder") folders += 1; else notes += 1;
    const sub = countTree(c);
    folders += sub.folders; notes += sub.notes;
  }
  return { folders, notes };
}

// Delete a folder and everything in it. Without confirm, only reports (2.4.1 B3).
export async function deleteFolder(folder: string, confirm: boolean): Promise<string> {
  const name = folder.trim();
  const dir = await findRootFolder(name);
  if (!dir) throw new Error(`Folder "${name}" does not exist.`);
  const tree = await apiFetch(`/pad/tree?${q()}&root_id=${encodeURIComponent(dir.id)}`);
  const { folders, notes } = countTree(tree);
  const what = `"${dir.name}" with ${notes} note(s)${folders ? ` and ${folders} subfolder(s)` : ""}`;
  if (!confirm) return `Would delete ${what}. Nothing deleted yet: ask Peter, then call again with confirm: true.`;
  await apiFetch(`/pad/${encodeURIComponent(dir.id)}?${q()}`, { method: "DELETE" });
  return `Deleted ${what}.`;
}

// ---- Tasks (2.4.1 G1): the same list as the Tasks page --------------------

export interface Task {
  id: string; title: string; category: string; due_date: string; status: string;
  order: number; details: string; added_by: string | null; linked_note_ids: string[];
}

export const TASK_STATUSES = ["active", "done", "backlog", "expired"] as const;
export const TASK_COLORS = ["gray", "green", "yellow", "red", "work", "buy"] as const;

export async function listTasks(status: string): Promise<Task[]> {
  const all = await apiFetch(`/tasks?${q()}`);
  if (status === "all") return TASK_STATUSES.flatMap((s) => all[s] ?? []);
  return all[status] ?? [];
}

export async function getTask(id: string): Promise<Task> {
  return apiFetch(`/tasks/${encodeURIComponent(id)}?${q()}`);
}

// A note path such as "Health/Weight": folder "Health", note "Weight" (2.4.3 T2).
export async function resolveNotePath(path: string): Promise<{ id: string; path: string }> {
  const parts = splitPath(path);
  if (parts.length < 2) throw new Error(`link must be "{folder}/{note}", e.g. "Health/Weight"; got "${path}".`);
  const title = parts.pop()!;
  const { dir, note } = await findNoteExact(parts.join("/"), title);
  return { id: note.id, path: `${dir.name}/${note.name}` };
}

export async function addTask(p: { title: string; due?: string; color?: string; details?: string; session?: string; link?: string }): Promise<Task> {
  const title = p.title.trim();
  if (!title) throw new Error("Task title must not be empty.");
  // Resolve the link first: an unknown note means no task is created.
  const linked = p.link?.trim() ? [(await resolveNotePath(p.link)).id] : [];
  return apiFetch(`/tasks?${q()}`, {
    method: "POST",
    body: JSON.stringify({ title, due_date: p.due ?? "", category: p.color ?? null,
      details: p.details ?? "", added_by: p.session?.trim() || "AI", linked_note_ids: linked }),
  });
}

export async function updateTask(id: string, p: { title?: string; due?: string; color?: string; details?: string; status?: string }): Promise<Task> {
  const body: Record<string, unknown> = {};
  if (p.title !== undefined) body.title = p.title;
  if (p.due !== undefined) body.due_date = p.due;
  if (p.color !== undefined) body.category = p.color;
  if (p.details !== undefined) body.details = p.details;
  if (p.status !== undefined) body.status = p.status;
  if (!Object.keys(body).length) throw new Error("Nothing to change.");
  return apiFetch(`/tasks/${encodeURIComponent(id)}?${q()}`, { method: "PATCH", body: JSON.stringify(body) });
}

export async function deleteTask(id: string): Promise<void> {
  await apiFetch(`/tasks/${encodeURIComponent(id)}?${q()}`, { method: "DELETE" });
}
