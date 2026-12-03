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
};
