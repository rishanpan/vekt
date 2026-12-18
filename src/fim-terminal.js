import { fimPrompt, trimCompletion } from "./fim-client.js";

const RESET = /[\r\n\x03\x15\x0c]/;
const unsafe =
  /(?:password|passphrase|api[_-]?key|secret|access[_-]?token|authorization|bearer\s+|--token\b|(?:^|\s)-p\s+\S+)/i;

export class CommandLine {
  constructor() {
    this.reset();
  }
  reset() {
    this.text = "";
    this.cursor = 0;
    this.valid = true;
  }
  get atEnd() {
    return this.valid && this.cursor === this.text.length;
  }
  feed(input) {
    if (RESET.test(input)) {
      this.reset();
      return;
    }
    if (!this.valid) return;
    const left = this.text.slice(0, this.cursor);
    const right = this.text.slice(this.cursor);
    const prev = Array.from(left).pop()?.length || 0;
    const next = Array.from(right)[0]?.length || 0;
    switch (input) {
      case "\x1b[D":
      case "\x1bOD":
      case "\x02":
        this.cursor -= prev;
        break;
      case "\x1b[C":
      case "\x1bOC":
      case "\x06":
        this.cursor += next;
        break;
      case "\x1b[H":
      case "\x1bOH":
      case "\x1b[1~":
      case "\x01":
        this.cursor = 0;
        break;
      case "\x1b[F":
      case "\x1bOF":
      case "\x1b[4~":
      case "\x05":
        this.cursor = this.text.length;
        break;
      case "\x7f":
      case "\b":
        this.cursor -= prev;
        this.text = left.slice(0, this.cursor) + right;
        break;
      case "\x1b[3~":
        this.text = left + right.slice(next);
        break;
      case "\x0b":
        this.text = left;
        break;
      case "\x17":
        this.text = left.replace(/\S+\s*$/u, "") + right;
        this.cursor = this.text.length - right.length;
        break;
      default: {
        const text = input.replace(/^\x1b\[200~([\s\S]*)\x1b\[201~$/, "$1");
        // Shell history and native tab expansion may replace the whole line.
        if (/[\p{Cc}]/u.test(text) || this.text.length + text.length > 4096) {
          this.valid = false;
          this.text = "";
          this.cursor = 0;
          break;
        }
        this.text = left + text + right;
        this.cursor += text.length;
      }
    }
  }
}

export function terminalPrompt({ shell, cwd, recent, line }) {
  const name = shell === "powershell" ? "pwsh" : shell;
  const marker = name === "cmd" ? ">" : name === "pwsh" ? "PS>" : "$";
  const context = recent
    .filter((s) => s.trim() && !unsafe.test(s))
    .slice(-4)
    .map((s) => s.slice(-140).replace(/[\x00-\x1f]/g, ""))
    .join("\n");
  return fimPrompt(
    (context ? context + "\n" : "") + marker + " " + line,
    "\n",
    "# " + name + " at " + cwd,
  );
}

export function ghostAction(event, visible, atEnd) {
  if (!visible || event.type !== "keydown") return "pass";
  if (event.key === "Escape") return "hide";
  if (
    atEnd &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !event.isComposing &&
    ["Tab", "ArrowRight"].includes(event.key)
  )
    return "accept";
  return "dismiss";
}

// Anchor to the echoed command in the normal buffer. Never propose in a
// password field, an alternate-screen app or a scrolled-back viewport.
export function readPrompt(term, text, cwd) {
  const b = term.buffer.active;
  if (b.type !== "normal" || b.baseY !== b.viewportY || b.cursorX >= term.cols) return;
  let row = b.baseY + b.cursorY;
  const current = b.getLine(row);
  if (!current || current.translateToString(true, b.cursorX).trim()) return;
  let before = current.translateToString(false, 0, b.cursorX);
  while (row > 0 && b.getLine(row)?.isWrapped && before.length < 4500) {
    before = b.getLine(--row).translateToString(false) + before;
  }
  if (!before.endsWith(text)) return;
  const prompt = before.slice(0, -text.length).trimEnd();
  if (!/[#$%>❯➜→λ»›]$/u.test(prompt) || unsafe.test(prompt + " " + text)) return;
  const directory =
    prompt.match(/^(?:PS\s+)?([A-Za-z]:\\.*)>$/i)?.[1] ||
    prompt.match(/:([~/][^#$]*)[#$]$/)?.[1]?.trim();
  const recent = [];
  for (let i = Math.max(0, row - 5); i < row; i++) {
    recent.push(b.getLine(i)?.translateToString(true) || "");
  }
  return { recent, cwd: directory || cwd, x: b.cursorX, y: b.cursorY, row: b.baseY + b.cursorY };
}

export function attachTerminalFim({ term, client, shell, cwd, write, running }) {
  const screen = term.element.querySelector(".xterm-screen");
  const overlay = document.createElement("span");
  overlay.className = "fim-terminal-ghost";
  overlay.setAttribute("aria-hidden", "true");
  overlay.hidden = true;
  screen.append(overlay);
  const line = new CommandLine();
  const owner = {};
  let generation = 0,
    ghost = "",
    proposed = "",
    visible = "",
    anchor,
    waiting = false,
    disposed = false,
    echoTimer;
  const active = () =>
    !disposed &&
    running() &&
    client.active("terminal") &&
    term.element.contains(document.activeElement) &&
    !term.hasSelection();
  const same = (point) => point && anchor && point.x === anchor.x && point.row === anchor.row &&
    point.cwd === anchor.cwd;
  function cancel() {
    generation++;
    clearTimeout(echoTimer);
    waiting = false;
    client.cancel(owner);
    anchor = null;
  }
  function hide() {
    ghost = proposed = visible = "";
    screen.classList.remove("fim-showing");
    overlay.hidden = true;
    overlay.textContent = "";
  }
  function dismiss() {
    cancel();
    hide();
  }
  function position(point) {
    const box = screen.getBoundingClientRect();
    const width = box.width / term.cols;
    const height = box.height / term.rows;
    if (!width || !height) return dismiss();
    const cursor = screen.querySelector(".xterm-cursor");
    const caret = cursor?.getBoundingClientRect();
    const left = caret?.width ? caret.left - box.left : point.x * width;
    const top = caret?.height ? caret.top - box.top : point.y * height;
    const room = box.width - left;
    if (room < 1 || top < 0 || top >= box.height) return dismiss();
    const { fontFamily, fontSize, fontWeight, letterSpacing } = term.options;
    Object.assign(overlay.style, {
      left: left + "px",
      top: top + "px",
      maxWidth: room + "px",
      fontFamily,
      fontWeight: String(fontWeight ?? "normal"),
      fontSize: fontSize + "px",
      lineHeight: (caret?.height || height) + "px",
      letterSpacing: cursor ? getComputedStyle(cursor).letterSpacing : (letterSpacing || 0) + "px",
    });
    overlay.hidden = false;
    screen.classList.add("fim-showing");
    // Clip at a grapheme boundary. Tab must never submit a hidden suffix.
    if (overlay.textContent !== ghost) overlay.textContent = ghost;
    visible = ghost;
    if (overlay.scrollWidth > Math.round(room)) {
      const parts = Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(ghost),
        (item) => item.segment);
      let low = 0, high = parts.length;
      while (low + 1 < high) {
        const mid = (low + high) >> 1;
        overlay.textContent = parts.slice(0, mid).join("");
        if (overlay.scrollWidth <= Math.round(room)) low = mid;
        else high = mid;
      }
      visible = parts.slice(0, low).join("");
      if (!visible.trim()) return dismiss();
      overlay.textContent = visible;
    }
  }
  async function render() {
    if (!active() || !line.atEnd || !line.text.trim()) return dismiss();
    const point = readPrompt(term, line.text, cwd);
    if (!waiting) {
      if (!same(point)) return dismiss();
      if (ghost) position(point);
      return;
    }
    // Never predict a caret position from keydown. Keep the prior overlay
    // until the shell actually echoes the edit, then update it in place.
    if (!point) {
      const buffer = term.buffer.active;
      if (buffer.type !== "normal" || buffer.baseY !== buffer.viewportY) dismiss();
      return;
    }
    clearTimeout(echoTimer);
    waiting = false;
    anchor = point;
    const version = generation;
    const prompt = terminalPrompt({ ...point, shell, line: line.text });
    const cached = client.lookup?.(prompt, true);
    if (cached === undefined) hide();
    const result = cached ?? await client.request(owner, prompt, true);
    if (generation !== version) return;
    const suffix = trimCompletion(result, true);
    const now = readPrompt(term, line.text, cwd);
    if (!suffix.trim() || !active() || !same(now) || suffix.startsWith("```")) return dismiss();
    ghost = suffix;
    proposed = line.text + ghost;
    position(now);
  }
  function input(data) {
    cancel();
    if (!client.active("terminal")) {
      hide();
      return line.reset();
    }
    line.feed(data);
    const editing = data === "\x7f" || data === "\b" || !/[\p{Cc}]/u.test(data) ||
      data.startsWith("\x1b[200~");
    if (!editing || !line.atEnd || !line.text.trim() || unsafe.test(line.text)) return hide();
    if (!proposed.startsWith(line.text) || proposed === line.text) hide();
    waiting = true;
    echoTimer = setTimeout(dismiss, 800);
    // onData precedes the echo. onRender will retry if it is still missing.
    queueMicrotask(() => {
      if (waiting && overlay.hidden) void render();
    });
  }
  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== "keydown" || disposed) return true;
    if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return true;
    const action = ghostAction(event, !!visible, line.atEnd);
    if (action === "accept" && !waiting && active() && same(readPrompt(term, line.text, cwd))) {
      const text = visible;
      dismiss();
      event.preventDefault();
      event.stopPropagation();
      line.feed(text);
      write(text);
      return false;
    }
    if (event.key === "Escape" && (waiting || anchor || visible)) {
      dismiss();
      event.preventDefault();
      event.stopPropagation();
      return false;
    }
    if (!event.ctrlKey && !event.metaKey && !event.altKey && visible &&
      (event.key === "Backspace" || (event.key.length === 1 && proposed.startsWith(line.text + event.key))))
      return true;
    dismiss();
    return true;
  });
  const subscriptions = [
    term.onRender(() => {
      if (waiting || anchor) void render();
    }),
    term.onCursorMove(() => {
      if (anchor && !same(readPrompt(term, line.text, cwd))) dismiss();
    }),
    term.onResize(dismiss),
    term.onScroll(dismiss),
    term.onSelectionChange(dismiss),
  ];
  term.element.addEventListener("focusout", dismiss);
  const unsubscribe = client.subscribe(() => {
    if (!client.active("terminal")) {
      dismiss();
      line.reset();
    }
  });
  return {
    input,
    dismiss,
    dispose() {
      disposed = true;
      dismiss();
      unsubscribe();
      term.element.removeEventListener("focusout", dismiss);
      subscriptions.forEach((s) => s.dispose());
      overlay.remove();
    },
  };
}
