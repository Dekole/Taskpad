import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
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
Before your first write in a conversation, read the map: get_note(project: "skills", title: "README").
Routing:
- Tasks ("add a task", "what's on my list", "mark X done") -> the task tools (list_tasks, add_task, ...). Never notes.
- A generic note ("take a note", "note that", "remember this") -> quick_note. It always makes a new note in inbox.
- Journal -> add_journal, only when Peter says journal, diary or today's entry.
- Anything else -> the normal note tools, naming the folder (project) by path, e.g. "Work/First Resonance".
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
    const capture = new McpServer({ name: "taskpad-mcp", version: "1.2.0" }, { instructions: CAPTURE_INSTRUCTIONS });
    registerQuickNote(capture);
    return capture;
  }
  const server = new McpServer({ name: "taskpad-mcp", version: "1.2.0" }, { instructions: INSTRUCTIONS });
  registerQuickNote(server);

  server.tool(
    "list_projects",
    'List every project (folder) by its path, e.g. "Work/First Resonance". Use these paths as the project argument of the other tools.',
    {},
    async () => {
      try {
        const projects = await storage.listProjects();
        return textResult(
          projects.length ? projects.join("\n") : "No projects yet."
        );
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "create_project",
    'Create a project (folder). Use a path for subfolders, e.g. "Work/First Resonance"; missing parents are created. Up to 5 levels counting the note.',
    { project: z.string().optional().describe('Project name or path, e.g. "Notes/Lists"') },
    async ({ project }) => {
      try {
        const created = await storage.createProject(project ?? storage.DEFAULT_PROJECT);
        return textResult(`Project "${created}" is ready.`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "create_note",
    'Create a new note with a title in a named project (folder). If project is omitted, the note goes to "inbox". For a generic "take a note", prefer quick_note. Every note must have a short title; if it is taken, the new note is named "Title (2)". To change an existing note, use update_note or append_to_note.',
    {
      project: z.string().optional().describe('Project name, defaults to "inbox"'),
      title: z.string().describe("Short title for the note"),
      content: z.string().describe("Body of the note"),
    },
    async ({ project, title, content }) => {
      try {
        const summary = await storage.saveNote({ project: project ?? storage.INBOX, title, content });
        return textResult(
          `Created "${summary.title}" in project "${summary.project}" (${summary.filename}).`
        );
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "get_note",
    'Retrieve a single note by title from a project (defaults to "default").',
    {
      project: z.string().optional().describe('Project name, defaults to "default"'),
      title: z.string().describe("Title (or slug) of the note to fetch"),
    },
    async ({ project, title }) => {
      try {
        const note = await storage.getNote({ project, title });
        return textResult(`# ${note.title}\n(project: ${note.project})\n\n${note.content}`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "list_notes",
    "List notes with their titles, newest first, with each note's last edit time (UTC). If project is omitted, lists notes across all projects.",
    {
      project: z.string().optional().describe("Project name; omit to list across all projects"),
    },
    async ({ project }) => {
      try {
        const notes = await storage.listNotes({ project });
        if (!notes.length) return textResult("No notes found.");
        return textResult(
          notes
            .map((n) => `[${n.project}] ${n.title} (${n.filename})${n.lastModified ? ` · edited ${n.lastModified}` : ""}`)
            .join("\n")
        );
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "update_note",
    'Edit an existing note in place: replace its content and/or rename it. Use this to change a note; create_note always makes a new one. The title must match exactly (case and punctuation ignored). Project defaults to "default".',
    {
      project: z.string().optional().describe('Project name, defaults to "default"'),
      title: z.string().describe("Current title of the note"),
      content: z.string().optional().describe("New body; replaces the whole note"),
      new_title: z.string().optional().describe("New title, if renaming"),
    },
    async ({ project, title, content, new_title }) => {
      try {
        const summary = await storage.updateNote({ project, title, content, newTitle: new_title });
        return textResult(`Updated "${summary.title}" in project "${summary.project}" (${summary.filename}).`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "delete_note",
    'Delete a note. The title must match exactly (case and punctuation ignored). It can be restored from the Taskpad page right after. Project defaults to "default".',
    {
      project: z.string().optional().describe('Project name, defaults to "default"'),
      title: z.string().describe("Title of the note to delete"),
    },
    async ({ project, title }) => {
      try {
        const summary = await storage.deleteNote({ project, title });
        return textResult(`Deleted "${summary.title}" from project "${summary.project}".`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "search_notes",
    "Search note contents for a text query. If project is omitted, searches across all projects.",
    {
      query: z.string().describe("Text to search for"),
      project: z.string().optional().describe("Project name; omit to search all projects"),
    },
    async ({ query, project }) => {
      try {
        const results = await storage.searchNotes({ query, project });
        if (!results.length) return textResult("No matches found.");
        return textResult(
          results
            .map((r) => `[${r.project}] ${r.title} (${r.filename}): ${r.snippet}`)
            .join("\n")
        );
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "get_project_all_notes",
    'Fetch every note in a project as one combined document, each note as its own section. If project is omitted, uses the "default" project.',
    {
      project: z.string().optional().describe('Project name, defaults to "default"'),
    },
    async ({ project }) => {
      try {
        const result = await storage.getProjectAllNotes(project);
        return textResult(result.content || `No notes in project "${result.project}".`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "add_journal",
    "Add a time-stamped entry to today's journal note (Pacific date, title YYYY-MM-DD); creates the note if missing. Use ONLY when Peter says journal, diary or today's entry; a generic note goes to quick_note.",
    { text: z.string().describe("The journal entry") },
    async ({ text }) => {
      try {
        const s = await storage.addJournal(text);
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
      project: z.string().optional().describe('Project name, defaults to "default"'),
      title: z.string().describe("Title of the note"),
      text: z.string().describe("Text or table row to add"),
    },
    async ({ project, title, text }) => {
      try {
        const s = await storage.appendToNote({ project, title, text });
        return textResult(`Appended to "${s.title}" in project "${s.project}".`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "delete_project",
    "Delete a project (folder) and everything in it. Without confirm: true it only reports what would be deleted; show that to Peter and get a yes first. The fixed folders inbox, journal, ctx and skills can't be deleted.",
    {
      project: z.string().describe("Project name"),
      confirm: z.boolean().optional().describe("true only after Peter said yes"),
    },
    async ({ project, confirm }) => {
      try {
        return textResult(await storage.deleteProject(project, confirm === true));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "move_note",
    "Move a note to another project (folder). Both are given by path. The target must exist.",
    {
      project: z.string().optional().describe('Current project path, defaults to "default"'),
      title: z.string().describe("Title of the note"),
      to_project: z.string().describe('Target project path, e.g. "Personal/Lists"'),
    },
    async ({ project, title, to_project }) => {
      try {
        const s = await storage.moveNote({ project, title, toProject: to_project });
        return textResult(`Moved "${s.title}" to "${s.project}".`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "move_project",
    'Move a project (folder) with everything in it under another project, or to the top level with to: "". Fails past 5 levels. Fixed folders (inbox, journal, ctx, skills) can\'t be moved.',
    {
      project: z.string().describe("Project path to move"),
      to: z.string().describe('New parent project path, or "" for top level'),
    },
    async ({ project, to }) => {
      try {
        return textResult(`Moved to "${await storage.moveProject(project, to)}".`);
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
    "Get one task by id, including its detail text (Markdown).",
    { id: z.string().describe("Task id (from list_tasks)") },
    async ({ id }) => {
      try {
        const t = await storage.getTask(id);
        return textResult(`${taskText(t, "Task")}\n\n${t.notes || "(no detail)"}`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "add_task",
    "Add a task to the Tasks page. Convert dates like 'Friday' to YYYY-MM-DD. With no color, the last color Peter used is kept.",
    {
      title: z.string().describe("Short task title"),
      due: due.optional().describe("Due date, YYYY-MM-DD"),
      color: color.optional().describe("gray, green, yellow or red; omit to reuse the last color"),
      detail: z.string().optional().describe("Longer Markdown detail"),
      session: z.string().optional().describe("Name of this AI chat or session, shown on the task as 'Added by AI · name'"),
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
    "Change a task: only the fields given change. detail replaces the whole detail text.",
    {
      id: z.string().describe("Task id"),
      title: z.string().optional(),
      due: z.union([due, z.literal("")]).optional().describe('YYYY-MM-DD, or "" to clear'),
      color: color.optional(),
      detail: z.string().optional().describe("New Markdown detail (replaces it)"),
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
