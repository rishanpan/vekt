// stdout belongs to the wire; dependency diagnostics belong to stderr.
import { createInterface } from "node:readline";
import { encode, decode } from "../agent-wire.js";

const writeWire = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr);
const key = process.env.OPENROUTER_API_KEY || "";
const cancelTimeoutMs = 3000;
let fatal = false;
let active = null;
let agent = null;

function safe(value) {
  const text = String(value?.message || value || "Codemonkey failed.");
  return (key ? text.split(key).join("[redacted]") : text).slice(0, 1000);
}

function trace(text) {
  process.stderr.write("[codemonkey] " + safe(text) + "\n");
}

function emit(payload) {
  const line = encode(payload);
  writeWire(key ? line.split(key).join("[redacted]") : line);
}

function emitError(error, turnId) {
  emit({ type: "error", message: safe(error), turnId });
}

function emitFromSession(payload) {
  if (fatal) return;
  if (payload.type === "turn_end") return;
  if (payload.type === "error") {
    if (active && !payload.nonTerminal) {
      active.error = true;
      if (!active.errorTimer) {
        const turn = active;
        turn.errorTimer = setTimeout(() => {
          if (active === turn && !turn.ended)
            crash("The provider reported an error but the turn did not settle.");
        }, cancelTimeoutMs);
      }
    }
    emitError(payload.message, active?.id);
    return;
  }
  emit({ ...payload, turnId: active?.id });
}

function finish(turn, aborted = false) {
  if (turn.ended) return;
  turn.ended = true;
  clearTimeout(turn.errorTimer);
  emit({ type: "turn_end", turnId: turn.id, ...(aborted ? { aborted: true } : {}) });
}

function crash(error) {
  if (fatal) return;
  fatal = true;
  trace(error);
  emitError(error, active?.id);
  if (active) finish(active);
  else emit({ type: "turn_end" });
  try { agent?.dispose(); } catch {}
  // Flush queued protocol bytes before leaving, even after an unhandled rejection.
  const timer = setTimeout(() => process.exit(1), 1000);
  writeWire("", () => {
    clearTimeout(timer);
    process.exit(1);
  });
}

process.on("unhandledRejection", crash);
process.on("uncaughtException", crash);

function bounded(promise, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), cancelTimeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function main() {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const ready = (async () => {
    trace("initializing session module");
    const { createSession } = await import("./session.js");
    agent = await createSession({
      root: process.env.CODEMONKEY_CWD || process.cwd(),
      key,
      model: process.env.CODEMONKEY_MODEL || "",
      emit: emitFromSession,
      trace,
    });
    return agent;
  })();
  ready.catch(crash);

  let chain = Promise.resolve();
  let epoch = 0;
  let queued = new Set();

  async function prompt(command, turn) {
    active = turn;
    trace("prompt dispatched");
    try {
      await agent.prompt(command.text, { mode: command.mode, effort: command.effort, supportedParameters: command.supportedParameters });
    } catch (error) {
      if (!turn.cancelled && !turn.error) emitError(error, turn.id);
    } finally {
      if (!fatal) finish(turn, turn.cancelled);
      if (active === turn) active = null;
    }
  }

  const commands = {
    approve: (c) => agent.approve(c.toolCallId, c.decision, c.hunks),
    accept_hunks: (c) => agent.acceptHunks(c.toolCallId, c.hunks),
    reject_hunks: (c) => agent.rejectHunks(c.toolCallId),
    undo: () => agent.undo(),
    set_model: (c) => agent.setModel(String(c.model || "")),
  };
  const approvals = new Set(["approve", "accept_hunks", "reject_hunks"]);

  function enqueue(command) {
    const version = epoch;
    const turn = command.type === "prompt" ? { id: command.turnId } : null;
    if (turn) queued.add(turn);
    chain = chain.then(async () => {
      await ready;
      if (fatal || version !== epoch) return;
      if (turn) {
        queued.delete(turn);
        await prompt(command, turn);
      } else {
        await commands[command.type](command);
      }
    }).catch((error) => {
      if (fatal) return;
      emitError(error, turn?.id);
      if (turn) {
        queued.delete(turn);
        finish(turn);
      }
    });
  }

  function interrupt(command) {
    epoch += 1;
    if (active) active.cancelled = true;
    for (const turn of queued) finish(turn, true);
    queued = new Set();
    const previous = chain;
    // Abort must not wait behind a prompt or a tool awaiting approval.
    const cancellation = ready.then(() => agent.abort());
    const version = epoch;
    chain = bounded(
      Promise.all([previous, cancellation]).then(async () => {
        if (fatal || version !== epoch) return;
        if (command.type === "new_session") await agent.newSession();
      }),
      "Codemonkey did not stop in time. The sidecar was terminated.",
    ).catch(crash);
  }

  input.on("line", (line) => {
    if (fatal || !line.trim()) return;
    const command = decode(line, "fromFrontend");
    if (!command) {
      emitError("Invalid Codemonkey command.");
      return;
    }
    trace("received " + command.type);
    if (command.type === "abort" || command.type === "new_session") {
      interrupt(command);
    } else if (approvals.has(command.type)) {
      if (!active || active.cancelled || (command.turnId != null && command.turnId !== active.id)) return;
      Promise.resolve().then(() => commands[command.type](command)).catch((error) =>
        emitError(error, command.turnId));
    } else {
      enqueue(command);
    }
  });

  input.on("close", () => {
    // A piped command followed by EOF must still be allowed to finish.
    chain.then(() => ready).then(() => agent?.dispose()).catch(crash);
  });
}

main().catch(crash);
