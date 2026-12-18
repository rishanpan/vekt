// Ghost text: one suggestion at a time, cheap and quiet. Everything that
// decides *whether* to ask, *what context* to send and *whether a reply is
// still wanted* is pure, so the rules can be tested without an editor.

/** Debounce after the last keystroke, before the first request. */
export const defaultDebounceMs = 350;
/** Below this many characters before the cursor a suggestion is noise. */
export const minPrefixChars = 3;
/** Cost control: the request carries this much of the file, and no more. */
export const maxContextChars = 2000;

/**
 * Decides whether a typing event should start a request. The editor calls this
 * on every change, so it has to be cheap and side-effect free.
 */
export function shouldRequest({ text, enable, hasKey, running, lastRequestAt, now, debounceMs }) {
  if (!enable || !hasKey) return false;
  if (running) return false;
  if (!text || text.trim().length < minPrefixChars) return false;
  if (now - lastRequestAt < (debounceMs ?? defaultDebounceMs)) return false;
  return true;
}

/** The part of the file before the cursor, capped from the end so the end wins. */
export function prefixOf(text, cursorOffset, limit = maxContextChars) {
  const prefix = String(text).slice(0, Math.max(0, cursorOffset));
  return prefix.length <= limit ? prefix : prefix.slice(prefix.length - limit);
}

/** The language hint sent with the request; a path, never its contents. */
export function languageOf(path) {
  const name = String(path || "").split(/[\\/]/).pop() || "";
  const extension = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  return (
    {
      py: "python",
      js: "javascript",
      mjs: "javascript",
      cjs: "javascript",
      jsx: "javascript",
      ts: "typescript",
      tsx: "typescript",
      rs: "rust",
      go: "go",
      c: "c",
      h: "c",
      cc: "cpp",
      cpp: "cpp",
      hpp: "cpp",
      java: "java",
      kt: "kotlin",
      cs: "csharp",
      rb: "ruby",
      php: "php",
      sh: "shell",
      css: "css",
      scss: "css",
      html: "html",
      json: "json",
      toml: "toml",
      yml: "yaml",
      yaml: "yaml",
      sql: "sql",
      md: "markdown",
      sv: "systemverilog",
    }[extension] || "plaintext"
  );
}

/**
 * Cleans what a model sends. It often wraps the suggestion in a fence or
 * repeats the prefix; both would be inserted twice, so both are removed.
 */
export function cleanSuggestion(reply, prefix, maxLines) {
  let text = String(reply || "").replace(/\r\n?/g, "\n");
  const fence = /^\s*```[^\n]*\n([\s\S]*?)\n?```\s*$/.exec(text);
  if (fence) text = fence[1];
  // A reply that restates the last line would duplicate it on insert.
  const lastLine = prefix.split("\n").at(-1) || "";
  if (lastLine.trim() && text.startsWith(lastLine)) text = text.slice(lastLine.length);
  // Trailing blank lines are the end of the file, not content.
  text = text.replace(/\s+$/, "");
  if (!text.trim()) return "";
  const lines = text.split("\n").slice(0, Math.max(1, maxLines || 3));
  // A block comment opened and not closed would break the following code.
  const joined = lines.join("\n");
  const opened = /\/\*/.test(joined) && joined.lastIndexOf("*/") < joined.lastIndexOf("/*");
  return opened ? "" : joined;
}

/** One Monaco inline-completions provider for every language. */
export function createGhostText({ monaco, invoke, settings, hasKey, onState, notify }) {
  let enabled = false;
  let provider = null;
  let controller = null;
  let lastRequestAt = 0;
  let running = false;
  let lastError = "";

  const report = (state) => onState?.(state);

  function stop() {
    controller?.abort();
    controller = null;
  }

  /** Asks Rust for a completion; the key never leaves that side. */
  async function requestInline(request) {
    const started = Date.now();
    const reply = await invoke("ai_inline_complete", request);
    lastRequestAt = Date.now();
    report({ state: "ready", latencyMs: lastRequestAt - started });
    return reply;
  }

  async function update(value) {
    enabled = !!value;
    if (!enabled) {
      stop();
      report({ state: "off" });
      return;
    }
    report({ state: hasKey() ? "ready" : "no key" });
    void provider;
  }

  function register() {
    if (provider) return provider;
    provider = monaco.languages.registerInlineCompletionsProvider("*", {
      async provideInlineCompletions(model, position, context, token) {
        if (!enabled || !hasKey()) return { items: [] };
        const now = Date.now();
        const prefix = prefixOf(model.getValue(), model.getOffsetAt(position));
        if (
          !shouldRequest({
            text: prefix,
            enable: enabled,
            hasKey: hasKey(),
            running,
            lastRequestAt,
            now,
            debounceMs: settings()["ai.inline.debounceMs"],
          })
        )
          return { items: [] };
        stop();
        controller = new AbortController();
        running = true;
        try {
          const reply = await requestInline({
            generation: context?.triggerKind ?? 0,
            language: languageOf(model.uri.path),
            prefix,
            path: model.uri.path,
            model: settings()["ai.inline.model"] || "",
            maxLines: settings()["ai.inline.maxLines"] || 3,
          });
          if (token?.isCancellationRequested || !enabled) return { items: [] };
          const text = cleanSuggestion(reply?.text || "", prefix, settings()["ai.inline.maxLines"] || 3);
          lastError = reply?.error || "";
          if (lastError) notify(`Inline completion: ${lastError}`);
          if (!text) return { items: [] };
          return {
            items: [
              {
                insertText: text,
                range: new monaco.Range(
                  position.lineNumber,
                  position.column,
                  position.lineNumber,
                  position.column,
                ),
              },
            ],
            enableForwardStability: true,
          };
        } catch (error) {
          lastError = error?.message || String(error);
          report({ state: "error", message: lastError });
          return { items: [] };
        } finally {
          running = false;
        }
      },
      handleItemDidShow() {},
      disposeInlineCompletions(list) { list.items.length = 0; },
    });
    return provider;
  }

  return {
    update,
    register,
    stop,
    dispose() {
      enabled = false;
      stop();
      provider?.dispose();
      provider = null;
    },
    isRunning: () => running,
    lastError: () => lastError,
  };
}

export { defaultDebounceMs as debounce };
