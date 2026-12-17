// Persist only declarative, validated assets. Never run VSIX entry points.
const KEY = "vekt.contributions.v1",
  MAX_STORE = 1_500_000;
const color = (x) => typeof x === "string" && /^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(x);
const cleanName = (x) =>
  String(x || "Imported")
    .replace(/[\x00-\x1f]/g, "")
    .slice(0, 120);
const simpleScope = (x) => typeof x === "string" && /^[\w.-]{1,140}$/.test(x);
export function cleanTheme(data, name) {
  if (!data || !Array.isArray(data.tokenColors)) return null;
  const rules = [];
  for (const group of data.tokenColors.slice(0, 3000)) {
    if (!group || !group.settings) continue;
    const scopes = Array.isArray(group.scope)
      ? group.scope
      : typeof group.scope === "string"
        ? group.scope.split(",")
        : [];
    const { foreground, fontStyle } = group.settings;
    for (const scope of scopes) {
      if (rules.length >= 8000) break;
      if (!simpleScope(String(scope).trim())) continue;
      if (!color(foreground) && !fontStyle) continue;
      const rule = { token: String(scope).trim() };
      if (color(foreground)) rule.foreground = foreground.slice(1, 7);
      if (typeof fontStyle === "string")
        rule.fontStyle = fontStyle
          .split(/\s+/)
          .filter((s) => ["italic", "bold", "underline", "strikethrough"].includes(s))
          .join(" ");
      rules.push(rule);
    }
  }
  const colors = Object.fromEntries(
    Object.entries(data.colors || {}).filter(([k, v]) => /^[\w.]{1,120}$/.test(k) && color(v)),
  );
  if (!rules.length && !Object.keys(colors).length) return null;
  return {
    kind: "theme",
    name: cleanName(name),
    base: data.type === "light" ? "vs" : "vs-dark",
    rules,
    colors,
  };
}
export function cleanSnippets(data, name, language) {
  if (!data || typeof data !== "object" || !simpleScope(language)) return null;
  const items = [];
  for (const [n, s] of Object.entries(data).slice(0, 3000)) {
    if (
      !s ||
      !(typeof s.prefix === "string" || Array.isArray(s.prefix)) ||
      !(typeof s.body === "string" || Array.isArray(s.body))
    )
      continue;
    const body = Array.isArray(s.body) ? s.body.join("\n") : s.body;
    if (body.length > 20000) continue;
    for (const prefix of Array.isArray(s.prefix) ? s.prefix : [s.prefix])
      if (
        typeof prefix === "string" &&
        prefix.length > 0 &&
        prefix.length <= 150 &&
        items.length < 3000
      )
        items.push({ name: cleanName(n), prefix, body });
  }
  return items.length ? { kind: "snippets", name: cleanName(name), language, items } : null;
}
export function loadContributions(storage) {
  try {
    const raw = storage.getItem(KEY);
    if (!raw || raw.length > MAX_STORE) return [];
    const data = JSON.parse(raw);
    return Array.isArray(data)
      ? data.filter(
          (x) =>
            x &&
            typeof x.id === "string" &&
            Array.isArray(x.assets) &&
            x.assets.every((a) => a && ["theme", "snippets", "iconTheme"].includes(a.kind)),
        )
      : [];
  } catch {
    return [];
  }
}
export function saveContributions(storage, entries) {
  const text = JSON.stringify(entries);
  if (text.length > MAX_STORE)
    throw Error("Local contribution storage is full; remove a loaded extension first");
  storage.setItem(KEY, text);
}
export async function inspectContribution(file) {
  if (file.size > 20 * 1024 * 1024) throw Error("Import limit: 20 MiB");
  let assets = [],
    id,
    name;
  if (/\.json$/i.test(file.name)) {
    id = "local:" + file.name;
    name = file.name;
    const theme = cleanTheme(JSON.parse(await file.text()), name.replace(/\.json$/i, ""));
    if (theme) assets.push(theme);
  } else {
    const { unzipSync, strFromU8 } = await import("fflate");
    let total = 0;
    const archive = unzipSync(new Uint8Array(await file.arrayBuffer()), {
      filter: (f) => {
        total += f.originalSize;
        if (total > 30 * 1024 * 1024) throw Error("Expanded archive exceeds 30 MiB");
        return (
          f.name === "extension/package.json" ||
          /\.json$/i.test(f.name) ||
          /\.(svg|png|jpe?g)$/i.test(f.name)
        );
      },
    });
    const read = (p) => {
      const relative = String(p || "").replace(/^\.\//, "");
      if (relative.split("/").includes("..") || !relative) return null;
      const data = archive["extension/" + relative];
      return data ? JSON.parse(strFromU8(data)) : null;
    };
    const manifest = read("package.json");
    if (!manifest || typeof manifest.name !== "string") throw Error("Invalid VSIX manifest");
    id = cleanName((manifest.publisher || "local") + "." + manifest.name);
    name = cleanName(manifest.displayName || manifest.name);
    for (const t of (manifest.contributes?.themes || []).slice(0, 50)) {
      const data = read(t.path);
      if (data && !data.type && t.uiTheme) data.type = t.uiTheme === "vs" ? "light" : "dark";
      const a = cleanTheme(data, t.label || name);
      if (a) assets.push(a);
    }
    const iconTheme = extractIconTheme(archive, manifest, strFromU8);
    if (iconTheme)
      assets.push({ kind: "iconTheme", name: iconTheme.label, manifest: iconTheme.manifest });
    for (const s of (manifest.contributes?.snippets || []).slice(0, 100)) {
      const a = cleanSnippets(read(s.path), name + " · " + s.language, s.language);
      if (a) assets.push(a);
    }
  }
  if (!assets.length)
    throw Error("No supported theme or snippet assets. Executable extensions are not supported.");
  return { id, name, assets };
}
export function defineContributionTheme(monaco, themeId, a) {
  monaco.editor.defineTheme(themeId, {
    base: a.base,
    inherit: true,
    rules: a.rules,
    colors: Object.fromEntries(
      Object.entries(a.colors).filter(
        ([k]) => k.startsWith("editor") || k.startsWith("diffEditor"),
      ),
    ),
  });
}
export function registerSnippets(monaco, a) {
  if (!monaco.languages.getLanguages().some((x) => x.id === a.language)) return null;
  return monaco.languages.registerCompletionItemProvider(a.language, {
    provideCompletionItems(model, pos) {
      const word = model.getWordUntilPosition(pos);
      return {
        suggestions: a.items.map((x) => ({
          label: x.prefix,
          kind: monaco.languages.CompletionItemKind.Snippet,
          insertText: x.body,
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          detail: x.name,
          range: {
            startLineNumber: pos.lineNumber,
            endLineNumber: pos.lineNumber,
            startColumn: word.startColumn,
            endColumn: word.endColumn,
          },
        })),
      };
    },
  });
}

// Icon themes: only the icon theme JSON and the SVG/PNG images it references are read.
const ICON_DB = "vekt-icon-themes";
function iconDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(ICON_DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("themes");
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function iconDbOp(mode, fn) {
  const db = await iconDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("themes", mode);
    const req = fn(tx.objectStore("themes"));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
  });
}
export const saveIconTheme = (id, data) => iconDbOp("readwrite", (s) => s.put(data, id));
export const loadIconTheme = (id) => iconDbOp("readonly", (s) => s.get(id));
export const deleteIconTheme = (id) => iconDbOp("readwrite", (s) => s.delete(id));

