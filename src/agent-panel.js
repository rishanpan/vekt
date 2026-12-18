// The Codemonkey side panel: the transcript on one side, the composer on the
// other, and a review step for every change the model proposes. Rendering is
// batched in an animation frame, because a turn can produce hundreds of deltas
// and the DOM does not need each one separately.
import { renderMarkdown } from "./markdown-lite.js";
import "katex/dist/katex.min.css";
import "./agent-rendering.css";
import markSource from "./codemonkey.svg?raw";

/** The colour mark for the header and the empty state; the bar uses the glyph. */
function markSvg(className = "agent-mark-svg") {
  return String(markSource).replace("<svg ", `<svg class="${className}" aria-hidden="true" `);
}

export function createAgentPanel({ el, icon, monaco, onCommand, models = [], model = "" }) {
  let client = null;
  let visible = false;
  let frame = 0;
  let activeModel = model;
  const renderedRows = new Map();
  const hunkSelections = new Map();
  let diffModels = [];
  let transcript = null;
  let diffEditor = null;
  let input = null;

  const root = el("aside", "agent-panel");
  root.hidden = true;
  root.setAttribute("aria-label", "Codemonkey");

  const head = el("div", "agent-head");
  const mark = el("span", "agent-mark");
  mark.innerHTML = markSvg();
  const title = el("span", "agent-title", "Codemonkey");
  const modelSelect = el("select", "agent-model");
  modelSelect.setAttribute("aria-label", "Model");
  const spill = el("div", "agent-actions");
  const undoButton = el("button", "", "Undo");
  undoButton.type = "button";
  undoButton.title = "Revert the last set of changes";
  const newButton = el("button", "", "New session");
  newButton.type = "button";
  const closeButton = el("button", "agent-close");
  closeButton.type = "button";
  closeButton.innerHTML = icon("x");
  closeButton.setAttribute("aria-label", "Close Codemonkey");
  spill.append(undoButton, newButton, closeButton);
  head.append(mark, title, modelSelect, spill);

  transcript = el("div", "agent-transcript");
  transcript.setAttribute("role", "log");

  // An empty panel introduces itself rather than looking broken.
  const empty = el("div", "agent-empty");
  empty.innerHTML = `${markSvg("agent-empty-mark")}<p>Ask for a change, a fix or an explanation.</p>
    <small>Codemonkey reads this folder, shows every edit as a diff, and runs commands only when you allow them.</small>`;

  const composer = el("div", "agent-composer");
  input = el("textarea", "agent-input");
  input.rows = 3;
  input.placeholder = "Ask Codemonkey to change something in this folder";
  input.setAttribute("aria-label", "Message Codemonkey");
  const options = el("div", "agent-composer-options");
  const modeSelect = el("select", "agent-mode");
  modeSelect.setAttribute("aria-label", "Execution mode");
  const effortSelect = el("select", "agent-effort");
  effortSelect.setAttribute("aria-label", "Thinking effort");
  for (const [value, label] of [["approval", "Approval"], ["persistent", "Persistent (Autonomous)"]]) {
    const option = el("option", "", label);
    option.value = value;
    modeSelect.append(option);
  }
  for (const [value, label] of [["off", "Thinking off"], ["low", "Thinking low"], ["medium", "Thinking medium"], ["high", "Thinking high"]]) {
    const option = el("option", "", label);
    option.value = value;
    effortSelect.append(option);
  }
  const modeHint = el("small", "agent-mode-hint");
  options.append(modeSelect, effortSelect);
  const buttons = el("div", "agent-buttons");
  const sendButton = el("button", "primary", "Send");
  sendButton.type = "button";
  const stopButton = el("button", "", "Stop");
  stopButton.type = "button";
  stopButton.disabled = true;
  const hint = el("span", "agent-hint", "Enter to send, Shift+Enter for a new line");
  const progress = el("small", "agent-response-status");
  progress.setAttribute("role", "status");
  buttons.append(sendButton, stopButton, hint);
  composer.append(input, options, modeHint, buttons, progress);
  root.append(head, transcript, composer);

  const diffHost = el("div", "agent-diff");
  diffHost.hidden = true;

  function setModels(list, current) {
    modelSelect.replaceChildren();
    // The catalogue is a suggestion list; an id it has not heard of still works,
    // so the current model gets a row of its own rather than being dropped.
    const entries = list.some((entry) => entry.id === current) || !current
      ? list
      : [{ id: current, name: current }, ...list];
    for (const entry of entries) {
      const option = el("option", "", entry.name || entry.id);
      option.value = entry.id;
      option.title = entry.context ? `${entry.id} · ${entry.context} token window` : entry.id;
      modelSelect.append(option);
    }
    if (current) modelSelect.value = current;
  }
  function savedEffort(id) {
    try { return localStorage.getItem("vekt.codemonkey.effort." + id) || "off"; }
    catch { return "off"; }
  }

  function configureComposer() {
    const current = models.find((entry) => entry.id === activeModel);
    const capability = client?.capabilitiesFor?.(activeModel);
    const supported = current?.supported_parameters;
    const canThink = capability?.thinking ?? (Array.isArray(supported)
      ? supported.some((item) => ["reasoning", "reasoning_effort", "include_reasoning"].includes(item))
      : current?.reasoning !== false);
    effortSelect.disabled = !canThink || !!client?.isRunning();
    if (!canThink) effortSelect.value = "off";
    modeHint.textContent = capability?.tools === false ? "Text only · File edits unavailable"
      : modeSelect.value === "persistent" ? "Autonomous edits · Risky commands still require approval"
      : "Every write and command requires approval";
    client?.configure?.({ mode: modeSelect.value, effort: effortSelect.value,
      supportedParameters: Array.isArray(supported) ? supported : undefined });
  }

  modeSelect.onchange = configureComposer;
  effortSelect.onchange = () => {
    try { localStorage.setItem("vekt.codemonkey.effort." + activeModel, effortSelect.value); } catch {}
    configureComposer();
  };
  setModels(models, activeModel);
  effortSelect.value = savedEffort(activeModel);
  configureComposer();

  /** Only the words that changed since the last paint are re-rendered. */
  function paint() {
    frame = 0;
    const messages = client?.messages || [];
    const running = !!client?.isRunning();
    const follow = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 64;
    const ids = new Set(messages.map((message) => message.id));
    for (const [id, entry] of renderedRows) {
      if (!ids.has(id)) { entry.row.remove(); renderedRows.delete(id); }
    }
    empty.hidden = !!messages.length;
    if (!empty.isConnected) transcript.append(empty);
    for (const message of messages) {
      const tool = messages.find((entry) => entry.role === "tool" && entry.id === message.toolCallId);
      const signature = JSON.stringify([message, message.role === "diff" ? tool?.approval : null]);
      const old = renderedRows.get(message.id);
      if (old?.signature === signature) continue;
      let row;
      if (message.role === "tool") row = toolCard(message);
      else if (message.role === "diff") row = diffCard(message, !!tool?.approval);
      else {
        row = el("div", `agent-message agent-${message.role}`);
        if (message.role === "assistant") {
          const body = el("div", "agent-markdown");
          body.innerHTML = renderMarkdown(message.text);
          row.append(body);
        } else if (message.role === "thinking") {
          const detail = el("details", "agent-thinking-detail");
          detail.append(el("summary", "", "Reasoning"), el("p", "agent-thinking", message.text.slice(-2000)));
          row.append(detail);
        } else row.append(el("p", "", message.text));
      }
      if (old) old.row.replaceWith(row);
      else transcript.append(row);
      renderedRows.set(message.id, { row, signature });
    }
    progress.textContent = running ? client?.status || "Working" : "";
    progress.hidden = !running;
    stopButton.disabled = !running;
    sendButton.disabled = running;
    modelSelect.disabled = running;
    modeSelect.disabled = running;
    undoButton.disabled = running;
    newButton.disabled = running;
    configureComposer();
    if (follow) transcript.scrollTop = transcript.scrollHeight;
  }

  async function copyCode(text) {
    if (navigator.clipboard?.writeText) {
      try { await navigator.clipboard.writeText(text); return; } catch {}
    }
    const field = document.createElement("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.opacity = "0";
    root.append(field);
    field.select();
    try {
      if (!document.execCommand("copy")) throw new Error("Clipboard unavailable.");
    } finally { field.remove(); }
  }

  transcript.addEventListener("click", async (event) => {
    const button = event.target.closest(".md-copy");
    if (!button) return;
    const code = button.closest(".md-code-block")?.querySelector("pre code");
    if (!code) return;
    try {
      await copyCode(code.textContent);
      button.textContent = "Copied";
      setTimeout(() => { button.textContent = "Copy"; }, 1500);
    } catch { button.textContent = "Copy failed"; }
    button.focus();
  });

  function toolCard(message) {
    const card = el("div", "agent-tool");
    card.append(el("strong", "", message.title), el("span", "agent-tool-state", message.done ? (message.isError ? "Failed" : "Finished") : "Running"));
    const preview = previewOf(message.args);
    if (preview) card.append(el("pre", "agent-tool-preview", preview));
    if (message.output) card.append(el("pre", "agent-tool-output", message.output.slice(-10000)));
    if (message.approval && message.approval.kind !== "diff") {
      const row = el("div", "agent-approve");
      row.append(
        el("span", "", message.approval.command ? `Run: ${message.approval.command}` : "Write files?"),
      );
      const allow = el("button", "primary", "Allow");
      allow.type = "button";
      allow.onclick = () => client?.approve(message.approval.toolCallId, "allow");
      const deny = el("button", "", "Deny");
      deny.type = "button";
      deny.onclick = () => client?.approve(message.approval.toolCallId, "deny");
      row.append(allow, deny);
      card.append(row);
    }
    if (message.done) card.classList.add("done");
    return card;
  }

  function previewOf(args) {
    if (!args) return "";
    if (typeof args === "string") return args.slice(0, 160);
    if (args.command) return String(args.command).slice(0, 160);
    const text = Object.entries(args)
      .map(([key, value]) => `${key}: ${typeof value === "string" ? value.split("\n")[0] : JSON.stringify(value)}`)
      .join("\n");
    return text.slice(0, 160);
  }

  function diffCard(message, waiting) {
    const card = el("div", "agent-diffcard");
    card.append(el("strong", "", message.automatic ? "Automatic edit proposal" : "Proposed change"));
    for (const file of message.files || []) {
      const row = el("div", "agent-file");
      row.append(el("span", "", file.path));
      const view = el("button", "", "View diff");
      view.type = "button";
      view.onclick = () => showDiff(file);
      row.append(view);
      card.append(row);
      const hunks = file.hunks || [];
      let selected = hunkSelections.get(message.toolCallId);
      if (!selected) {
        selected = new Set(hunks.map((hunk) => hunk.id));
        hunkSelections.set(message.toolCallId, selected);
      }
      for (const hunk of hunks) {
        const section = el("div", "agent-hunk");
        const header = el("label", "agent-hunk-header");
        if (waiting) {
          const check = el("input");
          check.type = "checkbox";
          check.checked = selected.has(hunk.id);
          check.onchange = () => {
            if (check.checked) selected.add(hunk.id); else selected.delete(hunk.id);
          };
          header.append(check);
        }
        header.append(el("span", "", "Lines " + hunk.oldLine + " → " + hunk.newLine));
        section.append(header);
        const pre = el("pre", "agent-inline-diff");
        for (const [kind, value, start] of [["removed", hunk.before, hunk.oldLine], ["added", hunk.after, hunk.newLine]]) {
          const lines = String(value).split("\n");
          if (lines.at(-1) === "") lines.pop();
          for (let index = 0; index < lines.length; index += 1) {
            const line = el("div", "agent-diff-line " + kind);
            line.append(el("span", "agent-diff-number", String(start + index)),
              el("span", "agent-diff-sign", kind === "added" ? "+" : "-"),
              el("span", "agent-diff-text", lines[index]));
            pre.append(line);
          }
        }
        section.append(pre);
        card.append(section);
      }
      if (waiting) {
        const actions = el("div", "agent-diff-actions");
        const accept = el("button", "primary", "Accept file");
        const partial = el("button", "", "Apply selected");
        const reject = el("button", "", "Reject file");
        for (const button of [accept, partial, reject]) button.type = "button";
        accept.onclick = () => client?.acceptHunks(message.toolCallId);
        partial.onclick = () => client?.acceptHunks(message.toolCallId, [...selected]);
        reject.onclick = () => client?.rejectHunks(message.toolCallId);
        actions.append(accept, partial, reject);
        card.append(actions);
      }
    }
    return card;
  }

  function disposeDiff() {
    diffEditor?.dispose();
    diffEditor = null;
    for (const model of diffModels) model.dispose();
    diffModels = [];
  }

  /** The changed file beside its previous text, read only on the left. */
  function showDiff(file) {
    root.append(diffHost);
    diffHost.hidden = false;
    diffHost.replaceChildren();
    const bar = el("div", "agent-diffhead");
    bar.append(el("span", "", file.path));
    const close = el("button", "", "Close");
    close.type = "button";
    close.onclick = () => {
      diffHost.hidden = true;
      diffHost.replaceChildren();
      disposeDiff();
    };
    bar.append(close);
    const host = el("div", "agent-diffbody");
    diffHost.append(bar, host);
    disposeDiff();
    const language = languageFor(file.path);
    const before = monaco.editor.createModel(String(file.before ?? ""), language);
    const after = monaco.editor.createModel(String(file.after ?? ""), language);
    diffModels = [before, after];
    diffEditor = monaco.editor.createDiffEditor(host, {
      readOnly: true,
      originalEditable: false,
      lineNumbers: "on",
      renderSideBySide: false,
      minimap: { enabled: false },
      automaticLayout: true,
    });
    diffEditor.setModel({ original: before, modified: after });
  }

  const languageFor = (path) => {
    const name = String(path).split(/[\\/]/).pop() || "";
    const extension = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
    return (
      { py: "python", ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", rs: "rust", go: "go", c: "c", h: "c", cpp: "cpp", json: "json", css: "css", html: "html", md: "markdown" }[
        extension
      ] || "plaintext"
    );
  };

  function schedule() {
    if (frame) return;
    frame = requestAnimationFrame(paint);
  }

  const onClient = () => schedule();

  function setClient(next) {
    if (client && client !== next) client.onChange = null;
    client = next;
    renderedRows.clear();
    transcript.replaceChildren();
    hunkSelections.clear();
    client.onChange = onClient;
    configureComposer();
    setModels(models, activeModel);
    schedule();
  }

  async function submit() {
    const text = input.value.trim();
    if (!text || client?.isRunning()) return;
    configureComposer();
    input.value = "";
    await onCommand("send", text);
    stopButton.disabled = !client?.isRunning();
    schedule();
  }

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit().catch(() => {});
    }
  });

  sendButton.onclick = () => submit().catch(() => {});
  stopButton.onclick = () => onCommand("stop");
  undoButton.onclick = () => onCommand("undo");
  newButton.onclick = () => onCommand("new-session");
  closeButton.onclick = () => hide();
  modelSelect.onchange = () => {
    activeModel = modelSelect.value;
    effortSelect.value = savedEffort(activeModel);
    configureComposer();
    onCommand("model", activeModel);
  };

  return {
    root,
    setClient,
    setModels(list, current) {
      models = list;
      if (current) activeModel = current;
      setModels(list, activeModel);
      effortSelect.value = savedEffort(activeModel);
      configureComposer();
    },
    setRunning(running) {
      stopButton.disabled = !running;
      sendButton.disabled = running;
      if (!running) input.focus();
    },
    show() {
      if (visible) return;
      visible = true;
      root.hidden = false;
      schedule();
      input.focus();
    },
    hide() {
      if (!visible) return;
      visible = false;
      root.hidden = true;
      diffHost.hidden = true;
      diffHost.replaceChildren();
      disposeDiff();
      onCommand("closed");
    },
    toggle() {
      if (visible) this.hide();
      else this.show();
    },
    get visible() {
      return visible;
    },
    render: schedule,
  };
}
