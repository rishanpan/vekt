import { maxAttachments, maxImageBytes, maxFileChars, maxTurnChars } from "./agent-wire.js";

const maxSourceBytes = 32 * 1024 * 1024;
const maxEdge = 1600;
const losslessLimit = 1.5 * 1024 * 1024;
const truncation = "\n[Attachment truncated to fit the text limit.]";
const rasterExtensions = new Set(["png", "jpg", "jpeg", "gif", "webp"]);

function clipped(text, limit, suffix = truncation) {
  if (text.length <= limit) return text;
  const start = text.slice(0, Math.max(0, limit - suffix.length)).replace(/[\uD800-\uDBFF]$/, "");
  return start + suffix;
}

function normalize(text) {
  return text.replace(/\r\n?/g, "\n").replace(/\n(?:[ \t]*\n){3,}/g, "\n\n\n").trimEnd();
}

export function compactSvg(source) {
  return source.replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\?xml[\s\S]*?\?>/gi, "")
    .replace(/<(metadata|svg:metadata|sodipodi:namedview|inkscape:perspective)\b[^>]*?(?:\/>|>[\s\S]*?<\/\1\s*>)/gi, "")
    .replace(/\s+(?:xmlns:)?(?:inkscape|sodipodi)(?::[\w.-]+)?\s*=\s*(?:"[^"]*"|'[^']*')/gi, "")
    .replace(/>\s+</g, "><").replace(/\s+/g, " ").trim();
}

// Split logical records, keeping quoted line breaks and escaped quotes verbatim.
export function compactTable(text, separator = ",") {
  let quoted = false;
  let start = 0;
  let width = 1;
  let columns = 0;
  let count = 0;
  const first = [];
  const tail = [];
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') i++;
      else quoted = !quoted;
    } else if (ch === separator && !quoted) width++;
    else if (i === text.length || (!quoted && (ch === "\n" || ch === "\r"))) {
      if (start === text.length) break;
      const row = text.slice(start, i);
      count++;
      columns = Math.max(columns, width);
      if (count <= 61) first.push(row);
      else {
        tail.push(row);
        if (tail.length > 10) tail.shift();
      }
      width = 1;
      if (ch === "\r" && text[i + 1] === "\n") i++;
      start = i + 1;
    }
  }
  if (count <= 80 && text.length <= 16000) return text;
  const omitted = count - first.length - tail.length;
  const rows = [...first, "[" + omitted + " rows omitted]", ...tail];
  return "[" + count + " rows including header, " + columns +
    (columns === 1 ? " column]" : " columns]") + "\n" + rows.join("\n");
}

// Shorten the widest rows first so the tail and the omission count survive.
function fitTable(text, limit) {
  if (text.length <= limit) return text;
  if (text.endsWith(truncation)) text = text.slice(0, -truncation.length);
  const rows = text.split("\n");
  if (rows.length * 8 > limit) return clipped(text, limit);
  let remaining = limit - truncation.length - rows.length + 1;
  let n = rows.length;
  for (const length of rows.map((row) => row.length).sort((a, b) => a - b)) {
    if (length * n > remaining) break;
    remaining -= length;
    n--;
  }
  const width = Math.floor(remaining / n);
  return rows.map((row) => clipped(row, width, "…")).join("\n") + truncation;
}

function decodeText(data) {
  const encoding = data[0] === 255 && data[1] === 254 ? "utf-16le"
    : data[0] === 254 && data[1] === 255 ? "utf-16be" : "utf-8";
  let text;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(data);
  } catch {
    throw new Error("Use a UTF-8 or Unicode text file.");
  }
  if (/[\x00-\x08\x0e-\x1a]/.test(text)) throw new Error("Unsupported binary file.");
  return text;
}

function unescapeXml(text) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return text.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);/g, (_, entity) =>
    named[entity] ?? String.fromCodePoint(Number(entity.slice(1).replace(/^x/, "0x"))));
}

// A paragraph can contain many styled runs. Only paragraph and break elements
// introduce line breaks, otherwise split words would acquire extra spaces.
function runs(xml) {
  const parts = [];
  for (const match of xml.matchAll(/<(?:\w+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)|<(?:\w+:)?(br|tab|cr)\b[^>]*>|<\/(?:\w+:)?(p|tc)>/g)) {
    if (match[1] !== undefined) parts.push(unescapeXml(match[1]));
    else if (match[2] || match[3]) parts.push(match[2] === "tab" || match[3] === "tc" ? "\t" : "\n");
  }
  return parts.join("");
}

function attr(tags, key) {
  return tags.match(new RegExp('(?:^|\\s)' + key + '\\s*=\\s*["\\x27]([^"\\x27]*)["\\x27]'))?.[1] || "";
}

