import katex from "katex";

const escapeHtml = (text) =>
  String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const safeUrl = (url) => /^https?:\/\//i.test(String(url).trim());

const link = (label, url) =>
  safeUrl(url)
    ? `<a href="${escapeHtml(String(url).trim())}" rel="noreferrer noopener" target="_blank">${escapeHtml(label)}</a>`
    : escapeHtml(label);

function emphasize(escaped) {
  return escaped
    .replace(/\*\*([^*]+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\s][^*]*?)\*/g, "$1<em>$2</em>");
}

function escapedAt(text, index) {
  let count = 0;
  while (index > 0 && text[--index] === "\\") count += 1;
  return count % 2 === 1;
}

function boundary(char) {
  return !char || /[\s\p{P}]/u.test(char);
}

export function mathAt(text, start) {
  if (escapedAt(text, start)) return null;
  let open, close, displayMode;
  if (text.startsWith("$$", start)) {
    open = close = "$$";
    displayMode = true;
  } else if (text.startsWith("\\[", start)) {
    open = "\\[";
    close = "\\]";
    displayMode = true;
  } else if (text.startsWith("\\(", start)) {
    open = "\\(";
    close = "\\)";
    displayMode = false;
  } else if (text[start] === "$" && text[start - 1] !== "$" && boundary(text[start - 1])) {
    open = close = "$";
    displayMode = false;
  } else return null;

  const from = start + open.length;
  for (let at = from; at < text.length; at += 1) {
    if (!displayMode && text[at] === "\n") return null;
    if (!text.startsWith(close, at) || escapedAt(text, at)) continue;
    if (open === "$" && (text[at - 1] === "$" || text[at + 1] === "$" || !boundary(text[at + 1]))) {
      return null;
    }
    const tex = text.slice(from, at);
    if (!tex.trim()) return null;
    return { tex, displayMode, end: at + close.length };
  }
  return null;
}

export function renderMath(tex, displayMode, render = katex.renderToString) {
  const escaped = escapeHtml(tex);
  const fallback = `<span class="md-math-fallback">${escaped}</span>`;
  try {
    // TeX needs its original operators and alignment characters. KaTeX escapes
    // its output; untrusted commands are disabled, and only the fallback uses
    // the already HTML-escaped source.
    const html = render(tex, { displayMode, throwOnError: false, strict: false, trust: false, maxExpand: 1000, maxSize: 50 });
    return html && !/class="katex-error"/.test(html) ? html : fallback;
  } catch {
    return fallback;
  }
}

export function inline(text) {
  const held = [];
  const hold = (html) => {
    held.push(html);
    return `\u0000${held.length - 1}\u0000`;
  };
  const source = String(text).replace(/\u0000/g, "\ufffd");
  let work = "";
  for (let at = 0; at < source.length;) {
    const rest = source.slice(at);
    const code = /^`([^`]+)`/.exec(rest);
    const explicit = source[at] === "[" && /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(rest);
    const bare = (at === 0 || /[\s(]/.test(source[at - 1])) && /^https?:\/\/[^\s<)]+/i.exec(rest);
    const math = mathAt(source, at);
    if (code) {
      work += hold(`<code>${escapeHtml(code[1].replace(/\n/g, " "))}</code>`);
      at += code[0].length;
    } else if (explicit) {
      work += hold(link(explicit[1].replace(/\n/g, " "), explicit[2]));
      at += explicit[0].length;
    } else if (bare) {
      work += hold(link(bare[0], bare[0]));
      at += bare[0].length;
    } else if (math) {
      work += hold(renderMath(math.tex, math.displayMode));
      at = math.end;
    } else {
      work += source[at++];
    }
  }
  // Restore only the fragments generated above, after escaping and emphasis.
  return emphasize(escapeHtml(work.replace(/\n/g, " ")))
    .replace(/\u0000(\d+)\u0000/g, (_, index) => held[Number(index)] ?? "");
}

export function tableCells(line) {
  const text = String(line ?? "").trim();
  const cells = [];
  let cell = "";
  let pipes = 0;
  let first = false;
  let last = false;
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === "\\" && text[at + 1] === "|" && !escapedAt(text, at)) {
      cell += "|";
      at += 1;
    } else if (text[at] === "|" && !escapedAt(text, at)) {
      if (at === 0) first = true;
      if (at === text.length - 1) last = true;
      pipes += 1;
      cells.push(cell.trim());
      cell = "";
    } else cell += text[at];
  }
  if (!pipes) return null;
  cells.push(cell.trim());
  if (first) cells.shift();
  if (last) cells.pop();
  return cells.length ? cells : null;
}

export function tableAt(lines, index) {
  const line = String(lines[index] ?? "");
  if (/^\s{0,3}(```|~~~|>|#{1,6}\s)/.test(line) || listPattern.test(line)) return null;
  const header = tableCells(line);
  if (!header) return null;
  const separator = tableCells(lines[index + 1]) || (header.length === 1 ? [String(lines[index + 1] ?? "").trim()] : null);
  if (!separator || separator.length !== header.length || !separator.every((cell) => /^:?-{2,}:?$/.test(cell))) return null;
  const align = separator.map((cell) => cell.endsWith(":") ? (cell.startsWith(":") ? "center" : "right") : "left");
  return { header, align };
}

