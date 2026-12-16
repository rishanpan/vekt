# Building Vekt

## Prerequisites

- Rust stable (`rustup`)
- Node.js 22.12 or newer
- Tauri system dependencies: https://v2.tauri.app/start/prerequisites/
  - **Windows**: Visual Studio Build Tools (Desktop development with C++) and WebView2
  - **Debian/Ubuntu**: `sudo apt install libwebkit2gtk-4.1-dev build-essential libssl-dev libayatana-appindicator3-dev librsvg2-dev`

## Steps

```bash
npm install
# newer npm versions may skip install scripts; if so run them yourself:
node scripts/prepare-icons.mjs
node scripts/prepare-pyright.mjs

npm run tauri dev                    # dev build with hot reload
npm run tauri build                  # Windows NSIS installer (default target)
npx tauri build --bundles deb        # Debian package on Linux
```

Output ends up in `src-tauri/target/release/bundle/`.

On Windows there are shortcuts: `RUN-DEV.bat`, `VERIFY-WINDOWS.bat` (deps, tests and Rust checks) and `BUILD-WINDOWS.bat`.

## Tests

```bash
npm test                 # frontend unit tests (node --test)
cd src-tauri && cargo check
```
