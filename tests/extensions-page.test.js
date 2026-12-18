import test from "node:test";
import assert from "node:assert/strict";
import {
  classifySupport, fetchChangelog, fetchDetail, fetchReadme,
  manifestContributions, searchRegistryPage, supportInfo,
} from "../src/marketplace.js";
import {
  canManageInstalled, dedupeInstalled, featureGroups, installedListState,
  readInstalled, shouldFallBackToThemeContribution, nativeInstallInvoker,
  stripHtmlFromMarkdown,
} from "../src/extensions-page.js";
import { renderMarkdown } from "../src/markdown-lite.js";

const item = {
  id: "sample.tools",
  namespace: "sample",
  name: "tools",
};

test("data-only contribution points need no code and are fully supported", () => {
  for (const key of ["themes", "iconThemes", "snippets", "keybindings", "commands"]) {
    assert.equal(classifySupport({ [key]: [{ id: "sample" }] }), "Supported");
  }
  assert.match(supportInfo({ themes: [{}] }).reason, /themes/);
});

test("a package that ships unmeasured code is experimental", () => {
  assert.equal(classifySupport({ hasMain: true, commands: [{ command: "example" }] }, "someone.unknown"), "Experimental");
  assert.match(supportInfo({ hasMain: true }, "someone.unknown").reason, /runs code/);
});

// These four were each run against the host, so the badge states what it saw
// rather than what the manifest alone suggests.
test("measured extensions that only need rendering are supported", () => {
  const rendered = ["jock.svg", "oderwat.indent-rainbow", "christian-kohler.path-intellisense"];
  for (const id of rendered) {
    assert.equal(classifySupport({ hasMain: true }, id), "Supported", id);
    assert.match(supportInfo({ hasMain: true }, id).reason, /Vekt renders/);
  }
});

test("measured extensions on a missing rendering path stay experimental", () => {
  for (const id of ["usernamehw.errorlens", "formulahendry.auto-rename-tag", "esbenp.prettier-vscode", "dbaeumer.vscode-eslint"]) {
    assert.equal(classifySupport({ hasMain: true }, id), "Experimental", id);
    assert.match(supportInfo({ hasMain: true }, id).reason, /^Activates, but /);
  }
});

test("a missing rendering path outranks a safe contribution", () => {
  assert.equal(classifySupport({ hasMain: true, themes: [{}] }, "usernamehw.errorlens"), "Experimental");
});

test("experimental contributions take precedence over supported ones", () => {
  assert.equal(classifySupport({ program: {}, themes: [{}] }), "Experimental");
  assert.equal(classifySupport({ notebooks: [{}] }), "Experimental");
  assert.equal(classifySupport({ extensionKind: ["workspace"], snippets: [{}], hasMain: true }), "Experimental");
  assert.match(supportInfo({ extensionKind: ["workspace"] }).reason, /workspace/);
});

test("unsupported manifests do not acquire a supported badge", () => {
  assert.equal(classifySupport({ webviews: [{}] }), "Unsupported");
  assert.equal(classifySupport({ terminal: [{}], themes: [{}] }), "Unsupported");
  assert.equal(classifySupport({ debuggers: [{}] }), "Unsupported");
  assert.equal(classifySupport({ themes: [], extensionKind: ["ui"] }), "Unsupported");
  assert.equal(classifySupport({}), "Unsupported");
});

test("manifestContributions reads the manifest and preserves real feature values", async () => {
  const signal = new AbortController().signal;
  const manifest = {
    extensionKind: ["workspace"],
    contributes: {
      commands: [{ command: "sample.run", title: "Run Sample" }],
      languages: [{ id: "sample" }],
      themes: [{ label: "Sample Dark" }],
      iconThemes: [{ label: "Sample Icons" }],
      snippets: [{ language: "sample", path: "./sample.json" }],
      configuration: [{ properties: { "sample.enabled": {} } }],
    },
  };
  const fetcher = async (url, options) => {
    assert.equal(url, "https://open-vsx.org/api/sample/tools/latest/file/package.json");
    assert.equal(options.signal, signal);
    return { ok: true, json: async () => manifest };
  };
  const contributions = await manifestContributions(item, { fetcher, signal });
  assert.deepEqual(contributions, { ...manifest.contributes, extensionKind: ["workspace"], hasMain: false });
  assert.deepEqual(featureGroups(contributions), [
    ["Commands", ["Run Sample (sample.run)"]],
    ["Languages", ["sample"]],
    ["Color themes", ["Sample Dark"]],
    ["Icon themes", ["Sample Icons"]],
    ["Snippets", ["sample · ./sample.json"]],
    ["Configuration", ["sample.enabled"]],
  ]);
  // This package declares themes and snippets and ships no code of its own.
  assert.equal(classifySupport(contributions), "Supported");
  assert.deepEqual(await manifestContributions(item, {
    manifest, signal, fetcher: () => assert.fail("Local manifests must not fetch"),
  }), contributions);
});