function tableRow(cells, align, tag) {
  return "<tr>" + align.map((value, i) =>
    `<${tag} class="md-align-${value}">${inline(cells[i] ?? "")}</${tag}>`
  ).join("") + "</tr>";
}

export function diffKind(line) {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "context";
}

export function renderDiff(source) {
  return source.split("\n").map((line) =>
    `<span class="md-diff-${diffKind(line)}">${escapeHtml(line)}</span>`
  ).join("\n");
}

/**
 * Kept for callers that render a diff on its own. It shares the escaping and the
 * class names of renderDiff, but also tracks the old and new line numbers so a
 * caller can label a gutter.
 */
export function diffHtml(text) {
  let oldLine = 1;
  let newLine = 1;
  return String(text).split("\n").map((line) => {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
    }
    let kind = "context";
    let old = "";
    let next = "";
    if (header || /^(?:diff --git|index |--- |\+\+\+ |\\ No newline)/.test(line)) kind = "meta";
    else if (line.startsWith("+")) {
      kind = "add";
      next = newLine++;
    } else if (line.startsWith("-")) {
      kind = "del";
      old = oldLine++;
    } else {
      old = oldLine++;
      next = newLine++;
    }
    return `<span class="md-diff-${kind}" data-old="${old}" data-new="${next}">${escapeHtml(line)}</span>`;
  }).join("\n");
}

const languageOf = (info) => {
  const name = String(info || "").trim().split(/\s+/)[0];
  return /^[a-z0-9+#_.-]{1,24}$/i.test(name) ? name : "";
};

const listPattern = /^\s*([-*+]|\d+[.)])\s+/;

/**
 * Renders markdown to HTML. A fence without its closing marker runs to the end
 * of the text, because dropping the tail would hide the part being read.
 */
