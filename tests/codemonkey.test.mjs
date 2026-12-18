import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type, createAssistantMessageEventStream } from "@mariozechner/pi-ai";
import { createAgentSession } from "@mariozechner/pi-coding-agent";
import { parseRawToolCalls, adaptMessage, stripSentinels, wrapStream } from "../src/agent/tool-call-adapter.js";
import { modelCapabilities, effortFor, settingsFor, requestFor, rejectedCapability } from "../src/agent/capabilities.js";
import { createBudget, confinedPath, needsCommandApproval } from "../src/agent/policy.js";
import { createOutputStore, pageText } from "../src/agent/output.js";
import { renderMarkdown } from "../src/markdown-lite.js";
import { changeSet } from "../src/agent/hunks.js";
import { createSession } from "../src/agent/session.js";

const tools = [{ name: "read", description: "Read a file", parameters: Type.Object({ path: Type.String() }) }];
// A shell tool with a string and a numeric parameter, for the quoting cases.
const toolsWithTimeout = [{ name: "bash", description: "Run",
  parameters: Type.Object({ command: Type.String(), timeout: Type.Number() }) }];
const envelope = '<tool_call>{"name":"read","arguments":{"path":"a.txt"}}</tool_call>';
const assistant = (text, stopReason = "stop", errorMessage) => ({
  role: "assistant", content: text ? [{ type: "text", text }] : [],
  stopReason, errorMessage, api: "openai-completions", provider: "openrouter",
  model: "test/model", timestamp: Date.now(),
  usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
});
function fakeStream(message) {
  const stream = createAssistantMessageEventStream();
  if (message.stopReason === "error") stream.push({ type: "error", reason: "error", error: message });
  else stream.push({ type: "done", reason: message.stopReason, message });
  stream.end(message);
  return stream;
}
const model = { provider: "openrouter", id: "test/model", name: "Test", api: "openai-completions",
  baseUrl: "https://openrouter.ai/api/v1", reasoning: false, input: ["text"], contextWindow: 32768,
  maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };

test("raw protocol envelopes, explicit JSON and DSML become actual tool calls", () => {
  const examples = [
    envelope,
    '{"type":"tool_call","name":"read","arguments":{"path":"a.txt"}}',
    '```tool_call\n{"name":"read","arguments":{"path":"a.txt"}}\n```',
    '```json\n{"type":"tool_call","name":"read","arguments":{"path":"a.txt"}}\n```',
    '<｜DSML｜function_calls><｜DSML｜invoke name="read"><｜DSML｜parameter name="path" string="true">a.txt</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜function_calls>',
  ];
  for (const text of examples) {
    const message = adaptMessage(assistant(text), tools);
    assert.equal(message.stopReason, "toolUse");
    assert.equal(message.content[0].name, "read");
    assert.equal(message.content[0].arguments.path, "a.txt");
  }
});

test("the marker form DeepSeek leaks as text still runs the tool", () => {
  // Seen in the packaged app: the wrapper tag carries a word of its own and a
  // space can sit between the marker and the tag name.
  const forms = [
    '<|DSML| calls> <|DSML| invoke name="read"> <|DSML| parameter name="path" string="true">a.txt</|DSML| parameter> </|DSML| invoke> </|DSML| calls>',
    '<｜DSML｜function_calls><｜DSML｜invoke name="read"><｜DSML｜parameter name="path" string="true">a.txt</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜function_calls>',
  ];
  for (const text of forms) {
    const message = adaptMessage(assistant(text), tools);
    assert.equal(message.stopReason, "toolUse");
    assert.equal(message.content[0].name, "read");
    assert.equal(message.content[0].arguments.path, "a.txt");
  }
});
test("a dialect with bare attribute values still executes its tool call", () => {
  // DeepSeek writes the marker dialect without quotes around attribute values,
  // and a bare value is the same request as a quoted one. Requiring quotes
  // dropped the whole call: no tool ran, no diff appeared and the raw markup
  // was shown to the user, which looked like the model answering in prose.
  const bare =
    "<|DSML| calls> <|DSML| invoke name=bash> <|DSML| parameter name=command string=true>cat -n app.py</|DSML| parameter> </|DSML| invoke> </|DSML| calls>";
  const quoted =
    '<|DSML| calls> <|DSML| invoke name="bash"> <|DSML| parameter name="command" string="true">cat -n app.py</|DSML| parameter> </|DSML| invoke> </|DSML| calls>';
  for (const text of [bare, quoted]) {
    const calls = parseRawToolCalls(text, toolsWithTimeout, (t, call) => call.arguments);
    assert.equal(calls.length, 1, text);
    assert.equal(calls[0].name, "bash");
    // Arguments are built on a null prototype so a tool name cannot reach
    // Object.prototype, so compare as JSON rather than by prototype identity.
    assert.equal(JSON.stringify(calls[0].arguments), '{"command":"cat -n app.py"}');
  }
  // A non-string parameter keeps its JSON type whichever way it was written.
  const numeric = toolsWithTimeout;
  const asNumber = (text) =>
    JSON.stringify(parseRawToolCalls(text, numeric, (t, call) => call.arguments)[0]?.arguments);
  assert.equal(
    asNumber('<|DSML| calls> <|DSML| invoke name=bash> <|DSML| parameter name=command string=true>ls</|DSML| parameter> <|DSML| parameter name=timeout string=false>30</|DSML| parameter> </|DSML| invoke> </|DSML| calls>'),
    '{"command":"ls","timeout":30}');
  assert.equal(
    asNumber('<|DSML| calls> <|DSML| invoke name="bash"> <|DSML| parameter name="command" string="true">ls</|DSML| parameter> <|DSML| parameter name="timeout" string="false">30</|DSML| parameter> </|DSML| invoke> </|DSML| calls>'),
    '{"command":"ls","timeout":30}');
});

