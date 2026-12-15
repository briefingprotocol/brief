// Writes ../vectors/validation/cases.json, the cases for what a reader checks of a decrypted plaintext
// (spec/format.md, "Plaintexts"):
//   npm run cases:validation        (in node/)
// Every value comes out the same on every run. test/crypto.test.ts checks the committed file against this script.
//
// Each case is a content, response, outcome or cancellation plaintext as exact bytes, with the verdict every
// reader gives and the rule it shows. An invalid case breaks that one rule and no other, so a reader that skips
// the rule accepts it, except a case named regression-…, kept for its input though another rule would refuse it
// too (its rule says which, after "; also"). Most cases are a valid plaintext with one change; the ones a JSON
// serialiser can't write (a duplicate key, a trailing comma, a lone surrogate escape, a number form, bytes that
// are not UTF-8) are written as source text or bytes. Nothing here is a validator: the CLI's and the app's are
// tested against it.
//
// Every character that is invisible, or looks like another, is written as an escape (\u{…}), never as itself,
// so that an editor or a tool that normalises the source can't change a case without a visible diff.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const OUT = fileURLToPath(new URL("../../vectors/validation/cases.json", import.meta.url));

type CaseType = "content" | "response" | "outcome" | "cancellation";
export interface ValidationCase {
  name: string;
  type: CaseType;
  plaintext: string;
  brief?: string;
  valid: boolean;
  rule: string;
}

/** The content case every response case answers. */
const BRIEF = "content-valid";
const MAX_NUMBER = "9007199254740991";

// The rules, worded as the spec words them, so a case's `rule` can be found there.
const R = {
  utf8: "strict UTF-8",
  bom: "no byte order mark",
  grammar: "one JSON value by RFC 8259's grammar",
  object: "the plaintext is an object",
  duplicateKey: "no duplicate keys",
  loneSurrogate: "no lone surrogates",
  nesting: "nesting at most 32",
  numberForm: "numbers are digits only",
  numberLimit: "numbers at most 9007199254740991",
  pointIds: "point ids are p1, p2, … by position",
  optionIds: "option ids are o1, o2, … by position",
  labels: "labels on a point differ scalar for scalar",
  oneRecommended: "at most one recommended option on a one point",
  manyNeedsOptions: "a many point has at least one option",
  pixels: "width × height at most 50,000,000",
  imageId: "image `id` is up_ and 12 of a to z and 0 to 9, and nothing else",
  imageIdOnce: "no two images have the same `id`",
  sha256: "image `sha256` is 64 of 0 to 9 and a to f, and nothing else",
  imageType: "image `type` is one of the four",
  answersEveryPoint: "one answer for each point",
  answerId: "an answer's `id` is its point's, in the brief's order",
  optionOnOne: "`option` is present on a one point",
  noOptionsOnOne: "no `options` on a one point",
  optionsOnMany: "`options` is present on a many point",
  noOptionOnMany: "no `option` on a many point",
  knownOption: "`option` is one of the point's options",
  knownOptions: "each of `options` is one of the point's options",
  optionsOnce: "no option twice in `options`",
  optionsInOrder: "`options` in the point's order",
  noteNeeded: "a needed note is not empty",
  leftToOverallNote: "a point left to the overall note needs an overall note that is not empty",
  reserved: "a name reserved for a later entry of the changelog is ignored like any unknown field",
  xPrefix: "a key starting x- is ignored like any unknown field",
  newerResponse: "a response to a brief of a newer spec version is never accepted",
  required: (field: string) => `\`${field}\` is required`,
  type: (field: string, what: string) => `\`${field}\` is ${what}`,
  length: (field: string, range: string) => `\`${field}\` is ${range} scalars`,
  count: (field: string, range: string) => `\`${field}\` has ${range} items`,
  atLeastOne: (field: string) => `\`${field}\` is at least 1`,
  trimmed: (field: string) => `\`${field}\` is trimmed`,
  oneLine: (field: string) => `\`${field}\` is one line`,
  isObject: (field: string) => `each of \`${field}\` is an object`,
};

const P = "points[]";
const O = "points[].options[]";
const I = "points[].images[]";

// The 26 scalars of white space and the 7 line breaks (spec/format.md, Text).
const WHITE_SPACE = [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680, ...range(0x2000, 0x200a), 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff];
const LINE_BREAKS = [0x0a, 0x0b, 0x0c, 0x0d, 0x85, 0x2028, 0x2029];
const FAMILY = "\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}\u{200d}\u{1f466}"; // seven scalars, one character on screen
const COMPOSED_E = "\u{e9}";
const DECOMPOSED_E = "e\u{301}";

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}
const hexOf = (code: number) => code.toString(16).padStart(4, "0");
/** 2000 as the spec writes it, 2,000. */
const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, ",");
const repeat = (text: string, times: number) => text.repeat(times);

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Obj = { [key: string]: Json };

function content(): Obj {
  return {
    spec: 1,
    title: "Ship the wall page?",
    body: "The grid is done.",
    repo: "gallery-web",
    branch: null,
    agent: "Claude Code",
    points: [
      {
        id: "p1",
        title: "Merge the branch?",
        tag: "Medium",
        tagColor: "orange",
        body: "",
        images: [image(1)],
        select: "one",
        options: [option(1, "Merge", { recommended: true }), option(2, "Merge with changes", { requiresNote: true })],
      },
      {
        id: "p2",
        title: "Which pages get the empty state?",
        tag: null,
        tagColor: null,
        body: "",
        images: [],
        select: "many",
        options: [
          option(1, "Library", { recommended: true }),
          option(2, "Search", { recommended: true }),
          option(3, "Somewhere else", { requiresNote: true }),
        ],
      },
      { id: "p3", title: "Anything to add?", tag: null, tagColor: null, body: "", images: [], select: "one", options: [] },
    ],
  };
}

function option(n: number, label: string, { recommended = false, requiresNote = false } = {}): Obj {
  return { id: `o${n}`, label, description: "", recommended, requiresNote, details: "" };
}

function image(n: number): Obj {
  const sha256 = createHash("sha256").update(`briefingroom validation cases: image ${n}`).digest("hex");
  return { id: `up_${String(n).padStart(12, "0")}`, sha256, type: "image/png", width: 1170, height: 2532, bytes: 48213, caption: "After" };
}

function freeTextPoint(n: number): Obj {
  return { id: `p${n}`, title: `Point ${n}`, tag: null, tagColor: null, body: "", images: [], select: "one", options: [] };
}

/** The answer to content-valid: an option, a many point's options, and a free-text point's note. */
function response(): Obj {
  return {
    note: "",
    points: [
      { id: "p1", option: "o1", note: "" },
      { id: "p2", options: ["o1", "o2"], note: "" },
      { id: "p3", option: null, note: "Ship it tomorrow." },
    ],
  };
}

const outcome = (text: Json = "Merged as 4c1d2e9."): Obj => ({ text });
const cancellation = (reason: Json = "They answered in the session."): Obj => ({ reason });

// Paths into a plaintext: the brief's first point is points[0], its image points[0].images[0].
const point = (c: Obj, i: number) => (c.points as Obj[])[i];
const optionOf = (c: Obj, p: number, o: number) => (point(c, p).options as Obj[])[o];
const imageOf = (c: Obj) => (point(c, 0).images as Obj[])[0];
const answer = (r: Obj, i: number) => (r.points as Obj[])[i];

function changed<T extends Obj>(base: T, change: (value: T) => void): T {
  change(base);
  return base;
}

const cases: ValidationCase[] = [];

function bytesOf(plaintext: Obj | string | Buffer): Buffer {
  if (Buffer.isBuffer(plaintext)) return plaintext;
  if (typeof plaintext === "string") {
    // Source text: escapes such as \ud83d are written out in it, so the string itself is always well-formed.
    assert.ok(!/\p{Surrogate}/u.test(plaintext), "source text must not hold a lone surrogate itself");
    return Buffer.from(plaintext, "utf8");
  }
  return Buffer.from(JSON.stringify(plaintext), "utf8");
}

function add(type: CaseType, name: string, valid: boolean, rule: string, plaintext: Obj | string | Buffer, brief = BRIEF): void {
  // In this order, so the file reads name, type, plaintext, brief, valid, rule.
  cases.push({ name, type, plaintext: bytesOf(plaintext).toString("base64"), ...(type === "response" ? { brief } : {}), valid, rule });
}
const valid = (type: CaseType, name: string, rule: string, plaintext: Obj | string | Buffer) => add(type, name, true, rule, plaintext);
const invalid = (type: CaseType, name: string, rule: string, plaintext: Obj | string | Buffer) => add(type, name, false, rule, plaintext);
/** An input kept for itself, though a reader that skips `rule` could still refuse it by `also`. */
const regression = (type: CaseType, name: string, rule: string, also: string, plaintext: Obj | string | Buffer) =>
  add(type, `regression-${name}`, false, `${rule}; also ${also}`, plaintext);

