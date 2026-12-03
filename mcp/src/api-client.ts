// Drop-in replacement for storage.ts - same exported functions/signatures,
// backed by task-app's /api/pad instead of the local filesystem. server.ts
// only needs one import line changed to switch between them.

import { normalizeForMatch, resolveUniqueName } from "./noteNaming.js";

export const DEFAULT_PROJECT = "default";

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

async function listRootFolders(): Promise<PadEntry[]> {
  return apiFetch(`/pad?user_id=${encodeURIComponent(USER_ID as string)}&root_only=true&type=folder`);
}

async function findRootFolder(project: string): Promise<PadEntry | null> {
  const roots = await listRootFolders();
  return roots.find((r) => normalizeForMatch(r.name) === normalizeForMatch(project)) ?? null;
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
  const roots = await listRootFolders();
  return roots.map((r) => r.name).sort();
}

export async function createProject(project: string): Promise<string> {
  const name = normalizeProject(project);
  const existing = await findRootFolder(name);
  if (existing) return name;
  await apiFetch(`/pad?user_id=${encodeURIComponent(USER_ID as string)}`, {
    method: "POST",
    body: JSON.stringify({ type: "folder", name, parent_id: null }),
  });
  return name;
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