test("normal prose, code, ambiguous JSON, missing fields and unknown tools cannot execute", () => {
  const examples = [
    "Example: " + envelope, '```js\nconst x = "<|DSML|>";\n```',
    '```json\n{"name":"read","arguments":{"path":"a.txt"}}\n```',
    '{"name":"read","arguments":{"path":"a.txt"}}',
    '<tool_call>{"name":"read","arguments":{}}</tool_call>',
    '<tool_call>{"name":"bash","arguments":{"command":"pwd"}}</tool_call>',
    '<tool_call>{"name":"read","arguments":{"path":"a.txt","extra":true}}</tool_call>',
    "<tool_call>{invalid}</tool_call>",
  ];
  for (const text of examples) assert.deepEqual(parseRawToolCalls(text, tools), []);
  assert.equal(stripSentinels("a <|DSML|> b"), "a  b");
  assert.equal(stripSentinels(examples[1]), examples[1]);
  const native = { type: "toolCall", id: "native", name: "read", arguments: { path: "a.txt" } };
  const msg = { ...assistant(envelope, "toolUse"), content: [{ type: "text", text: envelope }, native] };
  assert.equal(adaptMessage(msg, tools).content.filter((part) => part.type === "toolCall").length, 1);
});

test("capability fallback strips reasoning and tool history; retry is before execution", async () => {
  let capabilities = { thinking: true, tools: true };
  const calls = [];
  const stream = wrapStream(async (m, context, options) => {
    calls.push({ m, context, options });
    if (calls.length === 1) return fakeStream(assistant("", "error", "reasoning parameter unsupported"));
    if (calls.length === 2) return fakeStream(assistant("", "error", "tools not supported"));
    return fakeStream(assistant("Plain answer"));
  }, { capabilities: () => capabilities, downgrade: (_, feature) => { capabilities[feature] = false; } });
  const result = await stream({ ...model, reasoning: true }, { messages: [], tools }, { reasoning: "high" });
  assert.equal((await result.result()).content[0].text, "Plain answer");
  assert.equal(calls.length, 3);
  assert.equal(calls[1].options.reasoning, undefined);
  assert.equal(calls[1].m.reasoning, false);
  assert.deepEqual(calls[2].context.tools, []);
  assert.equal(rejectedCapability("401 unauthorized", capabilities), null);
  const known = modelCapabilities(model, {}, { supported_parameters: [] });
  assert.deepEqual(known, { thinking: false, tools: false });
  assert.equal(effortFor("high", known), "off");
  const history = requestFor(model, { messages: [{ role: "toolResult", toolName: "read", content: [{ type: "text", text: "ok" }] }], tools }, {}, known);
  assert.equal(history.context.messages[0].role, "user");
});

test("compaction, bounded output and paging", () => {
  assert.deepEqual(settingsFor({ contextWindow: 65536 }).compaction,
    { enabled: true, reserveTokens: 16384, keepRecentTokens: 12000 });
  assert.equal(settingsFor({ contextWindow: 8192 }).compaction.reserveTokens, 2048);
  const store = createOutputStore();
  const data = Array.from({ length: 450 }, (_, index) => "Line " + (index + 1)).join("\n");
  const first = store.limit({ content: [{ type: "text", text: data }] }, "call1");
  assert.match(first.content[0].text, /offset=201/);
  const second = store.read("call1", 201, 200);
  assert.match(second.content[0].text, /^Line 201\n/);
  assert.match(second.content[0].text, /offset=401/);
  assert.equal(pageText("a".repeat(20000)).body.length < 10100, true);
});

