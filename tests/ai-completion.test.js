import { test } from "node:test";
import assert from "node:assert/strict";
import {
  shouldRequest,
  prefixOf,
  languageOf,
  cleanSuggestion,
  debounce,
  maxContextChars,
  minPrefixChars,
} from "../src/ai/completion.js";

test("a request needs the setting, a key, real text and a pause", () => {
  const base = { text: "print(x)", enable: true, hasKey: true, running: false, lastRequestAt: 0, now: 10000 };
  assert.equal(shouldRequest(base), true);
  assert.equal(shouldRequest({ ...base, enable: false }), false);
  assert.equal(shouldRequest({ ...base, hasKey: false }), false);
  assert.equal(shouldRequest({ ...base, running: true }), false);
  assert.equal(shouldRequest({ ...base, text: "ab" }), false);
  assert.equal(shouldRequest({ ...base, text: "   " }), false);
  const quick = { ...base, now: 100, lastRequestAt: 0, debounceMs: debounce };
  assert.equal(shouldRequest(quick), false);
  assert.equal(shouldRequest({ ...quick, now: debounce + 1 }), true);
});

test("the prefix is capped from the end, because the end is what matters", () => {
  const text = "a".repeat(3000) + "tail";
  const cut = prefixOf(text, text.length);
  assert.equal(cut.length, maxContextChars);
  assert.equal(cut.endsWith("tail"), true);
  assert.equal(prefixOf("short", 3), "sho");
  assert.equal(prefixOf("short", 0), "");
  assert.equal(minPrefixChars, 3);
});

test("language comes from the file name only", () => {
  assert.equal(languageOf("src/app.py"), "python");
  assert.equal(languageOf("a/b/thing.TSX"), "typescript");
  assert.equal(languageOf("/tmp/x.rs"), "rust");
  assert.equal(languageOf("Makefile"), "plaintext");
  assert.equal(languageOf(""), "plaintext");
});

test("a fenced reply is unwrapped and the repeated prefix dropped", () => {
  const prefix = "def greet(name):\n    return";
  const reply = "```python\n    return f\"hi {name}\"\n```";
  // The prefix already ends in `return`, so only the rest of the line is kept.
  assert.equal(cleanSuggestion(reply, prefix, 3), ' f"hi {name}"');
});

test("a reply that repeats the last line does not duplicate it", () => {
  const prefix = "const a = 1;\nconst b =";
  assert.equal(cleanSuggestion("const b = 2;\nconst c = 3;", prefix, 3), " 2;\nconst c = 3;");
});

test("a suggestion is limited to the configured number of lines", () => {
  const reply = "one\ntwo\nthree\nfour\nfive";
  assert.equal(cleanSuggestion(reply, "", 2), "one\ntwo");
  assert.equal(cleanSuggestion(reply, "", 6), reply);
});

test("empty and unfinished-block replies produce no ghost text", () => {
  assert.equal(cleanSuggestion("", "", 3), "");
  assert.equal(cleanSuggestion("   \n\n ", "", 3), "");
  // An opened block comment that never closes would swallow the next lines.
  assert.equal(cleanSuggestion("/* explain later", "", 3), "");
  assert.equal(cleanSuggestion("/* ok */ value();", "", 3), "/* ok */ value();");
});

test("windows line endings are normalised before cleaning", () => {
  assert.equal(cleanSuggestion("a\r\nb", "", 3), "a\nb");
});
