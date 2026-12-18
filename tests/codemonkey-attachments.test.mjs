import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { strToU8, zipSync } from "fflate";
import {
  compactSvg, compactTable, extractText, prepareAttachment, prepareTurn, scaledSize,
} from "../src/agent-attachments.js";
import {
  attachmentPrompt, decode, encode, maxAttachments, maxFileChars, maxTurnChars, validAttachments,
} from "../src/agent-wire.js";
import { createAgentClient } from "../src/agent-client.js";

const bytes = (text) => new TextEncoder().encode(text);
const documentFile = (name, text) => ({ name, type: "text", size: text.length, text });
const image = {
  type: "image", name: "shot.png", size: 68, mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aPy8AAAAASUVORK5CYII=",
};
const zip = (entries) => zipSync(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, strToU8(v)])));

test("code, Markdown and text retain indentation and collapse excessive blank lines", async () => {
  for (const name of ["readme.md", "data.json", "ci.yaml", "app.py", "main.rs", "Makefile", "test.txt"]) {
    const file = await prepareAttachment(new File(["  first\r\n\r\n\r\n\r\n    second"], name));
    assert.equal(file.text, "  first\n\n\n    second");
    assert.equal(file.name, name);
  }
  assert.equal(await extractText("windows.txt", Uint8Array.of(255, 254, 65, 0)), "A");
});

test("rejects empty documents, invalid raster files, binaries and corrupt Office archives", async () => {
  await assert.rejects(prepareAttachment(new File([], "empty.md")), /empty/);
  await assert.rejects(prepareAttachment(new File(["hello"], "bad.jpg")), /Invalid image/);
  await assert.rejects(extractText("test.bin", Uint8Array.of(1, 0, 1)), /binary/);
  await assert.rejects(extractText("bad.docx", bytes("broken zip")));
});

test("SVG cleanup retains drawing data, namespaces and labels", () => {
  const svg = '<?xml version="1.0"?><svg xmlns="svg" xmlns:inkscape="x"> <!--hello-->\n' +
    '<metadata><title>hidden</title></metadata><sodipodi:namedview id="x"/>' +
    '<path inkscape:label="path" d="M1  2L3 4"/>   <text>Hello world</text></svg>';
  assert.equal(compactSvg(svg), '<svg xmlns="svg"><path d="M1 2L3 4"/><text>Hello world</text></svg>');
});

test("small tables stay intact, even at 80 rows", () => {
  const rows = Array.from({ length: 80 }, (_, i) => i + "\tx").join("\n");
  assert.equal(compactTable(rows, "\t"), rows);
  assert.match(compactTable(rows + "\n80\ty", "\t"), /81 rows including header, 2 columns/);
});

test("CSV counts quoted records, keeps the header, 60 leading data rows and 10 trailing rows", () => {
  const rows = Array.from({ length: 100 }, (_, i) => (i + 1) + ',"a, ""quoted""\nfield"');
  const text = compactTable(["id,label", ...rows, ""].join("\r\n"));
  assert.equal(text, ["[101 rows including header, 2 columns]", "id,label", ...rows.slice(0, 60),
    "[30 rows omitted]", ...rows.slice(-10)].join("\n"));
});

test("wide tables use the character threshold and preserve the last row under the text cap", async () => {
  assert.match(compactTable("x\n" + "a".repeat(16000)), /2 rows including header, 1 column/);
  const rows = Array.from({ length: 105 }, (_, i) => i + "\t" + "x".repeat(900));
  const result = await extractText("test.tsv", bytes(["id\tname", ...rows].join("\n")));
  assert.ok(result.length <= maxFileChars);
  assert.match(result, /35 rows omitted/);
  assert.match(result, /\n104\tx/);
  assert.match(result, /truncated/);
});

