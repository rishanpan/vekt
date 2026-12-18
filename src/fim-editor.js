import { fimPrompt } from "./fim-client.js";

export function editorPrompt(model, position) {
  const { lineNumber: line, column } = position;
  const offset = model.getOffsetAt(position);
  const from = model.getPositionAt(Math.max(0, offset - 2700));
  const to = model.getPositionAt(Math.min(model.getValueLength(), offset + 850));
  const first = Math.max(1, line - 150, from.lineNumber);
  const last = Math.min(line + 40, to.lineNumber);
  const prefix = model.getValueInRange({
    startLineNumber: first,
    startColumn: first === from.lineNumber ? from.column : 1,
    endLineNumber: line,
    endColumn: column,
  });
  const suffix = model.getValueInRange({
    startLineNumber: line,
    startColumn: column,
    endLineNumber: last,
    endColumn: last === to.lineNumber ? to.column : model.getLineMaxColumn(last),
  });
  const language = model.getLanguageId();
  const marker = /^(python|shell|ruby|powershell|yaml|perl|r|julia|dockerfile)$/.test(language)
    ? "#"
    : /^(sql|lua|haskell)$/.test(language)
      ? "--"
      : language === "latex"
        ? "%"
        : "//";
  const name = model.uri.path.split("/").pop();
  return prefix.trim()
    ? fimPrompt(prefix, suffix, marker + " " + name + " (" + language + ")")
    : "";
}

export function registerFim(monaco, client) {
  let registration;
  const handles = new Map();
  const provider = {
    displayName: "Vekt local completion",
    debounceDelayMs: 0,
    async provideInlineCompletions(model, position, context, token) {
      if (
        !client.active("editor") ||
        token.isCancellationRequested ||
        context.selectedSuggestionInfo
      )
        return;
      const editor = [...handles.keys()].find((ed) => ed.hasTextFocus() && ed.getModel() === model);
      if (
        !editor ||
        !editor.getSelection()?.isEmpty() ||
        editor.getOption(monaco.editor.EditorOption.readOnly)
      )
        return;
      const prompt = editorPrompt(model, position);
      if (!prompt) return;
      const version = model.getVersionId();
      const owner = {};
      const subscription = token.onCancellationRequested(() => client.cancel(owner));
      try {
        const insertText = await client.request(owner, prompt);
        if (
          !insertText.trim() ||
          token.isCancellationRequested ||
          model.isDisposed() ||
          version !== model.getVersionId() ||
          !editor.hasTextFocus() ||
          editor.getModel() !== model ||
          !editor.getPosition()?.equals(position) ||
          !client.active("editor")
        )
          return;
        return {
          items: [{ insertText, range: monaco.Range.fromPositions(position) }],
          suppressSuggestions: false,
        };
      } finally {
        subscription.dispose();
      }
    },
    disposeInlineCompletions(list) {
      list.items.length = 0;
    },
  };
  const unsubscribe = client.subscribe(() => {
    const active = client.active("editor");
    if (active && !registration)
      registration = monaco.languages.registerInlineCompletionsProvider("*", provider);
    if (!active && registration) {
      registration.dispose();
      registration = null;
      for (const ed of handles.keys()) ed.trigger("fim", "editor.action.inlineSuggest.hide", {});
    }
    for (const key of handles.values()) key.set(active);
  });
  const when =
    "vektLocalFim && editorTextFocus && inlineSuggestionVisible && !suggestWidgetVisible && !inSnippetMode && !editorReadonly";
  const bindings = monaco.editor.addKeybindingRules([
    {
      keybinding: monaco.KeyCode.Tab,
      command: "editor.action.inlineSuggest.commit",
      when: when + " && !editorTabMovesFocus",
    },
    {
      keybinding: monaco.KeyMod.CtrlCmd | monaco.KeyCode.RightArrow,
      command: "editor.action.inlineSuggest.acceptNextWord",
      when,
    },
    { keybinding: monaco.KeyCode.Escape, command: "editor.action.inlineSuggest.hide", when },
  ]);
  function attach(editor) {
    if (handles.has(editor)) return;
    const key = editor.createContextKey("vektLocalFim", client.active("editor"));
    handles.set(editor, key);
    editor.onDidDispose(() => handles.delete(editor));
  }
  return {
    attach,
    dispose() {
      unsubscribe();
      bindings.dispose();
      registration?.dispose();
      for (const key of handles.values()) key.reset();
      handles.clear();
    },
  };
}
