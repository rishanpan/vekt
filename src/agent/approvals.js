// A tool that changes the workspace only runs once the panel said yes. Every
// request waits for exactly one answer, and a denied or aborted request must
// still settle so the model is told why nothing happened.

export function createApprovals({ timeoutMs = 10 * 60 * 1000 } = {}) {
  const waiting = new Map();
  const decided = new Map();

  function ask(id, payload) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        resolve("deny");
      }, timeoutMs);
      if (timer.unref) timer.unref();
      waiting.set(id, { resolve, timer, payload });
    });
  }

  function answer(id, decision) {
    const entry = waiting.get(id);
    if (!entry) return false;
    clearTimeout(entry.timer);
    waiting.delete(id);
    decided.set(id, decision);
    entry.resolve(decision);
    return true;
  }

  return {
    ask,
    answer,
    // Once approved, the panel may still finish the request in two steps (diff
    // review, then accept). Remembering the decision keeps that second step
    // from asking again.
    decision: (id) => decided.get(id),
    has: (id) => waiting.has(id),
    pending: () => [...waiting.keys()],
    // Abort, Undo or a closing panel must not leave the model hanging.
    denyAll(reason = "deny") {
      for (const [id, entry] of waiting) {
        clearTimeout(entry.timer);
        entry.resolve(reason);
      }
      waiting.clear();
    },
    // A new turn clears old answers so ids from a finished turn cannot be reused.
    reset: () => {
      waiting.clear();
      decided.clear();
    },
  };
}
