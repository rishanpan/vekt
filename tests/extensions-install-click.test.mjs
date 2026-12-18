import test from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { renderExtensionsPage } from "../src/extensions-page.js";

// The page owns its own repaints: a search completing, an icon arriving and a
// finished action all call render(). A repaint used to hand out a fresh signal
// and abort the previous one, so an Install that was still downloading was
// cancelled by a repaint, and the cancellation was swallowed. The button looked
// inert: no spinner, no error, and the row snapped back to its unclicked state.

const entry = {
  namespace: "sample",
  name: "tools",
  version: "1.0.0",
  files: { download: "https://open-vsx.org/api/sample/tools/1.0.0/file/sample.tools-1.0.0.vsix" },
  url: "https://open-vsx.org/api/sample/tools",
};

function dom() {
  const { document } = parseHTML("<html><body><div id='host'></div></body></html>");
  globalThis.document = document;
  globalThis.MutationObserver = class { observe() {} disconnect() {} takeRecords() { return []; } };
  return document;
}

function fetcher(state = {}) {
  return async (url, options) => {
    const body = String(url);
    if (body.includes("/api/-/search"))
      return { ok: true, json: async () => ({ extensions: [entry], totalSize: 1 }), headers: new Map(), body: null };
    if (body.endsWith(".vsix")) {
      state.downloadSignal = options?.signal;
      // A real package is several megabytes, so the download is still running
      // when the page repaints.
      await wait(120);
      const bytes = new Uint8Array([80, 75, 3, 4]);
      const file = typeof File === "function" ? new File([bytes], "sample.tools.vsix") : bytes;
      return { ok: true, blob: async () => file, headers: new Map(), body: null };
    }
    return { ok: true, json: async () => ({}), blob: async () => new Blob([]), headers: new Map(), body: null };
  };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("a repaint while an install is running does not cancel it", async () => {
  const document = dom();
  const host = document.getElementById("host");
  const errors = [];
  let reached = 0;
  const pageSignal = new AbortController();
  const state = {};
  const install = async () => { reached += 1; };

  renderExtensionsPage(host, {
    signal: pageSignal.signal,
    initialQuery: "tools",
    fetcher: fetcher(state),
    loadInstalled: async () => ({ ok: true, list: [] }),
    getManifest: async () => ({ contributes: { commands: [{ command: "sample.run" }] } }),
    install,
    uninstall: async () => {},
    setEnabled: async () => {},
    onError: (error) => errors.push(String(error?.message || error)),
  });

  await wait(150);
  const button = host.querySelector(".ext-button");
  assert.ok(button, "the search result renders an Install button");

  button.click();
  await wait(20);
  // A real repaint while the install is still in flight. Typing in the search
  // box calls render() the same way an arriving icon or a finished action does,
  // and before the fix that repaint aborted the signal the install was holding.
  const search = host.querySelector(".ext-search");
  assert.ok(search, "the page renders a search box");
  search.value = "tool";
  const { Event: DomEvent } = search.ownerDocument.defaultView || globalThis;
  search.dispatchEvent(new DomEvent("input", { bubbles: true }));

  await wait(400);
  assert.equal(reached, 1, "the install still reached the installer despite a repaint");
  assert.deepEqual(errors, [], "a repaint is not an error the user should see");
});

test("disposing the page still cancels a running install", async () => {
  const document = dom();
  const host = document.getElementById("host");
  const controller = new AbortController();
  let started = 0;
  let finished = 0;

  renderExtensionsPage(host, {
    signal: controller.signal,
    initialQuery: "tools",
    fetcher: fetcher(),
    loadInstalled: async () => ({ ok: true, list: [] }),
    getManifest: async () => ({ contributes: { commands: [{ command: "sample.run" }] } }),
    install: async () => {
      started += 1;
      finished += 1;
    },
    uninstall: async () => {},
    setEnabled: async () => {},
    onError: () => {},
  });

  await wait(150);
  const button = host.querySelector(".ext-button");
  assert.ok(button, "the search result renders an Install button");
  button.click();
  // Abort while the download is still in flight, the way closing the page does.
  await wait(20);
  controller.abort();
  await wait(400);
  assert.equal(started, 0, "disposing the page must still cancel the install");
});
