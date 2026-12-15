// Writes the image files beside it and cases.json, for what the app checks of a decrypted image
// (spec/clients.md, "Checking an image"):
//   node vectors/validation/images/make.mjs        (from the repo root)
// No dependencies: every file is written byte by byte here (a PNG's pixels compressed by Node's zlib), never
// by an image library, so it comes out the same on every run and each odd file is odd in exactly the way its
// case says.
// The iOS app's tests read cases.json and give every case its
// verdict through the app's real path.
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Into the directory given, or beside this script: node/test/crypto.test.ts writes them elsewhere to check that
// the committed files are what this writes.
const directory = process.argv[2] ?? fileURLToPath(new URL(".", import.meta.url));
const here = (name) => join(directory, name);

// MARK: bytes

const u16be = (n) => Buffer.from([(n >> 8) & 0xff, n & 0xff]);
const u16le = (n) => Buffer.from([n & 0xff, (n >> 8) & 0xff]);
const u32be = (n) => Buffer.from([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
const u32le = (n) => Buffer.from([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]);
const ascii = (s) => Buffer.from(s, "latin1");

/** Collects bits least significant first, as GIF's LZW and WebP's lossless stream read them. */
class LSBBits {
  bytes = [];
  current = 0;
  count = 0;
  put(value, width) {
    for (let i = 0; i < width; i++) {
      this.current |= ((value >> i) & 1) << this.count;
      if (++this.count === 8) this.flush();
    }
  }
  flush() {
    if (this.count === 0) return;
    this.bytes.push(this.current);
    this.current = 0;
    this.count = 0;
  }
  done() {
    this.flush();
    return Buffer.from(this.bytes);
  }
}

// MARK: PNG

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buffer) => {
  let c = 0xffffffff;
  for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => Buffer.concat([u32be(data.length), ascii(type), data, u32be(crc32(Buffer.concat([ascii(type), data])))]);

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** An 8-bit RGB PNG, each pixel `colour(x, y)` as [r, g, b]. */
function png(width, height, colour) {
  const rows = [];
  for (let y = 0; y < height; y++) {
    rows.push(0); // filter: none
    for (let x = 0; x < width; x++) rows.push(...colour(x, y));
  }
  const ihdr = Buffer.concat([u32be(width), u32be(height), Buffer.from([8, 2, 0, 0, 0])]);
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.from(rows), { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// MARK: JPEG

// The standard luminance DC table (ITU T.81, Annex K.3).
const DC_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const DC_CODES = (() => {
  const codes = [];
  let code = 0;
  let k = 0;
  for (let length = 1; length <= 16; length++) {
    for (let i = 0; i < DC_BITS[length - 1]; i++) codes[DC_VALUES[k++]] = { code: code++, length };
    code <<= 1;
  }
  return codes;
})();

/** Collects bits most significant first, as JPEG's entropy coding writes them, stuffing a zero after
 * every 0xff. */
class MSBBits {
  bytes = [];
  current = 0;
  count = 0;
  put(value, width) {
    for (let i = width - 1; i >= 0; i--) {
      this.current = (this.current << 1) | ((value >> i) & 1);
      if (++this.count === 8) this.emit();
    }
  }
  emit() {
    this.bytes.push(this.current);
    if (this.current === 0xff) this.bytes.push(0);
    this.current = 0;
    this.count = 0;
  }
  done() {
    while (this.count !== 0) this.put(1, 1);
    return Buffer.from(this.bytes);
  }
}

const segment = (marker, data) => Buffer.concat([Buffer.from([0xff, marker]), u16be(data.length + 2), data]);

/** A baseline grey JPEG, `width` × `height` (multiples of 8), each 8×8 block one level from `level(bx,
 * by)`, so every block is its DC coefficient alone. `extra` segments go after the start of image. */
function jpeg(width, height, level, extra = []) {
  const dqt = Buffer.concat([Buffer.from([0x00]), Buffer.alloc(64, 1)]);
  const sof = Buffer.concat([Buffer.from([8]), u16be(height), u16be(width), Buffer.from([1, 1, 0x11, 0])]);
  const dhtDC = Buffer.concat([Buffer.from([0x00]), Buffer.from(DC_BITS), Buffer.from(DC_VALUES)]);
  // An AC table of one code, end of block, as no block has an AC coefficient.
  const dhtAC = Buffer.concat([Buffer.from([0x10, 1]), Buffer.alloc(15), Buffer.from([0x00])]);
  const sos = Buffer.from([1, 1, 0x00, 0, 63, 0]);
  const bits = new MSBBits();
  let previous = 0;
  for (let by = 0; by < height / 8; by++) {
    for (let bx = 0; bx < width / 8; bx++) {
      const dc = 8 * (level(bx, by) - 128);
      const diff = dc - previous;
      previous = dc;
      const size = diff === 0 ? 0 : Math.floor(Math.log2(Math.abs(diff))) + 1;
      bits.put(DC_CODES[size].code, DC_CODES[size].length);
      if (size > 0) bits.put(diff > 0 ? diff : diff + (1 << size) - 1, size);
      bits.put(0, 1); // end of block
    }
  }
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...extra,
    segment(0xdb, dqt),
    segment(0xc0, sof),
    segment(0xc4, dhtDC),
    segment(0xc4, dhtAC),
    segment(0xda, sos),
    bits.done(),
    Buffer.from([0xff, 0xd9]),
  ]);
}

/** A JPEG whose multi-picture index (CIPA DC-007) lists itself and `second`, appended after it, with the
 * second's type undefined (0x000000), as a photo with a gain map may. */
function multiPicture(first, second) {
  // The APP2 segment is the same length whatever the offsets in it, so build it once to learn that.
  const app2 = (firstSize, secondOffset) => {
    // A big-endian TIFF header, then the MP Index IFD: version, number of images, the MP entries.
    const entriesOffset = 8 + 2 + 3 * 12 + 4;
    const ifd = Buffer.concat([
      u16be(3),
      Buffer.concat([u16be(0xb000), u16be(7), u32be(4), ascii("0100")]),
      Buffer.concat([u16be(0xb001), u16be(4), u32be(1), u32be(2)]),
      Buffer.concat([u16be(0xb002), u16be(7), u32be(32), u32be(entriesOffset)]),
      u32be(0),
    ]);
    const entries = Buffer.concat([
      // The primary image: baseline MP primary, its offset 0 by definition.
      Buffer.concat([u32be(0x20030000), u32be(firstSize), u32be(0), u16be(0), u16be(0)]),
      Buffer.concat([u32be(0x00000000), u32be(second.length), u32be(secondOffset), u16be(0), u16be(0)]),
    ]);
    return segment(0xe2, Buffer.concat([ascii("MPF\0"), ascii("MM\0*"), u32be(8), ifd, entries]));
  };
  const probe = jpeg(...first, [app2(0, 0)]);
  // Offsets in the index count from the TIFF header, 8 bytes into the APP2 segment (after the marker, the
  // length and "MPF\0"), which itself starts after the start of image.
  const tiffHeader = 2 + 2 + 2 + 4;
  const primary = jpeg(...first, [app2(probe.length, probe.length - tiffHeader)]);
  return Buffer.concat([primary, second]);
}

/** An EXIF APP1 segment: IFD0 holding `orientation`, and, with a `preview` (a JPEG's bytes), IFD1 pointing at
 * it, as a camera writes the small preview it embeds. */
function exif({ orientation = 1, preview }) {
  const entry = (tag, type, value) => Buffer.concat([u16be(tag), u16be(type), u32be(1), value]);
  const short = (n) => Buffer.concat([u16be(n), Buffer.alloc(2)]);
  // Offsets count from the big-endian TIFF header, which IFD0 follows.
  const ifd1At = 8 + 2 + 12 + 4;
  const previewAt = ifd1At + 2 + 3 * 12 + 4;
  const ifd0 = Buffer.concat([u16be(1), entry(0x0112, 3, short(orientation)), u32be(preview ? ifd1At : 0)]);
  const ifd1 = preview
    ? Buffer.concat([
        u16be(3),
        entry(0x0103, 3, short(6)), // compression: JPEG
        entry(0x0201, 4, u32be(previewAt)),
        entry(0x0202, 4, u32be(preview.length)),
        u32be(0),
        preview,
      ])
    : Buffer.alloc(0);
  return segment(0xe1, Buffer.concat([ascii("Exif\0\0"), ascii("MM\0*"), u32be(8), ifd0, ifd1]));
}

// MARK: GIF

/** A GIF of one frame, `frame` = { left, top, width, height }, on a `canvasWidth` × `canvasHeight`
 * logical screen, each pixel colour 0 or 1 from `index(x, y)`. `comment` bytes, if any, go in a comment
 * extension before the frame, to make the file longer. */
function gif({ version = "89a", canvasWidth, canvasHeight, frame, index, comment = 0 }) {
  const parts = [
    ascii(`GIF${version}`),
    u16le(canvasWidth),
    u16le(canvasHeight),
    // A global colour table of two entries.
    Buffer.from([0x80, 0, 0]),
    Buffer.from([0x1f, 0x4e, 0x79, 0xf2, 0xe9, 0xd8]),
  ];
  for (let left = comment; left > 0; ) {
    const length = Math.min(255, left);
    if (left === comment) parts.push(Buffer.from([0x21, 0xfe]));
    parts.push(Buffer.from([length]), Buffer.alloc(length, 0x20));
    left -= length;
    if (left === 0) parts.push(Buffer.from([0]));
  }
  parts.push(Buffer.from([0x2c]), u16le(frame.left), u16le(frame.top), u16le(frame.width), u16le(frame.height), Buffer.from([0]));
  // LZW with a minimum code size of 2, and a clear code before every pixel so the table never grows and
  // every code stays 3 bits: plain to write, and a decoder reads it as any other.
  const bits = new LSBBits();
  for (let y = 0; y < frame.height; y++) {
    for (let x = 0; x < frame.width; x++) {
      bits.put(4, 3);
      bits.put(index(x, y), 3);
    }
  }
  bits.put(5, 3);
  const data = bits.done();
  parts.push(Buffer.from([2]));
  for (let i = 0; i < data.length; i += 255) {
    const block = data.subarray(i, i + 255);
    parts.push(Buffer.from([block.length]), block);
  }
  parts.push(Buffer.from([0, 0x3b]));
  return Buffer.concat(parts);
}

// MARK: WebP

/** A lossless WebP, `width` × `height`, of the one colour `argb`: every prefix code has one symbol, so
 * the pixels take no bits at all. */
function webp(width, height, [a, r, g, b]) {
  const bits = new LSBBits();
  bits.put(0x2f, 8);
  bits.put(width - 1, 14);
  bits.put(height - 1, 14);
  bits.put(0, 1); // alpha is not used
  bits.put(0, 3); // version
  bits.put(0, 1); // no transform
  bits.put(0, 1); // no colour cache
  bits.put(0, 1); // no meta prefix codes
  // Green, red, blue, alpha, distance: each a simple code of one 8-bit symbol.
  for (const symbol of [g, r, b, a, 0]) {
    bits.put(1, 1); // simple
    bits.put(0, 1); // one symbol
    bits.put(1, 1); // of 8 bits
    bits.put(symbol, 8);
  }
  const vp8l = bits.done();
  const body = Buffer.concat([ascii("VP8L"), u32le(vp8l.length), vp8l, vp8l.length % 2 ? Buffer.from([0]) : Buffer.alloc(0)]);
  return Buffer.concat([ascii("RIFF"), u32le(4 + body.length), ascii("WEBP"), body]);
}

// MARK: the files

const checker = (x, y) => ((x >> 2) + (y >> 2)) % 2;
const twoGreys = (bx) => (bx ? 200 : 60);

/** `bytes` with `at` overwritten by `with`. */
const patched = (bytes, at, ...values) => {
  const copy = Buffer.from(bytes);
  Buffer.from(values).copy(copy, at);
  return copy;
};

const honestPNG = png(12, 8, (x, y) => (checker(x, y) ? [0x1f, 0x4e, 0x79] : [0xf2, 0xe9, 0xd8]));
const honestJPEG = jpeg(16, 8, twoGreys);
const honestGIF = gif({ canvasWidth: 12, canvasHeight: 8, frame: { left: 0, top: 0, width: 12, height: 8 }, index: checker });
const honestWebP = webp(12, 8, [255, 0x1f, 0x4e, 0x79]);
// A 1×1 frame at the canvas's corner: Apple's reader then reports the frame as the first image and the
// canvas apart. Unpadded, the file is too short for the reader to report the first image's size, though it
// still reports the canvas (README).
const onCanvas = (canvasWidth, canvasHeight, comment) =>
  gif({ canvasWidth, canvasHeight, frame: { left: 0, top: 0, width: 1, height: 1 }, index: () => 0, comment });

const files = {
  "honest.png": honestPNG,
  "honest.jpeg": honestJPEG,
  "honest.webp": honestWebP,
  "honest.gif": honestGIF,
  "honest-87a.gif": gif({ version: "87a", canvasWidth: 12, canvasHeight: 8, frame: { left: 0, top: 0, width: 12, height: 8 }, index: checker }),
  "multi-picture.jpeg": multiPicture([16, 8, twoGreys], jpeg(8, 8, () => 128)),
  "small-first-frame.gif": gif({ canvasWidth: 64, canvasHeight: 48, frame: { left: 0, top: 0, width: 12, height: 8 }, index: checker }),
  "canvas-at-the-limit.gif": onCanvas(10_000, 5_000, 27_000),
  // Dark, with a light preview: the reader draws the preview in the image's place when it may (README).
  "with-preview.jpeg": jpeg(1280, 640, () => 30, [exif({ preview: jpeg(16, 8, () => 230) })]),
  // Stored 16 × 8, dark on the left; shown a quarter turn clockwise, 8 × 16, dark on top.
  "orientation-6.jpeg": jpeg(16, 8, twoGreys, [exif({ orientation: 6 })]),
  "wide.png": png(4000, 4, (x) => (x % 200 < 100 ? [0x1f, 0x4e, 0x79] : [0xf2, 0xe9, 0xd8])),
  "png-signature-broken.png": patched(honestPNG, 7, 0x00),
  "jpeg-signature-broken.jpeg": patched(honestJPEG, 2, 0xfe),
  "gif-signature-broken.gif": patched(honestGIF, 4, 0x38),
  "webp-riff-broken.webp": patched(honestWebP, 3, 0x58),
  "webp-webp-broken.webp": patched(honestWebP, 11, 0x51),
  "webp-shorter-than-12.webp": honestWebP.subarray(0, 11),
  // RIFF and WEBP where WebP's signature has them, and between them "ftyp": to Apple's reader, an
  // ISO media file whose compatible brands are HEIF's.
  "webp-read-as-heic.webp": Buffer.concat([ascii("RIFFftypWEBP"), u32be(0), ascii("mif1heic"), Buffer.alloc(64)]),
  "png-header-unreadable.png": Buffer.concat([PNG_SIGNATURE, Buffer.alloc(64, 7)]),
  // A JPEG's frame header says 10,000 × 5,001, and the reader believes it in this file of 152 bytes.
  "jpeg-too-many-pixels.jpeg": (() => {
    const file = jpeg(8, 8, () => 128);
    const sof = file.indexOf(Buffer.from([0xff, 0xc0]));
    return patched(file, sof + 5, ...u16be(5_001), ...u16be(10_000));
  })(),
  "canvas-over-the-limit.gif": onCanvas(7_072, 7_071, 27_000),
  "canvas-too-large-for-its-length.gif": onCanvas(7_072, 7_071, 0),
};

const honest = { width: 12, height: 8 };
/** Each case: a file, what the content declares of it, and the verdict. `firstImage` is the size the
 * reader reports for an accepted file's first image, which is drawn no larger than the app asks, turned
 * a quarter when `orientation` is 5 to 8; `refusedAt` is the first step of "The image record" a refused
 * one fails: size (1), signature (2), type (3.1), first-image (3.2) or canvas (3.3). Several would fail a
 * later step too (README). */
const cases = [
  { name: "png-honest", file: "honest.png", type: "image/png", ...honest, valid: true, firstImage: [12, 8] },
  { name: "jpeg-honest", file: "honest.jpeg", type: "image/jpeg", width: 16, height: 8, valid: true, firstImage: [16, 8] },
  { name: "webp-honest", file: "honest.webp", type: "image/webp", ...honest, valid: true, firstImage: [12, 8] },
  { name: "gif-honest", file: "honest.gif", type: "image/gif", ...honest, valid: true, firstImage: [12, 8] },
  { name: "gif-87a-honest", file: "honest-87a.gif", type: "image/gif", ...honest, valid: true, firstImage: [12, 8] },
  {
    name: "jpeg-multi-picture-second-image-undefined",
    file: "multi-picture.jpeg",
    type: "image/jpeg",
    width: 16,
    height: 8,
    valid: true,
    firstImage: [16, 8],
    note: "public.jpeg asked first; public.heic once the whole file's properties have been read",
  },
  { name: "gif-first-frame-smaller-than-canvas", file: "small-first-frame.gif", type: "image/gif", width: 64, height: 48, valid: true, firstImage: [12, 8] },
  { name: "gif-canvas-at-the-limit", file: "canvas-at-the-limit.gif", type: "image/gif", width: 1, height: 1, valid: true, firstImage: [1, 1] },
  {
    name: "jpeg-with-a-preview-of-another-picture",
    file: "with-preview.jpeg",
    type: "image/jpeg",
    width: 1280,
    height: 640,
    valid: true,
    firstImage: [1280, 640],
    note: "a dark image carrying a light 16 x 8 EXIF preview: the image is drawn, never the preview",
  },
  {
    name: "jpeg-orientation-6",
    file: "orientation-6.jpeg",
    type: "image/jpeg",
    width: 8,
    height: 16,
    valid: true,
    firstImage: [16, 8],
    orientation: 6,
    note: "stored 16 x 8 and declared 8 x 16, as the CLI declares it; drawn 8 x 16",
  },
  { name: "png-wider-than-drawn", file: "wide.png", type: "image/png", width: 4000, height: 4, valid: true, firstImage: [4000, 4] },
  { name: "png-declared-dimensions-differ", file: "honest.png", type: "image/png", width: 1170, height: 2532, valid: true, firstImage: [12, 8] },
  { name: "bytes-one-more-than-the-file", file: "honest.png", type: "image/png", ...honest, bytes: honestPNG.length + 1, valid: false, refusedAt: "size" },
  { name: "bytes-one-less-than-the-file", file: "honest.png", type: "image/png", ...honest, bytes: honestPNG.length - 1, valid: false, refusedAt: "size" },
  { name: "png-signature-broken", file: "png-signature-broken.png", type: "image/png", ...honest, valid: false, refusedAt: "signature" },
  { name: "jpeg-signature-broken", file: "jpeg-signature-broken.jpeg", type: "image/jpeg", ...honest, valid: false, refusedAt: "signature" },
  { name: "gif-signature-broken", file: "gif-signature-broken.gif", type: "image/gif", ...honest, valid: false, refusedAt: "signature" },
  { name: "webp-riff-broken", file: "webp-riff-broken.webp", type: "image/webp", ...honest, valid: false, refusedAt: "signature" },
  { name: "webp-webp-broken", file: "webp-webp-broken.webp", type: "image/webp", ...honest, valid: false, refusedAt: "signature" },
  { name: "webp-shorter-than-12-bytes", file: "webp-shorter-than-12.webp", type: "image/webp", ...honest, valid: false, refusedAt: "signature" },
  { name: "gif-declared-as-png", file: "honest.gif", type: "image/png", ...honest, valid: false, refusedAt: "signature" },
  { name: "png-declared-as-jpeg", file: "honest.png", type: "image/jpeg", ...honest, valid: false, refusedAt: "signature" },
  { name: "webp-signature-read-as-heic", file: "webp-read-as-heic.webp", type: "image/webp", ...honest, valid: false, refusedAt: "type" },
  { name: "png-header-unreadable", file: "png-header-unreadable.png", type: "image/png", ...honest, valid: false, refusedAt: "first-image" },
  { name: "jpeg-too-many-pixels", file: "jpeg-too-many-pixels.jpeg", type: "image/jpeg", width: 1, height: 1, valid: false, refusedAt: "first-image" },
  { name: "gif-canvas-over-the-limit", file: "canvas-over-the-limit.gif", type: "image/gif", width: 1, height: 1, valid: false, refusedAt: "canvas" },
  {
    name: "gif-canvas-too-large-for-its-length",
    file: "canvas-too-large-for-its-length.gif",
    type: "image/gif",
    width: 1,
    height: 1,
    valid: false,
    refusedAt: "first-image",
    note: "the reader reports no size for the first image, though it reports the canvas, so it never reaches the canvas check",
  },
];

for (const [name, bytes] of Object.entries(files)) writeFileSync(here(name), bytes);
const listed = cases.map(({ name, file, type, width, height, bytes, ...rest }) => ({
  name,
  file,
  type,
  width,
  height,
  bytes: bytes ?? files[file].length,
  ...rest,
}));
writeFileSync(here("cases.json"), JSON.stringify({ cases: listed }, null, 2) + "\n");
