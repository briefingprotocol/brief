// The spec's strict JSON rules (spec/format.md, Plaintexts, Strict JSON), checked on a
// plaintext's bytes before anything a JSON parser made of them is used: JSON parsers differ on each
// of them (duplicate keys, lone surrogate escapes, numbers past 2^53, encodings), so the bytes are
// scanned here first, and JSON.parse only builds the value once they have passed. Every rule is
// checked on every part of the plaintext, fields nobody reads included.
//
// The scan recurses once per array or object, and refuses one deeper than 32 before it recurses, so
// its stack is bounded whatever the input; it keeps only the keys of the objects it is inside.

export class StrictJsonError extends Error {}

const MAX_DEPTH = 32;
// 2^53 - 1, as text: a number is compared by its digits, never worked out first.
const MAX_NUMBER = "9007199254740991";
const BYTE_ORDER_MARK = [0xef, 0xbb, 0xbf];

/** The object a plaintext holds when it keeps every strict JSON rule. Throws StrictJsonError otherwise. */
export function parseStrictJson(bytes: Uint8Array): Record<string, unknown> {
  if (BYTE_ORDER_MARK.every((byte, i) => bytes[i] === byte)) throw new StrictJsonError("a byte order mark");
  let text: string;
  try {
    // Strict: overlong forms, encoded surrogates, anything past U+10FFFF and broken sequences are errors.
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new StrictJsonError("not UTF-8");
  }
  new Scanner(text).document();
  return JSON.parse(text) as Record<string, unknown>;
}

class Scanner {
  private at = 0;
  private readonly text: string;

  constructor(text: string) {
    this.text = text;
  }

  // Rule 2's last sentence: the value is an object, never an array, a string, a number or a literal.
  document(): void {
    this.space();
    if (this.text[this.at] !== "{") this.fail("a value that is not an object");
    this.object(1);
    this.space();
    if (this.at !== this.text.length) this.fail("something after the value");
  }

  private fail(why: string): never {
    throw new StrictJsonError(`${why} at ${this.at}`);
  }

  // RFC 8259's white space: space, tab, line feed and carriage return, nothing else.
  private space(): void {
    for (;;) {
      const char = this.text[this.at];
      if (char !== " " && char !== "\t" && char !== "\n" && char !== "\r") return;
      this.at++;
    }
  }

  // `depth` is that of the array or object the value is in: the plaintext's own object is at 1.
  private value(depth: number): void {
    const char = this.text[this.at];
    if (char === "{") this.object(depth + 1);
    else if (char === "[") this.array(depth + 1);
    else if (char === '"') this.string();
    else if (char !== undefined && char >= "0" && char <= "9") this.number();
    else if (this.text.startsWith("true", this.at)) this.at += 4;
    else if (this.text.startsWith("false", this.at)) this.at += 5;
    else if (this.text.startsWith("null", this.at)) this.at += 4;
    else this.fail("not a value"); // a minus sign included: no number has one
  }

  private object(depth: number): void {
    if (depth > MAX_DEPTH) this.fail("nested deeper than 32");
    this.at++;
    this.space();
    if (this.text[this.at] === "}") {
      this.at++;
      return;
    }
    // Keys once their escapes are decoded, compared as strings: scalar for scalar, nothing normalised.
    const keys = new Set<string>();
    for (;;) {
      if (this.text[this.at] !== '"') this.fail("a key that is not a string");
      const key = this.string();
      if (keys.has(key)) this.fail("a duplicate key");
      keys.add(key);
      this.space();
      if (this.text[this.at] !== ":") this.fail("no colon after a key");
      this.at++;
      this.space();
      this.value(depth);
      this.space();
      const next = this.text[this.at++];
      if (next === "}") return;
      if (next !== ",") this.fail("no comma between members");
      this.space();
    }
  }

  private array(depth: number): void {
    if (depth > MAX_DEPTH) this.fail("nested deeper than 32");
    this.at++;
    this.space();
    if (this.text[this.at] === "]") {
      this.at++;
      return;
    }
    for (;;) {
      this.value(depth);
      this.space();
      const next = this.text[this.at++];
      if (next === "]") return;
      if (next !== ",") this.fail("no comma between elements");
      this.space();
    }
  }

  // Digits only, with no leading zero, and no fraction, exponent or sign: then at most 2^53 - 1,
  // judged by the number of digits before their value, so a long one is never worked out.
  private number(): void {
    const start = this.at;
    if (this.text[this.at] === "0") this.at++;
    else while (this.text[this.at] >= "0" && this.text[this.at] <= "9") this.at++;
    const next = this.text[this.at];
    if (next === "." || next === "e" || next === "E" || (next >= "0" && next <= "9")) this.fail("a number that is not a whole number written as digits");
    const digits = this.at - start;
    if (digits > MAX_NUMBER.length || (digits === MAX_NUMBER.length && this.text.slice(start, this.at) > MAX_NUMBER)) {
      this.fail("a number above 2^53 - 1");
    }
  }

  // A string, decoded: escapes RFC 8259 defines only, no control character unescaped, and a
  // surrogate escape only as half of a pair written as two escapes, high then low.
  private string(): string {
    this.at++;
    let decoded = "";
    let from = this.at;
    for (;;) {
      const code = this.text.charCodeAt(this.at);
      if (Number.isNaN(code)) this.fail("a string that does not end");
      if (code < 0x20) this.fail("a control character in a string");
      if (code === 0x22) {
        decoded += this.text.slice(from, this.at++);
        return decoded;
      }
      if (code !== 0x5c) {
        this.at++;
        continue;
      }
      decoded += this.text.slice(from, this.at);
      const escape = this.text[this.at + 1];
      this.at += 2;
      const simple = SIMPLE_ESCAPES[escape];
      if (simple !== undefined) decoded += simple;
      else if (escape === "u") decoded += this.unicodeEscape();
      else this.fail("an escape RFC 8259 does not define");
      from = this.at;
    }
  }

  // After `\u`: four hex digits, and a whole surrogate pair when they are its high half.
  private unicodeEscape(): string {
    const unit = this.hex();
    if (unit >= 0xdc00 && unit <= 0xdfff) this.fail("a lone low surrogate");
    if (unit < 0xd800 || unit > 0xdbff) return String.fromCharCode(unit);
    if (this.text[this.at] !== "\\" || this.text[this.at + 1] !== "u") this.fail("a lone high surrogate");
    this.at += 2;
    const low = this.hex();
    if (low < 0xdc00 || low > 0xdfff) this.fail("a lone high surrogate");
    return String.fromCharCode(unit, low);
  }

  private hex(): number {
    const digits = this.text.slice(this.at, this.at + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(digits)) this.fail("an escape that is not four hex digits");
    this.at += 4;
    return parseInt(digits, 16);
  }
}

const SIMPLE_ESCAPES: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
