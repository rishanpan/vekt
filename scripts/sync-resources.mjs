// Refreshes the packed runtime resources from the source tree before a build.
//
// `src-tauri/resources/{agent,ext-host}/` are gitignored copies that the bundler
// reads, and they used to be written only by `postinstall`. That meant a build
// shipped whatever was on disk at install time, so source edits to the sidecar or
// the extension host silently never reached the deb. Comparing mtimes here keeps
// a build honest and still costs nothing when the copies are already current.
import { existsSync, readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
const resources = join(repo, "src-tauri/resources");

const packs = [
  { name: "agent", source: join(repo, "src/agent"), target: join(resources, "agent"), script: "scripts/prepare-agent.mjs" },
  { name: "ext-host", source: join(repo, "src/ext-host"), target: join(resources, "ext-host"), script: "scripts/prepare-ext-host.mjs" },
];

// Newest mtime under `dir`, ignoring the installed dependency trees, which the
// prepare scripts generate themselves and which dominate a full walk.
function newest(dir) {
  let latest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const path = join(dir, entry.name);
    const stat = statSync(path);
    const stamp = entry.isDirectory() ? newest(path) : stat.mtimeMs;
    if (stamp > latest) latest = stamp;
  }
  return latest;
}

let stale = false;
for (const pack of packs) {
  if (!existsSync(pack.target)) {
    stale = true;
    continue;
  }
  const source = existsSync(pack.source) ? newest(pack.source) : 0;
  const target = newest(pack.target);
  if (source > target) stale = true;
}

if (!stale) {
  console.log("Packed resources are current");
  process.exit(0);
}

for (const pack of packs) {
  console.log(`Refreshing the ${pack.name} resources`);
  execFileSync(process.execPath, [join(repo, pack.script)], { cwd: repo, stdio: "inherit" });
}
