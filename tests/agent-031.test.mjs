import assert from "node:assert/strict";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { needsEditNudge } from "../src/agent/capabilities.js";
import { confinedPath, shellPaths, stripVerbatimPrefix } from "../src/agent/policy.js";
import { adaptMessage, parseRawToolCalls } from "../src/agent/tool-call-adapter.js";
import { createSession } from "../src/agent/session.js";

const request = "Edit ac.py for me please, remake it for AC voltage with like an input gui";
const promise = "I have the full picture — the file is fine; now remaking it. I'll keep the maths as reusable functions, add a Tkinter input GUI...";
const tools = [{ name: "write", parameters: {
  type: "object", properties: { path: { type: "string" }, content: { type: "string" } },
  required: ["path", "content"],
} }];
const envelope = '<tool_call>{"name":"write","arguments":{"path":"AC.py","content":"new"}}</tool_call>';
const dsml = '<|DSML|function_calls><|DSML|invoke name="write"><|DSML|parameter name="path">AC.py</|DSML|parameter><|DSML|parameter name=content string=true>new</|DSML|parameter></|DSML|invoke></|DSML|function_calls>';

test("drive, UNC, shell and device paths use the correct namespace", () => {
  for (const [from, to] of [
    ["\\\\?\\C:\\Users\\A B", "C:\\Users\\A B"],
    ["\\\\?\\UNC\\server\\share", "\\\\server\\share"],
    ["\\\\?\\unc\\host\\x", "\\\\host\\x"],
    ["\\\\.\\pipe\\name", "\\\\.\\pipe\\name"],
    ["\\\\?\\Volume{abc}\\", "\\\\?\\Volume{abc}\\"],
    ["/home/user", "/home/user"],
  ]) {
    assert.equal(stripVerbatimPrefix(from), to);
    assert.equal(stripVerbatimPrefix(to), to);
    assert.equal(shellPaths('cd "' + from + '"\n' + from), 'cd "' + to + '"\n' + to);
  }
  assert.equal(stripVerbatimPrefix("file \\\\?\\C:\\x"), "file \\\\?\\C:\\x");
});

test("paths stay confined after normalization", async () => {
  await assert.rejects(confinedPath(process.cwd(), "../escape"), /inside/);
  await assert.rejects(confinedPath(process.cwd(), ".git/config"), /Protected/);
  await assert.rejects(confinedPath(process.cwd(), ".", { edit: true }), /inside/);
});

test("only edit requests ending with an unfulfilled promise qualify", () => {
  for (const reply of [promise, "Let me edit this.", "I’ll update it.", "Next I will rebuild the UI."])
    assert.equal(needsEditNudge(request, reply), true, reply);
  for (const prompt of ["Explain this file", "How do I fix it?", "Do not edit AC.py", "Read-only review of the fix"])
    assert.equal(needsEditNudge(prompt, promise), false, prompt);
  for (const reply of ["Updated AC.py.", "Which file should I update?", "I'll edit it if you confirm.", "Blocked. I'll update it."])
    assert.equal(needsEditNudge(request, reply), false, reply);
});

test("prefaced DSML and JSON calls are validated and converted to native calls", () => {
  for (const block of [envelope, dsml, dsml.replaceAll("|", "｜"), dsml.replaceAll("function_calls", " calls")]) {
    const message = adaptMessage({ stopReason: "stop", content: [
      { type: "text", text: "I'll update the file. " }, { type: "text", text: block },
    ] }, tools);
    assert.equal(message.stopReason, "toolUse");
    assert.equal(message.content.length, 1);
    assert.equal(message.content[0].name, "write");
    assert.deepEqual(message.content[0].arguments, { path: "AC.py", content: "new" });
  }
  assert.equal(parseRawToolCalls(envelope + "\n" + envelope, tools).length, 2);
});

test("reject example, malformed, unknown and unsafe calls without partial execution", () => {
  for (const text of [
    "Example: " + envelope, "Example: " + dsml, "Show me\n~~~xml\n" + dsml + "\n~~~",
    "`" + envelope + "`", "Do not execute: " + envelope, envelope + " trailing text",
    envelope.replace("write", "delete"), envelope.replace('"new"', "null"),
    envelope + envelope.replace("content", "extra"), envelope.replace("content", "__proto__"),
    dsml.slice(0, -1), dsml.replace("content", "constructor"),
  ]) assert.deepEqual(parseRawToolCalls(text, tools), [], text);
  const native = { type: "toolCall", name: "write", id: "n", arguments: {} };
  const msg = { stopReason: "toolUse", content: [native, { type: "text", text: envelope }] };
  assert.deepEqual(adaptMessage(msg, tools).content.filter((p) => p.type === "toolCall"), [native]);
  assert.equal(adaptMessage({ ...msg, stopReason: "aborted", content: msg.content.slice(1) }, tools).stopReason, "aborted");
});

