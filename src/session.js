// Only session metadata goes in localStorage, never file contents.
export const SESSION_KEY = "vekt.session.v1";
export const isRelative = (p) =>
  typeof p === "string" &&
  p.length > 0 &&
  p.length < 4096 &&
  !/[\\\x00]/.test(p) &&
  !p.split("/").some((s) => !s || s === "." || s === ".." || s.includes(":"));
export function cleanSession(value) {
  if (!value || typeof value.root !== "string" || !value.root || value.root.length > 4096)
    return null;
  const list = (v) => (Array.isArray(v) ? [...new Set(v.filter(isRelative))].slice(0, 200) : []);
  const tabs = list(value.tabs);
  return {
    root: value.root,
    tabs,
    active: tabs.includes(value.active) ? value.active : tabs.at(-1) || "",
    folders: list(value.folders),
    openEditorsExpanded: value.openEditorsExpanded !== false,
    workspaceExpanded: value.workspaceExpanded !== false,
    sidebar: value.sidebar !== false,
    panel: value.panel === true,
    outline: value.outline === true,
    split: tabs.includes(value.split) ? value.split : "",
    sideWidth: Math.min(450, Math.max(170, Number(value.sideWidth) || 246)),
    panelHeight: Math.min(650, Math.max(120, Number(value.panelHeight) || 228)),
  };
}
export function loadSession(storage) {
  try {
    return cleanSession(JSON.parse(storage.getItem(SESSION_KEY) || "null"));
  } catch {
    return null;
  }
}
export function storeSession(storage, value) {
  const data = cleanSession(value);
  if (!data) return false;
  try {
    storage.setItem(SESSION_KEY, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}
export function dropPlan(items, hasWorkspace = false) {
  const folders = items.filter((x) => x.dir),
    files = items.filter((x) => !x.dir);
  if (folders.length)
    return {
      kind: "folder",
      root: folders[0].absolute,
      files: files.filter((x) => x.parent === folders[0].absolute).map((x) => x.name),
      external: files.filter((x) => x.parent !== folders[0].absolute).map((x) => x.absolute),
      skipped: folders.length - 1,
    };
  if (!files.length) return { kind: "none" };
  if (hasWorkspace)
    return {
      kind: "files",
      files: files.filter((x) => typeof x.relative === "string").map((x) => x.relative),
      external: files.filter((x) => typeof x.relative !== "string").map((x) => x.absolute),
      skipped: 0,
    };
  const root = files[0].parent;
  return {
    kind: "switch",
    root,
    files: files.filter((x) => x.parent === root).map((x) => x.name),
    external: files.filter((x) => x.parent !== root).map((x) => x.absolute),
    skipped: 0,
  };
}
