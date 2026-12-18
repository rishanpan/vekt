// Which project root a language server should treat as its workspace, and how
// its settings read. Pure, so the rules are testable without a window.

export const MARKERS = {
  typescript: ["tsconfig.json", "jsconfig.json", "package.json"],
  javascript: ["tsconfig.json", "jsconfig.json", "package.json"],
  rust: ["Cargo.toml", ".git"],
  python: ["pyproject.toml", "setup.py", "requirements.txt", ".git"],
  html: [".git"],
  css: [".git"],
  json: [".git"],
};

/** Directories from the file's folder up to the workspace root, deepest first. */
export function ancestry(dir) {
  const parts = String(dir || "")
    .split("/")
    .filter((p) => p && p !== ".");
  const out = [];
  for (let i = parts.length; i >= 0; i--) out.push(parts.slice(0, i).join("/"));
  return out;
}

/**
 * Nearest ancestor holding one of the language's marker files, as a
 * workspace-relative path. `exists` answers whether a relative path is a file.
 */
export function detectRoot(languageId, fileDir, exists) {
  const markers = MARKERS[languageId];
  if (!markers) return null;
  for (const dir of ancestry(fileDir)) {
    for (const marker of markers) if (exists(dir ? `${dir}/${marker}` : marker)) return dir;
  }
  // `null` is "no marker found". An empty string is a real answer: the marker
  // sits at the workspace root itself, which is what a project with a single
  // Cargo.toml at the top looks like.
  return null;
}

export function settingKey(languageId, name) {
  return `lsp.${languageId}.${name}`;
}

/**
 * Every language server the app can run, so the settings page lists all of
 * them without pulling the bundled program paths into the main bundle.
 */
export const SERVER_LABELS = {
  python: "Pyright",
  typescript: "TypeScript",
  javascript: "TypeScript",
  html: "HTML",
  css: "CSS",
  json: "JSON",
  rust: "rust-analyzer",
};

export const serverIds = Object.keys(SERVER_LABELS);

export const serverLabel = (languageId) => SERVER_LABELS[languageId] || languageId;

const LANGUAGE_NAMES = {
  python: "Python",
  typescript: "TypeScript",
  javascript: "JavaScript",
  html: "HTML",
  css: "CSS",
  json: "JSON",
  rust: "Rust",
  c: "C",
  cpp: "C++",
  go: "Go",
};

export const languageName = (languageId) => LANGUAGE_NAMES[languageId] || languageId;

/** A trimmed server or interpreter override, or an empty string. */
export function overrideFor(settings, languageId) {
  const value = settings?.[settingKey(languageId, "path")];
  return typeof value === "string" ? value.trim() : "";
}

/** Bundled servers default on; PATH servers default on too and simply report missing. */
export function enabledFor(settings, languageId) {
  const value = settings?.[settingKey(languageId, "enabled")];
  return typeof value === "boolean" ? value : true;
}

/** "Pyright: ready · rust-analyzer: idle", skipping languages with nothing to say. */
export function statusText(states) {
  return Object.entries(states)
    .filter(([, state]) => state)
    .map(([label, state]) => `${label}: ${state}`)
    .join(" · ");
}
