import { unlink, writeFile } from "node:fs/promises";
import { confinedPath } from "./policy.js";

export function createJournal(root, readOptional) {
  const changes = new Map();
  function record(path, before, after) {
    const previous = changes.get(path);
    changes.set(path, { path, before: previous ? previous.before : before, after });
  }
  async function restore() {
    const restored = [];
    for (const change of [...changes.values()].reverse()) {
      await confinedPath(root, change.path, { edit: true });
      if (await readOptional(change.path) !== change.after)
        throw new Error("Cannot undo: file was changed after Codemonkey edited it: " + change.path);
    }
    for (const change of [...changes.values()].reverse()) {
      await confinedPath(root, change.path, { edit: true });
      if (change.before === null) await unlink(change.path);
      else await writeFile(change.path, change.before, "utf8");
      changes.delete(change.path);
      restored.push(change);
    }
    return restored;
  }
  return { record, restore, clear: () => changes.clear() };
}
