import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import { hydrateIcons } from "../src/icons.js";

// Codemonkey has a second toggle in the title bar, just left of the layout
// buttons where VS Code puts its AI button. It must carry the full monkey glyph
// and stay in step with the activity bar button.

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("title bar has a Codemonkey toggle left of the layout buttons", () => {
  const { document } = parseHTML(read("index.html"));
  const button = document.querySelector(".title-actions #title-codemonkey");
  assert.ok(button, "#title-codemonkey is inside .title-actions");
  assert.equal(button.getAttribute("data-icon"), "codemonkey");
  assert.equal(button.getAttribute("title"), "Toggle Codemonkey (Ctrl+Shift+K)");
  assert.equal(button.getAttribute("aria-label"), "Toggle Codemonkey");
  assert.equal(button.getAttribute("aria-pressed"), "false");
  assert.equal(button.nextElementSibling?.id, "layout-left");
});

test("the title bar Codemonkey button draws the filled 64x64 glyph", () => {
  const { document } = parseHTML(read("index.html"));
  globalThis.document = document;
  hydrateIcons(document);
  const svg = document.querySelector("#title-codemonkey svg");
  assert.ok(svg);
  assert.equal(svg.getAttribute("viewBox"), "0 0 64 64");
  assert.ok(svg.classList.contains("ico-filled"));
});

// Pulls syncCodemonkeyToggles out of app.js so the real sync code runs here.
function loadSync(document, agentPanel) {
  const source = read("src/app.js");
  const start = source.indexOf("function syncCodemonkeyToggles()");
  assert.ok(start >= 0, "syncCodemonkeyToggles exists in app.js");
  const end = source.indexOf("\n}\n", start) + 3;
  const body = source.slice(start, end);
  const $ = (sel) => document.querySelector(sel);
  return new Function("document", "$", "agentPanel", body + "\nreturn syncCodemonkeyToggles;")(
    document,
    $,
    agentPanel,
  );
}

test("title bar and activity bar Codemonkey buttons follow the panel state", () => {
  const { document } = parseHTML(
    '<html><body><button id="title-codemonkey" aria-pressed="false"></button>' +
      '<nav id="activity"><button class="agent-toggle"></button></nav></body></html>',
  );
  const panel = { visible: false };
  // app.js reads the module-level agentPanel, so hand the function a getter.
  const sync = loadSync(document, panel);
  const title = document.querySelector("#title-codemonkey");
  const bar = document.querySelector("#activity .agent-toggle");

  sync();
  assert.equal(title.classList.contains("active"), false);
  assert.equal(title.getAttribute("aria-pressed"), "false");
  assert.equal(bar.classList.contains("active"), false);

  panel.visible = true;
  sync();
  assert.equal(title.classList.contains("active"), true);
  assert.equal(title.getAttribute("aria-pressed"), "true");
  assert.equal(bar.classList.contains("active"), true);
  assert.equal(bar.getAttribute("aria-pressed"), "true");

  panel.visible = false;
  sync();
  assert.equal(title.classList.contains("active"), false);
  assert.equal(title.getAttribute("aria-pressed"), "false");
  assert.equal(bar.classList.contains("active"), false);
});

test("every way the panel opens or closes resyncs the Codemonkey buttons", () => {
  const app = read("src/app.js");
  assert.match(app, /bind\("#title-codemonkey", \(\) => toggleAgent\(\)\)/);
  const activity = app.slice(app.indexOf("function activity()"), app.indexOf("function showSide()"));
  assert.match(activity, /syncCodemonkeyToggles\(\)/);
  const toggle = app.slice(app.indexOf("async function toggleAgent()"), app.indexOf("function toggleSide()"));
  assert.match(toggle, /syncCodemonkeyToggles\(\)/);
  assert.match(app, /action === "closed"\) syncCodemonkeyToggles\(\)/);
});
