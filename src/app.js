import { icon, hydrateIcons } from "./icons.js";
import { themes, applyChrome, themeId } from "./themes.js";
import { demoFiles, demoInvoke } from "./demo.js";
import { loadSession, storeSession, dropPlan } from "./session.js";
import { searchRegistry, downloadContribution, registryUrl } from "./marketplace.js";
import { canManageInstalled, dedupeInstalled, nativeInstallInvoker, readInstalled, renderExtensionDetailPage, renderExtensionsPage, shouldFallBackToThemeContribution } from "./extensions-page.js";
import { editorMenuGroups, actionEnabled, runCommand } from "./editor-actions.js";
import {
  loadContributions,
  saveContributions,
  inspectContribution,
  defineContributionTheme,
  registerSnippets,
  saveIconTheme,
  loadIconTheme,
  deleteIconTheme,
} from "./contributions.js";
import { extensionKind } from "./marketplace.js";
import { createFim } from "./fim-client.js";
import { createAiSettings, createFimSettings, fimLabel } from "./settings-ai.js";
import { serverIds, serverLabel, languageName } from "./lsp-roots.js";
const $ = (s) => document.querySelector(s),
  el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  },
  clear = (e) => e.replaceChildren(),
  base = (p) => p.split("/").pop(),
  parent = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ""),
  ext = (p) => base(p).split(".").pop().toLowerCase();
const native = !!window.__TAURI_INTERNALS__;
const demo = !native;
const invoke = native
  ? async (cmd, args = {}) => (await import("@tauri-apps/api/core")).invoke(cmd, args)
  : demoInvoke;
const defaults = {
  theme: "VEKT Dark",
  icons: "Material",
  fontSize: 13,
  minimap: false,
  wrap: false,
  pythonAnalysis: true,
  pythonInterpreter: "",
  fontLigatures: false,
  tabSize: 4,
  editorTheme: "",
  formatOnSave: false,
  "fim.enabled": false,
  "fim.model": "qwen2.5-coder-1.5b",
  "fim.editor": true,
  "fim.terminal": true,
  "ai.inline.enabled": false,
  "ai.inline.model": "",
  "ai.inline.debounceMs": 350,
  "ai.inline.maxLines": 3,
  "ai.codemonkeyModel": "deepseek/deepseek-v4.1-flash-1017",
  "ai.hostModel": "",
};
let settings = { ...defaults };
try {
  Object.assign(settings, JSON.parse(localStorage.getItem("vekt.settings") || "{}"));
} catch {}
if (!themes[settings.theme]) settings.theme = defaults.theme;
if (
  !["Color", "Minimal", "Material"].includes(settings.icons) &&
  !(typeof settings.icons === "string" && settings.icons.startsWith("ext:"))
)
  settings.icons = defaults.icons;
let root = "",
  view = "Explorer",
  panel = "Terminal",
  opened = new Map(),
  active = "",
  folders = new Set(),
  fileIndex = [],
  editorAPI,
  editor,
  splitEditor,
  splitPath = "",
  diffEditor,
  terminalBridge,
  markers = [],
  treeGeneration = 0,
  openGeneration = 0,
  materialManifest,
  objectUrl,
  viewerCleanup = () => {},
  toastTimer,
  paletteItems = [],
  paletteIndex = 0,
  menuTimer,
  searchGeneration = 0,
  workspaceGeneration = 0,
  selectedTree = "",
  output = [];
let openEditorsExpanded = true,
  workspaceExpanded = true;
let workspaceBusy = false,
  restoring = false,
  editorInit,
  settingsOpen = false,
  dropBusy = false,
  closing = false,
  history = [],
  historyPos = -1,
  sideWidth = 246,
  panelHeight = 228;
let outlineTimer,
  languageClients,
  /* eslint-disable-next-line prefer-const */
  extensionKeys = new Map(),
  extensionBridge,
  agentPanel,
  agentClient,
  agentModels = [],
  extensionCommands = [],
  extensionItems = new Map(),
  attachingClients = null,
  serverStates = {},
  marketQuery = "",
  marketAbort;
let extensionDetailOpen = false,
  extensionDetailItem = null,
  extensionDetailAbort = null,
  extensionList = null;
const pendingSaves = new Map(),
  externalPaths = new Map();
const isExternal = (path) => path.startsWith(":external/");
const nativeOrDemo = demo ? "Preview · Sample workspace" : "Ready";
const settingsSave = () => {
  try {
    localStorage.setItem("vekt.settings", JSON.stringify(settings));
  } catch {}
};
if (settings["fim.enabled"]) settings["ai.inline.enabled"] = false;
const fim = native ? createFim({
  settings, save: settingsSave, invoke,
  listen: async (...args) => (await import("@tauri-apps/api/event")).listen(...args),
}) : null;
let disposeFimSettings;
function notify(msg) {
  const t = $("#toast");
  t.textContent = String(msg);
  t.classList.add("visible");
  $("#status-message").textContent = String(msg);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("visible"), 3800);
}
function fail(e) {
  notify(e?.message || String(e));
}
function log(s) {
  output.push(String(s));
  if (output.length > 100) output.shift();
  if (panel === "Output") renderPanel();
}
function button(name, fn, ic = "", cls = "") {
  let b = el("button", cls);
  if (ic) b.innerHTML = icon(ic);
  if (name) b.append(document.createTextNode(name));
  b.type = "button";
  b.onclick = () => Promise.resolve().then(fn).catch(fail);
  return b;
}
function ib(ic, title, fn) {
  const b = button("", fn, ic);
  b.title = title;
  b.setAttribute("aria-label", title);
  return b;
}
function field(name, opts, value, onChange) {
  let label = el("label", "", name),
    s = el("select");
  for (const opt of opts) {
    let o = el("option", "", opt);
    o.value = opt;
    s.append(o);
  }
  s.value = value;
  s.onchange = () =>
    Promise.resolve()
      .then(() => onChange(s.value))
      .catch(fail);
  label.append(s);
  return label;
}
function setTheme(name, { preserveEditor = false } = {}) {
  settings.theme = name;
  if (!preserveEditor) settings.editorTheme = "";
  applyChrome(name);
  editorAPI?.setTheme(name);
  settingsSave();
  terminalBridge?.setTheme?.();
  $("#theme-status").title = name;
}
function options() {
  editor?.updateOptions({
    fontSize: settings.fontSize,
    lineHeight: settings.fontSize + 6,
    fontLigatures: settings.fontLigatures,
    tabSize: settings.tabSize,
    minimap: { enabled: settings.minimap },
    wordWrap: settings.wrap ? "on" : "off",
  });
  splitEditor?.updateOptions({
    fontSize: settings.fontSize,
    lineHeight: settings.fontSize + 6,
    fontLigatures: settings.fontLigatures,
    tabSize: settings.tabSize,
    minimap: { enabled: settings.minimap },
    wordWrap: settings.wrap ? "on" : "off",
  });
  settingsSave();
}
const iconCodes = {
  ts: ["TS", "type"],
  tsx: ["TS", "type"],
  js: ["JS", "json"],
  jsx: ["JS", "json"],
  py: ["Py", "py"],
  rs: ["Rs", "rs"],
  css: ["#", "css"],
  scss: ["#", "css"],
  html: ["<>", "html"],
  json: ["{}", "json"],
  md: ["M↓", "md"],
  sv: ["SV", "css"],
  v: ["V", "css"],
  rb: ["Rb", "rs"],
  go: ["Go", "type"],
  java: ["J", "rs"],
  sql: ["DB", "db"],
  sqlite: ["DB", "db"],
  db: ["DB", "db"],
  svg: ["◇", "svg"],
  png: ["▧", "svg"],
  pdf: ["PDF", "rs"],
  toml: ["≡", "json"],
  yml: ["Y", "rs"],
  yaml: ["Y", "rs"],
  c: ["C", "type"],
  cpp: ["C+", "type"],
  h: ["H", "type"],
  cs: ["C#", "css"],
  sh: ["$", "db"],
};
async function loadMaterial() {
  if (materialManifest) return;
  try {
    const r = await fetch("./material-icons/manifest.json");
    if (r.ok) materialManifest = await r.json();
  } catch {}
}
function fileIcon(path, dir = false, expanded = false) {
  const span = el("span", "fileicon");
  const iconManifest = activeIconManifest();
  if (iconManifest) {
    let m = iconManifest,
      n = base(path).toLowerCase(),
      id = dir
        ? expanded
          ? m.folderNamesExpanded?.[n] || m.folderExpanded
          : m.folderNames?.[n] || m.folder
        : m.fileNames?.[n] || m.fileExtensions?.[ext(path)] || m.file;
    const entryDef = m.iconDefinitions?.[id];
    const def = typeof entryDef === "string" ? entryDef : entryDef?.iconPath;
    if (def) {
      let img = el("img");
      img.src =
        settings.icons === "Material"
          ? "./material-icons/icons/" + String(def).split("/").pop()
          : def;
      img.alt = "";
      span.append(img);
      return span;
    }
  }
  if (dir || settings.icons === "Minimal") {
    span.classList.add(dir ? "folder" : "plain");
    span.innerHTML = icon(dir ? "folder" : "file");
    return span;
  }
  let [txt, c] = iconCodes[ext(path)] || ["·", "plain"];
  span.textContent = txt;
  span.classList.add(c);
  return span;
}
const views = [
  ["Explorer", "files"],
  ["Search", "search"],
  ["Source Control", "git"],
  ["Run", "play"],
  ["Extensions", "extensions"],
  ["Database", "database"],
  ["Settings", "settings"],
];
function activity() {
  clear($("#activity"));
  let gear = null;
  for (const [v, i] of views) {
    let b = ib(i, v, () => setView(v));
    const on = v === "Settings" ? settingsOpen : !settingsOpen && view === v;
    b.className = on ? "active" : "";
    // The gear is appended last so the foot block ends with it, as in VS Code.
    if (v === "Settings") {
      b.className = "bottom" + (on ? " active" : "");
      gear = b;
      continue;
    }
    $("#activity").append(b);
  }
  // The assistant is a panel, not a side view, so it sits apart from the views.
  const agent = ib("codemonkey", "Codemonkey (Ctrl+Shift+K)", () => toggleAgent().catch(fail));
  agent.className = "agent-toggle";
  $("#activity").append(agent);
  syncCodemonkeyToggles();
  if (gear) $("#activity").append(gear);
}
function showSide() {
  $("#sidebar").hidden = false;
  $("#side-resize").hidden = false;
}
function setView(v) {
  if (v !== "Extensions") marketAbort?.abort();
  if (v === "Settings") {
    hideExtensionDetail();
    showSettings();
    return;
  }
  hideSettings();
  view = v;
  showSide();
  activity();
  renderSide().catch(fail);
  persistSession();
}
function section(name) {
  return el("div", "section-head", name);
}
function explorerSection(name, id, expanded, onToggle) {
  const body = el("div", "section-body");
  body.id = id;
  body.hidden = !expanded;
  const h = el("button", "section-head section-toggle");
  h.type = "button";
  h.setAttribute("aria-controls", id);
  const arrow = el("span", "section-chevron");
  arrow.setAttribute("aria-hidden", "true");
  const label = el("span", "section-label", name);
  h.append(arrow, label);
  const update = () => {
    h.setAttribute("aria-expanded", String(expanded));
    arrow.innerHTML = icon(expanded ? "down" : "chevron");
    body.hidden = !expanded;
  };
  update();
  h.onclick = () => {
    expanded = !expanded;
    update();
    onToggle(expanded);
    persistSession();
  };
  return { header: h, body };
}
// Small themed modal that replaces the native confirm()/prompt() dialogs.
function modalDialog({ title, message = "", ok = "OK", cancel = "Cancel", danger = false, choices = null, value = "" }) {
  return new Promise((resolve) => {
    const d = el("dialog", "vekt-modal");
    const form = el("form");
    form.method = "dialog";
    form.append(el("h2", "", title));
    if (message) form.append(el("p", "", message));
    let fieldEl = null;
    if (choices) {
      fieldEl = el("select");
      for (const c of choices) {
        const o = el("option", "", c);
        o.value = c;
        fieldEl.append(o);
      }
      fieldEl.value = value;
      form.append(fieldEl);
    }
    const actions = el("div", "vekt-modal-actions");
    const cancelBtn = el("button", "", cancel);
    cancelBtn.type = "button";
    cancelBtn.onclick = () => d.close("cancel");
    const okBtn = el("button", danger ? "danger" : "primary", ok);
    okBtn.value = "ok";
    actions.append(cancelBtn, okBtn);
    form.append(actions);
    d.append(form);
    d.addEventListener("close", () => {
      const yes = d.returnValue === "ok";
      d.remove();
      resolve(choices ? (yes ? fieldEl.value : null) : yes);
    });
    d.addEventListener("keydown", (e) => e.stopPropagation());
    document.body.append(d);
    d.showModal();
    (fieldEl || okBtn).focus();
  });
}
const askConfirm = (title, message = "", ok = "OK", danger = false) =>
  modalDialog({ title, message, ok, danger });

