// Run: node --test src/lib/notes.test.js
import test from "node:test";
import assert from "node:assert/strict";
import {
  datePrefix, defaultFolder, entryDateLabel, groupByMonth, isDatedFolder, joinTitleLine,
  resolveUniqueName, sortNotes, splitTitleLine, todayIso, visibleFolders,
} from "./notes.js";

const n = (name, last_modified = "2026-01-01T00:00:00Z") => ({ id: name, name, last_modified });

test("de-dup matches the MCP rule", () => {
  assert.equal(resolveUniqueName([], "Untitled"), "Untitled");
  assert.equal(resolveUniqueName(["untitled"], "Untitled"), "Untitled (2)");
  assert.equal(resolveUniqueName(["Untitled", "Untitled (2)"], "Untitled"), "Untitled (3)");
  assert.equal(resolveUniqueName(["2026-12-02"], "2026-12-02"), "2026-12-02 (2)");
});

test("date prefixes from real journal titles", () => {
  assert.equal(datePrefix("2026-08-04"), "2026-08-04");
  assert.equal(datePrefix("2026-08-04 Career Positioning"), "2026-08-04");
  assert.equal(datePrefix("2026-08-05 - Day 3 at First Resonance"), "2026-08-05");
  assert.equal(datePrefix("Groceries"), null);
  assert.equal(datePrefix("2026-02-31"), null);
  assert.equal(entryDateLabel("2026-11-25 x"), "Wednesday, Nov 25, 2026");
  assert.equal(entryDateLabel("Untitled"), "Date not available");
  assert.equal(todayIso(new Date(2026, 0, 5)), "2026-01-05");
});

test("dated folders sort by title date, then last edit", () => {
  const notes = [
    n("2026-08-04", "2026-08-04T10:00:00Z"),
    n("2026-11-19", "2026-11-19T10:00:00Z"),
    n("2026-08-04 Career Positioning", "2026-08-05T10:00:00Z"),
  ];
  assert.equal(isDatedFolder(notes), true);
  assert.deepEqual(sortNotes(notes).map((x) => x.name),
    ["2026-11-19", "2026-08-04 Career Positioning", "2026-08-04"]);
});

test("other folders sort by last edit", () => {
  const notes = [n("a", "2026-01-01T00:00:00Z"), n("b", "2026-03-01T00:00:00Z")];
  assert.equal(isDatedFolder(notes), false);
  assert.deepEqual(sortNotes(notes).map((x) => x.name), ["b", "a"]);
});

test("month groups", () => {
  const groups = groupByMonth(sortNotes([n("2026-11-19"), n("2026-11-05"), n("2026-10-29")]));
  assert.deepEqual(groups.map((g) => [g.label, g.notes.length]),
    [["NOVEMBER 2026", 2], ["OCTOBER 2026", 1]]);
});

test("folders: hide _ folders, A-Z, journal is the default", () => {
  const folders = visibleFolders([
    { name: "skills" }, { name: "_taskpad_test" }, { name: "ProjectJournal" }, { name: "journal" },
  ]);
  assert.deepEqual(folders.map((f) => f.name), ["journal", "ProjectJournal", "skills"]);
  assert.equal(defaultFolder(folders).name, "journal");
});

test("title line is hidden and written back", () => {
  const mcp = "# Groceries\n\n- milk\n- eggs\n";
  const { body, hadTitleLine } = splitTitleLine("Groceries", mcp);
  assert.equal(hadTitleLine, true);
  assert.equal(body, "- milk\n- eggs\n");
  assert.equal(joinTitleLine("Groceries", body, true), mcp);
  assert.equal(joinTitleLine("Shopping", body, true), "# Shopping\n\n- milk\n- eggs\n");

  const other = splitTitleLine("Groceries", "## Not the title\ntext");
  assert.equal(other.hadTitleLine, false);
  assert.equal(joinTitleLine("Groceries", other.body, false), "## Not the title\ntext");

  assert.deepEqual(splitTitleLine("2026-12-02", "# 2026-12-02\n"), { body: "", hadTitleLine: true });
});

import { childFolders, folderPath, moveTargets, subtreeHeight, treeFolders } from "./notes.js";

const F = (id, name, parent_id = null, depth = 1) => ({ id, name, parent_id, depth });
const tree = [
  F("w", "Work"), F("in", "inbox"), F("a", "Alpha"),
  F("fr", "First Resonance", "w", 2), F("q", "Quality", "fr", 3), F("ncr", "NCR", "q", 4),
  F("h", "_hidden"), F("hk", "kid", "h", 2), F("as", "Sub", "a", 2),
];