// ---------------------------------------------------------------- valid plaintexts of each type

valid("content", BRIEF, "a brief with a one point, a many point and a free-text point", content());
valid("content", "content-minimal", "one free-text point, every optional value null or empty", {
  spec: 1,
  title: "A question",
  body: "",
  repo: null,
  branch: null,
  agent: null,
  points: [freeTextPoint(1)],
});
valid("response", "response-valid", "an answer to every point", response());
valid("outcome", "outcome-valid", "an outcome", outcome());
valid("cancellation", "cancellation-valid", "a cancellation with a reason", cancellation());
valid("cancellation", "cancellation-reason-null", "`reason` is null or a string", cancellation(null));

// ---------------------------------------------------------------- strict JSON

const OUTCOME_SOURCE = '{"text":"Done."}';
valid("outcome", "json-white-space-around-the-value", "RFC 8259 white space before and after the value", ` \t\r\n${OUTCOME_SOURCE}\n `);
invalid("outcome", "json-empty", R.grammar, "");
invalid("outcome", "json-white-space-only", R.grammar, " \n");
invalid("outcome", "json-trailing-comma-in-an-object", R.grammar, '{"text":"Done.",}');
invalid("content", "json-trailing-comma-in-an-array", R.grammar, JSON.stringify(content()).replace(/\]\}$/, ",]}"));
invalid("content", "json-trailing-comma-after-the-last-field", R.grammar, JSON.stringify(content()).replace(/\}$/, ",}"));
invalid("outcome", "json-line-comment", R.grammar, '{"text":"Done." // a comment\n}');
invalid("outcome", "json-block-comment", R.grammar, '{"text":"Done."/* a comment */}');
invalid("outcome", "json-a-second-value", R.grammar, `${OUTCOME_SOURCE}{"text":"Again."}`);
invalid("outcome", "json-a-second-number", R.grammar, `${OUTCOME_SOURCE} 1`);
invalid("outcome", "json-no-break-space-after-the-value", R.grammar, `${OUTCOME_SOURCE}\u{a0}`);
// Vertical tab and form feed are white space to some parsers, never to RFC 8259.
invalid("outcome", "json-vertical-tab-as-white-space", R.grammar, '{"text":\u{b}"Done."}');
invalid("outcome", "json-form-feed-as-white-space", R.grammar, '{"text":\u{c}"Done."}');
invalid("outcome", "json-single-quotes", R.grammar, "{'text':'Done.'}");
invalid("outcome", "json-unquoted-key", R.grammar, '{text:"Done."}');
invalid("outcome", "json-nan", R.grammar, '{"text":"Done.","n":NaN}');
invalid("outcome", "json-unescaped-control-character", R.grammar, '{"text":"Done\u0001."}');
invalid("outcome", "json-unescaped-tab", R.grammar, '{"text":"Done\t."}');
invalid("outcome", "json-undefined-escape", R.grammar, '{"text":"Done\\x41."}');
invalid("outcome", "json-escape-v", R.grammar, '{"text":"Done\\v."}');
invalid("outcome", "json-number-with-plus", R.grammar, '{"text":"Done.","n":+1}');
invalid("outcome", "json-number-with-leading-zero", R.grammar, '{"text":"Done.","n":01}');
invalid("outcome", "json-number-starting-with-a-point", R.grammar, '{"text":"Done.","n":.5}');
invalid("outcome", "json-utf-16", R.grammar, Buffer.from(OUTCOME_SOURCE, "utf16le"));
valid("outcome", "json-escapes", "every escape RFC 8259 defines", '{"text":"Done \\"\\\\\\/\\b\\f\\n\\r\\t\\u00e9\\u00E9."}');

invalid("outcome", "json-not-an-object-array", R.object, `[${OUTCOME_SOURCE}]`);
invalid("outcome", "json-not-an-object-string", R.object, '"Done."');
invalid("outcome", "json-not-an-object-null", R.object, "null");
invalid("content", "json-content-not-an-object", R.object, "[]");
invalid("response", "json-response-not-an-object", R.object, "[]");

const textBytes = (...middle: number[]) => Buffer.concat([Buffer.from('{"text":"Done', "utf8"), Buffer.from(middle), Buffer.from('."}', "utf8")]);
invalid("outcome", "utf8-byte-order-mark", R.bom, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(OUTCOME_SOURCE)]));
invalid("outcome", "utf8-overlong", R.utf8, textBytes(0xc0, 0xaf));
invalid("outcome", "utf8-overlong-three-bytes", R.utf8, textBytes(0xe0, 0x80, 0xaf));
invalid("outcome", "utf8-overlong-four-bytes", R.utf8, textBytes(0xf0, 0x80, 0x80, 0xaf));
invalid("outcome", "utf8-encoded-surrogate", R.utf8, textBytes(0xed, 0xa0, 0xbd));
invalid("outcome", "utf8-above-u10ffff", R.utf8, textBytes(0xf4, 0x90, 0x80, 0x80));
invalid("outcome", "utf8-stray-continuation-byte", R.utf8, textBytes(0x80));
invalid("outcome", "utf8-missing-continuation-byte", R.utf8, textBytes(0xe2, 0x82));
invalid("outcome", "utf8-byte-ff", R.utf8, textBytes(0xff));
valid("outcome", "utf8-four-byte-scalar", "strict UTF-8 holds every scalar", textBytes(0xf0, 0x9f, 0x98, 0x80));
valid("outcome", "utf8-byte-order-mark-inside-a-string", "only a byte order mark at the start is refused", textBytes(0xef, 0xbb, 0xbf));

invalid("outcome", "duplicate-key-top-level", R.duplicateKey, '{"text":"Done.","text":"Done."}');
invalid("content", "duplicate-key-spec-1-and-2", R.duplicateKey, JSON.stringify(content()).replace(/\}$/, ',"spec":2}'));
invalid("content", "duplicate-key-in-a-point", R.duplicateKey, JSON.stringify(content()).replace('"title":"Merge the branch?"', '"title":"Merge the branch?","title":"Merge it?"'));
invalid("outcome", "duplicate-key-in-an-unknown-object", R.duplicateKey, '{"text":"Done.","x":{"a":1,"a":1}}');
invalid("outcome", "duplicate-key-differing-only-by-escaping", R.duplicateKey, '{"text":"Done.","t\\u0065xt":"Done."}');
invalid("response", "duplicate-key-in-an-answer", R.duplicateKey, JSON.stringify(response()).replace('"note":"Ship it tomorrow."', '"note":"Ship it tomorrow.","note":"Later."'));
valid("outcome", "keys-composed-and-decomposed-differ", "keys are compared scalar for scalar", `{"text":"Done.","caf${COMPOSED_E}":1,"caf${DECOMPOSED_E}":2}`);

invalid("outcome", "lone-high-surrogate-in-a-value", R.loneSurrogate, '{"text":"Done \\ud83d."}');
invalid("outcome", "lone-low-surrogate-in-a-value", R.loneSurrogate, '{"text":"Done \\ude00."}');
invalid("outcome", "lone-high-surrogate-at-the-end-of-a-value", R.loneSurrogate, '{"text":"Done \\uD83D"}');
invalid("outcome", "surrogates-in-the-wrong-order", R.loneSurrogate, '{"text":"Done \\ude00\\ud83d."}');
invalid("outcome", "two-high-surrogates", R.loneSurrogate, '{"text":"Done \\ud83d\\ud83d."}');
invalid("outcome", "lone-high-surrogate-in-a-key", R.loneSurrogate, '{"text":"Done.","\\ud83d":1}');
invalid("outcome", "lone-low-surrogate-in-a-key", R.loneSurrogate, '{"text":"Done.","\\ude00":1}');
invalid("content", "lone-surrogate-in-the-title", R.loneSurrogate, JSON.stringify(content()).replace('"Ship the wall page?"', '"Ship the wall page \\ud83d"'));
// A decoder that reads only the known fields never looks at these, so the check must be on the bytes.
invalid("outcome", "lone-surrogate-in-an-unknown-value-of-an-outcome", R.loneSurrogate, '{"text":"Done.","extra":"\\uD800"}');
invalid("content", "lone-surrogate-in-an-unknown-value-of-a-content", R.loneSurrogate, JSON.stringify(content()).replace(/\}$/, ',"extra":"\\uD800"}'));
valid("outcome", "surrogate-pair-escape", "a surrogate pair escape is one scalar", '{"text":"Done \\ud83d\\ude00."}');
valid("outcome", "surrogate-pair-escape-uppercase", "a surrogate pair escape is one scalar", '{"text":"Done \\uD83D\\uDE00."}');

