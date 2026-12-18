import { test } from "node:test";
import assert from "node:assert/strict";
import { renderMarkdown, escapeHtml, safeUrl } from "../src/markdown-lite.js";
import { renderMath, splitStreamingText, paintMarkdown, copyCode, wireCopyButton, applyHighlight, canHighlight, useSideBySide } from "../src/markdown-lite.js";
import { enableTextMate, colorizeLoadedFence } from "../src/textmate.js";
import { parseHTML } from "linkedom";

function documentForTest() {
  return parseHTML("<html><body></body></html>").document;
}

test("html from the model is escaped, never trusted", () => {
  const html = renderMarkdown('<script>alert("x")</script> and <img src=x onerror=1>');
  assert.equal(html.includes("<script"), false);
  assert.equal(html.includes("<img"), false);
  assert.equal(html, "<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; and &lt;img src=x onerror=1&gt;</p>");
});

test("only http and https links become links", () => {
  assert.equal(safeUrl("https://example.com"), true);
  assert.equal(safeUrl("HTTP://example.com"), true);
  assert.equal(safeUrl("javascript:alert(1)"), false);
  const html = renderMarkdown("[click](javascript:alert(1)) and [fine](https://example.com/a?b=1&c=2)");
  assert.equal(html.includes("javascript:"), false);
  assert.equal(html.includes('href="javascript'), false);
  assert.equal(html.includes('href="https://example.com/a?b=1&amp;c=2"'), true);
  assert.match(html, /click/);
});

test("bold, italics and inline code keep their meaning", () => {
  assert.equal(renderMarkdown("a **bold** word"), "<p>a <strong>bold</strong> word</p>");
  assert.equal(renderMarkdown("a *quiet* word"), "<p>a <em>quiet</em> word</p>");
  assert.equal(renderMarkdown("use `a < b` here"), "<p>use <code>a &lt; b</code> here</p>");
  assert.equal(renderMarkdown("no **unclosed bold"), "<p>no **unclosed bold</p>");
});

test("fenced code keeps its language and its text", () => {
  const html = renderMarkdown("```python\nprint('<hi>')\n```");
  assert.equal(
    html,
    '<pre class="md-code" data-lang="python"><code>print(&#39;&lt;hi&gt;&#39;)</code></pre>',
  );
});

test("a fence that never closes runs to the end instead of vanishing", () => {
  const html = renderMarkdown("intro\n```sh\nnpm test");
  assert.equal(html.includes("npm test"), true);
  assert.equal(html.includes("<pre"), true);
});

test("lists nest by indentation", () => {
  const html = renderMarkdown("- one\n  - two\n- three");
  assert.equal(html, "<ul><li>one<ul><li>two</li></ul></li><li>three</li></ul>");
  const ordered = renderMarkdown("1. first\n2. second\n  - child");
  assert.equal(ordered, "<ol><li>first</li><li>second<ol><li>child</li></ol></li></ol>");
});

test("headings, quotes and paragraphs", () => {
  assert.equal(renderMarkdown("# Title"), "<h1>Title</h1>");
  assert.equal(renderMarkdown("###### Small"), "<h6>Small</h6>");
  assert.equal(renderMarkdown("> quoted"), "<blockquote>quoted</blockquote>");
  assert.equal(renderMarkdown("one\ntwo"), "<p>one two</p>");
  assert.equal(renderMarkdown("one\n\ntwo"), "<p>one</p><p>two</p>");
  assert.equal(renderMarkdown(""), "");
});

test("a bare url is linked but never through markup", () => {
  assert.equal(
    renderMarkdown("see https://example.com/x now"),
    '<p>see <a href="https://example.com/x" rel="noreferrer noopener" target="_blank">https://example.com/x</a> now</p>',
  );
});

test("escapeHtml covers the characters that matter in attributes", () => {
  assert.equal(escapeHtml(`&<>"'`), "&amp;&lt;&gt;&quot;&#39;");
});

test("valid table separators set alignment and cells use inline escaping", () => {
  const html = renderMarkdown([
    "intro",
    "| Left | Centre | Right |",
    "|:---|:--:|--:|",
    "| **bold** | <img src=x onerror=1> | `a < b` |",
    "| [safe](https://example.com) | escaped \\| pipe | $x_1$ |",
    "",
    "outro",
  ].join("\n"));
  assert.match(html, /^<p>intro<\/p><div class="md-table-wrap"><table>/);
  assert.match(html, /<th class="md-align-left">Left<\/th>/);
  assert.match(html, /<th class="md-align-center">Centre<\/th>/);
  assert.match(html, /<th class="md-align-right">Right<\/th>/);
  assert.match(html, /<td class="md-align-left"><strong>bold<\/strong><\/td>/);
  assert.match(html, /&lt;img src=x onerror=1&gt;/);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /<code>a &lt; b<\/code>/);
  assert.match(html, /escaped \| pipe/);
  assert.match(html, /class="katex"/);
  assert.match(html, /<\/table><\/div><p>outro<\/p>$/);
});

