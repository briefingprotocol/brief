// The spec's Text (spec/format.md, Text): length, white space, trimming and line breaks,
// each defined once here because JavaScript's own idea of each differs from the spec's (`trim()`
// keeps U+0085). The writer's checks (validate.ts) and the readers' (plaintext.ts) both use these.
// And how text from a record is printed, with its control characters escaped.

// The 26 scalars of white space, and nothing else: not U+200B, not U+180E.
const WHITE_SPACE = new Set([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009,
  0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
]);
// The 7 line breaks. Tab and the other white space are not among them.
const LINE_BREAK = /[\n\v\f\r\u0085\u2028\u2029]/;

/** The number of Unicode scalar values: an emoji is one, a family emoji seven, é decomposed two. */
export function scalarLength(text: string): number {
  let length = 0;
  for (const _ of text) length++;
  return length;
}

const isWhiteSpace = (scalar: string | undefined) => scalar !== undefined && WHITE_SPACE.has(scalar.codePointAt(0)!);

/** Whether neither the first scalar nor the last is white space. Every scalar of white space is one UTF-16 unit. */
export function isTrimmed(text: string): boolean {
  return !isWhiteSpace(text[0]) && !isWhiteSpace(text[text.length - 1]);
}

/** White space removed from both ends, by the spec's list. */
export function trim(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && isWhiteSpace(text[start])) start++;
  while (end > start && isWhiteSpace(text[end - 1])) end--;
  return text.slice(start, end);
}

/** Whether the text holds none of the spec's line breaks. */
export function isOneLine(text: string): boolean {
  return !LINE_BREAK.test(text);
}

/** Whether the text is well-formed Unicode: no half of a surrogate pair, which the phone can't read. */
export function isWellFormed(text: string): boolean {
  return !/\p{Surrogate}/u.test(text);
}

/** Lowercased one scalar at a time, with no rule that looks at its neighbours, so `ΟΣ` is `οσ` as on the phone. */
export function lowercaseEachScalar(text: string): string {
  let lowered = "";
  for (const scalar of text) lowered += scalar.toLowerCase();
  return lowered;
}

// The first `max` code points of `value`. Every cut the CLI makes goes through here: a cut by
// UTF-16 units can leave half of an emoji, which the phone refuses (see `text` in validate.ts).
export function truncate(value: string, max: number): string {
  return [...value].slice(0, max).join("");
}

const escaped = (char: string) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`;

/**
 * Text from a record as the CLI prints it for a person or an agent to read: every control character
 * but tab and line feed (U+0000 to U+001F, U+007F, U+0080 to U+009F) as `\u` and four lowercase hex
 * digits, so a title or a note can't move the cursor or send a terminal escape. Nothing else changes.
 * The CLI's own words hold none of them, so whole lines of output go through it.
 */
export function printable(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, escaped);
}

/**
 * A value as `--json` prints it: JSON escapes U+0000 to U+001F, and U+007F to U+009F, which JSON
 * leaves raw, are escaped too. They can only be inside a string, so a JSON reader gets each back.
 */
export function printableJson(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(/[\u007f-\u009f]/g, escaped);
}