test("loadInstalled returns a successful empty result only on an empty list", async () => {
  const empty = await readInstalled(async (command) => {
    assert.equal(command, "extensions_list");
    return [];
  });
  assert.deepEqual(empty, { ok: true, list: [] });
  assert.equal(installedListState(empty), "empty");
  const ready = await readInstalled(async () => [{ id: "sample.tools", enabled: true, version: "1.0.0" }]);
  assert.equal(ready.ok, true);
  assert.equal(installedListState(ready), "ready");
});

test("loadInstalled preserves rejected invokes and invalid response shapes", async () => {
  const failure = await readInstalled(async () => {
    throw Error("registry unavailable");
  });
  assert.deepEqual(failure, { ok: false, error: "registry unavailable" });
  assert.equal(installedListState(failure), "error");
  for (const invalid of [undefined, null, {}, ""]) {
    const result = await readInstalled(async () => invalid);
    assert.deepEqual(result, { ok: false, error: "Invalid installed extension list" });
    assert.equal(installedListState(result), "error");
  }
});

test("dedupe preserves first appearance and prefers versioned native records", async () => {
  const fake = { id: "Sample.Tools", name: "Fake theme" };
  const other = { id: "other.extension", enabled: true, version: "2.0.0" };
  const native = { id: "sample.tools", enabled: false, version: "1.0.0" };
  const later = { id: "sample.tools", enabled: true, version: "3.0.0" };
  assert.deepEqual(dedupeInstalled([fake, other, native, later]), [native, other]);
  assert.deepEqual(dedupeInstalled([native, fake, other]), [native, other]);
  assert.deepEqual(await readInstalled(async () => [native, other], [fake]), {
    ok: true, list: [native, other],
  });
});

test("malformed records remain read-only without hiding other installed entries", async () => {
  const malformed = { id: "sample.tools", version: "1.0.0" };
  const missingId = { enabled: true, version: "1.0.0" };
  const native = { id: "other.extension", enabled: false, version: "1.0.0" };
  assert.equal(canManageInstalled(malformed), false);
  assert.equal(canManageInstalled(missingId), false);
  assert.equal(canManageInstalled(native), true);
  assert.equal(canManageInstalled(null), false);
  const result = await readInstalled(async () => [null, malformed, missingId, native]);
  assert.deepEqual(result.list, [{}, malformed, missingId, native]);
  assert.equal(installedListState(result), "ready");
});

test("theme fallback is allowed only for the two exact manifest messages", () => {
  const allowed = [
    "The extension's publisher, name or version is not valid.",
    "Extension manifest is too large.",
  ];
  for (const message of allowed) {
    assert.equal(shouldFallBackToThemeContribution(message), true);
    assert.equal(shouldFallBackToThemeContribution(new Error(message)), true);
  }
  for (const message of [
    "The package contains no extension",
    "already installed",
    "VSIX too large",
    "unsafe path",
    "arrived incomplete",
    "The package is not valid",
    "too many files",
    "Remove the installed copy",
    "publisher",
    "The extension's publisher, name or version is not valid. Additional text",
    "Extension manifest is too large",
    "",
    null,
  ]) assert.equal(shouldFallBackToThemeContribution(message), false);
});

test("registry pages use 30 items, offsets and the correct sort order", async () => {
  const signal = new AbortController().signal;
  for (const [query, offset, sortBy] of [[" sample ", 30, "relevance"], ["", 0, "downloadCount"]]) {
    const fetcher = async (url, options) => {
      const parsed = new URL(url);
      assert.equal(parsed.pathname, "/api/-/search");
      assert.equal(parsed.searchParams.get("query"), query.trim());
      assert.equal(parsed.searchParams.get("size"), "30");
      assert.equal(parsed.searchParams.get("offset"), String(offset));
      assert.equal(parsed.searchParams.get("sortBy"), sortBy);
      assert.equal(parsed.searchParams.get("sortOrder"), "desc");
      assert.equal(options.signal, signal);
      return {
        ok: true,
        json: async () => ({
          totalSize: offset + 2,
          extensions: [{ namespace: "sample", name: "tools", downloadCount: 123 }],
        }),
      };
    };
    const result = await searchRegistryPage(query, { offset, fetcher, signal });
    assert.equal(result.items[0].id, "sample.tools");
    assert.equal(result.hasMore, true);
  }
});