test("invalid or absent separator leaves pipes as ordinary paragraphs", () => {
  assert.equal(renderMarkdown("| a | b |\n| not | a separator |"), "<p>| a | b | | not | a separator |</p>");
  assert.equal(renderMarkdown("| a | b |\n|---|"), "<p>| a | b | |---|</p>");
  assert.equal(renderMarkdown("a | b"), "<p>a | b</p>");
  assert.match(renderMarkdown("a | b\n--- | ---\nx | y"), /<table>/);
});

test("inline and display KaTeX preserve TeX operators and alignment", () => {
  const inline = renderMarkdown(String.raw`$x_1 < y^2$ and \(a*b\)`);
  assert.equal((inline.match(/class="katex"/g) || []).length, 2);
  assert.match(inline, /<mo>&lt;<\/mo>/);
  assert.match(inline, /x_1 &lt; y\^2/);
  assert.doesNotMatch(inline, /<em>/);
  for (const text of [
    "$$\nx_1^2\n$$",
    String.raw`\[\begin{aligned}a&=b\\c&=d\end{aligned}\]`,
  ]) {
    assert.match(renderMarkdown(text), /<div class="md-math-display"><span class="katex-display">/);
  }
  assert.match(renderMarkdown(String.raw`\[\begin{aligned}a&=b\\c&=d\end{aligned}\]`), /<mtable/);
});

