// Monaco worker setup.
import * as monaco from "monaco-editor";
import { registerFim } from "./fim-editor.js";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker.js?worker";
import JsonWorker from "monaco-editor/esm/vs/language/json/json.worker.js?worker";
import CssWorker from "monaco-editor/esm/vs/language/css/css.worker.js?worker";
import HtmlWorker from "monaco-editor/esm/vs/language/html/html.worker.js?worker";
import TsWorker from "monaco-editor/esm/vs/language/typescript/ts.worker.js?worker";
import { registerThemes, themeId } from "./themes.js";
self.MonacoEnvironment = {
  getWorker(_, label) {
    if (label === "json") return new JsonWorker();
    if (["css", "scss", "less"].includes(label)) return new CssWorker();
    if (["html", "handlebars", "razor"].includes(label)) return new HtmlWorker();
    if (["typescript", "javascript"].includes(label)) return new TsWorker();
    return new EditorWorker();
  },
};
const hdlKeywords =
  "module endmodule interface endinterface program endprogram package endpackage import export logic reg wire bit byte shortint int longint integer time real realtime signed unsigned always always_ff always_comb always_latch initial final begin end assign deassign force release if else case casex casez endcase default for foreach while repeat forever do break continue return function endfunction task endtask class endclass virtual pure extends new local protected static automatic rand randc constraint property endproperty sequence endsequence assert assume cover covergroup endgroup coverpoint cross generate endgenerate genvar parameter localparam typedef struct union enum packed input output inout ref posedge negedge or and not xor nand nor inside dist fork join join_any join_none wait disable unique priority clocking endclocking modport bind checker endchecker let void string event mailbox semaphore".split(
    " ",
  );
if (!monaco.languages.getLanguages().some((x) => x.id === "systemverilog")) {
  monaco.languages.register({
    id: "systemverilog",
    extensions: [".sv", ".svh", ".v", ".vh"],
    aliases: ["SystemVerilog", "Verilog"],
  });
  monaco.languages.setMonarchTokensProvider("systemverilog", {
    keywords: hdlKeywords,
    tokenizer: {
      root: [
        [/\/\/.*$/, "comment"],
        [/\/\*/, "comment", "@comment"],
        [/`\w+/, "keyword"],
        [/\$\w+/, "predefined"],
        [/[a-zA-Z_]\w*/, { cases: { "@keywords": "keyword", "@default": "identifier" } }],
        [/\d*'[sS]?[bBoOdDhH][0-9a-fA-F_xXzZ?]+/, "number"],
        [/\d+(?:\.\d+)?/, "number"],
        [/"(?:[^"\\]|\\.)*"/, "string"],
        [/[{}()[\]]/, "delimiter.bracket"],
        [/[=<>!~?:&|+*%/^-]+/, "operator"],
      ],
      comment: [
        [/[^*]+/, "comment"],
        [/\*\//, "comment", "@pop"],
        [/\*/, "comment"],
      ],
    },
  });
  monaco.languages.setLanguageConfiguration("systemverilog", {
    comments: { lineComment: "//", blockComment: ["/*", "*/"] },
    brackets: [
      ["{", "}"],
      ["[", "]"],
      ["(", ")"],
    ],
    autoClosingPairs: [
      { open: "(", close: ")" },
      { open: "[", close: "]" },
      { open: "{", close: "}" },
      { open: '"', close: '"' },
    ],
  });
}
if (!monaco.languages.getLanguages().some((x) => x.id === "latex")) {
  monaco.languages.register({ id: "latex", extensions: [".tex", ".sty", ".cls"] });
  monaco.languages.setMonarchTokensProvider("latex", {
    tokenizer: {
      root: [
        [/%.*/, "comment"],
        [/\\[a-zA-Z@]+/, "keyword"],
        [/[{}\[\]]/, "delimiter.bracket"],
        [/\$+/, "string"],
        [/\d+(?:\.\d+)?/, "number"],
      ],
    },
  });
}
registerThemes(monaco);
const override = {
  sv: "systemverilog",
  svh: "systemverilog",
  v: "systemverilog",
  vh: "systemverilog",
  tsx: "typescript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  toml: "ini",
  vue: "html",
  svelte: "html",
  psm1: "powershell",
  rb: "ruby",
  tex: "latex",
};
export function lang(path) {
  let name = path.split("/").pop().toLowerCase(),
    ext = name.split(".").pop();
  return (
    override[ext] ||
    monaco.languages
      .getLanguages()
      .find(
        (l) =>
          l.filenames?.some((x) => x.toLowerCase() === name) || l.extensions?.includes("." + ext),
      )?.id ||
    "plaintext"
  );
}
export async function enhanceLanguage(id) {
  const { enableTextMate } = await import("./textmate.js");
  return enableTextMate(monaco, id);
}
export function setTheme(name) {
  monaco.editor.setTheme(themeId(name));
}
let fimEditors;
export function create(host, settings, fim) {
  const instance = monaco.editor.create(host, {
    inlineSuggest: { enabled: true, suppressSuggestions: false },
    theme: themeId(settings.theme),
    automaticLayout: true,
    fontFamily: "'Cascadia Code','JetBrains Mono',Consolas,monospace",
    fontSize: settings.fontSize,
    lineHeight: settings.fontSize + 6,
    fontLigatures: !!settings.fontLigatures,
    minimap: { enabled: settings.minimap },
    wordWrap: settings.wrap ? "on" : "off",
    tabSize: settings.tabSize || 4,
    contextmenu: false,
    insertSpaces: true,
    scrollBeyondLastLine: false,
    bracketPairColorization: { enabled: true },
    guides: { bracketPairs: true, indentation: true },
    stickyScroll: { enabled: true },
    renderLineHighlight: "all",
    smoothScrolling: false,
    quickSuggestions: { other: true, comments: false, strings: true },
    wordBasedSuggestions: "allDocuments",
    suggestOnTriggerCharacters: true,
    parameterHints: { enabled: true },
    tabCompletion: "on",
    padding: { top: 8 },
    scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
  });
  if (fim) {
    fimEditors ??= registerFim(monaco, fim);
    fimEditors.attach(instance);
  }
  return instance;
}
export function modelUri(root, path, absolute) {
  let normal = (absolute || root).replace(/\\/g, "/");
  if (normal.startsWith("//?/UNC/")) normal = "//" + normal.slice(8);
  else if (normal.startsWith("//?/")) normal = normal.slice(4);
  return monaco.Uri.file(absolute ? normal : normal + "/" + path);
}
export function model(root, path, text, absolute) {
  return monaco.editor.createModel(text, lang(path), modelUri(root, path, absolute));
}
export { monaco };