function sheetText(xml, strings) {
  const rows = [];
  let cells = 0;
  let expanded = 0;
  for (const row of xml.matchAll(/<(?:\w+:)?row\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
    const values = [];
    for (const cell of (row[1] || "").matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const type = attr(cell[1], "t");
      const ref = attr(cell[1], "r").match(/^[A-Z]+/)?.[0] || "";
      let column = 0;
      for (const letter of ref) column = column * 26 + letter.charCodeAt(0) - 64;
      column ||= values.length + 1;
      if (column > 16384) throw new Error("Invalid spreadsheet column.");
      const body = cell[2] || "";
      const raw = body.match(/<(?:\w+:)?v\b[^>]*>([^<]*)<\//)?.[1];
      let value = type === "inlineStr" ? runs(body)
        : type === "s" ? strings[Number(raw)] ?? ""
        : type === "b" ? (raw === "1" ? "TRUE" : "FALSE")
        : unescapeXml(raw ?? body.match(/<(?:\w+:)?f\b[^>]*>([^<]*)<\//)?.[1] ?? "");
      if (/[\t\r\n"]/.test(value)) value = '"' + value.replaceAll('"', '""') + '"';
      expanded += value.length;
      if (expanded > 32000000) throw new Error("Spreadsheet text exceeds 32 million characters.");
      values[column - 1] = value;
    }
    cells += values.length;
    if (cells > 4000000) throw new Error("Spreadsheet is too large to expand.");
    if (values.length) rows.push(values.join("\t"));
  }
  return compactTable(rows.join("\n"), "\t");
}

async function officeText(data, ext) {
  const { unzipSync } = await import("fflate");
  const pattern = {
    docx: /^word\/(?:document|header\d+|footer\d+|footnotes|endnotes)\.xml$/,
    pptx: /^ppt\/(?:(?:slides\/slide\d+|presentation)\.xml|_rels\/presentation\.xml\.rels)$/,
    xlsx: /^xl\/(?:(?:worksheets\/sheet\d+|workbook|sharedStrings)\.xml|_rels\/workbook\.xml\.rels)$/,
  }[ext];
  let budget = 32 * 1024 * 1024;
  const files = unzipSync(data, {
    filter({ name, size, originalSize }) {
      if (!pattern.test(name)) return false;
      budget -= Math.max(size, originalSize);
      if (budget < 0) throw new Error("Office document expands beyond 32 MB.");
      return true;
    },
  });
  const read = (name) => files[name] ? decodeText(files[name]) : "";
  const names = Object.keys(files).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  if (ext === "docx") return names.map((name) => runs(read(name))).join("\n");

  // The XML filename is a storage id. Reordering slides or worksheets changes
  // the relationship order without renaming those parts.
  const slides = ext === "pptx";
  const folder = slides ? "ppt/" : "xl/";
  const manifest = slides ? "presentation.xml" : "workbook.xml";
  const entries = names.filter((name) => name.startsWith(folder + (slides ? "slides/" : "worksheets/")));
  const links = new Map();
  const rels = read(folder + "_rels/" + manifest + ".rels");
  for (const match of rels.matchAll(/<(?:\w+:)?Relationship\b([^>]*)>/g)) {
    const target = attr(match[1], "Target");
    links.set(attr(match[1], "Id"), target.startsWith("/") ? target.slice(1) : folder + target);
  }
  const order = slides ? /<(?:\w+:)?sldId\b([^>]*)>/g : /<(?:\w+:)?sheet\b([^>]*)>/g;
  const items = Array.from(read(folder + manifest).matchAll(order), (match) => match[1]);
  const ordered = items.map((item) => links.get(attr(item, "r:id")));
  const available = new Set(entries);
  const parts = ordered.length === entries.length && new Set(ordered).size === entries.length &&
    ordered.every((name) => available.has(name)) ? ordered : entries;
  if (slides) return parts.map((name, i) => {
    const text = runs(read(name)).trim();
    return text && "[Slide " + (i + 1) + "]\n" + text;
  }).filter(Boolean).join("\n\n");
  const strings = Array.from(read("xl/sharedStrings.xml").matchAll(/<(?:\w+:)?si\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g),
    (item) => runs(item[1] || ""));
  const titles = items.map((item) => unescapeXml(attr(item, "name")));
  return parts.map((name, i) => {
    const table = sheetText(read(name), strings);
    return table && "[" + (titles[i] || "Sheet " + (i + 1)) + "]\n" + table;
  }).filter(Boolean).join("\n\n");
}

async function pdfText(data) {
  const pdf = await import("pdfjs-dist");
  if (typeof window !== "undefined") {
    const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
    pdf.GlobalWorkerOptions.workerSrc = worker.default;
  }
  const task = pdf.getDocument({ data, isEvalSupported: false, useSystemFonts: false, verbosity: 0 });
  try {
    const doc = await task.promise;
    let text = "";
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const { items } = await page.getTextContent();
      text += items.map((item) => item.str ? item.str + (item.hasEOL ? "\n" : " ") : "").join("") + "\n";
      page.cleanup();
      text = normalize(text) + "\n\n";
      if (text.length > maxFileChars + 2) break;
    }
    if (!text.trim()) throw new Error("No readable PDF text. Attach a screenshot of the page.");
    return text;
  } finally {
    await task.destroy();
  }
}

export async function extractText(name, data) {
  const ext = name.split(".").pop().toLowerCase();
  const table = ["csv", "tsv", "xlsx"].includes(ext);
  let text;
  if (ext === "pdf") text = await pdfText(data);
  else if (["docx", "pptx", "xlsx"].includes(ext)) text = await officeText(data, ext);
  else {
    text = decodeText(data);
    if (ext === "svg") text = compactSvg(text);
    if (table) text = compactTable(text, ext === "csv" ? "," : "\t");
  }
  if (!text.trim()) throw new Error("No readable text in this file.");
  return table ? fitTable(text, maxFileChars) : clipped(normalize(text), maxFileChars);
}

export function scaledSize(width, height) {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

function rasterType(data) {
  const head = String.fromCharCode(...data.slice(0, 12));
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (/^GIF8[79]a/.test(head)) return "image/gif";
  if (head.startsWith("RIFF") && head.endsWith("WEBP")) return "image/webp";
}

function draw(image, width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, width, height);
  return canvas;
}

function encodeCanvas(canvas, type) {
  return new Promise((resolve, reject) => canvas.toBlob((blob) =>
    blob ? resolve(blob) : reject(new Error("Could not encode the image.")), type, 0.90));
}

async function resizeImage(image, type) {
  const canvas = draw(image, ...scaledSize(image.naturalWidth, image.naturalHeight));
  const png = await encodeCanvas(canvas, "image/png");
  if (png.size <= losslessLimit) return png;
  if (type !== "image/jpeg") {
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i] !== 255) return png;
  }
  return encodeCanvas(canvas, type === "image/webp" ? "image/webp" : "image/jpeg");
}

function asBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read the image."));
    reader.onload = () => resolve(reader.result.split(",")[1]);
    reader.readAsDataURL(blob);
  });
}

