import { randomUUID } from "node:crypto";
import { validateToolCall, createAssistantMessageEventStream } from "@mariozechner/pi-ai";
import { rejectedCapability, requestFor } from "./capabilities.js";

// Two marker dialects reach us: `<|DSML|name ...>` on its own tag and
// `<|DSML| name ...>` where the marker opens the tag. An opening marker may also
// carry a word of its own, as in `<|DSML| calls>`, which opens and closes a
// wrapper. Everything is rewritten to plain tags in one pass before parsing.
const normalizeMarkers = (text) =>
  String(text).replace(
    /<([/]?)[|｜]DSML[|｜]\s*(?:(function_calls|invoke|parameter)\b[^<>]*|([A-Za-z_]\w*)\s*>?)/gi,
    (whole, close, tag, word) => {
      if (tag) return "<" + close + whole.slice(whole.indexOf(tag));
      // The bare word is a tag name of its own, so its closing ">" stays.
      return "<" + close + word + (/[>]$/.test(whole) ? ">" : "");
    },
  );
const marker = /<\/?[|｜]DSML[|｜][^<>]*>|<\|(?:tool_calls?|tool_call_begin|tool_call_end|tool_calls_begin|tool_calls_end)\|>/gi;
const object = (value) => value && typeof value === "object" && !Array.isArray(value);
const safeObject = (value) => !object(value) && !Array.isArray(value) || Object.entries(value).every(([key, item]) =>
  !["__proto__", "prototype", "constructor"].includes(key) && safeObject(item));

function jsonCall(text, explicit = false) {
  try {
    let value = JSON.parse(text);
    if (!object(value)) return null;
    if (value.type === "tool_call" || value.type === "function" && object(value.function)) {
      explicit = true;
      if (value.function) value = value.function;
    }
    if (!explicit) return null;
    if (!Object.keys(value).every((key) => ["name", "arguments", "type"].includes(key))) return null;
    const args = typeof value.arguments === "string" ? JSON.parse(value.arguments) : value.arguments;
    return typeof value.name === "string" && object(args) && safeObject(args)
      ? { name: value.name, arguments: args } : null;
  } catch { return null; }
}

function dsmlCalls(text) {
  const normalized = normalizeMarkers(text);
  const wrapper = /^<([A-Za-z_]\w*)>\s*([\s\S]*?)\s*<\/\1>$/.exec(normalized);
  const inner = wrapper ? wrapper[2] : normalized;
  if (!inner) return null;
  const calls = [];
  let rest = inner;
  while (rest) {
    // Attribute values arrive quoted or bare, depending on the model and the
    // dialect: `<invoke name="bash">` and `<invoke name=bash>` are the same
    // request. Requiring quotes silently dropped every bare one.
    const invoke = /^<invoke\s+name=(?:"([\w.-]+)"|([\w.-]+))\s*>\s*([\s\S]*?)\s*<\/invoke>\s*/.exec(rest);
    if (!invoke) return null;
    const invokeName = invoke[1] || invoke[2];
    let params = invoke[3].trim();
    const args = Object.create(null);
    while (params) {
      const parameter = /^<parameter\s+name=(?:"([\w.-]+)"|([\w.-]+))(?:\s+string=(?:"(true|false)"|(true|false)))?\s*>([\s\S]*?)<\/parameter>\s*/.exec(params);
      if (!parameter) return null;
      const parameterName = parameter[1] || parameter[2];
      const isString = (parameter[3] || parameter[4] || "true") === "true";
      const body = parameter[5];
      if (Object.hasOwn(args, parameterName)) return null;
      try { args[parameterName] = isString ? body : JSON.parse(body); }
      catch { return null; }
      params = params.slice(parameter[0].length);
    }
    if (!safeObject(args)) return null;
    calls.push({ name: invokeName, arguments: args });
    rest = rest.slice(invoke[0].length);
  }
  return calls.length ? calls : null;
}