test("Markdown tables, TeX, highlighting, links and malicious text", () => {
  const text = "# Title\n\n- One\n- Two\n\n| A | B |\n| --- | --- |\n| $x$ | `$y$` |\n\n\\(z^2\\)\n\n\\[x+y\\]\n\n$$x^2$$\n\n```js\nconst a = '<img onerror=alert(1)>';\n```\n\n[bad](javascript:alert(1)) <script>alert(1)</script>";
  const html = renderMarkdown(text);
  // Syntax colours are painted into the page after this pass, so the fence is
  // checked for its language here and its colouring in the renderer tests.
  for (const expected of ["<h1>", "<ul>", "<table>", "katex-display", "<code>$y$</code>", 'data-lang="js"'])
    assert.ok(html.includes(expected), expected);
  assert.ok(html.includes("&lt;img"));
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes('href="javascript:'));
  assert.ok(!renderMarkdown("`$x$`").includes("class=\"katex\""));
  assert.ok(!renderMarkdown("$\\href{javascript:alert(1)}{click}$").includes('href="javascript:'));
  assert.match(renderMarkdown("```diff\n@@ -1 +1 @@\n-old\n+new\n```"), /md-diff-del[\s\S]*md-diff-add/);
});

test("hunks apply selected changes only, preserving exact newlines", () => {
  const changes = changeSet("a\r\nb\r\nc\r\nd\r\n", "A\r\nb\r\nC\r\nd\r\n");
  assert.equal(changes.hunks.length, 2);
  assert.equal(changes.apply([changes.hunks[1].id]), "a\r\nb\r\nC\r\nd\r\n");
  assert.equal(changes.apply(changes.hunks.map((h) => h.id)), "A\r\nb\r\nC\r\nd\r\n");
});

test("persistent caps and destructive command guard fail closed", async (t) => {
  let now = 0;
  const budget = createBudget({ requests: 2, actions: 1, timeMs: 100 }, () => now);
  budget.request(); budget.request();
  assert.throws(() => budget.request(), /request limit/);
  budget.action();
  assert.throws(() => budget.action(), /action limit/);
  now = 100;
  assert.throws(() => budget.check(), /time limit/);
  for (const command of ["rm -rf /", "git reset --hard", "cat /etc/passwd", "npm test; rm -rf .", "python -c 'print(1)'"])
    assert.equal(needsCommandApproval(command, "persistent", true), true);
  assert.equal(needsCommandApproval("npm test", "persistent", true), false);
  assert.equal(needsCommandApproval("npm test", "persistent", false), true);
  assert.equal(needsCommandApproval("pwd", "approval", true), true);
  const root = await mkdtemp(join(tmpdir(), "vekt-policy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(await confinedPath(root, "src/main.js", { edit: true }), join(root, "src/main.js"));
  await assert.rejects(confinedPath(root, "../escape", { edit: true }), /inside/);
  await assert.rejects(confinedPath(root, ".git/config", { edit: true }), /Protected/);
  if (process.platform !== "win32") {
    await symlink(tmpdir(), join(root, "link"));
    await assert.rejects(confinedPath(root, "link/file", { edit: true }), /Links/);
  }
});

test("real Pi 0.73.1 session executes adapted read and completes without reasoning", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vekt-sdk-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "a.txt"), "test contents");
  const events = [];
  const requests = [];
  const sdk = async (options) => {
    const created = await createAgentSession(options);
    created.session.agent.streamFn = async (m, context, opts) => {
      requests.push({ m, context, opts });
      return fakeStream(assistant(requests.length === 1 ? envelope : "Read completed."));
    };
    return created;
  };
  const session = await createSession({ root, key: "test-key", model: "test/model", emit: (e) => events.push(e), sdk });
  t.after(() => session.dispose());
  await session.prompt("Read a.txt", { effort: "high" });
  assert.ok(requests.length >= 2);
  assert.equal(requests[0].opts.reasoning, undefined);
  assert.equal(requests[0].m.reasoning, false);
  assert.ok(requests[0].context.tools.some((tool) => tool.name === "read"));
  assert.ok(events.some((e) => e.type === "tool_start" && e.tool === "read"));
  assert.ok(events.some((e) => e.type === "tool_end" && !e.isError));
  assert.ok(events.some((e) => e.type === "text_delta" && e.text === "Read completed."));
  await session.setModel("test/other");
  await session.prompt("plain", { supportedParameters: [] });
  assert.deepEqual(requests.at(-1).context.tools, []);
  assert.ok(events.some((e) => e.type === "text_delta" && /unavailable/.test(e.text)));
});

