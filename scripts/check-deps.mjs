import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
const source = readFileSync(new URL("../src/editor.js", import.meta.url), "utf8");
for (const [, id] of source.matchAll(/from ['"](monaco-editor\/[^'"]+)\?worker['"]/g)) {
  const path = fileURLToPath(import.meta.resolve(id));
  if (!existsSync(path)) throw Error(`Missing Monaco worker ${id}: ${path}`);
  console.log("Verified", id);
}

for (const id of ["shiki", "shiki/engine/javascript", "pyright/package.json"]) {
  const path = fileURLToPath(import.meta.resolve(id));
  if (!existsSync(path)) throw Error(`Missing dependency ${id}`);
  console.log("Verified", id);
}
if (!existsSync(new URL("../src-tauri/resources/pyright/langserver.index.js", import.meta.url)))
  throw Error("Missing prepared Pyright resources. Run npm install again.");
