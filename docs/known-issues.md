# Known issues

Things I know about in 0.2.0. If you hit something else, please open an issue.

- **The Windows installer isn't code-signed.** Windows SmartScreen may show a warning the first time you run it. Check the SHA256 in the release notes if you want to be sure you got the right file.
- **IntelliSense covers seven languages.** Python, TypeScript, JavaScript, JSON, HTML and CSS get completions, hover and diagnostics from servers bundled with the app; Rust gets them from rust-analyzer when it is on your PATH. Go and the C family are syntax highlighting only, because their toolchains are not bundled.
- **Rust needs rust-analyzer installed.** The other four ship inside the app; Rust uses rust-analyzer from your PATH, and without it Rust files get highlighting only.
- **Python support needs Node.js.** Pyright runs on Node, so Node.js has to be on your PATH for Python analysis to work.
- **Codemonkey needs an OpenRouter key.** Get one at openrouter.ai; add it in Settings > AI and it is stored in your system keychain. Without it the panel opens but cannot answer, and inline completions stay off.
- **Codemonkey can't be signed in to anything else.** It reads and writes files under the folder you opened and runs commands you approve. Anything outside that folder is out of reach, and every command waits for your Allow.
- **Inline completions send code to the model you pick.** Only the last 2000 characters before the cursor go out, but that is still your code. Turn the setting off to stop it entirely.
- **Linux downloads are .deb only.** There's no AppImage or RPM yet, and no macOS build. On other distros you can [build from source](building.md).
- **File size limits.** Text files over 8 MiB won't open in the editor, and the image/PDF/SQLite viewers stop at 32 MiB.
- **Up to eight terminals at once.** You have to close one before opening a ninth.
- **Open VSX extensions are themes and icons only.** Vekt never runs extension code, so VS Code extensions that add features won't work.
