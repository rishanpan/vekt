import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { icon } from "../src/icons.js";
import { highlightHtml, highlightLines, languageForPath, normalizeLanguage, highlightFence, tokenize } from "../src/code-highlight.js";
import { toolBodyHtml, replacementRows, toolArgs } from "../src/agent-tool-view.js";
import { paintMarkdown } from "../src/markdown-lite.js";

const documentForTest = () => parseHTML("<html><body></body></html>").document;
const textOf = (html) => {
  const doc = documentForTest();
  const box = doc.createElement("div");
  box.innerHTML = html;
  return box.textContent;
};

test("the Codemonkey bar icon uses its 64x64 grid and draws as a filled silhouette", () => {
  const svg = icon("codemonkey");
  assert.match(svg, /viewBox="0 0 64 64"/);
  assert.match(svg, /class="ico ico-filled"/);
  assert.match(svg, /fill-rule="evenodd"/);
  assert.match(icon("settings"), /class="ico" viewBox="0 0 24 24"/);
});

test("the built-in tokenizer colours common languages and keeps every character", () => {
  const samples = {
    rust: 'let v = vec![1, 2, 3]; // note\nfn main() {}',
    python: 'def f(x):\n    return "a" # c',
    javascript: "const n = /a+/g; // c",
    typescript: "interface A { b: string }",
    json: '{"a": 1, "b": true}',
    html: '<p class="x">hi</p>',
    css: ".a { color: red; }",
    bash: 'echo "$HOME" | grep x',
    sql: "SELECT id FROM t WHERE id = 1",
    cpp: "#include <x>\nint main() { return 0; }",
    go: "func main() { println(1) }",
  };
  for (const [lang, source] of Object.entries(samples)) {
    const html = highlightHtml(source, lang);
    assert.match(html, /class="tok-/, lang + " is highlighted");
    assert.equal(textOf(html), source, lang + " keeps its text");
    assert.equal(tokenize(source, lang).map((t) => t.text).join(""), source);
  }
  assert.match(highlightHtml("let x = 1;", "rust"), /tok-keyword">let</);
  assert.match(highlightHtml('{"a": 1}', "json"), /tok-property">&quot;a&quot;/);
  assert.equal(textOf(highlightHtml("<b>&x", "rust")), "<b>&x");
  assert.doesNotMatch(highlightHtml("<b>&x", "rust"), /<b>/);
  assert.match(highlightHtml("<b>&x", "rust"), /&amp;/);
  assert.equal(normalizeLanguage("py"), "python");
  assert.equal(normalizeLanguage("rs"), "rust");
  assert.equal(languageForPath("src/main.rs"), "rust");
  assert.equal(languageForPath("scripts/run.sh"), "shell");
  assert.equal(languageForPath("Cargo.toml"), "generic");
  assert.deepEqual(highlightLines("a\nb", "rust").length, 2);
});

test("a READ box shows the path and highlights the file it returned", () => {
  const html = toolBodyHtml({ tool: "read", title: "read", args: { path: "src/app.py" }, output: "def f():\n    return 1\n" });
  assert.match(html, /agent-tool-path" title="src\/app.py">src\/app.py/);
  assert.match(html, /tok-keyword">def</);
  assert.match(html, /tok-keyword">return</);
  assert.doesNotMatch(html, /path:/);
});

test("an EDIT box renders replacements as a highlighted diff instead of JSON", () => {
  const args = { path: "src/main.rs", edits: [{ oldText: "let v = vec![1, 2, 3];", newText: "let v = vec![1, 2, 4];" }] };
  for (const given of [args, JSON.stringify(args)]) {
    const html = toolBodyHtml({ tool: "edit", title: "edit", args: given });
    assert.match(html, /agent-diff-line removed/);
    assert.match(html, /agent-diff-line added/);
    assert.match(html, /tok-keyword">let</);
    assert.doesNotMatch(html, /oldText|edits:/);
    assert.match(textOf(html), /vec!\[1, 2, 3\]/);
  }
  assert.deepEqual(toolArgs('{"path":"a"}'), { path: "a" });
  const rows = replacementRows("a\nb\nc", "a\nB\nc");
  assert.deepEqual(rows.map((r) => r.kind + ":" + r.text), ["context:a", "del:b", "add:B", "context:c"]);
});

test("a WRITE box shows the new content as added lines, and other tools keep the plain preview", () => {
  const html = toolBodyHtml({ tool: "write", args: { path: "a.js", content: "const x = 1;\n" } });
  assert.match(html, /agent-diff-line added/);
  assert.match(html, /tok-keyword">const</);
  assert.equal(toolBodyHtml({ tool: "ls", args: { path: "." } }), null);
  assert.match(toolBodyHtml({ tool: "bash", args: { command: "cargo test" } }), /cargo/);
});

test("chat fences are highlighted before any TextMate grammar loads", () => {
  const doc = documentForTest();
  const body = doc.createElement("div");
  const state = {};
  const source = "Here:\n```rust\nlet v = vec![1, 2, 3];\n```\n```python\nprint('x')\n```\n";
  paintMarkdown(body, state, source, false, { used: 0 }, () => null, highlightFence);
  const codes = [...body.querySelectorAll("pre.md-code code")];
  assert.equal(codes.length, 2);
  assert.ok(codes[0].querySelector(".tok-keyword"), "rust fence is coloured");
  assert.ok(codes[1].querySelector(".tok-function"), "python fence is coloured");
  assert.equal(codes[0].textContent, "let v = vec![1, 2, 3];");
  const diff = doc.createElement("div");
  paintMarkdown(diff, {}, "```diff\n+a\n-b\n```", false, { used: 0 }, () => null, highlightFence);
  assert.ok(diff.querySelector(".md-diff-add"));
});
