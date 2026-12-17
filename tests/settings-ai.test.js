import { test } from "node:test";
import assert from "node:assert/strict";
import { sortModels, priceLabel, mergeSavedModels } from "../src/settings-ai.js";

const model = (id, prompt, completion, name = "") => ({
  id,
  name: name || id,
  prompt: String(prompt),
  completion: String(completion),
});

test("free models lead and cheap input beats expensive input", () => {
  const sorted = sortModels([
    model("expensive", 0.00001, 0.00002),
    model("free", 0, 0),
    model("cheap", 0.0000001, 0.0000004),
  ]);
  assert.deepEqual(
    sorted.map((m) => m.id),
    ["free", "cheap", "expensive"],
  );
});

test("equal input price falls to the cheaper output, then to the id", () => {
  const sorted = sortModels([
    model("b", 0.001, 0.005),
    model("a", 0.001, 0.002),
    model("c", 0.001, 0.002),
  ]);
  assert.deepEqual(
    sorted.map((m) => m.id),
    ["a", "c", "b"],
  );
});

test("price labels read in dollars per million tokens", () => {
  assert.equal(priceLabel(model("free", 0, 0)), "free");
  assert.equal(
    priceLabel(model("paid", 0.0000001, 0.0000004)),
    "$0.10 in / $0.40 out per million tokens",
  );
  assert.equal(priceLabel({ id: "x", prompt: "", completion: "" }), "price unknown");
  assert.equal(priceLabel({ id: "x" }), "price unknown");
  assert.equal(priceLabel(model("half", 0, 0.000001)), "$0.00 in / $1.00 out per million tokens");
});

test("a saved model missing from the listing stays selectable", () => {
  const merged = mergeSavedModels([model("live", 0.0000001, 0.0000002)], [
    "retired-model",
    "",
    "live",
  ]);
  assert.deepEqual(
    merged.map((m) => m.id),
    ["retired-model", "live"],
  );
  assert.equal(mergeSavedModels([model("live", 0, 0)], [null]).length, 1);
});
