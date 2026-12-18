export const models = [
  { id: "qwen2.5-coder-1.5b", size: "1.5B", label: "Qwen2.5-Coder 1.5B · Fast" },
  { id: "qwen2.5-coder-3b", size: "3B", label: "Qwen2.5-Coder 3B · Smarter" },
];
export const selectModel = (id) => models.find((m) => m.id === id) || models[0];

const encoder = new TextEncoder();
const decoder = new TextDecoder();
function windowText(text, bytes, tail) {
  const clean = text.replaceAll("<|", "< |").replaceAll("\0", "");
  const data = encoder.encode(clean);
  if (data.length <= bytes) return clean;
  return decoder
    .decode(tail ? data.slice(-bytes) : data.slice(0, bytes))
    .replace(/^\ufffd|\ufffd$/gu, "");
}

const prefixBytes = 1200;

// A byte ceiling also bounds token count for unbroken strings and CJK text.
export function fimPrompt(prefix, suffix = "", hint = "") {
  const start = hint ? windowText(hint.replace(/[\r\n]/g, " "), 224, false) + "\n" : "";
  return (
    "<|fim_prefix|>" +
    start +
    windowText(prefix, prefixBytes, true) +
    "<|fim_suffix|>" +
    windowText(suffix, 440, false) +
    "<|fim_middle|>"
  );
}

export function trimCompletion(text, terminal = false) {
  const value = String(text || "")
    .split("<|", 1)[0]
    .replace(/[\r\n]+$/, "");
  if (!terminal) return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
  const line = value.split(/[\r\n]/, 1)[0];
  return /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(line) ? "" : line;
}

export class Lru {
  constructor(limit = 32) {
    this.limit = limit;
    this.items = new Map();
  }
  get(key) {
    if (!this.items.has(key)) return;
    const value = this.items.get(key);
    this.set(key, value);
    return value;
  }
  set(key, value) {
    this.items.delete(key);
    this.items.set(key, value);
    if (this.items.size > this.limit) this.items.delete(this.items.keys().next().value);
  }
  clear() {
    this.items.clear();
  }
}

// Only reuse a continuation if both sides of the cursor still agree.
// In long files the prefix slides left as the user types. Keep the hint
// fixed and reproduce the same UTF-8 window before accepting a match.
function remaining(previous, prompt, text) {
  const split = previous.indexOf("<|fim_suffix|>");
  if (split < 0 || !prompt.endsWith(previous.slice(split))) return;
  const before = previous.slice(0, split);
  const after = prompt.slice(0, prompt.length - previous.length + split);
  if (after.startsWith(before)) {
    const typed = after.slice(before.length);
    if (typed && text.startsWith(typed)) return text.slice(typed.length);
    return;
  }
  const newline = before.indexOf("\n");
  const header = before.slice(0, newline < 0 ? "<|fim_prefix|>".length : newline + 1);
  if (!after.startsWith(header)) return;
  const body = before.slice(header.length);
  if (body.length + text.length < prefixBytes / 4) return;
  for (let n = 1; n <= text.length; n++) {
    const typed = text.slice(0, n);
    if (after.endsWith(typed) && header + windowText(body + typed, prefixBytes, true) === after)
      return text.slice(n);
  }
}

