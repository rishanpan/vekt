// Readable, syntax-highlighted bodies for Codemonkey's tool boxes.
// A READ shows the file it returned, an EDIT or WRITE shows the change as a
// diff instead of the raw JSON arguments the model sent.
import { highlightHtml, highlightLines, languageForPath } from "./code-highlight.js";

const escapeHtml = (text) =>
  String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const MAX_LINES = 80;

/** Arguments may arrive as an object or as the JSON text the model wrote. */
export function toolArgs(args) {
  if (args && typeof args === "object") return args;
  if (typeof args === "string") {
    const text = args.trim();
    if (text.startsWith("{")) {
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === "object") return parsed;
      } catch {}
    }
  }
  return null;
}

const splitLines = (text) => {
  const lines = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines;
};

function codeBlock(text, language, className = "") {
  const lines = splitLines(text);
  const shown = lines.slice(0, MAX_LINES);
  const html = highlightLines(shown.join("\n"), language).join("\n");
  const more = lines.length > shown.length ? `\n<span class="agent-tool-more">… ${lines.length - shown.length} more lines</span>` : "";
  return `<pre class="agent-tool-code${className ? " " + className : ""}"><code>${html}${more}</code></pre>`;
}

function diffBlock(rows, language) {
  const shown = rows.slice(0, MAX_LINES * 2);
  const body = shown
    .map((row) => {
      const kind = row.kind === "add" ? "added" : row.kind === "del" ? "removed" : row.kind;
      const sign = row.kind === "add" ? "+" : row.kind === "del" ? "-" : row.kind === "hunk" ? "" : " ";
      const text = row.kind === "hunk" ? escapeHtml(row.text) : highlightHtml(row.text, language);
      return `<span class="agent-diff-line ${kind}"><span class="agent-diff-sign">${sign}</span><span class="agent-diff-text">${text}</span></span>`;
    })
    .join("");
  const more = rows.length > shown.length ? `<span class="agent-tool-more">… ${rows.length - shown.length} more lines</span>` : "";
  return `<pre class="agent-tool-code agent-tool-diff"><code>${body}${more}</code></pre>`;
}

/** Line diff of one replacement: common head and tail stay context. */
export function replacementRows(oldText, newText) {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const rows = [];
  for (const line of a.slice(Math.max(0, head - 1), head)) rows.push({ kind: "context", text: line });
  for (const line of a.slice(head, a.length - tail)) rows.push({ kind: "del", text: line });
  for (const line of b.slice(head, b.length - tail)) rows.push({ kind: "add", text: line });
  for (const line of a.slice(a.length - tail, a.length - tail + 1)) rows.push({ kind: "context", text: line });
  return rows;
}

function editList(value) {
  let edits = value;
  if (typeof edits === "string") {
    try { edits = JSON.parse(edits); } catch { return null; }
  }
  if (!Array.isArray(edits)) return null;
  const list = edits.filter((e) => e && typeof e === "object" && (typeof e.oldText === "string" || typeof e.newText === "string" || typeof e.old_text === "string" || typeof e.new_text === "string"));
  return list.length ? list.map((e) => ({ oldText: String(e.oldText ?? e.old_text ?? ""), newText: String(e.newText ?? e.new_text ?? "") })) : null;
}

const pathLine = (path) => (path ? `<span class="agent-tool-path" title="${escapeHtml(path)}">${escapeHtml(path)}</span>` : "");

/**
 * HTML for the body of a tool box, or null when the plain preview should stay.
 * `message` is a transcript tool message: { tool, title, args, output }.
 */
export function toolBodyHtml(message) {
  const name = String(message.tool || message.title || "").toLowerCase();
  const args = toolArgs(message.args);
  if (!args) return null;
  const path = typeof args.path === "string" ? args.path : typeof args.file_path === "string" ? args.file_path : "";
  const language = languageForPath(path);

  if (name === "read" || name === "read_file") {
    const output = typeof message.output === "string" ? message.output : "";
    const range = args.offset || args.limit ? ` <span class="agent-tool-range">lines ${escapeHtml(args.offset ?? 1)}${args.limit ? `–${escapeHtml(Number(args.offset ?? 1) + Number(args.limit) - 1)}` : ""}</span>` : "";
    const head = path ? `<div class="agent-tool-file">${pathLine(path)}${range}</div>` : "";
    if (!output) return head || null;
    return head + codeBlock(output, language);
  }

  if (name === "edit" || name === "edit_file" || name === "str_replace" || name === "multiedit") {
    const edits = editList(args.edits) || (typeof args.oldText === "string" || typeof args.newText === "string" || typeof args.old_string === "string"
      ? [{ oldText: String(args.oldText ?? args.old_string ?? ""), newText: String(args.newText ?? args.new_string ?? "") }]
      : null);
    if (!edits) return null;
    const rows = [];
    edits.forEach((edit, index) => {
      if (index) rows.push({ kind: "hunk", text: "…" });
      rows.push(...replacementRows(edit.oldText, edit.newText));
    });
    return `<div class="agent-tool-file">${pathLine(path)}</div>` + diffBlock(rows, language);
  }

  if (name === "write" || name === "write_file" || name === "create") {
    const content = typeof args.content === "string" ? args.content : typeof args.contents === "string" ? args.contents : null;
    if (content == null) return null;
    const rows = splitLines(content).map((text) => ({ kind: "add", text }));
    return `<div class="agent-tool-file">${pathLine(path)}</div>` + diffBlock(rows, language);
  }

  if ((name === "bash" || name === "shell" || name === "run") && typeof args.command === "string") {
    return codeBlock(args.command, "shell", "agent-tool-command");
  }

  return null;
}

/** Plain one-line-per-key preview for tools without a richer view. */
export function plainPreview(args) {
  if (!args) return "";
  if (typeof args === "string") return args.slice(0, 160);
  if (args.command) return String(args.command).slice(0, 160);
  const text = Object.entries(args)
    .map(([key, value]) => `${key}: ${typeof value === "string" ? value.split("\n")[0] : JSON.stringify(value)}`)
    .join("\n");
  return text.slice(0, 160);
}

/** Highlighted diff between a file's text before and after a change. */
export function fileDiffHtml(path, before, after) {
  const language = languageForPath(path || "");
  const rows = replacementRows(String(before ?? ""), String(after ?? ""));
  const head = path ? '<div class="agent-tool-file">' + pathLine(path) + "</div>" : "";
  return head + diffBlock(rows, language);
}
