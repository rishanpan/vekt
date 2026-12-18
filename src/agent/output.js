export const OUTPUT_LINES = 200;
export const OUTPUT_CHARS = 10000;

export function pageText(text, offset = 1, limit = OUTPUT_LINES, column = 1) {
  const lines = String(text).split("\n");
  const start = Math.min(lines.length, Math.max(0, Math.floor(Number(offset) || 1) - 1));
  const size = Math.min(OUTPUT_LINES, Math.max(1, Math.floor(Number(limit) || OUTPUT_LINES)));
  let end = start;
  let cursor = Math.max(0, Math.floor(Number(column) || 1) - 1);
  let body = "";
  while (end < lines.length && end - start < size) {
    const prefix = end === start ? "" : "\n";
    const line = lines[end].slice(cursor);
    const capacity = OUTPUT_CHARS - body.length - prefix.length;
    if (line.length > capacity) {
      if (end === start && capacity > 0) {
        body += prefix + line.slice(0, capacity);
        cursor += capacity;
      }
      break;
    }
    body += prefix + line;
    cursor = 0;
    end += 1;
  }
  return { body, next: end < lines.length ? end + 1 : null, column: cursor + 1, total: lines.length };
}

export function createOutputStore() {
  const entries = new Map();
  function response(id, offset, limit, column) {
    if (!entries.has(id)) throw new Error("Output has expired.");
    const page = pageText(entries.get(id), offset, limit, column);
    const more = page.next ? "\n[Output truncated; read_output id=" + id + " offset=" + page.next +
      (page.column > 1 ? " column=" + page.column : "") + "]" : "";
    return { content: [{ type: "text", text: page.body + more }] };
  }
  function limit(result, id) {
    const text = (result?.content || []).filter((part) => part.type === "text").map((part) => part.text).join("\n");
    entries.set(id, text.length > 2_000_000 ? text.slice(0, 2_000_000) + "\n[Output retention limit reached]" : text);
    if (entries.size > 32) entries.delete(entries.keys().next().value);
    return response(id, 1, OUTPUT_LINES, 1);
  }
  return { limit, read: response };
}