async function prepareImage(file, mimeType) {
  const original = file.slice(0, file.size, mimeType);
  const url = URL.createObjectURL(original);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const edge = Math.max(image.naturalWidth, image.naturalHeight);
    if (!edge) throw new Error("Invalid image dimensions.");
    const scale = Math.min(1, 64 / edge);
    const thumbnail = draw(image, Math.max(1, Math.round(image.naturalWidth * scale)),
      Math.max(1, Math.round(image.naturalHeight * scale))).toDataURL("image/png");
    // Encoding even at high quality blurs fine text. Keep the original file
    // (including animated GIFs) whenever it fits the display dimensions.
    const blob = edge > maxEdge ? await resizeImage(image, mimeType) : original;
    if (blob.size > maxImageBytes) throw new Error("Image exceeds the 16 MB sending limit.");
    return { type: "image", mimeType: blob.type, data: await asBase64(blob), thumbnail };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function prepareAttachment(file) {
  if (file.size > maxSourceBytes) throw new Error("Choose a file under 32 MB.");
  if (!file.size) throw new Error("The file is empty.");
  const name = (file.name || "attachment").split(/[\\/]/).pop().replace(/[\x00-\x1f\x7f]/g, "_");
  const type = rasterType(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
  if (type) return { name, size: file.size, ...await prepareImage(file, type) };
  if (rasterExtensions.has(name.split(".").pop().toLowerCase())) throw new Error("Invalid image file.");
  const text = await extractText(name, new Uint8Array(await file.arrayBuffer()));
  return { name, size: file.size, type: "text", text };
}

// Allocate space to small documents first. A large file should never hide
// another attachment. Only the small thumbnail stays in the transcript.
export function prepareTurn(files) {
  if (files.length > maxAttachments) throw new Error("Attach up to " + maxAttachments + " files.");
  const docs = files.filter((file) => file.type === "text").sort((a, b) => a.text.length - b.text.length);
  let remaining = maxTurnChars;
  const budgets = new Map();
  for (const [i, doc] of docs.entries()) {
    const limit = Math.min(maxFileChars, Math.floor(remaining / (docs.length - i)));
    budgets.set(doc, limit);
    remaining -= Math.min(doc.text.length, limit);
  }
  let bytes = 0;
  return files.map((file) => {
    const { type, name, size } = file;
    if (type === "image") {
      bytes += file.data.length / 4 * 3 - (file.data.endsWith("==") ? 2 : file.data.endsWith("=") ? 1 : 0);
      if (bytes > maxImageBytes) throw new Error("Images exceed 16 MB combined. Send them in separate messages.");
      return { type, name, size, data: file.data, mimeType: file.mimeType };
    }
    const fit = /\.(csv|tsv|xlsx)$/i.test(name) ? fitTable : clipped;
    return { type, name, size, text: fit(file.text, budgets.get(file)) };
  });
}
