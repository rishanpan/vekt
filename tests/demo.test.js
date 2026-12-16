import { test } from "node:test";
import assert from "node:assert/strict";
import { demoInvoke, demoFiles } from "../src/demo.js";
import { themes, themeId } from "../src/themes.js";
test("workspace listing includes folders and excludes descendants", async () => {
  let root = await demoInvoke("workspace_list", { path: "" });
  assert(root.some((x) => x.name === "src" && x.dir));
  assert(!root.some((x) => x.path === "src/main.ts"));
  let src = await demoInvoke("workspace_list", { path: "src" });
  assert(src.some((x) => x.name === "main.ts"));
  assert(src.some((x) => x.name === "utils" && x.dir));
});
test("SystemVerilog sample is discoverable in search", async () => {
  let hits = await demoInvoke("workspace_search", { query: "always_ff" });
  assert(hits.some((x) => x.path === "hardware/counter.sv" && x.line > 0));
});
test("sample files can be created, saved, renamed and deleted", async () => {
  await demoInvoke("file_create", { path: "test-qa.txt", dir: false });
  await demoInvoke("file_save", { path: "test-qa.txt", content: "hello" });
  assert.equal(await demoInvoke("file_read", { path: "test-qa.txt" }), "hello");
  await demoInvoke("file_rename", { path: "test-qa.txt", destination: "test-qa2.txt" });
  assert.equal(await demoInvoke("file_read", { path: "test-qa2.txt" }), "hello");
  await demoInvoke("file_delete", { path: "test-qa2.txt" });
  assert(!("test-qa2.txt" in demoFiles));
});
test("eleven theme definitions use valid distinct IDs and colors", () => {
  let ids = Object.keys(themes).map(themeId);
  assert.equal(ids.length, 11);
  assert.equal(new Set(ids).size, ids.length);
  for (let p of Object.values(themes)) {
    assert.equal(p.length, 11);
    assert(p.slice(0, 6).every((c) => /^#[0-9a-f]{6}$/i.test(c)));
    assert(p.slice(6).every((c) => /^[0-9a-f]{6}$/i.test(c)));
  }
});
test("preview never impersonates a native terminal or viewer", async () => {
  await assert.rejects(demoInvoke("terminal_start", {}), /native VEKT/);
  await assert.rejects(demoInvoke("db_tables", {}), /native VEKT/);
});