const nested = (depth: number) => `{"text":"Done.","x":${"[".repeat(depth - 1)}${"]".repeat(depth - 1)}}`;
valid("outcome", "nesting-32", R.nesting, nested(32));
invalid("outcome", "nesting-33", R.nesting, nested(33));
valid("outcome", "nesting-32-objects", R.nesting, `{"text":"Done.",${'"x":{'.repeat(31)}${"}".repeat(31)}}`);
invalid("outcome", "nesting-33-objects", R.nesting, `{"text":"Done.",${'"x":{'.repeat(32)}${"}".repeat(32)}}`);

valid("outcome", "key-written-with-an-escape", "keys are compared once their escapes are decoded", '{"t\\u0065xt":"Done."}');
valid("outcome", "unknown-keys-named-like-javascript-properties", "unknown fields are ignored", '{"text":"Done.","__proto__":1,"constructor":2,"toString":3}');
invalid("content", "content-repo-missing-beside-a-proto-key", R.required("repo"), JSON.stringify(changed(content(), (c) => delete c.repo)).replace(/\}$/, ',"__proto__":{"repo":"gallery-web"}}'));
valid("outcome", "escaped-nul-in-a-string", "RFC 8259 escapes any control character", '{"text":"Done\\u0000."}');
invalid("cancellation", "json-cancellation-trailing-comma", R.grammar, '{"reason":null,}');
invalid("cancellation", "duplicate-key-in-a-cancellation", R.duplicateKey, '{"reason":null,"reason":null}');

// Every bad number form, in a field a reader knows and in one it doesn't. A rule about a number's value applies
// only to a number that passed the number rule; a known field's case is in range once read, so that it breaks
// the number rule alone, except the regression cases, which a reader skipping that rule would refuse all the same.
type NumberField = "spec" | "width" | "height" | "bytes";
const knownNumber = (field: NumberField, source: string) => {
  const marker = 7_654_321;
  const c = content();
  if (field === "spec") c.spec = marker;
  else imageOf(c)[field] = marker;
  return JSON.stringify(c).replace(String(marker), source);
};
const unknownNumber = (source: string) => `{"text":"Done.","n":${source}}`;
const SEVENTEEN_DIGITS = "10000000000000000";
const KNOWN_NUMBERS: [label: string, source: string, field: NumberField, rule: string][] = [
  ["fraction-zero", "1.0", "spec", R.numberForm],
  ["fraction-zero", "1.0", "width", R.numberForm],
  ["fraction", "1.5", "width", R.numberForm],
  ["exponent", "1e2", "height", R.numberForm],
  ["exponent", "1e2", "bytes", R.numberForm],
  ["exponent-signed", "1E+2", "bytes", R.numberForm],
  ["2-to-the-53", "9007199254740992", "spec", R.numberLimit],
  ["9007199254740993", "9007199254740993", "spec", R.numberLimit],
  ["2-to-the-63", "9223372036854775808", "spec", R.numberLimit],
  ["17-digits", SEVENTEEN_DIGITS, "spec", R.numberLimit],
];
for (const [label, source, field, rule] of KNOWN_NUMBERS) invalid("content", `number-${label}-in-${field}`, rule, knownNumber(field, source));
regression("content", "number-negative-in-width", R.numberForm, R.atLeastOne(`${I}.width`), knownNumber("width", "-1"));
regression("content", "number-negative-zero-in-height", R.numberForm, R.atLeastOne(`${I}.height`), knownNumber("height", "-0"));
regression("content", "number-exponent-1e400-in-bytes", R.numberForm, `\`${I}.bytes\` is 1–10,485,760`, knownNumber("bytes", "1e400"));

const UNKNOWN_NUMBERS: [label: string, source: string, rule: string][] = [
  ["negative", "-1", R.numberForm],
  ["negative-zero", "-0", R.numberForm],
  ["fraction-zero", "1.0", R.numberForm],
  ["fraction", "1.5", R.numberForm],
  ["exponent", "1e2", R.numberForm],
  ["exponent-signed", "1E+2", R.numberForm],
  ["2-to-the-53", "9007199254740992", R.numberLimit],
  ["9007199254740993", "9007199254740993", R.numberLimit],
  ["2-to-the-63", "9223372036854775808", R.numberLimit],
  ["17-digits", SEVENTEEN_DIGITS, R.numberLimit],
];
for (const [label, source, rule] of UNKNOWN_NUMBERS) invalid("outcome", `number-${label}-in-an-unknown-field`, rule, unknownNumber(source));
regression("outcome", "number-exponent-1e400-in-an-unknown-field", R.numberForm, "above 9007199254740991 once read", unknownNumber("1e400"));
invalid("outcome", "number-fraction-in-an-unknown-array", R.numberForm, '{"text":"Done.","x":[1,1.5]}');
invalid("outcome", "number-negative-in-an-unknown-object", R.numberForm, '{"text":"Done.","x":{"y":-1}}');
valid("outcome", "number-at-the-limit-in-an-unknown-field", R.numberLimit, unknownNumber(MAX_NUMBER));
valid("outcome", "number-zero-in-an-unknown-field", "0 is a whole number", unknownNumber("0"));

// ---------------------------------------------------------------- content: every field

interface Field {
  path: string;
  locate: (c: Obj) => Obj;
  key: string;
  /** What the spec says the field holds, or the rule a wrong type breaks where that is one of its own. */
  what?: string;
  rule?: string;
  wrong: Json[];
}
const top = (c: Obj) => c;
const p1 = (c: Obj) => point(c, 0);
const p3 = (c: Obj) => point(c, 2);
const o1 = (c: Obj) => optionOf(c, 0, 0);
const CONTENT_FIELDS: Field[] = [
  { path: "spec", locate: top, key: "spec", what: "a number", wrong: [null, "1"] },
  { path: "title", locate: top, key: "title", what: "a string", wrong: [null, 5] },
  { path: "body", locate: top, key: "body", what: "a string", wrong: [null, 5] },
  { path: "repo", locate: top, key: "repo", what: "null or a string", wrong: [5] },
  { path: "branch", locate: top, key: "branch", what: "null or a string", wrong: [false] },
  { path: "agent", locate: top, key: "agent", what: "null or a string", wrong: [["Claude Code"]] },
  { path: "points", locate: top, key: "points", what: "an array", wrong: [null, {}] },
  { path: `${P}.id`, locate: p1, key: "id", rule: R.pointIds, wrong: [null] },
  { path: `${P}.title`, locate: p1, key: "title", what: "a string", wrong: [null, 5] },
  { path: `${P}.tag`, locate: p1, key: "tag", what: "null or a string", wrong: [5] },
  { path: `${P}.tagColor`, locate: p1, key: "tagColor", what: "null or a string", wrong: [5] },
  { path: `${P}.body`, locate: p1, key: "body", what: "a string", wrong: [null] },
  { path: `${P}.images`, locate: p1, key: "images", what: "an array", wrong: [null, {}] },
  { path: `${P}.select`, locate: p1, key: "select", what: '"one" or "many"', wrong: [null, "One", "all", 1] },
  { path: `${P}.options`, locate: p3, key: "options", what: "an array", wrong: [null, "none"] },
  { path: `${O}.id`, locate: o1, key: "id", rule: R.optionIds, wrong: [null] },
  { path: `${O}.label`, locate: o1, key: "label", what: "a string", wrong: [null, 5] },
  { path: `${O}.description`, locate: o1, key: "description", what: "a string", wrong: [null] },
  { path: `${O}.recommended`, locate: o1, key: "recommended", what: "a boolean", wrong: [null, "true", 1] },
  { path: `${O}.requiresNote`, locate: o1, key: "requiresNote", what: "a boolean", wrong: [null, "false"] },
  { path: `${O}.details`, locate: o1, key: "details", what: "a string", wrong: [null] },
  { path: `${I}.id`, locate: imageOf, key: "id", rule: R.imageId, wrong: [null] },
  { path: `${I}.sha256`, locate: imageOf, key: "sha256", rule: R.sha256, wrong: [null] },
  { path: `${I}.type`, locate: imageOf, key: "type", rule: R.imageType, wrong: [null] },
  { path: `${I}.width`, locate: imageOf, key: "width", what: "a number", wrong: [null, "1170", true] },
  { path: `${I}.height`, locate: imageOf, key: "height", what: "a number", wrong: [null] },
  { path: `${I}.bytes`, locate: imageOf, key: "bytes", what: "a number", wrong: [null] },
  { path: `${I}.caption`, locate: imageOf, key: "caption", what: "a string", wrong: [null] },
];
const slug = (path: string) =>
  path
    .replace(/\[\]/g, "")
    .replace(/\./g, "-")
    .replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const slugOf = (value: Json) => (value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "object" ? "object" : `${typeof value}`);