test("currency, invalid boundaries and cross-line dollars remain text", () => {
  assert.equal(renderMarkdown("costs $5 and $7"), "<p>costs $5 and $7</p>");
  assert.equal(renderMarkdown("a$x$ and $y$z"), "<p>a$x$ and $y$z</p>");
  assert.equal(renderMarkdown("$x\ny$"), "<p>$x y$</p>");
  assert.equal(renderMarkdown(String.raw`\$5 and \$7`), String.raw`<p>\$5 and \$7</p>`);
  const html = renderMarkdown("costs $5 and $7, then ($x$).");
  assert.match(html, /costs \$5 and \$7, then \(/);
  assert.equal((html.match(/class="katex"/g) || []).length, 1);
});

test("math errors fall back to escaped source and unsafe TeX commands stay inert", () => {
  assert.equal(renderMath("<img> & x", false, () => { throw new Error("bad TeX"); }),
    '<span class="md-math-fallback">&lt;img&gt; &amp; x</span>');
  assert.equal(renderMath("<script>", false, () => ""),
    '<span class="md-math-fallback">&lt;script&gt;</span>');
  assert.match(renderMarkdown("$\\frac{$"), /md-math-fallback/);
  const html = renderMarkdown(String.raw`$\href{javascript:alert(1)}{click}$ $\htmlClass{bad}{x}$`);
  assert.doesNotMatch(html, /href="javascript:|class="bad"|<script|<img/);
  assert.equal(renderMarkdown("`$x < y$`"), "<p><code>$x &lt; y$</code></p>");
  assert.doesNotMatch(renderMarkdown("\u00000\u0000 `test`"), /^<p><code>test/);
});

test("diff fences classify complete lines without injecting HTML", () => {
  const source = "+<img>\n- old\n@@ -1 +1 @@\n context";
  const html = renderMarkdown("```diff\n" + source + "\n```");
  assert.equal(html, '<pre class="md-code" data-lang="diff"><code><span class="md-diff-add">+&lt;img&gt;</span>\n<span class="md-diff-del">- old</span>\n<span class="md-diff-hunk">@@ -1 +1 @@</span>\n<span class="md-diff-context"> context</span></code></pre>');
});

test("streaming renders complete lines and completion renders the final line", () => {
  assert.deepEqual(splitStreamingText("intro\n``", true), { stable: "intro\n", tail: "``" });
  assert.deepEqual(splitStreamingText("intro\n```js\n<sc", true), {
    stable: "intro\n```js\n", tail: "<sc",
  });
  assert.deepEqual(splitStreamingText("**done**", false), { stable: "**done**", tail: "" });
  const doc = documentForTest();
  const body = doc.createElement("div");
  const state = {};
  const budget = { used: 0 };
  paintMarkdown(body, state, "intro\n<sc", true, budget, () => null);
  assert.equal(body.querySelector(".agent-streaming").textContent, "<sc");
  assert.equal(body.querySelector("script"), null);
  paintMarkdown(body, state, "**done**", false, budget, () => null);
  assert.equal(body.querySelector("strong").textContent, "done");
  assert.equal(body.querySelector(".agent-streaming"), null);
});

test("copy buttons are outside code and copy raw source, including diff lines", async () => {
  const doc = documentForTest();
  const body = doc.createElement("div");
  const raw = "+<img> &\t x\n-old";
  const state = {};
  paintMarkdown(body, state, "```diff\n" + raw + "\n```", false, { used: 0 }, () => null);
  const button = body.querySelector("button");
  const code = body.querySelector("code");
  assert.equal(code.textContent, raw);
  assert.equal(code.querySelector("button"), null);
  assert.equal(button.type, "button");
  assert.equal(button.getAttribute("aria-label"), "Copy code");
  let value, reset, delay;
  const control = doc.createElement("button");
  wireCopyButton(control, raw, async (text) => { value = text; return true; }, (fn, ms) => {
    reset = fn;
    delay = ms;
    return 1;
  }, () => {});
  control.dispatchEvent(new doc.defaultView.Event("click"));
  await Promise.resolve();
  assert.equal(value, raw);
  assert.equal(control.textContent, "Copied");
  assert.equal(delay, 1200);
  reset();
  assert.equal(control.textContent, "Copy");
});

test("clipboard API, legacy fallback and copy failure are reported", async () => {
  const raw = "<a>\n\t&";
  let value;
  assert.equal(await copyCode(raw, { writeText: async (text) => { value = text; } }), true);
  assert.equal(value, raw);
  const doc = documentForTest();
  const create = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const field = create(tag);
    if (tag === "textarea") {
      field.select = () => { value = field.value; };
      field.setSelectionRange = () => {};
    }
    return field;
  };
  doc.execCommand = (command) => command === "copy";
  const rejected = { writeText: async () => { throw new Error("denied"); } };
  assert.equal(await copyCode(raw, rejected, doc), true);
  assert.equal(value, raw);
  assert.equal(doc.querySelector("textarea"), null);
  doc.execCommand = () => false;
  assert.equal(await copyCode(raw, rejected, doc), false);
  const button = doc.createElement("button");
  wireCopyButton(button, raw, async () => false);
  button.dispatchEvent(new doc.defaultView.Event("click"));
  await Promise.resolve();
  assert.equal(button.textContent, "Copy failed");
});

test("highlighting only uses ready TextMate registrations and current Monaco tokens", async () => {
  const calls = [];
  const monaco = {
    languages: { setTokensProvider(id, provider) { calls.push(id, provider); } },
    editor: { colorize(source, id, options) { calls.push(source, id, options); return "tokens"; } },
  };
  assert.equal(colorizeLoadedFence(monaco, "x", "python"), null);
  assert.equal(await enableTextMate(monaco, "python"), true);
  assert.equal(calls[0], "python");
  assert.equal(await colorizeLoadedFence(monaco, "x", "py"), "tokens");
  assert.deepEqual(calls.slice(2), ["x", "python", { tabSize: 1 }]);
  assert.equal(colorizeLoadedFence(monaco, "x", "unknown"), null);
});

test("highlighted spans preserve raw whitespace and leave escaped text on errors", async () => {
  const doc = documentForTest();
  const code = doc.createElement("code");
  const raw = "a\t<b>\n";
  code.textContent = raw;
  const html = '<span><span class="mtk1">a&nbsp;</span><span class="mtk2">&lt;b&gt;</span></span><br/><span>&nbsp;</span><br/>';
  assert.equal(await applyHighlight(code, raw, Promise.resolve(html)), true);
  assert.equal(code.textContent, raw);
  assert.equal(code.querySelector(".mtk2").textContent, "<b>");
  assert.equal(await applyHighlight(code, raw, Promise.reject(new Error("tokenization"))), false);
  assert.equal(await applyHighlight(code, raw, Promise.resolve("")), false);
  assert.equal(await applyHighlight(code, raw, Promise.resolve("<img>")), false);
  assert.equal(code.textContent, raw);
});

test("highlight budget is shared across messages and skips open, large and diff fences", async () => {
  const doc = documentForTest();
  const budget = { used: 0 };
  let calls = 0;
  const colorize = () => { calls += 1; return Promise.resolve("<span>x</span><br/>"); };
  const make = () => doc.createElement("div");
  const complete = "```js\nx\n```\n";
  const first = make();
  const firstState = {};
  paintMarkdown(first, firstState, complete.repeat(25), true, budget, colorize);
  assert.equal(calls, 25);
  paintMarkdown(first, firstState, complete.repeat(25) + "tail", true, budget, colorize);
  assert.equal(calls, 25);
  const second = make();
  paintMarkdown(second, {}, complete.repeat(10), false, budget, colorize);
  assert.equal(calls, 30);
  assert.equal(budget.used, 30);
  const fence = { lang: "js", raw: "x", closed: false };
  assert.equal(canHighlight(fence, true, 0), false);
  assert.equal(canHighlight(fence, false, 0), true);
  assert.equal(canHighlight({ ...fence, raw: Array(400).fill("a").join("\n") }, false, 0), true);
  assert.equal(canHighlight({ ...fence, raw: Array(401).fill("a").join("\n") }, false, 0), false);
  assert.equal(canHighlight({ ...fence, lang: "diff" }, false, 0), false);
  assert.equal(canHighlight({ ...fence, lang: "" }, false, 0), false);
  assert.equal(useSideBySide(700), false);
  assert.equal(useSideBySide(701), true);
});

test("soft line breaks retain inline code and links, and block headings win over tables", () => {
  assert.equal(renderMarkdown("use `a\nb`"), "<p>use <code>a b</code></p>");
  assert.match(renderMarkdown("[two\nwords](https://example.com)"), />two words<\/a>/);
  assert.match(renderMarkdown("# a | b\n--- | ---"), /^<h1>a \| b<\/h1>/);
});
