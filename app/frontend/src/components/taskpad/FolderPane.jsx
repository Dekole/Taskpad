// Left pane: folders and notes (Requirements_Taskpad section 2).
// Visual design: Claude Design canvas "Taskpad" (P8YBrAQNSS83SuiJou4HWA), sidebar card.
import { useState } from "react";
import { groupByMonth, isDatedFolder } from "../../lib/notes";

const focusRing = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#2563eb]";

function TrashIcon() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.6 6.8v4.4M9.4 6.8v4.4" />
    </svg>
  );
}

function NoteRow({ note, current, onOpen, onDelete }) {
  const label = note.name || "Untitled";
  return (
    <li className="group flex items-center gap-0.5">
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

function NewFolderInput({ onSubmit, onCancel }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!name.trim()) return onCancel();
    setBusy(true);
    const ok = await onSubmit(name);
    setBusy(false);
    if (ok) onCancel();
  };
  return (
    <div className="mb-1 flex items-center gap-1 px-1">
      <span aria-hidden="true" className="pl-1">📁</span>
      <label htmlFor="tp-new-folder" className="sr-only">New folder name</label>
      <input
        id="tp-new-folder"
        autoFocus
        value={name}
        disabled={busy}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); submit(); }
          if (e.key === "Escape") { e.preventDefault(); onCancel(); }
        }}
        onBlur={() => { if (!name.trim()) onCancel(); }}
        placeholder="Folder name, then Enter"
        className="min-w-0 flex-1 rounded-md border border-[#2563eb] px-2 py-1 text-[14px] text-[#1f2328] outline-none placeholder:text-[#8b919a]"
      />
    </div>
  );
}

export function FolderPane({
  folders, notesByFolder, openFolderId, expanded, currentId, creatingFolder,
  onFolderClick, onCreate, onOpenNote, onDeleteNote, onStartFolder, onCreateFolder, onCancelFolder,
}) {
  return (
    <>
      <div className="flex items-center justify-between px-2 pt-1 pb-2">
        <span className="text-[12px] font-semibold tracking-[0.7px] text-[#6b717a]">FOLDERS</span>
        <button
          type="button"
          onClick={onStartFolder}
          className={`rounded-md px-1.5 py-0.5 text-[12.5px] font-medium text-[#2563eb] hover:bg-[#e8eefc] ${focusRing}`}
        >
          + New folder
        </button>
      </div>
      {creatingFolder && <NewFolderInput onSubmit={onCreateFolder} onCancel={onCancelFolder} />}
      {folders.length === 0 && !creatingFolder && (
        <p className="px-2 text-sm text-[#6b717a]">No folders yet.</p>
      )}
      <ul>
        {folders.map((folder) => {
          const notes = notesByFolder[folder.id] || [];
          const open = expanded.has(folder.id);
          const groups = isDatedFolder(notes) && notes.length > 1 ? groupByMonth(notes) : [{ label: null, notes }];
          return (
            <li key={folder.id} className="mb-1">
              <div className={`flex items-center gap-1 rounded-md ${folder.id === openFolderId ? "bg-[#f6f7f9]" : ""}`}>
                <button
                  type="button"
                  onClick={() => onFolderClick(folder)}
                  aria-expanded={open}
                  className={`flex-1 min-w-0 flex items-center gap-2 rounded-md py-[7px] pl-2 pr-1 text-left text-[15px] font-semibold text-[#1f2328] ${focusRing}`}
                >
                  <span aria-hidden="true" className="w-3 text-[11px] text-[#6b717a]">{open ? "▾" : "▸"}</span>
                  <span aria-hidden="true">📁</span>
                  <span className="flex-1 min-w-0 truncate">{folder.name}</span>
                  <span className="text-[12.5px] font-normal text-[#6b717a]">
                    {notes.length}<span className="sr-only"> notes</span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onCreate(folder)}
                  aria-label={`New note in ${folder.name}`}
                  title={`New note in ${folder.name}`}
                  className={`flex-none mr-1 flex h-7 w-7 items-center justify-center rounded-md border border-[#d6d9de] bg-white p-0 text-[18px] leading-none text-[#2563eb] hover:border-[#2563eb] hover:bg-[#e8eefc] ${focusRing}`}
                >
                  +
                </button>
              </div>
              {open && notes.length > 0 && (
                <div className="pl-[18px] pt-0.5 pb-1.5">
                  {groups.map((group) => (
                    <div key={group.label || "all"}>
                      {group.label && (
                        <div className="px-2.5 pt-2 pb-[3px] text-[11.5px] font-semibold tracking-[0.5px] text-[#6b717a]">
                          {group.label}
                        </div>
                      )}
                      <ul>
                        {group.notes.map((note) => (
                          <NoteRow key={note.id} note={note} current={note.id === currentId}
                            onOpen={onOpenNote} onDelete={onDeleteNote} />
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
