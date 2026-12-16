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
export function enableTextMate(monaco, id) {
  if (registrations.has(id)) return registrations.get(id);
  const job = queue
    .catch(() => {})
    .then(async () => {
      const name = Object.hasOwn(names, id) ? names[id] : id;
      if (!name) return false;
      const { createHighlighter, bundledLanguages } = await import("shiki");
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
      return true;
    });
  queue = job;
  registrations.set(id, job);
  job.catch(() => registrations.delete(id));
  return job;
}
