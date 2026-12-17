// Wire format for the extension host, kept free of Node APIs so the framing
// and routing can be tested without starting a process.
//
// A message is a JSON object. Requests carry an id, replies carry the same id
// with a result or an error, and notifications carry neither.

const MAX_SIZE = 32 * 1024 * 1024;

function frame(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  if (body.length > MAX_SIZE) throw new Error("Message is too large for the extension host");
  return Buffer.concat([
    Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "utf8"),
    body,
  ]).toString("utf8");
}

/** Splits a buffer into headers and a remainder; returns null until complete. */
function readFrame(buffer) {
  if (typeof buffer === "string") buffer = Buffer.from(buffer, "utf8");
  const headerEnd = buffer.indexOf("\r\n\r\n");
  if (headerEnd < 0) {
    if (buffer.length > 8192) throw new Error("Message header is too long");
    return null;
  }
  const header = buffer.subarray(0, headerEnd).toString("latin1");
  const match = /content-length:\s*(\d+)/i.exec(header);
  if (!match) throw new Error("Message has no Content-Length");
  const size = Number(match[1]);
  if (!Number.isFinite(size) || size <= 0 || size > MAX_SIZE)
    throw new Error("Message length is out of range");
  const start = headerEnd + 4;
  if (buffer.length < start + size) return null;
  const body = buffer.subarray(start, start + size);
  return { message: JSON.parse(body.toString("utf8")), rest: buffer.subarray(start + size) };
}

let sequence = 0;

function nextId() {
  sequence += 1;
  return `${process.pid}-${sequence}`;
}

function request(method, params) {
  return { jsonrpc: "2.0", id: nextId(), method, params };
}

function reply(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function failure(id, message) {
  return { jsonrpc: "2.0", id, error: { code: -32000, message: String(message) } };
}

function notify(method, params) {
  return { jsonrpc: "2.0", method, params };
}

/** True for a message the other side must answer. */
const isRequest = (message) =>
  !!message && typeof message === "object" && message.id !== undefined && typeof message.method === "string";

/** True for a message that answers one of ours. */
const isReply = (message) =>
  !!message && typeof message === "object" && message.id !== undefined && !message.method;

/** e.g. "onLanguage:python" activates when a python file opens. */
function activationsFor(event) {
  const [kind, ...rest] = String(event || "").split(":");
  return { kind, value: rest.join(":") };
}

function shouldActivate(activationEvents, event) {
  const { kind, value } = activationsFor(event);
  for (const entry of activationEvents || []) {
    if (entry === "*" || entry === "onStartupFinished") return true;
    if (entry === event) return true;
    if (entry.startsWith("onLanguage:") && kind === "onLanguage") {
      const language = entry.slice("onLanguage:".length);
      if (language === value) return true;
    }
    if (entry.startsWith("workspaceContains:")) {
      // Handled by the page, which knows the files in the folder.
      return false;
    }
  }
  return false;
}

module.exports = {
  frame,
  readFrame,
  request,
  reply,
  failure,
  notify,
  nextId,
  isRequest,
  isReply,
  activationsFor,
  shouldActivate,
  MAX_SIZE,
};
