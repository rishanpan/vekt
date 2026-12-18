import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// With no folder open the editor (and Monaco) has not been loaded yet. Opening
// Codemonkey then used to fail with "undefined is not an object (evaluating
// 'b.monaco')", because the panel was handed editorAPI.monaco while editorAPI
// was still undefined.

const app = readFileSync(new URL("../src/app.js", import.meta.url), "utf8");

function section(startMarker, endMarker) {
  const start = app.indexOf(startMarker);
  assert.ok(start >= 0, startMarker + " exists");
  const end = app.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, endMarker + " follows " + startMarker);
  return app.slice(start, end);
}

test("opening Codemonkey loads the editor before the panel reads Monaco", () => {
  const ensure = section("async function ensureAgent()", "let startingAgent");
  const load = ensure.indexOf("await ensureEditor()");
  const use = ensure.indexOf("monaco: editorAPI.monaco");
  assert.ok(use >= 0, "the panel is created with editorAPI.monaco");
  assert.ok(load >= 0, "ensureAgent loads the editor");
  assert.ok(load < use, "the editor is loaded before its Monaco instance is read");
});

test("every Codemonkey entry point goes through ensureAgent", () => {
  const toggle = section("async function toggleAgent()", "function toggleSide()");
  assert.match(toggle, /await ensureAgent\(\)/);
  assert.match(app, /bind\("#title-codemonkey", \(\) => toggleAgent\(\)\)/);
  assert.match(app, /ib\("codemonkey", "Codemonkey \(Ctrl\+Shift\+K\)", \(\) => toggleAgent\(\)\.catch\(fail\)\)/);
});