export function renderMarkdown(source, fences = null) {
  const lines = String(source ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];

    const fence = /^\s{0,3}(```|~~~)(.*)$/.exec(line);
    if (fence) {
      const marker = fence[1];
      const lang = languageOf(fence[2]);
      const body = [];
      index += 1;
      while (index < lines.length && !lines[index].trimStart().startsWith(marker)) {
        body.push(lines[index]);
        index += 1;
      }
      const closed = index < lines.length;
      const raw = body.join("\n");
      fences?.push({ raw, lang, closed });
      index += 1;
      out.push(
        `<pre class="md-code"${lang ? ` data-lang="${escapeHtml(lang)}"` : ""}><code>${lang.toLowerCase() === "diff" ? renderDiff(raw) : escapeHtml(raw)}</code></pre>`,
      );
      continue;
    }

    if (!line.trim()) {
      index += 1;
      continue;
    }

    const displayText = line.trimStart();
    if (displayText.startsWith("$$") || displayText.startsWith("\\[")) {
      const remaining = [displayText, ...lines.slice(index + 1)].join("\n");
      const math = mathAt(remaining, 0);
      if (math?.displayMode) {
        const nextBreak = remaining.indexOf("\n", math.end);
        const endOfLine = nextBreak < 0 ? remaining.length : nextBreak;
        if (!remaining.slice(math.end, endOfLine).trim()) {
          out.push(`<div class="md-math-display">${renderMath(math.tex, true)}</div>`);
          index += remaining.slice(0, math.end).split("\n").length;
          continue;
        }
      }
    }

    const table = tableAt(lines, index);
    if (table) {
      index += 2;
      const rows = [];
      while (index < lines.length && lines[index].trim()) {
        if (/^\s{0,3}(```|~~~|>|#{1,6}\s)/.test(lines[index]) || listPattern.test(lines[index]) || tableAt(lines, index)) break;
        const cells = tableCells(lines[index]);
        if (!cells) break;
        rows.push(tableRow(cells, table.align, "td"));
        index += 1;
      }
      out.push(`<div class="md-table-wrap"><table><thead>${tableRow(table.header, table.align, "th")}</thead><tbody>${rows.join("")}</tbody></table></div>`);
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      index += 1;
      continue;
    }

    if (/^\s{0,3}>\s?/.test(line)) {
      const quote = [];
      while (index < lines.length && /^\s{0,3}>\s?/.test(lines[index])) {
        quote.push(lines[index].replace(/^\s{0,3}>\s?/, ""));
        index += 1;
      }
      out.push(`<blockquote>${inline(quote.join("\n"))}</blockquote>`);
      continue;
    }

    if (listPattern.test(line)) {
      const tag = /^\s*\d/.test(line) ? "ol" : "ul";
      const items = [];
      while (index < lines.length && (listPattern.test(lines[index]) || !lines[index].trim())) {
        const item = lines[index];
        if (!item.trim()) {
          index += 1;
          continue;
        }
        const indent = item.match(/^\s*/)[0].length;
        const body = item.replace(listPattern, "");
        // Two spaces or more of indent makes the item a child of the one before.
        if (indent >= 2 && items.length) items.at(-1).children.push(body);
        else items.push({ text: body, children: [] });
        index += 1;
      }
      const rows = items.map((item) => {
        const children = item.children.length
          ? `<${tag}>${item.children.map((child) => `<li>${inline(child)}</li>`).join("")}</${tag}>`
          : "";
        return `<li>${inline(item.text)}${children}</li>`;
      });
      out.push(`<${tag}>${rows.join("")}</${tag}>`);
      continue;
    }

    const paragraph = [];
    while (
      index < lines.length &&
      lines[index].trim() &&
      !/^\s{0,3}(```|~~~)/.test(lines[index]) &&
      !/^#{1,6}\s+/.test(lines[index]) &&
      !listPattern.test(lines[index]) &&
      !/^\s{0,3}>\s?/.test(lines[index]) &&
      (paragraph.length === 0 || (!tableAt(lines, index) && !/^\s*(?:\$\$|\\\[)/.test(lines[index])))
    ) {
      paragraph.push(lines[index]);
      index += 1;
    }
    out.push(`<p>${inline(paragraph.join("\n"))}</p>`);
  }
  return out.join("");
}

export function splitStreamingText(source, streaming) {
  const text = String(source ?? "");
  const end = streaming ? text.lastIndexOf("\n") + 1 : text.length;
  return { stable: text.slice(0, end), tail: text.slice(end) };
}

export { escapeHtml, safeUrl };

export function canHighlight(fence, streaming, used) {
  return used < 30 && (!streaming || fence.closed) &&
    Boolean(fence.lang && fence.raw && fence.lang.toLowerCase() !== "diff") &&
    fence.raw.split("\n").length <= 400;
}

export async function copyCode(raw, clipboard = globalThis.navigator?.clipboard, doc = globalThis.document) {
  try {
    await clipboard.writeText(raw);
    return true;
  } catch {
    // Older webviews may allow only the selection-based clipboard operation.
  }
  let field;
  const active = doc?.activeElement;
  try {
    field = doc.createElement("textarea");
    field.className = "md-copy-buffer";
    field.value = raw;
    field.readOnly = true;
    doc.body.append(field);
    field.select();
    field.setSelectionRange(0, raw.length);
    return doc.execCommand("copy") === true;
  } catch {
    return false;
  } finally {
    field?.remove();
    active?.focus?.({ preventScroll: true });
  }
}

export function wireCopyButton(button, raw, copy = copyCode, defer = setTimeout, cancel = clearTimeout) {
  let timer;
  let attempt = 0;
  button.type = "button";
  button.textContent = "Copy";
  button.setAttribute("aria-label", "Copy code");
  button.setAttribute("aria-live", "polite");
  button.addEventListener("click", async () => {
    const current = ++attempt;
    cancel(timer);
    let ok = false;
    try {
      ok = await copy(raw);
    } catch {
      // Rejected clipboard requests are shown as failures.
    }
    if (current !== attempt) return;
    button.textContent = ok ? "Copied" : "Copy failed";
    if (ok) timer = defer(() => {
      button.textContent = "Copy";
    }, 1200);
  });
}

function collectColorizedLines(node, classes, lines) {
  if (node.nodeType === 3) {
    const line = lines.at(-1);
    const previous = line.at(-1);
    if (previous && previous.classes.join(" ") === classes.join(" ")) previous.text += node.textContent;
    else line.push({ text: node.textContent, classes });
    return;
  }
  if (node.nodeType !== 1) return;
  if (node.localName === "br") {
    lines.push([]);
    return;
  }
  if (node.localName !== "span") throw new Error("Unexpected token element");
  const own = (node.getAttribute("class") || "").split(/\s+/).filter((value) => /^mtk(?:\d+|[ibus])$/.test(value));
  for (const child of node.childNodes) collectColorizedLines(child, [...classes, ...own], lines);
}

export function colorizedFragment(raw, html, doc) {
  const template = doc.createElement("template");
  template.innerHTML = html;
  const lines = [[]];
  for (const child of template.content.childNodes) collectColorizedLines(child, [], lines);
  if (lines.at(-1).length === 0) lines.pop();
  const source = raw.split("\n");
  if (lines.length !== source.length) return null;
  const fragment = doc.createDocumentFragment();
  const normalized = (text) => text.replace(/[\u00a0\t]/g, " ");
  for (let i = 0; i < source.length; i += 1) {
    if (i) fragment.append(doc.createTextNode("\n"));
    if (!source[i] && lines[i].every((part) => !part.text.trim())) continue;
    let offset = 0;
    for (const token of lines[i]) {
      const text = source[i].slice(offset, offset + token.text.length);
      if (normalized(text) !== normalized(token.text)) return null;
      offset += text.length;
      const span = doc.createElement("span");
      span.className = token.classes.join(" ");
      span.textContent = text;
      fragment.append(span);
    }
    if (offset !== source[i].length) return null;
  }
  return fragment;
}

export async function applyHighlight(code, raw, job) {
  try {
    const html = await job;
    if (!html) return false;
    const tokens = colorizedFragment(raw, html, code.ownerDocument);
    if (!tokens || !tokens.childNodes.length || [...tokens.childNodes].map((node) => node.textContent).join("") !== raw) return false;
    code.replaceChildren(tokens);
    return true;
  } catch {
    return false;
  }
}

function decorateFence(pre, fence) {
  const doc = pre.ownerDocument;
  const wrapper = doc.createElement("div");
  wrapper.className = "md-fence";
  const header = doc.createElement("div");
  header.className = "md-fence-head";
  const language = doc.createElement("span");
  language.textContent = fence.lang || "Text";
  const button = doc.createElement("button");
  button.className = "md-copy";
  wireCopyButton(button, fence.raw);
  header.append(language, button);
  pre.replaceWith(wrapper);
  wrapper.append(header, pre);
  return { ...fence, wrapper, code: pre.querySelector("code"), attempted: false };
}

export function paintMarkdown(body, state, source, streaming, budget, colorize, fallback) {
  const { stable, tail } = splitStreamingText(source, streaming);
  if (state.stable !== stable) {
    const fences = [];
    const previous = state.fences || [];
    body.innerHTML = renderMarkdown(stable, fences);
    state.fences = [...body.querySelectorAll("pre.md-code")].map((pre, index) => {
      const fence = fences[index];
      const old = previous[index];
      if (old && old.raw === fence.raw && old.lang === fence.lang) {
        pre.replaceWith(old.wrapper);
        old.closed = fence.closed;
        return old;
      }
      return decorateFence(pre, fence);
    });
    state.stable = stable;
    state.tail = null;
  }
  if (state.tail !== tail) {
    body.querySelector(".agent-streaming")?.remove();
    if (tail) {
      const node = body.ownerDocument.createElement("p");
      node.className = "agent-streaming";
      node.textContent = tail;
      body.append(node);
    }
    state.tail = tail;
  }
  for (const fence of state.fences || []) {
    // Colour the fence now with the built-in tokenizer; TextMate replaces it
    // below once its grammar has loaded.
    if (fallback && !fence.fallback && !(streaming && !fence.closed)) {
      fence.fallback = true;
      try {
        fallback(fence.code, fence.raw, fence.lang);
      } catch {}
    }
    if (fence.attempted || !canHighlight(fence, streaming, budget.used)) continue;
    let job;
    try {
      job = colorize(fence.raw, fence.lang);
    } catch {
      continue;
    }
    if (!job) continue;
    fence.attempted = true;
    budget.used += 1;
    void applyHighlight(fence.code, fence.raw, job);
  }
}

export function useSideBySide(width) {
  return width > 700;
}