for (const field of CONTENT_FIELDS) {
  invalid("content", `content-${slug(field.path)}-missing`, R.required(field.path), changed(content(), (c) => delete field.locate(c)[field.key]));
  const seen = new Set<string>();
  for (const wrong of field.wrong) {
    let name = `content-${slug(field.path)}-${slugOf(wrong)}`;
    if (seen.has(name)) name += `-${String(wrong).toLowerCase()}`;
    seen.add(name);
    invalid("content", name, field.rule ?? R.type(field.path, field.what!), changed(content(), (c) => (field.locate(c)[field.key] = wrong)));
  }
}
invalid("content", "content-point-not-an-object", R.isObject("points"), changed(content(), (c) => ((c.points as Json[])[1] = "p2")));
invalid("content", "content-option-not-an-object", R.isObject(`${P}.options`), changed(content(), (c) => ((point(c, 0).options as Json[])[1] = "o2")));
invalid("content", "content-image-not-an-object", R.isObject(`${P}.images`), changed(content(), (c) => ((point(c, 0).images as Json[])[0] = "up_000000000001")));
valid("content", "content-unknown-fields", "unknown fields are ignored", changed(content(), (c) => {
  c.summary = { anything: [1, "two", null] };
  p1(c).priority = "high";
  o1(c).cost = 3;
  imageOf(c).alt = "A screenshot";
}));
invalid("content", "content-spec-0", R.atLeastOne("spec"), changed(content(), (c) => (c.spec = 0)));
// The field was once called contract: a content that says only that has no spec.
invalid("content", "content-contract-instead-of-spec", R.required("spec"), changed(content(), (c) => {
  delete c.spec;
  c.contract = 1;
}));

// Reserved for a later entry of the changelog: a writer of the first entry never writes them, and a reader ignores them, whatever
// they hold, as long as the strict JSON rules pass.
const RESERVED: [name: string, value: Json][] = [
  ["agentId", "agent_7Qm2"],
  ["sessionId", "8f3k2m9x-session"],
  ["projectId", { anything: [1, "two", null] }],
  ["externalId", 42],
  ["parentId", "br_8f3k2m9xq4tz5w7n1c6v"],
];
for (const [name, value] of RESERVED) valid("content", `reserved-${slug(name)}`, R.reserved, changed(content(), (c) => (c[name] = value)));
invalid("content", "reserved-parent-id-a-fraction", R.numberForm, JSON.stringify(content()).replace(/\}$/, ',"parentId":1.5}'));
invalid("content", "reserved-agent-id-twice", R.duplicateKey, JSON.stringify(content()).replace(/\}$/, ',"agentId":"a","agentId":"a"}'));

// The spec never defines a key starting x-, in any object of any plaintext, so other implementations can use them.
valid("content", "x-keys-at-every-level-of-a-content", R.xPrefix, changed(content(), (c) => {
  c["x-sketch"] = "a board";
  p1(c)["x-priority"] = { level: 3 };
  o1(c)["x-cost"] = 3;
  imageOf(c)["x-alt"] = "A screenshot";
}));
valid("response", "x-keys-in-a-response-and-its-answers", R.xPrefix, changed(response(), (r) => {
  r["x-client"] = "another app";
  answer(r, 0)["x-seen"] = true;
}));
valid("outcome", "x-key-in-an-outcome", R.xPrefix, { text: "Merged as 4c1d2e9.", "x-commit": "4c1d2e9" });
valid("cancellation", "x-key-in-a-cancellation", R.xPrefix, { reason: null, "x-by": "a timeout" });
invalid("outcome", "x-key-with-a-lone-surrogate", R.loneSurrogate, '{"text":"Done.","x-note":"\\ud83d"}');

// ---------------------------------------------------------------- content: lengths and counts

const text = (n: number) => "a".repeat(n);
type Limit = [path: string, locate: (c: Obj) => Obj, key: string, min: number, max: number];
const LIMITS: Limit[] = [
  ["title", top, "title", 1, 120],
  ["body", top, "body", 0, 2000],
  ["repo", top, "repo", 1, 80],
  ["branch", top, "branch", 1, 80],
  ["agent", top, "agent", 1, 80],
  [`${P}.title`, p1, "title", 1, 160],
  [`${P}.tag`, p1, "tag", 1, 40],
  [`${P}.body`, p1, "body", 0, 6000],
  [`${I}.caption`, imageOf, "caption", 0, 80],
  [`${O}.label`, o1, "label", 1, 80],
  [`${O}.description`, o1, "description", 0, 300],
  [`${O}.details`, o1, "details", 0, 4000],
];
for (const [path, locate, key, min, max] of LIMITS) {
  const rule = R.length(path, `${min}–${grouped(max)}`);
  valid("content", `content-${slug(path)}-${max}`, rule, changed(content(), (c) => (locate(c)[key] = text(max))));
  invalid("content", `content-${slug(path)}-${max + 1}`, rule, changed(content(), (c) => (locate(c)[key] = text(max + 1))));
  if (min === 1) {
    valid("content", `content-${slug(path)}-1`, rule, changed(content(), (c) => (locate(c)[key] = text(1))));
    invalid("content", `content-${slug(path)}-empty`, rule, changed(content(), (c) => (locate(c)[key] = "")));
  } else valid("content", `content-${slug(path)}-empty`, rule, changed(content(), (c) => (locate(c)[key] = "")));
}
valid("content", "content-caption-white-space-at-its-ends", "`caption` is not trimmed", changed(content(), (c) => (imageOf(c).caption = " After ")));
valid("content", "content-body-white-space-at-its-ends", "`body` is not trimmed", changed(content(), (c) => (c.body = "\n  The grid is done.  \n")));
valid("content", "content-description-and-details-white-space-at-their-ends", "`description` and `details` are not trimmed", changed(content(), (c) => {
  o1(c).description = " Merge now. ";
  o1(c).details = "\tSquash and merge.\n";
}));

const points = (n: number) => Array.from({ length: n }, (_, i) => freeTextPoint(i + 1));
valid("content", "content-points-10", R.count("points", "1–10"), changed(content(), (c) => (c.points = points(10))));
invalid("content", "content-points-11", R.count("points", "1–10"), changed(content(), (c) => (c.points = points(11))));
invalid("content", "content-points-0", R.count("points", "1–10"), changed(content(), (c) => (c.points = [])));
const options = (n: number) => [..."ABCDEFGHIJK"].slice(0, n).map((label, i) => option(i + 1, label));
valid("content", "content-options-10", R.count(`${P}.options`, "0–10"), changed(content(), (c) => (p3(c).options = options(10))));
invalid("content", "content-options-11", R.count(`${P}.options`, "0–10"), changed(content(), (c) => (p3(c).options = options(11))));
const images = (n: number) => Array.from({ length: n }, (_, i) => image(i + 1));
valid("content", "content-images-10", R.count(`${P}.images`, "0–10"), changed(content(), (c) => (p1(c).images = images(10))));
invalid("content", "content-images-11", R.count(`${P}.images`, "0–10"), changed(content(), (c) => (p1(c).images = images(11))));
invalid("content", "content-many-point-without-options", R.manyNeedsOptions, changed(content(), (c) => (point(c, 1).options = [])));
valid("content", "content-many-point-with-one-option", R.manyNeedsOptions, changed(content(), (c) => (point(c, 1).options = [option(1, "Library", { recommended: true })])));

// Lengths count scalars: not graphemes, not UTF-16 units, nothing normalised.
const TAG = R.length(`${P}.tag`, "1–40");
valid("content", "length-five-family-emoji-and-five-letters", TAG, changed(content(), (c) => (p1(c).tag = repeat(FAMILY, 5) + "abcde")));
invalid("content", "length-six-family-emoji", TAG, changed(content(), (c) => (p1(c).tag = repeat(FAMILY, 6))));
valid("content", "length-forty-astral-scalars", TAG, changed(content(), (c) => (p1(c).tag = repeat("\u{1f600}", 40))));
valid("content", "length-forty-composed-e-acute", TAG, changed(content(), (c) => (p1(c).tag = repeat(COMPOSED_E, 40))));
valid("content", "length-twenty-decomposed-e-acute", TAG, changed(content(), (c) => (p1(c).tag = repeat(DECOMPOSED_E, 20))));
invalid("content", "length-twenty-one-decomposed-e-acute", TAG, changed(content(), (c) => (p1(c).tag = repeat(DECOMPOSED_E, 21))));

