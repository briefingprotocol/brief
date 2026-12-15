// What a content, a response, an outcome or a cancellation holds (spec/format.md, Plaintexts), as
// a reader checks it after decrypting: the strict JSON rules (strict-json.ts), then every field. The
// rules a writer checks too are defined here once, as data and small functions, and validate.ts
// builds the brief file's checks from them; the four places writing and reading differ (Writing and
// reading) are the only rules either side has of its own. A plaintext that breaks any rule is refused
// as a record that did not open, in the CLI's own words: which rule it broke is not said.
import type { BriefResponse, Content, Image, Option, Point, PointAnswer } from "./brief.ts";
import { entryFor } from "./changelog.ts";
import { CONTENT_SPEC, CryptoError, MAX_IMAGE_BYTES } from "./crypto.ts";
import { StrictJsonError, parseStrictJson } from "./strict-json.ts";
import { isOneLine, isTrimmed, isWellFormed, scalarLength } from "./text.ts";

// ---- The rules both sides check

/** A string field's rule: its length in scalars, and whether it is trimmed and one line. */
export interface TextRule {
  min: number;
  max: number;
  trimmed?: boolean;
  oneLine?: boolean;
}

/** The Limits table, with what Rules and Content add to each field. */
export const TEXT = {
  title: { min: 1, max: 120, trimmed: true },
  body: { min: 0, max: 2000 },
  // repo, branch and agent
  origin: { min: 1, max: 80, trimmed: true },
  pointTitle: { min: 1, max: 160, trimmed: true, oneLine: true },
  tag: { min: 1, max: 40, trimmed: true },
  pointBody: { min: 0, max: 6000 },
  caption: { min: 0, max: 80 },
  label: { min: 1, max: 80, trimmed: true, oneLine: true },
  description: { min: 0, max: 300 },
  details: { min: 0, max: 4000 },
  // A note is never refused for white space at its ends: it is counted as it was sealed.
  note: { min: 0, max: 2000 },
  outcome: { min: 1, max: 2000, trimmed: true },
  reason: { min: 1, max: 300, trimmed: true },
} as const satisfies Record<string, TextRule>;

export const COUNTS = {
  points: { min: 1, max: 10 },
  images: { min: 0, max: 10 },
  options: { min: 0, max: 10 },
} as const;

// The writer reads an image's type with image.ts, by the image library's name for it in this one
// map, and a point's select with validate.ts, from the same lists the reader uses.
export const IMAGE_TYPE_BY_NAME = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif" } as const;
export type ImageType = (typeof IMAGE_TYPE_BY_NAME)[keyof typeof IMAGE_TYPE_BY_NAME];
export const IMAGE_TYPES: readonly ImageType[] = Object.values(IMAGE_TYPE_BY_NAME);
export const SELECTS = ["one", "many"] as const;
export type Select = (typeof SELECTS)[number];
export const MAX_IMAGE_PIXELS = 50_000_000;

const UPLOAD_ID = /^up_[a-z0-9]{12}$/;

/** An upload id's form: the writer takes only one from the server, and a reader only one in a content. */
export function isUploadId(value: unknown): value is string {
  return typeof value === "string" && UPLOAD_ID.test(value);
}

export type TextProblem = "not well-formed" | "too short" | "too long" | "not trimmed" | "not one line";

/** What, if anything, a string breaks of its field's rule. */
export function textProblem(value: string, rule: TextRule): TextProblem | undefined {
  if (!isWellFormed(value)) return "not well-formed";
  const length = scalarLength(value);
  if (length < rule.min) return "too short";
  if (length > rule.max) return "too long";
  if (rule.trimmed && !isTrimmed(value)) return "not trimmed";
  if (rule.oneLine && !isOneLine(value)) return "not one line";
  return undefined;
}

export type PointProblem = "recommended" | "no options" | "same label";

/**
 * What, if anything, a point breaks of the rules about its options: at most one recommended unless it
 * chooses many, at least one when it does, and no two labels the same scalar for scalar. The CLI
 * also refuses labels that differ only by case in a brief file, which is not a rule a reader checks.
 */
export function pointProblem(point: { select: string; options: readonly { label: string; recommended: boolean }[] }): PointProblem | undefined {
  if (point.select === "one" && point.options.filter((option) => option.recommended).length > 1) return "recommended";
  if (point.select === "many" && point.options.length === 0) return "no options";
  if (new Set(point.options.map((option) => option.label)).size !== point.options.length) return "same label";
  return undefined;
}

