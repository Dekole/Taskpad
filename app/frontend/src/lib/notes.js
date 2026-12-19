// Pure helpers for the Taskpad page. No React, no fetch: unit-tested with
// `node --test src/lib/notes.test.js`.

const DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})/;

// --- Naming (req 3.1, 4.4). Same rule as mcp/src/noteNaming.ts. ---

export function normalizeForMatch(s) {
  return s
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function resolveUniqueName(existingNames, desiredName) {
  const taken = new Set(existingNames.map(normalizeForMatch));
  if (!taken.has(normalizeForMatch(desiredName))) return desiredName;
  let attempt = 2;
  while (taken.has(normalizeForMatch(`${desiredName} (${attempt})`))) attempt += 1;
  return `${desiredName} (${attempt})`;
}

export function todayIso(now = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

// --- Stamps (2.4.4 N1, N3, N4): Pacific time, same as quick notes ---

const PACIFIC = "America/Los_Angeles";

function pacificParts(now) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: PACIFIC, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "numeric", minute: "2-digit", hour12: true,
  }).formatToParts(now);
  return Object.fromEntries(parts.map((p) => [p.type, p.value]));
}

// Today's date only, YYYYMMDD (the title of today's inbox note, N1).
export function todayStamp(now = new Date()) {
  const p = pacificParts(now);
  return `${p.year}${p.month}${p.day}`;
}

// Date and time, "YYYYMMDD h:mm AM" (N3 new-note title, N4 insert).
export function stampNow(now = new Date()) {
  const p = pacificParts(now);
  return `${p.year}${p.month}${p.day} ${p.hour}:${p.minute} ${p.dayPeriod.toUpperCase()}`;
}

// --- Dates (req 2.5, 4.2) ---

export function datePrefix(title) {
  const m = DATE_PREFIX.exec(title || "");
  if (!m) return null;
  const [, y, mo, d] = m.map(Number);
  const date = new Date(y, mo - 1, d);
  // Reject impossible dates like 2026-02-31.
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  return m[0];
}

// "YYYYMMDD..." titles (quick notes, today's inbox note) as YYYY-MM-DD, or null.
export function compactDatePrefix(title) {
  const m = /^(\d{4})(\d{2})(\d{2})(?!\d)/.exec(title || "");
  return m ? datePrefix(`${m[1]}-${m[2]}-${m[3]}`) : null;
}

export function entryDateLabel(title) {
  const iso = datePrefix(title) || compactDatePrefix(title);
  if (!iso) return "Date not available";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", {
    weekday: "long", month: "short", day: "numeric", year: "numeric",
  });
}

// A folder is "dated" when most of its note titles start with YYYY-MM-DD.
export function isDatedFolder(notes) {
  if (!notes.length) return false;
  const dated = notes.filter((n) => datePrefix(n.name)).length;
  return dated * 2 > notes.length;
}

// --- Ordering (req 6.6): newest first ---

function sortKey(note, dated) {
  const lm = note.last_modified || "";
  return dated ? (datePrefix(note.name) || lm.slice(0, 10)) : lm;
}

export function sortNotes(notes) {
  const dated = isDatedFolder(notes);
  return [...notes].sort((a, b) => {
    const ka = sortKey(a, dated);
    const kb = sortKey(b, dated);
    if (ka !== kb) return ka < kb ? 1 : -1;
    const la = a.last_modified || "";
    const lb = b.last_modified || "";
    if (la !== lb) return la < lb ? 1 : -1;
    return a.name.localeCompare(b.name);
  });
}

// Month groups for dated folders: [{ label: "NOVEMBER 2026", notes: [...] }].
export function groupByMonth(sortedNotes) {
  const groups = [];
  for (const note of sortedNotes) {
    const key = (datePrefix(note.name) || (note.last_modified || "").slice(0, 10)).slice(0, 7);
    let label = "UNDATED";
    if (/^\d{4}-\d{2}$/.test(key)) {
      const [y, m] = key.split("-").map(Number);
      label = new Date(y, m - 1, 1)
        .toLocaleDateString("en-US", { month: "long", year: "numeric" })
        .toUpperCase();
    }
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.notes.push(note);
    else groups.push({ label, notes: [note] });
  }
  return groups;
}

// --- Folders (req 2.2) ---

