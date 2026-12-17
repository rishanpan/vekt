import { test } from "node:test";
import assert from "node:assert/strict";
import {
  takeFrame,
  frameMessage,
  shouldActivate,
  activationsFor,
  selectorMatches,
  isRequest,
  isReply,
} from "../src/extensions-protocol.js";

test("a frame is read only once it has arrived whole", () => {
  const text = frameMessage({ jsonrpc: "2.0", id: 1, result: "ok" });
  assert.equal(takeFrame(text.slice(0, 12)), null);
  assert.equal(takeFrame(text.slice(0, text.length - 1)), null);
  const read = takeFrame(text);
  assert.equal(read.message.id, 1);
  assert.equal(read.rest, "");
});

test("two frames in one read are split at the boundary", () => {
  const both = frameMessage({ id: 1 }) + frameMessage({ id: 2 });
  const first = takeFrame(both);
  assert.equal(first.message.id, 1);
  const second = takeFrame(first.rest);
  assert.equal(second.message.id, 2);
  assert.equal(second.rest, "");
});

test("a body with a broken payload is dropped, not fatal", () => {
  const broken = "Content-Length: 5\r\n\r\n{oops";
  const read = takeFrame(broken);
  assert.equal(read.message, null);
  assert.equal(read.rest, "");
});

test("an impossible length is refused", () => {
  assert.throws(() => takeFrame("Content-Length: 999999999\r\n\r\n{}"));
  assert.throws(() => takeFrame("X".repeat(9000)));
});

test("activation events map onto real events", () => {
  assert.deepEqual(activationsFor("onLanguage:python"), { kind: "onLanguage", value: "python" });
  assert.equal(shouldActivate(["*"], "onLanguage:python"), true);
  assert.equal(shouldActivate(["onLanguage:python"], "onLanguage:python"), true);
  assert.equal(shouldActivate(["onLanguage:python"], "onLanguage:rust"), false);
  assert.equal(shouldActivate(["onCommand:ext.hello"], "onCommand:ext.hello"), true);
  assert.equal(shouldActivate(["onStartupFinished"], "onStartupFinished"), true);
  assert.equal(shouldActivate([], "onStartupFinished"), false);
  assert.equal(shouldActivate(["workspaceContains:**/Cargo.toml"], "onStartupFinished"), false);
});

test("selectors only match their own language", () => {
  assert.equal(selectorMatches("python", "python"), true);
  assert.equal(selectorMatches("python", "rust"), false);
  assert.equal(selectorMatches("*", "rust"), true);
  assert.equal(selectorMatches({ language: "css" }, "css"), true);
  assert.equal(selectorMatches({ language: "css" }, "html"), false);
  assert.equal(selectorMatches([{ language: "a" }, { language: "b" }], "b"), true);
  assert.equal(selectorMatches(null, "b"), false);
});

test("requests and replies are told apart", () => {
  assert.equal(isRequest({ id: 1, method: "window/showMessage" }), true);
  assert.equal(isReply({ id: 1, result: null }), true);
  assert.equal(isRequest({ method: "only/a/notification" }), false);
});
