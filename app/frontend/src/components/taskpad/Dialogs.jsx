// Move and Delete-folder dialogs (2.4.1 A3, B2). Design: canvas "Taskpad v2.4".
import { useEffect, useRef, useState } from "react";

const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#2563eb]";
const btn = `rounded-md border border-[#d6d9de] bg-white px-[13px] py-1.5 text-[14.5px] text-[#1f2328] hover:bg-[#f6f7f9] ${ring}`;

function Modal({ label, onClose, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const prev = document.activeElement;
    ref.current?.querySelector("[data-autofocus]")?.focus();
    return () => prev?.focus?.();
  }, []);
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={label}
        onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}
        className="w-full max-w-[440px] rounded-[10px] bg-white p-5 shadow-[0_12px_40px_rgba(0,0,0,0.2)]">
        {children}
      </div>
    </div>
  );
}

// targets: [{ id, name, depth, disabled, why }] from moveTargets().
export function MoveDialog({ name, targets, onMove, onClose }) {
  const [choice, setChoice] = useState(undefined);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (choice === undefined) return;
    setBusy(true);
    setError("");
    const err = await onMove(choice);
    setBusy(false);
    if (err) setError(err);
  };
  return (
    <Modal label={`Move ${name}`} onClose={onClose}>
      <h2 className="text-[17px] font-semibold text-[#1f2328]">Move &ldquo;{name}&rdquo; to…</h2>
      <p className="mt-1 text-[13px] text-[#6b717a]">Folders can go 5 levels deep, counting the notes.</p>
      <ul role="listbox" aria-label="Folders" className="mt-3 max-h-[50vh] overflow-y-auto rounded-md border border-[#e6e8eb] py-1">
        {targets.map((t) => {
          const selected = choice === t.id;
          return (
            <li key={t.id ?? "top"}>
              <button type="button" role="option" aria-selected={selected} disabled={t.disabled}
                data-autofocus={!t.disabled && choice === undefined ? true : undefined}
                onClick={() => setChoice(t.id)} onDoubleClick={() => { setChoice(t.id); }}
                className={`flex w-full items-center gap-2 py-1.5 pr-3 text-left text-[14px] ${ring} ${
                  selected ? "bg-[#e8eefc] font-semibold text-[#1d4ed8]" : t.disabled ? "text-[#a0a5ad]" : "text-[#1f2328] hover:bg-[#f6f7f9]"}`}
                style={{ paddingLeft: 10 + Math.max(0, t.depth - 1) * 14 }}>
                <span aria-hidden="true">{t.id === null ? "⬆" : "📁"}</span>
                <span className="flex-1 truncate">{t.name}</span>
                {t.why && <span className="text-[12px] font-normal text-[#a0a5ad]">{t.why}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {error && <p role="alert" className="mt-2 text-[13.5px] text-[#b42318]">⚠ {error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className={btn} onClick={onClose}>Cancel</button>
        <button type="button" onClick={go} disabled={choice === undefined || busy}
          className={`rounded-md bg-[#2563eb] px-[15px] py-1.5 text-[14.5px] font-medium text-white hover:bg-[#1d4ed8] disabled:opacity-50 ${ring}`}>
          Move here
        </button>
      </div>
    </Modal>
  );
}

export function DeleteFolderDialog({ name, notes, folders, onDelete, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const what = [`${notes} note${notes === 1 ? "" : "s"}`, folders ? `${folders} subfolder${folders === 1 ? "" : "s"}` : ""]
    .filter(Boolean).join(" and ");
  return (
    <Modal label={`Delete ${name}`} onClose={onClose}>
      <h2 className="text-[17px] font-semibold text-[#1f2328]">Delete &ldquo;{name}&rdquo; and its {what}?</h2>
      <p className="mt-2 text-[14px] text-[#b42318]">This can&apos;t be undone.</p>
      {error && <p role="alert" className="mt-2 text-[13.5px] text-[#b42318]">⚠ {error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className={btn} onClick={onClose} data-autofocus>Cancel</button>
        <button type="button" disabled={busy}
          onClick={async () => { setBusy(true); const err = await onDelete(); setBusy(false); if (err) setError(err); }}
          className={`rounded-md bg-[#b42318] px-[15px] py-1.5 text-[14.5px] font-medium text-white hover:bg-[#8a1c14] disabled:opacity-50 ${ring}`}>
          Delete folder
        </button>
      </div>
    </Modal>
  );
}
