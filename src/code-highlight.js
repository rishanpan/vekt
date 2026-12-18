// Built-in syntax highlighting for Codemonkey's chat fences and tool boxes.
// TextMate grammars load lazily with the editor, so a chat fence or a tool box
// can be on screen long before its grammar exists. This tokenizer needs no
// grammar and colours the common languages straight away.

const escapeHtml = (text) =>
  String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const words = (text) => new Set(text.split(/\s+/).filter(Boolean));

const JS_KEYWORDS = words(`
  as async await break case catch class const continue debugger default delete do else enum export
  extends finally for from function get if implements import in instanceof interface let new of
  package private protected public return set static super switch this throw try typeof var void
  while with yield type keyof readonly declare namespace abstract satisfies is infer override
  true false null undefined NaN Infinity`);
const PY_KEYWORDS = words(`
  and as assert async await break class continue def del elif else except finally for from global
  if import in is lambda nonlocal not or pass raise return try while with yield match case
  True False None self cls`);
const RUST_KEYWORDS = words(`
  as async await break const continue crate dyn else enum extern false fn for if impl in let loop
  match mod move mut pub ref return self Self static struct super trait true type unsafe use where
  while union`);
const C_KEYWORDS = words(`
  alignas alignof auto bool break case catch char class const constexpr continue default delete do
  double else enum explicit export extern false float for friend goto if inline int long mutable
  namespace new noexcept nullptr operator private protected public register return short signed
  sizeof static struct switch template this throw true try typedef typename union unsigned using
  virtual void volatile while include define ifdef ifndef endif pragma wchar_t size_t int8_t
  int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t`);
const GO_KEYWORDS = words(`
  break case chan const continue default defer else fallthrough for func go goto if import
  interface map package range return select struct switch type var true false nil iota make new
  len cap append copy delete panic recover string int int8 int16 int32 int64 uint byte rune
  float32 float64 bool error`);
const SQL_KEYWORDS = words(`
  select from where insert into values update set delete create table alter drop index view join
  left right inner outer full on group by order having limit offset as and or not null is in like
  between distinct union all exists case when then else end primary key foreign references default
  unique constraint add column begin commit rollback transaction with returning asc desc count sum
  avg min max if replace truncate integer text varchar boolean timestamp date`);
const SHELL_KEYWORDS = words(`
  if then else elif fi for while until do done case esac in function select time coproc return
  exit export local readonly declare unset shift source alias set echo cd`);
const CSS_KEYWORDS = words(`important`);
const JSON_KEYWORDS = words(`true false null`);

const C_LIKE = { line: ["//"], block: ["/*", "*/"], quotes: "\"'`" };
const HASH = { line: ["#"], block: null, quotes: "\"'`" };

const LANGUAGES = {
  javascript: { ...C_LIKE, keywords: JS_KEYWORDS, regex: true },
  typescript: { ...C_LIKE, keywords: JS_KEYWORDS, regex: true },
  python: { ...HASH, keywords: PY_KEYWORDS, triple: true },
  rust: { ...C_LIKE, keywords: RUST_KEYWORDS, lifetime: true },
  c: { ...C_LIKE, keywords: C_KEYWORDS, preprocessor: true },
  cpp: { ...C_LIKE, keywords: C_KEYWORDS, preprocessor: true },
  go: { ...C_LIKE, keywords: GO_KEYWORDS },
  json: { line: [], block: null, quotes: "\"", keywords: JSON_KEYWORDS, property: true },
  sql: { line: ["--"], block: ["/*", "*/"], quotes: "'\"", keywords: SQL_KEYWORDS, insensitive: true },
  shell: { ...HASH, keywords: SHELL_KEYWORDS, variable: true },
  css: { line: [], block: ["/*", "*/"], quotes: "\"'", keywords: CSS_KEYWORDS, css: true },
  html: { markup: true },
  markdown: { markdown: true },
  generic: { ...C_LIKE, line: ["//", "#"], keywords: new Set([...JS_KEYWORDS, ...PY_KEYWORDS]) },
};

const ALIASES = {
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript", node: "javascript",
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  py: "python", py3: "python", python3: "python", pyw: "python",
  rs: "rust",
  h: "c", cc: "cpp", cxx: "cpp", "c++": "cpp", hpp: "cpp", hxx: "cpp", hh: "cpp",
  golang: "go",
  jsonc: "json", json5: "json",
  sh: "shell", bash: "shell", zsh: "shell", shellscript: "shell", console: "shell", shellsession: "shell",
  htm: "html", xml: "html", svg: "html", vue: "html", xhtml: "html",
  scss: "css", less: "css",
  md: "markdown",
  postgres: "sql", postgresql: "sql", mysql: "sql", sqlite: "sql",
  toml: "generic", yaml: "generic", yml: "generic", ini: "generic",
};

export function normalizeLanguage(language) {
  const name = String(language || "").trim().toLowerCase().replace(/^language-/, "");
  if (!name) return "";
  if (LANGUAGES[name]) return name;
  return ALIASES[name] || "";
}

