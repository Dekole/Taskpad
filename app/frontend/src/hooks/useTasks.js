import { useState, useEffect, useCallback } from "react";
import { api } from "../lib/api";

export function useTasks(enabled, onUnauthorized) {
  const [tasks, setTasks] = useState({ active: [], done: [], backlog: [], expired: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const fetchTasks = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    setError(null);
    try {
      const data = await api.getTasks();
      setTasks(data);
    } catch (e) {
      if (e.status === 401) {
        onUnauthorized?.();
      } else {
        setError(e.message);
      }
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => { fetchTasks(); }, [fetchTasks]);

  const createTask = async (title, category, due_date) => {
    const task = await api.createTask({ title, category, due_date });
    setTasks((prev) => ({ ...prev, active: [...prev.active, task] }));
  };

  const updateTask = async (taskId, updates) => {
    const updated = await api.updateTask(taskId, updates);
    setTasks((prev) => {
      const next = { active: [], done: [], backlog: [], expired: [] };
      for (const section of ["active", "done", "backlog", "expired"]) {
        next[section] = prev[section].map((t) => (t.id === taskId ? updated : t));
        // If status changed, move to correct section
        if (updates.status && updates.status !== section) {
          next[section] = next[section].filter((t) => t.id !== taskId);
        }
      }
      if (updates.status) {
        const already = next[updates.status].find((t) => t.id === taskId);
        // 2.4.4 D1: Done is newest first, so a task just marked done goes to the top.
        if (!already) next[updates.status] = updates.status === "done"
          ? [updated, ...next.done] : [...next[updates.status], updated];
      }
      return next;
    });
  };

  const resetStale = async (taskId) => {
    const updated = await api.resetStale(taskId);
    setTasks((prev) => ({
      ...prev,
      active: prev.active.map((t) => (t.id === taskId ? updated : t)),
      done: prev.done.map((t) => (t.id === taskId ? updated : t)),
      backlog: prev.backlog.map((t) => (t.id === taskId ? updated : t)),
      expired: prev.expired.map((t) => (t.id === taskId ? updated : t)),
    }));
  };

  const reorder = async (status, orderedIds) => {
    await api.reorder(status, orderedIds);
    setTasks((prev) => ({
      ...prev,
      [status]: orderedIds.map((id) => prev[status].find((t) => t.id === id)).filter(Boolean),
    }));
  };

  const deleteTask = async (taskId) => {
    await api.deleteTask(taskId);
    setTasks((prev) => ({
      active: prev.active.filter((t) => t.id !== taskId),
      done: prev.done.filter((t) => t.id !== taskId),
      backlog: prev.backlog.filter((t) => t.id !== taskId),
      expired: prev.expired.filter((t) => t.id !== taskId),
    }));
  };

  // A task changed elsewhere (the detail screen): put the new copy in its section.
  const replaceTask = (updated) => {
    setTasks((prev) => {
      const next = {};
      for (const s of ["active", "done", "backlog", "expired"]) next[s] = prev[s].filter((t) => t.id !== updated.id);
      const old = Object.values(prev).flat().find((t) => t.id === updated.id);
      const list = next[updated.status] || (next[updated.status] = []);
      if (old && old.status === updated.status) {
        next[updated.status] = prev[updated.status].map((t) => (t.id === updated.id ? updated : t));
      } else if (updated.status === "done") {
        list.unshift(updated);  // 2.4.4 D1
      } else {
        list.push(updated);
      }
      return next;
    });
  };

  return { tasks, loading, error, fetchTasks, createTask, updateTask, resetStale, reorder, deleteTask, replaceTask };
}