// Map hashes the bounded prompt string and checks equality on collisions.
export function scheduler({ send, abort, clock = globalThis, cache = new Lru() }) {
  let sequence = 0,
    current;
  function cancel(owner) {
    if (!current || (owner !== undefined && owner !== current.owner)) return;
    const job = current;
    current = null;
    clock.clearTimeout(job.timer);
    job.resolve("");
    if (job.sent) abort(job.id);
  }
  const recent = new Lru(16);
  function lookup(model, prompt, terminal = false) {
    const key = JSON.stringify([model, terminal, prompt]);
    const exact = cache.get(key);
    if (exact !== undefined) return exact;
    for (const item of [...recent.items.values()].reverse()) {
      if (item.model !== model || item.terminal !== terminal) continue;
      const rest = remaining(item.prompt, prompt, item.text);
      if (rest === undefined) continue;
      if (rest) cache.set(key, rest);
      return rest;
    }
  }
  function request(owner, model, prompt, terminal = false) {
    cancel();
    const key = JSON.stringify([model, terminal, prompt]);
    const hit = lookup(model, prompt, terminal);
    if (hit !== undefined) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const job = { owner, resolve, id: ++sequence };
      current = job;
      job.timer = clock.setTimeout(
        async () => {
          if (job !== current) return;
          job.sent = true;
          try {
            const result = await send(
              { model, prompt, terminal, requestId: job.id },
              () => job === current,
            );
            if (job !== current) return;
            const text = trimCompletion(result, terminal);
            if (text.trim()) {
              cache.set(key, text);
              recent.set(key, { model, terminal, prompt, text });
            }
            resolve(text);
          } catch (e) {
            if (job === current) reject(e);
          } finally {
            if (job === current) current = null;
          }
        },
        terminal ? 90 : 75,
      );
    });
  }
  return {
    request,
    lookup,
    cancel,
    clear() {
      cancel();
      cache.clear();
      recent.clear();
    },
  };
}

