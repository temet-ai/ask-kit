// `view(path)` in a REPL cell: the investigator looks at an image file itself. The cell's result
// carries the image after its text, as an MCP image block, so a model that reads images (Claude
// through the claude CLI) sees the pixels; a backend that reads text only is told it was not shown.
// The limits are the Claude API's: an image over 8000 px a side or 5 MB fails the whole request,
// and a request with more than 20 images takes none over 2000 px.
import fs from "node:fs";
import path from "node:path";

export const VIEW_MAX_SIDE = 8000;
export const VIEW_MAX_BYTES = 3_750_000; // 5 MB once base64-encoded
export const VIEW_PER_CELL = 6;
export const VIEW_PER_SESSION = 20;

const TYPES = [
  { mime: "image/png", is: (b) => b.length > 24 && b.readUInt32BE(0) === 0x89504e47, size: (b) => [b.readUInt32BE(16), b.readUInt32BE(20)] },
  { mime: "image/gif", is: (b) => b.length > 10 && b.toString("latin1", 0, 4) === "GIF8", size: (b) => [b.readUInt16LE(6), b.readUInt16LE(8)] },
  { mime: "image/jpeg", is: (b) => b.length > 4 && b[0] === 0xff && b[1] === 0xd8, size: jpegSize },
  { mime: "image/webp", is: (b) => b.length > 30 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP", size: webpSize },
];

function jpegSize(b) {
  let i = 2;
  while (i + 9 < b.length && b[i] === 0xff) {
    const m = b[i + 1];
    // SOF0-SOF15 carry the frame size; C4 (DHT), C8 and CC (DAC) are not frames.
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

function webpSize(b) {
  const chunk = b.toString("latin1", 12, 16);
  if (chunk === "VP8X") return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
  if (chunk === "VP8L") {
    const v = b.readUInt32LE(21);
    return [(v & 0x3fff) + 1, ((v >> 14) & 0x3fff) + 1];
  }
  if (chunk === "VP8 ") return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  return null;
}

/** Reads one image file for `view`: { path, mimeType, data (base64), width, height, bytes }, or throws why not. `limits: false`: of any size. */
export function readImage(file, { limits = true } = {}) {
  if (typeof file !== "string" || !file.trim()) throw new Error('view takes a file path or a list of them: view("shots/home-390.png")');
  const full = path.resolve(file.startsWith("~/") ? path.join(process.env.HOME ?? "", file.slice(2)) : file);
  let stat;
  try {
    stat = fs.statSync(full);
  } catch {
    throw new Error(`view: no file at ${full}`);
  }
  if (!stat.isFile()) throw new Error(`view: ${full} is not a file`);
  if (limits && stat.size > VIEW_MAX_BYTES) throw new Error(`view: ${full} is ${(stat.size / 1e6).toFixed(1)} MB; view takes images up to ${VIEW_MAX_BYTES / 1e6} MB. Take a smaller shot (one screen, a lower width, JPEG) or crop it.`);
  const buf = fs.readFileSync(full);
  const type = TYPES.find((t) => t.is(buf));
  if (!type) throw new Error(`view: ${full} is not a PNG, JPEG, GIF or WebP image`);
  const [width, height] = type.size(buf) ?? [0, 0];
  if (limits && (width > VIEW_MAX_SIDE || height > VIEW_MAX_SIDE)) throw new Error(`view: ${full} is ${width}x${height} px; view takes images up to ${VIEW_MAX_SIDE} px a side. Take the shot without fullPage, or crop it.`);
  return { path: full, mimeType: type.mime, data: buf.toString("base64"), width, height, bytes: stat.size };
}

/** What the investigator is told when its backend does not pass on the `n` images a cell viewed. */
export const notShown = (n) => `[${n} image${n === 1 ? "" : "s"} not shown: this backend reads text only. Use the kit's own way to have an image looked at, if it has one; if not, say that how it looks needs a model that can see images.]`;

const named = (imgs) => imgs.map((i) => `${i.path} (${i.width}x${i.height})`).join(", ");

/**
 * The REPL's `view`: reads each image into `shown` and returns a line naming them. `shows: false`: the
 * backend drops images, so the line says they were not shown, and no limit applies.
 */
export function makeView(shown, counter, { shows = true } = {}) {
  return function view(files) {
    const list = (Array.isArray(files) ? files : [files]).flat();
    if (!list.length) throw new Error('view takes a file path or a list of them: view("shots/home-390.png")');
    if (!shows) {
      const imgs = list.map((f) => readImage(f, { limits: false }));
      shown.push(...imgs);
      return `[not shown: ${named(imgs)}]`;
    }
    if (shown.length + list.length > VIEW_PER_CELL) throw new Error(`view shows at most ${VIEW_PER_CELL} images in one cell; view the rest in the next cell`);
    if (counter.n + list.length > VIEW_PER_SESSION) throw new Error(`view has shown ${counter.n} images in this investigation and takes at most ${VIEW_PER_SESSION}: answer from the ones you have seen`);
    const imgs = list.map((f) => readImage(f));
    shown.push(...imgs);
    counter.n += imgs.length;
    return `[showing ${imgs.length} image${imgs.length === 1 ? "" : "s"} after this result: ${named(imgs)}]`;
  };
}