test("approval applies only selected hunks and undo restores original", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vekt-hunks-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "a.txt");
  await writeFile(path, "a\nb\nc\nd\n");
  let session;
  let attempt = 0;
  let diff;
  const sdk = async (options) => {
    const created = await createAgentSession(options);
    created.session.agent.streamFn = async () => fakeStream(assistant(++attempt === 1
      ? '<tool_call>{"name":"write","arguments":{"path":"a.txt","content":"A\\nb\\nC\\nd\\n"}}</tool_call>'
      : "Done"));
    return created;
  };
  session = await createSession({ root, model: "test/model", key: "test-key", sdk, emit(event) {
    if (event.type === "diff_proposed") diff = event;
    if (event.type === "awaiting_approval" && !event.resolved) {
      assert.equal(diff.hunks.length, 2);
      session.acceptHunks(event.toolCallId, [diff.hunks[1].id]);
    }
  } });
  t.after(() => session.dispose());
  await session.prompt("Edit two lines");
  assert.equal(await readFile(path, "utf8"), "a\nb\nC\nd\n");
  await session.undo();
  assert.equal(await readFile(path, "utf8"), "a\nb\nc\nd\n");
});

// Edits outlive the conversation that made them, so "Undo last changes" has to
// reach a change recorded before the user started a new session. The journal
// used to be cleared inside newSession(), which also runs at startup, so every
// recorded change was discarded before Undo could read it and Undo restored
// nothing at all.
test("undo restores an edit recorded before a new session started", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vekt-undo-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "a.txt");
  await writeFile(path, "a\nb\nc\nd\n");
  let session;
  let attempt = 0;
  let diff;
  const undoDone = [];
  const sdk = async (options) => {
    const created = await createAgentSession(options);
    created.session.agent.streamFn = async () => fakeStream(assistant(++attempt === 1
      ? '<tool_call>{"name":"write","arguments":{"path":"a.txt","content":"A\\nb\\nC\\nd\\n"}}</tool_call>'
      : "Done"));
    return created;
  };
  session = await createSession({ root, model: "test/model", key: "test-key", sdk, emit(event) {
    if (event.type === "diff_proposed") diff = event;
    if (event.type === "awaiting_approval" && !event.resolved) {
      assert.equal(diff.hunks.length, 2);
      session.acceptHunks(event.toolCallId, diff.hunks.map((hunk) => hunk.id));
    }
    if (event.type === "undo_done") undoDone.push(event.files);
  } });
  t.after(() => session.dispose());
  await session.prompt("Edit the file");
  assert.equal(await readFile(path, "utf8"), "A\nb\nC\nd\n");
  // A new session is a fresh conversation, not a fresh disk: the edit is still
  // there, so it must still be undoable.
  await session.newSession();
  await session.undo();
  assert.equal(await readFile(path, "utf8"), "a\nb\nc\nd\n");
  // The restored file is reported by its path, which is absolute here.
  assert.deepEqual(undoDone.at(-1), [path]);
});

test("persistent edit runs without approval, destructive shell still waits and is denied", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vekt-auto-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let session;
  let attempt = 0;
  const events = [];
  const answers = [
    '<tool_call>{"name":"write","arguments":{"path":"a.txt","content":"Auto"}}</tool_call>',
    '<tool_call>{"name":"bash","arguments":{"command":"rm -rf a.txt"}}</tool_call>',
    "Done\nTASK_COMPLETE",
  ];
  const sdk = async (options) => {
    const created = await createAgentSession(options);
    created.session.agent.streamFn = async () => fakeStream(assistant(answers[attempt++]));
    return created;
  };
  session = await createSession({ root, key: "test-key", model: "test/model", sdk,
    emit(event) {
      events.push(event);
      if (event.type === "awaiting_approval" && !event.resolved) session.approve(event.toolCallId, "deny");
    },
  });
  t.after(() => session.dispose());
  await session.prompt("Write safely", { mode: "persistent" });
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "Auto");
  assert.ok(events.some((e) => e.type === "diff_proposed" && e.automatic));
  assert.equal(events.filter((e) => e.type === "awaiting_approval" && !e.resolved).length, 1);
  assert.equal(attempt, 3);
});

test("text-only fallback cannot execute even a hallucinated native tool call", () => {
  const native = { type: "toolCall", id: "native", name: "read", arguments: { path: "a.txt" } };
  const msg = { ...assistant("", "toolUse"), content: [native] };
  const converted = adaptMessage(msg, []);
  assert.equal(converted.stopReason, "stop");
  assert.deepEqual(converted.content, []);
});

test("persistent request budget bounds the real SDK tool loop", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vekt-cap-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "a.txt"), "a");
  let count = 0;
  const sdk = async (options) => {
    const created = await createAgentSession(options);
    created.session.agent.streamFn = async () => { count += 1; return fakeStream(assistant(envelope)); };
    return created;
  };
  const session = await createSession({ root, key: "test-key", model: "test/model", sdk, emit() {} });
  t.after(() => session.dispose());
  await assert.rejects(session.prompt("Keep looping", { mode: "persistent" }), /request limit/);
  assert.equal(count, 24);
});
