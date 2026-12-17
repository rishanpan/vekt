// One conversation with the model, wired to this workspace. The session is the
// Pi coding agent; the parts that touch the disk are ours, because every write
// and every command has to pass the panel first.
import { AuthStorage, ModelRegistry, SessionManager, createAgentSession } from "@mariozechner/pi-coding-agent";
import { createJournal } from "./journal.js";
import { createApprovals } from "./approvals.js";
import { fileTools, readOnlyTools, shellTool } from "./tools.js";

// The model Rishan picked for Codemonkey. It is newer than the catalogue
// bundled with the agent library, so the registry cannot resolve it and it is
// passed through as an OpenRouter id instead. The template below mirrors the
// most recent DeepSeek entry in the catalogue, which shares its transport.
const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1017";
const TEMPLATE_MODEL = "deepseek/deepseek-v4-flash";

// The registry orders its entries, so the first OpenRouter entry is a stable
// pick that the bundled catalogue can always satisfy. Entries priced below zero
// are routers or placeholders, not a concrete model to send work to.
function listedModels(registry) {
  const own = registry || ModelRegistry.inMemory(AuthStorage.inMemory());
  const models = own.getAll().filter((m) => !(m.cost?.input < 0));
  const openrouter = models.filter((m) => m.provider === "openrouter");
  return openrouter.length ? openrouter : models;
}

function firstModel(registry) {
  const models = listedModels(registry);
  if (!models.length) throw new Error("No model is available for Codemonkey.");
  return models[0];
}

/**
 * Builds a model the bundled catalogue has never heard of from one it has.
 * The transport, base URL and limits come from the template; only the id and
 * name change, which is all OpenRouter needs to route the request.
 */
function throughTemplate(registry, id, templateId) {
  const template = listedModels(registry).find((m) => m.id === templateId) || firstModel(registry);
  return { ...template, id, name: id };
}

