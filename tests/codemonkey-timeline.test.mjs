import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { toolKind, describeStep, countChanges, editStats, changedFiles, stepIcons, baseName } from "../src/agent-timeline.js";
import { fileDiffHtml } from "../src/agent-tool-view.js";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("tool calls are grouped into read, search, command and edit steps", () => {
  assert.equal(toolKind({ tool: "read" }), "read");
  for (const tool of ["grep", "find", "glob", "ls"]) assert.equal(toolKind({ tool }), "search", tool);
  for (const tool of ["bash", "shell"]) assert.equal(toolKind({ tool }), "command", tool);
  for (const tool of ["edit", "write"]) assert.equal(toolKind({ tool }), "edit", tool);
  assert.equal(toolKind({ tool: "read_output" }), "read");
  assert.equal(toolKind({ tool: "mystery" }), "other");
  assert.equal(baseName("src/components/Button.tsx"), "Button.tsx");
});

test("each step gets a compact single-line label and its rail icon", () => {
  assert.deepEqual(
    (({ verb, target }) => ({ verb, target }))(describeStep({ role: "tool", tool: "read", args: { path: "src/Button.tsx" } })),
    { verb: "Read", target: "Button.tsx" },
  );
  const search = describeStep({ role: "tool", tool: "grep", args: { pattern: "hover" } });
  assert.equal(search.verb, "Searched for");
  assert.equal(search.target, "hover");
  const run = describeStep({ role: "tool", tool: "bash", args: { command: "npm test\n# second line" } });
  assert.equal(run.verb, "Ran");
  assert.equal(run.target, "npm test # second line");
  const thinking = describeStep({ role: "thinking", text: "**Reviewing hover state**\nLooking at the CSS." });
  assert.equal(thinking.kind, "thinking");
  assert.equal(thinking.target, "Reviewing hover state");
  assert.equal(thinking.expandable, true);
  assert.equal(describeStep({ role: "thinking", text: "One line" }).expandable, false);
  for (const kind of ["read", "search", "command", "edit"]) assert.match(stepIcons[kind], /<svg/);
  assert.match(stepIcons.thinking, /agent-step-dot/);
});

test("edit rows show Edited <file> with added and removed line counts", () => {
  const message = {
    role: "tool",
    tool: "edit",
    args: { path: "src/Button.tsx", edits: [{ oldText: "a\nb\nc\nd", newText: "a\nB\nc\nd" }] },
  };
  const step = describeStep(message);
  assert.equal(step.verb, "Edited");
  assert.equal(step.target, "Button.tsx");
  assert.equal(step.added, 1);
  assert.equal(step.removed, 1);

  const review = { files: [{ path: "src/Button.tsx", before: "1\n2\n3\n", after: "1\n2\n3\n4\n5\n" }] };
  const reviewed = describeStep(message, review);
  assert.equal(reviewed.added, 2);
  assert.equal(reviewed.removed, 0);

  const write = describeStep({ role: "tool", tool: "write", args: { path: "new.ts", content: "a\nb\nc\n" } });
  assert.equal(write.verb, "Wrote");
  assert.equal(write.added, 3);
  assert.deepEqual(countChanges("x\ny", "x\nz\nw"), { added: 2, removed: 1 });
  assert.equal(editStats({ tool: "edit", args: "not json" }), null);
});

test("an expanded edit shows the change as a highlighted diff", () => {
  const html = fileDiffHtml("src/main.rs", "fn main() {\n    let a = 1;\n}\n", "fn main() {\n    let a = 2;\n}\n");
  assert.match(html, /agent-diff-line removed/);
  assert.match(html, /agent-diff-line added/);
  assert.match(html, /tok-keyword/);
});

test("the bottom bar totals the files changed in the session", () => {
  const messages = [
    { role: "user", text: "go" },
    { role: "diff", toolCallId: "t1", files: [{ path: "a.ts", before: "1\n2\n", after: "1\n2\n3\n" }] },
    { role: "diff", toolCallId: "t2", automatic: true, files: [{ path: "b.ts", before: "x\ny\n", after: "x\n" }, { path: "a.ts", before: "1\n2\n3\n", after: "1\n2\n3\n4\n" }] },
  ];
  const summary = changedFiles(messages);
  assert.equal(summary.count, 2);
  assert.equal(summary.added, 2);
  assert.equal(summary.removed, 1);
  // The latest change to a.ts was applied automatically, so nothing is left to review.
  assert.deepEqual(summary.pending.map((f) => f.path), []);
  assert.deepEqual(changedFiles([messages[1]]).pending.map((f) => f.path), ["a.ts"]);
  assert.equal(changedFiles([{ role: "user", text: "hi" }]).count, 0);
});

test("the panel draws steps on a timeline and keeps approvals and review controls", () => {
  const panel = read("src/agent-panel.js");
  assert.match(panel, /el\("div", "agent-timeline"\)/);
  assert.match(panel, /onRail\(stepRow\(message, reviews\.get\(message\.id\) \|\| null\)\)/);
  assert.match(panel, /root\.append\(head, transcript, changesBar, composer(, dropHint)?\)/);
  assert.match(panel, /client\?\.approve\(message\.approval\.toolCallId, "allow"\)/);
  assert.match(panel, /client\?\.acceptHunks\(review\.toolCallId\)/);
  assert.match(panel, /client\?\.rejectHunks\(review\.toolCallId\)/);
  assert.match(panel, /head\.onclick = \(\) => setOpen\(details\.hidden\)/);
  const css = read("src/agent-panel.css");
  assert.match(css, /\.agent-step::before/);
  assert.match(css, /\.agent-changes \{/);
});
