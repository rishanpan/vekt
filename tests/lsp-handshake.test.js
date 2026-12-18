import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const source = readFileSync(
  fileURLToPath(new URL("../src/lsp-manager.js", import.meta.url)),
  "utf8",
);

// rust-analyzer was measured answering `initialize` and then ignoring every
// later frame, because `initialized` never reached it. The handshake is
// mandatory in LSP and the page has to wait for it before it claims the server
// is ready, or a silent server is reported as working.
test("the handshake is sent and awaited before the server is reported ready", () => {
  const handshake = source.indexOf('await notify("initialized"');
  assert.ok(handshake !== -1, "initialized must be awaited, not fired and forgotten");
  const ready = source.indexOf('report("ready")');
  assert.ok(ready !== -1, "the start path reports ready somewhere");
  assert.ok(handshake < ready, "initialized must be awaited before ready is reported");
});

// Files opened during startup were queued but never sent, so the server came up
// without knowing about them and answered nothing for the open file.
test("files opened during startup are sent to the server before ready", () => {
  const openLoop = source.indexOf("for (const entry of [...open.values()])");
  assert.ok(openLoop !== -1, "the queued files must be flushed on start");
  const ready = source.indexOf('report("ready")');
  assert.ok(openLoop < ready, "queued opens must go out before the server is reported ready");
  const awaited = source.indexOf("await notify(\"textDocument/didOpen\"", openLoop);
  assert.ok(awaited !== -1, "a failed didOpen must fail the start instead of being dropped");
});
