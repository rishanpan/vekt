// Lazy TextMate syntax grammars. This uses Shiki's local JS regex engine and
// Monaco's public token-provider API, not an extension host or remote CDN.
const names = {
  shell: "shellscript",
  vb: "vb",
  bat: "bat",
  systemverilog: "system-verilog",
  objectivec: "objective-c",
  cpp: "cpp",
  razor: "razor",
  plaintext: null,
};
// Monaco themes use prefix matching; choose a recognizable, innermost scope.
const family =
  /^(?:comment|constant|entity|keyword|markup|meta\.embedded|punctuation|storage|string|support|variable|invalid|operator|number|type|tag|attribute|source\.regexp)(?:\.|$)/;
export function scopeFor(scopes) {
  for (let i = scopes.length - 1; i >= 0; i--) if (family.test(scopes[i])) return scopes[i];
  return "";
}
class State {
  constructor(stack = null) {
    this.stack = stack;
  }
  clone() {
    return new State(this.stack);
  }
  equals(other) {
    return (
      this.stack === other.stack || !!(this.stack && other.stack && this.stack.equals(other.stack))
    );
  }
}
let highlighter,
  queue = Promise.resolve();
const registrations = new Map();
const loadedLanguages = new WeakMap();
export function enableTextMate(monaco, id) {
  if (registrations.has(id)) return registrations.get(id);
  const job = queue
    .catch(() => {})
    .then(async () => {
      const name = Object.hasOwn(names, id) ? names[id] : id;
      if (!name) return false;
      const { createHighlighter, bundledLanguages, bundledLanguagesInfo } = await import("shiki");
      if (!bundledLanguages[name]) return false;
      if (!highlighter) {
        const { createJavaScriptRegexEngine } = await import("shiki/engine/javascript");
        highlighter = await createHighlighter({
          themes: [],
          langs: [],
          engine: createJavaScriptRegexEngine(),
        });
      }
      await highlighter.loadLanguage(name);
      const grammar = highlighter.getLanguage(name);
      let warned = false;
      monaco.languages.setTokensProvider(id, {
        getInitialState: () => new State(),
        tokenize(line, state) {
          if (line.length > 20000)
            return { tokens: [{ startIndex: 0, scopes: "" }], endState: state };
          try {
            const r = grammar.tokenizeLine(line, state.stack, 30);
            return {
              tokens: r.tokens.map((t) => ({
                startIndex: t.startIndex,
                scopes: scopeFor(t.scopes),
              })),
              endState: new State(r.ruleStack),
            };
          } catch (e) {
            if (!warned) {
              warned = true;
              console.warn("TextMate tokenization fallback for " + id, e);
            }
            return { tokens: [{ startIndex: 0, scopes: "" }], endState: state };
          }
        },
      });
      const loaded = loadedLanguages.get(monaco) || new Map();
      const info = bundledLanguagesInfo.find((entry) => entry.id === name || entry.aliases?.includes(name));
      for (const alias of [id, name, ...(info ? [info.id, ...(info.aliases || [])] : [])]) {
        loaded.set(alias.toLowerCase(), id);
      }
      loadedLanguages.set(monaco, loaded);
      return true;
    });
  queue = job;
  registrations.set(id, job);
  job.catch(() => registrations.delete(id));
  return job;
}

export function loadedFenceLanguage(language, loaded) {
  return loaded?.get(String(language).toLowerCase()) || null;
}

export function colorizeLoadedFence(monaco, source, language) {
  const id = loadedFenceLanguage(language, loadedLanguages.get(monaco));
  // The installed provider uses the already-loaded grammar and the active
  // Monaco token theme. No language or theme is loaded for a chat fence.
  return id ? Promise.resolve().then(() => monaco.editor.colorize(source, id, { tabSize: 1 })) : null;
}
