// File writes and edits never land straight on disk: the wrapper prepares the
// new text, sends the diff to the panel, and only writes after the user
// accepts. Schema and validation still come from the core tools, so the model
// sees the arguments it always did.
import {
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  withFileMutationQueue,
} from "@mariozechner/pi-coding-agent";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { fileDiff } from "./diff.js";

// The edit helpers are not on the package's export map, so they are loaded by
// path from the installed package. They are the same functions the core edit
// tool uses, which is what keeps the preview true to the model's intent.
const appRoot = process.env.CODEMONKEY_APP || "";
const editDiff = await import(
  pathToFileURL(
    join(appRoot, "node_modules/@mariozechner/pi-coding-agent/dist/core/tools/edit-diff.js"),
  ).href
);
const { applyEditsToNormalizedContent, detectLineEnding, normalizeToLF, restoreLineEndings } = editDiff;

async function readOptional(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Computes the edit result without touching the disk. Core matching (exact
 * first, fuzzy fallback, duplicate detection) is reused, so the diff the user
 * accepts is exactly what the model meant to write.
 */
export function previewEdit(before, edits, path) {
  const ending = detectLineEnding(before);
  const applied = applyEditsToNormalizedContent(normalizeToLF(before), edits, path);
  return restoreLineEndings(applied.newContent, ending);
}

/**
 * Returns write and edit wrapped with the review step. `review` comes from the
 * sidecar: it records the snapshot, asks the panel, and answers for one file.
 */
export function reviewableFileTools(root, review) {
  const core = [createWriteToolDefinition(root), createEditToolDefinition(root)];
  return core.map((definition) => ({
    name: definition.name,
    label: definition.label,
    description: definition.description,
    parameters: definition.parameters,
    executionMode: "sequential",
    prepareArguments: definition.prepareArguments,
    async execute(toolCallId, params) {
      const path = String(params.path || "");
      const before = await readOptional(path);
      const after =
        definition.name === "write"
          ? String(params.content ?? "")
          : previewEdit(before ?? "", params.edits || [], path);
      if (before === after) {
        return { content: [{ type: "text", text: "No changes made to " + path + "." }] };
      }
      const decision = await review({ toolCallId, path, before, after, tool: definition.name });
      if (decision !== "allow") {
        return {
          content: [
            {
              type: "text",
              text: "The user rejected the change to " + path + ". Do not repeat it; ask what to do instead.",
            },
          ],
        };
      }
      // One writer per file keeps a parallel batch from interleaving writes.
      await withFileMutationQueue(path, async () => {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, after, "utf8");
      });
      const diff = fileDiff({ path, relativePath: path, before, after });
      return {
        content: [
          {
            type: "text",
            text:
              "Updated " + path + " (" + diff.additions + " added, " + diff.deletions + " removed).",
          },
        ],
        details:
          definition.name === "edit"
            ? { diff: diff.patch, firstChangedLine: diff.hunks[0]?.newStart }
            : { lines: diff.additions + diff.deletions },
      };
    },
  }));
}

/** Read, ls, grep and find: they cannot change the workspace, so no review. */
export function readOnlyTools(root) {
  const core = [
    createReadToolDefinition(root),
    createLsToolDefinition(root),
    createGrepToolDefinition(root),
    createFindToolDefinition(root),
  ];
  return core.map((definition) => ({
    name: definition.name,
    label: definition.label,
    description: definition.description,
    parameters: definition.parameters,
    prepareArguments: definition.prepareArguments,
    executionMode: "parallel",
    execute(toolCallId, params) {
      return definition.execute(toolCallId, params, undefined, undefined, undefined);
    },
  }));
}

/**
 * bash is the one tool that can do anything, so it waits for the panel every
 * time, streams its output as it runs, and is killed after its own timeout.
 */
export function shellTool(root, { approvals, emit }) {
  const definition = createBashToolDefinition(root);
  return {
    name: definition.name,
    label: definition.label,
    description: definition.description,
    parameters: definition.parameters,
    prepareArguments: definition.prepareArguments,
    executionMode: "sequential",
    async execute(toolCallId, params, signal) {
      const command = String(params.command || "");
      emit({ type: "awaiting_approval", toolCallId, kind: "command", command });
      const decision = await approvals.ask(toolCallId);
      if (decision !== "allow")
        return { content: [{ type: "text", text: "The user declined to run that command." }] };
      const result = await definition.execute(toolCallId, params, signal, (update) =>
        emit({ type: "tool_update", toolCallId, text: String(update?.partialResult ?? update ?? "") }),
        undefined,
      );
      return result;
    },
  };
}

export { reviewableFileTools as fileTools };