/** Whether an image of these dimensions is within the limit, worked out without passing 2^53. */
export function pixelsWithin(width: number, height: number): boolean {
  return width >= 1 && height >= 1 && width <= MAX_IMAGE_PIXELS && height <= MAX_IMAGE_PIXELS && width * height <= MAX_IMAGE_PIXELS;
}

// ---- Reading

// Thrown inside a reader and turned into the CryptoError of its type, in the CLI's words.
class Refused extends Error {}
const refuse = (): never => {
  throw new Refused();
};

type Obj = Record<string, unknown>;

function object(value: unknown): Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Obj) : refuse();
}

// A field must be present: its key in the object, whatever the value. Own keys only, so a key such
// as `__proto__` or `toString` is a field like any other.
function field(from: Obj, key: string): unknown {
  return Object.hasOwn(from, key) ? from[key] : refuse();
}

function text(from: Obj, key: string, rule: TextRule): string {
  const value = field(from, key);
  return typeof value === "string" && textProblem(value, rule) === undefined ? value : refuse();
}

function nullableText(from: Obj, key: string, rule: TextRule): string | null {
  return field(from, key) === null ? null : text(from, key, rule);
}

function array(from: Obj, key: string, { min, max }: { min: number; max: number }): unknown[] {
  const value = field(from, key);
  return Array.isArray(value) && value.length >= min && value.length <= max ? value : refuse();
}

// Strict JSON has already made every number a whole number from 0 to 2^53 - 1.
function number(from: Obj, key: string, min: number, max: number): number {
  const value = field(from, key);
  return typeof value === "number" && value >= min && value <= max ? value : refuse();
}

function boolean(from: Obj, key: string): boolean {
  const value = field(from, key);
  return typeof value === "boolean" ? value : refuse();
}

function reading<T>(bytes: Uint8Array, message: string, read: (value: unknown) => T): T {
  try {
    return read(parseStrictJson(bytes));
  } catch (err) {
    if (err instanceof Refused || err instanceof StrictJsonError) throw new CryptoError("plaintext", message);
    throw err;
  }
}

const SHA256 = /^[0-9a-f]{64}$/;

/**
 * The content of a brief record. A brief of a newer spec version than this CLI's is read from the fields
 * every spec version keeps alone (its `spec` above CONTENT_SPEC says so), with no body, branch or
 * points, since what they hold may mean something this CLI doesn't know. So is a brief of this spec
 * version whose date this CLI does not support, once every rule of its spec version has passed: its
 * `protocol` never makes a content refused, only unread (`unsupportedDate`).
 */
export function readContent(plaintext: Uint8Array): Content {
  return reading(plaintext, "That brief record does not hold a brief.", (value): Content => {
    const content = object(value);
    const spec = number(content, "spec", 1, Number.MAX_SAFE_INTEGER);
    const title = text(content, "title", TEXT.title);
    const repo = nullableText(content, "repo", TEXT.origin);
    const agent = nullableText(content, "agent", TEXT.origin);
    if (spec > CONTENT_SPEC) {
      if (!Array.isArray(field(content, "points"))) refuse();
      return { spec, title, body: "", repo, branch: null, agent, points: [] };
    }
    const uploads = new Set<string>();
    const points = array(content, "points", COUNTS.points).map((value, i) => readPoint(object(value), i, uploads));
    const read = { spec, title, body: text(content, "body", TEXT.body), repo, branch: nullableText(content, "branch", TEXT.origin), agent, points };
    if (entryFor(Object.hasOwn(content, "protocol") ? content.protocol : undefined) === undefined) {
      return { ...read, body: "", branch: null, points: [], unsupportedDate: true };
    }
    return read;
  });
}

/**
 * Whether this CLI reads the brief's decisions: its spec version is one this CLI speaks and its date
 * one it supports. Of any other brief it reads no answer and shows no point.
 */
export function readsDecisions(content: Content): boolean {
  return content.spec <= CONTENT_SPEC && !content.unsupportedDate;
}

function readPoint(point: Obj, index: number, uploads: Set<string>): Point {
  if (field(point, "id") !== `p${index + 1}`) refuse();
  const tagColor = field(point, "tagColor");
  if (tagColor !== null && typeof tagColor !== "string") refuse();
  const select = field(point, "select");
  if (!SELECTS.includes(select as Select)) refuse();
  const read: Point = {
    id: `p${index + 1}`,
    title: text(point, "title", TEXT.pointTitle),
    tag: nullableText(point, "tag", TEXT.tag),
    tagColor: tagColor as string | null,
    body: text(point, "body", TEXT.pointBody),
    images: array(point, "images", COUNTS.images).map((value) => readImage(object(value), uploads)),
    select: select as Select,
    options: array(point, "options", COUNTS.options).map((value, i) => readOption(object(value), i)),
  };
  if (pointProblem(read)) refuse();
  return read;
}

