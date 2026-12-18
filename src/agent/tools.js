import {
  createBashToolDefinition, createEditToolDefinition, createFindToolDefinition,
  createGrepToolDefinition, createLsToolDefinition, createReadToolDefinition,
  createWriteToolDefinition, withFileMutationQueue, createLocalBashOperations,
} from "@mariozechner/pi-coding-agent";
import { readFile, mkdir, writeFile, lstat } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { Type } from "@mariozechner/pi-ai";
import { changeSet } from "./hunks.js";
import { confinedPath, localCommand, localPath, needsCommandApproval } from "./policy.js";

const packageEntry = fileURLToPath(import.meta.resolve("@mariozechner/pi-coding-agent"));
const editDiff = await import(pathToFileURL(join(dirname(packageEntry), "core/tools/edit-diff.js")).href);
const { applyEditsToNormalizedContent, detectLineEnding, normalizeToLF, restoreLineEndings } = editDiff;
const result = (text) => ({ content: [{ type: "text", text }] });
const maxFileBytes = 256 * 1024;

export async function readOptional(path) {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size > maxFileBytes) throw new Error("File is not a small regular text file.");
    const buffer = await readFile(path);
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer);
    if (text.includes("\0")) throw new Error("Binary files cannot be edited.");
    return text;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export function previewEdit(before, edits, path) {
  const ending = detectLineEnding(before);
  const applied = applyEditsToNormalizedContent(normalizeToLF(before), edits, path);
  return restoreLineEndings(applied.newContent, ending);
}

export function reviewableFileTools(root, review, { check = () => {}, record = () => {} } = {}) {
  root = localPath(root);
  return [createWriteToolDefinition(root), createEditToolDefinition(root)].map((definition) => ({
    ...definition,
    executionMode: "sequential",
    async execute(toolCallId, params, signal) {
      check(signal);
      const path = await confinedPath(root, params.path, { edit: true });
      const before = await readOptional(path);
      if (definition.name === "edit" && before === null) throw new Error("Read or create the file first.");
      const after = definition.name === "write" ? String(params.content ?? "") : previewEdit(before, params.edits, path);
      if (Buffer.byteLength(after) > maxFileBytes) throw new Error("File exceeds the review size limit.");
      if (before === after) return result("No changes made to " + relative(root, path));
      const changes = changeSet(before ?? "", after);
      const selected = await review({ toolCallId, path, before, after, tool: definition.name, hunks: changes.hunks });
      if (!selected?.length) return result("The change was declined. Do not retry it without new instructions.");
      const approved = changes.apply(selected);
      check(signal);
      await withFileMutationQueue(path, async () => {
        check(signal);
        await confinedPath(root, path, { edit: true });
        if (await readOptional(path) !== before) throw new Error("File changed during review; read it again.");
        await mkdir(dirname(path), { recursive: true });
        await confinedPath(root, path, { edit: true });
        check(signal);
        await writeFile(path, approved, "utf8");
        record(path, before, approved);
      });
      return result("Updated " + relative(root, path) + " (" + selected.length + " of " + changes.hunks.length + " hunks).");
    },
  }));
}

export function readOnlyTools(root, { check = () => {}, output } = {}) {
  root = localPath(root);
  const read = createReadToolDefinition(root);
  return [read, createLsToolDefinition(root), createGrepToolDefinition(root), createFindToolDefinition(root)].map((definition) => ({
    ...definition,
    executionMode: "parallel",
    description: definition.description + (definition.name === "read" ? " Use 1-based offset and limit (default 200 lines); for a range A–B pass offset=A and limit=B-A+1." : ""),
    async execute(id, params, signal, onUpdate, ctx) {
      check(signal);
      const path = await confinedPath(root, params.path || ".");
      const args = { ...params, path };
      if (definition.name === "read") {
        args.offset = Math.max(1, Math.floor(Number(args.offset) || 1));
        args.limit = Math.min(200, Math.max(1, Math.floor(Number(args.limit) || 200)));
      }
      const value = await definition.execute(id, args, signal, onUpdate, ctx);
      return output ? output.limit(value, id) : value;
    },
  }));
}

export function outputTool(output, check) {
  return {
    name: "read_output", label: "Read output",
    description: "Read another page of previously retained tool output using its id and 1-based offset.",
    parameters: Type.Object({ id: Type.String(), offset: Type.Optional(Type.Number()), limit: Type.Optional(Type.Number()), column: Type.Optional(Type.Number()) }),
    async execute(id, args, signal) {
      check(signal);
      return output.read(args.id, args.offset, args.limit, args.column);
    },
  };
}

