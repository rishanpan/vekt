import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cleanSession,
  loadSession,
  storeSession,
  dropPlan,
  SESSION_KEY,
  isRelative,
} from "../src/session.js";
import { readFileSync } from "node:fs";
const storage = () => {
  const map = new Map();
  return { getItem: (k) => map.get(k), setItem: (k, v) => map.set(k, v) };
};
const root = "C:\\Projects\\Playground";
test("workspace and active editor persist in tab order", () => {
  let s = storage();
  assert(
    storeSession(s, {
      root,
      tabs: ["a.py", "src/b.js", "a.py"],
      active: "a.py",
      folders: ["src"],
      panel: true,
      outline: true,
      sidebar: false,
      split: "src/b.js",
      sideWidth: 300,
      panelHeight: 333,
    }),
  );
  assert.deepEqual(loadSession(s), {
    root,
    tabs: ["a.py", "src/b.js"],
    active: "a.py",
    folders: ["src"],
    openEditorsExpanded: true,
    workspaceExpanded: true,
    sidebar: false,
    panel: true,
    outline: true,
    split: "src/b.js",
    sideWidth: 300,
    panelHeight: 333,
  });
});
test("invalid storage, paths, duplicates and extreme dimensions are contained", () => {
  let s = storage();
  s.setItem(SESSION_KEY, "broken");
  assert.equal(loadSession(s), null);
  let data = cleanSession({
    root,
    tabs: ["../a", "/etc/passwd", "x\\y", ":external/1/a.py", "ok.txt", "ok.txt"],
    active: "../a",
    sideWidth: 2000,
    panelHeight: -10,
  });
  assert.deepEqual(data.tabs, ["ok.txt"]);
  assert.equal(data.active, "ok.txt");
  assert.equal(data.sideWidth, 450);
  assert.equal(data.panelHeight, 120);
  assert(!isRelative("foo//bar"));
  assert(!isRelative("C:/file"));
  assert(isRelative("hello world/über.rs"));
});
test("storage failures do not break editor state", () => {
  let s = {
    getItem() {
      throw Error();
    },
    setItem() {
      throw Error();
    },
  };
  assert.equal(loadSession(s), null);
  assert.equal(storeSession(s, { root }), false);
});
const item = (name, parent, relative = null) => ({
  name,
  parent,
  relative,
  absolute: parent + "/" + name,
  dir: false,
});
test("dropping files inside the active workspace does not switch workspace", () => {
  assert.deepEqual(dropPlan([item("x.js", root, "src/x.js")], true), {
    kind: "files",
    files: ["src/x.js"],
    external: [],
    skipped: 0,
  });
});
test("external files in a mixed drop stay external without changing workspace", () => {
  const ext = item("other.py", "D:/Elsewhere");
  assert.deepEqual(dropPlan([item("x.js", root, "src/x.js"), ext], true), {
    kind: "files",
    files: ["src/x.js"],
    external: [ext.absolute],
    skipped: 0,
  });
});
test("initial file drop uses containing folder and supports files in other folders", () => {
  const ext = item("other.py", "D:/Elsewhere");
  assert.deepEqual(dropPlan([item("x.js", root), ext]), {
    kind: "switch",
    root,
    files: ["x.js"],
    external: [ext.absolute],
    skipped: 0,
  });
});
test("folder drops choose one explicit workspace; empty drops do nothing", () => {
  assert.deepEqual(
    dropPlan(
      [
        { dir: true, absolute: root },
        { dir: true, absolute: "C:/Other" },
      ],
      true,
    ),
    { kind: "folder", root, files: [], external: [], skipped: 1 },
  );
  assert.deepEqual(dropPlan([]), { kind: "none" });
});
test("Monaco imports are pinned to 0.55.1 and five explicit ESM worker filenames", () => {
  const src = readFileSync(new URL("../src/editor.js", import.meta.url), "utf8"),
    pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
  assert.equal(pkg.dependencies["monaco-editor"], "0.55.1");
  assert.equal([...src.matchAll(/monaco-editor\/esm\/vs\/[\w/]+\.worker\.js\?worker/g)].length, 5);
  assert(!/monaco-editor\/(editor|language)\//.test(src));
});
test("custom titlebar and native drag/drop are configured with native window capabilities", () => {
  let config = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url))),
    caps = JSON.parse(
      readFileSync(new URL("../src-tauri/capabilities/default.json", import.meta.url)),
    );
  assert.equal(config.app.windows[0].decorations, false);
  assert.equal(config.app.windows[0].dragDropEnabled, true);
  for (const perm of ["minimize", "close", "toggle-maximize", "start-dragging"])
    assert(caps.permissions.includes("core:window:allow-" + perm));
});

test("Explorer disclosure state survives persistence and older sessions default to expanded", () => {
  const s = storage();
  assert(storeSession(s, { root, openEditorsExpanded: false, workspaceExpanded: false }));
  assert.equal(loadSession(s).openEditorsExpanded, false);
  assert.equal(loadSession(s).workspaceExpanded, false);
  assert.equal(cleanSession({ root }).openEditorsExpanded, true);
  assert.equal(cleanSession({ root }).workspaceExpanded, true);
  assert.equal(cleanSession({ root, openEditorsExpanded: "false" }).openEditorsExpanded, true);
});