test("DOCX extracts styled runs, XML entities, tabs and paragraph boundaries", async () => {
  const data = zip({
    "word/document.xml": '<w:p><w:r><w:t>co</w:t></w:r><w:r><w:t>de &amp; &#x31;</w:t><w:tab/>' +
      '<w:t>2</w:t></w:r></w:p><w:p><w:t>next</w:t></w:p>',
    "word/media/image1.png": "ignore",
  });
  assert.equal(await extractText("a.DOCX", data), "code & 1\t2\nnext");
});

test("PPTX reads slides in numeric order and excludes layout text", async () => {
  const data = zip({
    "ppt/slides/slide10.xml": "<a:p><a:t>last</a:t></a:p>",
    "ppt/slides/slide2.xml": "<a:p><a:t>first</a:t><a:br/><a:t>second</a:t></a:p>",
    "ppt/slideLayouts/slideLayout1.xml": "<a:t>ignore</a:t>",
  });
  assert.equal(await extractText("d.pptx", data), "[Slide 1]\nfirst\nsecond\n\n[Slide 2]\nlast");
});

test("XLSX handles rich shared strings, sparse cells, inline strings and multiple worksheets", async () => {
  const header = '<row><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Price</t></is></c></row>';
  const items = Array.from({ length: 100 }, (_, i) =>
    '<row><c t="b"><v>1</v></c><c/><c><v>' + i + '</v></c></row>').join("");
  const result = await extractText("sheet.xlsx", zip({
    "xl/sharedStrings.xml": "<sst><si><r><t>In</t></r><r><t> stock</t></r></si></sst>",
    "xl/workbook.xml": '<sheets><sheet name="Items"/><sheet name="Summary"/></sheets>',
    "xl/worksheets/sheet1.xml": header + items,
    "xl/worksheets/sheet2.xml": "<row><c><v>42</v></c></row>",
  }));
  assert.match(result, /^\[Items\]\n\[101 rows including header, 3 columns\]\nIn stock\t\tPrice/);
  assert.match(result, /TRUE\t\t59\n\[30 rows omitted\]\nTRUE\t\t90/);
  assert.match(result, /TRUE\t\t99\n\n\[Summary\]\n42$/);
});

function pdfFile(operators) {
  const stream = deflateSync(operators).toString("latin1");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " + stream.length + " /Filter /FlateDecode >>\nstream\n" + stream + "\nendstream",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  for (const [i, body] of objects.entries()) {
    offsets.push(String(pdf.length).padStart(10, "0") + " 00000 n \n");
    pdf += (i + 1) + " 0 obj\n" + body + "\nendobj\n";
  }
  const position = pdf.length;
  pdf += "xref\n0 6\n0000000000 65535 f \n" + offsets.join("") +
    "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + position + "\n%%EOF\n";
  return new Uint8Array(Buffer.from(pdf, "latin1"));
}

test("PDF reads compressed text operators and explains empty scans", async () => {
  const result = await extractText("a.pdf", pdfFile("BT /F1 14 Tf 10 250 Td [(Ve) 0 (kt)] TJ ET"));
  assert.equal(result, "Vekt");
  await assert.rejects(extractText("scan.pdf", pdfFile("q Q")), /screenshot/);
});

test("long files share the turn limit without starving later files", async () => {
  const text = await extractText("data.txt", bytes("A".repeat(50000)));
  assert.equal(text.length, 24000);
  assert.match(text, /truncated/);
  const files = prepareTurn(["a", "b", "c"].map((name) => documentFile(name, text))
    .concat(documentFile("short", "end")));
  assert.equal(files[3].text, "end");
  assert.ok(files.every((f) => f.text.length <= maxFileChars));
  assert.ok(files.reduce((sum, f) => sum + f.text.length, 0) <= maxTurnChars);
  for (const file of files.slice(0, 3)) assert.match(file.text, /truncated/);
});

test("scaling respects the 1600 edge, keeps proportions and never enlarges", () => {
  assert.deepEqual(scaledSize(1600, 701), [1600, 701]);
  assert.deepEqual(scaledSize(200, 300), [200, 300]);
  assert.deepEqual(scaledSize(3200, 1800), [1600, 900]);
  assert.deepEqual(scaledSize(1400, 2800), [800, 1600]);
  assert.deepEqual(scaledSize(1, 8000), [1, 1600]);
});