test("tree: hidden folders and their children are dropped; inbox first", () => {
  const vis = treeFolders(tree);
  assert.ok(!vis.some((f) => f.id === "h" || f.id === "hk"));
  assert.deepEqual(childFolders(vis, null).map((f) => f.name), ["inbox", "Alpha", "Work"]);
  assert.deepEqual(folderPath(vis, "ncr"), ["Work", "First Resonance", "Quality", "NCR"]);
});

test("move targets respect 5 levels and self", () => {
  const vis = treeFolders(tree);
  const notes = { ncr: [{ id: "n1" }] };
  assert.equal(subtreeHeight(vis, notes, "fr"), 4); // fr, q, ncr, note
  const t = Object.fromEntries(moveTargets(vis, notes, { kind: "folder", id: "fr", parentId: "w" }).map((x) => [x.id ?? "top", x]));
  assert.equal(t.top.disabled, false);
  assert.equal(t.w.why, "already here");
  assert.equal(t.q.why, "can't move into itself");
  assert.equal(t.a.disabled, false); // lands exactly at level 5
  assert.equal(t.as.why, "would go past 5 levels");
});

import { isFixed } from "./notes.js";

test("2.4.4 F1: _internal and _internal/filed are fixed; inbox/filed and other 'filed' are not", () => {
  const folders = [
    { id: "i", name: "inbox", parent_id: null }, { id: "w", name: "Work", parent_id: null },
    { id: "x", name: "_internal", parent_id: null }, { id: "f", name: "filed", parent_id: "x" },
    { id: "g", name: "filed", parent_id: "w" }, { id: "o", name: "filed", parent_id: "i" },
  ];
  const byId = Object.fromEntries(folders.map((f) => [f.id, f]));
  assert.equal(isFixed(byId.i, folders), true);
  assert.equal(isFixed(byId.x, folders), true);
  assert.equal(isFixed(byId.f, folders), true);
  assert.equal(isFixed(byId.g, folders), false);
  assert.equal(isFixed(byId.o, folders), false);
  assert.equal(isFixed(byId.w, folders), false);
});

import { compactDatePrefix, dropError, filedFolder, stampNow, todayStamp } from "./notes.js";

test("2.4.4 F2: _internal is the one '_' folder shown, always last; its '_' kids stay hidden", () => {
  const t = [...tree, F("x", "_internal"), F("xf", "filed", "x", 2), F("xh", "_secret", "x", 2), F("z", "Zed")];
  const vis = treeFolders(t);
  assert.deepEqual(childFolders(vis, null).map((f) => f.name), ["inbox", "Alpha", "Work", "Zed", "_internal"]);
  assert.ok(vis.some((f) => f.id === "xf") && !vis.some((f) => f.id === "xh" || f.id === "h"));
  assert.equal(filedFolder(vis).id, "xf");
});

test("2.4.4 N1/N3/N4: stamps are Pacific time", () => {
  const at = new Date("2026-12-19T05:30:00Z"); // 9:30 PM on the 18th in Pacific
  assert.equal(todayStamp(at), "20261218");
  assert.equal(stampNow(at), "20261218 9:30 PM");
  assert.equal(stampNow(new Date("2026-07-04T16:05:00Z")), "20260704 9:05 AM");
  assert.equal(compactDatePrefix("20261218"), "2026-12-18");
  assert.equal(compactDatePrefix("20261218 9:30 PM"), "2026-12-18");
  assert.equal(compactDatePrefix("202612189"), null);
  assert.equal(entryDateLabel("20261218"), "Friday, Dec 18, 2026");
});

test("2.4.4 N7: drop rules match the Move dialog", () => {
  const vis = treeFolders(tree);
  const notes = { ncr: [{ id: "n1" }] };
  assert.equal(dropError(vis, notes, { kind: "folder", id: "fr", parentId: "w" }, "q"), "can't move into itself");
  assert.equal(dropError(vis, notes, { kind: "folder", id: "fr", parentId: "w" }, "as"), "would go past 5 levels");
  assert.equal(dropError(vis, notes, { kind: "folder", id: "fr", parentId: "w" }, null), "");
  assert.equal(dropError(vis, notes, { kind: "note", id: "n1", parentId: "ncr" }, "a"), "");
  assert.equal(dropError(vis, notes, { kind: "note", id: "n1", parentId: "ncr" }, "ncr"), "already here");
  assert.equal(dropError(vis, notes, { kind: "note", id: "n1", parentId: "ncr" }, null), "A note must be inside a folder");
});