test("detail and markdown requests use registry paths and the caller's signal", async () => {
  const signal = new AbortController().signal;
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push(new URL(url).pathname);
    assert.equal(options.signal, signal);
    return {
      ok: true,
      status: 200,
      json: async () => ({ license: "MIT" }),
      text: async () => "# Sample",
    };
  };
  assert.deepEqual(await fetchDetail(item, { fetcher, signal }), { license: "MIT" });
  assert.equal(await fetchReadme(item, { fetcher, signal }), "# Sample");
  assert.equal(await fetchChangelog(item, { fetcher, signal }), "# Sample");
  assert.deepEqual(calls, [
    "/api/sample/tools/latest",
    "/api/sample/tools/latest/file/README.md",
    "/api/sample/tools/latest/file/CHANGELOG.md",
  ]);
  const missing = async () => ({ ok: false, status: 404 });
  assert.equal(await fetchReadme(item, { fetcher: missing, signal }), null);
  assert.equal(await fetchChangelog(item, { fetcher: missing, signal }), null);
  await assert.rejects(fetchReadme(item, {
    signal, fetcher: async () => ({ ok: false, status: 503 }),
  }), /503/);
});

test("native install cleans only same-id local theme contributions after success", async () => {
  const extension = { id: "sample.tools", version: "1.0.0", enabled: true };
  const removed = [];
  const legacy = [{ id: "sample.tools" }, { id: "Sample.Tools" }, { id: "other.theme" }];
  const invoke = nativeInstallInvoker(async (command, args) => {
    assert.equal(command, "extensions_install");
    assert.deepEqual(args, { fixture: "untouched" });
    return extension;
  }, legacy, async (id) => removed.push(id));
  assert.equal(await invoke("extensions_install", { fixture: "untouched" }), extension);
  assert.deepEqual(removed, ["sample.tools", "Sample.Tools"]);
});

test("native install propagates genuine errors and permits only manifest fallback", async () => {
  const removed = () => assert.fail("Failed installations must not remove contributions");
  const invalid = nativeInstallInvoker(async () => {
    throw Error("The extension's publisher, name or version is not valid.");
  }, [{ id: "sample.tools" }], removed);
  assert.equal(await invalid("extensions_install", {}), null);
  const failed = nativeInstallInvoker(async () => {
    throw Error("The package contains an unsafe path");
  }, [{ id: "sample.tools" }], removed);
  await assert.rejects(failed("extensions_install", {}), /unsafe path/);
  const cleanupFailed = nativeInstallInvoker(async () => ({ id: "sample.tools" }),
    [{ id: "sample.tools" }], async () => {
      throw Error("Extension manifest is too large.");
    });
  await assert.rejects(cleanupFailed("extensions_install", {}), /manifest is too large/);
});

test("a registry README loses its HTML instead of showing it as source", () => {
  const readme = [
    '<p align="center">',
    '<img src="logo.png" alt="Logo">',
    "</p>",
    "",
    '<h1 align="center">Material Icon Theme</h1>',
    "",
    '<a href="https://example.org/x"><img src="b.svg" alt="Rating"></a>',
    "",
    "## Features",
    "<br>",
  ].join("\n");
  const clean = stripHtmlFromMarkdown(readme);
  assert.ok(!/[<>]/.test(clean), clean);
  assert.match(clean, /Material Icon Theme/);
  assert.match(clean, /## Features/);
  // The logo and badge are dropped rather than printed as stray words.
  assert.ok(!clean.includes("Logo"), clean);
});

test("a stripped README renders as markdown with no escaped tags", () => {
  const html = renderMarkdown(stripHtmlFromMarkdown("<h2>Usage</h2>\n<b>bold</b> and `code`"));
  assert.match(html, /<h2>Usage<\/h2>/);
  assert.ok(!/&lt;|&gt;/.test(html), html);
});

test("markdown that was already clean is left alone", () => {
  const source = "# Title\n\n- one\n- two\n";
  assert.equal(stripHtmlFromMarkdown(source).trim(), source.trim());
});