// ---------------------------------------------------------------- content: the brief's rules

const POINT_IDS: [string, (c: Obj) => void][] = [
  ["uppercase", (c) => (p1(c).id = "P1")],
  ["leading-zero", (c) => (p1(c).id = "p01")],
  ["swapped", (c) => ((p1(c).id = "p2"), (point(c, 1).id = "p1"))],
  ["repeated", (c) => (point(c, 1).id = "p1")],
  ["from-zero", (c) => (c.points as Obj[]).forEach((p, i) => (p.id = `p${i}`))],
  ["number", (c) => (p1(c).id = 1)],
];
for (const [label, change] of POINT_IDS) invalid("content", `point-id-${label}`, R.pointIds, changed(content(), change));
const OPTION_IDS: [string, (c: Obj) => void][] = [
  ["uppercase", (c) => (o1(c).id = "O1")],
  ["swapped", (c) => ((o1(c).id = "o2"), (optionOf(c, 0, 1).id = "o1"))],
  ["repeated", (c) => (optionOf(c, 1, 2).id = "o2")],
  ["numbered-across-points", (c) => (point(c, 1).options as Obj[]).forEach((o, i) => (o.id = `o${i + 3}`))],
  ["leading-zero", (c) => (o1(c).id = "o01")],
  ["leading-zero-on-the-tenth", (c) => ((p3(c).options = options(10)), (optionOf(c, 2, 9).id = "o010"))],
];
for (const [label, change] of OPTION_IDS) invalid("content", `option-id-${label}`, R.optionIds, changed(content(), change));

const setLabels = (first: string, second: string) => (c: Obj) => ((o1(c).label = first), (optionOf(c, 0, 1).label = second));
invalid("content", "labels-identical", R.labels, changed(content(), setLabels("Merge", "Merge")));
valid("content", "labels-differing-only-by-case", R.labels, changed(content(), setLabels("Merge", "merge")));
valid("content", "labels-strasse-and-strasse-with-sharp-s", R.labels, changed(content(), setLabels("STRASSE", "stra\u{df}e")));
valid("content", "labels-capital-sigma-and-final-sigma", R.labels, changed(content(), setLabels("\u{39f}\u{3a3}", "\u{3bf}\u{3c2}")));
valid("content", "labels-sigma-and-final-sigma", R.labels, changed(content(), setLabels("\u{3bf}\u{3c3}", "\u{3bf}\u{3c2}")));
valid("content", "labels-composed-and-decomposed", R.labels, changed(content(), setLabels(`Caf${COMPOSED_E}`, `Caf${DECOMPOSED_E}`)));
valid("content", "labels-repeated-on-different-points", R.labels, changed(content(), (c) => (optionOf(c, 1, 0).label = "Merge")));

invalid("content", "one-point-with-two-recommended", R.oneRecommended, changed(content(), (c) => (optionOf(c, 0, 1).recommended = true)));
valid("content", "many-point-with-every-option-recommended", R.oneRecommended, changed(content(), (c) => (optionOf(c, 1, 2).recommended = true)));

for (const color of ["purple", "", "Orange"]) {
  valid("content", `tag-color-${color.toLowerCase() || "empty"}${color === "Orange" ? "-capitalised" : ""}`, "a reader accepts any `tagColor` string", changed(content(), (c) => (p1(c).tagColor = color)));
}

const IMAGE_IDS: [string, string][] = [
  ["uppercase", "up_3N8V1C7W5K2D"],
  ["eleven-characters", "up_3n8v1c7w5k2"],
  ["thirteen-characters", "up_3n8v1c7w5k2dx"],
  ["a-path", "up_../../brief"],
];
for (const [label, id] of IMAGE_IDS) invalid("content", `image-id-${label}`, R.imageId, changed(content(), (c) => (imageOf(c).id = id)));
invalid("content", "image-sha256-uppercase", R.sha256, changed(content(), (c) => (imageOf(c).sha256 = (imageOf(c).sha256 as string).toUpperCase())));
invalid("content", "image-sha256-63-characters", R.sha256, changed(content(), (c) => (imageOf(c).sha256 = (imageOf(c).sha256 as string).slice(1))));
invalid("content", "image-sha256-65-characters", R.sha256, changed(content(), (c) => (imageOf(c).sha256 = `${imageOf(c).sha256}0`)));
// A regular expression ending in $ matches before a final line feed in Swift's NSRegularExpression, not in JavaScript.
invalid("content", "image-id-final-line-feed", R.imageId, changed(content(), (c) => (imageOf(c).id = `${imageOf(c).id}\n`)));
invalid("content", "image-sha256-final-line-feed", R.sha256, changed(content(), (c) => (imageOf(c).sha256 = `${imageOf(c).sha256}\n`)));
// A combining mark after the last digit makes one Swift Character of the two, and ("0"..."9").contains of that
// Character is true. So a reader that counts scalars but checks Characters accepts the first of each pair (the
// right length in scalars), and one that counts and checks Characters accepts the second (the right length in them).
const MARK = "\u{301}";
invalid("content", "image-id-a-combining-mark", R.imageId, changed(content(), (c) => (imageOf(c).id = `up_${"0".repeat(11)}${MARK}`)));
invalid("content", "image-id-a-combining-mark-15-characters", R.imageId, changed(content(), (c) => (imageOf(c).id = `up_${"0".repeat(12)}${MARK}`)));
invalid("content", "image-sha256-a-combining-mark", R.sha256, changed(content(), (c) => (imageOf(c).sha256 = `${(imageOf(c).sha256 as string).slice(0, 62)}0${MARK}`)));
invalid("content", "image-sha256-a-combining-mark-64-characters", R.sha256, changed(content(), (c) => (imageOf(c).sha256 = `${(imageOf(c).sha256 as string).slice(0, 63)}0${MARK}`)));
invalid("content", "image-sha256-a-non-hex-letter", R.sha256, changed(content(), (c) => (imageOf(c).sha256 = `${(imageOf(c).sha256 as string).slice(0, 63)}g`)));
invalid("content", "image-id-repeated-on-two-points", R.imageIdOnce, changed(content(), (c) => (point(c, 1).images = [image(1)])));
invalid("content", "image-id-twice-on-one-point", R.imageIdOnce, changed(content(), (c) => (p1(c).images = [image(1), image(1)])));
for (const [label, type] of [["svg", "image/svg+xml"], ["png-uppercase", "image/PNG"], ["jpg", "image/jpg"]]) {
  invalid("content", `image-type-${label}`, R.imageType, changed(content(), (c) => (imageOf(c).type = type)));
}
for (const type of ["image/jpeg", "image/webp", "image/gif"]) {
  valid("content", `image-type-${type.slice(6)}`, R.imageType, changed(content(), (c) => (imageOf(c).type = type)));
}
invalid("content", "image-width-0", R.atLeastOne(`${I}.width`), changed(content(), (c) => (imageOf(c).width = 0)));
invalid("content", "image-height-0", R.atLeastOne(`${I}.height`), changed(content(), (c) => (imageOf(c).height = 0)));
valid("content", "image-width-1", R.atLeastOne(`${I}.width`), changed(content(), (c) => (imageOf(c).width = 1)));
valid("content", "image-height-1", R.atLeastOne(`${I}.height`), changed(content(), (c) => (imageOf(c).height = 1)));
const BYTES = R.type(`${I}.bytes`, "1–10,485,760");
invalid("content", "image-bytes-0", BYTES, changed(content(), (c) => (imageOf(c).bytes = 0)));
valid("content", "image-bytes-1", BYTES, changed(content(), (c) => (imageOf(c).bytes = 1)));
valid("content", "image-bytes-10485760", BYTES, changed(content(), (c) => (imageOf(c).bytes = 10_485_760)));
invalid("content", "image-bytes-10485761", BYTES, changed(content(), (c) => (imageOf(c).bytes = 10_485_761)));
// Written as source text, so a product past 2^53 is never computed here.
const sized = (width: string, height: string) =>
  JSON.stringify(changed(content(), (c) => ((imageOf(c).width = 7_654_321), (imageOf(c).height = 7_654_322))))
    .replace("7654321", width)
    .replace("7654322", height);
valid("content", "image-pixels-50000000", R.pixels, sized("10000", "5000"));
invalid("content", "image-pixels-50000001", R.pixels, sized("3561", "14041"));
valid("content", "image-pixels-50000000-in-one-row", R.pixels, sized("50000000", "1"));
invalid("content", "image-pixels-past-a-64-bit-integer", R.pixels, sized(MAX_NUMBER, MAX_NUMBER));

