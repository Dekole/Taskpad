import { API_BASE } from "./utils";

async function request(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    credentials: "include", // login is an HttpOnly session cookie (req 0.2)
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    const error = new Error(err.detail || "Request failed");
    error.status = res.status;
    error.body = err;
    throw error;
  }
  return res.json();
}

export const api = {
  me: () => request("/api/auth/me"),
  logout: () => request("/api/auth/logout", { method: "POST" }),

  getTasks: () => request("/api/tasks"),
  lastColor: () => request("/api/tasks/last-color"),
  createTask: (body) => request("/api/tasks", { method: "POST", body: JSON.stringify(body) }),
  updateTask: (taskId, body) =>
    request(`/api/tasks/${taskId}`, { method: "PATCH", body: JSON.stringify(body) }),
  resetStale: (taskId) => request(`/api/tasks/${taskId}/reset-stale`, { method: "POST" }),
  reorder: (status, orderedIds) =>
    request("/api/tasks/reorder", {
      method: "POST",
      body: JSON.stringify({ status, ordered_ids: orderedIds }),
    }),
  deleteTask: (taskId) => request(`/api/tasks/${taskId}`, { method: "DELETE" }),
  getTask: (taskId) => request(`/api/tasks/${taskId}`),
  linkedTasks: (noteId) => request(`/api/tasks/linked/${encodeURIComponent(noteId)}`),
};

// Notes ("pad") API for the Taskpad page (Requirements_Taskpad 6.1).
export const padApi = {
  listFolders: () => request("/api/pad?root_only=true&type=folder"),
  listNotes: (folderId) =>
    request(`/api/pad?parent_id=${encodeURIComponent(folderId)}&type=note`),
  getNote: (id) => request(`/api/pad/${id}`),
  // Every live folder and note, no content (2.4.1 A3): the tree.
  outline: () => request("/api/pad/tree"),
  createFolder: (name, parentId = null) =>
    request("/api/pad", {
      method: "POST",
      body: JSON.stringify({ type: "folder", name, parent_id: parentId }),
    }),
  rename: (id, name) => request(`/api/pad/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }),
  move: (id, parentId) =>
    request(`/api/pad/${id}/move`, { method: "POST", body: JSON.stringify({ parent_id: parentId }) }),
  deleteFolder: (id) => request(`/api/pad/${id}`, { method: "DELETE" }),
  search: (q) => request(`/api/pad/search?q=${encodeURIComponent(q)}`),
  createNote: (folderId, name, content) =>
    request("/api/pad", {
      method: "POST",
      body: JSON.stringify({ type: "note", name, content, parent_id: folderId }),
    }),
  // expected_last_modified -> 409 with { current } if the note changed elsewhere (6.7).
  updateNote: (id, body) =>
    request(`/api/pad/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteNote: (id) => request(`/api/pad/${id}`, { method: "DELETE" }),
  restoreNote: (id) => request(`/api/pad/${id}/restore`, { method: "POST" }),
};
