// `view(path)`: a cell shows image files to the investigator as MCP image blocks after its text,
// reads the size of PNG, JPEG, GIF and WebP from their headers, and refuses what the Claude API
// would reject (over 8000 px a side, over 3.75 MB, too many images) with a reason the model can act on.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readImage, makeView, VIEW_PER_CELL } from "../src/core/view.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-view-"));
const file = (name, bytes) => {
  const f = path.join(tmp, name);
  fs.writeFileSync(f, Buffer.from(bytes));
  return f;
};

// Headers only: `view` reads the size from them and sends the bytes as they are.
const png = (w, h) => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};
const gif = Buffer.concat([Buffer.from("GIF89a", "latin1"), Buffer.from([0x40, 0x01, 0xf0, 0x00, 0, 0, 0])]);
// SOI, an APP0 segment to skip, then SOF0 with height 480 and width 640.
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03, 0, 0, 0, 0]);
const webp = Buffer.alloc(32);
webp.write("RIFF", 0, "latin1");
webp.write("WEBPVP8X", 8, "latin1");
webp.writeUIntLE(1199, 24, 3);
webp.writeUIntLE(629, 27, 3);

const small = file("small.png", png(390, 844));
assert.deepEqual(pick(readImage(small)), { mimeType: "image/png", width: 390, height: 844 });
assert.deepEqual(pick(readImage(file("a.gif", gif))), { mimeType: "image/gif", width: 320, height: 240 });
assert.deepEqual(pick(readImage(file("a.jpg", jpeg))), { mimeType: "image/jpeg", width: 640, height: 480 });
assert.deepEqual(pick(readImage(file("a.webp", webp))), { mimeType: "image/webp", width: 1200, height: 630 });
assert.equal(readImage(small).data, fs.readFileSync(small).toString("base64"));
assert.throws(() => readImage(file("tall.png", png(1440, 9000))), /1440x9000 px; view takes images up to 8000 px a side/);
assert.throws(() => readImage(file("notes.txt", "hello, this is text")), /not a PNG, JPEG, GIF or WebP/);
assert.throws(() => readImage(path.join(tmp, "missing.png")), /no file at/);
const big = path.join(tmp, "big.png");
fs.writeFileSync(big, Buffer.concat([png(100, 100), Buffer.alloc(4_000_000)]));
assert.throws(() => readImage(big), /4\.0 MB; view takes images up to 3\.75 MB/);

const shown = [];
const counter = { n: 0 };
const view = makeView(shown, counter);
assert.match(view([small, small]), /^\[showing 2 images after this result: .*small\.png \(390x844\)/);
assert.throws(() => view(Array(VIEW_PER_CELL).fill(small)), /at most 6 images in one cell/);
assert.equal(shown.length, 2, "a refused view adds nothing");
assert.throws(() => makeView([], { n: 19 })([small, small]), /takes at most 20/);

// Through the investigator's REPL over MCP: the image block follows the text, and the next cell has none.
fs.mkdirSync(path.join(tmp, "config"));
fs.writeFileSync(
  path.join(tmp, "config", "config.json"),
  JSON.stringify({ version: 1, sources: ["claude-code"], backends: { default: "x", list: { x: { kind: "api", preset: "ollama", model: "none" } } }, domains: { sessions: {}, code: {} } }),
);
const env = { ...process.env, ASK_KIT_CONFIG: path.join(tmp, "config"), ASK_KIT_STATE: path.join(tmp, "state"), ASK_KIT_DOMAIN: "sessions", ASK_KIT_SESSION: "view-test", ASK_KIT_INNER: "1" };
const c = new Client({ name: "test", version: "0" });
await c.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, "src/server.mjs")], env, stderr: "inherit" }));
const r = await c.callTool({ name: "repl", arguments: { code: `view(${JSON.stringify(small)})` } });
assert.ok(!r.isError, JSON.stringify(r.content[0]));
assert.deepEqual(r.content.map((x) => x.type), ["text", "image"]);
assert.match(r.content[0].text, /showing 1 image/);
assert.equal(r.content[1].mimeType, "image/png");
assert.equal(r.content[1].data, fs.readFileSync(small).toString("base64"));
const next = await c.callTool({ name: "repl", arguments: { code: "1 + 1" } });
assert.deepEqual(next.content.map((x) => x.type), ["text"]);
const bad = await c.callTool({ name: "repl", arguments: { code: `view(${JSON.stringify(path.join(tmp, "missing.png"))})` } });
assert.ok(bad.isError);
assert.deepEqual(bad.content.map((x) => x.type), ["text"]);
const help = (await c.callTool({ name: "help", arguments: {} })).content[0].text;
assert.match(help, /view\(path\)/);
await c.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log("ok");

function pick({ mimeType, width, height }) {
  return { mimeType, width, height };
}
