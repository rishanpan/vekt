import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
const src = new URL("../node_modules/pyright/", import.meta.url),
  dest = new URL("../src-tauri/resources/pyright/", import.meta.url);
if (!existsSync(new URL("langserver.index.js", src)))
  throw Error("Missing Pyright language server");
rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
cpSync(src, dest, { recursive: true });
