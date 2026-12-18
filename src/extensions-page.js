import {
  downloadContribution, fetchChangelog, fetchDetail, fetchIcon, fetchReadme,
  manifestContributions, searchRegistryPage, supportInfo,
} from "./marketplace.js";

const pageSize = 30;
const fallbackMessages = new Set([
  "The extension's publisher, name or version is not valid.",
  "Extension manifest is too large.",
]);

function errorText(error) {
  return String(error?.message ?? error ?? "Unknown error");
}

export function shouldFallBackToThemeContribution(message) {
  return fallbackMessages.has(errorText(message));
}

export function nativeInstallInvoker(invoke, legacy, removeContribution) {
  return async function invokeNativeInstall(command, args) {
    if (command !== "extensions_install" && command !== "extensions_install_bytes")
      throw Error("Unexpected native install command");
    let info;
    try {
      info = await invoke(command, args);
    } catch (error) {
      if (shouldFallBackToThemeContribution(error)) return null;
      throw error;
    }
    const id = typeof info?.id === "string" ? info.id : "";
    if (!id) throw Error("Native install returned no extension id");
    const duplicates = new Set(legacy.filter((entry) => typeof entry?.id === "string" &&
      entry.id.toLowerCase() === id.toLowerCase()).map((entry) => entry.id));
    for (const duplicate of duplicates) await removeContribution(duplicate);
    return info;
  };
}

export function canManageInstalled(info) {
  return typeof info?.id === "string" && Boolean(info.id.trim()) &&
    typeof info.enabled === "boolean";
}

function preferredRecord(info) {
  return canManageInstalled(info) && typeof info.version === "string" && Boolean(info.version.trim());
}

export function dedupeInstalled(list) {
  const result = [], positions = new Map();
  for (const info of list) {
    if (!info || typeof info !== "object" || Array.isArray(info)) {
      result.push({});
      continue;
    }
    const id = typeof info.id === "string" ? info.id.trim().toLowerCase() : "";
    if (!id) {
      result.push(info);
      continue;
    }
    if (!positions.has(id)) {
      positions.set(id, result.length);
      result.push(info);
    } else {
      const index = positions.get(id);
      if (preferredRecord(info) && !preferredRecord(result[index])) result[index] = info;
    }
  }
  return result;
}

export async function readInstalled(invoke, legacy = []) {
  try {
    const list = await invoke("extensions_list");
    if (!Array.isArray(list)) throw Error("Invalid installed extension list");
    return { ok: true, list: dedupeInstalled([...list, ...legacy]) };
  } catch (error) {
    return { ok: false, error: errorText(error) };
  }
}

export function installedListState(result) {
  if (!result?.ok || !Array.isArray(result.list)) return "error";
  return result.list.length === 0 ? "empty" : "ready";
}

