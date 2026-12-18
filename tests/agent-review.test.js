import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reviewableFileTools } from "../src/agent/tools.js";

async function workspace() {
  return mkdtemp(join(tmpdir(), "codemonkey-review-"));
}

// The review function stands in for the sidecar: it has to be asked before any
// bytes reach the disk, and its answer has to decide the outcome.
test("write waits for review and applies only when allowed", async () => {
  const root = await workspace();
  const path = join(root, "a.txt");
  const asked = [];
  // The review answers with the hunk ids it accepts, so a whole-file write
  // comes back as every hunk of the change set.
  const tools = reviewableFileTools(root, async (request) => {
    asked.push(request);
    const onDisk = await readFile(path, "utf8").catch(() => null);
    assert.equal(onDisk, null, "the file must not exist while review is pending");
    return request.hunks.map((hunk) => hunk.id);
  });
  const write = tools.find((t) => t.name === "write");
  await write.execute("call-1", { path, content: "hello\n" });

  assert.equal(asked.length, 1);
  assert.equal(asked[0].path, path);
  assert.equal(asked[0].before, null);
  assert.equal(asked[0].after, "hello\n");
  assert.equal(asked[0].tool, "write");
  assert.equal(await readFile(path, "utf8"), "hello\n");
});

test("a rejected write leaves the file untouched", async () => {
  const root = await workspace();
  const path = join(root, "b.txt");
  await writeFile(path, "original\n");
  const tools = reviewableFileTools(root, async () => []);
  const write = tools.find((t) => t.name === "write");
  const result = await write.execute("call-2", { path, content: "replacement\n" });

  assert.equal(await readFile(path, "utf8"), "original\n");
  assert.match(result.content[0].text, /declined/);
});

test("edit shows the previewed text, not the raw edit", async () => {
  const root = await workspace();
  const path = join(root, "c.txt");
  await writeFile(path, "one\ntwo\n");
  let seen = null;
  const tools = reviewableFileTools(root, async (request) => {
    seen = request;
    return request.hunks.map((hunk) => hunk.id);
  });
  const edit = tools.find((t) => t.name === "edit");
  await edit.execute("call-3", {
    path,
    edits: [{ oldText: "two", newText: "three" }],
  });

  assert.equal(seen.before, "one\ntwo\n");
  assert.equal(seen.after, "one\nthree\n");
  assert.equal(await readFile(path, "utf8"), "one\nthree\n");
});

// Undo keeps the first version it saw for a path, so two edits in one turn
// still return to the state before the turn rather than one step back.
test("the journal remembers the pre-turn text across two edits", async () => {
  const { createJournal } = await import("../src/agent/journal.js");
  const { readFile: read } = await import("node:fs/promises");
  const root = await workspace();
  const path = join(root, "d.txt");
  await writeFile(path, "start\n");
  const journal = createJournal(root, (file) => read(file, "utf8").catch(() => null));
  const tools = reviewableFileTools(
    root,
    async ({ hunks }) => hunks.map((hunk) => hunk.id),
    { record: journal.record },
  );
  const write = tools.find((t) => t.name === "write");
  await write.execute("call-4", { path, content: "middle\n" });
  await write.execute("call-5", { path, content: "end\n" });
  assert.equal(await readFile(path, "utf8"), "end\n");

  await journal.restore();
  assert.equal(await readFile(path, "utf8"), "start\n");
});
