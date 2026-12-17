// The panel and the sidecar share one wire format: one JSON object per line,
// in both directions, so either end can be read with a plain line split.
//
// Frontend to sidecar: prompt, abort, approve, accept_hunks, reject_hunks,
// undo, set_model, new_session.
// Sidecar to frontend: text_delta, thinking_delta, tool_start, tool_update,
// tool_end, diff_proposed, awaiting_approval, turn_end, error.

export const lineBreak = "\n";

// Lines can hold a whole file diff, so the ceiling is generous but finite.
export const maxLineBytes = 8 * 1024 * 1024;

/**
 * UTF-8 length without TextEncoder or Buffer. Both the page and the sidecar
 * load this module, and only one of them has Node's globals.
 */
function byteLength(text) {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0);
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

const fromFrontend = new Set([
  "prompt",
  "abort",
  "approve",
  "accept_hunks",
  "reject_hunks",
  "undo",
  "set_model",
  "new_session",
]);

const fromHost = new Set([
  "session_started",
  "model_set",
  "undo_done",
  "text_delta",
  "thinking_delta",
  "tool_start",
  "tool_update",
  "tool_end",
  "diff_proposed",
  "awaiting_approval",
  "turn_end",
  "error",
]);

/**
 * Wraps a message in the wire format. Undefined fields are dropped so the
 * other side never sees null placeholders it has to guess about.
 */
export function encode(message) {
  return JSON.stringify(message) + lineBreak;
}

/**
 * Parses one line. Returns the message when it is a well formed command of the
 * given direction, otherwise null, so a stray log line cannot kill the stream.
 */
export function decode(line, direction = "fromFrontend") {
  const text = String(line).trim();
  if (!text || byteLength(text) > maxLineBytes) return null;
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const allowed = direction === "fromHost" ? fromHost : fromFrontend;
  if (typeof value.type !== "string" || !allowed.has(value.type)) return null;
  if (value.type === "prompt" && typeof value.text !== "string") return null;
  return value;
}

/**
 * Splits a growing buffer into whole lines and keeps the unfinished tail.
 * Both ends need this and neither can use readline: it also splits on
 * U+2028 and U+2029, which are legal inside JSON strings.
 */
export function drainLines(buffer) {
  const text = String(buffer);
  const lines = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) !== 10) continue;
    const end = index > start && text.charCodeAt(index - 1) === 13 ? index - 1 : index;
    lines.push(text.slice(start, end));
    start = index + 1;
  }
  return { lines, rest: text.slice(start) };
}

export const commandTypes = [...fromFrontend];
export const eventTypes = [...fromHost];