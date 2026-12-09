// Drop-in replacement for storage.ts - same exported functions/signatures,
// backed by task-app's /api/pad instead of the local filesystem. server.ts
// only needs one import line changed to switch between them.

import { normalizeForMatch, resolveUniqueName } from "./noteNaming.js";

export const DEFAULT_PROJECT = "default";
export const INBOX = "inbox"; // 2.4.1 Q4: where create_note goes with no project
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
  project: string;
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

function normalizeProject(project?: string): string {
  const trimmed = project?.trim();
  return trimmed ? trimmed : DEFAULT_PROJECT;
}

// Folders are addressed by path, e.g. "Work/First Resonance" (2.4.1 A4).
interface FolderRow { id: string; parent_id: string | null; type: string; name: string; depth: number; path?: string }

async function allFolders(): Promise<FolderRow[]> {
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
  return folders.filter((f) => !f.path!.split("/").some((n) => n.startsWith("_")));
}

function splitPath(project: string): string[] {
  return project.split("/").map((p) => p.trim()).filter(Boolean);
}

function resolvePath(folders: FolderRow[], project: string): FolderRow | null {
  let parent: string | null = null;
  let found: FolderRow | null = null;
  for (const part of splitPath(project)) {
    found = folders.find((f) => (f.parent_id ?? null) === parent && normalizeForMatch(f.name) === normalizeForMatch(part)) ?? null;
    if (!found) return null;
    parent = found.id;
  }
  return found;
}

async function listRootFolders(): Promise<PadEntry[]> {
  // Every folder, named by its path, so listing and search cover subfolders too.
  return (await allFolders()).map((f) => ({ id: f.id, parent_id: f.parent_id, type: "folder", name: f.path!, content: "", metadata_json: {} }));
}