export function visibleFolders(folders) {
  return folders
    .filter((f) => !f.name.startsWith("_"))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

export function defaultFolder(folders) {
  return folders.find((f) => f.name.toLowerCase() === "journal") || folders[0] || null;
}

// --- Title line (req 4.3) ---
// Notes saved by the MCP start with "# <Title>". The editor hides that line when
// it matches the title, and writes it back (with the current title) on save.

export function splitTitleLine(name, content) {
  const text = content || "";
  const newline = text.indexOf("\n");
  const first = newline === -1 ? text : text.slice(0, newline);
  const m = /^#\s+(.*?)\s*$/.exec(first);
  if (!m || normalizeForMatch(m[1]) !== normalizeForMatch(name)) {
    return { body: text, hadTitleLine: false };
  }
  let rest = newline === -1 ? "" : text.slice(newline + 1);
  if (rest.startsWith("\n")) rest = rest.slice(1);
  return { body: rest, hadTitleLine: true };
}

export function joinTitleLine(name, body, hadTitleLine) {
  if (!hadTitleLine) return body;
  return body ? `# ${name}\n\n${body}` : `# ${name}\n`;
}

// --- Folder tree (2.4.1 A3) ---
// folders: every live folder row { id, name, parent_id, depth }.

export const MAX_DEPTH = 5;
// 2.4.4 F1: _internal is fixed too, and so is _internal/filed (filed quick notes + the Filing log).
export const INTERNAL_FOLDER = "_internal";
export const FIXED_FOLDERS = ["inbox", "journal", "ctx", "skills", INTERNAL_FOLDER];
export const FILED_FOLDER = "filed";

export const isInternalRoot = (f) => !f.parent_id && f.name === INTERNAL_FOLDER;

export const isFixed = (f, folders = []) => {
  if (!f.parent_id) return FIXED_FOLDERS.includes(f.name);
  const parent = folders.find((p) => p.id === f.parent_id);
  return f.name === FILED_FOLDER && !!parent && isInternalRoot(parent);
};

// Hidden "_" folders (2.2) and everything under them are left out, except _internal
// at the top level (2.4.4 F2), the one "_" folder shown.
export function treeFolders(folders) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const hidden = (f) => {
    for (let cur = f; cur; cur = byId.get(cur.parent_id)) {
      if (cur.name.startsWith("_") && !isInternalRoot(cur)) return true;
    }
    return false;
  };
  return folders.filter((f) => !hidden(f));
}

// Children of a folder (null = top level). Top level: inbox first, then A-Z, _internal last.
export function childFolders(folders, parentId) {
  return folders
    .filter((f) => (f.parent_id || null) === (parentId || null))
    .sort((a, b) => {
      if (!parentId) {
        if (isInternalRoot(a) !== isInternalRoot(b)) return isInternalRoot(a) ? 1 : -1;
        if (a.name === "inbox") return -1;
        if (b.name === "inbox") return 1;
      }
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });
}

// The folder the "Archive" button moves inbox notes to (2.4.4 N8).
export function filedFolder(folders) {
  const root = folders.find(isInternalRoot);
  return root ? folders.find((f) => f.parent_id === root.id && f.name === FILED_FOLDER) || null : null;
}

export const inboxFolder = (folders) => folders.find((f) => !f.parent_id && f.name === "inbox") || null;

// 2.4.4 N7: why a drag-and-drop move isn't allowed (same rules as the Move dialog), or "".
export function dropError(folders, notesByFolder, item, targetId) {
  if (item.kind === "note" && targetId === null) return "A note must be inside a folder";
  const t = moveTargets(folders, notesByFolder, item).find((x) => (x.id || null) === (targetId || null));
  if (!t) return "Can't move there";
  return t.disabled ? t.why : "";
}

export function folderPath(folders, id) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const names = [];
  for (let cur = byId.get(id); cur; cur = byId.get(cur.parent_id)) names.unshift(cur.name);
  return names;
}

export function subtreeIds(folders, id) {
  const out = [id];
  for (let i = 0; i < out.length; i++) {
    for (const f of folders) if (f.parent_id === out[i]) out.push(f.id);
  }
  return out;
}

// Levels a folder occupies, counting itself and the notes at the bottom (1 = empty folder).
export function subtreeHeight(folders, notesByFolder, id) {
  const kids = folders.filter((f) => f.parent_id === id);
  const self = (notesByFolder[id] || []).length ? 2 : 1;
  return Math.max(self, ...kids.map((k) => 1 + subtreeHeight(folders, notesByFolder, k.id)));
}

// Where an item can move. item: { kind: "note" | "folder", id, parentId }.
// Returns [{ id (null = top level), name, depth, disabled, why }] in tree order.
export function moveTargets(folders, notesByFolder, item) {
  const out = [];
  const inside = item.kind === "folder" ? new Set(subtreeIds(folders, item.id)) : new Set();
  const height = item.kind === "folder" ? subtreeHeight(folders, notesByFolder, item.id) : 1;
  if (item.kind === "folder") {
    out.push({ id: null, name: "Top level", depth: 0,
      disabled: !item.parentId, why: !item.parentId ? "already here" : "" });
  }
  const walk = (parentId) => {
    for (const f of childFolders(folders, parentId)) {
      let why = "";
      if (inside.has(f.id)) why = "can't move into itself";
      else if ((f.id || null) === (item.parentId || null)) why = "already here";
      else if (f.depth + height > MAX_DEPTH) why = `would go past ${MAX_DEPTH} levels`;
      out.push({ id: f.id, name: f.name, depth: f.depth, disabled: Boolean(why), why });
      walk(f.id);
    }
  };
  walk(null);
  return out;
}
