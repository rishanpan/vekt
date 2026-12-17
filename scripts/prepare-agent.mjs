// Packs the Codemonkey sidecar into the app's resources. The sidecar is plain
// Node, so it resolves the coding agent from the node_modules folder that sits
// next to it; npm builds that folder, because the agent package pulls a tree of
// runtime dependencies that would rot if they were listed here by hand.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repo = new URL("../", import.meta.url);
const agentSource = fileURLToPath(new URL("src/agent/", repo));
const resources = fileURLToPath(new URL("src-tauri/resources/", repo));
const pack = resources + "agent-pack/";
const target = resources + "agent/";

const agentPackage = JSON.parse(
  readFileSync(fileURLToPath(new URL("node_modules/@mariozechner/pi-coding-agent/package.json", repo)), "utf8"),
);
const pinned = JSON.parse(readFileSync(fileURLToPath(new URL("package.json", repo)), "utf8")).dependencies[
  "@mariozechner/pi-coding-agent"
];
if (agentPackage.version !== pinned) {
  throw Error(`The installed agent core is ${agentPackage.version}, not the pinned ${pinned}. Run npm ci.`);
}

// A separate prefix keeps the app's own dev dependencies out of the bundle.
rmSync(pack, { recursive: true, force: true });
mkdirSync(pack, { recursive: true });
writeFileSync(
  pack + "package.json",
  JSON.stringify({ name: "vekt-agent-pack", private: true, dependencies: { "@mariozechner/pi-coding-agent": pinned } }),
);
execFileSync("npm", ["install", "--omit=dev", "--no-audit", "--no-fund", "--loglevel=error"], {
  cwd: pack,
  stdio: "inherit",
});

if (!existsSync(pack + "node_modules/@mariozechner/pi-coding-agent/package.json")) {
  throw Error("The agent core did not install into the resource pack");
}

rmSync(target, { recursive: true, force: true });
cpSync(agentSource, target, { recursive: true });
// The page and the sidecar share this module, so it travels above the sidecar.
cpSync(fileURLToPath(new URL("src/agent-wire.js", repo)), resources + "agent-wire.js");
// The sidecar imports the agent core by name from here.
rmSync(pack + "package.json", { force: true });
rmSync(pack + "package-lock.json", { force: true });
cpSync(pack + "node_modules", target + "node_modules", { recursive: true, dereference: true });
rmSync(pack, { recursive: true, force: true });

console.log("Prepared the Codemonkey sidecar with its agent dependencies");
