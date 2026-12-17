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
    chain = chain.then(() => run(command)).catch((error) => emit(message(error)));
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
