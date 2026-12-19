import { useState, useEffect, lazy, Suspense } from "react";
import { UserAvatar } from "./components/UserAvatar";
import { AddTaskBar } from "./components/AddTaskBar";
import { TaskSection } from "./components/TaskSection";
import { CsvImportModal } from "./components/CsvImportModal";
import { LandingPage } from "./components/LandingPage";
// Loaded on demand: the editor is ~500 kB, and the Tasks view doesn't need it.
const TaskpadView = lazy(() =>
  import("./components/taskpad/TaskpadView").then((m) => ({ default: m.TaskpadView })));
const TaskDetail = lazy(() =>
  import("./components/TaskDetail").then((m) => ({ default: m.TaskDetail })));
import { useTasks } from "./hooks/useTasks";
import { api } from "./lib/api";

export default function App() {
  const [user, setUser] = useState(null);
  const [activeTab, setActiveTab] = useState("done");
  const [showImport, setShowImport] = useState(false);
  // Top-level view (req 1.1), remembered between visits.
  // ?view=tasks or ?view=taskpad opens that section (links from the MCP, 2.4.1 G6).
  const [view, setView] = useState(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("view");
    if (fromUrl === "tasks" || fromUrl === "taskpad") {
      localStorage.setItem("taskpad_view", fromUrl);
      return fromUrl;
    }
    return localStorage.getItem("taskpad_view") || "tasks";
  });
  const chooseView = (v) => { setView(v); localStorage.setItem("taskpad_view", v); setSelTask(null); };
  const [selTask, setSelTask] = useState(null); // task open on its own screen (2.4.1 G2)
  const [noteRequest, setNoteRequest] = useState(null); // { id } note to open on the Taskpad tab
  const openTask = (id) => { setView("tasks"); localStorage.setItem("taskpad_view", "tasks"); setSelTask(id); window.scrollTo(0, 0); };
  const openNoteFromTask = (id) => { setSelTask(null); setView("taskpad"); localStorage.setItem("taskpad_view", "taskpad"); setNoteRequest({ id, at: Date.now() }); };

  // Who is logged in comes from the session cookie, never from the URL (req 0.2).
  useEffect(() => {
    // Drop the old login redirect's ?user_id=&email=&name= and the old stored copy.
    if (window.location.search) window.history.replaceState({}, "", "/");
    localStorage.removeItem("task_app_user");
    api.me().then(setUser).catch(() => setUser(null));
  }, []);

  const handleLogout = async () => {
    await api.logout().catch(() => {});
    setUser(null);
  };

  const { tasks, loading, error, fetchTasks, createTask, updateTask, resetStale, reorder, deleteTask, replaceTask } =
    useTasks(Boolean(user) && view === "tasks", handleLogout);
  const wide = user && view === "taskpad";

  return (
    <div className={`min-h-screen ${wide ? "bg-[#f6f7f9]" : "bg-gray-50"}`}>
      {/* Header */}
      <header className="bg-white border-b border-gray-100 shadow-sm">
        <div className={user
          ? "max-w-[1180px] mx-auto px-4 pt-2.5 flex items-end justify-between gap-4 max-[760px]:px-3"
          : "max-w-3xl mx-auto px-4 py-3 flex items-center justify-between"}>
          {user ? (
            <nav aria-label="App sections" className="flex gap-1">
              {[["tasks", "Tasks"], ["taskpad", "Taskpad"]].map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => chooseView(key)}
                  aria-current={view === key ? "page" : undefined}
                  className={`border-b-[3px] bg-transparent px-[18px] pt-2.5 pb-3 text-[20px] font-semibold tracking-[-0.2px] max-[760px]:px-3 max-[760px]:py-2 max-[760px]:text-[16px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2563eb] ${
                    view === key ? "border-[#2563eb] text-[#1f2328]" : "border-transparent text-[#6b717a] hover:text-[#1f2328]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </nav>
          ) : (
            <h1 className="text-lg font-semibold text-gray-800 tracking-tight">Tasks</h1>
          )}
          <div className={user ? "mb-2" : ""}>
          <UserAvatar
            user={user}
            onLogout={handleLogout}
            onImport={() => setShowImport(true)}
          />
          </div>
        </div>
      </header>

      {wide ? (
        <Suspense fallback={<p className="p-6 text-sm text-gray-600">Loading notes…</p>}>
          <TaskpadView onUnauthorized={handleLogout} onOpenTask={openTask} openNoteRequest={noteRequest} />
        </Suspense>
      ) : (
      <main className="max-w-3xl mx-auto px-4 py-6">
        {!user ? (
          <LandingPage />
        ) : selTask ? (
          <Suspense fallback={<p className="text-sm text-gray-400">Loading task…</p>}>
            <TaskDetail
              taskId={selTask}
              onBack={() => setSelTask(null)}
              onChanged={replaceTask}
              onOpenNote={openNoteFromTask}
              onUnauthorized={handleLogout}
            />
          </Suspense>
        ) : (
          <>
            {error && (
              <div className="mb-4 text-sm text-red-600 bg-red-50 border border-red-100 rounded-lg px-4 py-2">
                {error}
              </div>
            )}

            {/* Active Tasks */}
            <section className="mb-8">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide">
                  Active Tasks
                  <span className="ml-2 text-gray-300 font-normal normal-case">
                    {tasks.active.length}
                  </span>
                </h2>
                <div className="flex items-center gap-2 text-xs text-gray-400 pr-1">
                  <span className="w-28 text-center">Due</span>
                  <span className="w-6 text-center">Cat.</span>
                  <span className="w-[150px] max-[760px]:w-8 text-right pr-1">Stale</span>
                  <span className="w-5" />
                </div>
              </div>

              <AddTaskBar onAdd={createTask} />

              {loading ? (
                <p className="text-sm text-gray-300 italic px-1">Loading...</p>
              ) : (
                <TaskSection
                  tasks={tasks.active}
                  section="active"
                  onUpdate={updateTask}
                  onResetStale={resetStale}
                  onDelete={deleteTask}
                  onReorder={reorder}
                  onOpen={openTask}
                />
              )}
            </section>

            {/* Done / Backlog / Expired Tabs */}
            <section>
              <div className="flex border-b border-gray-200 mb-4">
                {["done", "backlog", "expired"].map((tab) => (
                  <button
                    key={tab}
                    onClick={() => setActiveTab(tab)}
                    className={`px-4 py-2 text-sm font-medium capitalize transition-colors border-b-2 -mb-px ${
                      activeTab === tab
                        ? "border-blue-500 text-blue-600"
                        : "border-transparent text-gray-400 hover:text-gray-600"
                    }`}
                  >
                    {tab.charAt(0).toUpperCase() + tab.slice(1)}
                    <span className="ml-1.5 text-xs text-gray-300">
                      {tasks[tab]?.length ?? 0}
                    </span>
                  </button>
                ))}
              </div>

              <div className="flex items-center justify-end mb-1 pr-1">
                <div className="flex items-center gap-2 text-xs text-gray-400">
                  <span className="w-28 text-center">Due</span>
                  <span className="w-6 text-center">Cat.</span>
                  <span className="w-[150px] max-[760px]:w-8 text-right pr-1">Stale</span>
                  <span className="w-5" />
                </div>
              </div>

              {loading ? (
                <p className="text-sm text-gray-300 italic px-1">Loading...</p>
              ) : (
                <TaskSection
                  tasks={tasks[activeTab] ?? []}
                  section={activeTab}
                  onUpdate={updateTask}
                  onResetStale={resetStale}
                  onDelete={deleteTask}
                  onReorder={reorder}
                  onOpen={openTask}
                />
              )}
            </section>
          </>
        )}
      </main>
      )}

      {showImport && (
        <CsvImportModal
          onClose={() => setShowImport(false)}
          onImported={() => { setShowImport(false); fetchTasks(); }}
        />
      )}
    </div>
  );
}
