# Vekt 0.3.0 local completion

Extract the patch at the root of the full Vekt repository. It includes complete changed files. Keep the rest of the repository, including the resource preparation scripts and the other native modules. The lockfile resolves the supplied Cargo manifest. No new npm dependencies are required. Linux uses the Debian bundle target and Windows retains NSIS.

## First use

1. Open the **FIM** button in the status bar or go to **Settings → AI / Autocomplete**.
2. Select the fast 1.5B model or the larger 3B model. Click **Install runtime and model**. When Vekt finds a usable executable, **Download model** installs just the weights.
3. Enable local completion and select Editor, Terminal or both. Local completion disables OpenRouter inline suggestions. Switching local completion off leaves cloud suggestions off until explicitly enabled. Codemonkey and language servers have separate settings.
4. Wait for **Ready**. The first launch loads the model into memory. After ten minutes without an inference request the server shuts down. The next uncached request starts it again.

| Surface | Accept | Dismiss |
| --- | --- | --- |
| Editor, including splits | Tab for all, Ctrl+Right for one word | Esc |
| Terminal at the end of a command | Tab or Right | Esc |

The editor yields to the normal suggestion menu. The terminal checks the echoed input and prompt before painting a suffix. Acceptance writes the visible suffix without Enter. Review commands before running them. Alternate screens, hidden input, unrecognized prompts, shell history replacement, shell tab expansion and insufficient space can suppress terminal completion. Enter or Ctrl+C resets tracking. A standard Bash, PowerShell or CMD prompt provides the most predictable results.

## Runtime and data

- The executable search order is the app data directory under `fim/bin`, followed by absolute directories on PATH. Use a trusted llama-server build. If the PATH build lacks the required flags, install the pinned release in Settings.
- The [llama.cpp b11429 release](https://github.com/ggml-org/llama.cpp/releases/tag/b11429) supplies Ubuntu x64 CPU and Windows x64 CPU archives. Vekt unpacks the server and companion libraries. GPU acceleration depends on the selected runtime.
- The default [QuantFactory 1.5B Base](https://huggingface.co/QuantFactory/Qwen2.5-Coder-1.5B-GGUF) file is 986,048,352 bytes. The [bartowski 3B Base](https://huggingface.co/bartowski/Qwen2.5-Coder-3B-GGUF) file is 1,929,903,200 bytes. Both use Q4_K_M. The files are downloaded only on request.
- Streaming installs use a temporary directory, expected byte length and pinned SHA-256. Cancel discards the unfinished file. A retry restarts that file. A completed runtime remains available if a subsequent model download is cancelled.
- The data directory is normally `$XDG_DATA_HOME/com.vekt.ide/fim` on Linux, defaulting to `~/.local/share/com.vekt.ide/fim`, and `%APPDATA%\com.vekt.ide\fim` on Windows. Delete model removes the selected GGUF.
- Completion requests use authenticated loopback HTTP with proxies and redirects disabled. The editor sends bounded surrounding text and the file name. The terminal sends recent visible context, the shell, a directory hint and partial input. The in-memory cache holds up to 32 entries. Disable terminal completion in sensitive sessions.
- Editor and terminal delays are 200 and 220 ms. A cache hit bypasses this delay. Model loading, prompt evaluation and generation time vary with hardware and context length.

## Checks

From a complete checkout with the usual Vekt prerequisites, run these commands from the repository root.

```sh
node --test tests/fim.test.mjs
cargo fetch --manifest-path src-tauri/Cargo.toml --locked
cargo test --manifest-path src-tauri/Cargo.toml --locked --offline --lib fim::tests
npm run tauri dev
```

Offline builds need the locked crates and platform development tools already installed. Once the model and runtime are installed, local completions can run offline.

For a release check on each target, cancel a download, retry, switch models, and check both editor panes. In a shell, type `git sta` and accept a visible suggestion. Confirm that it stays editable. Disable each surface independently, then close Vekt and confirm that its child process exits. Test the installer on a clean machine without a preinstalled llama-server.

## Verification scope

The supplied source was a subset of the application. The FIM module and Tauri command registrations were compiled in isolation using the supplied manifest and generated lockfile. Linux ran the six Rust unit tests. Windows x64 GNU passed a cross-target Cargo check. The JavaScript suite has 16 tests.

Additional Linux checks exercised the pinned archive formats, live HTTPS progress, real model loading, streaming, request cancellation, model switching, and idle cleanup. A browser harness exercised Monaco 0.55.1 and xterm 5.5 with a real Bash PTY and local 1.5B inference. The settings flow used simulated IPC responses. On this CPU the final short Rust smoke prompts took about 0.7–0.9 seconds on 1.5B and 0.9–1.4 seconds on 3B after loading, excluding UI debounce. These are sample timings. Full desktop builds, native Windows execution and packaged installers remain unverified.