function readOption(option: Obj, index: number): Option {
  if (field(option, "id") !== `o${index + 1}`) refuse();
  return {
    id: `o${index + 1}`,
    label: text(option, "label", TEXT.label),
    description: text(option, "description", TEXT.description),
    recommended: boolean(option, "recommended"),
    requiresNote: boolean(option, "requiresNote"),
    details: text(option, "details", TEXT.details),
  };
}

function readImage(image: Obj, uploads: Set<string>): Image {
  // It goes into a request path (GET /uploads/:id), and each image is its own upload.
  const id = field(image, "id");
  if (!isUploadId(id) || uploads.has(id)) refuse();
  uploads.add(id as string);
  const sha256 = field(image, "sha256");
  if (typeof sha256 !== "string" || !SHA256.test(sha256)) refuse();
  const type = field(image, "type");
  if (!IMAGE_TYPES.includes(type as ImageType)) refuse();
  // Each at most the limit before they are multiplied, so the product is exact.
  const width = number(image, "width", 1, MAX_IMAGE_PIXELS);
  const height = number(image, "height", 1, MAX_IMAGE_PIXELS);
  if (!pixelsWithin(width, height)) refuse();
  return {
    id: id as string,
    sha256: sha256 as string,
    type: type as ImageType,
    width,
    height,
    bytes: number(image, "bytes", 1, MAX_IMAGE_BYTES),
    caption: text(image, "caption", TEXT.caption),
  };
}

/**
 * The response of an answer record, against the content of the brief it answers. A response to a
 * brief of a newer spec version, or of a date this CLI does not support, is never accepted, whatever
 * it holds: no rule this CLI knows says what it means.
 */
export function readResponse(plaintext: Uint8Array, content: Content): BriefResponse {
  return reading(plaintext, "That answer record does not answer this brief's points.", (value) => {
    if (!readsDecisions(content)) refuse();
    const response = object(value);
    const note = text(response, "note", TEXT.note);
    const answers = array(response, "points", { min: content.points.length, max: content.points.length });
    return { note, points: answers.map((answer, i) => readAnswer(object(answer), content.points[i], note)) };
  });
}

function readAnswer(answer: Obj, point: Point, overallNote: string): PointAnswer {
  if (field(answer, "id") !== point.id) refuse();
  const note = text(answer, "note", TEXT.note);
  const ids = point.options.map((option) => option.id);
  let chosen: string[];
  let read: PointAnswer;
  if (point.select === "many") {
    if (Object.hasOwn(answer, "option")) refuse();
    const options = field(answer, "options");
    if (!Array.isArray(options)) refuse();
    // Each an option of the point, in the point's order, so none twice.
    const at = (options as unknown[]).map((id) => (typeof id === "string" ? ids.indexOf(id) : -1));
    if (at.some((index, i) => index < 0 || (i > 0 && index <= at[i - 1]))) refuse();
    chosen = options as string[];
    read = { id: point.id, options: chosen, note };
  } else {
    if (Object.hasOwn(answer, "options")) refuse();
    const option = field(answer, "option");
    if (option !== null && !(typeof option === "string" && ids.includes(option))) refuse();
    chosen = option === null ? [] : [option as string];
    read = { id: point.id, option: option as string | null, note };
  }
  // All a reader asks of a needed note, and of the overall note a point left to it needs, is that it
  // is not empty: the app judges whether it says something.
  if (note === "") {
    if (point.options.some((option) => option.requiresNote && chosen.includes(option.id))) refuse();
    // Choosing nothing and writing nothing leaves the point to the overall note.
    if (chosen.length === 0 && overallNote === "") refuse();
  }
  return read;
}

/** The text of an outcome record. */
export function readOutcome(plaintext: Uint8Array): string {
  return reading(plaintext, "That outcome record does not hold an outcome.", (value) => text(object(value), "text", TEXT.outcome));
}

/** The reason of a cancellation record: null when none was given. */
export function readCancellation(plaintext: Uint8Array): string | null {
  return reading(plaintext, "That cancellation record does not hold a cancellation.", (value) => nullableText(object(value), "reason", TEXT.reason));
}
