import { test } from "node:test";
import assert from "node:assert/strict";
import { encode, decode, drainLines, commandTypes, eventTypes, maxLineBytes } from "../src/agent-wire.js";

test("encoding ends with one newline and decodes back", () => {
  const line = encode({ type: "prompt", text: "hello\nworld" });
  assert.equal(line.endsWith("\n"), true);
  const back = decode(line, "fromFrontend");
  assert.equal(back.type, "prompt");
  assert.equal(back.text, "hello\nworld");
});

test("only known commands pass in each direction", () => {
  assert.deepEqual(commandTypes.includes("prompt"), true);
  assert.deepEqual(eventTypes.includes("text_delta"), true);
  assert.equal(decode('{"type":"prompt","text":"x"}', "fromFrontend").type, "prompt");
  assert.equal(decode('{"type":"prompt","text":"x"}', "fromHost"), null);
  assert.equal(decode('{"type":"text_delta","text":"x"}', "fromFrontend"), null);
  assert.equal(decode('{"type":"nonsense"}', "fromFrontend"), null);
  assert.equal(decode("console.log('hello')", "fromFrontend"), null);
});

test("a prompt without text is refused", () => {
  assert.equal(decode('{"type":"prompt"}', "fromFrontend"), null);
  assert.equal(decode('{"type":"prompt","text":42}', "fromFrontend"), null);
});

test("an oversized line is refused rather than buffered", () => {
  const big = JSON.stringify({ type: "text_delta", text: "x".repeat(maxLineBytes) });
  assert.equal(decode(big, "fromHost"), null);
});

test("drainLines keeps the unfinished tail and accepts CRLF", () => {
  const { lines, rest } = drainLines('{"a":1}\r\n{"b":2}\n{"c":');
  assert.deepEqual(lines, ['{"a":1}', '{"b":2}']);
  assert.equal(rest, '{"c":');
});

test("drainLines does not split on the unicode separators inside a string", () => {
  const { lines } = drainLines('{"type":"error","message":"a\u2028b"}\n');
  assert.equal(lines.length, 1);
  const parsed = decode(lines[0], "fromHost");
  assert.equal(parsed.message, "a\u2028b");
});

test("every message the sidecar emits survives the host decode", () => {
  // These are the types src/agent writes; a missing one is dropped in silence.
  const emitted = ["session_started", "model_set", "undo_done", "text_delta", "turn_end", "error"];
  for (const type of emitted)
    assert.equal(decode(JSON.stringify({ type }), "fromHost")?.type, type, `${type} must decode`);
});