// ---------------------------------------------------------------- text: white space and line breaks

// Each scalar of white space at each end of a trimmed field, the fields taken in turn. A line break goes only in a
// field that may hold one, so the case breaks trimming alone.
type Trimmed = { path: string; type: CaseType; plaintext: (value: string) => Obj; oneLine: boolean };
const TRIMMED: Trimmed[] = [
  { path: "title", type: "content", plaintext: (v) => changed(content(), (c) => (c.title = v)), oneLine: false },
  { path: `${P}.title`, type: "content", plaintext: (v) => changed(content(), (c) => (p1(c).title = v)), oneLine: true },
  { path: `${O}.label`, type: "content", plaintext: (v) => changed(content(), (c) => (o1(c).label = v)), oneLine: true },
  { path: `${P}.tag`, type: "content", plaintext: (v) => changed(content(), (c) => (p1(c).tag = v)), oneLine: false },
  { path: "repo", type: "content", plaintext: (v) => changed(content(), (c) => (c.repo = v)), oneLine: false },
  { path: "branch", type: "content", plaintext: (v) => changed(content(), (c) => (c.branch = v)), oneLine: false },
  { path: "agent", type: "content", plaintext: (v) => changed(content(), (c) => (c.agent = v)), oneLine: false },
  { path: "text", type: "outcome", plaintext: (v) => outcome(v), oneLine: false },
  { path: "reason", type: "cancellation", plaintext: (v) => cancellation(v), oneLine: false },
];
const ENDS = ["start", "end"] as const;
const atEnd = (ch: string, end: (typeof ENDS)[number]) => (end === "start" ? `${ch}Ship it` : `Ship it${ch}`);
const whiteSpaceName = (code: number, end: string, field: Trimmed) =>
  `white-space-u${hexOf(code)}-at-the-${end}-of-${field.type === "content" ? slug(field.path) : field.path}`;
// U+0085 and U+FEFF are where JavaScript's trim() and Swift's .whitespacesAndNewlines each part from the list, so
// they go at both ends of every trimmed field. U+0085 is a line break too, so at an end of a one-line field it
// breaks that rule as well: those two are regression cases.
const TRIM_DIFFERS = [0x85, 0xfeff];
let turn = 0;
for (const code of WHITE_SPACE.filter((code) => !TRIM_DIFFERS.includes(code))) {
  const ch = String.fromCodePoint(code);
  for (const end of ENDS) {
    let field: Trimmed;
    do field = TRIMMED[turn++ % TRIMMED.length];
    while (field.oneLine && LINE_BREAKS.includes(code));
    invalid(field.type, whiteSpaceName(code, end, field), R.trimmed(field.path), field.plaintext(atEnd(ch, end)));
  }
}
for (const code of TRIM_DIFFERS) {
  const ch = String.fromCodePoint(code);
  for (const field of TRIMMED) {
    for (const end of ENDS) {
      const name = whiteSpaceName(code, end, field);
      if (field.oneLine && LINE_BREAKS.includes(code)) regression(field.type, name, R.trimmed(field.path), R.oneLine(field.path), field.plaintext(atEnd(ch, end)));
      else invalid(field.type, name, R.trimmed(field.path), field.plaintext(atEnd(ch, end)));
    }
  }
}
// Not white space here, though Swift's .whitespacesAndNewlines strips U+200B.
valid("content", "not-white-space-u200b-at-the-end-of-title", R.trimmed("title"), changed(content(), (c) => (c.title = "Ship it\u{200b}")));
valid("outcome", "not-white-space-u200b-at-the-start-of-text", R.trimmed("text"), outcome("\u{200b}Ship it"));
valid("content", "not-white-space-u180e-at-the-start-of-points-tag", R.trimmed(`${P}.tag`), changed(content(), (c) => (p1(c).tag = "\u{180e}Medium")));
invalid("content", "tag-only-white-space", R.trimmed(`${P}.tag`), changed(content(), (c) => (p1(c).tag = " ")));
// Its last scalar is the combining mark, not white space, though Swift's last Character, the space with the mark, is.
valid("content", "space-and-a-combining-mark-at-the-end-of-title", R.trimmed("title"), changed(content(), (c) => (c.title = "Ship it \u{301}")));
// Its first scalar is a space, though Swift's first Character, the space with the mark, is no scalar of white space.
invalid("content", "space-and-a-combining-mark-at-the-start-of-title", R.trimmed("title"), changed(content(), (c) => (c.title = " \u{301}Ship it")));
// It ends in two scalars of white space, which are one Character in Swift, equal to neither of them.
invalid("content", "cr-lf-at-the-end-of-title", R.trimmed("title"), changed(content(), (c) => (c.title = "Ship it\r\n")));

LINE_BREAKS.forEach((code, i) => {
  const [path, set]: [string, (c: Obj, v: string) => void] = i % 2 === 0 ? [`${P}.title`, (c, v) => (p1(c).title = v)] : [`${O}.label`, (c, v) => (o1(c).label = v)];
  invalid("content", `line-break-u${hexOf(code)}-in-${slug(path)}`, R.oneLine(path), changed(content(), (c) => set(c, `Merge${String.fromCodePoint(code)}now`)));
});
// U+000B, U+000C and U+0085, which the CLI's one-line check once let through, in the field the turns above did not give them.
invalid("content", "line-break-u000b-in-points-title", R.oneLine(`${P}.title`), changed(content(), (c) => (p1(c).title = "Merge\u{b}now")));
invalid("content", "line-break-u000c-in-points-options-label", R.oneLine(`${O}.label`), changed(content(), (c) => (o1(c).label = "Merge\u{c}now")));
invalid("content", "line-break-u0085-in-points-options-label", R.oneLine(`${O}.label`), changed(content(), (c) => (o1(c).label = "Merge\u{85}now")));
// One Character in Swift, so contains("\n") and contains("\r") are both false.
invalid("content", "line-break-cr-lf-in-points-title", R.oneLine(`${P}.title`), changed(content(), (c) => (p1(c).title = "Merge\r\nnow")));
valid("content", "tab-inside-points-title", R.oneLine(`${P}.title`), changed(content(), (c) => (p1(c).title = "Merge\tnow")));
valid("content", "no-break-space-inside-a-label", R.oneLine(`${O}.label`), changed(content(), (c) => (o1(c).label = "Merge\u{a0}now")));
valid("content", "line-break-inside-the-title", "the brief's `title` may break lines inside", changed(content(), (c) => (c.title = "Ship the\nwall page?")));
valid("outcome", "line-break-inside-the-outcome", "an outcome's `text` may break lines inside", outcome("Merged.\nDeployed."));

// ---------------------------------------------------------------- content of a newer spec version

const newer = (change: (c: Obj) => void = () => {}) =>
  changed({ spec: 2, title: "From a newer CLI", repo: null, agent: null, points: [{ kind: "something new" }] } as Obj, change);
valid("content", "newer-spec-only-the-kept-fields", "newer content needs only the fields every spec version keeps", newer());
valid("content", "newer-spec-points-empty", "of a newer spec version's `points` neither length nor items are looked at", newer((c) => (c.points = [])));
valid("content", "newer-spec-11-points", "of a newer spec version's `points` neither length nor items are looked at", newer((c) => (c.points = Array.from({ length: 11 }, (_, i) => ({ kind: `point ${i + 1}` })))));
valid("content", "newer-spec-other-fields-not-looked-at", "a newer spec version's other fields are not looked at", newer((c) => ((c.body = 5), (c.branch = ["x"]))));
valid("content", "newer-spec-at-the-number-limit", R.numberLimit, newer((c) => (c.spec = 9007199254740991)));
valid("content", "newer-spec-with-repo-and-agent", "newer content keeps spec 1's rules on `repo` and `agent`", newer((c) => ((c.repo = "gallery-web"), (c.agent = "Claude Code"))));
invalid("content", "newer-spec-title-121", R.length("title", "1–120"), newer((c) => (c.title = text(121))));
invalid("content", "newer-spec-title-not-trimmed", R.trimmed("title"), newer((c) => (c.title = "From a newer CLI ")));
invalid("content", "newer-spec-title-missing", R.required("title"), newer((c) => delete c.title));
invalid("content", "newer-spec-repo-81", R.length("repo", "1–80"), newer((c) => (c.repo = text(81))));
invalid("content", "newer-spec-agent-empty", R.length("agent", "1–80"), newer((c) => (c.agent = "")));
invalid("content", "newer-spec-repo-missing", R.required("repo"), newer((c) => delete c.repo));
invalid("content", "newer-spec-agent-missing", R.required("agent"), newer((c) => delete c.agent));
invalid("content", "newer-spec-points-missing", R.required("points"), newer((c) => delete c.points));
invalid("content", "newer-spec-points-an-object", R.type("points", "an array"), newer((c) => (c.points = {})));
invalid("content", "newer-spec-duplicate-key", R.duplicateKey, JSON.stringify(newer()).replace(/\}$/, ',"title":"Another"}'));
invalid("content", "newer-spec-trailing-comma", R.grammar, JSON.stringify(newer()).replace(/\}$/, ",}"));
invalid("content", "newer-spec-fraction-in-an-unknown-field", R.numberForm, JSON.stringify(newer()).replace(/\}$/, ',"weight":1.5}'));
invalid("content", "newer-spec-lone-surrogate-in-the-title", R.loneSurrogate, JSON.stringify(newer()).replace('"From a newer CLI"', '"From a newer CLI \\ud83d"'));
// content-valid with only `spec` changed, which response-valid would answer were it spec 1.
const NEWER_VALID = "newer-spec-content-valid-as-spec-2";
valid("content", NEWER_VALID, "newer content needs only the fields every spec version keeps", changed(content(), (c) => (c.spec = 2)));

