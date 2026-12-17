# Known issues

Things I know about in 0.2.0. If you hit something else, please open an issue.

- **The Windows installer isn't code-signed.** Windows SmartScreen may show a warning the first time you run it. Check the SHA256 in the release notes if you want to be sure you got the right file.
- **Rust, Go and C/C++ IntelliSense needs the toolchain installed.** Pyright ships with Vekt for Python, and the TypeScript, HTML, CSS and JSON servers are bundled too. Rust, Go and C/C++ use rust-analyzer, gopls and clangd from your machine, and without them those languages get highlighting only.
- **Python support needs Node.js.** Pyright runs on Node, so Node.js has to be on your PATH for Python analysis to work.
- **Codemonkey needs an OpenRouter key.** Get one at openrouter.ai; add it in Settings > AI and it is stored in your system keychain. Without it the panel opens but cannot answer, and inline completions stay off.
- **Codemonkey can't be signed in to anything else.** It reads and writes files under the folder you opened and runs commands you approve. Anything outside that folder is out of reach, and every command waits for your Allow.
- **Inline completions send code to the model you pick.** Only the last 2000 characters before the cursor go out, but that is still your code. Turn the setting off to stop it entirely.
- **An extension host process per extension.** Each one is a Node process that keeps running while the app is open, so a heavy extension shows up as its own process.
- **Linux downloads are .deb only.** There's no AppImage or RPM yet, and no macOS build. On other distros you can [build from source](building.md).
- **File size limits.** Text files over 8 MiB won't open in the editor, and the image/PDF/SQLite viewers stop at 32 MiB.
- **Up to eight terminals at once.** You have to close one before opening a ninth.
- **Open VSX extensions are themes and icons only.** Vekt never runs extension code, so VS Code extensions that add features won't work.
