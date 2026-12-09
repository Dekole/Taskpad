import { useEffect, useRef, useState } from "react";

// 2.4.2: About box, opened from the avatar menu. Design: canvas "Taskpad v2.4" (About).
export const APP = {
  version: __APP_VERSION__,
  build: __APP_BUILD__,
  built: __APP_BUILT__,
  env: typeof window !== "undefined" && window.location.hostname === "taskpad.duckdns.org" ? "Production" : "Local",
};

export function deviceInfo(ua = typeof navigator !== "undefined" ? navigator.userAgent : "") {
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}

export function versionText() {
  const build = [APP.build && `build ${APP.build}`, APP.built].filter(Boolean).join(", ");
  return `Taskpad ${APP.version} (${build}, ${APP.env}) · ${deviceInfo()}`;
}

export function AboutDialog({ user, onClose }) {
  const [copied, setCopied] = useState(false);
  const box = useRef(null);
  useEffect(() => { box.current?.focus(); }, []);
  const rows = [
    ["Version", APP.version],
    ["Build", [APP.build, APP.built].filter(Boolean).join(" · "), true],
    ["Environment", APP.env],
    ["Signed in as", user?.name || user?.email || ""],
    ["Device", deviceInfo()],
  ];
  const copy = () => {
    const done = () => setCopied(true);
    try { navigator.clipboard.writeText(versionText()).then(done, done); } catch { done(); }
  };
  return (
    <div className="fixed inset-0 z-[80] bg-slate-900/40 flex items-center justify-center p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="tp-about-h" tabIndex={-1}
        onKeyDown={(e) => e.key === "Escape" && onClose()}
        className="bg-white rounded-xl w-[400px] max-w-full shadow-2xl px-[22px] pt-5 pb-[18px] outline-none">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="w-[42px] h-[42px] rounded-[10px] bg-blue-600 text-white flex items-center justify-center text-xl font-bold">T</span>
          <div className="flex-1 min-w-0">
            <h2 id="tp-about-h" className="m-0 text-[19px] font-semibold">Taskpad</h2>
            <div className="text-sm text-gray-600">Version {APP.version}</div>
          </div>
          <button onClick={onClose} aria-label="Close" className="w-[34px] h-[34px] bg-gray-100 rounded-md text-gray-600 hover:bg-gray-200">✕</button>
        </div>
        <div role="list" className="mt-4 border border-gray-100 rounded-lg text-sm">
          {rows.map(([k, v, mono]) => (
            <div role="listitem" key={k} className="flex gap-3 px-3 py-2 border-b border-gray-50 last:border-b-0">
              <span className="w-24 flex-none text-gray-500">{k}</span>
              <span className={`flex-1 min-w-0 break-words ${mono ? "font-mono" : ""}`}>{v}</span>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-2 mt-4">
          <button onClick={copy} className="bg-blue-600 text-white rounded-md px-3.5 py-[7px] text-sm font-medium hover:bg-blue-700">
            {copied ? "✓ Copied" : "Copy version info"}
          </button>
          <button onClick={onClose} className="bg-white border border-gray-300 rounded-md px-3.5 py-[7px] text-sm hover:bg-gray-50">Close</button>
        </div>
        <div className="mt-3 text-xs text-gray-500">Include the copied details when you report a problem.</div>
      </div>
    </div>
  );
}
