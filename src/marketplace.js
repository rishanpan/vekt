// Open VSX public registry; no executable VS Code extensions are loaded.
const origin = "https://open-vsx.org";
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
async function searchOnce(params, { signal, fetcher }) {
  const url = new URL("/api/-/search", origin);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set("sortOrder", "desc");
  const r = await fetcher(url.href, { signal });
  if (!r.ok) throw Error("Registry request failed (" + r.status + ")");
  const data = await r.json();
  return (data.extensions || [])
    .filter((x) => x.namespace && x.name)
    .map((x) => ({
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
    }));
}
// Empty query: Themes category plus icon themes, most downloaded first.
// Non-empty query: search the whole registry.
export async function searchRegistry(query, { signal, fetcher = fetch } = {}) {
  const q = query.trim();
  if (q)
    return searchOnce(
      { query: q, size: "30", sortBy: "relevance" },
      { signal, fetcher },
    );
  const lists = await Promise.all([
    searchOnce({ category: "Themes", size: "40", sortBy: "downloadCount" }, { signal, fetcher }),
    searchOnce({ query: "icon theme", size: "20", sortBy: "downloadCount" }, { signal, fetcher }),
  ]);
  const seen = new Map();
  for (const item of lists.flat()) if (!seen.has(item.id)) seen.set(item.id, item);
  return [...seen.values()].sort((a, b) => b.downloads - a.downloads).slice(0, 40);
}
const kindCache = new Map();
// "theme" if the manifest contributes themes or icon themes, otherwise "code".
export async function extensionKind(item, { fetcher = fetch, signal } = {}) {
  if (kindCache.has(item.id)) return kindCache.get(item.id);
  const p = (async () => {
    const r = await fetcher(
      registryUrl(
        "/api/" +
          encodeURIComponent(item.namespace) +
          "/" +
          encodeURIComponent(item.name) +
          "/" +
          "latest" +
          "/file/package.json",
      ),
      { signal },
    );
    if (!r.ok) throw Error("Cannot read extension manifest");
    const c = (await r.json()).contributes || {};
    return (Array.isArray(c.themes) && c.themes.length) ||
      (Array.isArray(c.iconThemes) && c.iconThemes.length)
      ? "theme"
      : "code";
  })();
  kindCache.set(item.id, p);
  p.catch(() => kindCache.delete(item.id));
  return p;
}
export async function downloadContribution(item, { fetcher = fetch, signal } = {}) {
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
