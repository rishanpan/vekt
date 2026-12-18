// Codex-style timeline rows for Codemonkey's working steps.
// Each tool call, thinking block and proposed change becomes one compact,
// single-line step on a vertical rail; the details open when the row is clicked.
import { toolArgs, replacementRows } from "./agent-tool-view.js";

const splitLines = (text) => {
  const lines = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines;
};

export const baseName = (path) => String(path || "").split(/[\\/]/).filter(Boolean).at(-1) || String(path || "");

const oneLine = (text, max = 72) => {
  const line = String(text ?? "").replace(/\s+/g, " ").trim();
  return line.length > max ? line.slice(0, max - 1).trimEnd() + "…" : line;
};

/** Which kind of step a tool call is, from its tool name. */
export function toolKind(message) {
  const name = String(message?.tool || message?.title || "").toLowerCase();
  if (/^read/.test(name)) return "read";
  if (/^(grep|find|glob|search|ls|list)/.test(name)) return "search";
  if (/^(bash|shell|run|exec|command|terminal)/.test(name)) return "command";
  if (/^(edit|write|create|str_replace|multiedit|apply_patch|patch)/.test(name)) return "edit";
  return "other";
}

function editList(args) {
  let edits = args?.edits;
  if (typeof edits === "string") {
    try { edits = JSON.parse(edits); } catch { edits = null; }
  }
  if (Array.isArray(edits)) {
    return edits
      .filter((e) => e && typeof e === "object")
      .map((e) => ({ oldText: String(e.oldText ?? e.old_text ?? ""), newText: String(e.newText ?? e.new_text ?? "") }));
  }
  if (args && (typeof args.oldText === "string" || typeof args.newText === "string" || typeof args.old_string === "string" || typeof args.new_string === "string")) {
    return [{ oldText: String(args.oldText ?? args.old_string ?? ""), newText: String(args.newText ?? args.new_string ?? "") }];
  }
  return null;
}

/** Added and removed line counts between two texts. */
export function countChanges(before, after) {
  let added = 0;
  let removed = 0;
  for (const row of replacementRows(String(before ?? ""), String(after ?? ""))) {
    if (row.kind === "add") added += 1;
    else if (row.kind === "del") removed += 1;
  }
  return { added, removed };
}

/** Line counts for an edit or write, preferring the reviewed before/after text. */
export function editStats(message, review) {
  const files = review?.files || [];
  if (files.length && files.some((f) => typeof f.before === "string" || typeof f.after === "string")) {
    return files.reduce(
      (sum, f) => {
        const c = countChanges(f.before, f.after);
        return { added: sum.added + c.added, removed: sum.removed + c.removed };
      },
      { added: 0, removed: 0 },
    );
  }
  const args = toolArgs(message?.args);
  if (!args) return null;
  const name = String(message?.tool || "").toLowerCase();
  if (/^(write|create)/.test(name)) {
    const content = typeof args.content === "string" ? args.content : typeof args.contents === "string" ? args.contents : null;
    return content == null ? null : { added: splitLines(content).length, removed: 0 };
  }
  const edits = editList(args);
  if (!edits) return null;
  return edits.reduce(
    (sum, e) => {
      const c = countChanges(e.oldText, e.newText);
      return { added: sum.added + c.added, removed: sum.removed + c.removed };
    },
    { added: 0, removed: 0 },
  );
}

function argPath(args) {
  if (!args) return "";
  for (const key of ["path", "file_path", "filePath", "file"]) if (typeof args[key] === "string") return args[key];
  return "";
}

/**
 * Describes one timeline step.
 * Returns { kind, verb, target, detail, added, removed, expandable }.
 */
export function describeStep(message, review = null) {
  if (message.role === "thinking") {
    const text = String(message.text || "").trim();
    const lines = text.split("\n").map((l) => l.replace(/^[#*\s>]+|[*]+$/g, "").trim()).filter(Boolean);
    return {
      kind: "thinking",
      verb: "",
      target: oneLine(lines[0] || "Thinking", 90),
      detail: "",
      expandable: lines.length > 1 || (lines[0] || "").length > 90,
    };
  }
  if (message.role === "diff") {
    const files = message.files || [];
    const stats = editStats(null, message) || { added: 0, removed: 0 };
    const target = files.length === 1 ? baseName(files[0].path) : files.length + " files";
    return { kind: "edit", verb: "Edited", target, detail: "", ...stats, expandable: true, paths: files.map((f) => f.path) };
  }
  const kind = toolKind(message);
  const args = toolArgs(message.args);
  const path = argPath(args);
  if (kind === "read") {
    return { kind, verb: "Read", target: baseName(path) || "file", detail: path, expandable: true };
  }
  if (kind === "search") {
    const name = String(message.tool || "").toLowerCase();
    const query = args?.pattern ?? args?.query ?? args?.glob ?? "";
    if (/^(ls|list)/.test(name) && !query) {
      return { kind, verb: "Listed", target: path || ".", detail: path, expandable: true };
    }
    const verb = /^find|glob/.test(name) ? "Searched for files" : "Searched for";
    return { kind, verb, target: oneLine(query || path || "…"), detail: path, expandable: true };
  }
  if (kind === "command") {
    const command = typeof args?.command === "string" ? args.command : typeof message.args === "string" ? message.args : "";
    return { kind, verb: "Ran", target: oneLine(command || "command", 64), detail: command, expandable: true };
  }
  if (kind === "edit") {
    const name = String(message.tool || "").toLowerCase();
    const stats = editStats(message, review);
    const paths = review?.files?.map((f) => f.path) || (path ? [path] : []);
    return {
      kind,
      verb: /^(write|create)/.test(name) && !review ? "Wrote" : "Edited",
      target: paths.length > 1 ? paths.length + " files" : baseName(paths[0] || path) || "file",
      detail: paths.join(", ") || path,
      added: stats?.added,
      removed: stats?.removed,
      expandable: true,
      paths,
    };
  }
  const preview = args ? oneLine(args.path || args.command || args.id || "", 60) : "";
  return { kind: "other", verb: String(message.title || message.tool || "Tool"), target: preview, detail: "", expandable: true };
}

/**
 * Files changed across the transcript, one entry per path with the first
 * "before" and the latest "after", plus totals for the bottom bar.
 */
export function changedFiles(messages) {
  const byPath = new Map();
  for (const message of messages || []) {
    if (message.role !== "diff") continue;
    for (const file of message.files || []) {
      if (!file?.path) continue;
      const first = byPath.get(file.path);
      byPath.set(file.path, {
        path: file.path,
        before: first ? first.before : file.before,
        after: file.after,
        file,
        toolCallId: message.toolCallId,
        pending: !message.automatic && !message.resolved,
        message,
      });
    }
  }
  const files = [...byPath.values()].map((entry) => ({ ...entry, ...countChanges(entry.before, entry.after) }));
  return {
    files,
    count: files.length,
    added: files.reduce((n, f) => n + f.added, 0),
    removed: files.reduce((n, f) => n + f.removed, 0),
    pending: files.filter((f) => f.pending),
  };
}

const svg = (body) =>
  '<svg class="ico agent-step-svg" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' + body + "</svg>";

export const stepIcons = {
  read: svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>'),
  search: svg('<circle cx="11" cy="11" r="6"/><path d="m20 20-4.3-4.3"/>'),
  command: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/>'),
  edit: svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>'),
  other: svg('<circle cx="12" cy="12" r="3"/>'),
  thinking: '<span class="agent-step-dot" aria-hidden="true"></span>',
};