function element(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function control(text, action, className = "ext-button") {
  const node = element("button", className, text);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

function string(value, fallback = "") {
  return typeof value === "string" && value.trim() ? value : fallback;
}

function installedItem(info) {
  const id = string(info.id);
  const split = id.indexOf(".");
  const namespace = string(info.publisher, split > 0 ? id.slice(0, split) : "");
  const name = split > 0 ? id.slice(split + 1) : string(info.name);
  return {
    id, namespace, name,
    title: string(info.displayName, string(info.name, id || "Unnamed extension")),
    description: string(info.description),
    version: string(info.version),
    downloads: info.downloadCount ?? info.downloads,
    icon: string(info.icon),
    installed: info,
  };
}

function byId(list, id) {
  if (!id) return undefined;
  return list.find((info) => typeof info.id === "string" &&
    info.id.toLowerCase() === id.toLowerCase());
}

function downloads(value) {
  return Number.isFinite(value)
    ? Intl.NumberFormat("en", { notation: "compact" }).format(value) + " downloads"
    : "Downloads unavailable";
}

function safeLink(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value.replace(/^git\+/, ""));
    return ["https:", "http:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function externalLink(href, title) {
  const a = element("a", "", title);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

const allowedMarkdownTags = new Set([
  "A", "B", "BLOCKQUOTE", "BR", "CODE", "DEL", "DIV", "EM", "H1", "H2", "H3",
  "H4", "H5", "H6", "HR", "I", "LI", "OL", "P", "PRE", "S", "SPAN", "STRONG",
  "TABLE", "TBODY", "TD", "TH", "THEAD", "TR", "UL",
]);

/**
 * Registry READMEs are written for a web page, so they carry raw HTML around
 * their headings and badges. The renderer above only speaks markdown, and a tag
 * left in place would surface as its own source text, so tags are removed here
 * first: links and images keep their readable part, everything else goes.
 */
export function stripHtmlFromMarkdown(source) {
  return String(source ?? "")
    // A link keeps its label. An image is dropped whole: a README's images are
    // logos and badges whose alt text usually repeats the heading below them.
    .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, "$1")
    .replace(/<img\b[^>]*>/gi, "")
    // Line breaks and rules are the two tags with a markdown equivalent worth keeping.
    .replace(/<br\s*\/?>/gi, "\n")
    // A heading tag already states its level, so it becomes a markdown heading
    // rather than a bare line break, which would flatten the document.
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, body) =>
      "\n" + "#".repeat(Number(level)) + " " + body.trim() + "\n")
    .replace(/<hr\s*\/?>/gi, "\n\n---\n\n")
    .replace(/<\/?(p|div|h[1-6]|li|tr|table|thead|tbody|section|details|summary|picture|figure|center)\b[^>]*>/gi, "\n")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    // Numeric entities the source may carry, since the renderer escapes its own.
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&nbsp;/gi, " ")
    .replace(/\n{3,}/g, "\n\n");
}

function appendSafeMarkdown(target, source, renderMarkdown) {
  // Only the renderer's own output is parsed, so nothing from the registry is
  // ever handed to the DOM as markup.
  const template = document.createElement("template");
  template.innerHTML = renderMarkdown(stripHtmlFromMarkdown(source));
  function copy(parent, child) {
    if (child.nodeType === 3) {
      parent.append(document.createTextNode(child.textContent));
      return;
    }
    if (child.nodeType !== 1) return;
    if (child.tagName === "IMG") {
      parent.append(document.createTextNode(child.getAttribute("alt") || ""));
      return;
    }
    if (!allowedMarkdownTags.has(child.tagName)) {
      parent.append(document.createTextNode(child.textContent));
      return;
    }
    let node = element(child.tagName.toLowerCase());
    if (child.tagName === "A") {
      const href = safeLink(child.getAttribute("href") || "");
      node = href ? externalLink(href, "") : element("span");
    }
    for (const nested of child.childNodes) copy(node, nested);
    parent.append(node);
  }
  for (const child of template.content.childNodes) copy(target, child);
}

function entries(value) {
  return Array.isArray(value) ? value.filter((x) => x && typeof x === "object") : [];
}

export function featureGroups(c = {}) {
  const groups = [
    ["Commands", entries(c.commands).map((x) => {
      const title = string(x.title);
      const id = string(x.command);
      return title && id ? title + " (" + id + ")" : title || id;
    })],
    ["Languages", entries(c.languages).map((x) => string(x.id))],
    ["Color themes", entries(c.themes).map((x) => string(x.label, string(x.id)))],
    ["Icon themes", entries(c.iconThemes).map((x) => string(x.label, string(x.id)))],
    ["Snippets", entries(c.snippets).map((x) => [string(x.language), string(x.path)].filter(Boolean).join(" · "))],
    ["Configuration", (Array.isArray(c.configuration) ? c.configuration : [c.configuration])
      .flatMap((x) => x?.properties && typeof x.properties === "object" ? Object.keys(x.properties) : [])],
  ];
  return groups.map(([label, values]) => [label, [...new Set(values.filter(Boolean))]])
    .filter(([, values]) => values.length);
}

