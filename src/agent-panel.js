import { paintMarkdown, useSideBySide } from "./markdown-lite.js";
import { colorizeLoadedFence } from "./textmate.js";
import { highlightFence } from "./code-highlight.js";
import { toolBodyHtml, plainPreview, fileDiffHtml } from "./agent-tool-view.js";
import { describeStep, changedFiles, stepIcons } from "./agent-timeline.js";
import { prepareAttachment, prepareTurn } from "./agent-attachments.js";
import { maxAttachments } from "./agent-wire.js";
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
  // Which timeline steps are expanded, kept across repaints while streaming.
  const expandedSteps = new Set();
  const turnBudgets = new Map();
  let transcript = null;
  let diffEditor = null;
  let input = null;

  const root = el("aside", "agent-panel");
  root.hidden = true;
  root.setAttribute("aria-label", "Codemonkey");

  const head = el("div", "agent-head agent-header");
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
  const clip = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="m20 11-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l9.1-9.1a3.75 3.75 0 0 1 5.3 5.3l-9.1 9.1a2 2 0 0 1-2.8-2.8L14.4 6"/></svg>';
  const attach = iconButton("Attach files", clip, "agent-attach");
  const picker = el("input");
  picker.type = "file";
  picker.multiple = true;
  picker.hidden = true;
  const chips = el("div", "agent-attachments");
  chips.setAttribute("aria-label", "Attached files");
  chips.setAttribute("role", "group");
  const feedback = el("div", "agent-attachment-status");
  feedback.setAttribute("role", "status");
  const imageWarning = el("div", "agent-attachment-status");
  imageWarning.setAttribute("role", "status");
  const dropHint = el("div", "agent-drop-hint", "Drop files to attach");
  dropHint.hidden = true;
  buttons.append(attach, actionButton);
  composer.append(picker, chips, feedback, imageWarning, input, buttons);
  let draft = [];
  let generation = 0;
  let preparing = 0;
  let queue = Promise.resolve();

  function chip(file, removable) {
    const node = el("span", "agent-chip");
    const size = file.size < 1024 ? file.size + " B" : file.size < 1048576
      ? Math.ceil(file.size / 1024) + " KB" : (file.size / 1048576).toFixed(1) + " MB";
    node.title = file.name + " · " + size;
    if (file.thumbnail) {
      const image = el("img");
      image.alt = "";
      image.src = file.thumbnail;
      node.append(image);
    } else {
      const doc = el("span", "agent-chip-icon");
      doc.innerHTML = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h4"/></svg>';
      node.append(doc);
    }
    node.append(el("bdi", "agent-chip-name", file.name), el("span", "agent-chip-size", size));
    if (removable) {
      const remove = iconButton("Remove " + file.name, icon("x"), "agent-chip-remove");
      remove.onclick = () => {
        draft = draft.filter((item) => item !== file);
        feedback.textContent = "";
        renderDraft();
        input.focus();
      };
      node.append(remove);
    }
    return node;
  }

  function renderDraft() {
    chips.replaceChildren(...draft.map((file) => chip(file, true)));
    updateComposer();
  }

  function resetDraft() {
    generation++;
    preparing = 0;
    draft = [];
    feedback.textContent = "";
    input.value = "";
    renderDraft();
  }

  function addFiles(items, read = (file) => file) {
    const files = Array.from(items).slice(0, maxAttachments + 1);
    const version = generation;
    preparing++;
    updateComposer();
    queue = queue.catch(() => {}).then(async () => {
      const errors = [];
      for (const item of files) {
        if (version !== generation) return;
        if (draft.length >= maxAttachments) {
          errors.push("Attach up to " + maxAttachments + " files.");
          break;
        }
        const name = item.name || String(item).split(/[\\/]/).pop();
        feedback.textContent = "Reading " + name + "…";
        try {
          const file = await read(item);
          if (version !== generation) return;
          const prepared = await prepareAttachment(file);
          if (version !== generation) return;
          prepareTurn([...draft, prepared]);
          draft.push(prepared);
          renderDraft();
        } catch (error) {
          errors.push(name + " — " + (error?.message || "Could not read this file."));
        }
      }
      if (version === generation) {
        feedback.textContent = errors.join("\n");
        if (visible) input.focus();
      }
    }).finally(() => {
      if (version === generation) {
        preparing--;
        updateComposer();
      }
    });
    return queue;
  }

  function setDragging(value) {
    dropHint.hidden = !value;
  }

  function containsDrop(position) {
    if (!visible || !position) return false;
    const rect = root.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    const x = position.x / ratio;
    const y = position.y / ratio;
    return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
  }

  attach.onclick = () => picker.click();
  picker.onchange = () => {
    addFiles(picker.files);
    picker.value = "";
  };
  root.addEventListener("dragover", (event) => {
    if (!Array.from(event.dataTransfer?.types || []).includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    setDragging(true);
  });
  root.addEventListener("dragleave", (event) => {
    if (!event.relatedTarget?.nodeType || !root.contains(event.relatedTarget)) setDragging(false);
  });
  root.addEventListener("drop", (event) => {
    setDragging(false);
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    event.stopPropagation();
    addFiles(event.dataTransfer.files);
  });
  root.addEventListener("paste", (event) => {
    const images = Array.from(event.clipboardData?.files || []).filter((file) =>
      /^image\/(png|jpe?g|gif|webp)$/i.test(file.type));
    if (!images.length) return;
    event.preventDefault();
    addFiles(images);
  });
  const changesBar = el("div", "agent-changes");
  changesBar.hidden = true;
  changesBar.setAttribute("aria-live", "polite");
  root.append(head, transcript, changesBar, composer, dropHint);

  function updateComposer() {
    const label = running ? "Stop" : "Send";
    if (actionButton.getAttribute("aria-label") !== label) {
      actionButton.innerHTML = running ? stopIcon : sendIcon;
      actionButton.setAttribute("aria-label", label);
      actionButton.title = label;
    }
    actionButton.classList.toggle("is-running", running);
    const skipImages = draft.some((file) => file.type === "image") &&
      client?.capabilitiesFor?.(activeModel)?.vision === false;
    const warning = skipImages ? "This model skips images. Select a vision model to include them." : "";
    if (imageWarning.textContent !== warning) imageWarning.textContent = warning;
    const hasFiles = draft.some((file) => file.type === "text" || !skipImages);
    const disabled = !running && (submitting || preparing > 0 || (!input.value.trim() && !hasFiles));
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
    // Proposed changes are folded into the edit step that produced them.
    const reviews = new Map();
    const toolIds = new Set(messages.filter((m) => m.role === "tool").map((m) => m.id));
    for (const m of messages) if (m.role === "diff" && m.toolCallId != null && toolIds.has(m.toolCallId)) reviews.set(m.toolCallId, m);
    let rail = null;
    const onRail = (node) => {
      if (!rail) {
        rail = el("div", "agent-timeline");
        transcript.append(rail);
      }
      rail.append(node);
    };
    for (const message of messages) {
      if (message.role === "user") turn = message.id;
      if (message.role === "tool") {
        onRail(stepRow(message, reviews.get(message.id) || null));
        continue;
      }
      if (message.role === "diff") {
        if (message.toolCallId != null && toolIds.has(message.toolCallId)) continue;
        onRail(stepRow(message, message));
        continue;
      }
      if (message.role === "thinking") {
        if (String(message.text || "").trim()) onRail(stepRow(message, null));
        continue;
      }
      rail = null;
      const row = el("div", "agent-message agent-" + message.role);
      if (message.role === "user") {
        if (message.attachments?.length) {
          const sent = el("div", "agent-attachments");
          sent.append(...message.attachments.map((file) => chip(file, false)));
          row.append(sent);
        }
        if (message.text) row.append(el("p", "", message.text));
      } else if (message.role === "note") row.append(el("p", "agent-note", message.text));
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
    renderChangesBar(messages);
    for (const id of renderedTokens.keys()) if (!liveMessages.has(id)) renderedTokens.delete(id);
    for (const id of turnBudgets.keys()) if (!liveTurns.has(id)) turnBudgets.delete(id);
    transcript.scrollTop = transcript.scrollHeight;
  }

  const stepKey = (message) => String(message.role) + ":" + String(message.id ?? message.toolCallId ?? message.text ?? "");

  /** One compact row on the timeline rail, with its details collapsed. */
  function stepRow(message, review) {
    const step = describeStep(message, review);
    const key = stepKey(message);
    const row = el("div", "agent-step agent-step-" + step.kind);
    if (message.done) row.classList.add("done");
    if (message.isError) row.classList.add("error");

    const marker = el("span", "agent-step-marker");
    marker.innerHTML = stepIcons[step.kind] || stepIcons.other;
    row.append(marker);

    const main = el("div", "agent-step-main");
    const head = el("button", "agent-step-head");
    head.type = "button";
    if (step.verb) head.append(el("span", "agent-step-verb", step.verb));
    const targetClass = step.kind === "edit" ? "agent-step-target agent-step-file" : step.kind === "command" || step.kind === "search" ? "agent-step-target agent-step-code" : "agent-step-target";
    const target = el("span", targetClass, step.target);
    if (step.detail) target.title = step.detail;
    head.append(target);
    if (step.kind === "edit" && (step.added != null || step.removed != null)) {
      const stats = el("span", "agent-step-stats");
      stats.append(el("span", "agent-step-added", "+" + (step.added ?? 0)), el("span", "agent-step-removed", "-" + (step.removed ?? 0)));
      head.append(stats);
    }
    if (!message.done && message.role === "tool") head.append(el("span", "agent-step-running", ""));
    const chevron = el("span", "agent-step-chevron");
    chevron.innerHTML = icon("down");
    if (step.expandable) head.append(chevron);
    main.append(head);

    const details = el("div", "agent-step-details");
    const fill = () => {
      if (details.childNodes.length) return;
      if (message.role === "thinking") {
        details.append(el("div", "agent-step-thinking", String(message.text || "").trim()));
        return;
      }
      if (review?.files?.length && review.files.some((f) => typeof f.before === "string" || typeof f.after === "string")) {
        for (const file of review.files) {
          const view = el("div", "agent-tool-body");
          view.innerHTML = fileDiffHtml(file.path, file.before, file.after);
          details.append(view);
        }
        return;
      }
      if (message.role === "diff") return;
      const body = toolBodyHtml(message);
      if (body) {
        const view = el("div", "agent-tool-body");
        view.innerHTML = body;
        details.append(view);
      } else {
        const preview = previewOf(message.args);
        if (preview) details.append(el("pre", "agent-tool-preview", preview));
      }
      const outputShown = body && step.kind === "read";
      if (message.output && !outputShown) details.append(el("pre", "agent-tool-output", message.output.slice(-4000)));
      if (!details.childNodes.length) details.append(el("p", "agent-note", message.done ? "No output" : "Working…"));
    };
    const setOpen = (open) => {
      if (open) {
        expandedSteps.add(key);
        fill();
      } else expandedSteps.delete(key);
      details.hidden = !open;
      row.classList.toggle("open", open);
      head.setAttribute("aria-expanded", String(open));
    };
    head.onclick = () => setOpen(details.hidden);
    head.setAttribute("aria-expanded", "false");
    details.hidden = true;
    main.append(details);

    // Approval and review controls stay visible without expanding the step.
    if (message.approval) {
      const approve = el("div", "agent-approve");
      approve.append(el("span", "", message.approval.command ? "Run: " + message.approval.command : "Write files?"));
      const allow = el("button", "primary", "Allow");
      allow.type = "button";
      allow.onclick = () => client?.approve(message.approval.toolCallId, "allow");
      const deny = el("button", "", "Deny");
      deny.type = "button";
      deny.onclick = () => client?.approve(message.approval.toolCallId, "deny");
      approve.append(allow, deny);
      main.append(approve);
    }
    if (review && !review.automatic) {
      const actions = el("div", "agent-step-review");
      for (const file of review.files || []) {
        const view = el("button", "", (review.files.length > 1 ? baseLabel(file.path) + ": " : "") + "View");
        view.type = "button";
        view.onclick = () => showDiff(file);
        actions.append(view);
      }
      const accept = el("button", "", "Accept");
      accept.type = "button";
      accept.onclick = () => client?.acceptHunks(review.toolCallId);
      const reject = el("button", "", "Reject");
      reject.type = "button";
      reject.onclick = () => client?.rejectHunks(review.toolCallId);
      actions.append(accept, reject);
      main.append(actions);
    }
    row.append(main);
    if (expandedSteps.has(key)) setOpen(true);
    return row;
  }

  const baseLabel = (path) => String(path || "").split(/[\\/]/).filter(Boolean).at(-1) || String(path || "");

  /** "N files changed +X -Y" bar just above the prompt, with review actions. */
  function renderChangesBar(messages) {
    const summary = changedFiles(messages);
    changesBar.replaceChildren();
    changesBar.hidden = summary.count === 0;
    if (!summary.count) return;
    const label = el("span", "agent-changes-label", summary.count + (summary.count === 1 ? " file changed" : " files changed"));
    const stats = el("span", "agent-step-stats");
    stats.append(el("span", "agent-step-added", "+" + summary.added), el("span", "agent-step-removed", "-" + summary.removed));
    const left = el("span", "agent-changes-left");
    left.append(label, stats);
    const right = el("span", "agent-changes-right");
    const review = el("button", "agent-changes-review", summary.pending.length ? "Review all changes" : "View changes");
    review.type = "button";
    review.onclick = () => {
      const first = summary.pending[0] || summary.files[0];
      if (first) showDiff(first.file);
    };
    right.append(review);
    if (summary.pending.length) {
      const accept = el("button", "agent-changes-accept", "Accept all");
      accept.type = "button";
      accept.onclick = () => {
        for (const id of new Set(summary.pending.map((f) => f.toolCallId))) client?.acceptHunks(id);
      };
      right.append(accept);
    }
    changesBar.append(left, right);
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
    if (actionButton.disabled || preparing || running || submitting || client?.isRunning()) return;
    const version = generation;
    const files = draft;
    draft = [];
    submitting = true;
    input.value = "";
    feedback.textContent = "";
    renderDraft();
    try {
      const sent = files.length ? await onCommand("send", text, files) : await onCommand("send", text);
      if (sent === false) throw new Error("Message was not sent.");
    } catch (error) {
      if (version === generation) {
        if (!input.value) input.value = text;
        draft = [...files, ...draft];
        feedback.textContent = error?.message || "Could not send this message.";
        renderDraft();
      }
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
  newButton.onclick = () => {
    resetDraft();
    return onCommand("new-session");
  };
  closeButton.onclick = () => hide();
  modelSelect.onchange = () => {
    activeModel = modelSelect.value;
    updateModelTitle();
    updateComposer();
    onCommand("model", activeModel);
  };

  function hide() {
    if (!visible) return;
    visible = false;
    setDragging(false);
    root.hidden = true;
    diffHost.hidden = true;
    diffHost.replaceChildren();
    diffEditor?.dispose();
    diffEditor = null;
    onCommand("closed");
  }

  return {
    root,
    containsDrop,
    setDragging,
    addFiles,
    resetDraft,
    setClient,
    setModels(list, current) {
      models = list;
      if (current) activeModel = current;
      setModels(list, activeModel);
      updateComposer();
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
