// The Codemonkey sidecar. The panel talks to it over NDJSON on stdin and
// stdout, and nothing else may write to stdout: one stray log line would be
// read as a message.
import { createInterface } from "node:readline";
import { createSession } from "./session.js";
import { encode, decode } from "../agent-wire.js";

// Every failed turn looks the same to the panel, so talk failures get one shape.
const message = (error) => ({ type: "error", message: String(error?.message || error) });

function emit(payload) {
  process.stdout.write(encode(payload));
}

function log(line) {
  process.stderr.write(line + "\n");
}

async function main() {
  const root = process.env.CODEMONKEY_CWD || process.cwd();
  const key = process.env.OPENROUTER_API_KEY || "";
  if (!key) log("no OpenRouter key in the environment; the first prompt will explain how to add one");

  const agent = await createSession({ root, key, model: process.env.CODEMONKEY_MODEL || "", emit });

  const commands = {
    // A turn reports its own end, including when it fails, so failures do not
    // reach this catch and double up.
    prompt: (input) =>
      agent.prompt(String(input.text || "")).catch((error) => emit(message(error))),
    abort: () => agent.abort(),
    approve: (input) => agent.approve(input.toolCallId, input.decision),
    accept_hunks: (input) => agent.acceptHunks(input.toolCallId),
    reject_hunks: (input) => agent.rejectHunks(input.toolCallId),
    undo: () => agent.undo(),
    set_model: (input) => agent.setModel(String(input.model || "")),
    new_session: () => agent.newSession(),
  };

  const input = createInterface({ input: process.stdin });
  // One command at a time keeps approvals and diffs in the order the panel sent them.
  // Prompt, model, session changes and undo are serialised: two turns must not
  // overlap, and undo must not restore a file while a write is in flight.
  // Approvals deliberately do not queue: they arrive while a turn is awaiting
  // the tool that needs them, so waiting behind that turn would hold the
  // answer until the approval timed out. Abort has to reach a running turn.
  const parallel = new Set(["approve", "accept_hunks", "reject_hunks", "abort"]);
  let chain = Promise.resolve();
  input.on("line", (line) => {
    const text = line.trim();
    if (!text) return;
    // Anything that is not a known command is ignored, so a stray line cannot stop the stream.
    const command = decode(text, "fromFrontend");
    const run = commands[command?.type];
    if (!run) {
      emit({ type: "error", message: `Unknown command ${command?.type}` });
      return;
    }
    const failed = (error) => emit(message(error));
    if (parallel.has(command.type)) Promise.resolve().then(() => run(command)).catch(failed);
    else chain = chain.then(() => run(command)).catch(failed);
  });
  input.on("close", () => {
    agent.dispose();
    process.exit(0);
  });
}

main().catch((error) => {
  emit(message(error));
  process.exitCode = 1;
});
