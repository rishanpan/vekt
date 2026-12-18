import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// The model catalogue helpers live in capabilities.js; session.js only uses them.
const source = await readFile(join(here, "..", "src", "agent", "capabilities.js"), "utf8");
const session = await readFile(join(here, "..", "src", "agent", "session.js"), "utf8");

// The id is deliberately newer than the bundled catalogue, so these checks
// guard the two properties that matter: it is the default, and it is passed
// through to OpenRouter instead of being swapped for some other model.
test("the default model is the DeepSeek v4.1 id Rishan chose", () => {
  assert.match(source, /const DEFAULT_MODEL = "deepseek\/deepseek-v4\.1-flash-1017";/);
  assert.match(session, /model: model \|\| DEFAULT_MODEL/);
});

test("an id the catalogue does not list is passed through, not replaced", () => {
  // A known entry is used as it stands; an unknown one keeps its own id and
  // borrows a working OpenRouter transport instead of being swapped out.
  assert.match(source, /const known = registry\.getAll\(\)\.find/);
  assert.match(source, /\.\.\.\(known \|\| \{/);
  assert.match(source, /id: wanted, name: wanted/);
  assert.match(source, /provider: "openrouter", api: "openai-completions"/);
  assert.match(source, /baseUrl: "https:\/\/openrouter\.ai\/api\/v1"/);
});

test("overrides still resolve through the same path", () => {
  // Both the first open and a model switch go through the one resolver.
  assert.match(session, /resolveModel\(registry, state\.model\)/);
  assert.match(session, /resolveModel\(registry, id\)/);
});