function sandboxArguments(root, command) {
  const system = ["/usr", "/bin", "/lib", "/lib64", "/etc/ld.so.cache"].filter(existsSync);
  return [
    "--unshare-all", "--die-with-parent", "--new-session", "--clearenv",
    "--setenv", "PATH", "/usr/local/bin:/usr/bin:/bin", "--setenv", "HOME", "/tmp",
    "--setenv", "CI", "1", "--setenv", "GIT_OPTIONAL_LOCKS", "0", "--setenv", "GIT_CONFIG_NOSYSTEM", "1",
    ...system.flatMap((path) => ["--ro-bind", path, path]),
    "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
    "--ro-bind", root, "/workspace", "--chdir", "/workspace", "--", ...command.split(" "),
  ];
}

const bwrap = "/usr/bin/bwrap";
export function sandboxAvailable(root) {
  if (process.platform !== "linux" || !existsSync(bwrap)) return false;
  return spawnSync(bwrap, sandboxArguments(root, "true"), { timeout: 2000, stdio: "ignore" }).status === 0;
}

async function sandboxRun(root, command, signal, timeout, update) {
  return new Promise((resolve, reject) => {
    const child = spawn(bwrap, sandboxArguments(root, command), { stdio: ["ignore", "pipe", "pipe"] });
    let text = "";
    let dropped = false;
    const collect = (chunk) => {
      if (text.length < 2_000_000) text += chunk.toString().slice(0, 2_000_000 - text.length);
      else dropped = true;
      update?.(text.slice(-10000));
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const abort = () => child.kill("SIGKILL");
    const timer = setTimeout(abort, timeout * 1000);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    child.once("error", reject);
    child.once("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      resolve(result(text + (dropped ? "\n[Output retention limit reached]" : "") + "\nExit: " + (code ?? "stopped")));
    });
  });
}

export function shellTool(root, { approvals, emit, mode, check, output, sandbox = false, remainingMs }) {
  root = localPath(root);
  const definition = createBashToolDefinition(root, { spawnHook: (context) => {
    const env = { ...context.env };
    delete env.OPENROUTER_API_KEY;
    return { ...context, env };
  } });
  return {
    ...definition,
    executionMode: "sequential",
    async execute(id, params, signal, onUpdate, ctx) {
      check(signal);
      const command = localCommand(String(params.command || "").trim());
      if (!command || command.length > 16000) throw new Error("Command is empty or too long for review.");
      const persistent = mode() === "persistent";
      const timeout = Math.min(120, Math.max(1, Number(params.timeout) || 120),
        persistent ? Math.max(1, Math.ceil(remainingMs() / 1000)) : 120);
      // Even git can invoke project-configured helpers, so use the sandbox
      // for all automatic commands except the literal pwd.
      const automatic = persistent && (command === "pwd" || sandbox && !needsCommandApproval(command, mode(), true));
      if (!automatic) {
        const decision = approvals.ask(id);
        emit({ type: "awaiting_approval", toolCallId: id, kind: "command", command });
        if (await decision !== "allow") return result("The user declined to run that command.");
      }
      check(signal);
      const update = (text) => emit({ type: "tool_update", toolCallId: id, text });
      if (automatic && command === "pwd") return output.limit(result(root), id);
      if (automatic) {
        const value = await sandboxRun(root, command, signal, timeout, update);
        const limited = output.limit(value, id);
        if (!value.content[0].text.endsWith("Exit: 0")) throw new Error(limited.content[0].text);
        return limited;
      }
      const env = { ...process.env };
      delete env.OPENROUTER_API_KEY;
      let text = "";
      let truncated = false;
      const onData = (chunk) => {
        const value = chunk.toString();
        const capacity = Math.max(0, 2_000_000 - text.length);
        text += value.slice(0, capacity);
        truncated ||= value.length > capacity;
        update(localCommand(text.slice(-10000)));
      };
      let exitCode;
      try {
        ({ exitCode } = await createLocalBashOperations().exec(command, root,
          { onData, signal, timeout, env }));
      } catch (error) {
        const limited = output.limit(result(localCommand(text + "\n" + String(error.message))), id);
        throw new Error(limited.content[0].text);
      }
      const value = output.limit(result(localCommand(text) + (truncated ? "\n[Output retention limit reached]" : "") + "\nExit: " + (exitCode ?? "stopped")), id);
      if (exitCode !== 0) throw new Error(value.content[0].text);
      return value;
    },
  };
}

export { reviewableFileTools as fileTools };
