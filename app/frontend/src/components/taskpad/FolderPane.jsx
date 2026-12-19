// Left pane: folder tree (up to 5 levels) and notes (2.4.1 A3).
// Visual design: Claude Design canvas "Taskpad v2.4" (P8YBrAQNSS83SuiJou4HWA), sidebar card.
import { useEffect, useRef, useState } from "react";
import { MAX_DEPTH, childFolders, groupByMonth, isDatedFolder, isFixed, isInternalRoot } from "../../lib/notes";

const focusRing = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#2563eb]";
const INDENT = 14; // px per level

// 2.4.4 N7: what is being dragged ({ kind: "note" | "folder", id, parentId }). The browser
// hides drag data until the drop, so the target reads it from here while hovering.
let dragging = null;
const DRAG_TYPE = "application/x-taskpad-item";

function dragProps(item, enabled = true) {
  if (!enabled) return {};
  return {
    draggable: true,
    onDragStart: (e) => {
      dragging = item;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(item));
      e.dataTransfer.setData("text/plain", item.name || "");
    },
    onDragEnd: () => { dragging = null; },
  };
}

// A drop target: highlights while an item hovers over it, calls onDrop(item, targetId).
function useDropTarget(targetId, onDrop) {
  const [over, setOver] = useState(false);
  const depthRef = useRef(0);
  const props = {
    onDragEnter: (e) => {
      if (!dragging) return;
      e.preventDefault();
      depthRef.current += 1;
      setOver(true);
    },
    onDragOver: (e) => {
      if (!dragging) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
    },
    onDragLeave: () => {
      depthRef.current = Math.max(0, depthRef.current - 1);
      if (!depthRef.current) setOver(false);
    },
    onDrop: (e) => {
      e.preventDefault();
      e.stopPropagation();
      depthRef.current = 0;
      setOver(false);
      const item = dragging;
      dragging = null;
      if (item && onDrop) onDrop(item, targetId);
    },
  };
  return [over, props];
}

function TrashIcon() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.6 6.8v4.4M9.4 6.8v4.4" />
    </svg>
  );
}

function NoteRow({ note, folderId, current, indent, onOpen, onDelete }) {
  const label = note.name || "Untitled";
  return (
    <li className="group flex items-center gap-0.5" style={{ paddingLeft: indent }}
      {...dragProps({ kind: "note", id: note.id, parentId: folderId, name: label })}>
      <button
        type="button"
        onClick={() => onOpen(note)}
        aria-current={current ? "page" : undefined}
        className={`flex-1 min-w-0 block text-left truncate rounded-r-[5px] border-l-2 px-2.5 py-[5px] text-[14px] ${focusRing} ${
          current
            ? "border-[#2563eb] bg-[#e8eefc] font-semibold text-[#1d4ed8]"
            : "border-transparent text-[#3a3f47] hover:bg-[#eef1f5]"
        }`}
      >
        {label}
      </button>
      <button
        type="button"
        onClick={() => onDelete(note)}
        aria-label={`Delete note ${label}`}
        title={`Delete note ${label}`}
        className={`flex-none flex h-[26px] w-[26px] items-center justify-center rounded-[5px] text-[#6b717a] hover:bg-[#fdecec] hover:text-[#b42318] focus:opacity-100 [@media(hover:none)]:opacity-100 ${focusRing} ${
          current ? "opacity-100" : "opacity-0 group-hover:opacity-100"
        }`}
      >
        <TrashIcon />
      </button>
    </li>
  );
}

// One-line name input, used for a new folder and for rename.
function NameInput({ id, initial = "", placeholder, label, indent = 0, onSubmit, onCancel }) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const done = useRef(false);
  const ref = useRef(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const submit = async () => {
    if (done.current) return;
    if (!name.trim() || name.trim() === initial) { done.current = true; return onCancel(); }
    setBusy(true);
    const ok = await onSubmit(name);
    setBusy(false);
    if (ok) { done.current = true; onCancel(); }
  };
  return (
    <div className="mb-1 flex items-center gap-1 px-1" style={{ paddingLeft: indent + 4 }}>
      <span aria-hidden="true" className="pl-1">📁</span>
      <label htmlFor={id} className="sr-only">{label}</label>
      <input
        id={id}
        ref={ref}
        value={name}
        disabled={busy}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); submit(); }
          if (e.key === "Escape") { e.preventDefault(); done.current = true; onCancel(); }
        }}
        onBlur={() => { if (!busy) submit(); }}
        placeholder={placeholder}
        className="min-w-0 flex-1 rounded-md border border-[#2563eb] px-2 py-1 text-[14px] text-[#1f2328] outline-none placeholder:text-[#8b919a]"
      />
    </div>
  );
}

