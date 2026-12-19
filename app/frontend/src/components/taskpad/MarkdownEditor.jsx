// Obsidian-style live-preview Markdown editor (Requirements_Taskpad section 5),
// built on CodeMirror 6. Lines with the cursor show raw Markdown; every other
// line renders headings, bold, italic, bullets and tables.
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { EditorSelection, EditorState, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, keymap, placeholder } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentLess, insertTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, indentUnit, syntaxTree } from "@codemirror/language";
import { stampNow } from "../../lib/notes";

// 2.4.4 N5: a Markdown list line ("-", "*", "+", "1.", "- [ ]").
const LIST_LINE = /^\s*(?:[-*+]|\d+[.)])(?:\s|$)/;

function listLinesIn(state) {
  const lines = new Map();
  for (const r of state.selection.ranges) {
    for (let n = state.doc.lineAt(r.from).number; n <= state.doc.lineAt(r.to).number; n++) {
      lines.set(n, state.doc.line(n));
    }
  }
  const all = [...lines.values()];
  return all.length && all.every((l) => LIST_LINE.test(l.text)) ? all : null;
}

// Tab on a list line indents it one level (a tab at the line start, like Obsidian);
// Tab elsewhere inserts a tab. Focus never leaves the editor.
function indentList(view) {
  const lines = listLinesIn(view.state);
  if (!lines) return insertTab(view);
  view.dispatch(view.state.update({
    changes: lines.map((l) => ({ from: l.from, insert: "\t" })), userEvent: "input.indent",
  }));
  return true;
}

function outdentList(view) {
  const lines = listLinesIn(view.state);
  if (!lines) return indentLess(view);
  const changes = [];
  for (const l of lines) {
    const m = /^(\t| {1,4})/.exec(l.text);
    if (m) changes.push({ from: l.from, to: l.from + m[1].length });
  }
  if (changes.length) view.dispatch(view.state.update({ changes, userEvent: "delete.dedent" }));
  return true;
}

// 2.4.4 N4: insert the "YYYYMMDD h:mm AM" stamp at the cursor.
function insertStamp(view) {
  view.dispatch(view.state.replaceSelection(stampNow()));
  view.focus();
  return true;
}

class BulletWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-md-bullet";
    span.textContent = "•";
    return span;
  }
}

// "- [ ]" / "- [x]" render as a clickable checkbox, like Obsidian (2.4.1 H1).
class CheckboxWidget extends WidgetType {
  constructor(checked, pos) { super(); this.checked = checked; this.pos = pos; }
  eq(other) { return other.checked === this.checked && other.pos === this.pos; }
  toDOM(view) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "cm-md-checkbox";
    box.checked = this.checked;
    box.setAttribute("aria-label", this.checked ? "Done" : "Not done");
    box.addEventListener("mousedown", (e) => {
      e.preventDefault(); // toggle without moving the cursor into the line
      view.dispatch({ changes: { from: this.pos + 1, to: this.pos + 2, insert: this.checked ? " " : "x" } });
    });
    return box;
  }
  ignoreEvent() { return true; }
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}

function stripInline(text) {
  return text.replace(/(\*\*|__)(.+?)\1/g, "$2").replace(/(\*|_)(.+?)\1/g, "$2");
}

class TableWidget extends WidgetType {
  constructor(source) { super(); this.source = source; }
  eq(other) { return other.source === this.source; }
  toDOM() {
    const wrap = document.createElement("div");
    wrap.className = "cm-md-table-wrap"; // scrolls sideways on phones (req 7.1)
    const table = document.createElement("table");
    const lines = this.source.split("\n").filter((l) => l.trim());
    lines.forEach((line, i) => {
      if (i === 1) return; // the |---|---| delimiter row
      const tr = document.createElement("tr");
      for (const cell of splitRow(line)) {
        const el = document.createElement(i === 0 ? "th" : "td");
        el.textContent = stripInline(cell);
        if (i > 0 && /^\*\*.*\*\*$/.test(cell)) el.style.fontWeight = "700";
        tr.appendChild(el);
      }
      table.appendChild(tr);
    });
    wrap.appendChild(table);
    return wrap;
  }
  ignoreEvent() { return false; } // a click moves the cursor into the table -> raw (5.5)
}

