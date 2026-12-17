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
  // The catalogue ships older DeepSeek ids, so the default has to borrow a
  // transport from one of them while keeping its own id.
  assert.match(source, /const template = models\.find\(\(m\) => m\.id === TEMPLATE_MODEL\)/);
  assert.match(source, /return \{ \.\.\.template, id: wanted, name: wanted \}/);
  assert.match(source, /if \(known\) return known;/);
});

test("overrides still resolve through the same path", () => {
  // Both the first open and a model switch go through the one resolver.
  assert.match(source, /resolveModel\(registry, state\.model\)/);
  assert.match(source, /const next = resolveModel\(registry, id\)/);
});
