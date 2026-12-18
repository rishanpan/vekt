import { attachmentPrompt } from "../agent-wire.js";
import {
  AuthStorage, ModelRegistry, SessionManager, SettingsManager,
  DefaultResourceLoader, createAgentSession,
} from "@mariozechner/pi-coding-agent";
import { createJournal } from "./journal.js";
import { createApprovals } from "./approvals.js";
import { fileTools, readOnlyTools, shellTool, outputTool, readOptional, sandboxAvailable } from "./tools.js";
import { DEFAULT_MODEL, SYSTEM_PROMPT, needsEditNudge, resolveModel, modelCapabilities, effortFor, settingsFor } from "./capabilities.js";
import { wrapStream, stripSentinels } from "./tool-call-adapter.js";
import { createBudget, localCommand, localPath, PERSISTENT_LIMITS } from "./policy.js";
import { createOutputStore } from "./output.js";

function friendlyError(error) {
  const value = error?.message || error?.errorMessage || error;
  const text = typeof value === "string" ? value : "Codemonkey could not finish that turn.";
  if (/no api key/i.test(text)) return "Add an OpenRouter key in Settings > AI before using Codemonkey.";
  if (/\b402\b|insufficient credit/i.test(text)) return "The OpenRouter account has no credit left.";
  if (/\b401\b|\b403\b|invalid api key|unauthor/i.test(text))
    return "OpenRouter rejected the key or access to the selected model.";
  return text;
}

