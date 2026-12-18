import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, copyFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";

const fakeSession = `
export async function createSession({ emit }) {
  console.log("vendor diagnostic");
  process.stdout.write("another vendor diagnostic\\n");
  emit({ type: "session_started" });
  return {
    async prompt(text) {
      if (text === "reject") throw new Error("provider rejected prompt");
      if (text === "unhandled") {
        Promise.reject(new Error("unhandled failure"));
        await new Promise(() => {});
      }
      if (text === "hang") await new Promise(() => {});
      if (text === "abortable") await new Promise((resolve) => { this.release = resolve; });
      else emit({ type: "text_delta", text: "Hi!" });
    },
    async abort() { this.release?.(); },
    async newSession() { emit({ type: "session_started" }); },
    dispose() {},
  };
}
`;

// Every prompt now announces itself before the SDK has loaded, so a test that
// asserts a whole frame sequence states that frame once here rather than
// counting offsets.
const start = (turnId) => ({ type: "tool_update", text: "Starting Codemonkey", turnId });

async function fixture(t, env = {}) {
  const root = await mkdtemp(join(tmpdir(), "vekt-main-"));
  await mkdir(join(root, "agent"));
  await writeFile(join(root, "package.json"), '{"type":"module"}');
  await copyFile(new URL("../src/agent/main.js", import.meta.url), join(root, "agent/main.js"));
  await copyFile(new URL("../src/agent-wire.js", import.meta.url), join(root, "agent-wire.js"));
  await writeFile(join(root, "agent/session.js"), fakeSession);
  const child = spawn(process.execPath, [join(root, "agent/main.js")], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, OPENROUTER_API_KEY: "test-key-not-real", ...env },
  });
  const closed = once(child, "close");
  const lines = [];
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const reader = createInterface({ input: child.stdout });
  reader.on("line", (line) => lines.push(line));
  t.after(async () => {
    child.kill();
    await closed;
    reader.close();
    await rm(root, { recursive: true, force: true });
  });
  async function waitFor(count) {
    const until = Date.now() + 5000;
    while (lines.length < count) {
      if (Date.now() >= until) assert.fail("Timed out: " + stderr);
      if (child.exitCode != null) assert.fail("Sidecar exited: " + stderr);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return lines.map(JSON.parse);
  }
  function send(type, fields = {}) {
    child.stdin.write(JSON.stringify({ type, ...fields }) + "\n");
  }
  async function waitForDispatch(count) {
    const until = Date.now() + 5000;
    while ((stderr.match(/prompt dispatched/g) || []).length < count) {
      if (Date.now() >= until) assert.fail("Dispatch timed out: " + stderr);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  async function waitForThrough(predicate) {
    const until = Date.now() + 5000;
    while (!lines.map((line) => { try { return JSON.parse(line); } catch { return null; } }).some((m) => m && predicate(m))) {
      if (Date.now() >= until) assert.fail("Timed out: " + stderr);
      if (child.exitCode != null) assert.fail("Sidecar exited: " + stderr);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  return { child, closed, lines, send, waitFor, waitForThrough, waitForDispatch };
}

test("NDJSON main: success, rejection, cancellation and another prompt", async (t) => {
  const f = await fixture(t);
  f.send("prompt", { text: "say hi", turnId: "one" });
  assert.deepEqual(await f.waitFor(4), [
    start("one"),
    { type: "session_started" },
    { type: "text_delta", text: "Hi!", turnId: "one" },
    { type: "turn_end", turnId: "one" },
  ]);
  f.send("prompt", { text: "reject", turnId: "two" });
  assert.deepEqual((await f.waitFor(7)).slice(4), [
    start("two"),
    { type: "error", message: "provider rejected prompt", turnId: "two" },
    { type: "turn_end", turnId: "two" },
  ]);
  f.send("prompt", { text: "abortable", turnId: "three" });
  // Wait for dispatch rather than letting abort cancel a queued prompt.
  await f.waitForDispatch(3);
  f.send("new_session");
  f.send("prompt", { text: "say hi", turnId: "four" });
  await f.waitForThrough((m) => m.type === "turn_end" && m.turnId === "four");
  const frames = f.lines.map(JSON.parse);
  // "four" is announced as soon as its prompt is read, which is before the
  // queued "three" is aborted, so its announcement leads the abort rather than
  // following it. Ordering those two is the queue's business, not this test's.
  const fourStart = frames.findIndex((m) => m.type === "tool_update" && m.turnId === "four");
  const aborted = frames.findIndex((m) => m.type === "turn_end" && m.aborted);
  assert.notEqual(fourStart, -1, "the fourth prompt was never announced");
  assert.notEqual(aborted, -1, "the aborted turn never ended");
  assert.deepEqual(frames.slice(Math.min(fourStart, aborted)).filter(
    (m) => !(m.type === "tool_update" && m.turnId === "four")), [
    { type: "turn_end", turnId: "three", aborted: true },
    { type: "session_started" },
    { type: "text_delta", text: "Hi!", turnId: "four" },
    { type: "turn_end", turnId: "four" },
  ]);
  // And the frame that was filtered out is the announcement itself.
  assert.deepEqual(frames.filter((m) => m.type === "tool_update" && m.turnId === "four"), [start("four")]);
  f.child.stdin.end();
  const [code] = await f.closed;
  assert.equal(code, 0);
});

test("NDJSON main flushes error and end on an unhandled rejection", async (t) => {
  const f = await fixture(t);
  f.send("prompt", { text: "unhandled", turnId: "fatal" });
  const [code] = await f.closed;
  assert.equal(code, 1);
  assert.deepEqual(f.lines.map(JSON.parse), [
    start("fatal"),
    { type: "session_started" },
    { type: "error", message: "unhandled failure", turnId: "fatal" },
    { type: "turn_end", turnId: "fatal" },
  ]);
});

// Loading the SDK takes seconds, and until it finishes the sidecar used to emit
// nothing at all, so the panel showed an open turn with no activity. The first
// frame must arrive promptly, carrying the turn id, without adding a new wire
// type or changing the frames of a normal turn.
test("NDJSON main announces a prompt before the session has loaded", async (t) => {
  const f = await fixture(t);
  const started = Date.now();
  f.send("prompt", { text: "say hi", turnId: "quick" });
  await f.waitForThrough((m) => m.type === "tool_update");
  const elapsed = Date.now() - started;
  const first = f.lines.map(JSON.parse)[0];
  assert.deepEqual(first, { type: "tool_update", text: "Starting Codemonkey", turnId: "quick" });
  assert.ok(elapsed < 250, `first frame took ${elapsed}ms`);
  // Exactly one announcement per prompt, and the rest of the turn is as before.
  await f.waitForThrough((m) => m.type === "turn_end" && m.turnId === "quick");
  const frames = f.lines.map(JSON.parse);
  assert.equal(frames.filter((m) => m.type === "tool_update").length, 1);
  assert.deepEqual(frames.filter((m) => m.type !== "tool_update"), [
    { type: "session_started" },
    { type: "text_delta", text: "Hi!", turnId: "quick" },
    { type: "turn_end", turnId: "quick" },
  ]);
});

// The turn must end on its own even when nothing is ever aborted. A provider can
// open the socket and then never reply; before the idle deadline the sidecar
// waited forever, so the panel showed a running turn that could not finish.
test("NDJSON main ends a prompt that never settles, with an error and a turn_end", async (t) => {
  const f = await fixture(t, { CODEMONKEY_IDLE_MS: "150" });
  f.send("prompt", { text: "hang", turnId: "idle" });
  const lines = await f.waitFor(4);
  assert.deepEqual(lines.map((m) => m.type), ["tool_update", "session_started", "error", "turn_end"]);
  assert.match(lines[2].message, /stopped responding/);
  // session_started is not a turn event, so only the turn frames carry an id.
  assert.equal(lines[0].turnId, "idle");
  assert.equal(lines[2].turnId, "idle");
  assert.equal(lines[3].turnId, "idle");
  // The process stays up: a stuck turn must not take the sidecar with it.
  assert.equal(f.child.exitCode, null);
});

// Progress resets the clock, so a long but working turn is never cut short.
test("NDJSON main keeps a turn alive while it is still making progress", async (t) => {
  const f = await fixture(t, { CODEMONKEY_IDLE_MS: "400" });
  f.send("prompt", { text: "say hi", turnId: "busy" });
  const lines = await f.waitFor(4);
  assert.deepEqual(lines.map((m) => m.type), ["tool_update", "session_started", "text_delta", "turn_end"]);
  assert.equal(lines.some((m) => m.type === "error"), false);
});

test("NDJSON main terminates when a cancelled prompt never settles", async (t) => {
  const f = await fixture(t);
  f.send("prompt", { text: "hang", turnId: "hang" });
  await f.waitFor(1);
  await f.waitForDispatch(1);
  f.send("abort");
  const [code] = await f.closed;
  assert.equal(code, 1);
  assert.deepEqual(f.lines.map(JSON.parse).map((m) => m.type),
    ["tool_update", "session_started", "error", "turn_end"]);
});