function findModel(registry, id) {
  const wanted = String(id || "").replace(/^openrouter\//, "");
  if (!wanted) return null;
  return listedModels(registry).find((m) => m.id === wanted) || null;
}

/**
 * Resolves the id to a model object. A known id comes from the catalogue;
 * anything else is passed through as an OpenRouter id, so a model that is new
 * to the catalogue still works. Only an empty id falls back to the first
 * listed model.
 */
function resolveModel(registry, id) {
  const wanted = String(id || "").replace(/^openrouter\//, "");
  if (!wanted) return firstModel(registry);
  return findModel(registry, wanted) || throughTemplate(registry, wanted, TEMPLATE_MODEL);
}

/** Turns a library or transport failure into a line a person can act on. */
function friendlyError(error) {
  const text = String(error?.message || error || "Codemonkey could not finish that turn.");
  if (/no api key/i.test(text)) return "Add an OpenRouter key in Settings > AI before using Codemonkey.";
  if (/credit|402/i.test(text)) return "The OpenRouter account has no credit left.";
  if (/401|403|invalid api key|unauthor/i.test(text))
    return "OpenRouter rejected the key. Save a valid key in Settings > AI.";
  return text.split("\n")[0].slice(0, 300);
}

/** The provider reports errors as an object, so its message is read, not stringified. */
function providerError(error) {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error?.message || error?.error || error?.code || "Codemonkey could not finish that turn.");
}

export async function createSession({ root, key, model, emit }) {
  const journal = createJournal();
  const approvals = createApprovals();
  // The caller or CODEMONKEY_MODEL wins; otherwise the default above. An id the
  // catalogue has not shipped yet is passed through rather than replaced.
  const state = { model: model || DEFAULT_MODEL, session: null, running: false, registry: null };

  async function open() {
    const auth = AuthStorage.inMemory();
    if (key) auth.setRuntimeApiKey("openrouter", key);
    const registry = ModelRegistry.inMemory(auth);
    // refresh() only reloads models from disk; the catalogue is built in.
    registry.refresh();
    state.registry = registry;
    const resolved = resolveModel(registry, state.model);
    state.model = resolved.id;
    const tools = [...readOnlyTools(root), ...fileTools(root, review), shellTool(root, { approvals, emit })];
    const created = await createAgentSession({
      cwd: root,
      model: resolved,
      authStorage: auth,
      modelRegistry: registry,
      sessionManager: SessionManager.inMemory(),
      // Only our wrappers are offered to the model, so nothing can write unchecked.
      noTools: "all",
      customTools: tools,
    });
    state.session = created.session;
    created.session.subscribe(onEvent);
  }

  // A write or edit stops here until the panel answers. The snapshot is taken
  // first: an undo has to be able to put the file back even when the write is
  // later approved, so the state before this change is what we remember.
  async function review({ toolCallId, path, before, after, tool }) {
    // remember() reads the file as it is on disk now. It keeps only the first
    // version it sees for a path, so a second edit in one turn does not
    // overwrite the state undo has to return to.
    await journal.remember(path);
    emit({ type: "diff_proposed", toolCallId, path, before: before ?? "", after, tool });
    emit({ type: "awaiting_approval", toolCallId, path, tool });
    return approvals.ask(toolCallId);
  }

  /** Pi's stream events, reduced to what the panel draws. */
  function onEvent(event) {
    if (event.type === "message_update") {
      const inner = event.assistantMessageEvent;
      if (inner?.type === "text_delta") emit({ type: "text_delta", text: inner.delta });
      else if (inner?.type === "thinking_delta") emit({ type: "thinking_delta", text: inner.delta });
      else if (inner?.type === "error") emit({ type: "error", message: providerError(inner.error) });
      return;
    }
    if (event.type === "tool_execution_start")
      emit({ type: "tool_start", toolCallId: event.toolCallId, tool: event.toolName, args: event.args });
    else if (event.type === "tool_execution_update")
      emit({ type: "tool_update", toolCallId: event.toolCallId, text: String(event.partialResult ?? "") });
    else if (event.type === "tool_execution_end")
      emit({ type: "tool_end", toolCallId: event.toolCallId, tool: event.toolName, isError: !!event.isError });
    else if (event.type === "message_end") {
      // A provider failure arrives as a finished message with a stop reason,
      // not as an event of its own, so the panel is told why the turn was empty.
      const failure = event.message?.stopReason === "error" ? event.message.errorMessage : "";
      if (failure) emit({ type: "error", message: providerError(failure) });
    } else if (event.type === "agent_end") emit({ type: "turn_end" });
  }

  async function prompt(text) {
    const clean = String(text || "").trim();
    if (!clean) return;
    // A missing key is reported once per turn and ends it, so the panel is
    // never left waiting for a stream that cannot start.
    if (!key) {
      emit({ type: "error", message: "Add an OpenRouter key in Settings > AI before using Codemonkey." });
      emit({ type: "turn_end" });
      return;
    }
    if (state.running) throw new Error("Codemonkey is still working on the last message.");
    if (!state.session) await open();
    state.running = true;
    try {
      await state.session.prompt(clean);
    } catch (error) {
      // The agent library throws when the provider has no key instead of
      // reporting it on the stream, and a thrown turn used to leave the panel
      // waiting forever. One readable line and a end-of-turn beat silence.
      emit({ type: "error", message: friendlyError(error) });
      emit({ type: "turn_end" });
    } finally {
      state.running = false;
      approvals.denyAll();
      // agent_end already told the panel; a second turn_end would look like a new turn ended.
    }
  }

  async function abort() {
    approvals.denyAll();
    await state.session?.abort();
    emit({ type: "turn_end", aborted: true });
  }

  // The one answer a tool waits for: it resumes the tool with allow or deny.
  async function approve(toolCallId, decision) {
    if (!approvals.answer(toolCallId, decision === "allow" ? "allow" : "deny"))
      emit({ type: "error", message: "That approval is no longer waiting." });
  }

  // Accepting a diff is the same decision as approving its write.
  async function acceptHunks(toolCallId) {
    await approve(toolCallId, "allow");
  }

  async function rejectHunks(toolCallId) {
    await approve(toolCallId, "deny");
  }

  async function undo() {
    const files = await journal.restore();
    emit({ type: "undo_done", files: files.map((f) => f.path) });
  }

  async function setModel(id) {
    state.model = String(id || "").replace(/^openrouter\//, "");
    const next = state.registry ? resolveModel(state.registry, state.model) : resolveModel(null, state.model);
    state.model = next.id;
    if (state.session) await state.session.setModel(next);
    emit({ type: "model_set", model: state.model });
  }

  async function newSession() {
    approvals.denyAll();
    state.session?.dispose();
    state.session = null;
    journal.clear();
    await open();
    emit({ type: "session_started", model: state.model });
  }

  function dispose() {
    approvals.denyAll();
    state.session?.dispose();
    state.session = null;
  }

  await newSession();
  return { prompt, abort, approve, acceptHunks, rejectHunks, undo, setModel, newSession, dispose };
}
