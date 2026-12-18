import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));

// The resources the bundler reads are gitignored copies of the source tree. A
// build used to ship whatever the copies held at install time, so the packaged
// sidecar ran code that no longer existed in the repo. `npm run build` now
// syncs first, and this pins the build script to that order.
test("the build syncs the packed resources before it bundles", () => {
  const scripts = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).scripts;
  const build = scripts.build;
  const sync = build.indexOf("scripts/sync-resources.mjs");
  const vite = build.indexOf("vite build");
  assert.ok(sync !== -1, "the build must run scripts/sync-resources.mjs");
  assert.ok(vite !== -1, "the build must still run vite");
  assert.ok(sync < vite, "resources must be synced before vite bundles them");
});

// A packed copy that is older than its source is exactly the stale-resource
// bug, so the sync script has to notice it and repack rather than trust it.
test("the sync script repacks when a packed resource is older than its source", () => {
  const work = mkdtempSync(join(tmpdir(), "vekt-sync-"));
  try {
    const scripts = join(work, "scripts");
    const source = join(work, "src/agent");
    const target = join(work, "src-tauri/resources/agent");
    mkdirSync(scripts, { recursive: true });
    mkdirSync(source, { recursive: true });
    mkdirSync(target, { recursive: true });
    writeFileSync(join(source, "main.js"), "current\n");
    writeFileSync(join(target, "main.js"), "stale\n");
    // Stamp the copy an hour older than its source: the whole point is that a
    // stale copy is noticed by date, not rewritten only because time moved.
    const past = new Date(Date.now() - 3600_000);
    utimesSync(join(target, "main.js"), past, past);
    writeFileSync(
      join(scripts, "sync-resources.mjs"),
      readFileSync(join(repo, "scripts/sync-resources.mjs"), "utf8").replace(
        /const packs = \[[\s\S]*?\n\];/,
        'const packs = [{ name: "agent", source: join(repo, "src/agent"), target: join(resources, "agent"), script: "scripts/prepare-agent.mjs" }];',
      ),
    );
    const prepare = join(scripts, "prepare-agent.mjs");
    writeFileSync(prepare, 'import { cpSync } from "node:fs";\ncpSync("src/agent", "src-tauri/resources/agent", { recursive: true });\n');

    execFileSync(process.execPath, [join(scripts, "sync-resources.mjs")], { cwd: work, stdio: "pipe" });
    assert.equal(readFileSync(join(target, "main.js"), "utf8"), "current\n");

    const second = execFileSync(process.execPath, [join(scripts, "sync-resources.mjs")], { cwd: work, encoding: "utf8" });
    assert.match(second, /current/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