// Inline rename / new entry in the explorer tree.
let treeEdit = null; // { mode: "rename" | "new", path, dir, folder }
function inlineInput(initial, depth, dirIcon, onCommit) {
  const row = el("div", "tree-row tree-edit");
  row.style.paddingLeft = 7 + depth * 14 + 16 + "px";
  row.append(fileIcon(initial || (dirIcon ? "folder" : "untitled"), dirIcon, false));
  const input = el("input", "tree-edit-input");
  input.value = initial;
  input.spellcheck = false;
  input.setAttribute("aria-label", "Name");
  let done = false;
  const finish = async (commit) => {
    if (done) return;
    done = true;
    treeEdit = null;
    const name = input.value.trim();
    try {
      if (commit && name) await onCommit(name);
    } catch (e) {
      fail(e);
    }
    await renderSide();
  };
  input.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      finish(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      finish(false);
    }
  };
  input.onblur = () => finish(true);
  input.onclick = (e) => e.stopPropagation();
  row.append(input);
  requestAnimationFrame(() => {
    input.focus();
    const dot = initial.lastIndexOf(".");
    input.setSelectionRange(0, !dirIcon && dot > 0 ? dot : initial.length);
  });
  return row;
}
function checkName(name) {
  if (/[\\/]/.test(name) || [".", ".."].includes(name)) throw Error("Use a single file or folder name");
}

