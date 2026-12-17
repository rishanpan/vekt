// A small markdown renderer for the Codemonkey transcript. It produces HTML for
// a fixed set of elements and escapes everything else, so a reply from the
// model can never inject markup, script or an unsafe link.
//
// Order matters here: links and inline code are lifted into placeholders before
// escaping, so their own markup survives while everything around them is
// escaped. Emphasis is applied to the escaped text and only ever reads quotes
// written by this file, never by the model.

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

/** Escapes text and turns the model's **bold** and *italic* marks into tags. */
function emphasize(escaped) {
  return escaped
    .replace(/\*\*([^*]+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\s][^*]*?)\*/g, "$1<em>$2</em>");
}

function inline(text) {
  const held = [];
  const hold = (html) => {
    held.push(html);
    return `\u0000${held.length - 1}\u0000`;
  };
  let work = String(text);
  work = work.replace(/`([^`]+)`/g, (_, code) => hold(`<code>${escapeHtml(code)}</code>`));
  work = work.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => hold(link(label, url)));
  work = work.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/gi, (_, lead, url) => `${lead}${hold(link(url, url))}`);
  let html = emphasize(escapeHtml(work));
  // A fence that opened a code block must not be read as emphasis, so the
  // placeholders are restored last and cannot be matched by the patterns above.
  return html.replace(/\u0000(\d+)\u0000/g, (_, index) => held[Number(index)]);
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
export function renderMarkdown(source) {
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
      index += 1;
      out.push(
        `<pre class="md-code"${lang ? ` data-lang="${escapeHtml(lang)}"` : ""}><code>${escapeHtml(body.join("\n"))}</code></pre>`,
      );
      continue;
    }

    if (!line.trim()) {
      index += 1;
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
      out.push(`<blockquote>${inline(quote.join(" "))}</blockquote>`);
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
      !/^\s{0,3}>\s?/.test(lines[index])
    ) {
      paragraph.push(lines[index]);
      index += 1;
    }
    out.push(`<p>${inline(paragraph.join(" "))}</p>`);
  }
  return out.join("");
}

export { escapeHtml, safeUrl };
