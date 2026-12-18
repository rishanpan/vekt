import { fimPrompt } from "./fim-client.js";

export function editorPrompt(model, position) {
  const { lineNumber: line, column } = position;
  const offset = model.getOffsetAt(position);
  const from = model.getPositionAt(Math.max(0, offset - 1200));
  const to = model.getPositionAt(Math.min(model.getValueLength(), offset + 440));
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
      const handle = handles.get(editor);
      handle.cancel();
      const owner = {};
      handle.owner = owner;
      const subscription = token.onCancellationRequested(() => client.cancel(owner));
      try {
        const hit = client.lookup?.(prompt);
        const insertText = hit ?? await client.request(owner, prompt);
        if (
          handle.owner !== owner ||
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
        if (hit === undefined) handle.fade();
        return {
          enableForwardStability: true,
          items: [{ insertText, range: monaco.Range.fromPositions(position) }],
          suppressSuggestions: false,
        };
      } finally {
        if (handle.owner === owner) handle.owner = null;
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
    for (const handle of handles.values()) {
      if (!active) handle.cancel();
      handle.key.set(active);
    }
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
    const node = editor.getDomNode();
    let timer;
    function steady() {
      clearTimeout(timer);
      node?.classList.remove("fim-arriving");
    }
    const handle = {
      key,
      owner: null,
      cancel() {
        steady();
        if (handle.owner) client.cancel(handle.owner);
        handle.owner = null;
      },
      fade() {
        steady();
        node?.classList.add("fim-arriving");
        timer = setTimeout(steady, 140);
      },
      dispose() {
        handle.cancel();
        for (const event of events) event.dispose();
        key.reset();
        handles.delete(editor);
      },
    };
    const events = [
      editor.onDidChangeModelContent(handle.cancel),
      editor.onDidChangeCursorPosition(handle.cancel),
      editor.onDidChangeModel(handle.cancel),
      editor.onDidBlurEditorText(handle.cancel),
      editor.onDidDispose(handle.dispose),
    ];
    handles.set(editor, handle);
  }
  return {
    attach,
    dispose() {
      unsubscribe();
      bindings.dispose();
      registration?.dispose();
      for (const handle of handles.values()) handle.dispose();
      handles.clear();
    },
  };
}