// ---------------------------------------------------------------- responses, against content-valid unless they say otherwise

const res = (change: (r: Obj) => void) => changed(response(), change);
const a1 = (r: Obj) => answer(r, 0);
const a2 = (r: Obj) => answer(r, 1);
const a3 = (r: Obj) => answer(r, 2);

valid("response", "response-something-else-on-a-one-point", R.noteNeeded, res((r) => ((a1(r).option = null), (a1(r).note = "Wait for CI."))));
valid("response", "response-requires-note-with-a-note", R.noteNeeded, res((r) => ((a1(r).option = "o2"), (a1(r).note = "Rename it first."))));
valid("response", "response-many-point-none-chosen-with-a-note", R.noteNeeded, res((r) => ((a2(r).options = []), (a2(r).note = "None of them."))));
valid("response", "response-many-point-requires-note-with-a-note", R.noteNeeded, res((r) => ((a2(r).options = ["o1", "o3"]), (a2(r).note = "And the inbox."))));
valid("response", "response-many-point-one-chosen", "`options` in the point's order", res((r) => (a2(r).options = ["o2"])));
valid("response", "response-note-white-space-at-its-ends", "a reader does not refuse a note for white space at its ends", res((r) => (a3(r).note = "\u{85} Ship it tomorrow.\u{feff}")));
valid("response", "response-overall-note-white-space-at-its-ends", "a reader does not refuse a note for white space at its ends", res((r) => (r.note = "\u{3000}Thanks.\n")));
valid("response", "response-overall-note-only-white-space", "an overall note need not say anything", res((r) => (r.note = " \t ")));
valid("response", "response-unknown-fields", "unknown fields are ignored", res((r) => ((r.sentFrom = "iPad"), (a1(r).seen = true))));

invalid("response", "response-note-missing", R.required("note"), res((r) => delete r.note));
invalid("response", "response-note-null", R.type("note", "a string"), res((r) => (r.note = null)));
invalid("response", "response-points-missing", R.required("points"), res((r) => delete r.points));
invalid("response", "response-points-an-object", R.type("points", "an array"), res((r) => (r.points = {})));
valid("response", "response-note-2000", R.length("note", "0–2,000"), res((r) => (r.note = text(2000))));
invalid("response", "response-note-2001", R.length("note", "0–2,000"), res((r) => (r.note = text(2001))));
valid("response", "response-answer-note-2000", R.length(`${P}.note`, "0–2,000"), res((r) => (a1(r).note = text(2000))));
invalid("response", "response-answer-note-2001", R.length(`${P}.note`, "0–2,000"), res((r) => (a1(r).note = text(2001))));
// A note's length is counted as it was sealed, white space at its ends included.
valid("response", "response-answer-note-1999-letters-and-a-space", R.length(`${P}.note`, "0–2,000"), res((r) => (a1(r).note = `${text(1999)} `)));
invalid("response", "response-answer-note-2000-letters-and-a-space", R.length(`${P}.note`, "0–2,000"), res((r) => (a1(r).note = `${text(2000)} `)));
invalid("response", "response-note-a-space-and-2000-letters", R.length("note", "0–2,000"), res((r) => (r.note = ` ${text(2000)}`)));

invalid("response", "response-two-answers-for-three-points", R.answersEveryPoint, res((r) => (r.points as Obj[]).pop()));
invalid("response", "response-four-answers-for-three-points", R.answersEveryPoint, res((r) => (r.points as Obj[]).push({ id: "p4", option: null, note: "More." })));
invalid("response", "response-no-answers", R.answersEveryPoint, res((r) => (r.points = [])));
invalid("response", "response-answers-out-of-order", R.answerId, res((r) => {
  (r.points as Obj[])[0] = { id: "p3", option: null, note: "Later." };
  (r.points as Obj[])[2] = { id: "p1", option: null, note: "Later." };
}));
invalid("response", "response-answer-id-repeated", R.answerId, res((r) => (a3(r).id = "p1")));
invalid("response", "response-answer-id-uppercase", R.answerId, res((r) => (a1(r).id = "P1")));
invalid("response", "response-answer-id-missing", R.required(`${P}.id`), res((r) => delete a1(r).id));
invalid("response", "response-answer-id-a-number", R.type(`${P}.id`, "a string"), res((r) => (a1(r).id = 1)));
invalid("response", "response-answer-not-an-object", R.isObject("points"), res((r) => ((r.points as Json[])[2] = "Ship it tomorrow.")));
invalid("response", "response-answer-note-missing", R.required(`${P}.note`), res((r) => delete a1(r).note));
invalid("response", "response-answer-note-null", R.type(`${P}.note`, "a string"), res((r) => (a1(r).note = null)));

invalid("response", "response-one-point-option-missing", R.optionOnOne, res((r) => delete a1(r).option));
invalid("response", "response-free-text-point-option-missing", R.optionOnOne, res((r) => delete a3(r).option));
invalid("response", "response-one-point-option-a-number", R.type(`${P}.option`, "null or a string"), res((r) => (a1(r).option = 1)));
invalid("response", "response-one-point-unknown-option", R.knownOption, res((r) => (a1(r).option = "o9")));
invalid("response", "response-one-point-option-uppercase", R.knownOption, res((r) => (a1(r).option = "O1")));
invalid("response", "response-free-text-point-with-an-option", R.knownOption, res((r) => (a3(r).option = "o1")));
invalid("response", "response-one-point-with-options-too", R.noOptionsOnOne, res((r) => (a1(r).options = ["o1"])));
invalid("response", "response-one-point-with-options-null", R.noOptionsOnOne, res((r) => (a1(r).options = null)));

invalid("response", "response-many-point-options-missing", R.optionsOnMany, res((r) => delete a2(r).options));
invalid("response", "response-many-point-options-null", R.type(`${P}.options`, "an array of strings"), res((r) => (a2(r).options = null)));
invalid("response", "response-many-point-options-a-string", R.type(`${P}.options`, "an array of strings"), res((r) => (a2(r).options = "o1")));
// The same with a note, so a reader that read them as no options would accept them: only these rules refuse them.
const NONE_OF_THEM = "None of them.";
invalid("response", "response-many-point-options-missing-with-a-note", R.optionsOnMany, res((r) => (delete a2(r).options, (a2(r).note = NONE_OF_THEM))));
invalid("response", "response-many-point-options-null-with-a-note", R.type(`${P}.options`, "an array of strings"), res((r) => ((a2(r).options = null), (a2(r).note = NONE_OF_THEM))));
invalid("response", "response-many-point-options-a-string-with-a-note", R.type(`${P}.options`, "an array of strings"), res((r) => ((a2(r).options = "o1"), (a2(r).note = NONE_OF_THEM))));
invalid("response", "response-many-point-options-holding-a-number", R.type(`${P}.options`, "an array of strings"), res((r) => (a2(r).options = [1])));
invalid("response", "response-many-point-unknown-option", R.knownOptions, res((r) => (a2(r).options = ["o1", "o4"])));
invalid("response", "response-many-point-option-twice", R.optionsOnce, res((r) => (a2(r).options = ["o1", "o1"])));
invalid("response", "response-many-point-options-out-of-order", R.optionsInOrder, res((r) => (a2(r).options = ["o2", "o1"])));
invalid("response", "response-many-point-with-option-too", R.noOptionOnMany, res((r) => (a2(r).option = "o1")));
invalid("response", "response-many-point-with-option-null", R.noOptionOnMany, res((r) => (a2(r).option = null)));

