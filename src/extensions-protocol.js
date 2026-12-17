// The framing rules for the extension host, shared by the page and by the
// host process so both sides agree on message boundaries.

const MAX_SIZE = 32 * 1024 * 1024;

/**
 * Reads one message from a text buffer. Returns null while the buffer holds
 * only part of a frame, so the caller can simply wait for more.
 */
export function takeFrame(text) {
  if (typeof text !== "string") return null;
  const end = text.indexOf("\r\n\r\n");
  if (end < 0) {
    if (text.length > 8192) throw new Error("Message header is too long");
    return null;
  }
  const header = text.slice(0, end);
  const match = /content-length:\s*(\d+)/i.exec(header);
  if (!match) return { message: null, rest: text.slice(end + 4) };
  const size = Number(match[1]);
  if (!Number.isFinite(size) || size <= 0 || size > MAX_SIZE)
    throw new Error("Message length is out of range");
  const start = end + 4;
  if (text.length < start + size) return null;
  let message = null;
  try {
    message = JSON.parse(text.slice(start, start + size));
  } catch {
    // A malformed message is dropped, because stopping would strand the stream.
    message = null;
  }
  return { message, rest: text.slice(start + size) };
}

export function frameMessage(message) {
  const body = JSON.stringify(message);
  if (body.length > MAX_SIZE) throw new Error("Message is too large for the extension host");
  return `Content-Length: ${body.length}\r\n\r\n${body}`;
}

const isRequest = (message) =>
  !!message && typeof message === "object" && message.id !== undefined && typeof message.method === "string";

const isReply = (message) =>
  !!message && typeof message === "object" && message.id !== undefined && !message.method;

/** Splits "onLanguage:python" into a kind and a value. */
export function activationsFor(event) {
  const text = String(event || "");
  const colon = text.indexOf(":");
  return colon < 0
    ? { kind: text, value: "" }
    : { kind: text.slice(0, colon), value: text.slice(colon + 1) };
}

/** "*" and onStartupFinished fire on any event, as VS Code does for "*". */
export function shouldActivate(activationEvents, event) {
  const list = Array.isArray(activationEvents) ? activationEvents : [];
  if (!list.length) return false;
  const { kind, value } = activationsFor(event);
  for (const entry of list) {
    if (entry === "*" || entry === event) return true;
    if (entry === "onStartupFinished" && kind === "*") return true;
    if (entry.startsWith("onLanguage:") && kind === "onLanguage" && entry.slice(11) === value) return true;
    if (entry.startsWith("onCommand:") && kind === "onCommand" && entry.slice(10) === value) return true;
  }
  return false;
}

/** Selector matching for an open document; patterns count as a match. */
export function selectorMatches(selector, languageId) {
  const list = Array.isArray(selector) ? selector : [selector];
  return list.some((entry) => {
    if (typeof entry === "string") return entry === "*" || entry === languageId;
    if (!entry || typeof entry !== "object") return false;
    if (entry.language && entry.language !== languageId) return false;
    return !entry.language || entry.language === languageId;
  });
}

export { isRequest, isReply, MAX_SIZE };
