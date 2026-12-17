import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MARKERS,
  ancestry,
  detectRoot,
  settingKey,
  overrideFor,
  enabledFor,
  statusText,
} from "../src/lsp-roots.js";

const files = (...paths) => (p) => paths.includes(p);

test("ancestry runs from the deepest folder up to the root", () => {
  assert.deepEqual(ancestry("src/app/lib"), ["src/app/lib", "src/app", "src", ""]);
  assert.deepEqual(ancestry(""), [""]);
  assert.deepEqual(ancestry("src//x/./y"), ["src/x/y", "src/x", "src", ""]);
});

test("a tsconfig near the file wins over a package.json higher up", () => {
  const exists = files("web/client/tsconfig.json", "package.json");
  assert.equal(detectRoot("typescript", "web/client/src", exists), "web/client");
  assert.equal(detectRoot("javascript", "web/client/src", exists), "web/client");
});

test("no marker means the workspace root itself", () => {
  assert.equal(detectRoot("rust", "src/deep", files()), "");
  assert.equal(detectRoot("python", "pkg", files("pkg/pyproject.toml")), "pkg");
  assert.equal(detectRoot("go", "cmd/app", files("go.mod")), "");
});

test("only markers of the right language count", () => {
  const exists = files("Cargo.toml", "src/main.rs");
  assert.equal(detectRoot("rust", "src", exists), "");
  assert.equal(detectRoot("typescript", "src", exists), "");
  assert.deepEqual(MARKERS.rust, ["Cargo.toml"]);
  assert.equal(detectRoot("plaintext", "src", exists), "");
});

test("settings read back with sane defaults", () => {
  assert.equal(settingKey("rust", "enabled"), "lsp.rust.enabled");
  assert.equal(overrideFor({ "lsp.c.path": "  /opt/llvm/bin/clangd " }, "c"), "/opt/llvm/bin/clangd");
  assert.equal(overrideFor({}, "c"), "");
  assert.equal(enabledFor({}, "go"), true);
  assert.equal(enabledFor({ "lsp.go.enabled": false }, "go"), false);
  assert.equal(enabledFor({ "lsp.go.enabled": "no" }, "go"), true);
});

test("status line joins the languages that have something to say", () => {
  assert.equal(
    statusText({ Pyright: "ready", "rust-analyzer": "idle", clangd: "" }),
    "Pyright: ready · rust-analyzer: idle",
  );
  assert.equal(statusText({}), "");
});
