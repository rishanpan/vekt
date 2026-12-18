import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

export const PERSISTENT_LIMITS = Object.freeze({ requests: 24, actions: 48, timeMs: 5 * 60 * 1000 });
export const ALLOWED_MODES = ["approval", "persistent"];

export function createBudget(limits = PERSISTENT_LIMITS, now = Date.now) {
  const deadline = now() + limits.timeMs;
  let requests = 0;
  let actions = 0;
  function check() {
    if (now() >= deadline) throw new Error("Persistent time limit reached.");
  }
  return {
    check,
    request() { check(); if (++requests > limits.requests) throw new Error("Persistent model request limit reached."); },
    action() { check(); if (++actions > limits.actions) throw new Error("Persistent action limit reached."); },
    remainingMs: () => Math.max(0, deadline - now()),
  };
}

// Device namespaces have no equivalent shell spelling. Restrict conversion
// to absolute drive paths and UNC shares, including paths in quoted commands.
export function stripVerbatimPrefix(value) {
  return String(value)
    .replace(/^\\\\\?\\UNC\\/i, "\\\\")
    .replace(/^\\\\\?\\(?=[a-z]:\\)/i, "");
}

export function shellPaths(value) {
  return String(value).replace(/\\\\\?\\(UNC\\|(?=[a-z]:\\))/gi, (_, unc) => unc ? "\\\\" : "");
}

export const localPath = (value) => process.platform === "win32" ? stripVerbatimPrefix(value) : value;
export const localCommand = (value) => process.platform === "win32" ? shellPaths(value) : value;

const restricted = /^(?:\.git|\.ssh|\.gnupg|node_modules|\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx))$/i;

export async function confinedPath(root, requested, { edit = false } = {}) {
  const base = localPath(await realpath(localPath(root)));
  const path = resolve(base, localPath(String(requested || ".")));
  const rel = relative(base, path);
  if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel) || edit && !rel)
    throw new Error("Path must stay inside the workspace.");
  let cursor = base;
  for (const component of rel.split(sep).filter(Boolean)) {
    if (restricted.test(component)) throw new Error("Protected workspace path: " + component);
    cursor = resolve(cursor, component);
    try {
      const stat = await lstat(cursor);
      if (stat.isSymbolicLink() || stat.isFile() && stat.nlink > 1)
        throw new Error("Links are not allowed in workspace tool paths.");
      if (cursor === path && edit && !stat.isFile()) throw new Error("Only regular files can be edited.");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return path;
}

// This is an allowlist, not a blacklist of shell syntax. Arbitrary project
// code (including tests) needs consent or a real process sandbox.
export function classifyCommand(command) {
  const text = String(command).trim();
  if (/^(?:git (?:status(?: --short)?|diff(?: --stat)?|log -[1-9][0-9]?)|pwd)$/.test(text))
    return "read-only";
  if (/^(?:npm (?:test|run (?:test|lint|check|typecheck|build))|node --test|cargo (?:test|check)|pytest|python -m pytest)$/.test(text))
    return "test";
  return "approval";
}

export function needsCommandApproval(command, mode, canSandbox = false) {
  if (mode !== "persistent") return true;
  const kind = classifyCommand(command);
  return String(command).trim() !== "pwd" && !(canSandbox && (kind === "read-only" || kind === "test"));
}
