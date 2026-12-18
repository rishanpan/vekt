// Settings controls for the OpenRouter key and the two AI model picks.
import {
  SECRET_NAMES,
  describeKeyStatus,
  normalizePastedKey,
  readyToSave,
  KEYCHAIN_LOCKED,
} from "./secrets-store.js";

const KEY_NAME = SECRET_NAMES[0];

const priceValue = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
};

/** Cheapest input price first, then cheapest output, then id, so free models lead. */
export function sortModels(models) {
  return [...models].sort((a, b) => {
    const byInput = priceValue(a.prompt) - priceValue(b.prompt);
    if (byInput) return byInput;
    const byOutput = priceValue(a.completion) - priceValue(b.completion);
    return byOutput || a.id.localeCompare(b.id);
  });
}

/** Cost in dollars per million tokens, which is the unit OpenRouter prices in. */
export function priceLabel(model) {
  const prompt = priceNumber(model.prompt);
  const completion = priceNumber(model.completion);
  if (prompt === null || completion === null) return "price unknown";
  if (prompt === 0 && completion === 0) return "free";
  const per = (v) => (v * 1e6).toFixed(2);
  return `$${per(prompt)} in / $${per(completion)} out per million tokens`;
}

/** An absent or non-numeric price is unknown, not free. */
function priceNumber(value) {
  if (value === "" || value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Model list plus the saved ids that the listing may not carry (a private or
 * retired model) so a select never silently drops the user's choice.
 */
export function mergeSavedModels(models, savedIds) {
  const out = [...models];
  for (const id of savedIds)
    if (id && !out.some((m) => m.id === id)) out.push({ id, name: id, prompt: "", completion: "" });
  return sortModels(out);
}

export function createAiSettings({ el, invoke, fail, settings, settingsSave, notify, onModels }) {
  let models = null;
  let modelsError = "";
  let status = null;

  async function refreshStatus() {
    try {
      const s = await invoke("ai_status", { name: KEY_NAME });
      if (status) status.textContent = describeKeyStatus({ present: s.present, last4: s.last4 });
      return s.present;
    } catch (e) {
      if (status) status.textContent = e?.message || String(e);
      return false;
    }
  }

  async function loadModels() {
    modelsError = "";
    try {
      models = mergeSavedModels(await invoke("ai_models", { name: KEY_NAME }), [
        settings["ai.codemonkeyModel"],
        settings["ai.inline.model"],
      ]);
    } catch (e) {
      models = [];
      modelsError = e?.message || String(e);
    }
    // The rebuild runs after this returns, so the page that asked for the
    // models is not replaced while it is still being built.
    await Promise.resolve();
    onModels?.(models, modelsError);
    renderModelsNow?.();
    return models;
  }

  // The selects are built when the page is laid out, which is before the key
  // has been read and the models fetched. Whoever owns the DOM supplies this
  // hook so the already-built selects pick the list up when it arrives, instead
  // of staying on the "Save a key" placeholder with no error in sight.
  let renderModelsNow = null;

  function modelSelect(key) {
    const label = el("label");
    const select = el("select");
    select.setAttribute("aria-label", "Model");
    if (!models) select.append(el("option", "", "Save a key to load models"));
    else if (!models.length)
      select.append(
        el("option", "", modelsError ? "Models unavailable: " + modelsError : "No models available"),
      );
    else
      for (const m of models) {
        const o = el("option", "", m.name || m.id);
        o.value = m.id;
        o.title = `${m.id} · ${priceLabel(m)}`;
        select.append(o);
      }
    if (models?.length) select.value = settings[key] || "";
    select.onchange = () => {
      settings[key] = select.value;
      settingsSave();
    };
    label.append(select);
    return label;
  }

  /** The two model selects, rebuilt whenever the settings page or the model list changes. */
  function modelsEditor() {
    const wrap = el("div", "ai-model-picks");
    wrap.append(modelSelect("ai.codemonkeyModel"), modelSelect("ai.inline.model"));
    return wrap;
  }

  /**
   * The key editor. The field is a password input and is cleared on success,
   * so the key exists only in the keychain after save.
   */
  function keyEditor() {
    const wrap = el("div", "ai-key-field");
    const input = el("input");
    input.type = "password";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = "Paste an OpenRouter key";
    input.setAttribute("aria-label", "OpenRouter API key");
    const save = el("button", "primary", "Save key");
    save.type = "button";
    const remove = el("button", "", "Remove key");
    remove.type = "button";
    const actions = el("div", "ai-key-actions");
    actions.append(save, remove);

    save.onclick = async () => {
      if (!readyToSave(KEY_NAME, input.value)) {
        fail("That is not a usable OpenRouter key.");
        return;
      }
      const value = normalizePastedKey(input.value);
      save.disabled = true;
      if (status) status.textContent = "Checking the key with OpenRouter…";
      try {
        await invoke("secrets_set", { name: KEY_NAME, value });
        await invoke("ai_check_key", { name: KEY_NAME });
        input.value = "";
        models = null;
        await refreshStatus();
        await loadModels();
        notify("Key saved");
      } catch (e) {
        // A key OpenRouter refuses should not sit in the keychain looking saved.
        await invoke("secrets_delete", { name: KEY_NAME }).catch(() => {});
        await refreshStatus();
        if (status && /keychain/i.test(e?.message || "")) status.textContent = KEYCHAIN_LOCKED;
        fail(e);
      } finally {
        save.disabled = false;
      }
    };

    remove.onclick = async () => {
      remove.disabled = true;
      try {
        await invoke("secrets_delete", { name: KEY_NAME });
        models = null;
        settings["ai.inline.enabled"] = false;
        settingsSave();
        await refreshStatus();
        onModels?.(null, "");
        notify("Key removed");
      } catch (e) {
        fail(e);
      } finally {
        remove.disabled = false;
      }
    };

    wrap.append(input, actions);
    return wrap;
  }

  return {
    keyEditor,
    modelsEditor,
    /** Lets the page ask for a rebuild whenever the model list changes. */
    onModelsChanged(render) {
      renderModelsNow = render;
    },
    async start() {
      const s = el("div", "ai-key-status");
      // keyEditor() reads `status` before this resolves, so the node exists first.
      status = s;
      try {
        const info = await invoke("ai_status", { name: KEY_NAME });
        s.textContent = describeKeyStatus({ present: info.present, last4: info.last4 });
        if (info.present) await loadModels();
      } catch (e) {
        s.textContent = "Not saved";
      }
      return status;
    },
  };
}