export async function createSession({ root, key, model, emit, trace = () => {}, sdk = createAgentSession, registry: suppliedRegistry }) {
  root = localPath(root);
  const journal = createJournal(root, readOptional);
  const output = createOutputStore();
  const selections = new Map();
  const pending = new Map();
  const cache = new Map();
  const catalogues = new Map();
  const efforts = new Map();
  const auth = AuthStorage.inMemory();
  const apiKey = String(key || "").trim();
  if (apiKey) auth.setRuntimeApiKey("openrouter", apiKey);
  const registry = suppliedRegistry || ModelRegistry.inMemory(auth);
  const approvals = createApprovals({
    onSettled: (toolCallId) => emit({ type: "awaiting_approval", toolCallId, resolved: true }),
  });
  const state = {
    model: model || DEFAULT_MODEL, session: null, running: false, cancelled: false,
    mutation: false, prose: false, denied: false,
    failure: null, output: false, mode: "approval", budget: null, final: "", lastProgress: 0,
  };

  function capabilities(resolved = resolveModel(registry, state.model)) {
    return modelCapabilities(resolved, cache.get(resolved.id), catalogues.get(resolved.id));
  }

  function publishModel(type = "model_set") {
    const resolved = resolveModel(registry, state.model);
    const capability = { ...capabilities(resolved), vision: Boolean(resolved.input?.includes("image")) };
    emit({ type, model: state.model, capabilities: capability, effort: effortFor(efforts.get(state.model), capability) });
  }

  function downgrade(resolved, feature) {
    cache.set(resolved.id, { ...cache.get(resolved.id), [feature]: false });
    if (feature === "thinking" && state.session) {
      state.session.agent.state.model = { ...state.session.agent.state.model, reasoning: false };
      state.session.setThinkingLevel("off");
    }
    publishModel();
    emit({ type: "text_delta", text: feature === "tools"
      ? "This model does not support tool calling. File edits and commands are unavailable.\n\n"
      : "This model rejected reasoning controls. Continuing without them.\n\n" });
  }

  function check(signal) {
    if (state.cancelled || signal?.aborted || !state.running) throw new Error("Stopped.");
    state.budget?.check();
  }

  async function review({ toolCallId, path, before, after, tool, hunks }) {
    check();
    const ids = hunks.map((hunk) => hunk.id);
    emit({ type: "diff_proposed", toolCallId, path, before: before ?? "", after, tool, hunks,
      automatic: state.mode === "persistent" });
    if (state.mode === "persistent") return ids;
    pending.set(toolCallId, ids);
    const decision = approvals.ask(toolCallId);
    emit({ type: "awaiting_approval", toolCallId, path, tool, kind: "diff" });
    try {
      return await decision === "allow" && !state.cancelled ? selections.get(toolCallId) || ids : [];
    } finally {
      pending.delete(toolCallId);
      selections.delete(toolCallId);
    }
  }

  function progress() {
    if (!state.running || state.cancelled || Date.now() - state.lastProgress < 10000) return;
    state.lastProgress = Date.now();
    emit({ type: "tool_update", text: "Generating response" });
  }

  function onEvent(event) {
    if (state.cancelled || !state.running) return;
    if (event.type === "message_end" && event.message?.role === "assistant") {
      const message = event.message;
      if (message.stopReason === "error") {
        state.failure = new Error(friendlyError(message.errorMessage));
        return;
      }
      const text = (message.content || []).filter((part) => part.type === "text").map((part) => part.text).join("");
      const thinking = (message.content || []).filter((part) => part.type === "thinking").map((part) => part.thinking).join("\n");
      if (thinking) emit({ type: "thinking_delta", text: stripSentinels(thinking).slice(-2000) });
      const calls = (message.content || []).filter((part) => part.type === "toolCall");
      state.mutation ||= calls.some((part) => part.name === "write" || part.name === "edit");
      state.prose = !calls.length && (!message.stopReason || message.stopReason === "stop");
      state.final = text;
      const visible = localCommand(text).replace(/(?:^|\n)TASK_(?:COMPLETE|BLOCKED)\s*$/, "");
      if (visible) {
        state.output = true;
        for (let offset = 0; offset < visible.length; offset += 64000)
          emit({ type: "text_delta", text: visible.slice(offset, offset + 64000) });
      }
    } else if (event.type === "agent_end") {
      const failure = event.messages?.findLast((message) => message.role === "assistant" && message.stopReason === "error");
      if (failure) state.failure = new Error(friendlyError(failure.errorMessage));
    } else if (event.type === "tool_execution_start") {
      state.output = true;
      state.prose = false;
      state.mutation ||= event.toolName === "edit" || event.toolName === "write";
      const args = { ...event.args };
      if (typeof args.path === "string") args.path = localPath(args.path);
      if (typeof args.command === "string") args.command = localCommand(args.command);
      emit({ type: "tool_start", toolCallId: event.toolCallId, tool: event.toolName, args: JSON.stringify(args).length > 16000 ? "[Large arguments; see diff or approval]" : args });
    } else if (event.type === "tool_execution_update") {
      const text = (event.partialResult?.content || []).filter((item) => item.type === "text").map((item) => item.text).join("\n");
      if (text) emit({ type: "tool_update", toolCallId: event.toolCallId, text: localCommand(text.slice(-10000)) });
    } else if (event.type === "tool_execution_end") {
      const text = (event.result?.content || []).filter((item) => item.type === "text").map((item) => item.text).join("\n");
      if (text) emit({ type: "tool_update", toolCallId: event.toolCallId, text: localCommand(text) });
      emit({ type: "tool_end", toolCallId: event.toolCallId, tool: event.toolName, isError: !!event.isError });
    }
  }

  function configure(session, resolved) {
    const capability = capabilities(resolved);
    session.agent.state.model = { ...resolved, reasoning: capability.thinking };
    session.setThinkingLevel(effortFor(efforts.get(resolved.id), capability));
    session.setActiveToolsByName(capability.tools ? toolNames : []);
  }

  const tools = [
    ...readOnlyTools(root, { check, output }),
    ...fileTools(root, review, { check, record: journal.record }),
    shellTool(root, { approvals, emit, check, output, mode: () => state.mode,
      sandbox: sandboxAvailable(root), remainingMs: () => state.budget?.remainingMs() ?? 120000 }),
    outputTool(output, check),
  ].map((tool) => ({
    ...tool,
    async execute(...args) {
      check(args[2]);
      state.budget?.action();
      state.mutation ||= tool.name === "edit" || tool.name === "write";
      return tool.execute(...args);
    },
  }));
  const toolNames = tools.map((tool) => tool.name);

  async function open() {
    const resolved = resolveModel(registry, state.model);
    state.model = resolved.id;
    const capability = capabilities(resolved);
    const settingsManager = SettingsManager.inMemory(settingsFor(resolved));
    const loader = new DefaultResourceLoader({
      cwd: root, agentDir: root, settingsManager, systemPrompt: SYSTEM_PROMPT,
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    });
    await loader.reload();
    trace("opening session: " + resolved.id);
    const created = await sdk({
      cwd: root, model: { ...resolved, reasoning: capability.thinking },
      authStorage: auth, modelRegistry: registry,
      sessionManager: SessionManager.inMemory(), settingsManager, resourceLoader: loader,
      noTools: "builtin", tools: toolNames, customTools: tools,
      ...(capability.thinking ? { thinkingLevel: effortFor(efforts.get(resolved.id), capability) } : {}),
    });
    const session = created.session;
    if (state.cancelled) { session.dispose(); return; }
    if (session.model?.id !== resolved.id) { session.dispose(); throw new Error("Model selection changed unexpectedly."); }
    state.session = session;
    state.settings = settingsManager;
    session.agent.streamFn = wrapStream(session.agent.streamFn, {
      capabilities, downgrade, budget: () => {
        try { check(); state.budget?.request(); } catch (error) { state.failure = error; throw error; }
      }, progress,
    });
    configure(session, resolved);
    session.subscribe(onEvent);
    publishModel();
  }

  async function prompt(text, options = {}) {
    const clean = String(text || "").trim();
    if (!clean && !options.attachments?.length) throw new Error("Enter a message first.");
    if (state.running) throw new Error("Codemonkey is still working.");
    state.running = true;
    state.cancelled = false;
    state.failure = null;
    state.output = false;
    state.final = "";
    state.mutation = state.prose = state.denied = false;
    state.lastProgress = 0;
    state.model = resolveModel(registry, state.model).id;
    state.mode = options.mode === "persistent" ? "persistent" : "approval";
    if (Array.isArray(options.supportedParameters))
      catalogues.set(state.model, { supported_parameters: options.supportedParameters.filter((item) => typeof item === "string") });
    if (["off", "low", "medium", "high"].includes(options.effort)) efforts.set(state.model, options.effort);
    approvals.reset();
    selections.clear();
    pending.clear();
    state.budget = state.mode === "persistent" ? createBudget() : null;
    const timer = state.budget ? setTimeout(() => {
      emit({ type: "error", message: "Persistent time limit reached." });
      void abort().catch(() => {});
    }, PERSISTENT_LIMITS.timeMs) : null;
    const heartbeat = state.budget ? setInterval(progress, 10000) : null;
    try {
      if (!apiKey) throw new Error("No API key found for openrouter.");
      if (!state.session) await open();
      if (state.cancelled) return;
      const resolved = resolveModel(registry, state.model);
      configure(state.session, resolved);
      publishModel();
      const available = capabilities(resolved).tools;
      if (!available) emit({ type: "text_delta", text: "File edits and commands are unavailable for this model.\n\n" });
      const prepared = attachmentPrompt(clean, options.attachments ?? [], resolved.input?.includes("image"));
      if (prepared.skipped) emit({
        type: "notice",
        text: "Images skipped. Choose a model with image support to include them.",
      });
      let instruction = prepared.instruction;
      if (state.mode === "persistent" && available) instruction += "\n\nPersistent mode: continue plan, edit, test and fix without check-ins. End with TASK_COMPLETE or TASK_BLOCKED on its own line. Never claim an unverified result.";
      if (prepared.images.length) await state.session.prompt(instruction, { images: prepared.images });
      else await state.session.prompt(instruction);
      if (state.session.agent.state.errorMessage && !state.cancelled)
        state.failure ||= new Error(friendlyError(state.session.agent.state.errorMessage));
      // Pi already loops on tool results. Only resume after that loop stops.
      const unfinished = () => !/(?:^|\n)TASK_(?:COMPLETE|BLOCKED)\s*$/.test(state.final);
      const shouldResume = () => !state.failure && !state.cancelled && !state.denied &&
        capabilities().tools && unfinished() && (state.mode === "persistent" ||
          (!state.mutation && state.prose && needsEditNudge(clean, state.final)));
      for (let count = 0; count < 2 && shouldResume(); count++) {
        check();
        state.final = "";
        state.prose = false;
        const nudge = state.mode === "persistent"
          ? "Continue the outstanding task if necessary. If finished or blocked, report evidence and end with TASK_COMPLETE or TASK_BLOCKED."
          : "You promised a requested change but made no edit. Invoke edit or write now for review, without further narration. Respect the original scope and approvals. If blocked, explain why.";
        emit({ type: "text_delta", text: "\n\n" });
        await state.session.prompt(nudge);
        if (state.session.agent.state.errorMessage && !state.cancelled)
          state.failure ||= new Error(friendlyError(state.session.agent.state.errorMessage));
      }
      if (state.mode === "approval" && shouldResume())
        emit({ type: "notice", text: "No edit was proposed after two follow-ups." });
      if (state.failure && !state.cancelled) throw state.failure;
      if (!state.cancelled && !state.output) throw new Error("Codemonkey returned no text or tool activity.");
      if (state.mode === "persistent" && shouldResume())
        emit({ type: "text_delta", text: "\n\nPersistent continuation limit reached; review the action log." });
    } catch (error) {
      if (!state.cancelled) throw new Error(friendlyError(error));
    } finally {
      clearTimeout(timer);
      clearInterval(heartbeat);
      state.running = false;
      state.budget = null;
      approvals.denyAll();
    }
  }

  async function abort() {
    state.cancelled = true;
    approvals.denyAll();
    state.session?.abortCompaction?.();
    await state.session?.abort();
  }

  function approve(id, decision, hunks) {
    if (decision === "allow" && pending.has(id) && hunks !== undefined) {
      if (!Array.isArray(hunks) || hunks.some((value) => !pending.get(id).includes(value))) {
        emit({ type: "error", message: "Invalid hunk selection.", nonTerminal: true });
        return;
      }
      selections.set(id, [...new Set(hunks)]);
    }
    if (!approvals.answer(id, decision))
      emit({ type: "error", message: "That approval is no longer waiting.", nonTerminal: true });
    else if (decision !== "allow") state.denied = true;
  }

  async function undo() {
    if (state.running) throw new Error("Stop the current turn before undoing.");
    const files = await journal.restore();
    emit({ type: "undo_done", files: files.map((file) => file.path) });
  }

  async function setModel(id) {
    if (state.running) throw new Error("Stop the current turn before switching models.");
    const resolved = resolveModel(registry, id);
    if (state.session) {
      await state.session.setModel({ ...resolved, reasoning: capabilities(resolved).thinking });
      state.settings?.applyOverrides(settingsFor(resolved));
      configure(state.session, resolved);
    }
    state.model = resolved.id;
    publishModel();
  }

  function dispose() {
    approvals.denyAll();
    state.cancelled = true;
    state.session?.dispose();
    state.session = null;
  }

  async function newSession() {
    dispose();
    state.running = false;
    // The journal is deliberately not cleared here. It holds what each edited
    // file contained before the edit, which is a fact about the disk, not about
    // the conversation that made the change: the edits from a previous session
    // are still there, so "Undo last changes" has to be able to reach them.
    // It used to clear here, and because this function also runs at startup
    // every recorded change was discarded before the user could undo anything,
    // so Undo reported nothing to restore. restore() empties the entries it
    // rewinds, so the journal still cannot grow without bound.
    state.model = resolveModel(registry, state.model).id;
    publishModel("session_started");
  }

  await newSession();
  return { prompt, abort, approve, acceptHunks: (id, hunks) => approve(id, "allow", hunks),
    rejectHunks: (id) => approve(id, "deny"), undo, setModel, newSession, dispose };
}
