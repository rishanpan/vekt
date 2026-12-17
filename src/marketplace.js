const origin = "https://open-vsx.org";
const pageSize = 30;

export function registryUrl(value) {
  const url = new URL(value, origin);
  if (!(
    (url.origin === origin && url.pathname.startsWith("/api/")) ||
    (url.origin === "https://openvsxorg.blob.core.windows.net" &&
      url.pathname.startsWith("/resources/"))
  ))
    throw Error("Unsupported registry URL");
  return url.href;
}

function extensionPath(item) {
  if (!item.namespace || !item.name) throw Error("Extension identity is missing");
  return "/api/" + encodeURIComponent(item.namespace) + "/" +
    encodeURIComponent(item.name) + "/latest";
}

function normalizeItem(x) {
  return {
    id: x.namespace + "." + x.name,
    namespace: x.namespace,
    name: x.name,
    title: x.displayName || x.name,
    description: x.description || "",
    version: x.version,
    downloads: x.downloadCount || 0,
    icon: x.files?.icon,
    metadata: x.url,
    download: x.files?.download,
  };
}

export async function searchRegistryPage(query, {
  offset = 0, signal = new AbortController().signal, fetcher = fetch,
} = {}) {
  const q = query.trim();
  const url = new URL("/api/-/search", origin);
  url.searchParams.set("query", q);
  url.searchParams.set("size", String(pageSize));
  url.searchParams.set("offset", String(offset));
  url.searchParams.set("sortBy", q ? "relevance" : "downloadCount");
  url.searchParams.set("sortOrder", "desc");
  const r = await fetcher(url.href, { signal });
  if (!r.ok) throw Error("Registry request failed (" + r.status + ")");
  const data = await r.json();
  const raw = Array.isArray(data.extensions) ? data.extensions : [];
  return {
    items: raw.filter((x) => x?.namespace && x?.name).map(normalizeItem),
    hasMore: Number.isFinite(data.totalSize)
      ? offset + raw.length < data.totalSize && raw.length > 0
      : raw.length === pageSize,
  };
}

export async function searchRegistry(query, options = {}) {
  return (await searchRegistryPage(query, options)).items;
}

async function registryRequest(path, { fetcher = fetch, signal = new AbortController().signal } = {}) {
  return fetcher(registryUrl(path), { signal });
}

export async function fetchDetail(item, options = {}) {
  const r = await registryRequest(extensionPath(item), options);
  if (!r.ok) throw Error("Cannot read extension metadata (" + r.status + ")");
  return r.json();
}

async function fetchMarkdown(item, filename, options) {
  const r = await registryRequest(extensionPath(item) + "/file/" + filename, options);
  if (r.status === 404 || r.status === 204) return null;
  if (!r.ok) throw Error("Cannot read " + filename + " (" + r.status + ")");
  return r.text();
}

export function fetchReadme(item, options = {}) {
  return fetchMarkdown(item, "README.md", options);
}

export function fetchChangelog(item, options = {}) {
  return fetchMarkdown(item, "CHANGELOG.md", options);
}

export async function manifestContributions(item, options = {}) {
  let manifest = options.manifest;
  if (manifest === undefined) {
    const r = await registryRequest(extensionPath(item) + "/file/package.json", options);
    if (!r.ok) throw Error("Cannot read extension manifest (" + r.status + ")");
    manifest = await r.json();
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest))
    throw Error("Invalid extension manifest");
  const c = manifest.contributes;
  return {
    ...(c && typeof c === "object" && !Array.isArray(c) ? c : {}),
    extensionKind: manifest.extensionKind,
    // Whether the package ships code decides how far its badge can go.
    hasMain: Boolean(manifest.main || manifest.browser),
  };
}

function hasContribution(value) {
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === "object") return Object.keys(value).length > 0;
  return Boolean(value);
}

// Contribution points that need no code to be honoured, and the ones that do.
const SAFE_POINTS = ["themes", "iconThemes", "snippets", "keybindings", "commands"];
// Notebooks stay experimental rather than unsupported, so they are absent here.
const CODE_POINTS = ["webviews", "notebookRenderer", "debug", "debuggers", "task", "terminal", "sourceControl"];

export function supportInfo(contributes = {}) {
  const c = contributes || {};
  const blocked = CODE_POINTS.filter((key) => hasContribution(c[key]));
  if (blocked.length)
    return { label: "Unsupported", reason: "Needs APIs Vekt does not provide: " + blocked.join(", ") + "." };

  // Code hooks outrank the safe list, so a package that needs one is never
  // called supported just because it also ships a theme.
  const experimental = [];
  if (c.hasMain) experimental.push("runs code");
  if (Object.hasOwn(c, "program")) experimental.push("programs");
  if (Object.hasOwn(c, "notebooks")) experimental.push("notebooks");
  if (Array.isArray(c.extensionKind) && c.extensionKind.includes("workspace"))
    experimental.push("workspace extension execution");
  if (experimental.length)
    return { label: "Experimental", reason: "Experimental support: " + experimental.join(", ") + "." };

  const supported = SAFE_POINTS.filter((key) => hasContribution(c[key]));
  if (supported.length)
    return { label: "Supported", reason: "Contributes " + supported.join(", ") + "." };

  return { label: "Unsupported", reason: "No supported or experimental manifest contributions." };
}

export function classifySupport(contributes) {
  return supportInfo(contributes).label;
}

// Keep the existing consumer contract without sharing abortable requests across tabs.
export async function extensionKind(item, options = {}) {
  const c = await manifestContributions(item, options);
  return hasContribution(c.themes) || hasContribution(c.iconThemes) ? "theme" : "code";
}

export async function fetchIcon(item, options = {}) {
  if (!item.icon) return null;
  const r = await registryRequest(item.icon, options);
  if (!r.ok) throw Error("Cannot read extension icon (" + r.status + ")");
  return r.blob();
}

export async function downloadContribution(item, {
  fetcher = fetch, signal = new AbortController().signal,
} = {}) {
  let url = item.download;
  if (!url) {
    const r = await fetcher(
      registryUrl(
        item.metadata ||
          `/api/${encodeURIComponent(item.namespace)}/${encodeURIComponent(item.name)}`,
      ),
      { signal },
    );
    if (!r.ok) throw Error("Cannot read extension metadata");
    url = (await r.json()).files?.download;
  }
  if (!url) throw Error("No VSIX available");
  const r = await fetcher(registryUrl(url), { signal });
  if (!r.ok) throw Error(`Download failed (${r.status})`);
  if (Number(r.headers.get("content-length")) > 20 * 1024 * 1024)
    throw Error("VSIX exceeds 20 MiB");
  const reader = r.body?.getReader();
  let blob;
  if (reader) {
    let size = 0,
      chunks = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 20 * 1024 * 1024) {
        await reader.cancel();
        throw Error("VSIX exceeds 20 MiB");
      }
      chunks.push(value);
    }
    blob = new Blob(chunks);
  } else {
    blob = await r.blob();
    if (blob.size > 20 * 1024 * 1024) throw Error("VSIX exceeds 20 MiB");
  }
  return new File([blob], item.id + ".vsix");
}