function renderFeatures(target, manifest) {
  const groups = featureGroups(manifest);
  if (!groups.length) target.append(element("p", "ext-note", "No listed features."));
  for (const [label, values] of groups) {
    const section = element("section", "ext-feature-group");
    const list = element("ul");
    for (const value of values) list.append(element("li", "", value));
    section.append(element("h4", "", label), list);
    target.append(section);
  }
}

function tabs(labels, selected, select, name) {
  const bar = element("div", "ext-tabs");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", name);
  for (const label of labels) {
    const tab = control(label, () => select(label), "ext-tab");
    tab.setAttribute("aria-pressed", String(selected === label));
    bar.append(tab);
  }
  return bar;
}

function note(parent, message, retry, error) {
  const box = element("div", "ext-note");
  const text = element("p", "", message);
  if (error) text.title = errorText(error);
  if (retry) {
    text.setAttribute("role", "alert");
    box.append(text, control("Retry", retry));
  } else box.append(text);
  parent.append(box);
}

function badge() {
  const node = element("span", "ext-meta", "Checking support…");
  return node;
}

function applyBadge(node, contributions, error, id) {
  if (error) {
    node.className = "ext-meta";
    node.textContent = "Could not read manifest";
    node.title = errorText(error);
    return;
  }
  const info = supportInfo(contributions, id);
  node.className = "ext-badge";
  node.textContent = info.label;
  node.title = info.reason;
}

function iconBox() {
  const box = element("div", "ext-icon", "◇");
  box.setAttribute("aria-hidden", "true");
  return box;
}

