import { test } from "node:test";
import assert from "node:assert/strict";
import { renderMarkdown, diffHtml, escapeHtml, safeUrl } from "../src/markdown-lite.js";

const text = (html) => html.replace(/\s+/g, " ").trim();

test("html from the model is escaped, never trusted", () => {
  const html = renderMarkdown('<script>alert("x")</script> and <img src=x onerror=1>');
  assert.equal(html.includes("<script"), false);
  assert.equal(html.includes("<img"), false);
  assert.equal(
    text(html),
    "<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; and &lt;img src=x onerror=1&gt;</p>",
  );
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
  assert.equal(text(renderMarkdown("a **bold** word")), "<p>a <strong>bold</strong> word</p>");
  assert.equal(text(renderMarkdown("a *quiet* word")), "<p>a <em>quiet</em> word</p>");
  assert.equal(text(renderMarkdown("use `a < b` here")), "<p>use <code>a &lt; b</code> here</p>");
  assert.match(text(renderMarkdown("no **unclosed bold")), /\*\*unclosed bold/);
});

test("fenced code keeps its language and its text", () => {
  const html = renderMarkdown("```python\nprint('<hi>')\n```");
  assert.match(html, /md-code-block/);
  assert.match(html, /python/);
  assert.match(html, /&lt;hi&gt;|&#39;|'<hi>'/);
  assert.match(html, /md-copy/);
});

test("a fence that never closes runs to the end instead of vanishing", () => {
  const html = renderMarkdown("intro\n```sh\nnpm test");
  assert.match(html, /npm .*test/);
  assert.match(html, /md-code-block|<pre/);
});

test("lists nest by indentation", () => {
  assert.equal(text(renderMarkdown("- one\n  - two\n- three")), "<ul> <li>one<ul> <li>two</li> </ul> </li> <li>three</li> </ul>");
  assert.match(text(renderMarkdown("1. first\n2. second")), /<ol> <li>first<\/li> <li>second<\/li> <\/ol>/);
});

test("headings, quotes and paragraphs", () => {
  assert.equal(text(renderMarkdown("# Title")), "<h1>Title</h1>");
  assert.equal(text(renderMarkdown("###### Small")), "<h6>Small</h6>");
  assert.match(text(renderMarkdown("> quoted")), /<blockquote> <p>quoted<\/p> <\/blockquote>/);
  assert.equal(text(renderMarkdown("one\n\ntwo")), "<p>one</p> <p>two</p>");
  assert.equal(renderMarkdown(""), "");
});

test("tables become a table that can scroll on its own", () => {
  const html = renderMarkdown("| a | b |\n| - | - |\n| 1 | 2 |");
  assert.match(html, /<table>/);
  assert.match(html, /md-table-scroll/);
  assert.match(html, /<td[^>]*>1<\/td>/);
});

test("math is rendered and bad math degrades instead of throwing", () => {
  assert.match(renderMarkdown("$x^2$"), /class="katex"/);
  assert.match(renderMarkdown("$$\\frac{a}{b}$$"), /katex-display|class="katex"/);
  const malformed = renderMarkdown("$\\frac{$");
  assert.equal(typeof malformed, "string");
  assert.ok(malformed.length > 0);
});

test("a bare url is linked but never through markup", () => {
  const html = text(renderMarkdown("see https://example.com/x now"));
  assert.match(html, /<a href="https:\/\/example\.com\/x"[^>]*>/);
});

test("diffs mark added lines green and removed lines red", () => {
  const html = diffHtml("- old line\n+ new line\n  same line");
  assert.match(html, /md-removed/);
  assert.match(html, /md-added/);
  assert.match(html, /old line/);
  assert.match(html, /new line/);
});

test("escapeHtml covers the characters that matter in attributes", () => {
  assert.equal(escapeHtml(`&<>"'`), "&amp;&lt;&gt;&quot;&#39;");
});