const PATH_LANGUAGES = {
  py: "python", pyi: "python", rs: "rust", js: "javascript", mjs: "javascript", cjs: "javascript",
  jsx: "javascript", ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  json: "json", jsonc: "json", html: "html", htm: "html", xml: "html", svg: "html", vue: "html",
  css: "css", scss: "css", less: "css", md: "markdown", markdown: "markdown", sh: "shell",
  bash: "shell", zsh: "shell", sql: "sql", c: "c", h: "c", cpp: "cpp", cc: "cpp", cxx: "cpp",
  hpp: "cpp", hh: "cpp", hxx: "cpp", go: "go", toml: "generic", yaml: "generic", yml: "generic",
};
const NAMED_FILES = { makefile: "shell", dockerfile: "shell", ".bashrc": "shell", ".zshrc": "shell", "cargo.lock": "generic" };

export function languageForPath(path) {
  const name = String(path || "").split(/[\\/]/).pop() || "";
  const lower = name.toLowerCase();
  if (Object.hasOwn(NAMED_FILES, lower)) return NAMED_FILES[lower];
  const extension = lower.includes(".") ? lower.split(".").pop() : "";
  return PATH_LANGUAGES[extension] ?? "";
}

const isWordStart = (c) => /[A-Za-z_$]/.test(c);
const isWord = (c) => /[\w$]/.test(c);

function push(tokens, type, text) {
  if (!text) return;
  const last = tokens.at(-1);
  if (last && last.type === type) last.text += text;
  else tokens.push({ type, text });
}