export function renderExtensionsPage(host, options) {
  const {
    signal, fetcher = fetch, loadInstalled, getManifest, install, uninstall, setEnabled,
    confirmUninstall = async () => true, onError = () => {}, onQuery = () => {},
    initialQuery = "",
  } = options;

  const root = element("section", "ext-page");
  root.setAttribute("aria-label", "Extensions");
  root.tabIndex = -1;
  host.append(root);
  let tab = initialQuery.trim() ? "Search" : "Installed";
  let query = initialQuery, offset = 0, selected = null, section = "README";
  let controller, timer, observer, actionControl, disposed = false;
  let iconUrls = [];

  function cancel() {
    clearTimeout(timer);
    controller?.abort();
    for (const url of iconUrls) URL.revokeObjectURL(url);
    iconUrls = [];
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancel();
    actionControl?.abort();
    observer?.disconnect();
    signal?.removeEventListener("abort", dispose);
  }

  signal?.addEventListener("abort", dispose, { once: true });
  observer = new MutationObserver(() => {
    if (!root.isConnected) dispose();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  if (signal?.aborted) dispose();

  function begin() {
    cancel();
    controller = new AbortController();
    return controller.signal;
  }

  // Rendering cancels its own fetches, which is correct: the data belongs to the
  // view it was loaded for. A user action is not view data. An install that is
  // still downloading must survive a repaint of the list it was started from,
  // so actions carry a signal that only disposal aborts.
  function actionSignal() {
    if (!actionControl || actionControl.signal.aborted) actionControl = new AbortController();
    return actionControl.signal;
  }

  function active(s) {
    return !disposed && !s.aborted && root.isConnected;
  }

  async function populateIcon(box, item, s) {
    try {
      const blob = await fetchIcon(item, { signal: s, fetcher });
      if (!blob || !active(s)) return;
      const url = URL.createObjectURL(blob);
      iconUrls.push(url);
      const img = element("img");
      img.alt = "";
      img.src = url;
      img.addEventListener("load", () => {
        if (active(s)) box.replaceChildren(img);
      }, { once: true });
    } catch {
      // The fallback remains visible when an icon is missing or unreadable.
    }
  }

  async function contributionsFor(item, s) {
    if (canManageInstalled(item.installed)) {
      const manifest = await getManifest(item.installed.id);
      s.throwIfAborted();
      return manifestContributions(item, { manifest, signal: s, fetcher });
    }
    return manifestContributions(item, { signal: s, fetcher });
  }

  function populateBadge(node, item, s) {
    contributionsFor(item, s).then((c) => {
      if (active(s)) applyBadge(node, c, null, item.id);
    }).catch((error) => {
      if (active(s)) applyBadge(node, null, error, item.id);
    });
  }

  async function installedResult() {
    try {
      return await loadInstalled();
    } catch (error) {
      return { ok: false, error: errorText(error) };
    }
  }

  function runAction(button, label, action, s) {
    if (disposed || !root.isConnected) return;
    button.disabled = true;
    button.textContent = label;
    Promise.resolve().then(() => action()).then(() => {
      if (!disposed && root.isConnected) render();
    }).catch((error) => {
      // A repaint is not a reason to hide a failure: the user asked for this
      // action and it did not happen, so it must be reported either way.
      if (disposed || error?.name === "AbortError") return;
      onError(error);
      if (root.isConnected) render();
    });
  }

  function actions(item, state, s, detail = false) {
    const group = element("div", "ext-actions");
    const info = item.installed;
    if (state === "error") {
      const btn = control("Install status unavailable", () => {});
      btn.disabled = true;
      group.append(btn);
      return group;
    }
    if (info) {
      if (!canManageInstalled(info)) {
        group.append(element("span", "ext-note", "Installed · Read only"));
        return group;
      }
      if (!detail) {
        const installedButton = control("Installed", () => {});
        installedButton.disabled = true;
        group.append(installedButton);
      } else {
        const remove = control("Uninstall", async () => {
          remove.disabled = true;
          try {
            const confirmed = await confirmUninstall(info);
            if (!active(s)) return;
            if (!confirmed) {
              remove.disabled = false;
              return;
            }
            runAction(remove, "Uninstalling…", () => uninstall(info), s);
          } catch (error) {
            if (active(s)) {
              onError(error);
              remove.disabled = false;
            }
          }
        });
        group.append(remove);
      }
      if (tab === "Installed" || detail) {
        const toggle = control(info.enabled ? "Disable" : "Enable", () => {
          runAction(toggle, info.enabled ? "Disabling…" : "Enabling…",
            () => setEnabled(info, !info.enabled), s);
        });
        group.append(toggle);
      }
      return group;
    }
    const add = control("Install", () => {
      const live = actionSignal();
      runAction(add, "Installing…", async () => {
        const file = await downloadContribution(item, { signal: live, fetcher });
        live.throwIfAborted();
        await install(file, item);
      }, live);
    });
    group.append(add);
    return group;
  }

  function openDetail(item) {
    selected = item;
    section = "README";
    render();
    root.querySelector(".ext-back")?.focus();
  }

  function row(item, state, s) {
    const article = element("article", "ext-row");
    const main = control("", () => openDetail(item), "ext-row-main");
    const icon = iconBox(), info = element("span", "ext-row-info");
    const title = element("strong", "ext-title", item.title);
    title.title = item.title;
    const meta = element("span", "ext-meta",
      [item.namespace || "Unknown publisher", item.version || "Version unavailable", downloads(item.downloads)].join(" · "));
    const desc = element("span", "ext-description", item.description || "No description");
    desc.title = item.description;
    const support = badge();
    info.append(title, meta, desc, support);
    main.append(icon, info);
    article.append(main, actions(item, state, s));
    populateIcon(icon, item, s);
    populateBadge(support, item, s);
    if (item.installed && item.namespace && item.name) {
      fetchDetail(item, { signal: s, fetcher }).then((detail) => {
        if (!active(s)) return;
        meta.textContent = [item.namespace, item.version || "Version unavailable",
          downloads(detail.downloadCount ?? item.downloads)].join(" · ");
        if (!item.description && detail.description) {
          desc.textContent = detail.description;
          desc.title = detail.description;
        }
        if (!item.icon && detail.files?.icon) populateIcon(icon, { icon: detail.files.icon }, s);
      }).catch(() => {});
    }
    return article;
  }

  function changeTab(next) {
    if (tab === next && !selected) return;
    tab = next;
    offset = 0;
    selected = null;
    render();
  }

  function changeQuery(value, immediate = false) {
    query = value;
    onQuery(query);
    cancel();
    timer = setTimeout(() => {
      if (disposed) return;
      tab = "Search";
      offset = 0;
      selected = null;
      render(true);
    }, immediate ? 0 : 300);
  }

  async function renderList(s, body) {
    note(body, tab === "Installed" ? "Reading installed extensions…" : "Searching registry…");
    try {
      if (tab === "Installed") {
        const result = await installedResult();
        if (!active(s)) return;
        body.replaceChildren();
        const state = installedListState(result);
        if (state === "error") {
          note(body, "Could not read installed extensions", () => render(), result.error);
          return;
        }
        if (state === "empty") {
          note(body, "No extensions installed.");
          return;
        }
        for (const info of result.list) {
          try {
            body.append(row(installedItem(info), state, s));
          } catch (error) {
            note(body, "Could not display an installed extension", null, error);
          }
        }
        return;
      }
      const [result, installed] = await Promise.all([
        searchRegistryPage(tab === "Popular" ? "" : query, { offset, signal: s, fetcher }),
        installedResult(),
      ]);
      if (!active(s)) return;
      body.replaceChildren();
      const state = installedListState(installed);
      if (state === "error")
        note(body, "Could not read installed extensions", () => render(), installed.error);
      if (!result.items.length) note(body, "No matching extensions.");
      for (const item of result.items) {
        const info = state === "error" ? undefined : byId(installed.list, item.id);
        body.append(row({ ...item, installed: info }, state, s));
      }
      if (offset > 0 || result.hasMore) {
        const pager = element("div", "ext-pager");
        const prev = control("Previous", () => {
          offset = Math.max(0, offset - pageSize);
          render();
        });
        const next = control("Next", () => {
          offset += pageSize;
          render();
        });
        prev.disabled = offset === 0;
        next.disabled = !result.hasMore;
        pager.append(prev, element("span", "", "Page " + (offset / pageSize + 1)), next);
        body.append(pager);
      }
    } catch (error) {
      if (!active(s)) return;
      body.replaceChildren();
      note(body, tab === "Installed" ? "Could not read installed extensions" : "Registry unavailable",
        () => render(), error);
    }
  }

  function renderMetadata(column, detail, item) {
    const repo = typeof detail?.repository === "string" ? detail.repository : detail?.repository?.url;
    const link = safeLink(repo);
    const date = detail?.timestamp || detail?.publishedAt || detail?.lastUpdated;
    const parsedDate = date ? new Date(date) : null;
    const fields = [
      ["Repository", link ? externalLink(link, "Open repository") : "Unavailable"],
      ["License", string(detail?.license, "Unavailable")],
      ["Install count", Number.isFinite(detail?.downloadCount ?? item.downloads)
        ? Intl.NumberFormat("en").format(detail?.downloadCount ?? item.downloads) : "Unavailable"],
      ["Last updated", parsedDate && !Number.isNaN(parsedDate.getTime())
        ? parsedDate.toLocaleDateString("en", { dateStyle: "medium" }) : "Unavailable"],
    ];
    column.replaceChildren();
    for (const [label, value] of fields) {
      const field = element("div", "ext-field");
      field.append(element("span", "ext-meta", label),
        typeof value === "string" ? element("span", "", value) : value);
      column.append(field);
    }
  }

  async function renderDetail(s, body) {
    const item = selected;
    const header = element("div", "ext-detail-header");
    const icon = iconBox(), info = element("div", "ext-detail-info"), support = badge();
    const actionHost = element("div", "ext-detail-actions");
    info.append(element("h3", "", item.title),
      element("p", "ext-meta", [item.namespace || "Unknown publisher", item.version || "Version unavailable"].join(" · ")),
      support, actionHost);
    header.append(icon, info);
    const layout = element("div", "ext-detail-layout");
    const content = element("div", "ext-detail-content");
    const metadata = element("aside", "ext-detail-metadata");
    layout.append(content, metadata);
    body.append(header, tabs(["README", "Features", "Changelog"], section, (next) => {
      if (next === section) return;
      section = next;
      render();
    }, "Extension detail"), layout);
    note(content, "Loading " + section + "…");
    renderMetadata(metadata, null, item);
    populateIcon(icon, item, s);

    const installed = await installedResult();
    if (!active(s)) return;
    const state = installedListState(installed);
    const current = { ...item, installed: state === "error" || !item.id ? item.installed : byId(installed.list, item.id) };
    if (state === "error") note(actionHost, "Could not read installed extensions", () => render(), installed.error);
    actionHost.append(actions(current, state, s, true));

    const detailJob = fetchDetail(current, { signal: s, fetcher }).then((detail) => {
      if (!active(s)) return;
      renderMetadata(metadata, detail, current);
      if (!current.icon && detail.files?.icon) populateIcon(icon, { icon: detail.files.icon }, s);
    }).catch(() => {
      // Local extensions need not have an Open VSX entry.
    });
    const manifestJob = contributionsFor(current, s).then((c) => {
      if (active(s)) applyBadge(support, c, null, current.id);
      return { ok: true, contributions: c };
    }).catch((error) => {
      if (active(s)) applyBadge(support, null, error, current.id);
      return { ok: false, error };
    });

    try {
      if (section === "Features") {
        const result = await manifestJob;
        if (!active(s)) return;
        content.replaceChildren();
        if (result.ok) renderFeatures(content, result.contributions);
        else note(content, "Could not read extension features", () => render(), result.error);
      } else {
        const read = section === "README" ? fetchReadme : fetchChangelog;
        const text = await read(current, { signal: s, fetcher });
        if (!active(s)) return;
        content.replaceChildren();
        if (typeof text !== "string" || !text.trim()) {
          note(content, section === "README" ? "No README provided" : "No changelog provided.");
        } else {
          const { renderMarkdown } = await import("./markdown-lite.js");
          if (active(s)) appendSafeMarkdown(content, text, renderMarkdown);
        }
      }
    } catch (error) {
      if (active(s)) {
        content.replaceChildren();
        note(content, "Could not load " + section, () => render(), error);
      }
    }
    await Promise.all([detailJob, manifestJob]);
  }

  function render(focusSearch = false) {
    if (disposed) return;
    const s = begin();
    root.replaceChildren();
    if (selected) {
      const back = control("← Back", () => {
        selected = null;
        render();
        root.querySelector(".ext-search")?.focus();
      }, "ext-back");
      back.setAttribute("aria-label", "Back to extensions");
      root.append(back);
      const body = element("div", "ext-body");
      root.append(body);
      renderDetail(s, body).catch((error) => {
        if (active(s)) note(body, "Could not load extension details", () => render(), error);
      });
      return;
    }
    const header = element("div", "ext-header");
    const search = element("input", "ext-search");
    search.type = "search";
    search.placeholder = "Search extensions";
    search.setAttribute("aria-label", "Search extensions");
    search.value = query;
    search.addEventListener("input", () => changeQuery(search.value));
    search.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        changeQuery(search.value, true);
      }
    });
    header.append(search, tabs(["Installed", "Search", "Popular"], tab, changeTab, "Extension filter"));
    const body = element("div", "ext-body");
    root.append(header, body);
    renderList(s, body);
    if (focusSearch) {
      search.focus();
      search.setSelectionRange?.(query.length, query.length);
    }
  }

  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && selected) {
      event.preventDefault();
      event.stopPropagation();
      selected = null;
      render();
      root.querySelector(".ext-search")?.focus();
      return;
    }
    if (selected || event.ctrlKey || event.altKey || event.metaKey ||
        event.key.length !== 1 || event.key === " " ||
        event.target.closest("input, textarea, [contenteditable]")) return;
    const search = root.querySelector(".ext-search");
    if (!search) return;
    event.preventDefault();
    search.focus();
    changeQuery(search.value += event.key);
  });

  render();
  return dispose;
}