// A needed note must not be empty, and that is all a reader asks: only the app's writer asks that it says something.
invalid("response", "response-one-point-nothing-chosen-no-note", R.leftToOverallNote, res((r) => (a1(r).option = null)));
invalid("response", "response-requires-note-without-a-note", R.noteNeeded, res((r) => (a1(r).option = "o2")));
invalid("response", "response-many-point-none-chosen-no-note", R.leftToOverallNote, res((r) => (a2(r).options = [])));
invalid("response", "response-many-point-requires-note-without-a-note", R.noteNeeded, res((r) => (a2(r).options = ["o3"])));
// Any option chosen that requires a note needs it, not only the first chosen.
invalid("response", "response-many-point-requires-note-chosen-second-without-a-note", R.noteNeeded, res((r) => (a2(r).options = ["o1", "o3"])));
invalid("response", "response-free-text-point-no-note", R.leftToOverallNote, res((r) => (a3(r).note = "")));
valid("response", "response-one-point-nothing-chosen-note-only-u00a0", R.noteNeeded, res((r) => ((a1(r).option = null), (a1(r).note = "\u{a0}"))));
valid("response", "response-requires-note-note-only-u2028", R.noteNeeded, res((r) => ((a1(r).option = "o2"), (a1(r).note = "\u{2028}"))));
valid("response", "response-many-point-requires-note-note-only-a-space", R.noteNeeded, res((r) => ((a2(r).options = ["o3"]), (a2(r).note = " "))));
valid("response", "response-free-text-point-note-only-a-space", R.noteNeeded, res((r) => (a3(r).note = " ")));
valid("response", "response-free-text-point-note-only-u0085", R.noteNeeded, res((r) => (a3(r).note = "\u{85}")));
// Today's app seals this: Swift's .whitespacesAndNewlines keeps U+FEFF, so it takes the note to say something.
valid("response", "response-free-text-point-note-only-ufeff", R.noteNeeded, res((r) => (a3(r).note = "\u{feff}")));
valid("response", "response-free-text-point-note-only-white-space", R.noteNeeded, res((r) => (a3(r).note = " \t\u{3000}")));

// A point left to the overall note chooses no option and has an empty note; the response's own note must not be
// empty, and that is all a reader asks of it. content-valid has a one point, a many point and one with no options.
const OVERALL = "Hold all of this until the release is out.";
const leftAll = (change: (r: Obj) => void = () => {}) =>
  changed(
    {
      note: OVERALL,
      points: [
        { id: "p1", option: null, note: "" },
        { id: "p2", options: [], note: "" },
        { id: "p3", option: null, note: "" },
      ],
    } as Obj,
    change,
  );
// p1 left, the others answered; and p2 left, the others answered.
const leftOne = (change: (r: Obj) => void = () => {}) =>
  changed(res((r) => ((r.note = OVERALL), (a1(r).option = null), (a2(r).options = ["o2"]), (a3(r).note = "After the release."))), change);
const leftMany = (change: (r: Obj) => void = () => {}) =>
  changed(res((r) => ((r.note = OVERALL), (a2(r).options = []), (a3(r).note = "After the release."))), change);
valid("response", "response-every-point-left-to-the-overall-note", R.leftToOverallNote, leftAll());
valid("response", "response-one-point-left-to-the-overall-note-others-answered", R.leftToOverallNote, leftOne());
valid("response", "response-many-point-left-to-the-overall-note-others-answered", R.leftToOverallNote, leftMany());
invalid("response", "response-one-point-left-overall-note-empty", R.leftToOverallNote, leftOne((r) => (r.note = "")));
invalid("response", "response-many-point-left-overall-note-empty", R.leftToOverallNote, leftMany((r) => (r.note = "")));
invalid("response", "response-every-point-left-overall-note-empty", R.leftToOverallNote, leftAll((r) => (r.note = "")));
// A reader asks only that the overall note is not empty: the app's writer asks that it says something.
valid("response", "response-every-point-left-overall-note-only-a-space", R.leftToOverallNote, leftAll((r) => (r.note = " ")));
// Choosing an option that requires a note is not leaving the point: its own note is still needed.
invalid("response", "response-left-but-chooses-a-requires-note-option", R.noteNeeded, leftAll((r) => (a1(r).option = "o2")));
invalid("response", "response-left-but-many-point-chooses-a-requires-note-option", R.noteNeeded, leftAll((r) => (a2(r).options = ["o3"])));
invalid("response", "response-left-point-note-missing", R.required(`${P}.note`), leftAll((r) => delete a1(r).note));

// Ten options on a one point and on a many point, so `o10` is chosen and ordered by its position,
// not compared as text: as text, "o10" sorts before "o2".
const TEN = "content-ten-options-on-a-one-and-a-many-point";
valid("content", TEN, R.optionIds, changed(content(), (c) => ((p1(c).options = options(10)), (point(c, 1).options = options(10)))));
const ten = (change: (r: Obj) => void) => changed(changed(response(), (r) => (a2(r).options = ["o2", "o10"])), change);
add("response", "response-ten-options-many-point-o2-and-o10", true, R.optionsInOrder, ten(() => {}), TEN);
add("response", "response-ten-options-many-point-o10-before-o2", false, R.optionsInOrder, ten((r) => (a2(r).options = ["o10", "o2"])), TEN);
add("response", "response-ten-options-one-point-o10", true, R.knownOption, ten((r) => (a1(r).option = "o10")), TEN);
invalid("response", "response-trailing-comma", R.grammar, JSON.stringify(response()).replace(/\]\}$/, ",]}"));

// A response to a brief of a newer spec version is never accepted, whatever it holds.
const NEWER = "newer-spec-only-the-kept-fields";
add("response", "response-to-a-newer-spec-brief", false, R.newerResponse, { note: "", points: [{ id: "p1", option: null, note: "Yes." }] }, NEWER);
add("response", "response-to-a-newer-spec-brief-an-empty-object", false, R.newerResponse, {}, NEWER);
// Read by spec 1's rules against a newer content's empty `points`, this would answer every point:
// only the rule that a newer brief's response is never accepted refuses it.
add("response", "response-to-a-newer-spec-brief-no-points", false, R.newerResponse, { note: "", points: [] }, NEWER);
// The exact bytes of response-valid: refused only because the brief it answers is of a newer spec version.
add("response", "response-valid-to-a-newer-spec-brief", false, R.newerResponse, response(), NEWER_VALID);

// ---------------------------------------------------------------- outcomes and cancellations

invalid("outcome", "outcome-text-missing", R.required("text"), {});
invalid("outcome", "outcome-text-null", R.type("text", "a string"), outcome(null));
invalid("outcome", "outcome-text-a-number", R.type("text", "a string"), outcome(5));
invalid("outcome", "outcome-text-empty", R.length("text", "1–2,000"), outcome(""));
valid("outcome", "outcome-text-2000", R.length("text", "1–2,000"), outcome(text(2000)));
invalid("outcome", "outcome-text-2001", R.length("text", "1–2,000"), outcome(text(2001)));
valid("outcome", "outcome-text-1", R.length("text", "1–2,000"), outcome(text(1)));
valid("outcome", "outcome-unknown-field", "unknown fields are ignored", { text: "Merged.", commit: "4c1d2e9" });

invalid("cancellation", "cancellation-reason-missing", R.required("reason"), {});
invalid("cancellation", "cancellation-reason-a-number", R.type("reason", "null or a string"), cancellation(5));
invalid("cancellation", "cancellation-reason-empty", R.length("reason", "1–300"), cancellation(""));
valid("cancellation", "cancellation-reason-300", R.length("reason", "1–300"), cancellation(text(300)));
invalid("cancellation", "cancellation-reason-301", R.length("reason", "1–300"), cancellation(text(301)));
valid("cancellation", "cancellation-reason-1", R.length("reason", "1–300"), cancellation(text(1)));

// ---------------------------------------------------------------- the file

export function validationCases() {
  const names = new Set<string>();
  for (const entry of cases) {
    assert.match(entry.name, /^[a-z0-9]+(-[a-z0-9]+)*$/, entry.name);
    assert.ok(!names.has(entry.name), `two cases are named ${entry.name}`);
    names.add(entry.name);
  }
  const contents = new Set(cases.filter((entry) => entry.type === "content" && entry.valid).map((entry) => entry.name));
  for (const entry of cases) if (entry.type === "response") assert.ok(contents.has(entry.brief!), `${entry.name} answers a valid content case`);
  return { spec: 1, cases };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(OUT, JSON.stringify(validationCases(), null, 2) + "\n");
  console.log(`Wrote ${OUT}`);
}
