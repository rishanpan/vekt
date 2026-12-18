import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MARKERS,
  ancestry,
  detectRoot,
  settingKey,
  overrideFor,
  enabledFor,
  serverIds,
  serverLabel,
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

// null and "" are different answers. "" is a marker at the workspace root,
// which is a real project; null is no marker anywhere. Collapsing the two made
// a project rooted at a single Cargo.toml look like one with no marker at all.
test("a marker at the workspace root is the root, not a miss", () => {
  assert.equal(detectRoot("rust", "src/deep", files("Cargo.toml")), "");
  assert.equal(detectRoot("python", "pkg", files("pkg/pyproject.toml")), "pkg");
  // A language with no markers declared simply has no root of its own.
  assert.equal(detectRoot("go", "cmd/app", files("go.mod")), null);
});

test("no marker anywhere is null, so a lone file still gets a server", () => {
  assert.equal(detectRoot("rust", "src/deep", files()), null);
  assert.equal(detectRoot("python", "", files()), null);
});

test("only markers of the right language count", () => {
  const exists = files("Cargo.toml", "src/main.rs");
  assert.equal(detectRoot("rust", "src", exists), "");
  // A tsconfig-only workspace is still a root for TypeScript, and no marker
  // for a language with none declared.
  assert.equal(detectRoot("typescript", "src", files("tsconfig.json")), "");
  // A checkout is the fallback root for Rust, the same way it is for Python:
  // a single .rs file in a repository belongs to that repository.
  assert.deepEqual(MARKERS.rust, ["Cargo.toml", ".git"]);
  assert.equal(detectRoot("plaintext", "src", exists), null);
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

test("only the languages we can host carry a server", () => {
  for (const id of ["python", "typescript", "javascript", "json", "html", "css", "rust"]) {
    assert.equal(serverIds.includes(id), true);
    assert.notEqual(serverLabel(id), id);
  }
  // Go and the C family need toolchains we do not ship, so they stay out
  // rather than promise a server that can never start.
  for (const id of ["go", "c", "cpp"]) {
    assert.equal(serverIds.includes(id), false);
  }
});

test("a repository root hosts a lone Rust file", () => {
  const exists = files(".git", "notes/main.rs");
  assert.equal(detectRoot("rust", "notes", exists), "");
});