const normPath = (p) => {
  const out = [];
  for (const part of p.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
};
const b64 = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
// Returns { label, manifest } with iconPaths replaced by data URLs, or null.
export function extractIconTheme(archive, manifest, strFromU8) {
  const t = (manifest.contributes?.iconThemes || [])[0];
  if (!t || !t.path) return null;
  const themePath = normPath("extension/" + String(t.path).replace(/^\.\//, ""));
  const raw = archive[themePath];
  if (!raw) return null;
  let data;
  try {
    data = JSON.parse(strFromU8(raw));
  } catch {
    return null;
  }
  if (!data || typeof data.iconDefinitions !== "object") return null;
  const dir = themePath.split("/").slice(0, -1).join("/");
  const defs = {};
  let count = 0;
  for (const [id, def] of Object.entries(data.iconDefinitions).slice(0, 4000)) {
    const rel = def && typeof def.iconPath === "string" ? def.iconPath : null;
    if (!rel) continue;
    const p = normPath(dir + "/" + rel);
    const bytes = archive[p];
    if (!bytes || bytes.length > 200_000) continue;
    const mime = /\.png$/i.test(p)
      ? "image/png"
      : /\.jpe?g$/i.test(p)
        ? "image/jpeg"
        : /\.svg$/i.test(p)
          ? "image/svg+xml"
          : null;
    if (!mime) continue;
    defs[id] = "data:" + mime + ";base64," + b64(bytes);
    count++;
  }
  if (!count) return null;
  const map = (o) => {
    const out = {};
    if (o && typeof o === "object")
      for (const [k, v] of Object.entries(o))
        if (typeof v === "string" && defs[v]) out[k.toLowerCase()] = v;
    return out;
  };
  const pick = (k) => (typeof data[k] === "string" && defs[data[k]] ? data[k] : undefined);
  return {
    label: cleanName(t.label || manifest.displayName || manifest.name),
    manifest: {
      iconDefinitions: defs,
      file: pick("file"),
      folder: pick("folder"),
      folderExpanded: pick("folderExpanded") || pick("folder"),
      fileExtensions: map(data.fileExtensions),
      fileNames: map(data.fileNames),
      folderNames: map(data.folderNames),
      folderNamesExpanded: map(data.folderNamesExpanded),
    },
  };
}