/** Token list covering the whole source, in order. */
export function tokenize(source, language) {
  const text = String(source ?? "");
  const lang = LANGUAGES[normalizeLanguage(language) || "generic"];
  if (lang.markup) return tokenizeMarkup(text);
  if (lang.markdown) return tokenizeMarkdown(text);
  const tokens = [];
  let i = 0;
  let regexAllowed = true;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    const rest = text.slice(i);
    const lineComment = lang.line.find((marker) => rest.startsWith(marker));
    if (lineComment) {
      const end = text.indexOf("\n", i);
      push(tokens, "comment", text.slice(i, end < 0 ? n : end));
      i = end < 0 ? n : end;
      continue;
    }
    if (lang.block && rest.startsWith(lang.block[0])) {
      const end = text.indexOf(lang.block[1], i + lang.block[0].length);
      const stop = end < 0 ? n : end + lang.block[1].length;
      push(tokens, "comment", text.slice(i, stop));
      i = stop;
      continue;
    }
    if (lang.preprocessor && c === "#") {
      const lineStart = text.lastIndexOf("\n", i - 1) + 1;
      if (/^[ \t]*$/.test(text.slice(lineStart, i))) {
        const m = /^#\s*\w+/.exec(rest);
        if (m) {
          push(tokens, "meta", m[0]);
          i += m[0].length;
          continue;
        }
      }
    }
    if (lang.triple && (rest.startsWith('"""') || rest.startsWith("'''"))) {
      const q = rest.slice(0, 3);
      const end = text.indexOf(q, i + 3);
      const stop = end < 0 ? n : end + 3;
      push(tokens, "string", text.slice(i, stop));
      i = stop;
      regexAllowed = false;
      continue;
    }
    if (lang.quotes.includes(c)) {
      let j = i + 1;
      while (j < n && text[j] !== c) {
        if (text[j] === "\\") j += 1;
        else if (text[j] === "\n" && c !== "`") break;
        j += 1;
      }
      const stop = Math.min(n, j < n && text[j] === c ? j + 1 : j);
      let type = "string";
      if (lang.property && /^\s*:/.test(text.slice(stop))) type = "property";
      push(tokens, type, text.slice(i, stop));
      i = stop;
      regexAllowed = false;
      continue;
    }
    if (lang.lifetime && c === "'") {
      const ch = /^'(?:\\.|[^'\\\n])'/.exec(rest);
      if (ch) {
        push(tokens, "string", ch[0]);
        i += ch[0].length;
        continue;
      }
      const life = /^'[A-Za-z_]\w*/.exec(rest);
      if (life) {
        push(tokens, "type", life[0]);
        i += life[0].length;
        continue;
      }
    }
    if (lang.regex && c === "/" && regexAllowed) {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < n && text[j] !== "\n") {
        if (text[j] === "\\") j += 1;
        else if (text[j] === "[") inClass = true;
        else if (text[j] === "]") inClass = false;
        else if (text[j] === "/" && !inClass) { closed = true; break; }
        j += 1;
      }
      if (closed) {
        j += 1;
        while (j < n && /[a-z]/.test(text[j])) j += 1;
        push(tokens, "regexp", text.slice(i, j));
        i = j;
        regexAllowed = false;
        continue;
      }
    }
    if (lang.variable && c === "$") {
      const m = /^\$(?:\{[^}\n]*\}|[A-Za-z_]\w*|[0-9@#?*!$-])/.exec(rest);
      if (m) {
        push(tokens, "variable", m[0]);
        i += m[0].length;
        continue;
      }
    }
    if (lang.css && c === "@") {
      const m = /^@[\w-]+/.exec(rest);
      if (m) {
        push(tokens, "keyword", m[0]);
        i += m[0].length;
        continue;
      }
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(text[i + 1] || ""))) {
      const m = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?)(?:[a-zA-Z_]\w*)?/.exec(rest);
      push(tokens, "number", m[0]);
      i += m[0].length;
      regexAllowed = false;
      continue;
    }
    if (isWordStart(c)) {
      let j = i + 1;
      while (j < n && isWord(text[j])) j += 1;
      const word = text.slice(i, j);
      const lookup = lang.insensitive ? word.toLowerCase() : word;
      const after = text.slice(j);
      let type = "";
      if (lang.keywords.has(lookup)) type = /^(?:true|false|null|undefined|None|True|False|nil|NaN|Infinity)$/.test(word) ? "constant" : "keyword";
      else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1) type = "type";
      else if (/^\s*\(/.test(after) || /^!\s*\(/.test(after)) type = "function";
      if (lang.css) {
        const before = text.slice(text.lastIndexOf("\n", i - 1) + 1, i);
        if (/^\s*:/.test(after) && /[{;]\s*$|^\s*$/.test(before)) type = "property";
        else if (/[.#][\w-]*$/.test(before)) type = "function";
        else type = type === "keyword" ? type : "";
      }
      if (lang.shell && !type) {
        const lineStart = text.lastIndexOf("\n", i - 1) + 1;
        const pipe = text.lastIndexOf("|", i - 1) + 1;
        if (/^\s*(?:sudo\s+)?$/.test(text.slice(Math.max(lineStart, pipe), i))) type = "function";
      }
      push(tokens, type, word);
      i = j;
      regexAllowed = false;
      continue;
    }
    if (/\s/.test(c)) {
      push(tokens, "", c);
      i += 1;
      continue;
    }
    push(tokens, "punctuation", c);
    if (/[=(,:\[!&|?{};+\-*%<>~^]/.test(c)) regexAllowed = true;
    i += 1;
  }
  return tokens;
}

function tokenizeMarkup(text) {
  const tokens = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    if (text.startsWith("<!--", i)) {
      const end = text.indexOf("-->", i + 4);
      const stop = end < 0 ? n : end + 3;
      push(tokens, "comment", text.slice(i, stop));
      i = stop;
      continue;
    }
    if (text[i] === "<") {
      const m = /^<\/?[A-Za-z][\w:.-]*/.exec(text.slice(i));
      if (m) {
        push(tokens, "punctuation", m[0].startsWith("</") ? "</" : "<");
        push(tokens, "tag", m[0].replace(/^<\/?/, ""));
        i += m[0].length;
        while (i < n && text[i] !== ">") {
          const c = text[i];
          if (/\s/.test(c)) { push(tokens, "", c); i += 1; continue; }
          if (c === '"' || c === "'") {
            const end = text.indexOf(c, i + 1);
            const stop = end < 0 ? n : end + 1;
            push(tokens, "string", text.slice(i, stop));
            i = stop;
            continue;
          }
          const attr = /^[^\s=>"'/<]+/.exec(text.slice(i));
          if (attr) {
            push(tokens, attr[0] === "/" ? "punctuation" : "attribute", attr[0]);
            i += attr[0].length;
            continue;
          }
          push(tokens, "punctuation", c);
          i += 1;
        }
        if (i < n) { push(tokens, "punctuation", ">"); i += 1; }
        continue;
      }
    }
    const next = text.indexOf("<", i + 1);
    push(tokens, "", text.slice(i, next < 0 ? n : next));
    i = next < 0 ? n : next;
  }
  return tokens;
}

function tokenizeMarkdown(text) {
  const tokens = [];
  for (const line of text.split(/(?<=\n)/)) {
    if (/^\s{0,3}#{1,6}\s/.test(line)) push(tokens, "keyword", line);
    else if (/^\s*(?:```|~~~)/.test(line)) push(tokens, "string", line);
    else if (/^\s*>/.test(line)) push(tokens, "comment", line);
    else push(tokens, "", line);
  }
  return tokens;
}

function span(type, text) {
  return type ? `<span class="tok-${type}">${escapeHtml(text)}</span>` : escapeHtml(text);
}

/** Highlighted HTML for a whole block. Always escaped. */
export function highlightHtml(source, language) {
  return tokenize(source, language).map((t) => span(t.type, t.text)).join("");
}

/** Highlighted HTML per line, so callers can wrap lines (diff rows). */
export function highlightLines(source, language) {
  const lines = [""];
  for (const token of tokenize(source, language)) {
    const parts = token.text.split("\n");
    parts.forEach((part, index) => {
      if (index) lines.push("");
      lines[lines.length - 1] += span(token.type, part);
    });
  }
  return lines;
}

/** Colours a rendered fence in place with the built-in tokenizer. */
export function highlightFence(code, raw, language) {
  if (!code || String(language || "").toLowerCase() === "diff") return false;
  const lang = normalizeLanguage(language);
  if (String(language || "").trim() && !lang) return false;
  code.innerHTML = highlightHtml(raw, lang || "generic");
  code.classList?.add("tok-highlighted");
  return true;
}
