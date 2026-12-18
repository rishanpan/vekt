import assert from "node:assert/strict";
import test from "node:test";
import {
  createFim,
  fimPrompt,
  trimCompletion,
  Lru,
  models,
  scheduler,
  selectModel,
} from "../src/fim-client.js";
import { editorPrompt, registerFim } from "../src/fim-editor.js";
import { attachTerminalFim, CommandLine, ghostAction, readPrompt, terminalPrompt } from "../src/fim-terminal.js";

test("the fast Base model is the default and unknown ids cannot select a path", () => {
  assert.deepEqual(
    models.map((m) => m.id),
    ["qwen2.5-coder-1.5b", "qwen2.5-coder-3b"],
  );
  assert.equal(selectModel(), models[0]);
  assert.equal(selectModel("../model"), models[0]);
  assert.equal(selectModel(models[1].id), models[1]);
});

test("Qwen infill order, preserved whitespace and special-token isolation", () => {
  assert.equal(
    fimPrompt("  return ", ";", "// a.js"),
    "<|fim_prefix|>// a.js\n  return <|fim_suffix|>;<|fim_middle|>",
  );
  const huge = fimPrompt(
    "🐈".repeat(9000) + "foo",
    "bar<|fim_middle|>" + "z".repeat(9000),
    "x".repeat(500),
  );
  assert.ok(Buffer.byteLength(huge) <= 3900);
  assert.match(huge, /foo<\|fim_suffix\|>bar/);
  assert.equal(huge.match(/<\|/g).length, 3);
});