const bullet = Decoration.replace({ widget: new BulletWidget() });
const hide = Decoration.replace({});
const bold = Decoration.mark({ class: "cm-md-bold" });
const italic = Decoration.mark({ class: "cm-md-italic" });
const headingLine = [1, 2, 3].map((n) => Decoration.line({ class: `cm-md-h${n}` }));
const activeLine = Decoration.line({ class: "cm-md-active" });
const rawTableLine = Decoration.line({ class: "cm-md-raw-table" });
const doneText = Decoration.mark({ class: "cm-md-done" });
// 2.4.4 N6: clickable links; the URL travels on the element as data-href.
const linkMark = (href) => Decoration.mark({ class: "cm-md-link", attributes: { "data-href": href, title: href } });
const safeHref = (url) => (/^https?:\/\//i.test(url) ? url : null);

function activeLines(state) {
  const lines = new Set();
  for (const r of state.selection.ranges) {
    const first = state.doc.lineAt(r.from).number;
    const last = state.doc.lineAt(r.to).number;
    for (let n = first; n <= last; n++) lines.add(n);
  }
  return lines;
}

function buildDecorations(state, focused) {
  const tree = ensureSyntaxTree(state, state.doc.length, 200) || syntaxTree(state);
  // While the editor isn't focused, every line renders (nothing is being edited).
  const active = focused ? activeLines(state) : new Set();
  const isActive = (pos) => active.has(state.doc.lineAt(pos).number);
  const spansActive = (from, to) => {
    for (let n = state.doc.lineAt(from).number; n <= state.doc.lineAt(to).number; n++) {
      if (active.has(n)) return true;
    }
    return false;
  };
  const decos = [];
  for (const n of active) decos.push(activeLine.range(state.doc.line(n).from));

  tree.iterate({
    enter(node) {
      const { name, from, to } = node;
      const heading = /^ATXHeading(\d)$/.exec(name);
      if (heading) {
        const level = Math.min(Number(heading[1]), 3);
        decos.push(headingLine[level - 1].range(state.doc.lineAt(from).from));
        if (!isActive(from)) {
          const mark = node.node.getChild("HeaderMark");
          if (mark) {
            const end = state.sliceDoc(mark.to, mark.to + 1) === " " ? mark.to + 1 : mark.to;
            if (end > mark.from) decos.push(hide.range(mark.from, end));
          }
        }
        return;
      }
      if (name === "StrongEmphasis" || name === "Emphasis") {
        if (to > from) decos.push((name === "StrongEmphasis" ? bold : italic).range(from, to));
        if (!isActive(from)) {
          for (const mark of node.node.getChildren("EmphasisMark")) {
            decos.push(hide.range(mark.from, mark.to));
          }
        }
        return;
      }
      if (name === "TaskMarker") {
        const checked = /x/i.test(state.sliceDoc(from, to));
        if (!isActive(from)) {
          decos.push(Decoration.replace({ widget: new CheckboxWidget(checked, from) }).range(from, to));
        }
        const lineEnd = state.doc.lineAt(from).to;
        const textStart = state.sliceDoc(to, to + 1) === " " ? to + 1 : to;
        if (checked && lineEnd > textStart) decos.push(doneText.range(textStart, lineEnd));
        return;
      }
      if (name === "ListMark" && !isActive(from)) {
        const text = state.sliceDoc(from, to);
        if (/^ \[[ xX]\]/.test(state.sliceDoc(to, to + 4))) {
          decos.push(hide.range(from, to + 1)); // the checkbox replaces the bullet
          return;
        }
        if (text === "-" || text === "*" || text === "+") decos.push(bullet.range(from, to));
        return;
      }
      if (name === "Link") {
        const urlNode = node.node.getChild("URL");
        const href = urlNode && safeHref(state.sliceDoc(urlNode.from, urlNode.to));
        const marks = node.node.getChildren("LinkMark");
        if (href && marks.length >= 2) {
          const textFrom = marks[0].to;
          const textTo = marks[1].from;
          if (textTo > textFrom) decos.push(linkMark(href).range(textFrom, textTo));
          if (!isActive(from)) {
            decos.push(hide.range(from, textFrom)); // "["
            decos.push(hide.range(textTo, to)); // "](url)"
          }
        }
        return false;
      }
      if (name === "URL" || name === "Autolink") {
        const raw = state.sliceDoc(from, to).replace(/^<|>$/g, "");
        const href = safeHref(raw);
        if (href && to > from) decos.push(linkMark(href).range(from, to));
        return false;
      }
      if (name === "Table") {
        if (!spansActive(from, to)) {
          const start = state.doc.lineAt(from).from;
          const end = state.doc.lineAt(to).to;
          const widget = new TableWidget(state.sliceDoc(start, end));
          decos.push(Decoration.replace({ widget, block: true }).range(start, end));
        } else {
          // Being edited: raw Markdown in monospace (5.5).
          for (let n = state.doc.lineAt(from).number; n <= state.doc.lineAt(to).number; n++) {
            decos.push(rawTableLine.range(state.doc.line(n).from));
          }
        }
        return false;
      }
    },
  });
  return Decoration.set(decos, true);
}

// Focus lives in editor state, so a focus change re-renders the decorations.
const setFocused = StateEffect.define();
const focusedField = StateField.define({
  create: () => false,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setFocused)) value = e.value;
    return value;
  },
});

