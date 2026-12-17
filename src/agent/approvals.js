// Each tool waits for one decision. Cancellation closes the gate until the next turn.
export function createApprovals({ timeoutMs = 10 * 60 * 1000, onSettled } = {}) {
  const waiting = new Map();
  const decided = new Map();
  let closed = false;

  function answer(id, decision) {
    const entry = waiting.get(id);
    if (!entry) return false;
    clearTimeout(entry.timer);
    waiting.delete(id);
    const result = decision === "allow" ? "allow" : "deny";
    decided.set(id, result);
    entry.resolve(result);
    onSettled?.(id, result);
    return true;
  }

  function ask(id, payload) {
    if (closed) return Promise.resolve("deny");
    if (decided.has(id)) return Promise.resolve(decided.get(id));
    if (waiting.has(id)) return waiting.get(id).promise;
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    const timer = setTimeout(() => answer(id, "deny"), timeoutMs);
    timer.unref?.();
    waiting.set(id, { resolve, timer, promise, payload });
    return promise;
  }

  function denyAll() {
    closed = true;
    for (const id of waiting.keys()) answer(id, "deny");
  }

  function reset() {
    denyAll();
    decided.clear();
    closed = false;
  }

  return {
    ask,
    answer,
    decision: (id) => decided.get(id),
    has: (id) => waiting.has(id),
    pending: () => [...waiting.keys()],
    denyAll,
    reset,
  };
}
