import test from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { renderExtensionsPage, renderExtensionDetailPage } from "../src/extensions-page.js";

// Clicking an extension used to replace the sidebar list with its details.
// The list now stays in the sidebar and the details open as a page in the main
// editor area, so both views must agree on what is installed and enabled.

const registry = {
  namespace: "sample",
  name: "tools",
  displayName: "Sample Tools",
  description: "Tools for samples",
  version: "1.0.0",
  downloadCount: 67878052,
  files: { download: "https://open-vsx.org/api/sample/tools/1.0.0/file/sample.tools-1.0.0.vsix" },
  url: "https://open-vsx.org/api/sample/tools",
};

function dom() {
  const { document } = parseHTML(
    "<html><body><aside id='sidebar'></aside><main><section id='extension-detail-page' hidden></section></main></body></html>",
  );
  globalThis.document = document;
  globalThis.MutationObserver = class { observe() {} disconnect() {} takeRecords() { return []; } };
  return document;
}

function fetcher() {
  return async (url) => {
    const body = String(url);
    if (body.includes("/api/-/search"))
      return { ok: true, json: async () => ({ extensions: [registry], totalSize: 1 }), headers: new Map(), body: null };
    if (body.endsWith(".vsix")) {
      const bytes = new Uint8Array([80, 75, 3, 4]);
      const file = typeof File === "function" ? new File([bytes], "sample.tools.vsix") : bytes;
      return { ok: true, blob: async () => file, headers: new Map(), body: null };
    }
    if (body.includes("/api/sample/tools"))
      return { ok: true, json: async () => ({ ...registry, license: "MIT", repository: "https://github.com/sample/tools" }), text: async () => "# Sample Tools", headers: new Map(), body: null };
    return { ok: true, json: async () => ({}), text: async () => "", blob: async () => new Blob([]), headers: new Map(), body: null };
  };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const labels = (root) => [...root.querySelectorAll(".ext-actions button")].map((b) => b.textContent);

function setup() {
  const document = dom();
  const sidebar = document.getElementById("sidebar");
  const page = document.getElementById("extension-detail-page");
  const installed = [];
  const calls = [];
  let open = null;
  const shared = {
    fetcher: fetcher(),
    loadInstalled: async () => ({ ok: true, list: installed.map((x) => ({ ...x })) }),
    getManifest: async () => ({ contributes: { commands: [{ command: "sample.run" }] } }),
    install: async (file, item) => {
      calls.push("install");
      installed.push({ id: item.id, displayName: item.title, version: item.version, enabled: true });
    },
    uninstall: async (info) => {
      calls.push("uninstall");
      const i = installed.findIndex((x) => x.id === info.id);
      if (i >= 0) installed.splice(i, 1);
    },
    setEnabled: async (info, enabled) => {
      calls.push(enabled ? "enable" : "disable");
      const found = installed.find((x) => x.id === info.id);
      if (found) found.enabled = enabled;
    },
    onError: (error) => calls.push("error:" + (error?.message || error)),
  };
  const list = renderExtensionsPage(sidebar, {
    ...shared,
    initialQuery: "tools",
    onOpenDetail: (item) => {
      open?.();
      const controller = new AbortController();
      open = () => controller.abort();
      page.hidden = false;
      renderExtensionDetailPage(page, {
        ...shared,
        item,
        signal: controller.signal,
        onClose: () => {
          controller.abort();
          page.hidden = true;
          open = null;
          list.refreshSelection();
        },
      });
      list.refreshSelection();
    },
    getSelectedId: () => (open ? "sample.tools" : null),
  });
  return { document, sidebar, page, calls, installed };
}

test("clicking an extension keeps the sidebar list and opens the main detail page", async () => {
  const { sidebar, page } = setup();
  await wait(150);
  assert.ok(sidebar.querySelector(".ext-search"), "the sidebar shows the list");
  const row = sidebar.querySelector(".ext-row-main");
  assert.ok(row, "the search result renders a row");
  row.click();
  await wait(150);
  assert.ok(sidebar.querySelector(".ext-search"), "the list stays in the sidebar");
  assert.ok(sidebar.querySelector(".ext-row"), "the rows stay in the sidebar");
  assert.equal(sidebar.querySelector(".ext-back"), null, "no back button replaces the list");
  assert.ok(sidebar.querySelector(".ext-row.selected"), "the clicked row is highlighted");
  assert.equal(page.hidden, false, "the detail page is shown in the main area");
  assert.match(page.querySelector(".ext-detail-tab-title").textContent, /^Extension: Sample Tools$/);
  assert.ok(page.querySelector(".ext-detail-close"), "the detail page has a close button");
  assert.deepEqual([...page.querySelectorAll(".ext-detail-tabs .ext-tab")].map((b) => b.textContent),
    ["README", "Features", "Changelog"]);
  assert.ok(page.querySelector(".ext-detail-metadata"), "the detail page has a metadata column");
});

test("the close button returns to the editor and clears the highlight", async () => {
  const { sidebar, page } = setup();
  await wait(150);
  sidebar.querySelector(".ext-row-main").click();
  await wait(150);
  page.querySelector(".ext-detail-close").click();
  await wait(20);
  assert.equal(page.hidden, true);
  assert.equal(page.querySelector(".ext-detail-page"), null, "the detail page is disposed");
  assert.equal(sidebar.querySelector(".ext-row.selected"), null);
  assert.ok(sidebar.querySelector(".ext-search"), "the sidebar list is still there");
});

test("installing from the detail page updates the sidebar list", async () => {
  const { sidebar, page, calls } = setup();
  await wait(150);
  sidebar.querySelector(".ext-row-main").click();
  await wait(150);
  const install = [...page.querySelectorAll(".ext-detail-actions button")].find((b) => b.textContent === "Install");
  assert.ok(install, "the detail page offers Install");
  install.click();
  await wait(250);
  assert.deepEqual(calls, ["install"]);
  assert.deepEqual(labels(page).sort(), ["Disable", "Uninstall"]);
  assert.ok(labels(sidebar).includes("Installed"), "the sidebar row now reads Installed");
});

test("disabling from the sidebar updates the detail page", async () => {
  const { sidebar, page, calls, installed } = setup();
  installed.push({ id: "sample.tools", displayName: "Sample Tools", version: "1.0.0", enabled: true });
  await wait(150);
  // Disable/Enable live on the Installed tab's rows.
  [...sidebar.querySelectorAll(".ext-tab")].find((b) => b.textContent === "Installed").click();
  await wait(150);
  sidebar.querySelector(".ext-row-main").click();
  await wait(150);
  assert.deepEqual(labels(page).sort(), ["Disable", "Uninstall"]);
  const disable = [...sidebar.querySelectorAll(".ext-row .ext-actions button")].find((b) => b.textContent === "Disable");
  assert.ok(disable, "the sidebar row offers Disable");
  disable.click();
  await wait(250);
  assert.deepEqual(calls, ["disable"]);
  assert.deepEqual(labels(page).sort(), ["Enable", "Uninstall"]);
});

test("uninstalling from the detail page updates the sidebar list", async () => {
  const { sidebar, page, calls, installed } = setup();
  installed.push({ id: "sample.tools", displayName: "Sample Tools", version: "1.0.0", enabled: true });
  await wait(150);
  sidebar.querySelector(".ext-row-main").click();
  await wait(150);
  const remove = [...page.querySelectorAll(".ext-detail-actions button")].find((b) => b.textContent === "Uninstall");
  assert.ok(remove, "the detail page offers Uninstall");
  remove.click();
  await wait(250);
  assert.deepEqual(calls, ["uninstall"]);
  assert.deepEqual(labels(page), ["Install"]);
  assert.deepEqual(labels(sidebar), ["Install"]);
});
