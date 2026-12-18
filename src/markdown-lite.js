import { Marked } from "marked";
import katex from "katex";
import hljs from "highlight.js/lib/core.js";
import javascript from "highlight.js/lib/languages/javascript.js";
import typescript from "highlight.js/lib/languages/typescript.js";
import python from "highlight.js/lib/languages/python.js";
import rust from "highlight.js/lib/languages/rust.js";
import json from "highlight.js/lib/languages/json.js";
import bash from "highlight.js/lib/languages/bash.js";
import css from "highlight.js/lib/languages/css.js";
import xml from "highlight.js/lib/languages/xml.js";
import c from "highlight.js/lib/languages/c.js";
import cpp from "highlight.js/lib/languages/cpp.js";
import go from "highlight.js/lib/languages/go.js";
import sql from "highlight.js/lib/languages/sql.js";
import yaml from "highlight.js/lib/languages/yaml.js";

for (const [name, syntax] of Object.entries({ javascript, typescript, python, rust, json, bash, css, xml, c, cpp, go, sql, yaml }))
  hljs.registerLanguage(name, syntax);

export const escapeHtml = (text) => String(text)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export function safeUrl(url) {
  try {
    const parsed = new URL(String(url));
    return ["http:", "https:"].includes(parsed.protocol);
  } catch { return false; }
}

const aliases = { js: "javascript", jsx: "javascript", ts: "typescript", tsx: "typescript", py: "python",
  rs: "rust", sh: "bash", shell: "bash", html: "xml", svg: "xml", yml: "yaml", "c++": "cpp" };

function highlight(text, lang) {
  const language = aliases[lang] || lang;
  if (!hljs.getLanguage(language) || text.length > 50000) return escapeHtml(text);
  try { return hljs.highlight(text, { language, ignoreIllegals: true }).value; }
  catch { return escapeHtml(text); }
}

export function diffHtml(text) {
  let oldLine = 1;
  let newLine = 1;
  return String(text).split("\n").map((line) => {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) { oldLine = Number(header[1]); newLine = Number(header[2]); }
    let kind = "context";
    let old = "";
    let next = "";
    if (header || /^(?:diff --git|index |--- |\+\+\+ |\\ No newline)/.test(line)) kind = "meta";
    else if (line.startsWith("+")) { kind = "added"; next = newLine++; }
    else if (line.startsWith("-")) { kind = "removed"; old = oldLine++; }
    else { old = oldLine++; next = newLine++; }
    return `<span class="md-diff-line md-${kind}" data-old="${old}" data-new="${next}">${escapeHtml(line)}</span>`;
  }).join("\n");
}

function codeBlock({ text, lang }) {
  const raw = String(text);
  const name = String(lang || "").trim().split(/\s+/)[0].toLowerCase();
  const safe = /^[a-z0-9+#_.-]{1,24}$/.test(name) ? name : "";
  const content = safe === "diff" || safe === "patch" ? diffHtml(raw) : highlight(raw, safe);
  return `<div class="md-code-block"><div class="md-code-header"><span>${escapeHtml(safe || "Code")}</span><button type="button" class="md-copy" aria-label="Copy code">Copy</button></div><pre class="md-code"><code>${content}</code></pre></div>`;
}

function mathHtml(text, displayMode) {
  try {
    return katex.renderToString(text, { displayMode, trust: false, throwOnError: true,
      strict: "ignore", maxExpand: 500, maxSize: 10, output: "htmlAndMathml" });
  } catch {
    return `<span class="md-math-error" title="Invalid TeX">${escapeHtml(text)}</span>`;
  }
}

// Marked isolates fences and code spans before these math tokenizers. Only
// completed delimiters are accepted, and raw HTML never reaches the DOM.
function mathExtension(name, level, pattern, start, displayMode) {
  return {
    name, level, start,
    tokenizer(src) {
      const match = pattern.exec(src);
      if (!match) return;
      return { type: name, raw: match[0], text: match[1] ?? match[2] };
    },
    renderer(token) { return mathHtml(token.text, displayMode); },
  };
}

const parser = new Marked({ gfm: true, breaks: false });
parser.use({
  extensions: [
    mathExtension("displayMath", "block", /^(?: {0,3}\$\$([\s\S]+?)\$\$| {0,3}\\\[([\s\S]+?)\\\])(?:[ \t]*(?:\n|$))/, (src) => src.search(/(?:^|\n) {0,3}(?:\$\$|\\\[)/), true),
    mathExtension("inlineMath", "inline", /^(?:\\\(([^\n]+?)\\\)|\$(?!\$|\s)((?:\\\$|[^$\n])+?)(?<!\s)\$(?!\$|\d))/, (src) => src.search(/\\\(|\$/), false),
  ],
  renderer: {
    // Marked splits a line that holds a tag into separate block tokens, which
    // leaves the plain text around it outside any paragraph, so the pieces are
    // gathered into one and only then escaped. The tags themselves are never
    // rendered, so nothing a model writes can inject markup.
    html({ text, block }) {
      const escaped = escapeHtml(text);
      const onlyTags = /^(?:\s*<[^>]*>)+\s*$/.test(text);
      return block && !onlyTags ? `<p>${escaped}</p>` : escaped;
    },
    code: codeBlock,
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens);
      return safeUrl(href) ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label;
    },
    image({ text }) { return escapeHtml(text); },
  },
});

export function renderMarkdown(source) {
  const text = String(source ?? "").replace(/\0/g, "\uFFFD");
  try {
    return parser.parse(text).replace(/<table>/g, '<div class="md-table-scroll"><table>').replace(/<\/table>/g, "</table></div>");
  } catch {
    return `<p>${escapeHtml(text)}</p>`;
  }
}