export function createFim({ settings, save, invoke, listen }) {
  const listeners = new Set();
  let status = {},
    progress,
    busy = "",
    error = "",
    starting,
    epoch = 0,
    poll,
    unlisten;
  let disposed = false,
    cancelled = false,
    idle = false,
    reads = 0;
  const model = () => selectModel(settings["fim.model"]);
  const enabled = () => settings["fim.enabled"] === true;
  const wanted = () =>
    enabled() && (settings["fim.editor"] !== false || settings["fim.terminal"] !== false);
  const local = () => status.models?.find((m) => m.id === model().id);
  const available = () => !!(status.runtime && local()?.installed);
  const active = (target) =>
    !disposed &&
    wanted() &&
    settings["fim." + target] !== false &&
    available() &&
    !busy &&
    (status.ready === model().id || idle || !!starting);
  function snapshot() {
    return {
      ...status,
      model: model(),
      local: local(),
      busy,
      progress,
      error,
      idle,
      enabled: enabled(),
      wanted: wanted(),
      available: available(),
      starting: !!starting || status.starting === model().id,
      ready: status.ready === model().id && wanted(),
    };
  }
  function emit() {
    if (!disposed) for (const fn of listeners) fn(snapshot());
  }
  function subscribe(fn) {
    listeners.add(fn);
    fn(snapshot());
    return () => listeners.delete(fn);
  }
  function fail(e) {
    error = e?.message || String(e);
    emit();
  }
  async function refresh() {
    const read = ++reads;
    const next = await invoke("fim_status");
    if (disposed || read !== reads) return;
    if (status.ready && !next.ready && wanted() && !busy) idle = true;
    status = next;
    emit();
  }
  function warm() {
    if (starting) return starting;
    if (status.ready === model().id) return Promise.resolve();
    const generation = epoch;
    starting = invoke("fim_start", { model: model().id })
      .then(async () => {
        if (generation !== epoch) return;
        idle = false;
        await refresh();
      })
      .catch((e) => {
        if (generation === epoch) throw e;
      })
      .finally(() => {
        if (generation === epoch) {
          starting = null;
          emit();
        }
      });
    emit();
    return starting;
  }
  const queue = scheduler({
    abort: (requestId) => void invoke("fim_cancel_completion", { requestId }).catch(() => {}),
    async send(args, current) {
      await warm();
      if (!current() || !active(args.terminal ? "terminal" : "editor")) return "";
      try {
        return await invoke("fim_complete", args);
      } catch (e) {
        // The idle timer can expire between the last status poll and this edit.
        if (!current() || !String(e).includes("server is idle")) throw e;
        await refresh();
        if (!current()) return "";
        await warm();
        return current() ? invoke("fim_complete", args) : "";
      }
    },
  });
  async function reconcile() {
    const generation = ++epoch;
    queue.clear();
    starting = null;
    idle = false;
    error = "";
    ++reads;
    const stop = !wanted() || status.ready !== model().id;
    if (stop) status.ready = status.starting = null;
    emit();
    if (stop) {
      await invoke("fim_stop");
    }
    if (generation !== epoch) return;
    await refresh();
    if (generation === epoch && wanted() && available() && !busy) await warm();
  }
  async function configure(key, value) {
    settings["fim." + key] = key === "model" ? selectModel(value).id : !!value;
    if (enabled()) settings["ai.inline.enabled"] = false;
    save();
    const before = epoch;
    try {
      await reconcile();
    } catch (e) {
      if (epoch === before + 1) fail(e);
    }
  }
  async function install(runtimeOnly = false) {
    if (busy || status.download) return;
    cancelled = false;
    error = "";
    const id = model().id;
    try {
      const jobs = [];
      if (!status.runtime || (runtimeOnly && !status.managed)) jobs.push("runtime");
      if (!runtimeOnly && !local()?.installed) jobs.push(id);
      for (const item of jobs) {
        if (cancelled || disposed) break;
        busy = item;
        progress = null;
        emit();
        if (item === "runtime") {
          await invoke("fim_download_runtime");
          if (status.runtime && !status.managed) {
            ++epoch;
            starting = null;
            queue.clear();
            await invoke("fim_stop");
          }
        } else await invoke("fim_download_model", { model: id });
        await refresh();
      }
    } catch (e) {
      if (!cancelled) fail(e);
    } finally {
      busy = "";
      progress = null;
      await refresh().catch(fail);
      if (!disposed && wanted() && available()) await warm().catch(fail);
      emit();
    }
  }
  async function remove() {
    if (busy) return;
    const id = model().id;
    ++epoch;
    queue.clear();
    starting = null;
    busy = "delete";
    error = "";
    emit();
    try {
      await invoke("fim_delete_model", { model: id });
      idle = false;
    } catch (e) {
      fail(e);
    } finally {
      busy = "";
      await refresh().catch(fail);
      emit();
    }
  }
  async function init() {
    try {
      unlisten = await listen("fim-progress", ({ payload }) => {
        if (busy === payload.id || status.download === payload.id) {
          progress = payload;
          emit();
        }
      });
      if (disposed) return unlisten();
      await reconcile();
    } catch (e) {
      fail(e);
    } finally {
      if (!disposed)
        poll = setInterval(async () => {
          if (busy || starting || !(status.ready || status.download)) return;
          const installing = status.download;
          try {
            await refresh();
            if (installing && !status.download && wanted() && available() && !busy) await warm();
          } catch (e) {
            fail(e);
          }
        }, 5000);
    }
  }
  return {
    active,
    configure,
    init,
    install,
    remove,
    subscribe,
    snapshot,
    refresh: () => refresh().catch(fail),
    retry: () => reconcile().catch(fail),
    cancelDownload() {
      cancelled = true;
      return invoke("fim_cancel_download").catch(fail);
    },
    lookup(prompt, terminal = false) {
      if (active(terminal ? "terminal" : "editor")) return queue.lookup(model().id, prompt, terminal);
    },
    cancel: queue.cancel,
    clear: queue.clear,
    async request(owner, prompt, terminal = false) {
      if (!active(terminal ? "terminal" : "editor")) return "";
      try {
        const result = await queue.request(owner, model().id, prompt, terminal);
        if (result && error) {
          error = "";
          emit();
        }
        return result;
      } catch (e) {
        await refresh().catch(() => {});
        fail(e);
        return "";
      }
    },
    async dispose() {
      disposed = true;
      ++epoch;
      clearInterval(poll);
      unlisten?.();
      listeners.clear();
      queue.clear();
      await Promise.allSettled([invoke("fim_cancel_download"), invoke("fim_stop")]);
    },
  };
}