function treeLine(item, depth, openList = false) {
  if (!openList && treeEdit?.mode === "rename" && treeEdit.path === item.path) {
    return inlineInput(item.name, depth, item.dir, async (name) => {
      if (name === item.name) return;
      checkName(name);
      await invoke("file_rename", {
        path: item.path,
        destination: parent(item.path) ? parent(item.path) + "/" + name : name,
      });
      if (selectedTree === item.path)
        selectedTree = parent(item.path) ? parent(item.path) + "/" + name : name;
    });
  }
  let row = button("", async () => {
    selectedTree = item.path;
    if (item.dir) {
      if (folders.has(item.path)) folders.delete(item.path);
      else folders.add(item.path);
      await renderSide();
      persistSession();
    } else await openFile(item.path);
  });
  row.className =
    "tree-row" + (item.path === active || item.path === selectedTree ? " selected" : "");
  row.style.paddingLeft = 7 + depth * 14 + "px";
  let ch = el("span", "chev");
  if (item.dir) ch.innerHTML = icon(folders.has(item.path) ? "down" : "chevron");
  row.append(
    ch,
    fileIcon(item.path, item.dir, folders.has(item.path)),
    el("span", "label", item.name),
  );
  row.title = externalPaths.get(item.path) || item.path;
  row.dataset.path = item.path;
  row.oncontextmenu = (e) => {
    e.preventDefault();
    selectedTree = item.path;
    if (isExternal(item.path)) {
      showMenu(e.clientX, e.clientY, [
        ["Close editor", () => closeTab(item.path)],
        ["Copy full path", () => navigator.clipboard.writeText(externalPaths.get(item.path) || "")],
      ]);
      return;
    }
    showMenu(e.clientX, e.clientY, [
      ["New file", () => newEntry(false, item.dir ? item.path : parent(item.path))],
      ["New folder", () => newEntry(true, item.dir ? item.path : parent(item.path))],
      ["Rename", () => renameEntry(item.path)],
      ["Delete", () => deleteEntry(item.path)],
      ["Copy relative path", () => navigator.clipboard.writeText(item.path)],
      ...(!item.dir ? [["Open diff against HEAD", () => openDiff(item.path)]] : []),
    ]);
  };
  return row;
}
async function tree(path, depth, host, generation) {
  let items = await invoke("workspace_list", { path });
  if (generation !== treeGeneration) return;
  if (treeEdit?.mode === "new" && treeEdit.folder === path) {
    const isDir = Boolean(treeEdit.dir);
    host.append(
      inlineInput("", depth, isDir, async (name) => {
        checkName(name);
        const target = path ? path + "/" + name : name;
        await invoke("file_create", { path: target, dir: isDir });
        if (!isDir) await openFile(target);
      }),
    );
  }
  for (const item of items) {
    host.append(treeLine(item, depth));
    if (item.dir && folders.has(item.path)) await tree(item.path, depth + 1, host, generation);
    if (generation !== treeGeneration) return;
  }
}
async function renderSide() {
  const gen = ++treeGeneration;
  $("#side-title").textContent = view.toUpperCase();
  const c = $("#side-content"),
    tools = $("#side-tools");
  clear(c);
  clear(tools);
  if (view === "Explorer") {
    tools.append(
      ib("plus", "New file", () =>
        newEntry(false, selectedTree && !isExternal(selectedTree) ? parent(selectedTree) : ""),
      ),
      ib("folder", "New folder", () =>
        newEntry(true, selectedTree && !isExternal(selectedTree) ? parent(selectedTree) : ""),
      ),
      ib("refresh", "Refresh", refresh),
      ib("more", "Explorer actions", () =>
        showMenu(230, 76, [
          ["Open Folder", chooseFolder],
          [
            "Collapse folders",
            () => {
              folders.clear();
              renderSide();
            },
          ],
        ]),
      ),
    );
    if (!root) {
      let p = el("div", "side-pad");
      p.append(
        el("p", "", "No folder is open."),
        button("Open Folder", chooseFolder, "folder", "primary"),
        button("Open File…", chooseFiles, "file"),
      );
      c.append(p);
      return;
    }
    const open = explorerSection("OPEN EDITORS", "open-editors-list", openEditorsExpanded, (v) => {
      openEditorsExpanded = v;
    });
    c.append(open.header, open.body);
    for (const [path, f] of opened) {
      let r = treeLine({ path, name: base(path), dir: false }, 0);
      r.dataset.openPath = path;
      if (f.dirty) r.append(el("span", "dirty"));
      open.body.append(r);
    }
    // A workspace opened at the filesystem root has no last path segment, so
    // the header falls back to the root itself instead of throwing.
    const projectName = root.split(/[\\/]/).filter(Boolean).pop() || root;
    const project = explorerSection(
      projectName.toUpperCase(),
      "workspace-tree",
      workspaceExpanded,
      (v) => {
        workspaceExpanded = v;
      },
    );
    c.append(project.header, project.body);
    await tree("", 0, project.body, gen);
    return;
  }
  if (view === "Search") {
    let p = el("div", "side-pad"),
      input = el("input");
    input.placeholder = "Search in files";
    input.setAttribute("aria-label", "Search in files");
    let results = el("div");
    const search = async () => {
      const token = ++searchGeneration;
      clear(results);
      if (!input.value.trim()) return;
      results.append(el("div", "side-pad", "Searching…"));
      try {
        const hits = await invoke("workspace_search", { query: input.value });
        if (token !== searchGeneration || view !== "Search") return;
        clear(results);
        results.append(
          el("div", "side-pad", `${hits.length}${hits.length === 300 ? "+" : ""} matches`),
        );
        for (const hit of hits) {
          let b = button("", () => openFile(hit.path, hit.line), "", "search-hit");
          b.append(
            el("strong", "", `${base(hit.path)}:${hit.line}`),
            el("small", "", hit.text.trim()),
          );
          results.append(b);
        }
      } catch (e) {
        results.textContent = String(e);
      }
    };
    input.onkeydown = (e) => {
      if (e.key === "Enter") search();
    };
    p.append(input, button("Search", search, "search"));
    c.append(p, results);
    setTimeout(() => input.focus(), 30);
    return;
  }
  if (view === "Source Control") {
    let p = el("div", "side-pad");
    p.append(
      button("Refresh Git status", renderSide, "refresh"),
      el("p", "", "Working tree changes"),
    );
    c.append(p);
    if (!root) return;
    try {
      let status = await invoke("git_status");
      if (gen !== treeGeneration) return;
      let lines = status.trimEnd().split("\n");
      $("#branch").textContent = lines[0]?.replace(/^## /, "") || "Git";
      $("#branch").insertAdjacentHTML("afterbegin", icon("git"));
      c.append(section("CHANGES"));
      for (const line of lines.slice(1)) {
        if (!line) continue;
        let path = line.slice(3);
        if (path.includes(" -> ")) path = path.split(" -> ").at(-1);
        let r = button("", () => openDiff(path), "", "tree-row");
        r.append(
          fileIcon(path),
          el("span", "label", base(path)),
          el("span", "flag", line.slice(0, 2).trim()),
        );
        c.append(r);
      }
    } catch (e) {
      c.append(el("div", "side-pad", String(e)));
    }
    return;
  }
  if (view === "Run") {
    let p = el("div", "side-pad");
    p.append(
      el("h3", "", "Run active file"),
      el(
        "p",
        "",
        "Run Python, JavaScript, Ruby, shell and other configured interpreters in the local terminal.",
      ),
      button("Run in Terminal", runActive, "play", "primary"),
      el("h3", "", "Debugging"),
      el("p", "", "Use the terminal to start a debugger. Integrated debugging is not available."),
    );
    c.append(p);
    return;
  }
  if (view === "Extensions") {
    renderMarketplace(c, tools);
    return;
  }
  if (view === "Database") {
    let p = el("div", "side-pad");
    p.append(
      el(
        "p",
        "",
        "Open a SQLite database from your workspace. Browse tables and views, 100 rows per page, read-only.",
      ),
    );
    c.append(p);
    for (const path of fileIndex.filter((x) => ["sqlite", "sqlite3", "db", "db3"].includes(ext(x))))
      c.append(treeLine({ path, name: base(path), dir: false }, 0));
    return;
  }
}

async function refresh() {
  if (root) fileIndex = await invoke("workspace_files");
  await renderSide();
}
function persistSession() {
  if (!native || restoring || workspaceBusy || !root) return;
  storeSession(localStorage, {
    root,
    tabs: [...opened.keys()],
    active,
    folders: [...folders],
    openEditorsExpanded,
    workspaceExpanded,
    sidebar: !$("#sidebar").hidden,
    panel: !$("#panel").hidden,
    outline: !$("#outline").hidden,
    split: splitPath,
    sideWidth,
    panelHeight,
  });
}
const dirtyFiles = () => [...opened.values()].some((f) => f.dirty);
async function chooseFolder() {
  if (demo) return notify("Open the desktop app to work with your local files.");
  if (workspaceBusy || restoring || dropBusy) return;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const path = await open({
    directory: true,
    multiple: false,
    title: "Open workspace folder",
  });
  if (typeof path === "string") await openWorkspace(path);
}
async function chooseFiles() {
  if (workspaceBusy || restoring || dropBusy) return;
  if (demo) return notify("Open the desktop app to select local files.");
  const { open } = await import("@tauri-apps/plugin-dialog");
  const paths = await open({
    multiple: true,
    directory: false,
    title: "Open files",
  });
  if (paths) await handleDrop(Array.isArray(paths) ? paths : [paths]);
}
async function openWorkspace(path, { restore = false } = {}) {
  if (workspaceBusy || terminalCreating) return false;
  if (
    !restore &&
    dirtyFiles() &&
    !(await askConfirm("Switch workspace?", "Unsaved changes will be discarded.", "Discard", true))
  )
    return false;
  workspaceBusy = true;
  ++workspaceGeneration;
  ++openGeneration;
  try {
    await Promise.allSettled([...pendingSaves.values()]);
    fim?.clear();
    await terminalBridge?.stop();
    terminalBridge = undefined;
    await languageClients?.stopAll();
    // The host is tied to a folder, so a switch stops it and starts a fresh one.
    await extensionBridge?.stop();
    extensionBridge = null;
    extensionCommands = [];
    await agentClient?.stop();
    agentClient = null;
    agentPanel?.resetDraft();
    const next = await invoke("workspace_open", { path }); // commit native root before discarding tabs
    closeSplit();
    hideSettings();
    hideExtensionDetail();
    closeViewer();
    editor?.setModel(null);
    for (const f of opened.values()) {
      f.listener?.dispose();
      f.model?.dispose();
    }
    opened.clear();
    externalPaths.clear();
    active = "";
    folders.clear();
    openEditorsExpanded = true;
    workspaceExpanded = true;
    selectedTree = "";
    history = [];
    historyPos = -1;
    updateHistory();
    root = next;
    fileIndex = [];
    $("#quick-label").textContent = root.split(/[\\/]/).filter(Boolean).pop() || root;
    renderTabs();
    welcome();
    renderPanel();
    try {
      fileIndex = await invoke("workspace_files");
      await renderSide();
    } catch (e) {
      fail(e);
    }
    log("Opened workspace " + root);
    // Language work and extension commands need the editor modules loaded.
    await ensureEditor();
    await ensureExtensionBridge().catch((error) => notify(`Extensions: ${error.message || error}`));
    return true;
  } finally {
    workspaceBusy = false;
    persistSession();
  }
}
async function ensureEditor() {
  if (editorAPI) return editorAPI;
  if (!editorInit)
    editorInit = (async () => {
      const api = await import("./editor.js");
      const instance = api.create($("#editor-host"), settings, fim);
      instance.onDidChangeCursorPosition(
        (e) => ($("#cursor").textContent = `Ln ${e.position.lineNumber}, Col ${e.position.column}`),
      );
      api.monaco.editor.onDidChangeMarkers(() => updateMarkers());
      editor = instance;
      editorAPI = api;
      wireEditorMenu(instance);
      registerAllContributions();
      api.monaco.editor.registerEditorOpener?.({
        async openCodeEditor(source, resource, selection) {
          const known = [...opened.entries()].find(
            ([, f]) => f.model?.uri.toString() === resource.toString(),
          )?.[0];
          const prefix = api.modelUri(root, "").toString().replace(/\/$/, "") + "/";
          let target = known;
          if (
            !target &&
            resource.scheme === "file" &&
            resource.toString().toLowerCase().startsWith(prefix.toLowerCase())
          ) {
            try {
              target = decodeURIComponent(resource.toString().slice(prefix.length));
            } catch {
              return false;
            }
          }
          if (!target || target.split("/").includes("..")) return false;
          await openFile(target, selection?.startLineNumber || selection?.lineNumber);
          if (active !== target) return false;
          if (selection?.startLineNumber) editor.setSelection(selection);
          else if (selection?.lineNumber) editor.setPosition(selection);
          return true;
        },
      });
      return api;
    })().catch((e) => {
      editorInit = undefined;
      throw new Error("Editor failed to load: " + (e?.message || e));
    });
  return editorInit;
}
function updateHistory() {
  $("#nav-back").disabled = historyPos <= 0;
  $("#nav-forward").disabled = historyPos >= history.length - 1;
}
function rememberFile(path) {
  if (history[historyPos] === path) return;
  history = history.slice(0, historyPos + 1);
  history.push(path);
  if (history.length > 100) history.shift();
  historyPos = history.length - 1;
  updateHistory();
}
async function navigateHistory(delta) {
  const next = historyPos + delta;
  if (next < 0 || next >= history.length) return;
  const target = history[next];
  await openFile(target, undefined, { record: false });
  if (active === target) {
    historyPos = next;
    updateHistory();
  }
}
async function restoreSession() {
  const session = loadSession(localStorage);
  if (!session) return false;
  restoring = true;
  try {
    if (!(await openWorkspace(session.root, { restore: true }))) return false;
    folders = new Set(session.folders);
    openEditorsExpanded = session.openEditorsExpanded;
    workspaceExpanded = session.workspaceExpanded;
    sideWidth = session.sideWidth;
    panelHeight = session.panelHeight;
    document.documentElement.style.setProperty("--sidebar-width", sideWidth + "px");
    document.documentElement.style.setProperty("--panel-height", panelHeight + "px");
    $("#sidebar").hidden = $("#side-resize").hidden = !session.sidebar;
    $("#panel").hidden = $("#panel-resize").hidden = !session.panel;
    $("#outline").hidden = !session.outline;
    for (const path of session.tabs) {
      await openFile(path, undefined, { record: false });
    }
    if (session.split && opened.has(session.split)) {
      await openFile(session.split);
      await split();
    }
    if (session.active && opened.has(session.active)) await openFile(session.active);
    await renderSide();
    return true;
  } catch (e) {
    notify("Could not restore workspace: " + (e?.message || e));
    return !!root;
  } finally {
    restoring = false;
    if (root && session.tabs.every((p) => opened.has(p))) persistSession();
  }
}
async function handleDrop(paths) {
  if (!native || dropBusy || workspaceBusy || restoring) return;
  dropBusy = true;
  try {
    const items = await invoke("inspect_drop", { paths });
    const plan = dropPlan(items, !!root);
    if (plan.kind === "none") return notify("No accessible files or folders in this drop");
    if (plan.kind === "folder" || plan.kind === "switch") {
      if (plan.root !== root && !(await openWorkspace(plan.root))) return;
    }
    if (plan.files) {
      for (const path of plan.files) {
        let folder = parent(path);
        while (folder) {
          folders.add(folder);
          folder = parent(folder);
        }
        await openFile(path);
      }
    }
    if (plan.external?.length) {
      const registered = await invoke("external_open", {
        paths: plan.external,
      });
      for (const item of registered) {
        externalPaths.set(item.key, item.absolute);
        await openFile(item.key);
      }
    }
    if (plan.skipped) notify(`${plan.skipped} additional folder(s) were not opened.`);
    await renderSide();
    persistSession();
  } finally {
    dropBusy = false;
    $("#drop-indicator").hidden = true;
  }
}

/** Ghost text starts only when a key exists and the setting is on; it is off by default. */
async function applyInlineCompletion() {
  if (!native) return;
  const want = settings["ai.inline.enabled"] === true && !settings["fim.enabled"];
  if (!want) {
    inlineGhost?.dispose();
    inlineGhost = null;
    inlineKeyPresent = false;
    return;
  }
  await ensureEditor();
  if (settings["fim.enabled"] || !settings["ai.inline.enabled"]) return;
  if (!inlineGhost) {
    const { createGhostText } = await import("./ai/completion.js");
    if (inlineGhost || settings["fim.enabled"] || !settings["ai.inline.enabled"]) return;
    inlineGhost = createGhostText({
      monaco: editorAPI.monaco,
      invoke,
      settings: () => settings,
      // The key is read per request, so removing it stops suggestions at once.
      hasKey: () => inlineKeyPresent === true,
      notify,
      onState: ({ state, message }) => {
        if (state === "error" && message && !/no key/i.test(message)) notify(`Inline completion: ${message}`);
      },
    });
    inlineGhost.register();
  }
  inlineKeyPresent = await invoke("ai_status", { name: "openrouter" }).then((s) => !!s?.present, () => false);
  if (!inlineGhost || settings["fim.enabled"]) return;
  await inlineGhost.update(true);
  if (!inlineKeyPresent) notify("Inline completion needs a saved OpenRouter key");
}
let inlineGhost = null,
  inlineKeyPresent = false;

function hideExtensionDetail({ focusEditor = false } = {}) {
  if (!extensionDetailOpen) return;
  extensionDetailOpen = false;
  extensionDetailItem = null;
  extensionDetailAbort?.abort();
  extensionDetailAbort = null;
  const page = $("#extension-detail-page");
  page.hidden = true;
  clear(page);
  extensionList?.refreshSelection?.();
  if (focusEditor) editor?.focus();
}
/** Opens one extension as a full page in the editor area, like VS Code. */
function showExtensionDetail(item) {
  hideSettings();
  extensionDetailAbort?.abort();
  extensionDetailAbort = new AbortController();
  extensionDetailOpen = true;
  extensionDetailItem = item;
  const page = $("#extension-detail-page");
  clear(page);
  page.hidden = false;
  renderExtensionDetailPage(page, {
    ...extensionPageOptions(),
    item,
    signal: extensionDetailAbort.signal,
    closeIcon: () => {
      const span = el("span");
      span.innerHTML = icon("x");
      return span;
    },
    onClose: () => hideExtensionDetail({ focusEditor: true }),
  });
  extensionList?.refreshSelection?.();
}
function hideSettings() {
  if (!settingsOpen) return;
  settingsOpen = false;
  disposeFimSettings?.();
  $("#settings-page").hidden = true;
  activity();
}
/** Settings rows share one small vocabulary of controls. */
function settingsControls(fail) {
  return {
    select: (name, values, value, fn) => field("", values, value, fn),
    toggle: (name, value, fn) => {
      const label = el("label", "setting-check");
      const input = el("input");
      input.type = "checkbox";
      input.checked = value;
      input.setAttribute("aria-label", name);
      input.onchange = () => Promise.resolve(fn(input.checked)).catch(fail);
      label.append(input, document.createTextNode("Enabled"));
      return label;
    },
  };
}
/** Settings rows for every language server: on/off and an optional own path. */
function languageServerRows(toggle) {
  const rows = [];
  for (const id of serverIds) {
    const label = serverLabel(id);
    rows.push([
      `${label} Server`,
      `Completion, diagnostics and navigation for ${languageName(id)} files.`,
      toggle(`${label} server`, settings[`lsp.${id}.enabled`] !== false, async (v) => {
        settings[`lsp.${id}.enabled`] = v;
        settingsSave();
        await restartLanguage(v ? "" : id);
      }),
    ]);
    const pathInput = el("input");
    pathInput.type = "text";
    pathInput.spellcheck = false;
    pathInput.placeholder = "Use the bundled or PATH program";
    pathInput.value = settings[`lsp.${id}.path`] || "";
    pathInput.setAttribute("aria-label", `${label} program`);
    pathInput.onchange = async () => {
      settings[`lsp.${id}.path`] = pathInput.value.trim();
      settingsSave();
      await restartLanguage(id);
    };
    const wrap = el("label");
    wrap.append(pathInput);
    rows.push([`${label} Program`, "Optional path to the server program, with arguments if it needs any.", wrap]);
  }
  return rows;
}
function addAiSettings(add, toggle) {
  if (!native) {
    add("AI", [
      ["OpenRouter Key", "Available in the desktop app.", el("span", "setting-value", "Desktop only")],
    ]);
    return;
  }
  const cloud = toggle("OpenRouter inline completion", settings["ai.inline.enabled"], async (value) => {
    settings["ai.inline.enabled"] = value;
    settingsSave();
    await applyInlineCompletion();
  });
  const local = createFimSettings({
    el, fim, settings, askConfirm, cloud: cloud.querySelector("input"), applyInlineCompletion,
  });
  disposeFimSettings = local.dispose;
  add("AI / Autocomplete", [[
    "Local Ghost Completion",
    "Use local fill-in-the-middle (FIM) suggestions for code and shell commands. No API key required.",
    local.root,
  ]]);
  let picks = null;
  const panel = createAiSettings({
    el,
    invoke,
    fail,
    settings,
    settingsSave,
    notify,
    onModels: () => renderModelPicks(),
  });
  const renderModelPicks = () => {
    if (!picks) return;
    const next = panel.modelsEditor();
    picks.replaceWith(next);
    picks = next;
  };
  // The picks are laid out before the key is read, so the first render happens
  // with no models. Rebuilding on the panel's signal replaces that placeholder
  // with the real list once the fetch lands, and stays silent if it fails.
  panel.onModelsChanged(renderModelPicks);
  const keyEditor = panel.keyEditor();
  add("AI", [
    [
      "OpenRouter Key",
      "Stored in the system keychain and used for inline completions and Codemonkey.",
      keyEditor,
    ],
    [
      "Models",
      "Prices are per million tokens. Cheapest first.",
      (() => {
        picks = panel.modelsEditor();
        return picks;
      })(),
    ],
    [
      "OpenRouter Inline Completion",
      "Cloud suggestions for the editor. Turn off local completion to use this option.",
      cloud,
    ],
  ]);
  panel.start().then((status) => {
    keyEditor.append(status);
    renderModelPicks();
    applyInlineCompletion().catch(() => {});
  });
}
function showSettings() {
  disposeFimSettings?.();
  hideExtensionDetail();
  settingsOpen = true;
  activity();
  const page = $("#settings-page");
  page.hidden = false;
  clear(page);
  const head = el("div", "settings-tab");
  head.append(
    iconNode("settings"),
    el("span", "", "Settings"),
    ib("x", "Close settings", hideSettings),
  );
  const wrap = el("div", "settings-wrap"),
    title = el("h1", "", "Settings"),
    search = el("input");
  search.placeholder = "Search settings";
  search.setAttribute("aria-label", "Search settings");
  const toolbar = el("div", "settings-toolbar");
  toolbar.append(
    el("span", "settings-user", "User"),
    el("span", "settings-scope", "Applies to all workspaces"),
  );
  const layout = el("div", "settings-layout"),
    nav = el("nav", "settings-nav"),
    groups = el("div", "settings-groups");
  nav.setAttribute("aria-label", "Settings categories");
  layout.append(nav, groups);
  wrap.append(title, search, toolbar, layout);
  // Declared before the first group, which already uses both of them.
  const { select, toggle } = settingsControls(fail);
  const add = (heading, items) => {
    let section = el("section", "settings-group");
    section.append(el("h2", "", heading));
    const link = button(
      heading,
      () => {
        search.value = "";
        filter();
        section.scrollIntoView({ block: "start" });
        for (const n of nav.children) n.classList.toggle("active", n === link);
      },
      "",
      "settings-link",
    );
    nav.append(link);
    for (const [name, description, control] of items) {
      let row = el("div", "setting-row");
      let details = el("div", "setting-details");
      details.append(el("strong", "", name), el("p", "", description));
      row.append(details, control);
      section.append(row);
      const dropdown = control.querySelector("select");
      if (dropdown && !dropdown.id) dropdown.setAttribute("aria-label", name);
    }
    groups.append(section);
  };
  add("Text Editor", [
    [
      "Font Size",
      "Controls the editor font size in pixels.",
      select(
        "",
        ["11", "12", "13", "14", "15", "16", "18", "20"],
        String(settings.fontSize),
        (v) => {
          settings.fontSize = +v;
          options();
        },
      ),
    ],
    [
      "Font Ligatures",
      "Use font ligatures when supported by the installed font.",
      toggle("Font ligatures", settings.fontLigatures, (v) => {
        settings.fontLigatures = v;
        options();
      }),
    ],
    [
      "Tab Size",
      "Number of spaces used by an indentation level.",
      select("", ["2", "4", "8"], String(settings.tabSize), (v) => {
        settings.tabSize = +v;
        options();
        for (const f of opened.values()) f.model?.updateOptions({ tabSize: +v });
      }),
    ],
    [
      "Minimap",
      "Show the document overview on the right.",
      select("", ["Off", "On"], settings.minimap ? "On" : "Off", (v) => {
        settings.minimap = v === "On";
        options();
      }),
    ],
    [
      "Word Wrap",
      "Wrap long lines to the editor width.",
      select("", ["Off", "On"], settings.wrap ? "On" : "Off", (v) => {
        settings.wrap = v === "On";
        options();
      }),
    ],
  ]);
  const editorThemes = availableEditorThemes();
  const importedSelect = el("label");
  const importedDropdown = el("select");
  for (const opt of [{ id: "", name: "Match workbench theme" }, ...editorThemes]) {
    const o = el("option", "", opt.name);
    o.value = opt.id;
    importedDropdown.append(o);
  }
  importedDropdown.value = settings.editorTheme || "";
  importedDropdown.onchange = () => selectImportedTheme(importedDropdown.value).catch(fail);
  importedSelect.append(importedDropdown);
  add("Workbench · Appearance", [
    [
      "Color Theme",
      "Changes the workbench and editor colors.",
      select("", Object.keys(themes), settings.theme, (v) => {
        setTheme(v);
        importedDropdown.value = "";
      }),
    ],
    [
      "Imported Editor Theme",
      "Use a loaded extension theme for syntax colors. Load assets from Extensions.",
      importedSelect,
    ],
    [
      "File Icon Theme",
      "Choose how files and folders are identified.",
      (() => {
        const sel = select("", iconThemeOptions(), settings.icons, async (v) => {
          settings.icons = v;
          if (v === "Material") await loadMaterial();
          settingsSave();
          renderTabs();
          await renderSide();
        });
        for (const o of sel.querySelectorAll?.("option") || [])
          if (o.value.startsWith("ext:")) o.textContent = iconThemes.get(o.value.slice(4))?.name || o.value;
        return sel;
      })(),
    ],
  ]);
  const interpreter = el("label"),
    interpreterInput = el("input");
  interpreterInput.type = "text";
  interpreterInput.placeholder = "python (PATH)";
  interpreterInput.value = settings.pythonInterpreter;
  interpreterInput.setAttribute("aria-label", "Python interpreter");
  interpreterInput.onchange = async () => {
    settings.pythonInterpreter = interpreterInput.value.trim();
    settingsSave();
    // The interpreter is read by the server at start, so it needs a restart.
    await languageClients?.stopAll();
    for (const f of opened.values()) if (f.model?.getLanguageId() === "python") await attachLanguage(f);
  };
  interpreter.append(interpreterInput);
  add("Languages · Python", [
    [
      "Python Interpreter",
      "Optional absolute path to the Python executable. Used for analysis and Run.",
      interpreter,
    ],
    [
      "Python Analysis",
      "Completion, diagnostics and navigation from the bundled Pyright server.",
      toggle("Python analysis", settings.pythonAnalysis, async (v) => {
        settings.pythonAnalysis = v;
        settings["lsp.python.enabled"] = v;
        settingsSave();
        await restartLanguage(v ? "python" : "");
      }),
    ],
  ]);
  add("Languages · Servers", [
    [
      "Format On Save",
      "Run the language server's formatter when a file is saved.",
      toggle("Format on save", settings.formatOnSave, (v) => {
        settings.formatOnSave = v;
        settingsSave();
      }),
    ],
    ...languageServerRows(toggle),
  ]);
  add("Terminal", [
    [
      "Default Profile",
      "Shell used when opening a terminal.",
      select(
        "",
        shellProfiles.map((p) => p.id),
        shellProfile(),
        (v) => {
          settings.terminalProfile = v;
          settingsSave();
          renderPanel();
        },
      ),
    ],
  ]);
  addAiSettings(add, toggle);
  add("Files & Workspace", [
    [
      "Restore Workspace",
      "Reopens the last folder and tabs on startup. External files and unsaved text are not restored.",
      el("span", "setting-value", "Enabled"),
    ],
    [
      "Save Behavior",
      "Files are only written when you save.",
      el("span", "setting-value", "Manual"),
    ],
  ]);
  const about = el("p", "settings-about", "VEKT 0.3.1");
  groups.append(about);
  page.append(head, wrap);
  const empty = el("p", "settings-empty", "No settings match your search.");
  empty.hidden = true;
  groups.append(empty);
  function filter() {
    const q = search.value.trim().toLowerCase();
    let any = false;
    for (const section of groups.querySelectorAll(".settings-group")) {
      let visible = false;
      for (const row of section.querySelectorAll(".setting-row")) {
        row.hidden =
          !!q &&
          !(row.textContent + " " + section.querySelector("h2").textContent)
            .toLowerCase()
            .includes(q);
        visible ||= !row.hidden;
      }
      section.hidden = !visible;
      any ||= visible;
    }
    empty.hidden = any;
    nav.hidden = !!q;
    layout.classList.toggle("filtered", !!q);
    about.hidden = !!q;
  }
  search.oninput = filter;
  nav.firstElementChild?.classList.add("active");
  search.focus();
}

function confirmClose() {
  return new Promise((resolve) => {
    const dialog = $("#close-dialog");
    const list = $("#close-files");
    clear(list);
    for (const f of opened.values()) if (f.dirty) list.append(el("li", "", base(f.path)));
    dialog.returnValue = "cancel";
    dialog.addEventListener("close", () => resolve(dialog.returnValue || "cancel"), { once: true });
    dialog.showModal();
    $("#close-cancel").focus();
  });
}
async function setupNative() {
  if (!native) {
    for (const b of $("#window-controls").children) b.disabled = true;
    return;
  }
  const [{ getCurrentWindow }, { getCurrentWebview }] = await Promise.all([
    import("@tauri-apps/api/window"),
    import("@tauri-apps/api/webview"),
  ]);
  const win = getCurrentWindow();
  const refreshMax = async () => {
    const max = await win.isMaximized();
    const b = $("#win-max");
    b.innerHTML = icon(max ? "restore" : "maximize");
    b.title = max ? "Restore" : "Maximize";
    b.setAttribute("aria-label", b.title);
  };
  bind("#win-min", () => win.minimize());
  bind("#win-max", async () => {
    await win.toggleMaximize();
    await refreshMax();
  });
  let closeBusy = false;
  async function requestClose() {
    if (closeBusy || closing) return;
    closeBusy = true;
    try {
      if (pendingSaves.size) await Promise.allSettled([...pendingSaves.values()]);
      if (dirtyFiles()) {
        const decision = await confirmClose();
        if (decision === "cancel") return;
        if (decision === "save") {
          await saveAll();
          if (dirtyFiles()) throw Error("Some files are still unsaved. Close cancelled.");
        }
      }
      persistSession();
      closing = true;
      await Promise.allSettled([
        languageClients?.dispose(),
        extensionBridge?.stop(),
        agentClient?.stop(),
        terminalBridge?.stop(),
        fim?.dispose(),
      ]);
      await win.destroy();
    } catch (e) {
      closing = false;
      throw e;
    } finally {
      closeBusy = false;
    }
  }
  bind("#win-close", requestClose);
  refreshMax().catch(fail);
  win.onResized(() => refreshMax().catch(fail)).catch(fail);
  win
    .onCloseRequested((e) => {
      e.preventDefault();
      requestClose().catch(fail);
    })
    .catch(fail);
  await getCurrentWebview().onDragDropEvent((e) => {
    const p = e.payload;
    const hovering = p.type === "enter" || p.type === "over";
    const attach = agentPanel?.containsDrop(p.position);
    agentPanel?.setDragging(hovering && attach);
    $("#drop-indicator").hidden = hovering && !attach;
    if (p.type === "drop") {
      if (attach) {
        if (!workspaceBusy && !restoring) agentPanel.addFiles(p.paths, readDroppedAttachment).catch(fail);
      } else handleDrop(p.paths).catch(fail);
    }
  });
}
function syncDirty(path) {
  const f = opened.get(path);
  for (const row of document.querySelectorAll("[data-open-path]"))
    if (row.dataset.openPath === path) {
      const dot = row.querySelector(".dirty");
      if (f?.dirty && !dot) row.append(el("span", "dirty"));
      else if (!f?.dirty) dot?.remove();
    }
  renderTabs();
}
function renderTabs() {
  $("#run-active").disabled =
    !active || !!opened.get(active)?.viewer || !runCommand(active) || isExternal(active);
  let t = $("#tabs");
  clear(t);
  for (const [path, f] of opened) {
    let row = el("div", "tab" + (active === path ? " active" : ""));
    row.tabIndex = 0;
    row.setAttribute("role", "tab");
    row.setAttribute("aria-selected", String(active === path));
    row.title = externalPaths.get(path) || path;
    row.append(fileIcon(path), el("span", "name", base(path)));
    let b = ib("x", "Close " + base(path), () => closeTab(path));
    if (f.dirty) {
      clear(b);
      b.append(el("span", "dirty"));
    }
    b.onclick = (e) => {
      e.stopPropagation();
      closeTab(path).catch(fail);
    };
    row.append(b);
    row.onclick = () => openFile(path).catch(fail);
    row.onkeydown = (e) => {
      if (e.key === "Enter") openFile(path).catch(fail);
    };
    t.append(row);
  }
  let b = $("#breadcrumbs");
  clear(b);
  if (active) {
    let parts = isExternal(active) ? ["External", base(active)] : active.split("/");
    parts.forEach((v, i) => {
      if (i) b.insertAdjacentHTML("beforeend", icon("chevron"));
      b.append(el("span", "", v));
    });
  }
}
function closeViewer() {
  viewerCleanup();
  viewerCleanup = () => {};
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl);
    objectUrl = undefined;
  }
  clear($("#viewer"));
  $("#viewer").hidden = true;
  $("#editor-host").hidden = false;
  if (diffEditor) {
    diffEditor.getModel()?.original?.dispose();
    diffEditor.getModel()?.modified?.dispose();
    diffEditor.dispose();
    diffEditor = undefined;
  }
}
function welcome() {
  $("#run-active").disabled = true;
  closeViewer();
  $("#editor-host").hidden = true;
  let v = $("#viewer");
  v.hidden = false;
  let e = el("div", "empty"),
    img = el("img");
  img.src = "./icon.png";
  img.alt = "VEKT";
  e.append(
    img,
    el("h1", "", "VEKT"),
    el("p", "", "Open a folder or drop a file to start working."),
    button("Open Folder", chooseFolder, "folder", "primary"),
    button("Open File…", chooseFiles, "file"),
    button("Command Palette  ·  Ctrl+Shift+P", () => showPalette(">"), "search"),
  );
  v.append(e);
  $("#language").textContent = "Plain Text";
}
function isViewer(p) {
  return [
    "pdf",
    "png",
    "jpg",
    "jpeg",
    "gif",
    "webp",
    "bmp",
    "ico",
    "svg",
    "sqlite",
    "sqlite3",
    "db",
    "db3",
  ].includes(ext(p));
}
async function openFile(path, line, { record = true } = {}) {
  if (workspaceBusy) return;
  let gen = ++openGeneration,
    ws = workspaceGeneration;
  const current = () => gen === openGeneration && ws === workspaceGeneration && !workspaceBusy;
  try {
    let f = opened.get(path);
    if (!f) {
      if (isViewer(path) && !demo) {
        f = { path, viewer: true, dirty: false };
      } else {
        const content = await invoke("file_read", { path });
        if (!current()) return;
        f = { path, content, original: content, dirty: false };
        if (native) {
          const api = await ensureEditor();
          if (!current()) return;
          f = opened.get(path) || f;
          if (!f.model) {
            f.model =
              api.monaco.editor.getModel(api.modelUri(root, path, externalPaths.get(path))) ||
              api.model(root, path, content, externalPaths.get(path));
            f.listener = f.model.onDidChangeContent(() => {
              const was = f.dirty;
              f.dirty = f.model.getValue(undefined, true) !== f.original;
              if (was !== f.dirty) syncDirty(path);
              if (active === path && !$("#outline").hidden) {
                clearTimeout(outlineTimer);
                outlineTimer = setTimeout(renderOutline, 160);
              }
            });
          }
        }
      }
      if (!current()) return;
      opened.set(path, f);
    }
    if (!current()) return;
    if (!f.viewer && !demo) {
      await ensureEditor();
      if (!current()) return;
    }
    if (editor && active && active !== path && editor.getModel() === opened.get(active)?.model)
      opened.get(active).viewState = editor.saveViewState();
    hideSettings();
    hideExtensionDetail();
    active = path;
    selectedTree = path;
    closeViewer();
    renderTabs();
    if (record) rememberFile(path);
    persistSession();
    if (f.viewer) {
      editor?.setModel(null);
      $("#editor-host").hidden = true;
      $("#viewer").hidden = false;
      await renderViewer(f, gen);
    } else if (demo) {
      renderPreviewCode(f, line);
      $("#language").textContent =
        {
          ts: "TypeScript",
          py: "Python",
          sv: "SystemVerilog",
          md: "Markdown",
          json: "JSON",
        }[ext(path)] || ext(path).toUpperCase();
    } else {
      editor.setModel(f.model);
      editorAPI
        .enhanceLanguage?.(f.model.getLanguageId())
        .catch((e) =>
          console.warn("Advanced highlighting unavailable; using standard highlighting.", e),
        );
      attachLanguage(f);
      f.model.updateOptions?.({ tabSize: settings.tabSize });
      if (f.viewState) editor.restoreViewState(f.viewState);
      $("#language").textContent = f.model.getLanguageId();
      if (line) {
        editor.revealLineInCenter(line);
        editor.setPosition({ lineNumber: line, column: 1 });
      }
      editor.focus();
    }
    if (!current()) return;
    updateMarkers();
    renderOutline();
    if (view === "Explorer") renderSide().catch(fail);
  } catch (e) {
    if (current()) fail(e);
  }
}
function renderPreviewCode(f, line) {
  const host = $("#editor-host");
  clear(host);
  const pre = el("pre", "preview-code");
  let code = f.content.split("\n");
  for (let i = 0; i < code.length; i++) {
    let row = el("div");
    row.append(el("span", "ln", String(i + 1)));
    const parts = code[i].split(
      /(\/\/.*|^\s*\*.*|^\s*\/\*.*|'.*?'|".*?"|`.*?`|\b(?:import|from|export|async|function|const|await|return|new|if|else|class|module|endmodule|input|output|logic|always_ff|begin|end|parameter|def|print|process|catch|void|Promise|Error)\b|\b\d+\b)/g,
    );
    for (const part of parts) {
      let cls = /^\s*(\/\/|\*|\/\*)/.test(part)
        ? "com"
        : /^['"`]/.test(part)
          ? "str"
          : /^\d+$/.test(part)
            ? "num"
            : /^(import|from|export|async|function|const|await|return|new|if|else|class|module|endmodule|input|output|logic|always_ff|begin|end|parameter|def|print|process|catch|void|Promise|Error)$/.test(
                  part,
                )
              ? "kw"
              : "";
      row.append(el("span", cls, part));
    }
    pre.append(row);
  }
  host.append(pre);
  if (line) pre.children[line - 1]?.scrollIntoView({ block: "center" });
}
async function saveDocument(f) {
  if (!f || f.viewer || workspaceBusy) return false;
  // Formatting runs through the model, so the saved bytes match the tab.
  if (settings.formatOnSave && f.model && !isExternal(f.path)) {
    try {
      if (await languageClients?.formatModel(f.model)) f.dirty = true;
    } catch {}
  }
  if (pendingSaves.has(f.path)) {
    await pendingSaves.get(f.path);
    if (workspaceBusy || opened.get(f.path) !== f) return false;
    return saveDocument(f);
  }
  const content = f.model?.getValue(undefined, true) ?? f.content;
  if (content === f.original) {
    f.dirty = false;
    syncDirty(f.path);
    return false;
  }
  const operation = (async () => {
    await invoke("file_save", { path: f.path, content, original: f.original });
    f.original = content;
    f.content = content;
    f.dirty = (f.model?.getValue(undefined, true) ?? f.content) !== content;
    syncDirty(f.path);
    return true;
  })();
  pendingSaves.set(f.path, operation);
  try {
    return await operation;
  } finally {
    pendingSaves.delete(f.path);
  }
}
async function save() {
  const f = opened.get(active);
  if (!f || f.viewer) return;
  if (await saveDocument(f)) notify("Saved " + base(f.path));
  else notify("No unsaved changes");
}
async function saveAll() {
  let count = 0;
  for (const f of [...opened.values()])
    if (f.dirty && !f.viewer && (await saveDocument(f))) count++;
  notify(count ? `Saved ${count} file(s)` : "No unsaved changes");
}
async function closeTab(path) {
  let f = opened.get(path);
  if (!f || workspaceBusy) return;
  if (pendingSaves.has(path)) await pendingSaves.get(path);
  if (
    f.dirty &&
    !(await askConfirm("Close " + base(path) + "?", "Unsaved changes will be discarded.", "Discard", true))
  )
    return;
  if (active === path) ++openGeneration;
  if (splitPath === path) closeSplit();
  if (active === path) {
    editor?.setModel(null);
    closeViewer();
    active = "";
  }
  await languageClients?.detach(f.model);
  f.listener?.dispose();
  f.model?.dispose();
  opened.delete(path);
  if (!active) {
    let next = [...opened.keys()].at(-1);
    if (next) await openFile(next);
    else welcome();
  }
  renderTabs();
  if (view === "Explorer") renderSide().catch(fail);
  persistSession();
}
async function newEntry(dir, folder = "") {
  if (workspaceBusy) return;
  if (!root) return chooseFolder();
  if (folder) folders.add(folder);
  treeEdit = { mode: "new", dir, folder };
  if (view !== "Explorer") await setView("Explorer");
  else await renderSide();
}
async function renameEntry(path) {
  if (workspaceBusy || isExternal(path)) return;
  if ([...opened.keys()].some((p) => p === path || p.startsWith(path + "/"))) {
    notify("Close affected tabs before renaming");
    return;
  }
  selectedTree = path;
  treeEdit = { mode: "rename", path };
  if (view !== "Explorer") await setView("Explorer");
  else await renderSide();
}
async function deleteEntry(path) {
  if (workspaceBusy || isExternal(path)) return;
  if ([...opened.keys()].some((p) => p === path || p.startsWith(path + "/"))) {
    notify("Close affected tabs before deleting");
    return;
  }
  if (!(await askConfirm("Delete " + base(path) + "?", path + " will be permanently deleted.", "Delete", true))) return;
  await invoke("file_delete", { path });
  await refresh();
}
function updateMarkers() {
  markers = editorAPI
    ? editorAPI.monaco.editor.getModelMarkers({}).filter((m) => [4, 8].includes(m.severity))
    : [];
  let errors = markers.filter((m) => m.severity === 8).length,
    warnings = markers.length - errors;
  $("#status-problems").innerHTML = icon("alert") + `${errors} errors · ${warnings} warnings`;
  if (panel === "Problems") renderPanel();
}
function renderOutline() {
  if ($("#outline").hidden) return;
  let c = $("#outline-list");
  clear(c);
  let f = opened.get(active);
  if (!f || f.viewer) return;
  let text = f.model?.getValue(undefined, true) ?? f.content;
  for (const [i, l] of text.split("\n").entries()) {
    let match = l.match(
      /^\s*(?:(?:export|pub|async|static)\s+)*(?:function|class|def|fn|module|interface|struct|type|const)\s+(\w+)/,
    );
    if (match) {
      let b = button(
        match[1],
        () => {
          if (editor) {
            editor.revealLineInCenter(i + 1);
            editor.setPosition({ lineNumber: i + 1, column: 1 });
            editor.focus();
          } else renderPreviewCode(f, i + 1);
        },
        "symbol",
        "outline-item",
      );
      c.append(b);
    }
  }
}
async function split() {
  if (workspaceBusy) return;
  let f = opened.get(active);
  if (!f || f.viewer) return;
  closeSplit();
  $("#split-group").hidden = false;
  $("#split-title").textContent = base(active);
  splitPath = active;
  if (native) {
    await ensureEditor();
    splitEditor = editorAPI.create($("#split-host"), settings, fim);
    splitEditor.setModel(f.model);
    wireEditorMenu(splitEditor);
    if (settings.editorTheme) editorAPI.monaco.editor.setTheme(settings.editorTheme);
  } else $("#split-host").append($("#editor-host").firstChild.cloneNode(true));
  persistSession();
}
function closeSplit() {
  splitEditor?.dispose();
  splitEditor = undefined;
  splitPath = "";
  $("#split-group").hidden = true;
  clear($("#split-host"));
  persistSession();
}
async function openDiff(path) {
  if (isExternal(path)) return notify("External file is not in this Git workspace");
  if (demo) {
    notify("Open the desktop app to view Git changes.");
    return;
  }
  const ws = workspaceGeneration,
    gen = openGeneration;
  const before = await invoke("git_diff", { path });
  if (ws !== workspaceGeneration || gen !== openGeneration) return;
  await openFile(path);
  const f = opened.get(path);
  if (ws !== workspaceGeneration || active !== path || !f?.model) return;
  closeViewer();
  $("#editor-host").hidden = true;
  $("#viewer").hidden = false;
  const api = await ensureEditor();
  diffEditor = api.monaco.editor.createDiffEditor($("#viewer"), {
    automaticLayout: true,
    readOnly: true,
    renderSideBySide: true,
    originalEditable: false,
  });
  diffEditor.setModel({
    original: api.monaco.editor.createModel(before, f.model.getLanguageId()),
    modified: api.monaco.editor.createModel(f.model.getValue(), f.model.getLanguageId()),
  });
}
async function renderViewer(f, gen) {
  const v = $("#viewer"),
    path = f.path;
  try {
    if (["sqlite", "sqlite3", "db", "db3"].includes(ext(path))) {
      let tables = await invoke("db_tables", { path });
      if (gen !== openGeneration) return;
      let toolbar = el("div", "viewer-toolbar"),
        select = el("select"),
        info = el("span"),
        tableHost = el("div");
      let offset = 0,
        request = 0;
      for (let t of tables) {
        let o = el("option", "", t);
        o.value = t;
        select.append(o);
      }
      const load = async () => {
        if (!select.value) return;
        let id = ++request;
        let data = await invoke("db_rows", {
          path,
          table: select.value,
          offset,
        });
        if (id !== request || gen !== openGeneration) return;
        clear(tableHost);
        let table = el("table", "db-table"),
          thead = el("thead"),
          tr = el("tr");
        for (let c of data.columns) tr.append(el("th", "", c));
        thead.append(tr);
        table.append(thead);
        let body = el("tbody");
        for (let row of data.rows) {
          let r = el("tr");
          for (let cell of row) {
            let c = el("td", "", cell === null ? "NULL" : String(cell));
            c.title = c.textContent;
            r.append(c);
          }
          body.append(r);
        }
        table.append(body);
        tableHost.append(table);
        info.textContent = `${data.rows.length ? offset + 1 : offset}–${offset + data.rows.length} · read only`;
        prev.disabled = offset === 0;
        next.disabled = data.rows.length < 100;
      };
      const prev = button("Previous", () => {
          offset = Math.max(0, offset - 100);
          return load();
        }),
        next = button("Next", () => {
          offset += 100;
          return load();
        });
      select.onchange = () => {
        offset = 0;
        load().catch(fail);
      };
      toolbar.append(iconNode("database"), select, prev, next, info);
      v.append(toolbar, tableHost);
      if (tables.length) await load();
      else tableHost.append(el("div", "empty", "No tables or views"));
      return;
    }
    let bytes = Uint8Array.from(await invoke("file_bytes", { path }));
    if (gen !== openGeneration) return;
    if (ext(path) === "pdf") {
      const pdfjs = await import("pdfjs-dist");
      const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      if (gen !== openGeneration) return;
      let task = pdfjs.getDocument({ data: bytes, isEvalSupported: false });
      viewerCleanup = () => {
        task.destroy().catch(() => {});
      };
      let pdf = await task.promise;
      if (gen !== openGeneration) return;
      let page = 1,
        scale = 1.2,
        renderTask,
        serial = 0;
      let toolbar = el("div", "viewer-toolbar"),
        label = el("span"),
        stage = el("div", "pdf-stage");
      const render = async () => {
        let id = ++serial;
        if (renderTask) renderTask.cancel();
        let p = await pdf.getPage(page);
        if (id !== serial || gen !== openGeneration) return;
        let viewport = p.getViewport({ scale }),
          canvas = el("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        clear(stage);
        stage.append(canvas);
        label.textContent = `Page ${page} of ${pdf.numPages} · ${Math.round(scale * 100)}%`;
        renderTask = p.render({
          canvasContext: canvas.getContext("2d"),
          viewport,
        });
        try {
          await renderTask.promise;
        } catch (e) {
          if (e.name !== "RenderingCancelledException") throw e;
        }
      };
      toolbar.append(
        button("Previous", () => {
          page = Math.max(1, page - 1);
          return render();
        }),
        button("Next", () => {
          page = Math.min(pdf.numPages, page + 1);
          return render();
        }),
        button("−", () => {
          scale = Math.max(0.5, scale - 0.2);
          return render();
        }),
        button("+", () => {
          scale = Math.min(3, scale + 0.2);
          return render();
        }),
        label,
      );
      v.append(toolbar, stage);
      await render();
      return;
    }
    const mime =
      {
        svg: "image/svg+xml",
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        ico: "image/x-icon",
      }[ext(path)] || "image/" + ext(path);
    objectUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
    let toolbar = el("div", "viewer-toolbar"),
      stage = el("div", "image-stage"),
      img = el("img");
    img.src = objectUrl;
    img.alt = base(path);
    let zoom = 1;
    function resize() {
      img.style.maxWidth = zoom <= 1 ? "100%" : "none";
      if (img.naturalWidth) img.style.width = Math.round(img.naturalWidth * zoom) + "px";
    }
    img.onload = resize;
    toolbar.append(
      button("−", () => {
        zoom = Math.max(0.2, zoom - 0.2);
        resize();
      }),
      button("+", () => {
        zoom = Math.min(4, zoom + 0.2);
        resize();
      }),
      button("Fit", () => {
        zoom = 1;
        resize();
      }),
      el("span", "", base(path)),
    );
    stage.append(img);
    v.append(toolbar, stage);
  } catch (e) {
    if (gen === openGeneration) {
      clear(v);
      v.append(el("div", "empty", String(e)));
    }
  }
}
function iconNode(name) {
  let s = el("span");
  s.innerHTML = icon(name);
  return s;
}
const panels = ["Problems", "Output", "Terminal"];
function showPanel(p = "Terminal") {
  panel = p;
  $("#panel").hidden = false;
  $("#panel-resize").hidden = false;
  renderPanel();
  persistSession();
}
function togglePanel() {
  let hide = !$("#panel").hidden;
  $("#panel").hidden = hide;
  $("#panel-resize").hidden = hide;
  if (hide) terminalBridge?.hide();
  else renderPanel();
  persistSession();
}
function renderPanel() {
  const tabs = $("#panel-tabs"),
    tools = $("#panel-tools"),
    body = $("#panel-content"),
    host = $("#terminal-host"),
    sessions = $("#terminal-sessions");
  clear(tabs);
  clear(tools);
  for (let p of panels) {
    let b = button(p.toUpperCase(), () => {
      panel = p;
      renderPanel();
    });
    b.className = panel === p ? "active" : "";
    tabs.append(b);
  }
  if (panel === "Terminal") {
    host.hidden = false;
    sessions.hidden = false;
    body.hidden = true;
    let s = el("select");
    s.setAttribute("aria-label", "Terminal shell");
    for (let p of shellProfiles) {
      let o = el("option", "", p.label);
      o.value = p.id;
      s.append(o);
    }
    let current =
      terminalBridge?.list("workspace").find((t) => t.id === terminalBridge.activeId)?.profile ||
      shellProfile();
    s.value = shellProfiles.some((p) => p.id === current) ? current : defaultShell();
    s.onchange = () => {
      settings.terminalProfile = s.value;
      settingsSave();
    };
    tools.append(
      s,
      ib("plus", "New terminal", () => newTerminal(s.value)),
      ib("trash", "Kill active terminal", killTerminal),
      ib("columns", "Maximize panel", () => {
        let r = document.documentElement;
        let height = parseInt(r.style.getPropertyValue("--panel-height") || "228");
        panelHeight = height > 400 ? 228 : Math.min(650, Math.max(260, window.innerHeight - 180));
        r.style.setProperty("--panel-height", panelHeight + "px");
        persistSession();
      }),
      ib("x", "Hide panel", togglePanel),
    );
    if (demo) {
      clear(host);
      let p = el("pre", "terminal-preview");
      p.append(
        el("span", "green", "PS C:\\Projects\\atlas> "),
        document.createTextNode("npm run dev\n\n"),
        el("span", "dim", "> atlas@1.0.0 dev\n> vite\n\n"),
        el("span", "green", "  VITE  v7.0.0  "),
        document.createTextNode("ready in 186 ms\n\n  Local:   http://localhost:3000/\n  "),
        el("span", "dim", "Browser preview · sample terminal output"),
      );
      host.append(p);
      clear(sessions);
      sessions.append(
        button("PowerShell", () => notify("Sample shell only"), "terminal", "active"),
      );
      return;
    }
    if (terminalBridge?.list("workspace").length) {
      terminalBridge.reconnect("workspace", host);
      renderSessions();
    } else {
      clear(host);
      host.append(
        el(
          "div",
          "side-pad",
          root
            ? "No active terminal. Select + to start a local shell."
            : "Open a folder before starting a terminal.",
        ),
      );
      clear(sessions);
    }
    return;
  }
  terminalBridge?.hide();
  host.hidden = true;
  sessions.hidden = true;
  body.hidden = false;
  clear(body);
  tools.append(ib("x", "Hide panel", togglePanel));
  if (panel === "Output") {
    let pre = el("pre", "terminal-preview", output.join("\n") || "No output yet.");
    body.append(pre);
    return;
  }
  if (!markers.length) {
    body.append(el("div", "side-pad", "No problems have been detected in the open files."));
    return;
  }
  for (let m of markers) {
    let path = [...opened.keys()].find(
      (p) => opened.get(p).model?.uri.toString() === m.resource.toString(),
    );
    let b = button("", () => path && openFile(path, m.startLineNumber), "alert", "problem-row");
    b.append(
      el("span", "", m.message),
      el("small", "", `${base(path || "")}:${m.startLineNumber}:${m.startColumn}`),
    );
    body.append(b);
  }
}
let terminalCreating = false;
// Windows offers PowerShell and Command Prompt. On Linux/macOS the Rust side lists
// the login shell plus any installed bash, zsh, fish and sh.
let shellProfiles = [
  { id: "powershell", label: "PowerShell" },
  { id: "cmd", label: "Command Prompt" },
];
const defaultShell = () => shellProfiles[0].id;
const shellLabel = (id) => shellProfiles.find((p) => p.id === id)?.label || shellProfiles[0].label;
const shellProfile = () =>
  shellProfiles.some((p) => p.id === settings.terminalProfile)
    ? settings.terminalProfile
    : defaultShell();
async function loadShells() {
  if (!native) return;
  try {
    const list = await invoke("terminal_shells");
    if (Array.isArray(list) && list.length) shellProfiles = list;
  } catch {}
}
async function newTerminal(profile = shellProfile()) {
  if (workspaceBusy || terminalCreating) return;
  if (demo) {
    notify("Open the desktop app to use the terminal.");
    return;
  }
  if (!root) return chooseFolder();
  settings.terminalProfile = profile;
  settingsSave();
  if (panel !== "Terminal" || $("#panel").hidden) showPanel("Terminal");
  terminalCreating = true;
  try {
    if (!terminalBridge) {
      const mod = await import("./terminal.js");
      terminalBridge = mod.createTerminalBridge(invoke, fim, root);
      terminalBridge.allowProfiles(shellProfiles.map((p) => p.id));
    }
    await terminalBridge.create("workspace", $("#terminal-host"), profile);
    renderSessions();
  } finally {
    terminalCreating = false;
  }
}
function renderSessions() {
  let h = $("#terminal-sessions");
  clear(h);
  for (let s of terminalBridge?.list("workspace") || []) {
    let b = button(
      shellLabel(s.profile),
      () => {
        terminalBridge.select(s.id, "workspace", $("#terminal-host"));
        renderSessions();
      },
      "terminal",
      s.id === terminalBridge.activeId ? "active" : "",
    );
    b.title = s.running ? "Running" : "Exited";
    h.append(b);
  }
}
async function killTerminal() {
  if (!terminalBridge) return;
  await terminalBridge.terminate();
  renderPanel();
}
async function runActive() {
  if (demo) return notify("Open the desktop app to run files.");
  let path = active;
  if (!path) return notify("Open a file to run");
  if (isExternal(path)) return notify("Run external files manually from the terminal");
  if (workspaceBusy || terminalCreating)
    return notify("Wait for the current workspace or terminal action");
  const command = runCommand(path, settings.pythonInterpreter);
  if (!command)
    return notify("No configured single-file runner. Use the terminal for compilation.");
  const f = opened.get(path);
  if (f?.dirty) await saveDocument(f);
  if (f?.dirty || active !== path) return notify("File changed during save; run again when ready");
  const generation = workspaceGeneration;
  showPanel("Terminal");
  await newTerminal(shellProfile());
  if (generation !== workspaceGeneration || active !== path)
    return notify("Run cancelled because the active file changed");
  if (!terminalBridge?.active) return notify("No running terminal");
  await invoke("terminal_write", {
    sessionId: terminalBridge.activeId,
    data: command,
  });
}
let contributions = [];
try {
  contributions = loadContributions(localStorage);
} catch {}
const contributionDisposables = new Map();
const iconThemes = new Map(); // contribution id -> { name, manifest }
const iconKey = (id) => "ext:" + id;
function iconThemeOptions() {
  return ["Material", "Color", "Minimal", ...[...iconThemes.keys()].map(iconKey)];
}
async function restoreIconThemes() {
  for (const entry of contributions) {
    if (!entry.assets.some((a) => a.kind === "iconTheme") || iconThemes.has(entry.id)) continue;
    try {
      const data = await loadIconTheme(entry.id);
      if (data) iconThemes.set(entry.id, data);
    } catch {}
  }
  if (settings.icons.startsWith("ext:") && !iconThemes.has(settings.icons.slice(4)))
    settings.icons = defaults.icons;
}
function activeIconManifest() {
  if (settings.icons === "Material") return materialManifest;
  if (settings.icons.startsWith("ext:")) return iconThemes.get(settings.icons.slice(4))?.manifest || null;
  return null;
}
const assetId = (entry, i) =>
  "vekt-import-" +
  Array.from(entry.id)
    .map((c) => c.codePointAt(0).toString(16))
    .join("-") +
  "-" +
  i;
function registerAllContributions() {
  if (!editorAPI) return;
  for (const ds of contributionDisposables.values()) for (const d of ds) d?.dispose();
  contributionDisposables.clear();
  for (const entry of contributions) {
    const ds = [];
    for (const [i, a] of entry.assets.entries()) {
      try {
        if (a.kind === "theme") defineContributionTheme(editorAPI.monaco, assetId(entry, i), a);
        else if (a.kind === "snippets") ds.push(registerSnippets(editorAPI.monaco, a));
      } catch (e) {
        console.warn("Invalid stored contribution", e);
      }
    }
    contributionDisposables.set(entry.id, ds);
  }
  if (settings.editorTheme && availableEditorThemes().some((x) => x.id === settings.editorTheme))
    editorAPI.monaco.editor.setTheme(settings.editorTheme);
}
function availableEditorThemes() {
  return contributions.flatMap((e) =>
    e.assets
      .map((a, i) => (a.kind === "theme" ? { id: assetId(e, i), name: a.name } : null))
      .filter(Boolean),
  );
}
async function selectImportedTheme(id) {
  if (!id) {
    settings.editorTheme = "";
    editorAPI?.setTheme(settings.theme);
    settingsSave();
    return;
  }
  if (!availableEditorThemes().some((t) => t.id === id)) return;
  await ensureEditor();
  settings.editorTheme = id;
  editorAPI.monaco.editor.setTheme(id);
  settingsSave();
  notify("Applied imported editor theme");
}
async function importContribution(file, idHint) {
  if (!native) throw Error("Extension import requires native VEKT");
  const entry = await inspectContribution(file);
  if (idHint) entry.id = idHint;
  const iconAsset = entry.assets.find((a) => a.kind === "iconTheme");
  if (iconAsset) {
    const data = { name: iconAsset.name, manifest: iconAsset.manifest };
    await saveIconTheme(entry.id, data);
    iconThemes.set(entry.id, data);
    delete iconAsset.manifest;
  }
  const next = [...contributions.filter((x) => x.id !== entry.id), entry];
  saveContributions(localStorage, next);
  contributions.splice(0, contributions.length, ...next);
  await ensureEditor();
  registerAllContributions();
  const i = entry.assets.findIndex((a) => a.kind === "theme");
  if (i >= 0) await selectImportedTheme(assetId(entry, i));
  else if (iconAsset) {
    settings.icons = iconKey(entry.id);
    settingsSave();
    renderTabs();
  }
  notify(
    `Loaded ${entry.assets.length} supported asset(s) from ${entry.name}. No extension code executed.`,
  );
  if (view === "Extensions") renderSide();
  return true;
}
async function removeContribution(id) {
  const next = contributions.filter((x) => x.id !== id);
  saveContributions(localStorage, next);
  if (iconThemes.delete(id)) {
    deleteIconTheme(id).catch(() => {});
    if (settings.icons === iconKey(id)) {
      settings.icons = defaults.icons;
      settingsSave();
    }
  }
  contributions.splice(0, contributions.length, ...next);
  if (!availableEditorThemes().some((t) => t.id === settings.editorTheme)) {
    settings.editorTheme = "";
    editorAPI?.setTheme(settings.theme);
    settingsSave();
  }
  registerAllContributions();
  renderSide();
}
/** The status bar line reads like "rust-analyzer: not running · JSON: ready". */
function setServerStatus(languageId, label, state) {
  const text = String(state || "");
  // A working server does not need a permanent line, but the user has to be
  // able to tell it is there. Every server therefore keeps its entry, and the
  // bar lists a server as soon as it is asked for anything at all; a failure
  // replaces the state so the reason stays visible.
  void languageId;
  serverStates[label] = `${label}: ${text || "idle"}`;
  const line = Object.values(serverStates).filter(Boolean).join(" · ");
  const shown = line || "Language servers: idle";
  for (const e of document.querySelectorAll(".server-status")) {
    e.textContent = shown;
    e.title = shown;
  }
}
async function attachLanguage(f) {
  if (!native || !f?.model || isExternal(f.path)) return;
  if (!languageClients) {
    if (attachingClients) return attachingClients;
    // The manager is built from the editor API, which may still be loading.
    attachingClients = (async () => {
      await ensureEditor();
      const [{ createLanguageClients }, { SERVERS }, { listen }] = await Promise.all([
        import("./lsp-manager.js"),
        import("./lsp-servers.js"),
        import("@tauri-apps/api/event"),
      ]);
      // A second file opened while the module loads must not build a second manager.
      if (languageClients) return languageClients;
      languageClients = createLanguageClients({
        monaco: editorAPI.monaco,
        invoke,
        listen,
        status: setServerStatus,
        // Relative path in, Monaco model URI out: the same URI the editor uses.
        uriFor: (path) => editorAPI.modelUri(root, path, false).toString(),
        servers: SERVERS,
        exists: (path) => fileIndex.includes(path),
        settings: () => settings,
      });
      return languageClients;
    })();
    try {
      await attachingClients;
    } finally {
      attachingClients = null;
    }
  }
  if (opened.get(f.path) !== f) return;
  await languageClients.attach(f.model);
  extensionBridge?.activateFor(`onLanguage:${f.model.getLanguageId()}`).catch(() => {});
}
/** Restarts servers after a settings change; `keep` limits it to one language. */
async function restartLanguage(keep = "") {
  if (!native || !root) return;
  await attachLanguage([...opened.values()][0]);
  if (keep) await languageClients.stopLanguage(keep);
  else await languageClients.stopAll();
  for (const f of opened.values()) if (!keep || f.model?.getLanguageId() === keep) await attachLanguage(f);
}
/** One host per workspace; started on first need, stopped when the folder changes. */
async function loadInstalled() {
  if (!native) return [];
  return readInstalled(invoke, contributions);
}
async function ensureExtensionBridge() {
  if (!native) return null;
  if (extensionBridge) return extensionBridge;
  if (startingExtensionBridge) return startingExtensionBridge;
  startingExtensionBridge = (async () => {
    await ensureEditor();
    const [{ createExtensionBridge }, { listen }] = await Promise.all([
      import("./extensions-bridge.js"),
      import("@tauri-apps/api/event"),
    ]);
    const bridge = createExtensionBridge({
      invoke,
      listen,
      monaco: editorAPI.monaco,
      ui: extensionUi(),
    });
    // A failed read must not stop the bridge; it simply activates nothing.
    const installed = await loadInstalled();
    for (const info of installed.ok ? installed.list : []) {
      if (!info.enabled) continue;
      const entry = await invoke("extensions_entry", { id: info.id }).catch(() => null);
      if (!entry) continue;
      await bridge.load(info, entry.folder, entry.manifest, extensionState(info.id));
      addManifestCommands(entry.manifest);
    }
    await bridge.start({ settings, event: "onStartupFinished" });
    extensionBridge = bridge;
    refreshExtensionCommands();
    return bridge;
  })().finally(() => {
    startingExtensionBridge = null;
  });
  return startingExtensionBridge;
}
let startingExtensionBridge = null;
function extensionState(id) {
  try {
    return JSON.parse(localStorage.getItem(`vekt.extstate.v1.${id}`) || "{}");
  } catch {
    return {};
  }
}
/** Manifest commands show up in the palette even before the extension is active. */
function addManifestCommands(manifest) {
  for (const command of manifest?.contributes?.commands || []) {
    if (!extensionCommands.some((c) => c.id === command.command))
      extensionCommands.push({ id: command.command, title: command.title || command.command });
  }
}
function refreshExtensionCommands() {
  for (const [command, owner] of extensionBridge?.commandList() || []) {
    if (extensionCommands.some((c) => c.id === command)) continue;
    const manifest = extensionBridge.descriptors().find((d) => d.id === owner)?.manifest;
    const title = manifest?.contributes?.commands?.find((c) => c.command === command)?.title;
    extensionCommands.push({ id: command, title: title || command });
  }
  renderStatusItems();
}
async function runExtensionCommand(id) {
  const bridge = await ensureExtensionBridge();
  if (!bridge) return;
  await bridge.activateFor(`onCommand:${id}`);
  const result = await bridge.executeCommand(id, []);
  if (result !== null && result !== undefined) notify(typeof result === "string" ? result : "Command finished");
}
function extensionPageOptions() {
  return {
    loadInstalled: async () => {
      const result = await loadInstalled();
      if (!result.ok) return result;
      return { ok: true, list: dedupeInstalled([...result.list, ...contributions]) };
    },
    getManifest: async (id) => (await invoke("extensions_entry", { id })).manifest,
    install: async (file, item) => {
      if (native && await installExtensionPackage(file)) return;
      await importContribution(file, item.id);
    },
    confirmUninstall: (info) => askConfirm(
      `Uninstall ${info.displayName || info.id}?`,
      "Its files are removed and it stops running.",
      "Uninstall",
      true,
    ),
    uninstall: async (info) => {
      await invoke("extensions_uninstall", { id: info.id });
      await extensionBridge?.unload(info.id);
    },
    setEnabled: async (info, enabled) => {
      if (!canManageInstalled(info)) return;
      await invoke("extensions_set_enabled", { id: info.id, enabled });
      if (!extensionBridge) return;
      if (!enabled) await extensionBridge.unload(info.id);
      else {
        const entry = await invoke("extensions_entry", { id: info.id });
        await extensionBridge.load(info, entry.folder, entry.manifest, extensionState(info.id));
      }
    },
    onError: fail,
  };
}
function renderMarketplace(host, tools) {
  marketAbort?.abort();
  marketAbort = new AbortController();
  tools.append(ib("download", "Import VSIX / theme", () => $("#import-file").click()));
  extensionList = renderExtensionsPage(host, {
    ...extensionPageOptions(),
    signal: marketAbort.signal,
    initialQuery: marketQuery,
    onQuery: (query) => { marketQuery = query; },
    onOpenDetail: (item) => showExtensionDetail(item),
    getSelectedId: () => (extensionDetailOpen ? extensionDetailItem?.id : null),
  });
}
/** What extensions may ask of the workbench; every call goes through here. */
function extensionUi() {
  return {
    status: notify,
    refreshCommands: refreshExtensionCommands,
    message(kind, message) {
      if (kind === "error") fail(Error(message));
      else notify(message);
    },
    /** Returns the chosen index, or null when dismissed. */
    async quickPick(items, placeHolder) {
      const labels = (items || []).map((item) => item.label);
      const dialog = new Promise((resolve) => {
        const d = el("dialog", "vekt-modal");
        const form = el("form");
        form.method = "dialog";
        form.append(el("h2", "", placeHolder || "Choose"));
        const select = el("select");
        for (const label of labels) {
          const option = el("option", "", label);
          option.value = label;
          select.append(option);
        }
        form.append(select);
        const actions = el("div", "vekt-modal-actions");
        const cancel = el("button", "", "Cancel");
        cancel.value = "cancel";
        const ok = el("button", "primary", "Select");
        ok.value = "ok";
        actions.append(cancel, ok);
        form.append(actions);
        d.append(form);
        d.addEventListener("close", () => {
          const picked = d.returnValue === "ok" ? select.value : null;
          d.remove();
          resolve(picked);
        });
        d.addEventListener("keydown", (event) => event.stopPropagation());
        document.body.append(d);
        d.showModal();
        select.focus();
      });
      const picked = await dialog;
      return picked === null ? null : labels.indexOf(picked);
    },
    async inputBox({ prompt, value }) {
      return modalDialog({ title: prompt || "Enter a value", value: value || "", ok: "OK" });
    },
    setStatusItem({ id, text, tooltip, command, visible }) {
      extensionItems.set(id, { id, text, tooltip, command, visible });
      renderStatusItems();
    },
    removeStatusItem(id) {
      extensionItems.delete(id);
      renderStatusItems();
    },
    appendOutput(name, text) {
      log(`[${name}] ${String(text).trimEnd()}`);
    },
    clearOutput(name) {
      log(`[${name}] cleared`);
    },
    showOutput() {
      showPanel("Output");
    },
    setDiagnostics(owner, entries) {
      for (const model of editorAPI.monaco.editor.getModels()) {
        const hit = entries.find((entry) => entry.uri === model.uri.toString());
        editorAPI.monaco.editor.setModelMarkers(
          model,
          `extension:${owner}`,
          (hit?.diagnostics || []).map((d) => ({
            startLineNumber: d.range.start.line + 1,
            startColumn: d.range.start.character + 1,
            endLineNumber: d.range.end.line + 1,
            endColumn: d.range.end.character + 1,
            message: d.message,
            severity: { 0: 8, 1: 4, 2: 2, 3: 1 }[d.severity] ?? 4,
            source: d.source,
          })),
        );
      }
    },
    async applyEdits(uri, edits) {
      const model = editorAPI.monaco.editor.getModel(editorAPI.monaco.Uri.parse(uri));
      if (!model) return false;
      model.pushEditOperations(
        [],
        edits.map((e) => ({
          range: {
            startLineNumber: e.range.start.line + 1,
            startColumn: e.range.start.character + 1,
            endLineNumber: e.range.end.line + 1,
            endColumn: e.range.end.character + 1,
          },
          text: e.newText,
        })),
        () => null,
      );
      markDirtyForModel(model);
      return true;
    },
    async applyWorkspaceEdits(edits) {
      for (const entry of edits || []) await extensionUi().applyEdits(entry.uri, entry.edits);
      return true;
    },
    async openDocument(uri) {
      const found = [...opened.values()].find((f) => f.model?.uri.toString() === uri);
      if (!found) return null;
      return {
        uri,
        languageId: found.model.getLanguageId(),
        version: found.model.getVersionId(),
        text: found.model.getValue(),
      };
    },
  };
}
function renderStatusItems() {
  const host = $("#ext-status");
  if (!host) return;
  clear(host);
  for (const item of extensionItems.values()) {
    if (!item.visible || !item.text) continue;
    const b = button(String(item.text), () => item.command && runExtensionCommand(item.command));
    b.title = item.tooltip || "";
    b.className = "ext-item";
    host.append(b);
  }
}
/** An extension edited the editor, so the tab is now unsaved. */
function markDirtyForModel(model) {
  const found = [...opened.values()].find((f) => f.model === model);
  if (!found) return;
  found.dirty = true;
  syncDirty(found.path);
}
let commands = [
  ["File: Open Folder", chooseFolder, ""],
  ["File: New File", () => newEntry(false), ""],
  ["File: New Folder", () => newEntry(true), ""],
  ["File: Save", save, "Ctrl+S"],
  ["File: Save All", saveAll, "Ctrl+Shift+S"],
  ["File: Close Editor", () => closeTab(active), "Ctrl+W"],
  ["View: Explorer", () => setView("Explorer"), "Ctrl+Shift+E"],
  ["View: Search", () => setView("Search"), "Ctrl+Shift+F"],
  ["View: Source Control", () => setView("Source Control"), "Ctrl+Shift+G"],
  ["View: Toggle Sidebar", toggleSide, "Ctrl+B"],
  ["View: Toggle Panel", togglePanel, "Ctrl+J"],
  ["View: Toggle Outline", toggleOutline, ""],
  ["View: Split Editor", split, "Ctrl+\\"],
  ...shellProfiles.map((p) => ["Terminal: New " + p.label, () => newTerminal(p.id), ""]),
  ["Run: Run Active File", runActive, "F5"],
  ["Editor: Find", () => editor?.trigger("vekt", "actions.find", null), "Ctrl+F"],
  [
    "Editor: Replace",
    () => editor?.trigger("vekt", "editor.action.startFindReplaceAction", null),
    "Ctrl+H",
  ],
  [
    "Editor: Format Document",
    () => editor?.trigger("vekt", "editor.action.formatDocument", null),
    "Shift+Alt+F",
  ],
  ["Editor: Go to Line", () => editor?.trigger("vekt", "editor.action.gotoLine", null), "Ctrl+G"],
  ["Preferences: Settings", () => setView("Settings"), "Ctrl+,"],
  ["Extensions: Import VSIX / theme", () => $("#import-file").click(), ""],
  ["View: Codemonkey", toggleAgent, "Ctrl+Shift+K"],
  ...extensionCommands.map((command) => [
    `Extension: ${command.title}`,
    () => runExtensionCommand(command.id),
    "",
  ]),
  ["File: Open File", chooseFiles, "Ctrl+O"],
  ...Object.keys(themes).map((t) => ["Theme: " + t, () => setTheme(t), ""]),
];
// Any OpenRouter id works, because the sidecar passes unknown ids through, so
// the picker is a list of suggestions rather than a closed set.
const CODEMONKEY_DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1017";

/** Codemonkey: the panel, its sidecar, and the commands the two share. */
async function ensureAgent() {
  if (!native) return null;
  if (agentClient) return agentClient;
  if (startingAgent) return startingAgent;
  startingAgent = (async () => {
    const { createAgentClient } = await import("./agent-client.js");
    const { listen } = await import("@tauri-apps/api/event");
    // The panel highlights code and draws diffs with Monaco, which is only
    // loaded once a file has been opened. With no folder open, load it first.
    await ensureEditor();
    agentModels = await invoke("ai_agent_models").catch(() => []);
    const chosen = settings["ai.codemonkeyModel"] || CODEMONKEY_DEFAULT_MODEL;
    if (!agentPanel) {
      const { createAgentPanel } = await import("./agent-panel.js");
      agentPanel = createAgentPanel({
        el,
        icon,
        monaco: editorAPI.monaco,
        models: agentModels,
        model: chosen,
        onCommand: agentCommand,
      });
      $("#editor-group").after(agentPanel.root);
      document.addEventListener("keydown", (event) => {
        if (!event.defaultPrevented && event.key === "Escape" && agentPanel?.visible) agentPanel.hide();
      });
    }
    agentClient = createAgentClient({
      invoke,
      listen,
      workspace: root,
      onChange: ({ running }) => agentPanel?.setRunning(running),
    });
    agentPanel.setClient(agentClient);
    await agentClient.start(chosen);
    return agentClient;
  })().finally(() => {
    startingAgent = null;
  });
  return startingAgent;
}
let startingAgent = null;
// Register only native drop paths using the same scoped reader as the viewer.
async function readDroppedAttachment(path) {
  const [entry] = await invoke("external_open", { paths: [path] });
  if (!entry?.key) throw new Error("Drop a readable file.");
  const bytes = await invoke("file_bytes", { path: entry.key });
  return new File([new Uint8Array(bytes)], path.split(/[\\/]/).pop());
}

async function agentCommand(action, value, attachments) {
  const client = await ensureAgent();
  if (!client) return;
  if (action === "send") return client.prompt(value, attachments);
  else if (action === "stop") await client.abort();
  else if (action === "undo") await client.undo();
  else if (action === "new-session") await client.newSession();
  // The panel's own close button and Escape hide it without going through
  // toggleAgent, so the toggle buttons have to be told here.
  else if (action === "closed") syncCodemonkeyToggles();
  else if (action === "model") {
    settings["ai.codemonkeyModel"] = value;
    settingsSave();
    await client.setModel(value);
  }
}
// Both Codemonkey buttons (the title bar one and the activity bar one) show the
// same state, so whichever way the panel opens or closes they update together.
function syncCodemonkeyToggles() {
  const open = !!agentPanel?.visible;
  for (const b of [$("#title-codemonkey"), $("#activity .agent-toggle")]) {
    if (!b) continue;
    b.classList.toggle("active", open);
    b.setAttribute("aria-pressed", String(open));
  }
}
async function toggleAgent() {
  const client = await ensureAgent();
  if (!client) return;
  if (!agentModels.length)
    notify("Add an OpenRouter key in Settings > AI to use Codemonkey");
  agentPanel.toggle();
  activity();
  syncCodemonkeyToggles();
  persistSession();
}
function toggleSide() {
  let hide = !$("#sidebar").hidden;
  $("#sidebar").hidden = hide;
  $("#side-resize").hidden = hide;
  persistSession();
}
function toggleOutline() {
  $("#outline").hidden = !$("#outline").hidden;
  renderOutline();
  persistSession();
}
const menuDefs = {
  File: [0, 1, 2, 3, 4, 5, 22],
  Edit: [16, 17, 18, 19],
  Selection: [16, 19],
  Go: [19],
  View: [6, 7, 8, 9, 10, 11, 12],
  Run: [15],
  Terminal: [
    ...commands.flatMap(([name], i) => (name.startsWith("Terminal: New ") ? [i] : [])),
    10,
  ],
  Help: [20, 21],
};
function setupMenu() {
  for (let [name, inds] of Object.entries(menuDefs)) {
    let b = button(name, () => {
      let r = b.getBoundingClientRect();
      showMenu(
        r.left,
        r.bottom,
        inds.map((i) => commands[i]),
      );
    });
    $("#menubar").append(b);
  }
}
function showMenu(x, y, items) {
  let m = $("#menu");
  clear(m);
  m.setAttribute("role", "menu");
  for (let item of items) {
    if (!item) {
      let sep = el("div", "menu-separator");
      sep.setAttribute("role", "separator");
      m.append(sep);
      continue;
    }
    let [name, fn, key, disabled] = item;
    let b = button(name, () => {
      m.hidden = true;
      return fn();
    });
    b.setAttribute("role", "menuitem");
    b.disabled = !!disabled;
    if (key) b.append(el("kbd", "", key));
    m.append(b);
  }
  m.hidden = false;
  m.style.left = Math.max(4, Math.min(x, innerWidth - m.offsetWidth - 4)) + "px";
  m.style.top = Math.max(4, Math.min(y, innerHeight - m.offsetHeight - 4)) + "px";
  clearTimeout(menuTimer);
  menuTimer = setTimeout(
    () => document.addEventListener("pointerdown", closeMenu, { once: true }),
    0,
  );
  m.querySelector("button:not(:disabled)")?.focus({ preventScroll: true });
}
function closeMenu(e) {
  if (!$("#menu").contains(e.target)) $("#menu").hidden = true;
  else document.addEventListener("pointerdown", closeMenu, { once: true });
}
function wireEditorMenu(instance) {
  if (!instance.onContextMenu) return;
  const openContext = (x, y) => {
    const items = [];
    for (const group of editorMenuGroups) {
      if (items.length) items.push(null);
      for (const [name, id, key] of group)
        items.push([
          name,
          () => {
            if (id === "vekt.palette") return showPalette(">");
            instance.focus();
            return instance.getAction(id)?.run();
          },
          key,
          !actionEnabled(instance, id),
        ]);
    }
    showMenu(x, y, items);
  };
  instance.onContextMenu((e) => {
    e.event.preventDefault();
    e.event.stopPropagation();
    openContext(
      e.event.posx ?? e.event.browserEvent.clientX,
      e.event.posy ?? e.event.browserEvent.clientY,
    );
  });
  instance.onKeyDown?.((e) => {
    if (e.browserEvent.shiftKey && e.browserEvent.key === "F10") {
      e.preventDefault();
      e.stopPropagation();
      const p = instance.getScrolledVisiblePosition(instance.getPosition()),
        r = instance.getDomNode().getBoundingClientRect();
      openContext(r.left + (p?.left || 0), r.top + (p?.top || 0) + (p?.height || 20));
    }
  });
}
$("#menu").addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    $("#menu").hidden = true;
    editor?.focus();
    return;
  }
  if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
  e.preventDefault();
  const rows = [...$("#menu").querySelectorAll("button:not(:disabled)")];
  const i = rows.indexOf(document.activeElement);
  rows[(i + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]?.focus();
});
function showPalette(mode = "") {
  let d = $("#palette");
  if (!d.open) d.showModal();
  let input = $("#palette-input");
  input.value = mode;
  input.focus();
  paletteRender();
}
function paletteRender() {
  let q = $("#palette-input").value.trim(),
    isCommand = q.startsWith(">"),
    term = (isCommand ? q.slice(1) : q).trim().toLowerCase();
  paletteItems = (
    isCommand
      ? commands
      : root
        ? fileIndex.map((p) => [p, () => openFile(p), ""])
        : [
            ["Open Folder", chooseFolder, ""],
            ["Open File", chooseFiles, "Ctrl+O"],
          ]
  )
    .filter(([s]) => s.toLowerCase().includes(term))
    .slice(0, 80);
  paletteIndex = 0;
  paintPalette();
}
function paintPalette() {
  let h = $("#palette-results");
  clear(h);
  for (let [i, [name, fn, key]] of paletteItems.entries()) {
    let b = button(name, () => {
      $("#palette").close();
      return fn();
    });
    b.className = i === paletteIndex ? "chosen" : "";
    if (key) b.append(el("small", "", key));
    h.append(b);
  }
  h.children[paletteIndex]?.scrollIntoView({ block: "nearest" });
}
$("#palette-input").oninput = paletteRender;
$("#palette-input").onkeydown = (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    paletteIndex = Math.max(
      0,
      Math.min(paletteItems.length - 1, paletteIndex + (e.key === "ArrowDown" ? 1 : -1)),
    );
    paintPalette();
  } else if (e.key === "Enter") {
    e.preventDefault();
    const cmd = paletteItems[paletteIndex];
    if (cmd) {
      $("#palette").close();
      Promise.resolve().then(cmd[1]).catch(fail);
    }
  }
};
function bind(sel, fn) {
  $(sel).onclick = () => Promise.resolve().then(fn).catch(fail);
}
bind("#run-active", runActive);
bind("#nav-back", () => navigateHistory(-1));
bind("#nav-forward", () => navigateHistory(1));
bind("#quick", () => showPalette());
bind("#title-codemonkey", () => toggleAgent());
bind("#layout-left", toggleSide);
bind("#layout-bottom", togglePanel);
bind("#layout-right", toggleOutline);
bind("#split", split);
bind("#close-split", closeSplit);
bind("#branch", () => setView("Source Control"));
bind("#status-problems", () => showPanel("Problems"));
bind("#theme-status", () => showPalette(">theme"));
bind("#settings-status", () => setView("Settings"));
bind("#editor-more", () => showPalette(">editor"));
bind("#language", async () => {
  if (!editorAPI || !active) return;
  const m = opened.get(active)?.model;
  if (!m) return;
  let names = editorAPI.monaco.languages
    .getLanguages()
    .map((x) => x.id)
    .sort();
  let chosen = await modalDialog({
    title: "Change language mode",
    choices: names,
    value: m.getLanguageId(),
    ok: "Change",
  });
  if (names.includes(chosen)) {
    languageClients?.detach(m).catch(fail);
    editorAPI.monaco.editor.setModelLanguage(m, chosen);
    editorAPI.enhanceLanguage?.(chosen).catch((e) => console.warn(e));
    attachLanguage(opened.get(active));
    $("#language").textContent = chosen;
  }
});
$("#import-file").onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    if (native && /\.vsix$/i.test(file.name) && (await installExtensionPackage(file))) return;
    await importContribution(file);
  } catch (error) {
    fail(error);
  }
};
/** A VSIX with code becomes a registered extension; a theme-only one is data. */
async function installExtensionPackage(file) {
  const path = file.path;
  const invokeNativeInstall = nativeInstallInvoker(invoke, contributions, removeContribution);
  try {
    // A package downloaded from the registry only exists in memory, so the
    // bytes go to the installer; a file the user picked is used in place.
    const info = path
      ? await invokeNativeInstall("extensions_install", { vsixPath: path })
      : await invokeNativeInstall("extensions_install_bytes", {
          fileName: file.name,
          bytes: Array.from(new Uint8Array(await file.arrayBuffer())),
        });
    if (info === null) return false;
    notify(`Installed ${info.displayName} ${info.version}`);
    const entry = await invoke("extensions_entry", { id: info.id });
    const bridge = await ensureExtensionBridge();
    await bridge.load(info, entry.folder, entry.manifest, extensionState(info.id));
    addManifestCommands(entry.manifest);
    refreshExtensionCommands();
    renderSide().catch(fail);
    return true;
  } catch (error) {
    // A theme package carries no code, so only a rejected manifest falls back to the theme path.
    if (shouldFallBackToThemeContribution(error?.message || String(error))) return false;
    throw error;
  }
}
function resize(handle, axis, property, lo, hi, calc) {
  $(handle).onpointerdown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    let h = $(handle);
    h.setPointerCapture(e.pointerId);
    document.body.style.cursor = axis === "x" ? "col-resize" : "row-resize";
    h.onpointermove = (ev) => {
      let value = Math.max(lo, Math.min(hi, calc(ev)));
      document.documentElement.style.setProperty(property, value + "px");
      if (axis === "x") sideWidth = value;
      else panelHeight = value;
    };
    h.onpointerup = h.onpointercancel = () => {
      h.onpointermove = null;
      document.body.style.cursor = "";
      persistSession();
    };
  };
}
resize("#side-resize", "x", "--sidebar-width", 170, 450, (e) => e.clientX - 40);
resize("#panel-resize", "y", "--panel-height", 120, 650, (e) => innerHeight - 22 - e.clientY);
window.addEventListener(
  "keydown",
  (e) => {
    if ($("#palette").open || document.querySelector("dialog[open]")) return;
    if (
      e.key === "F2" &&
      selectedTree &&
      view === "Explorer" &&
      !isExternal(selectedTree) &&
      e.target?.closest?.("#side-content .tree-row")
    ) {
      e.preventDefault();
      renameEntry(selectedTree).catch(fail);
      return;
    }
    if (e.key === "Escape" && settingsOpen) {
      hideSettings();
      return;
    }
    if (e.key === "Escape" && extensionDetailOpen) {
      hideExtensionDetail({ focusEditor: true });
      return;
    }
    let mod = e.ctrlKey || e.metaKey,
      k = e.key.toLowerCase(),
      fn;
    if (mod && e.shiftKey && k === "p") fn = () => showPalette(">");
    else if (mod && k === "o") fn = chooseFiles;
    else if (mod && k === "p") fn = () => showPalette();
    else if (mod && e.shiftKey && k === "s") fn = saveAll;
    else if (mod && k === "s") fn = save;
    else if (mod && k === "w") fn = () => (settingsOpen ? hideSettings() : extensionDetailOpen ? hideExtensionDetail({ focusEditor: true }) : closeTab(active));
    else if (mod && k === "b") fn = toggleSide;
    else if (mod && k === "j") fn = togglePanel;
    else if (mod && k === "\\") fn = split;
    else if (mod && e.shiftKey && k === "e") fn = () => setView("Explorer");
    else if (mod && e.shiftKey && k === "f") fn = () => setView("Search");
    else if (mod && e.shiftKey && k === "g") fn = () => setView("Source Control");
    else if (mod && e.shiftKey && k === "x") fn = () => setView("Extensions");
    else if (mod && e.shiftKey && k === "k") fn = toggleAgent;
    else if (mod && k === "`") fn = () => showPanel("Terminal");
    else if (mod && k === ",") fn = () => setView("Settings");
    else if (k === "f5") fn = runActive;
    else if (!mod && !e.altKey && extensionKeys.has(k) && e.key.length === 1) {
      const command = extensionKeys.get(k);
      fn = () => runExtensionCommand(command);
    }
    if (fn) {
      e.preventDefault();
      Promise.resolve().then(fn).catch(fail);
    }
  },
  true,
);
window.addEventListener("beforeunload", (e) => {
  persistSession();
  if (!closing && dirtyFiles()) {
    e.preventDefault();
    e.returnValue = "";
  }
});
async function init() {
  hydrateIcons();
  if (fim) {
    const pill = $("#fim-status");
    pill.hidden = false;
    pill.onclick = () => {
      showSettings();
      const section = $("#fim-settings").closest(".settings-group");
      const links = [...document.querySelectorAll(".settings-link")];
      links.find((link) => link.textContent === "AI / Autocomplete")?.click();
      section.scrollIntoView({ block: "start" });
      $("#fim-enabled").focus({ preventScroll: true });
    };
    fim.subscribe((state) => {
      pill.textContent = "FIM: " + fimLabel(state, true);
      pill.classList.toggle("ready", state.ready && !state.error);
      pill.title = state.error || "Local ghost completion · Open settings";
    });
    void fim.init();
  }
  setupMenu();
  setTheme(settings.theme, { preserveEditor: true });
  activity();
  updateHistory();
  setupNative().catch(fail);
  await restoreIconThemes();
  if (settings.icons === "Material") await loadMaterial();
  await loadShells();
  // Menus address commands by index, so keep the two existing slots and
  // append any extra shells at the end.
  const slots = commands.flatMap(([name], i) => (name.startsWith("Terminal: New ") ? [i] : []));
  slots.forEach((slot, n) => {
    const p = shellProfiles[Math.min(n, shellProfiles.length - 1)];
    commands[slot] = ["Terminal: New " + p.label, () => newTerminal(p.id), ""];
  });
  for (const p of shellProfiles.slice(slots.length))
    commands.push(["Terminal: New " + p.label, () => newTerminal(p.id), ""]);
  renderPanel();
  $("#status-message").textContent = nativeOrDemo;
  renderPanel();
  if (demo) {
    root = "C:\\Projects\\atlas";
    fileIndex = Object.keys(demoFiles);
    folders = new Set(["src", "src/utils", "hardware"]);
    $("#quick-label").textContent = "atlas";
    for (let p of ["src/app.ts", "src/config.ts"])
      opened.set(p, {
        path: p,
        content: demoFiles[p],
        original: demoFiles[p],
        dirty: false,
      });
    await openFile("src/main.ts");
    $("#outline").hidden = false;
    renderOutline();
    $("#status-message").textContent = nativeOrDemo;
  } else {
    welcome();
    await renderSide();
    $("#panel").hidden = $("#panel-resize").hidden = true;
    await restoreSession();
  }
}
init().catch(fail);