const livePreview = StateField.define({
  create: (state) => buildDecorations(state, false),
  update(value, tr) {
    const focusChanged = tr.effects.some((e) => e.is(setFocused));
    if (tr.docChanged || tr.selection || focusChanged) {
      return buildDecorations(tr.state, tr.state.field(focusedField));
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

// Matches the Claude Design canvas "Taskpad" (note card typography).
const theme = EditorView.theme({
  "&": { fontSize: "16px", color: "#1f2328", backgroundColor: "transparent" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "'Segoe UI', system-ui, -apple-system, sans-serif", lineHeight: "1.6" },
  ".cm-content": { padding: "0 0 140px 0", caretColor: "#1f2328", overflowWrap: "anywhere" },
  ".cm-line": { padding: "1px 4px", borderRadius: "4px" },
  ".cm-md-active": { backgroundColor: "#f3f6fd" },
  ".cm-md-h1": { fontSize: "26px", fontWeight: "700", lineHeight: "1.3", paddingTop: "14px", paddingBottom: "4px" },
  ".cm-md-h2": { fontSize: "21px", fontWeight: "700", lineHeight: "1.35", paddingTop: "12px", paddingBottom: "2px" },
  ".cm-md-h3": { fontSize: "17.5px", fontWeight: "700", lineHeight: "1.4", paddingTop: "10px", paddingBottom: "2px", color: "#3a3f47" },
  ".cm-md-bold": { fontWeight: "700" },
  ".cm-md-italic": { fontStyle: "italic" },
  ".cm-md-bullet": { color: "#6b717a", display: "inline-block", width: "1.1em" },
  ".cm-md-checkbox": { width: "15px", height: "15px", margin: "0 7px 0 1px", verticalAlign: "-2px", cursor: "pointer", accentColor: "#2563eb" },
  ".cm-md-done": { color: "#8b919a", textDecoration: "line-through" },
  ".cm-md-raw-table": { fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace", fontSize: "14.5px" },
  ".cm-md-table-wrap": { overflowX: "auto", margin: "6px 0", padding: "0 4px", cursor: "text" },
  ".cm-md-table-wrap table": {
    minWidth: "100%", borderCollapse: "separate", borderSpacing: "0", fontSize: "15px",
    border: "1px solid #e1e4e8", borderRadius: "4px",
  },
  ".cm-md-table-wrap th, .cm-md-table-wrap td": {
    minWidth: "96px", padding: "6px 12px", textAlign: "left",
    borderRight: "1px solid #eef0f2", borderBottom: "1px solid #eef0f2",
  },
  ".cm-md-table-wrap th": { backgroundColor: "#f6f7f9", fontWeight: "600", borderColor: "#e1e4e8" },
  ".cm-md-table-wrap tr:last-child td": { borderBottom: "none" },
  ".cm-md-table-wrap th:last-child, .cm-md-table-wrap td:last-child": { borderRight: "none" },
  ".cm-placeholder": { color: "#8b919a" },
  ".cm-md-link": { color: "#2563eb", textDecoration: "underline", cursor: "pointer" },
});

// 2.4.4 N6: a click on a link opens it in a new tab when the cursor isn't on that
// line; on the line being edited, Ctrl/⌘+click opens it (a plain click edits).
const linkClicks = EditorView.domEventHandlers({
  mousedown(e, view) {
    if (e.button !== 0) return false;
    const el = e.target instanceof Element ? e.target.closest("[data-href]") : null;
    if (!el) return false;
    const pos = view.posAtDOM(el);
    const editing = view.hasFocus && activeLines(view.state).has(view.state.doc.lineAt(pos).number);
    if (editing && !(e.ctrlKey || e.metaKey)) return false;
    e.preventDefault();
    window.open(el.getAttribute("data-href"), "_blank", "noopener,noreferrer");
    return true;
  },
});

function createState(doc, handlers) {
  return EditorState.create({
    doc,
    extensions: [
      history(),
      EditorView.lineWrapping,
      markdown({ base: markdownLanguage }), // includes Enter/Backspace list handling (5.4)
      indentUnit.of("\t"), // 2.4.4 N5: list levels are tabs, like Obsidian (Enter keeps them as tabs)
      focusedField,
      livePreview,
      linkClicks,
      EditorView.focusChangeEffect.of((_state, focusing) => setFocused.of(focusing)),
      placeholder("Start writing…"),
      theme,
      EditorView.contentAttributes.of({ "aria-label": "Note body", spellcheck: "true" }),
      keymap.of([
        { key: "Mod-s", preventDefault: true, run: () => { handlers.current.onSave?.(); return true; } },
        { key: "Escape", run: (view) => { view.contentDOM.blur(); return true; } },
        { key: "Tab", run: indentList, shift: outdentList, preventDefault: true },
        { key: "Mod-Shift-d", preventDefault: true, run: insertStamp },
        {
          key: "ArrowUp",
          run: (view) => {
            const sel = view.state.selection.main;
            if (!sel.empty || view.state.doc.lineAt(sel.head).number !== 1) return false;
            handlers.current.onExitTop?.();
            return true;
          },
        },
        ...historyKeymap,
        ...defaultKeymap,
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) handlers.current.onChange?.(update.state.doc.toString());
      }),
    ],
  });
}

export const MarkdownEditor = forwardRef(function MarkdownEditor(
  { docKey, value, onChange, onSave, onExitTop }, ref,
) {
  const host = useRef(null);
  const view = useRef(null);
  const handlers = useRef({});
  handlers.current = { onChange, onSave, onExitTop };

  useEffect(() => {
    view.current = new EditorView({ parent: host.current, state: createState(value, handlers) });
    return () => view.current.destroy();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A different note (or a reload of this one): fresh document and undo history.
  const firstKey = useRef(docKey);
  useEffect(() => {
    if (firstKey.current === docKey) { firstKey.current = null; return; }
    view.current.setState(createState(value, handlers));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey]);

  useImperativeHandle(ref, () => ({
    focusStart() {
      const v = view.current;
      v.focus();
      v.dispatch({ selection: EditorSelection.cursor(0), scrollIntoView: true });
    },
    focusEnd() {
      const v = view.current;
      v.focus();
      v.dispatch({ selection: EditorSelection.cursor(v.state.doc.length), scrollIntoView: true });
    },
    insertStamp() { insertStamp(view.current); },
  }));

  // Clicking the empty space below the note continues at the end (5.4).
  const onMouseDown = (e) => {
    const v = view.current;
    if (!v || v.dom.contains(e.target)) return;
    e.preventDefault();
    v.focus();
    v.dispatch({ selection: EditorSelection.cursor(v.state.doc.length), scrollIntoView: true });
  };

  return (
    <div className="relative">
      {/* 2.4.4 N4: the 🕒 button inserts the stamp; mousedown keeps the cursor where it is. */}
      <div className="flex justify-end">
        <button type="button" title="Insert date and time (Ctrl/⌘+Shift+D)" aria-label="Insert date and time"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => view.current && insertStamp(view.current)}
          className="rounded-md px-1.5 py-0.5 text-[14px] leading-none text-[#6b717a] hover:bg-[#eef1f5] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2563eb]">
          🕒
        </button>
      </div>
      <div ref={host} onMouseDown={onMouseDown} aria-label="Note content" className="min-h-[200px] cursor-text pb-2" />
    </div>
  );
});