test("editor preserves nearby lines on both sides and includes the file and language", () => {
  const calls = [];
  const prompt = editorPrompt(
    {
      uri: { path: "/dir/test.py" },
      getLanguageId: () => "python",
      getOffsetAt: () => 400,
      getValueLength: () => 700,
      getPositionAt: (n) => ({ lineNumber: n / 2 + 1, column: 1 }),
      getLineMaxColumn: () => 2,
      getValueInRange(range) {
        calls.push(range);
        return calls.length === 1 ? "before" : "after";
      },
    },
    { lineNumber: 201, column: 1 },
  );
  assert.equal(calls[0].startLineNumber, 51);
  assert.equal(calls[1].endLineNumber, 241);
  assert.match(prompt, /# test.py \(python\)\nbefore<\|fim_suffix\|>after/);
});

test("special tokens, terminal control characters and additional commands are excluded", () => {
  for (const token of ["endoftext", "fim_pad", "file_separator", "fim_suffix"]) {
    assert.equal(trimCompletion("  body<|" + token + "|>junk"), "  body");
  }
  assert.equal(trimCompletion("a\nb"), "a\nb");
  assert.equal(trimCompletion("tus\r\nexit", true), "tus");
  for (const c of ["\x1b[A", "\t", "\x00", "\u202e", "\u009b"]) {
    assert.equal(trimCompletion("x" + c, true), "");
  }
});

test("LRU promotes hits and evicts the least recently used entry", () => {
  const cache = new Lru(2);
  cache.set("a", "1");
  cache.set("b", "2");
  assert.equal(cache.get("a"), "1");
  cache.set("c", "3");
  assert.equal(cache.get("b"), undefined);
  cache.clear();
  assert.equal(cache.get("a"), undefined);
});

function control() {
  const timers = new Map(),
    calls = [],
    stops = [];
  let i = 0;
  const clock = {
    setTimeout(fn, delay) {
      timers.set(++i, { fn, delay });
      return i;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };
  const queue = scheduler({
    clock,
    abort: (id) => stops.push(id),
    send: (args) => new Promise((resolve) => calls.push({ ...args, resolve })),
  });
  function fire(ms) {
    assert.equal(timers.size, 1);
    const [job] = timers.values();
    assert.equal(job.delay, ms);
    timers.clear();
    void job.fn();
  }
  return { queue, calls, stops, timers, fire };
}

test("debounce replaces pending work and cancels in-flight generations immediately", async () => {
  const { queue, calls, stops, fire } = control();
  const a = queue.request("a", "m", "abc");
  const b = queue.request("b", "m", "abcd");
  assert.equal(await a, "");
  fire(75);
  assert.equal(calls.length, 1);
  const c = queue.request("c", "m", "git st", true);
  assert.deepEqual(stops, [calls[0].requestId]);
  queue.cancel("b");
  assert.equal(await b, "");
  fire(90);
  calls[0].resolve("stale");
  calls[1].resolve("atus");
  assert.equal(await c, "atus");
  const repeat = queue.request("b", "m", "abcd");
  fire(75);
  queue.clear();
  assert.equal(await repeat, "");
});

test("backspace/retype hits the cache without a timer, with suffix, model and target isolation", async () => {
  const { queue, calls, fire, timers } = control();
  const prompt = fimPrompt("a", "b");
  const first = queue.request(1, "fast", prompt);
  fire(75);
  calls[0].resolve("hello");
  assert.equal(await first, "hello");
  assert.equal(await queue.request(2, "fast", prompt), "hello");
  assert.equal(timers.size, 0);
  for (const args of [
    ["fast", fimPrompt("a", "c")],
    ["slow", prompt],
    ["fast", prompt, true],
  ]) {
    const next = queue.request(3, ...args);
    assert.equal(timers.size, 1);
    queue.clear();
    assert.equal(await next, "");
  }
});

test("PTY input tracks insert, backspace, delete, home, end and Unicode cursor movement", () => {
  const line = new CommandLine();
  for (const input of ["gt", "\x1b[D", "i", "\x1b[C", " 😀", "\x7f", "stax", "\x1b[D", "\x1b[3~"])
    line.feed(input);
  assert.equal(line.text, "git sta");
  assert.equal(line.atEnd, true);
  line.feed("\x1b[H");
  assert.equal(line.cursor, 0);
  line.feed("\x1b[F");
  assert.ok(line.atEnd);
  line.feed("\x17");
  assert.equal(line.text, "git ");
  line.feed("\x1b[A");
  assert.ok(!line.valid);
  for (const reset of ["\r", "\n", "\x03", "\x15", "\x0c"]) {
    line.feed("echo foo");
    line.feed(reset);
    assert.equal(line.text, "");
    assert.equal(line.cursor, 0);
    assert.ok(line.valid);
  }
});

test("Tab and Right accept only at EOL, Escape consumes and ordinary keys pass through", () => {
  const action = (key, visible = true, end = true, extra = {}) =>
    ghostAction({ key, type: "keydown", ...extra }, visible, end);
  for (const key of ["Tab", "ArrowRight"]) {
    assert.equal(action(key), "accept");
    assert.equal(action(key, false), "pass");
    assert.equal(action(key, true, false), "dismiss");
    assert.equal(action(key, true, true, { ctrlKey: true }), "dismiss");
  }
  assert.equal(action("Escape"), "hide");
  assert.equal(action("Escape", false), "pass");
  assert.equal(action("x"), "dismiss");
  assert.equal(action("Enter"), "dismiss");
});

test("shell prompt contains cwd, shell, recent context and partial command, without sensitive output", () => {
  const prompt = terminalPrompt({
    shell: "powershell",
    cwd: "C:\\work",
    recent: ["build passed", "password: secret"],
    line: "git sta",
  });
  assert.ok(prompt.includes("pwsh at C:\\work"));
  assert.match(prompt, /build passed\nPS> git sta<\|fim_suffix\|>/);
  assert.doesNotMatch(prompt, /password|secret/);
});

test("only echoed commands in the live normal viewport can display suggestions", () => {
  const text = "PS C:\\work> git sta";
  const active = {
    type: "normal",
    baseY: 0,
    viewportY: 0,
    cursorY: 0,
    cursorX: text.length,
    getLine: () => ({ translateToString: (_, start, end) => text.slice(start, end) }),
  };
  const term = { buffer: { active }, cols: 80 };
  assert.equal(readPrompt(term, "git sta", "old").cwd, "C:\\work");
  assert.equal(readPrompt(term, "private", "old"), undefined);
  active.type = "alternate";
  assert.equal(readPrompt(term, "git sta", "old"), undefined);
  active.type = "normal";
  active.baseY = 3;
  assert.equal(readPrompt(term, "git sta", "old"), undefined);
});

test("Monaco uses native commands, defers to the suggest widget and unregisters on disable", async () => {
  let provider,
    listener,
    rules,
    active = true;
  const monaco = {
    languages: {
      registerInlineCompletionsProvider(selector, p) {
        assert.equal(selector, "*");
        provider = p;
        return {
          dispose() {
            provider = null;
          },
        };
      },
    },
    editor: {
      addKeybindingRules(r) {
        rules = r;
        return {
          dispose() {
            rules = null;
          },
        };
      },
    },
    KeyCode: { Tab: 2, Escape: 9, RightArrow: 17 },
    KeyMod: { CtrlCmd: 2048 },
  };
  const manager = registerFim(monaco, {
    subscribe(fn) {
      listener = fn;
      fn();
      return () => {};
    },
    active: () => active,
  });
  assert.ok(rules.every((r) => r.when.includes("!suggestWidgetVisible")));
  assert.deepEqual(
    rules.map((r) => r.command.split(".").pop()),
    ["commit", "acceptNextWord", "hide"],
  );
  assert.equal(
    await provider.provideInlineCompletions({}, {}, { selectedSuggestionInfo: {} }, {}),
    undefined,
  );
  active = false;
  listener();
  assert.equal(provider, null);
  manager.dispose();
  assert.equal(rules, null);
});

function fixture() {
  const settings = { "ai.inline.enabled": true };
  const calls = [];
  const data = { models: models.map((m) => ({ id: m.id, installed: false })) };
  const invoke = async (cmd, args) => {
    calls.push(cmd);
    if (cmd === "fim_status") return structuredClone(data);
    if (cmd === "fim_download_runtime") data.runtime = "bin/llama-server";
    if (cmd === "fim_download_model") data.models.find((m) => m.id === args.model).installed = true;
    if (cmd === "fim_start") data.ready = args.model;
    if (cmd === "fim_stop") data.ready = null;
    if (cmd === "fim_delete_model") {
      data.ready = null;
      data.models.find((m) => m.id === args.model).installed = false;
    }
  };
  return { settings, calls, client: createFim({ settings, save() {}, invoke }) };
}

test("local opt-in never downloads automatically and both surfaces can be disabled independently", async () => {
  const { settings, client, calls } = fixture();
  await client.configure("enabled", true);
  assert.equal(settings["ai.inline.enabled"], false);
  assert.ok(!calls.some((name) => name.startsWith("fim_download")));
  await client.install();
  assert.ok(client.active("editor") && client.active("terminal"));
  assert.ok(calls.indexOf("fim_download_runtime") < calls.indexOf("fim_download_model"));
  await client.configure("editor", false);
  assert.ok(!client.active("editor") && client.active("terminal"));
  await client.configure("terminal", false);
  assert.ok(!client.active("terminal") && !client.snapshot().ready);
  await client.configure("editor", true);
  assert.ok(client.active("editor") && !client.active("terminal"));
  await client.configure("model", models[1].id);
  assert.ok(!client.active("editor"));
  await client.install();
  assert.equal(client.snapshot().model.id, models[1].id);
  assert.equal(calls.filter((name) => name === "fim_download_runtime").length, 1);
  await client.remove();
  assert.ok(!client.snapshot().local.installed);
  await client.dispose();
});

test("cancelling during the runtime step prevents a queued model install", async () => {
  const calls = [];
  let stop, progress;
  const client = createFim({
    settings: {},
    save() {},
    async listen(name, fn) {
      assert.equal(name, "fim-progress");
      progress = fn;
      return () => {};
    },
    async invoke(cmd) {
      calls.push(cmd);
      if (cmd === "fim_status") return { runtime: null, models };
      if (cmd === "fim_download_runtime") {
        progress({ payload: { id: "runtime", received: 42, total: 99, phase: "downloading" } });
        return new Promise((resolve, reject) => {
          stop = () => reject(new Error("Download cancelled"));
        });
      }
      if (cmd === "fim_cancel_download") stop?.();
    },
  });
  try {
    await client.init();
    const install = client.install();
    assert.equal(client.snapshot().progress.received, 42);
    await client.cancelDownload();
    await install;
    assert.equal(client.snapshot().error, "");
    assert.equal(client.snapshot().busy, "");
    assert.ok(!calls.includes("fim_download_model"));
  } finally {
    await client.dispose();
  }
});

test("a cancelled startup cannot turn the pill back on or surface a stale error", async () => {
  let rejectStart;
  const client = createFim({
    settings: {},
    save() {},
    async invoke(cmd) {
      if (cmd === "fim_status")
        return { runtime: "/bin/llama-server", models: [{ ...models[0], installed: true }] };
      if (cmd === "fim_start")
        return new Promise((resolve, reject) => {
          rejectStart = reject;
        });
      if (cmd === "fim_stop") rejectStart?.(new Error("Start cancelled"));
    },
  });
  const first = client.configure("enabled", true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(client.snapshot().starting);
  await client.configure("enabled", false);
  await first;
  assert.equal(client.snapshot().error, "");
  assert.equal(client.snapshot().ready, false);
  assert.equal(client.active("editor"), false);
  await client.dispose();
});

test("failed downloads leave retry available without activating either provider", async () => {
  const client = createFim({
    settings: { "fim.enabled": true },
    save() {},
    async invoke(cmd) {
      if (cmd === "fim_status") return { runtime: "llama-server", models };
      if (cmd === "fim_download_model") throw new Error("SHA-256 mismatch");
    },
  });
  await client.refresh();
  await client.install();
  assert.match(client.snapshot().error, /SHA-256/);
  assert.equal(client.snapshot().busy, "");
  assert.equal(client.active("terminal"), false);
  assert.equal(client.active("editor"), false);
  await client.dispose();
});

for (const terminal of [false, true]) {
  test((terminal ? "terminal" : "editor") + " types through, erases and retypes without IPC", async () => {
    const { queue, calls, fire, timers } = control();
    const prefix = terminal ? "git st" : "const result = st";
    const prompt = (extra, suffix = ";") => fimPrompt(prefix + extra, suffix, "# work");
    const first = queue.request(1, "fast", prompt(""), terminal);
    fire(terminal ? 90 : 75);
    calls[0].resolve("atus --short");
    await first;
    for (const typed of ["a", "atu", "at", "a", "", "atus "]) {
      const expected = "atus --short".slice(typed.length);
      assert.equal(queue.lookup("fast", prompt(typed), terminal), expected);
      assert.equal(await queue.request(2, "fast", prompt(typed), terminal), expected);
    }
    assert.equal(timers.size, 0);
    assert.equal(calls.length, 1);
    assert.equal(queue.lookup("fast", prompt("a", "!"), terminal), undefined);
    assert.equal(queue.lookup("fast", prompt("a"), !terminal), undefined);
    assert.equal(queue.lookup("slow", prompt("a"), terminal), undefined);
    assert.equal(queue.lookup("fast", prompt("ax"), terminal), undefined);
    queue.clear();
    assert.equal(queue.lookup("fast", prompt("a"), terminal), undefined);
  });
}

test("sliding UTF-8 prompt windows stay within 2048 tokens with headroom", async () => {
  const { queue, calls, fire } = control();
  const prompt = (end, name = "a") =>
    fimPrompt("🐈".repeat(900) + "return " + end, "🐈".repeat(900), name.repeat(400));
  assert.ok(Buffer.byteLength(prompt("")) <= 1950);
  const a = queue.request("a", "m", prompt(""));
  fire(75);
  calls[0].resolve("café.length");
  await a;
  assert.equal(queue.lookup("m", prompt("café")), ".length");
  assert.equal(queue.lookup("m", prompt("café", "b")), undefined);
});

test("cancelled responses cannot poison the recent prefix cache", async () => {
  const { queue, calls, stops, fire } = control();
  const a = queue.request("a", "m", fimPrompt("a"));
  fire(75);
  queue.cancel("a");
  calls[0].resolve("bc");
  assert.equal(await a, "");
  assert.equal(stops.length, 1);
  assert.equal(queue.lookup("m", fimPrompt("ab")), undefined);
});

test("editor cancels at cursor movement, before a replacement provider request", async () => {
  const { queue, calls, stops, fire } = control();
  const events = {};
  const listen = (id) => (fn) => {
    events[id] = fn;
    return { dispose() { delete events[id]; } };
  };
  let provider;
  const monaco = {
    editor: { EditorOption: { readOnly: 1 }, addKeybindingRules: () => ({ dispose() {} }) },
    languages: { registerInlineCompletionsProvider(_, p) { provider = p; return { dispose() {} }; } },
    KeyCode: {}, KeyMod: {}, Range: { fromPositions: (pos) => pos },
  };
  const position = { lineNumber: 1, column: 2, equals: () => true };
  const model = {
    uri: { path: "a.py" }, getOffsetAt: () => 1, getPositionAt: () => position,
    getValueLength: () => 1, getValueInRange: () => "a", getLanguageId: () => "python",
    getVersionId: () => 1, isDisposed: () => false,
  };
  const editor = {
    hasTextFocus: () => true, getModel: () => model, getPosition: () => position,
    getSelection: () => ({ isEmpty: () => true }), getOption: () => false,
    createContextKey: () => ({ reset() {} }), getDomNode: () => null,
    onDidChangeCursorPosition: listen("cursor"), onDidChangeModelContent: listen("change"),
    onDidChangeModel: listen("model"), onDidBlurEditorText: listen("blur"), onDidDispose: listen("dispose"),
  };
  const handle = registerFim(monaco, {
    subscribe(fn) { fn(); return () => {}; }, active: () => true,
    request: (owner, prompt) => queue.request(owner, "m", prompt), cancel: queue.cancel,
  });
  handle.attach(editor);
  for (const name of ["cursor", "change", "blur", "model"]) {
    const response = provider.provideInlineCompletions(model, position, {}, {
      onCancellationRequested: () => ({ dispose() {} }),
    });
    fire(75);
    events[name]();
    assert.equal(stops.at(-1), calls.at(-1).requestId);
    calls.at(-1).resolve("obsolete");
    assert.equal(await response, undefined);
  }
  handle.dispose();
  assert.deepEqual(events, {});
});

test("terminal preserves the overlay across delayed echoes and only inserts visible text", async (t) => {
  const { queue, calls, fire, stops } = control();
  const events = {}, writes = [];
  const on = (name) => (fn) => {
    events[name] = fn;
    return { dispose() { delete events[name]; } };
  };
  let text = "$ ", keydown;
  const overlay = {
    style: {}, setAttribute() {}, remove() {},
    get scrollWidth() { return this.textContent.length * 10; },
  };
  const screen = {
    querySelector: () => null, classList: { add() {}, remove() {} }, append() {},
    getBoundingClientRect: () => ({ width: 120, height: 40 }),
  };
  const original = globalThis.document;
  globalThis.document = { activeElement: {}, createElement: () => overlay };
  t.after(() => {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  });
  const active = {
    type: "normal", baseY: 0, viewportY: 0, cursorY: 0,
    get cursorX() { return text.length; },
    getLine: () => ({ translateToString: (_, start, end) => text.slice(start, end) }),
  };
  const term = {
    element: { contains: () => true, querySelector: () => screen, addEventListener() {}, removeEventListener() {} },
    buffer: { active }, cols: 12, rows: 2, options: { fontSize: 16, fontFamily: "Consolas" },
    attachCustomKeyEventHandler(fn) { keydown = fn; }, hasSelection: () => false,
    onRender: on("render"), onCursorMove: on("move"), onScroll: on("scroll"),
    onResize: on("resize"), onSelectionChange: on("select"),
  };
  const client = {
    subscribe(fn) { fn(); return () => {}; }, active: () => true,
    lookup: (prompt) => queue.lookup("fast", prompt, true),
    request: (owner, prompt) => queue.request(owner, "fast", prompt, true),
    cancel: queue.cancel,
  };
  const ui = attachTerminalFim({ term, client, shell: "bash", cwd: "/tmp", running: () => true,
    write: (s) => writes.push(s) });
  t.after(() => ui.dispose());
  const press = (key) => keydown({ key, type: "keydown", preventDefault() {}, stopPropagation() {} });
  ui.input("git st");
  text += "git st";
  events.render();
  fire(90);
  calls[0].resolve("atus --short");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(overlay.textContent, "atus");
  assert.equal(overlay.style.left, "80px");
  for (const char of "at") {
    assert.equal(press(char), true);
    ui.input(char);
    assert.equal(overlay.hidden, false);
  }
  text += "at";
  events.render();
  assert.equal(overlay.textContent, "us");
  assert.equal(overlay.style.left, "100px");
  assert.equal(calls.length, 1);
  assert.equal(press("Tab"), false);
  assert.deepEqual(writes, ["us"]);
  assert.ok(overlay.hidden);
  ui.input("\r");
  ui.input("echo");
  text = "$ echo";
  events.render();
  fire(90);
  text = "$ ech";
  events.move();
  assert.deepEqual(stops, [calls[1].requestId]);
  calls[1].resolve("obsolete");
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(overlay.hidden);
});
