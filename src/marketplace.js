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
export async function searchRegistry(query, { signal, fetcher = fetch } = {}) {
  const url = new URL("/api/-/search", origin);
  url.searchParams.set("query", query.trim());
  url.searchParams.set("size", "30");
  url.searchParams.set("sortBy", query.trim() ? "relevance" : "downloadCount");
  url.searchParams.set("sortOrder", "desc");
  const r = await fetcher(url.href, { signal });
  if (!r.ok) throw Error(`Registry request failed (${r.status})`);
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