export function stripSentinels(text) {
  // Code examples are literal, not a control channel.
  let fence = null;
  return String(text).split("\n").map((line) => {
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (opening && opening[1][0] === fence[0] && opening[1].length >= fence.length &&
        !line.slice(opening[0].length).trim()) fence = null;
      return line;
    }
    if (opening) { fence = opening[1]; return line; }
    return line.split(/(`+[^`]+?`+)/g).map((part, index) => index % 2 ? part : part.replace(marker, "")).join("");
  }).join("\n");
}

export function parseRawToolCalls(text, tools, validate = validateToolCall) {
  const clean = String(text).trim();
  if (!clean || clean.length > 262144) return [];
  let candidates = [];
  const fenced = /^(```|~~~)(tool_call|json)\s*\n([\s\S]*?)\n\1\s*$/.exec(clean);
  if (fenced) candidates = [jsonCall(fenced[3], fenced[2] === "tool_call")];
  else if (clean.startsWith("{")) candidates = [jsonCall(clean)];
  else {
    // Accept a complete trailing envelope after narration. Never scan past
    // an invalid first call or interpret a quoted example as an instruction.
    const start = clean.search(/<tool_call>|<[|｜]DSML[|｜]/i);
    if (start < 0) return [];
    const prose = clean.slice(0, start).replace(/(?<!`)`[^`\n]+`(?!`)/g, " ");
    if (/```|~~~|(?:^|\n)\s*>|["'`]\s*$|\b(?:example|sample|illustration|syntax|for instance|do not execute)\b/i.test(prose)) return [];
    const block = clean.slice(start);
    if (/^<[|｜]DSML[|｜]/i.test(block)) candidates = dsmlCalls(block) || [];
    else {
      let rest = block;
      while (rest) {
        const match = /^<tool_call>([\s\S]*?)<\/tool_call>\s*/.exec(rest);
        if (!match) return [];
        candidates.push(jsonCall(match[1], true));
        rest = rest.slice(match[0].length);
      }
    }
  }
  if (!candidates.length || candidates.some((call) => !call)) return [];
  try {
    return candidates.map((candidate) => {
      const call = { type: "toolCall", id: "raw_" + randomUUID().replace(/-/g, ""), ...candidate };
      const definition = tools.find((tool) => tool.name === call.name);
      if (!definition) throw new Error("Unknown tool");
      // Pi validates again just before execution.
      if (Object.keys(call.arguments).some((key) => !Object.hasOwn(definition.parameters?.properties || {}, key)))
        throw new Error("Unknown argument");
      // Pi coerces null into an empty string. A malformed write could
      // otherwise turn into a proposal to truncate the entire file.
      for (const [name, value] of Object.entries(call.arguments)) {
        if (definition.parameters.properties[name]?.type === "string" && typeof value !== "string")
          throw new Error("Expected a string argument");
      }
      return { ...call, arguments: validate(tools, call) };
    });
  } catch { return []; }
}

export function adaptMessage(message, tools, validate) {
  const content = message.content || [];
  if (!tools.length) return { ...message, content: content.filter((part) => part.type !== "toolCall")
    .map((part) => part.type === "text" ? { ...part, text: stripSentinels(part.text) } : part),
    stopReason: message.stopReason === "toolUse" ? "stop" : message.stopReason };
  const native = content.some((part) => part.type === "toolCall");
  const text = content.filter((part) => part.type === "text").map((part) => part.text).join("");
  const raw = !native && ["stop", "toolUse"].includes(message.stopReason) ? parseRawToolCalls(text, tools, validate) : [];
  const next = content.flatMap((part) => {
    if (part.type === "text") return raw.length ? [] : [{ ...part, text: stripSentinels(part.text) }];
    return [part];
  });
  return { ...message, content: [...next, ...raw], stopReason: raw.length ? "toolUse" : message.stopReason };
}

export function wrapStream(base, { capabilities, downgrade, budget, progress, validate }) {
  return async (model, context, options) => {
    // Buffer each provider response until its final content is known; executing on
    // partial JSON would allow ordinary code examples to become commands.
    let response;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      budget?.();
      const capability = capabilities(model);
      const request = requestFor(model, context, options, capability);
      try {
        const stream = await base(request.model, request.context, request.options);
        for await (const event of stream) progress?.(event);
        response = await stream.result();
      } catch (error) {
        const rejected = rejectedCapability(error, capability);
        if (!rejected || attempt === 2 || options?.signal?.aborted) throw error;
        downgrade(model, rejected);
        continue;
      }
      const rejected = response.stopReason === "error" && rejectedCapability(response.errorMessage, capability);
      if (rejected && attempt < 2 && !options?.signal?.aborted) {
        downgrade(model, rejected);
        continue;
      }
      response = adaptMessage(response, request.context.tools || [], validate);
      break;
    }
    const result = createAssistantMessageEventStream();
    if (["error", "aborted"].includes(response.stopReason)) {
      result.push({ type: "error", reason: response.stopReason, error: response });
    } else {
      result.push({ type: "start", partial: response });
      result.push({ type: "done", reason: response.stopReason, message: response });
    }
    result.end(response);
    return result;
  };
}