function FolderMenu({ folder, folders, onAction, onClose }) {
  const ref = useRef(null);
  useEffect(() => {
    ref.current?.querySelector("button")?.focus();
    const away = (e) => { if (ref.current && !ref.current.contains(e.target)) onClose(); };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [onClose]);
  const fixed = isFixed(folder, folders);
  const items = [
    folder.depth < MAX_DEPTH - 1 && ["subfolder", "New subfolder"],
    !fixed && ["move", "Move to…"],
    !fixed && ["rename", "Rename"],
    !fixed && ["delete", "Delete…"],
  ].filter(Boolean);
  return (
    <div ref={ref} role="menu" aria-label={`Folder actions for ${folder.name}`}
      onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}
      className="absolute right-1 top-8 z-30 min-w-[160px] rounded-lg border border-[#e6e8eb] bg-white py-1 shadow-[0_6px_20px_rgba(0,0,0,0.12)]">
      {items.map(([key, label]) => (
        <button key={key} type="button" role="menuitem"
          onClick={() => { onClose(); onAction(key, folder); }}
          className={`block w-full px-3 py-1.5 text-left text-[14px] hover:bg-[#f6f7f9] ${focusRing} ${
            key === "delete" ? "text-[#b42318]" : "text-[#1f2328]"}`}>
          {label}
        </button>
      ))}
      {fixed && <p className="px-3 pt-1 pb-1.5 text-[12px] text-[#6b717a]">Fixed folder: can't be moved, renamed or deleted.</p>}
    </div>
  );
}

function FolderNode(props) {
  const {
    folder, folders, notesByFolder, openFolderId, expanded, currentId, creatingFolder, renamingId,
    onFolderClick, onCreate, onOpenNote, onDeleteNote, onCreateFolder, onCancelFolder,
    onFolderAction, onRename, onCancelRename, onDrop,
  } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  const [over, dropProps] = useDropTarget(folder.id, onDrop);
  const internal = isInternalRoot(folder); // 2.4.4 F2: shown last, in gray
  const notes = notesByFolder[folder.id] || [];
  const kids = childFolders(folders, folder.id);
  const open = expanded.has(folder.id);
  const indent = (folder.depth - 1) * INDENT;
  const canHoldNotes = folder.depth < MAX_DEPTH;
  const groups = isDatedFolder(notes) && notes.length > 1 ? groupByMonth(notes) : [{ label: null, notes }];
  const pinned = !folder.parent_id && folder.name === "inbox";

  if (renamingId === folder.id) {
    return (
      <li className="mb-1">
        <NameInput id={`tp-rename-${folder.id}`} initial={folder.name} label="Folder name" indent={indent}
          onSubmit={(name) => onRename(folder, name)} onCancel={onCancelRename} />
      </li>
    );
  }

  return (
    <li className="mb-0.5">
      <div className={`relative flex items-center gap-1 rounded-md ${
          over ? "bg-[#e8eefc] ring-2 ring-[#2563eb]" : folder.id === openFolderId ? "bg-[#f6f7f9]" : ""}`}
        style={{ paddingLeft: indent }}
        data-drop-folder={folder.name}
        {...dropProps}
        {...dragProps({ kind: "folder", id: folder.id, parentId: folder.parent_id || null, name: folder.name },
          !isFixed(folder, folders))}>
        <button
          type="button"
          onClick={() => onFolderClick(folder)}
          aria-expanded={open}
          className={`flex-1 min-w-0 flex items-center gap-2 rounded-md py-[6px] pl-2 pr-1 text-left text-[15px] ${
            folder.depth === 1 ? "font-semibold" : "font-medium"} ${internal ? "text-[#8b919a]" : "text-[#1f2328]"} ${focusRing}`}
        >
          <span aria-hidden="true" className="w-3 text-[11px] text-[#6b717a]">{open ? "▾" : "▸"}</span>
          <span aria-hidden="true">{pinned ? "📥" : open ? "📂" : "📁"}</span>
          <span className="flex-1 min-w-0 truncate">{folder.name}</span>
          {pinned && (
            <span title="Pinned" className="rounded bg-[#fef3c7] px-[5px] text-[10.5px] font-semibold text-[#92400e]">PINNED</span>
          )}
          <span className="text-[12.5px] font-normal text-[#6b717a]">
            {notes.length}<span className="sr-only"> notes</span>
          </span>
        </button>
        {canHoldNotes && (
          <button
            type="button"
            onClick={() => onCreate(folder)}
            aria-label={`New note in ${folder.name}`}
            title={`New note in ${folder.name}`}
            className={`flex-none flex h-7 w-7 items-center justify-center rounded-md border border-[#d6d9de] bg-white p-0 text-[18px] leading-none text-[#2563eb] hover:border-[#2563eb] hover:bg-[#e8eefc] ${focusRing}`}
          >
            +
          </button>
        )}
        <button
          type="button"
          onClick={() => setMenuOpen((o) => !o)}
          aria-label={`Folder actions for ${folder.name}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title="More"
          className={`flex-none mr-1 flex h-7 w-6 items-center justify-center rounded-md text-[16px] leading-none text-[#6b717a] hover:bg-[#eef1f5] ${focusRing}`}
        >
          ⋯
        </button>
        {menuOpen && <FolderMenu folder={folder} folders={folders} onAction={onFolderAction} onClose={() => setMenuOpen(false)} />}
      </div>

      {creatingFolder?.parentId === folder.id && (
        <NameInput id="tp-new-subfolder" placeholder="Subfolder name, then Enter" label="New subfolder name"
          indent={indent + INDENT} onSubmit={(name) => onCreateFolder(name, folder.id)} onCancel={onCancelFolder} />
      )}

      {open && (kids.length > 0 || notes.length > 0) && (
        <div className="pt-0.5 pb-1">
          {kids.length > 0 && (
            <ul>
              {kids.map((kid) => <FolderNode key={kid.id} {...props} folder={kid} />)}
            </ul>
          )}
          {groups.map((group) => (
            <div key={group.label || "all"}>
              {group.label && (
                <div className="pt-2 pb-[3px] pr-2.5 text-[11.5px] font-semibold tracking-[0.5px] text-[#6b717a]"
                  style={{ paddingLeft: indent + INDENT + 18 }}>
                  {group.label}
                </div>
              )}
              <ul>
                {group.notes.map((note) => (
                  <NoteRow key={note.id} note={note} folderId={folder.id} current={note.id === currentId} indent={indent + INDENT + 18}
                    onOpen={onOpenNote} onDelete={onDeleteNote} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </li>
  );
}

export function FolderPane(props) {
  const { folders, creatingFolder, onStartFolder, onCreateFolder, onCancelFolder, onDrop } = props;
  const roots = childFolders(folders, null);
  // Dropping a folder on the "Folders" header moves it to the top level (2.4.4 N7).
  const [over, dropProps] = useDropTarget(null, onDrop);
  return (
    <>
      <div className={`flex items-center justify-between rounded-md px-2 pt-1 pb-2 ${over ? "bg-[#e8eefc] ring-2 ring-[#2563eb]" : ""}`}
        data-drop-folder="(top level)" {...dropProps}>
        <span className="text-[12px] font-semibold tracking-[0.7px] text-[#6b717a]">FOLDERS</span>
        <button
          type="button"
          onClick={() => onStartFolder(null)}
          title="New top-level folder"
          className={`rounded-md px-1.5 py-0.5 text-[12.5px] font-medium text-[#2563eb] hover:bg-[#e8eefc] ${focusRing}`}
        >
          + Folder
        </button>
      </div>
      {creatingFolder && creatingFolder.parentId === null && (
        <NameInput id="tp-new-folder" placeholder="Folder name, then Enter" label="New folder name"
          onSubmit={(name) => onCreateFolder(name, null)} onCancel={onCancelFolder} />
      )}
      {roots.length === 0 && !creatingFolder && (
        <p className="px-2 text-sm text-[#6b717a]">No folders yet.</p>
      )}
      <ul>
        {roots.map((folder) => <FolderNode key={folder.id} {...props} folder={folder} />)}
      </ul>
    </>
  );
}
