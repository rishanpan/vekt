// File snapshots kept in memory for the current change set. The agent may touch
// the same file twice in one turn, so only the first snapshot of a file is kept:
// undo has to return to the state before the turn started, not one step back.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

export function createJournal() {
  // Absolute path -> original text, or null when the file did not exist yet.
  const first = new Map();
  return {
    /**
     * Records the file as it is on disk right now. Called before a tool writes.
     */
    async remember(path) {
      if (first.has(path)) return;
      try {
        first.set(path, await readFile(path, "utf8"));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        first.set(path, null);
      }
    },
    size: () => first.size,
    files: () => [...first.keys()],
    /**
     * Puts every file back and empties the journal. A file that did not exist
     * before the turn is left as an empty file rather than deleted, because it
     * may well be what the user asked for and removing it is not undoable.
     */
    async restore() {
      const restored = [];
      for (const [path, text] of first) {
        try {
          if (text === null) await writeFile(path, "");
          else {
            await mkdir(dirname(path), { recursive: true });
            await writeFile(path, text);
          }
          restored.push({ path, restored: true });
        } catch (error) {
          restored.push({ path, restored: false, reason: String(error.message || error) });
        }
      }
      first.clear();
      return restored;
    },
    clear: () => first.clear(),
  };
}
