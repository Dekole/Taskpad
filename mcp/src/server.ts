import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { createRequire } from "node:module";

// Single source: mcp/package.json "version" (kept equal to app/frontend/package.json).
const VERSION: string = createRequire(import.meta.url)("../package.json").version;
import * as storage from "./api-client.js";

function textResult(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function errorResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
}

// Sent to every client when it connects (2.4.1 S3): claude.ai, the phone and Claude Code.
export const INSTRUCTIONS = `Taskpad is Peter's tasks + notes app, shared by all his AIs.
Before your first write in a conversation, read the map: get_note(folder: "skills", title: "README").
Routing:
- Tasks ("add a task", "what's on my list", "mark X done") -> the task tools (list_tasks, add_task, ...). Never notes.
- A generic note ("take a note", "note that", "remember this") -> quick_note. It always makes a new note in inbox.
- Journal -> add_journal, only when Peter says journal, diary or today's entry.
- Anything else -> the normal note tools, naming the folder by path, e.g. "Work/First Resonance".
- When you add a task, pass session: a short name for this chat, so Peter sees who added it.
Task replies include a link to the Tasks page: ${storage.TASKS_URL}`;

const CAPTURE_INSTRUCTIONS = "Capture-only connection: the only tool is quick_note, which adds a new note to Peter's Taskpad inbox.";

function taskLine(t: storage.Task): string {
  const bits = [t.category, t.due_date ? `due ${t.due_date}` : "", t.status !== "active" ? t.status : "",
    t.added_by ? `added by ${t.added_by}` : ""].filter(Boolean);
  return `- ${t.title} (id: ${t.id}) · ${bits.join(" · ")}`;
}

function taskText(t: storage.Task, verb: string): string {
  return `${verb} "${t.title}" (id: ${t.id}) · ${t.category}${t.due_date ? ` · due ${t.due_date}` : ""} · ${t.status}\nOpen: ${storage.TASKS_URL}`;
}