test("the protocol accepts old prompts and rejects malformed or oversized attachments", () => {
  const prompt = { type: "prompt", text: "hi" };
  assert.deepEqual(decode(encode(prompt)), prompt);
  for (const files of [null, {}, [null], [{ ...image, name: "../a" }], [{ ...image, mimeType: "text/html" }],
    [{ ...image, data: "not base64" }], [documentFile("a", "x".repeat(24001))],
    Array(3).fill(documentFile("file", "x".repeat(20000))), Array(maxAttachments + 1).fill(image)]) {
    assert.equal(decode(encode({ ...prompt, attachments: files })), null);
  }
  assert.equal(validAttachments([image]), true);
});

test("Pi receives image blocks, never base64 in instruction text", () => {
  const { images, instruction } = attachmentPrompt("Inspect", [documentFile("a.txt", "context"), image], true);
  assert.deepEqual(images, [{ type: "image", data: image.data, mimeType: "image/png" }]);
  assert.match(instruction, /context/);
  assert.ok(!instruction.includes(image.data));
  assert.equal(attachmentPrompt("", [image], true).images.length, 1);
});

test("text-only models get text plus a notice, or an actionable error for image-only sends", () => {
  const result = attachmentPrompt("Compare", [image, documentFile("a", "keep")], false);
  assert.deepEqual(result.images, []);
  assert.equal(result.skipped, 1);
  assert.match(result.instruction, /keep/);
  assert.throws(() => attachmentPrompt("", [image], false), /image-capable/);
});

test("client passes attachment data once and keeps only compact display metadata", async (t) => {
  const commands = [];
  const client = createAgentClient({
    listen: async () => () => {},
    invoke: async (method, args) => { if (method === "agent_send") commands.push(args.message); },
  });
  t.after(() => client.stop());
  await client.prompt("", [{ ...image, thumbnail: "preview" }, documentFile("a.py", "print(2)")]);
  const sent = decode(encode(commands[0]));
  assert.deepEqual(sent.attachments[0], image);
  assert.equal(sent.attachments[1].text, "print(2)");
  assert.equal(client.messages[0].attachments[0].thumbnail, "preview");
  assert.ok(!JSON.stringify(client.messages).includes(image.data));
  assert.ok(!JSON.stringify(client.messages).includes("print(2)"));
  client.receive(encode({ type: "notice", turnId: sent.turnId, text: "Images skipped" }));
  assert.equal(client.messages.at(-1).role, "note");
  client.receive(encode({ type: "turn_end", turnId: sent.turnId }));
  await client.prompt("plain");
  assert.ok(!("attachments" in commands[1]));
});

test("reordered slides follow presentation relationships", async () => {
  const data = zip({
    "ppt/presentation.xml": '<p:sldIdLst><p:sldId r:id="r2"/><p:sldId r:id="r1"/></p:sldIdLst>',
    "ppt/_rels/presentation.xml.rels": '<Relationship Id="r1" Target="slides/slide1.xml"/>' +
      '<Relationship Id="r2" Target="/ppt/slides/slide2.xml"/>',
    "ppt/slides/slide1.xml": "<a:t>older</a:t>",
    "ppt/slides/slide2.xml": "<a:t>newer</a:t>",
  });
  assert.equal(await extractText("slides.pptx", data), "[Slide 1]\nnewer\n\n[Slide 2]\nolder");
});

test("multi-image prompts can cross the old 8 MiB line limit, with a bounded total", () => {
  const file = { ...image, data: image.data.slice(0, 12) + "A".repeat(3 * 1024 * 1024) };
  const message = { type: "prompt", text: "read", attachments: prepareTurn([file, file, file]) };
  assert.equal(decode(encode(message)).attachments.length, 3);
  assert.throws(() => prepareTurn(Array(8).fill(file)), /16 MB/);
  assert.throws(() => prepareTurn(Array(maxAttachments + 1).fill(image)), /Attach up to/);
});
