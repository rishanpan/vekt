import test from "node:test";
import assert from "node:assert/strict";
import { createAgentClient } from "../src/agent-client.js";
import { createApprovals } from "../src/agent/approvals.js";

function fakeHost() {
  const listeners = new Map();
  const calls = [];
  let generation;
  function emit(message, gen = generation) {
    listeners.get("vekt-agent")?.({
      payload: { generation: gen, text: JSON.stringify(message) + "\n" },
    });
  }
  async function listen(name, callback) {
    listeners.set(name, callback);
    return () => {
      if (listeners.get(name) === callback) listeners.delete(name);
    };
  }
  async function invoke(name, args) {
    calls.push({ name, args });
    if (name === "agent_start") {
      generation = args.generation;
      emit({ type: "session_started" });
    }
    return null;
  }
  return { listen, invoke, emit, calls, listeners, generation: () => generation };
}

async function until(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) assert.fail("Timed out waiting for client state");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("client handles successful null start, browser decoding, watchdog and recovery", async () => {
  const host = fakeHost();
  const client = createAgentClient({ ...host, workspace: "/tmp/example", watchdogMs: 40 });
  const changes = [];
  client.onChange = ({ running }) => changes.push(running);
  // Node has Buffer; a Vite WebView normally does not.
  const buffer = globalThis.Buffer;
  try {
    globalThis.Buffer = undefined;
    assert.equal(await client.start("vendor/model"), true);
    assert.equal(client.messages[0].text, "New session");
    await client.prompt("silent");
    assert.equal(client.isRunning(), true);
    const old = host.generation();
    await until(() => !client.isRunning());
    assert.match(client.messages.findLast((m) => m.role === "error").text, /no progress/i);
    assert.ok(host.calls.some((c) => c.name === "agent_stop" && c.args.generation === old));
    assert.equal(host.listeners.size, 0);
    await client.prompt("retry");
    const fresh = host.generation();
    assert.notEqual(fresh, old);
    const id = host.calls.findLast((c) => c.name === "agent_send").args.message.turnId;
    host.emit({ type: "turn_end", turnId: id }, old);
    assert.equal(client.isRunning(), true);
    host.emit({ type: "text_delta", text: "Hi!", turnId: id });
    host.emit({ type: "turn_end", turnId: id });
    assert.equal(client.isRunning(), false);
    assert.equal(client.messages.at(-1).text, "Hi!");
    assert.deepEqual(changes.slice(-2), [true, false]);
    assert.equal(host.listeners.size, 2);
  } finally {
    globalThis.Buffer = buffer;
    await client.stop();
  }
});

test("Stop and New session reset immediately and ignore old turn events", async () => {
  const host = fakeHost();
  const client = createAgentClient({ ...host, watchdogMs: 1000 });
  await client.prompt("first");
  const first = host.calls.findLast((c) => c.name === "agent_send").args.message.turnId;
  await client.abort();
  assert.equal(client.isRunning(), false);
  await client.prompt("second");
  host.emit({ type: "turn_end", turnId: first });
  assert.equal(client.isRunning(), true);
  await client.newSession();
  assert.equal(client.isRunning(), false);
  assert.equal(client.messages.length, 0);
  await client.stop();
});

test("approval reset settles duplicate and pending requests", async () => {
  const approvals = createApprovals();
  const pending = approvals.ask("a");
  assert.equal(approvals.ask("a"), pending);
  approvals.reset();
  assert.equal(await pending, "deny");
  assert.deepEqual(approvals.pending(), []);
  const next = approvals.ask("a");
  assert.equal(approvals.answer("a", "allow"), true);
  assert.equal(await next, "allow");
  approvals.denyAll();
  assert.equal(await approvals.ask("late"), "deny");
});

test("mode, effort and selected hunks travel through the existing wire contract", async () => {
  const host = fakeHost();
  const client = createAgentClient({ ...host, workspace: "/tmp/example", watchdogMs: 200 });
  await client.start("vendor/model");
  client.configure({ mode: "persistent", effort: "high", supportedParameters: ["tools", "reasoning"] });
  await client.prompt("test");
  const prompt = host.calls.findLast((call) => call.name === "agent_send").args.message;
  assert.equal(prompt.mode, "persistent");
  assert.equal(prompt.effort, "high");
  assert.deepEqual(prompt.supportedParameters, ["tools", "reasoning"]);
  host.emit({ type: "tool_start", turnId: prompt.turnId, toolCallId: "a", tool: "edit" });
  host.emit({ type: "diff_proposed", turnId: prompt.turnId, toolCallId: "a", path: "x", before: "a", after: "b", hunks: [{ id: "1" }] });
  host.emit({ type: "awaiting_approval", turnId: prompt.turnId, toolCallId: "a", kind: "diff" });
  await client.acceptHunks("a", ["1"]);
  const accepted = host.calls.findLast((call) => call.name === "agent_send").args.message;
  assert.deepEqual(accepted.hunks, ["1"]);
  host.emit({ type: "turn_end", turnId: prompt.turnId });
  await client.stop();
});
