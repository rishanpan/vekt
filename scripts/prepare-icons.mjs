/* Material Icon Theme MIT upstream: https://github.com/material-extensions/vscode-material-icon-theme
   Copies its complete installed icon folder and generates file/folder associations for Vekt. */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const base = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(import.meta.url);
const pkgPath = req.resolve("material-icon-theme/package.json");
const upstream = path.dirname(pkgPath);
const src = path.join(upstream, "icons");
const dest = path.join(base, "public", "material-icons");
if (!fs.existsSync(src))
  throw new Error("Missing Material Icon Theme SVG directory in npm dependency");
fs.mkdirSync(dest, { recursive: true });
fs.cpSync(src, path.join(dest, "icons"), { recursive: true, force: true });
const mod = await import("material-icon-theme");
if (typeof mod.generateManifest !== "function")
  throw new Error("material-icon-theme generateManifest is unavailable");
const manifest = await mod.generateManifest();
if (!manifest?.iconDefinitions) throw new Error("Invalid Material Icon Theme manifest");
fs.writeFileSync(path.join(dest, "manifest.json"), JSON.stringify(manifest));
const license = path.join(upstream, "LICENSE");
if (fs.existsSync(license)) fs.copyFileSync(license, path.join(dest, "LICENSE"));
const count = fs.readdirSync(path.join(dest, "icons")).filter((f) => f.endsWith(".svg")).length;
console.log(
  `[vekt] Material Icon Theme assets installed: ${count} SVGs with original filename/folder mapping.`,
);
