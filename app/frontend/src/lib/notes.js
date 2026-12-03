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

export function entryDateLabel(title) {
  const iso = datePrefix(title);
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
