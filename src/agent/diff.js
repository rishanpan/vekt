import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, relative } from "node:path";

// Unified diffs for the review step. LCS over whole lines is enough for the file
// sizes a person reviews by hand, and it keeps the output readable: three lines
// of context, one header per file, no timestamps to churn the diff.
const contextLines = 3;

function splitLines(text) {
  if (!text) return [];
  return text.replace(/\r\n/g, "\n").split("\n");
}

export function lineDiff(before, after) {
  const a = splitLines(before);
  const b = splitLines(after);
  const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i][j] =
        a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      ops.push({ kind: "same", text: a[i] });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      ops.push({ kind: "del", text: a[i] });
      i += 1;
    } else {
      ops.push({ kind: "add", text: b[j] });
      j += 1;
    }
  }
  while (i < a.length) {
    ops.push({ kind: "del", text: a[i] });
    i += 1;
  }
  while (j < b.length) {
    ops.push({ kind: "add", text: b[j] });
    j += 1;
  }
  return ops;
}

/**
 * Turns the line diff into unified hunks. Hunk indexes count from 0 so the
 * panel can jump to a line without doing arithmetic on header offsets.
 */
export function hunks(ops, radius = contextLines) {
  const keep = new Set();
  ops.forEach((op, index) => {
    if (op.kind === "same") return;
    for (let k = index - radius; k <= index + radius; k += 1) {
      if (k >= 0 && k < ops.length) keep.add(k);
    }
  });
  const out = [];
  let current = null;
  let oldLine = 0;
  let newLine = 0;
  ops.forEach((op, index) => {
    const counted = op.kind !== "add";
    const newCounted = op.kind !== "del";
    if (!keep.has(index)) {
      current = null;
      if (counted) oldLine += 1;
      if (newCounted) newLine += 1;
      return;
    }
    if (!current) {
      current = { oldStart: oldLine, newStart: newLine, oldCount: 0, newCount: 0, lines: [] };
      out.push(current);
    }
    current.lines.push({ kind: op.kind, text: op.text });
    if (counted) {
      oldLine += 1;
      current.oldCount += 1;
    }
    if (newCounted) {
      newLine += 1;
      current.newCount += 1;
    }
  });
  return out.map((hunk, index) => ({ id: index, ...hunk }));
}

/**
 * Header ranges follow the usual convention: a count of one hides the comma and
 * an empty side says zero, which is what reviewers and patch tools expect.
 */
function range(start, count) {
  return count === 1 ? String(start + 1) : `${count === 0 ? start : start + 1},${count}`;
}

/**
 * Builds the reviewable diff for one file. `status` is added, deleted or
 * modified, and deleted files only appear when the model asked for them.
 */
export function fileDiff({ path, relativePath, before, after }) {
  const ops = lineDiff(before || "", after || "");
  const parts = hunks(ops);
  const body = [
    `--- ${before === null ? "/dev/null" : "a/" + relativePath}`,
    `+++ ${after === null ? "/dev/null" : "b/" + relativePath}`,
  ];
  for (const hunk of parts) {
    body.push(`@@ -${range(hunk.oldStart, hunk.oldCount)} +${range(hunk.newStart, hunk.newCount)} @@`);
    for (const line of hunk.lines) {
      body.push((line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ") + line.text);
    }
  }
  const status =
    before === null ? "added" : after === null ? "deleted" : parts.length ? "modified" : "unchanged";
  return {
    path,
    relativePath,
    status,
    additions: ops.filter((op) => op.kind === "add").length,
    deletions: ops.filter((op) => op.kind === "del").length,
    hunks: parts,
    patch: body.join("\n") + "\n",
  };
}

export function displayPath(root, path) {
  return relative(root, path).split("\\").join("/");
}
