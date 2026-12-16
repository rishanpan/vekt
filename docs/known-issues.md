# Known issues

Things I know about in 0.1.3. If you hit something else, please open an issue.

- **Terminal shell picker says "PowerShell" on Linux.** On Linux and other non-Windows systems both shell options start `/bin/sh`, but the dropdown and the terminal tabs still use the Windows names "PowerShell" and "Command Prompt".
- **The Windows installer isn't code-signed.** Windows SmartScreen may show a warning the first time you run it. Check the SHA256 in the release notes if you want to be sure you got the right file.
- **Python is the only language with IntelliSense.** The bundled Pyright server gives diagnostics, hover, go-to-definition and rename for Python. Other languages get syntax highlighting, but no completions or diagnostics from a language server.
- **Python support needs Node.js.** Pyright runs on Node, so Node.js has to be on your PATH for Python analysis to work.
- **Linux downloads are .deb only.** There's no AppImage or RPM yet, and no macOS build. On other distros you can [build from source](building.md).
- **File size limits.** Text files over 8 MiB won't open in the editor, and the image/PDF/SQLite viewers stop at 32 MiB.
- **Up to eight terminals at once.** You have to close one before opening a ninth.
- **Open VSX extensions are themes and icons only.** Vekt never runs extension code, so VS Code extensions that add features won't work.
- **Old icon default in the v0.1.3 installers.** The published v0.1.3 builds still default to the "Color" icons. Pick Material in Settings > icons, or build from source, until the next release.
