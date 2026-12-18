import { paintMarkdown, useSideBySide } from "./markdown-lite.js";
import { colorizeLoadedFence } from "./textmate.js";
import { highlightFence } from "./code-highlight.js";
import { toolBodyHtml, plainPreview } from "./agent-tool-view.js";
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
  let running = false;
  let submitting = false;
  const renderedTokens = new Map();
  const turnBudgets = new Map();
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
  const modelPill = el("div", "agent-model-pill");
  const modelSelect = el("select", "agent-model");
  modelSelect.setAttribute("aria-label", "Model");
  const modelChevron = el("span", "agent-model-chevron");
  modelChevron.innerHTML = icon("down");
  modelPill.append(modelSelect, modelChevron);

  function iconButton(label, markup, className = "agent-icon-button") {
    const button = el("button", className);
    button.type = "button";
    button.innerHTML = markup;
    button.title = label;
    button.setAttribute("aria-label", label);
    return button;
  }

  const undoIcon = "<svg class=\"ico\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M9 5 4 10l5 5M4 10h10a5 5 0 0 1 0 10h-3\"/></svg>";
  const undoButton = iconButton("Undo last changes", undoIcon);
  const newButton = iconButton("New session", icon("plus"));
  const closeButton = iconButton("Close Codemonkey", icon("x"), "agent-icon-button agent-close");
  const actions = el("div", "agent-actions");
  actions.append(undoButton, newButton, closeButton);
  head.append(mark, title, modelPill, actions);

  transcript = el("div", "agent-transcript");
  transcript.setAttribute("role", "log");

  // An empty panel introduces itself rather than looking broken.
  const empty = el("div", "agent-empty");
  empty.innerHTML = `${markSvg("agent-empty-mark")}<p>Ask for a change, a fix or an explanation.</p>
    <small>Codemonkey reads this folder, shows every edit as a diff, and runs commands only when you allow them.</small>`;

  const composer = el("div", "agent-composer");
  input = el("textarea", "agent-input");
  input.rows = 3;
  input.setAttribute("aria-label", "Message Codemonkey");
  const buttons = el("div", "agent-buttons");
  const sendIcon = "<svg class=\"ico\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M12 19V5m-6 6 6-6 6 6\"/></svg>";
  const stopIcon = "<svg class=\"ico\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><rect x=\"7\" y=\"7\" width=\"10\" height=\"10\" rx=\"1\" fill=\"currentColor\" stroke=\"none\"/></svg>";
  const actionButton = iconButton("Send", sendIcon, "agent-composer-action");
  buttons.append(actionButton);
  composer.append(input, buttons);
  root.append(head, transcript, composer);

  function updateComposer() {
    const label = running ? "Stop" : "Send";
    if (actionButton.getAttribute("aria-label") !== label) {
      actionButton.innerHTML = running ? stopIcon : sendIcon;
      actionButton.setAttribute("aria-label", label);
      actionButton.title = label;
    }
    actionButton.classList.toggle("is-running", running);
    const disabled = !running && (submitting || !input.value.trim());
    // Keep the action node mounted; an empty, disabled send returns focus to the draft.
    if (disabled && root.ownerDocument.activeElement === actionButton) input.focus();
    actionButton.disabled = disabled;
    input.placeholder = running
      ? "Working… Draft your next message"
      : submitting ? "Sending…" : "Ask Codemonkey to change something";
  }

  function setRunning(value) {
    running = Boolean(value);
    updateComposer();
  }

  updateComposer();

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
    if (!entries.length) {
      const option = el("option", "", "Select model");
      option.value = "";
      option.disabled = true;
      modelSelect.append(option);
      modelSelect.value = "";
    } else if (current) {
      modelSelect.value = current;
    }
    updateModelTitle();
  }

  function updateModelTitle() {
    const selected = modelSelect.selectedOptions[0];
    modelSelect.title = selected?.title || selected?.textContent || "Select model";
  }

  setModels(models, activeModel);

  /** Only the words that changed since the last paint are re-rendered. */
  function paint() {
    frame = 0;
    const messages = client?.messages || [];
    transcript.replaceChildren();
    if (!messages.length) transcript.append(empty);
    const liveMessages = new Set();
    const liveTurns = new Set();
    let turn = null;
    const running = Boolean(client?.isRunning());
    for (const message of messages) {
      if (message.role === "user") turn = message.id;
      if (message.role === "tool") {
        transcript.append(toolCard(message));
        continue;
      }
      if (message.role === "diff") {
        transcript.append(diffCard(message));
        continue;
      }
      const row = el("div", `agent-message agent-${message.role}`);
      if (message.role === "user") row.append(el("p", "", message.text));
      else if (message.role === "thinking")
        row.append(el("p", "agent-thinking", message.text.slice(-400)));
      else if (message.role === "note") row.append(el("p", "agent-note", message.text));
      else if (message.role === "error") row.append(el("p", "agent-error", message.text));
      else {
        liveMessages.add(message.id);
        liveTurns.add(turn);
        const state = renderedTokens.get(message.id) || { body: el("div", "agent-markdown") };
        const budget = turnBudgets.get(turn) || { used: 0 };
        turnBudgets.set(turn, budget);
        paintMarkdown(state.body, state, message.text, running && message === messages.at(-1), budget,
          (source, language) => colorizeLoadedFence(monaco, source, language),
          highlightFence);
        renderedTokens.set(message.id, state);
        row.append(state.body);
      }
      transcript.append(row);
    }
    for (const id of renderedTokens.keys()) if (!liveMessages.has(id)) renderedTokens.delete(id);
    for (const id of turnBudgets.keys()) if (!liveTurns.has(id)) turnBudgets.delete(id);
    transcript.scrollTop = transcript.scrollHeight;
  }

  function toolCard(message) {
    const card = el("div", "agent-tool");
    card.append(el("strong", "", message.title));
    const body = toolBodyHtml(message);
    if (body) {
      const view = el("div", "agent-tool-body");
      view.innerHTML = body;
      card.append(view);
    } else {
      const preview = previewOf(message.args);
      if (preview) card.append(el("pre", "agent-tool-preview", preview));
    }
    // A READ already shows its output, highlighted, in the body above.
    const outputShown = body && /^read/.test(String(message.tool || message.title || "").toLowerCase());
    if (message.output && !outputShown) card.append(el("pre", "agent-tool-output", message.output.slice(-1200)));
    if (message.approval) {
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

  const previewOf = plainPreview;

  function diffCard(message) {
    const card = el("div", "agent-diffcard");
    card.append(el("strong", "", message.text || "Proposed change"));
    for (const file of message.files || []) {
      const row = el("div", "agent-file");
      const path = el("span", "agent-file-path", file.path);
      path.title = file.path;
      row.append(path);
      const view = el("button", "", "View");
      view.type = "button";
      view.onclick = () => showDiff(file);
      const accept = el("button", "", "Accept");
      accept.type = "button";
      accept.onclick = () => client?.acceptHunks(message.toolCallId);
      const reject = el("button", "", "Reject");
      reject.type = "button";
      reject.onclick = () => client?.rejectHunks(message.toolCallId);
      row.append(view, accept, reject);
      card.append(row);
    }
    const all = el("button", "agent-accept-all", "Accept all files");
    all.type = "button";
    all.onclick = () => client?.acceptHunks(message.toolCallId);
    card.append(all);
    return card;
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
      diffEditor?.dispose();
      diffEditor = null;
      diffHost.replaceChildren();
    };
    bar.append(close);
    const host = el("div", "agent-diffbody");
    diffHost.append(bar, host);
    diffEditor?.dispose();
    const language = languageFor(file.path);
    const before = monaco.editor.createModel(String(file.before ?? ""), language);
    const after = monaco.editor.createModel(String(file.after ?? ""), language);
    diffEditor = monaco.editor.createDiffEditor(host, {
      readOnly: true,
      renderSideBySide: useSideBySide(root.clientWidth),
      useInlineViewWhenSpaceIsLimited: false,
      minimap: { enabled: false },
      automaticLayout: true,
    });
    diffEditor.setModel({ original: before, modified: after });
    const editor = diffEditor;
    const observer = new ResizeObserver(() => {
      editor.updateOptions({ renderSideBySide: useSideBySide(root.clientWidth) });
    });
    observer.observe(root);
    editor.onDidDispose(() => {
      observer.disconnect();
      before.dispose();
      after.dispose();
    });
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

  function onClient() {
    setRunning(client?.isRunning());
    schedule();
  }

  function setClient(next) {
    renderedTokens.clear();
    turnBudgets.clear();
    client = next;
    client.onChange = onClient;
    setModels(models, activeModel);
    setRunning(client.isRunning());
    schedule();
  }

  async function submit() {
    const text = input.value.trim();
    if (!text || running || submitting || client?.isRunning()) return;
    submitting = true;
    input.value = "";
    updateComposer();
    try {
      await onCommand("send", text);
    } finally {
      submitting = false;
      if (client) setRunning(client.isRunning());
      else updateComposer();
      schedule();
    }
  }

  input.addEventListener("input", updateComposer);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      submit().catch(() => {});
    }
  });

  actionButton.onclick = () => {
    if (running) return onCommand("stop");
    return submit().catch(() => {});
  };
  undoButton.onclick = () => onCommand("undo");
  newButton.onclick = () => onCommand("new-session");
  closeButton.onclick = () => hide();
  modelSelect.onchange = () => {
    activeModel = modelSelect.value;
    updateModelTitle();
    onCommand("model", activeModel);
  };

  function hide() {
    if (!visible) return;
    visible = false;
    root.hidden = true;
    diffHost.hidden = true;
    diffHost.replaceChildren();
    diffEditor?.dispose();
    diffEditor = null;
    onCommand("closed");
  }

  return {
    root,
    setClient,
    setModels(list, current) {
      models = list;
      if (current) activeModel = current;
      setModels(list, activeModel);
    },
    setRunning,
    show() {
      if (visible) return;
      visible = true;
      root.hidden = false;
      schedule();
      input.focus();
    },
    hide,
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
