// Entry point the app starts with Node. stdout carries protocol frames only,
// so a stray console.log from an extension cannot corrupt the stream.
"use strict";

const { createHost } = require("./host.cjs");
const { frame } = require("./protocol.cjs");

console.log = (...args) => process.stderr.write(args.join(" ") + "\n");
console.info = console.log;

const host = createHost({ write: (text) => process.stdout.write(text) });

// Frames can arrive split across reads, so unread bytes stay buffered.
let buffered = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  buffered = Buffer.concat([buffered, chunk]);
  try {
    let rest = host.receive(buffered);
    while (rest && rest.length) {
      const next = host.receive(rest);
      if (!next) break;
      rest = next;
    }
    buffered = rest || Buffer.alloc(0);
  } catch (error) {
    host.send(frame({ jsonrpc: "2.0", method: "host/error", params: { message: String(error?.message || error) } }));
    buffered = Buffer.alloc(0);
  }
});

process.stdin.on("end", () => process.exit(0));

// The page owns this process, so an extension's error is reported, not fatal.
process.on("uncaughtException", (error) => {
  process.stderr.write(`Extension host error: ${error?.stack || error}\n`);
});
