import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = await readFile(join(here, "..", "src", "agent", "session.js"), "utf8");

// The id is deliberately newer than the bundled catalogue, so these checks
// guard the two properties that matter: it is the default, and it is passed
// through to OpenRouter instead of being swapped for some other model.
test("the default model is the DeepSeek v4.1 id Rishan chose", () => {
  assert.match(source, /const DEFAULT_MODEL = "deepseek\/deepseek-v4\.1-flash-1017";/);
  assert.match(source, /model: model \|\| DEFAULT_MODEL/);
});

test("an id the catalogue does not list is passed through, not replaced", () => {
  assert.match(source, /function throughTemplate/);
  assert.match(source, /function resolveModel/);
  assert.match(source, /findModel\(registry, wanted\) \|\| throughTemplate\(registry, wanted, TEMPLATE_MODEL\)/);
  assert.match(source, /\.\.\.template, id, name: id/);
});

test("overrides still resolve through the same path", () => {
  assert.match(source, /resolveModel\(registry, state\.model\)/);
  assert.match(source, /resolveModel\(state\.registry, state\.[a-zA-Z]+model\)|resolveModel\(state\.registry/);
});