async function fixture(t, respond, decision = "allow") {
  const root = await mkdtemp(join(tmpdir(), "vekt-test-"));
  const file = join(root, "AC.py");
  await writeFile(file, "old");
  const calls = [], events = [];
  let listener;
  const controller = await createSession({
    root, key: "test", model: "deepseek/deepseek-v4.1-flash", registry: { getAll: () => [] },
    emit(event) {
      events.push(event);
      if (event.type === "awaiting_approval" && !event.resolved)
        controller.approve(event.toolCallId, decision);
    },
    sdk: async ({ model, customTools }) => ({ session: {
      model, agent: { state: {} }, setThinkingLevel() {}, setActiveToolsByName() {},
      subscribe(fn) { listener = fn; }, dispose() {}, async abort() {},
      async prompt(instruction) {
        calls.push(instruction);
        const text = await respond(calls.length, listener, customTools, controller);
        listener({ type: "message_end", message: { role: "assistant", stopReason: "stop",
          content: [{ type: "text", text }] } });
      },
    } }),
  });
  t.after(async () => { controller.dispose(); await rm(root, { recursive: true, force: true }); });
  return { controller, calls, events, file };
}

for (const decision of ["allow", "deny"]) {
  test("three reads and an edit promise lead to a reviewable write, decision " + decision, async (t) => {
    const { controller, calls, events, file } = await fixture(t, async (index, send, customTools) => {
      if (index === 1) {
        for (let i = 0; i < 3; i++)
          send({ type: "tool_execution_start", toolCallId: String(i), toolName: "read", args: { path: "AC.py" } });
      } else {
        const [call] = parseRawToolCalls("Editing now.\n" + envelope, customTools);
        await customTools.find((tool) => tool.name === call.name).execute(call.id, call.arguments);
      }
      return promise;
    }, decision);
    await controller.prompt(request);
    assert.equal(calls.length, 2);
    assert.match(calls[1], /edit or write now/);
    assert.equal(events.filter((e) => e.type === "diff_proposed" && !e.automatic).length, 1);
    assert.equal(await readFile(file, "utf8"), decision === "allow" ? "new" : "old");
  });
}

test("continuations cap at two and do not leak across turns or disabled tools", async (t) => {
  const { controller, calls, events } = await fixture(t, () => promise);
  await controller.prompt(request);
  assert.equal(calls.length, 3);
  assert.ok(events.some((e) => e.type === "notice" && e.text.includes("No edit")));
  await controller.prompt("Explain this file");
  await controller.prompt(request, { supportedParameters: [] });
  assert.equal(calls.length, 5);
});

test("reported edit or write activity, user cancellation and task markers stop retries", async (t) => {
  const { controller, calls } = await fixture(t, async (index, send, _, session) => {
    if (index <= 2) send({ type: "tool_execution_start", toolName: index === 1 ? "edit" : "write" });
    if (index === 3) await session.abort();
    return index === 4 ? promise + "\nTASK_BLOCKED" : promise;
  });
  for (let i = 0; i < 4; i++) await controller.prompt(request);
  assert.equal(calls.length, 4);
});

test("persistent mode keeps its completion protocol", async (t) => {
  const { controller, calls } = await fixture(t, (index) => index === 1 ? "Checking" : "Done\nTASK_COMPLETE");
  await controller.prompt("Inspect AC.py", { mode: "persistent" });
  assert.equal(calls.length, 2);
  assert.match(calls[1], /TASK_COMPLETE/);
});

test("new file / folder inline input captures isDir before inlineInput clears treeEdit", async () => {
  const src = await readFile(new URL("../src/app.js", import.meta.url), "utf8");
  const match = src.match(/if \(treeEdit\?\.mode === "new"[\s\S]{0,500}file_create/);
  assert.ok(match, "expected treeEdit new-entry block in src/app.js");
  const block = match[0];
  assert.match(block, /const isDir = Boolean\(treeEdit\.dir\);/);
  const callbackPart = block.slice(block.indexOf("async (name)"));
  assert.ok(!callbackPart.includes("treeEdit.dir"), "callback must not read treeEdit.dir after treeEdit is cleared");
});
