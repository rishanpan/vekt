import { test } from "node:test";
import assert from "node:assert/strict";
import { renderMarkdown, escapeHtml, safeUrl } from "../src/markdown-lite.js";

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
