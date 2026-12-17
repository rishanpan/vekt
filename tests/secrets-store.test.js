import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SECRET_NAMES,
  KEYCHAIN_LOCKED,
  validSecretName,
  describeKeyStatus,
  maskKeyInput,
  normalizePastedKey,
  mergeSettings,
  readyToSave,
} from "../src/secrets-store.js";

test("both secret names are accepted and nothing else is", () => {
  assert.deepEqual(SECRET_NAMES, ["openrouter", "openrouter_inline"]);
  for (const name of SECRET_NAMES) assert.ok(validSecretName(name));
  assert.ok(validSecretName("a.b-c_1"));
  assert.equal(validSecretName(""), false);
  assert.equal(validSecretName("Open Router"), false);
  assert.equal(validSecretName("key\nvalue"), false);
  assert.equal(validSecretName(7), false);
  assert.equal(validSecretName("a".repeat(65)), false);
});

test("status text never carries the key", () => {
  assert.equal(describeKeyStatus({ present: false, last4: "" }), "Not saved");
  assert.equal(describeKeyStatus({ present: true, last4: "4f2a" }), "Saved, ending 4f2a");
  assert.equal(describeKeyStatus({ present: true }), "Saved");
  assert.match(KEYCHAIN_LOCKED, /keychain is locked/);
});

test("the mask hides the key length", () => {
  assert.equal(maskKeyInput("sk-or-v1-short").length, 12);
  assert.equal(maskKeyInput("sk-or-v1-" + "x".repeat(80)).length, 12);
  assert.equal(maskKeyInput(""), "");
  assert.equal(maskKeyInput(null), "");
});

test("a pasted key is cleaned, and pasted prose is refused", () => {
  assert.equal(normalizePastedKey("  sk-or-v1-abc  "), "sk-or-v1-abc");
  assert.equal(normalizePastedKey('"sk-or-v1-abc"'), "sk-or-v1-abc");
  assert.equal(normalizePastedKey("'sk-or-v1-abc'"), "sk-or-v1-abc");
  assert.equal(normalizePastedKey("key: sk-or-v1-abc"), "");
  assert.equal(normalizePastedKey("two\nlines"), "");
  assert.equal(normalizePastedKey(undefined), "");
});

test("only known settings keys survive a merge", () => {
  const base = { fontSize: 13, wrap: false, icons: "Material" };
  const merged = mergeSettings(base, { fontSize: 16, apiKey: "sk-or-v1-leak" });
  assert.deepEqual(merged, { fontSize: 16, wrap: false, icons: "Material" });
  assert.equal(Object.hasOwn(merged, "apiKey"), false);
  assert.deepEqual(mergeSettings(base, null), base);
  assert.deepEqual(mergeSettings(base, [1, 2]), base);
  assert.notEqual(mergeSettings(base, {}), base);
});

test("save is allowed only for a real looking key", () => {
  assert.equal(readyToSave("openrouter", "sk-or-v1-abcdefgh"), true);
  assert.equal(readyToSave("openrouter", "short"), false);
  assert.equal(readyToSave("Bad Name", "sk-or-v1-abcdefgh"), false);
});
