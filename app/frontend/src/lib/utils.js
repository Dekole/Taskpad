import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs) {
  return twMerge(clsx(inputs));
}

export const CATEGORY_COLORS = {
  gray:   { bg: "bg-gray-200",   ring: "ring-gray-400",   label: "Gray" },
  green:  { bg: "bg-green-400",  ring: "ring-green-500",  label: "Green" },
  yellow: { bg: "bg-yellow-300", ring: "ring-yellow-500", label: "Yellow" },
  red:    { bg: "bg-red-400",    ring: "ring-red-500",    label: "Red" },
  // 2.4.4 W2: same red with a white "W" = work; purple with a white "B" = things to buy.
  work:   { bg: "bg-red-400",    ring: "ring-red-500",    label: "Work",  letter: "W" },
  buy:    { bg: "bg-purple-500", ring: "ring-purple-600", label: "Buy",   letter: "B" },
};
// 2.4.4 W1: the order circles show in everywhere.
export const CATEGORIES = ["gray", "green", "yellow", "red", "work", "buy"];

// 2.4.4 A2/A6: stale badge by whole days since last modified. Done tasks get none.
export const DELETE_AFTER_DAYS = 90;
export function staleBadge(task, section) {
  if (section === "done" || task.status === "done") return null;
  if (task.never_stale) return { text: "—", cls: "bg-gray-100 text-gray-400 hover:bg-gray-200", level: "never" };
  const n = task.days_stale ?? 0;
  if (n >= 30) return { text: `${n}d · deleting in ${Math.max(0, DELETE_AFTER_DAYS - n)}d`, cls: "bg-red-100 text-red-600 hover:bg-red-200", level: "red" };
  if (n >= 14) return { text: String(n), cls: "bg-orange-100 text-orange-700 hover:bg-orange-200", level: "orange" };
  if (n >= 7) return { text: String(n), cls: "bg-yellow-100 text-yellow-700 hover:bg-yellow-200", level: "yellow" };
  return { text: String(n), cls: "bg-gray-100 text-gray-500 hover:bg-gray-200", level: "gray" };
}

export const API_BASE = import.meta.env.VITE_API_URL || "http://localhost:8080";
