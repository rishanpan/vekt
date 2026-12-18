import { test } from "node:test";
import assert from "node:assert/strict";
import { createAiSettings } from "../src/settings-ai.js";

// A minimal element factory, enough for the selects, their labels and a swap.
function makeDom() {
  let nextId = 0;
  const el = (tag, cls, text) => ({
    id: ++nextId,
    tag,
    className: cls || "",
    children: [],
    textContent: text || "",
    value: "",
    append(...kids) {
      this.children.push(...kids);
    },
    replaceWith(other) {
      this.replacedBy = other;
    },
    setAttribute() {},
  });
  return { el, mount: el("div") };
}

function panelWith(dom, models) {
  return createAiSettings({
    el: dom.el,
    invoke: async (name) => {
      if (name === "ai_status") return { present: true, last4: "ead9" };
      if (name === "ai_models") return models;
      throw Error("unexpected " + name);
    },
    fail: (e) => {
      throw e;
    },
    settings: { "ai.codemonkeyModel": "deepseek/deepseek-v4.1-flash-1017" },
    settingsSave() {},
    notify() {},
  });
}

// app.js lays the picks out while the page is built, which is before start()
// has read the key. If nothing rebuilds them afterwards, the user sees an empty
// dropdown with no error text even though the fetch succeeded. The panel now
// reports every model change, so the page can rebuild the selects it already
// put on screen.
test("the on-screen selects are rebuilt when the model list arrives", async () => {
  const dom = makeDom();
  const models = [
    { id: "deepseek/deepseek-v4.1-flash-1017", name: "DeepSeek", prompt: "0", completion: "0" },
    { id: "z-ai/glm-4.6", name: "GLM", prompt: "0", completion: "0" },
  ];
  const panel = panelWith(dom, models);

  // Count the rebuilds the page is told about.
  const rebuilds = [];
  panel.onModelsChanged(() => rebuilds.push(panel.modelsEditor()));

  panel.keyEditor();
  const onScreen = panel.modelsEditor();
  // The page's copy is built before the key is known, so it holds the prompt.
  assert.equal(onScreen.children[0].children[0].children[0].textContent, "Save a key to load models");

  await panel.start();

  assert.ok(rebuilds.length > 0, "the page must be told that the models arrived");
  const filled = rebuilds.at(-1);
  const options = filled.children[0].children[0].children;
  assert.equal(options.length, models.length);
  assert.equal(options[0].value, "deepseek/deepseek-v4.1-flash-1017");
  assert.equal(options[1].value, "z-ai/glm-4.6");
});

// A failed fetch must say so in the select rather than leaving it blank.
test("a failed model fetch shows the reason instead of an empty select", async () => {
  const dom = makeDom();
  const panel = createAiSettings({
    el: dom.el,
    invoke: async (name) => {
      if (name === "ai_status") return { present: true, last4: "ead9" };
      throw Error("OpenRouter is unreachable: dns failure");
    },
    fail: (e) => {
      throw e;
    },
    settings: {},
    settingsSave() {},
    notify() {},
    onModels() {},
  });
  panel.onModelsChanged(() => {});
  panel.keyEditor();
  panel.modelsEditor();
  await panel.start();
  const shown = panel.modelsEditor();
  const text = shown.children[0].children[0].children[0].textContent;
  assert.match(text, /Models unavailable/);
  assert.match(text, /dns failure/);
});