async function findRootFolder(project: string): Promise<PadEntry | null> {
  const f = resolvePath(await allFolders(), project);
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

export async function listProjects(): Promise<string[]> {
  const folders = await allFolders();
  return folders.map((f) => f.path!).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

// Creates any missing folders along the path (2.4.1 A4). Returns the full path.
export async function createProject(project: string): Promise<string> {
  const parts = splitPath(normalizeProject(project));
  if (!parts.length) throw new Error("Project name must not be empty.");
  const folders = await allFolders();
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

export async function moveNote(params: { project?: string; title: string; toProject: string }): Promise<NoteSummary> {
  const project = normalizeProject(params.project);
  const { note } = await findNoteExact(project, params.title);
  const target = await findRootFolder(params.toProject);
  if (!target) throw new Error(`Project "${params.toProject}" does not exist. Create it first with create_project.`);
  await apiFetch(`/pad/${encodeURIComponent(note.id)}/move?user_id=${encodeURIComponent(USER_ID as string)}`, {
    method: "POST", body: JSON.stringify({ parent_id: target.id }),
  });
  return { project: target.name, title: note.name, filename: `(id: ${note.id})` };
}

// to = "" moves the folder to the top level.
export async function moveProject(project: string, to: string): Promise<string> {
  const folder = await findRootFolder(project);
  if (!folder) throw new Error(`Project "${project}" does not exist.`);
  let parentId: string | null = null;
  if (to.trim()) {
    const target = await findRootFolder(to);
    if (!target) throw new Error(`Project "${to}" does not exist.`);
    parentId = target.id;
  }
  await apiFetch(`/pad/${encodeURIComponent(folder.id)}/move?user_id=${encodeURIComponent(USER_ID as string)}`, {
    method: "POST", body: JSON.stringify({ parent_id: parentId }),
  });
  const leaf = splitPath(folder.name).pop()!;
  return to.trim() ? `${splitPath(to).join("/")}/${leaf}` : leaf;
}

export async function saveNote(params: {
  project?: string;
  title: string;
  content: string;
}): Promise<NoteSummary> {
  const title = params.title.trim();
  if (!title) {
    throw new Error("Note title must not be empty.");
  }
  const project = normalizeProject(params.project);
  let folder = await findRootFolder(project);
  if (!folder) {
    await createProject(project);
    folder = await findRootFolder(project);
  }
  if (!folder) {
    throw new Error(`Could not create or find project "${project}".`);
  }

  const siblings = await listNotesIn(folder.id);
  const name = resolveUniqueName(siblings.map((s) => s.name), title);

  const body = params.content.trim();
  const fileContent = body.startsWith("#") ? `${body}\n` : `# ${title}\n\n${body}\n`;

  const created: PadEntry = await apiFetch(`/pad?user_id=${encodeURIComponent(USER_ID as string)}`, {
    method: "POST",
    body: JSON.stringify({ type: "note", name, parent_id: folder.id, content: fileContent }),
  });
  return { project, title, filename: `(id: ${created.id})` };
}

export async function getNote(params: { project?: string; title: string }): Promise<Note> {
  const project = normalizeProject(params.project);
  const folder = await findRootFolder(project);
  if (!folder) {
    throw new Error(`Project "${project}" does not exist.`);
  }

  const notes = await listNotesIn(folder.id);
  const match = findByTitle(notes, params.title);
  if (!match) {
    throw new Error(`No note matching "${params.title}" in project "${project}".`);
  }

  return { project, title: match.name, filename: `(id: ${match.id})`, content: match.content };
}

export async function listNotes(params: { project?: string }): Promise<NoteSummary[]> {
  const folders = params.project ? [await findRootFolder(normalizeProject(params.project))] : await listRootFolders();
  const results: NoteSummary[] = [];

  for (const folder of folders) {
    if (!folder) continue;
    const notes = await listNotesIn(folder.id);
    // Newest first, matching the Taskpad page (Requirements_Taskpad 8.3 / 6.6).
    const newestFirst = notes.sort((a, b) =>
      (b.last_modified ?? "").localeCompare(a.last_modified ?? "") || a.name.localeCompare(b.name));
    for (const n of newestFirst) {
      results.push({
        project: folder.name, title: n.name, filename: `(id: ${n.id})`, lastModified: n.last_modified,
      });
    }
  }
  return results;
}

export async function getProjectAllNotes(project?: string): Promise<{ project: string; content: string }> {
  const projectName = normalizeProject(project);
  const folder = await findRootFolder(projectName);
  if (!folder) {
    throw new Error(`Project "${projectName}" does not exist.`);
  }

  const notes = await listNotesIn(folder.id);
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

  return { project: projectName, content: combined };
}

export async function searchNotes(params: { query: string; project?: string }): Promise<SearchResult[]> {
  const folders = params.project ? [await findRootFolder(normalizeProject(params.project))] : await listRootFolders();
  const needle = params.query.toLowerCase();
  const results: SearchResult[] = [];

  for (const folder of folders) {
    if (!folder) continue;
    const notes = await listNotesIn(folder.id);
    for (const n of notes.sort((a, b) => a.name.localeCompare(b.name))) {
      const content = n.content ?? "";
      const idx = content.toLowerCase().indexOf(needle);
      if (idx === -1) continue;
      const start = Math.max(0, idx - 40);
      const end = Math.min(content.length, idx + needle.length + 40);
      const snippet = `${start > 0 ? "…" : ""}${content.slice(start, end).replace(/\n/g, " ")}${
        end < content.length ? "…" : ""
      }`;
      results.push({ project: folder.name, title: n.name, filename: `(id: ${n.id})`, snippet });
    }
  }
  return results;
}

// Exact (normalized) title match only. Unlike getNote's prefix fallback, a
// near-miss must never edit or delete a different note.
async function findNoteExact(project: string, title: string): Promise<{ folder: PadEntry; note: PadEntry; siblings: PadEntry[] }> {
  const folder = await findRootFolder(project);
  if (!folder) throw new Error(`Project "${project}" does not exist.`);
  const notes = await listNotesIn(folder.id);
  const target = normalizeForMatch(title);
  const note = notes.find((n) => normalizeForMatch(n.name) === target);
  if (!note) throw new Error(`No note titled "${title}" in project "${project}".`);
  return { folder, note, siblings: notes.filter((n) => n.id !== note.id) };
}

function withTitleLine(title: string, body: string): string {
  const trimmed = body.trim();
  return trimmed.startsWith("#") ? `${trimmed}\n` : `# ${title}\n\n${trimmed}\n`;
}

// Edit a note in place (Requirements_Taskpad 8.1): new content and/or a new title.
export async function updateNote(params: {
  project?: string;
  title: string;
  content?: string;
  newTitle?: string;
}): Promise<NoteSummary> {
  const project = normalizeProject(params.project);
  const { note, siblings } = await findNoteExact(project, params.title);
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
  return { project, title: updated.name, filename: `(id: ${updated.id})`, lastModified: updated.last_modified };
}

// Delete a note (Requirements_Taskpad 8.2). Soft delete: restorable from the Taskpad page's Undo.
export async function deleteNote(params: { project?: string; title: string }): Promise<NoteSummary> {
  const project = normalizeProject(params.project);
  const { note } = await findNoteExact(project, params.title);
  await apiFetch(
    `/pad/${encodeURIComponent(note.id)}?user_id=${encodeURIComponent(USER_ID as string)}`,
    { method: "DELETE" }
  );
  return { project, title: note.name, filename: `(id: ${note.id})` };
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
  let folder = await findRootFolder(name);
  if (!folder) {
    await createProject(name);
    folder = await findRootFolder(name);
  }
  if (!folder) throw new Error(`Could not create or find project "${name}".`);
  return folder;
}

// Always a new note in inbox, titled by the stamp. No lookup, no merging (2.4.1 Q1).
export async function quickNote(text: string): Promise<NoteSummary> {
  const body = text.trim();
  if (!body) throw new Error("Note text must not be empty.");
  const folder = await folderOrCreate(INBOX);
  const siblings = await listNotesIn(folder.id);
  const name = resolveUniqueName(siblings.map((s) => s.name), stamp());
  const created: PadEntry = await apiFetch(`/pad?${q()}`, {
    method: "POST",
    body: JSON.stringify({ type: "note", name, parent_id: folder.id, content: `# ${name}\n\n${body}\n` }),
  });
  return { project: INBOX, title: name, filename: `(id: ${created.id})` };
}

function entry(text: string): string {
  const lines = text.trim().split("\n");
  return `- ${stamp()}\n\t- ${lines.join("\n\t  ")}`;
}

// Append a stamped entry to today's journal note, creating it if missing (2.4.1 Q5).
export async function addJournal(text: string): Promise<NoteSummary> {
  if (!text.trim()) throw new Error("Journal text must not be empty.");
  const folder = await folderOrCreate("journal");
  const today = pacificDate();
  const notes = await listNotesIn(folder.id);
  const note = notes.find((n) => n.name === today) ?? notes.find((n) => n.name.startsWith(today));
  if (!note) {
    const created: PadEntry = await apiFetch(`/pad?${q()}`, {
      method: "POST",
      body: JSON.stringify({ type: "note", name: today, parent_id: folder.id,
        content: `# ${today}\n\n${entry(text)}\n` }),
    });
    return { project: "journal", title: today, filename: `(id: ${created.id})` };
  }
  const current = (note.content ?? "").replace(/\s+$/, "");
  await apiFetch(`/pad/${encodeURIComponent(note.id)}?${q()}`, {
    method: "PATCH", body: JSON.stringify({ content: `${current}\n${entry(text)}\n` }),
  });
  return { project: "journal", title: note.name, filename: `(id: ${note.id})` };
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

export async function appendToNote(params: { project?: string; title: string; text: string }): Promise<NoteSummary> {
  if (!params.text.trim()) throw new Error("Text must not be empty.");
  const project = normalizeProject(params.project);
  const { note } = await findNoteExact(project, params.title);
  await apiFetch(`/pad/${encodeURIComponent(note.id)}?${q()}`, {
    method: "PATCH", body: JSON.stringify({ content: appendText(note.content ?? "", params.text) }),
  });
  return { project, title: note.name, filename: `(id: ${note.id})` };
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
export async function deleteProject(project: string, confirm: boolean): Promise<string> {
  const name = project.trim();
  const folder = await findRootFolder(name);
  if (!folder) throw new Error(`Project "${name}" does not exist.`);
  const tree = await apiFetch(`/pad/tree?${q()}&root_id=${encodeURIComponent(folder.id)}`);
  const { folders, notes } = countTree(tree);
  const what = `"${folder.name}" with ${notes} note(s)${folders ? ` and ${folders} subfolder(s)` : ""}`;
  if (!confirm) return `Would delete ${what}. Nothing deleted yet: ask Peter, then call again with confirm: true.`;
  await apiFetch(`/pad/${encodeURIComponent(folder.id)}?${q()}`, { method: "DELETE" });
  return `Deleted ${what}.`;
}

// ---- Tasks (2.4.1 G1): the same list as the Tasks page --------------------

export interface Task {
  id: string; title: string; category: string; due_date: string; status: string;
  order: number; notes: string; added_by: string | null; linked_note_ids: string[];
}

export const TASK_STATUSES = ["active", "done", "backlog", "expired"] as const;
export const TASK_COLORS = ["gray", "green", "yellow", "red"] as const;

export async function listTasks(status: string): Promise<Task[]> {
  const all = await apiFetch(`/tasks?${q()}`);
  if (status === "all") return TASK_STATUSES.flatMap((s) => all[s] ?? []);
  return all[status] ?? [];
}

export async function getTask(id: string): Promise<Task> {
  return apiFetch(`/tasks/${encodeURIComponent(id)}?${q()}`);
}

export async function addTask(p: { title: string; due?: string; color?: string; detail?: string; session?: string }): Promise<Task> {
  const title = p.title.trim();
  if (!title) throw new Error("Task title must not be empty.");
  return apiFetch(`/tasks?${q()}`, {
    method: "POST",
    body: JSON.stringify({ title, due_date: p.due ?? "", category: p.color ?? null,
      notes: p.detail ?? "", added_by: p.session?.trim() || "AI" }),
  });
}

export async function updateTask(id: string, p: { title?: string; due?: string; color?: string; detail?: string; status?: string }): Promise<Task> {
  const body: Record<string, unknown> = {};
  if (p.title !== undefined) body.title = p.title;
  if (p.due !== undefined) body.due_date = p.due;
  if (p.color !== undefined) body.category = p.color;
  if (p.detail !== undefined) body.notes = p.detail;
  if (p.status !== undefined) body.status = p.status;
  if (!Object.keys(body).length) throw new Error("Nothing to change.");
  return apiFetch(`/tasks/${encodeURIComponent(id)}?${q()}`, { method: "PATCH", body: JSON.stringify(body) });
}

export async function deleteTask(id: string): Promise<void> {
  await apiFetch(`/tasks/${encodeURIComponent(id)}?${q()}`, { method: "DELETE" });
}