function registerQuickNote(server: McpServer) {
  server.tool(
    "quick_note",
    'DEFAULT for any generic note: "take a note", "note that ...", "remember this", "jot down". Always adds a NEW note to the inbox folder, titled with the date and time (Pacific). Pass the text only; no title or folder decisions. Not for tasks (use add_task) or the journal (use add_journal).',
    { text: z.string().describe("The note text, as Peter said it") },
    async ({ text }) => {
      try {
        const s = await storage.quickNote(text);
        return textResult(`Added "${s.title}" to inbox ${s.filename}.`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );
}

export function createServer(opts: { captureOnly?: boolean } = {}): McpServer {
  if (opts.captureOnly) {
    const capture = new McpServer({ name: "taskpad-mcp", version: VERSION }, { instructions: CAPTURE_INSTRUCTIONS });
    registerQuickNote(capture);
    return capture;
  }
  const server = new McpServer({ name: "taskpad-mcp", version: VERSION }, { instructions: INSTRUCTIONS });
  registerQuickNote(server);

  server.tool(
    "list_folders",
    'List every folder by its path, e.g. "Work/First Resonance". Use these paths as the folder argument of the other tools.',
    {},
    async () => {
      try {
        const folders = await storage.listFolders();
        return textResult(
          folders.length ? folders.join("\n") : "No folders yet."
        );
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "create_folder",
    'Create a folder. Use a path for subfolders, e.g. "Work/First Resonance"; missing parents are created. Up to 5 levels counting the note.',
    { folder: z.string().optional().describe('Folder name or path, e.g. "Notes/Lists"') },
    async ({ folder }) => {
      try {
        const created = await storage.createFolder(folder ?? storage.DEFAULT_FOLDER);
        return textResult(`Folder "${created}" is ready.`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "create_note",
    'Create a new note with a title in a named folder. If folder is omitted, the note goes to "inbox". For a generic "take a note", prefer quick_note. Every note must have a short title; if it is taken, the new note is named "Title (2)". To change an existing note, use update_note or append_to_note.',
    {
      folder: z.string().optional().describe('Folder name, defaults to "inbox"'),
      title: z.string().describe("Short title for the note"),
      content: z.string().describe("Body of the note"),
    },
    async ({ folder, title, content }) => {
      try {
        const summary = await storage.saveNote({ folder: folder ?? storage.INBOX, title, content });
        return textResult(
          `Created "${summary.title}" in folder "${summary.folder}" (${summary.filename}).`
        );
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "get_note",
    'Retrieve a single note by title from a folder (defaults to "default").',
    {
      folder: z.string().optional().describe('Folder name, defaults to "default"'),
      title: z.string().describe("Title (or slug) of the note to fetch"),
    },
    async ({ folder, title }) => {
      try {
        const note = await storage.getNote({ folder, title });
        // 2.4.4 M1: don't repeat the title when the note already starts with it.
        const own = `# ${note.title}`;
        const lines = note.content.replace(/^\s+/, "").split("\n");
        const body = lines[0].trim() === own ? lines.slice(1).join("\n").replace(/^\n+/, "") : note.content;
        return textResult(`${own}\n(folder: ${note.folder})\n\n${body}`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "list_notes",
    "List notes with their titles, newest first, with each note's last edit time (UTC). If folder is omitted, lists notes across all folders.",
    {
      folder: z.string().optional().describe("Folder name; omit to list across all folders"),
    },
    async ({ folder }) => {
      try {
        const notes = await storage.listNotes({ folder });
        if (!notes.length) return textResult("No notes found.");
        return textResult(
          notes
            .map((n) => `[${n.folder}] ${n.title} (${n.filename})${n.lastModified ? ` · edited ${n.lastModified}` : ""}`)
            .join("\n")
        );
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "update_note",
    'Edit an existing note in place: replace its content and/or rename it. Use this to change a note; create_note always makes a new one. The title must match exactly (case and punctuation ignored). Folder defaults to "default".',
    {
      folder: z.string().optional().describe('Folder name, defaults to "default"'),
      title: z.string().describe("Current title of the note"),
      content: z.string().optional().describe("New body; replaces the whole note"),
      new_title: z.string().optional().describe("New title, if renaming"),
    },
    async ({ folder, title, content, new_title }) => {
      try {
        const summary = await storage.updateNote({ folder, title, content, newTitle: new_title });
        return textResult(`Updated "${summary.title}" in folder "${summary.folder}" (${summary.filename}).`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "delete_note",
    'Delete a note. The title must match exactly (case and punctuation ignored). It can be restored from the Taskpad page right after. Folder defaults to "default".',
    {
      folder: z.string().optional().describe('Folder name, defaults to "default"'),
      title: z.string().describe("Title of the note to delete"),
    },
    async ({ folder, title }) => {
      try {
        const summary = await storage.deleteNote({ folder, title });
        return textResult(`Deleted "${summary.title}" from folder "${summary.folder}".`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "search_notes",
    "Search note contents for a text query. If folder is omitted, searches across all folders.",
    {
      query: z.string().describe("Text to search for"),
      folder: z.string().optional().describe("Folder name; omit to search all folders"),
    },
    async ({ query, folder }) => {
      try {
        const results = await storage.searchNotes({ query, folder });
        if (!results.length) return textResult("No matches found.");
        return textResult(
          results
            .map((r) => `[${r.folder}] ${r.title} (${r.filename}): ${r.snippet}`)
            .join("\n")
        );
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "get_folder_all_notes",
    'Fetch every note in a folder as one combined document, each note as its own section. If folder is omitted, uses the "default" folder.',
    {
      folder: z.string().optional().describe('Folder name, defaults to "default"'),
    },
    async ({ folder }) => {
      try {
        const result = await storage.getFolderAllNotes(folder);
        return textResult(result.content || `No notes in folder "${result.folder}".`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "add_journal",
    "Add a time-stamped entry to today's journal note (Pacific date, title YYYY-MM-DD); creates the note if missing. Use ONLY when Peter says journal, diary or today's entry; a generic note goes to quick_note. Filing an older quick note: pass at = its stamp; the entry goes to that date's note, in time order.",
    {
      text: z.string().describe("The journal entry"),
      at: z.string().optional().describe('When it happened, "YYYYMMDD h:mm AM" (Pacific), e.g. a quick note\'s title "20261205 9:41 AM"; omit for now'),
    },
    async ({ text, at }) => {
      try {
        const s = await storage.addJournal(text, at);
        return textResult(`Added to journal "${s.title}" ${s.filename}.`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "append_to_note",
    "Add text to the end of an existing note without rewriting it (e.g. a line on a list). If the text is a table row (starts with |) and the note has a table, it goes in as the table's first row, newest on top (e.g. a weight log). Title must match exactly.",
    {
      folder: z.string().optional().describe('Folder name, defaults to "default"'),
      title: z.string().describe("Title of the note"),
      text: z.string().describe("Text or table row to add"),
    },
    async ({ folder, title, text }) => {
      try {
        const s = await storage.appendToNote({ folder, title, text });
        return textResult(`Appended to "${s.title}" in folder "${s.folder}".`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "delete_folder",
    "Delete a folder and everything in it. Without confirm: true it only reports what would be deleted; show that to Peter and get a yes first. The fixed folders inbox, journal, ctx and skills can't be deleted.",
    {
      folder: z.string().describe("Folder name"),
      confirm: z.boolean().optional().describe("true only after Peter said yes"),
    },
    async ({ folder, confirm }) => {
      try {
        return textResult(await storage.deleteFolder(folder, confirm === true));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "move_note",
    "Move a note to another folder. Both are given by path. The target must exist.",
    {
      folder: z.string().optional().describe('Current folder path, defaults to "default"'),
      title: z.string().describe("Title of the note"),
      to_folder: z.string().describe('Target folder path, e.g. "Personal/Lists"'),
    },
    async ({ folder, title, to_folder }) => {
      try {
        const s = await storage.moveNote({ folder, title, toFolder: to_folder });
        return textResult(`Moved "${s.title}" to "${s.folder}".`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "move_folder",
    'Move a folder with everything in it under another folder, or to the top level with to: "". Fails past 5 levels. Fixed folders (inbox, journal, ctx, skills) can\'t be moved.',
    {
      folder: z.string().describe("Folder path to move"),
      to: z.string().describe('New parent folder path, or "" for top level'),
    },
    async ({ folder, to }) => {
      try {
        return textResult(`Moved to "${await storage.moveFolder(folder, to)}".`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // ---- Tasks (2.4.1 G1): same list as the Tasks page ----
  const color = z.enum(storage.TASK_COLORS);
  const due = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

  server.tool(
    "list_tasks",
    "List Peter's tasks from the Tasks page, in page order. Defaults to active tasks.",
    { status: z.enum(["active", "done", "backlog", "expired", "all"]).optional().describe('Defaults to "active"') },
    async ({ status }) => {
      try {
        const tasks = await storage.listTasks(status ?? "active");
        if (!tasks.length) return textResult(`No ${status ?? "active"} tasks.\nOpen: ${storage.TASKS_URL}`);
        return textResult(`${tasks.map(taskLine).join("\n")}\nOpen: ${storage.TASKS_URL}`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "get_task",
    "Get one task by id, including its details (Markdown).",
    { id: z.string().describe("Task id (from list_tasks)") },
    async ({ id }) => {
      try {
        const t = await storage.getTask(id);
        const links = t.linked_note_ids?.length ? `\nLinked notes: ${t.linked_note_ids.length}` : "";
        return textResult(`${taskText(t, "Task")}${links}\n\nDetails:\n${t.details || "(none)"}`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "add_task",
    "Add a task to the Tasks page. Convert dates like 'Friday' to YYYY-MM-DD. With no color, the last color Peter used on the page is used (AI tasks never change it).",
    {
      title: z.string().describe("Short task title"),
      due: due.optional().describe("Due date, YYYY-MM-DD"),
      color: color.optional().describe("gray, green, yellow, red, work (red with W) or buy (purple with B); omit to reuse the last color"),
      details: z.string().optional().describe("Longer Markdown details"),
      session: z.string().optional().describe("Name of this AI chat or session, shown on the task as 'Added by AI · name'"),
      link: z.string().optional().describe('A note to link, by path "{folder}/{note}", e.g. "Health/Weight". Unknown note = error, no task added'),
    },
    async (args) => {
      try {
        return textResult(taskText(await storage.addTask(args), "Added"));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "update_task",
    "Change a task: only the fields given change. details replaces the whole details text.",
    {
      id: z.string().describe("Task id"),
      title: z.string().optional(),
      due: z.union([due, z.literal("")]).optional().describe('YYYY-MM-DD, or "" to clear'),
      color: color.optional(),
      details: z.string().optional().describe("New Markdown details (replaces them)"),
      status: z.enum(storage.TASK_STATUSES).optional().describe("active, done, backlog or expired"),
    },
    async ({ id, ...rest }) => {
      try {
        return textResult(taskText(await storage.updateTask(id, rest), "Updated"));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "complete_task",
    "Mark a task done (same as ticking it on the Tasks page).",
    { id: z.string().describe("Task id") },
    async ({ id }) => {
      try {
        return textResult(taskText(await storage.updateTask(id, { status: "done" }), "Completed"));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "delete_task",
    "Delete a task from the Tasks page. Only when Peter asks to delete it; finished tasks use complete_task.",
    { id: z.string().describe("Task id") },
    async ({ id }) => {
      try {
        const t = await storage.getTask(id);
        await storage.deleteTask(id);
        return textResult(`Deleted task "${t.title}".`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  return server;
}
