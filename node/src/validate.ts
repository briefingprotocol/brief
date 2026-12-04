import { z } from "zod";
import { CliError } from "./errors.ts";
import { COUNTS, SELECTS, TEXT, pointProblem, textProblem, type Select, type TextRule } from "./plaintext.ts";
import { trim } from "./text.ts";

// The rules of spec/format.md (The brief: Rules and Limits), checked before anything is encrypted
// because the server can't read a brief. Pure: no network, no files. The rules a reader checks too
// are plaintext.ts's, so what the CLI seals is what its readers, and the app's, accept; only the
// writer's own differences (unknown fields, a tagColor outside the six, labels that differ only by
// case) are here alone.

export const TAG_COLORS = ["gray", "red", "orange", "yellow", "green", "blue"] as const;
export type TagColor = (typeof TAG_COLORS)[number];

export interface ImageDraft {
  path: string;
  caption: string;
}
export interface OptionDraft {
  id: string;
  label: string;
  description: string;
  recommended: boolean;
  requiresNote: boolean;
  details: string;
}
export interface PointDraft {
  id: string;
  title: string;
  tag: string | null;
  tagColor: TagColor | null;
  body: string;
  images: ImageDraft[];
  select: Select;
  options: OptionDraft[];
}
export interface BriefDraft {
  title: string;
  body: string;
  repo: string | null;
  branch: string | null;
  agent: string | null;
  points: PointDraft[];
}

/**
 * A string field, by its rule in plaintext.ts, which the readers check too: trimmed first by the
 * spec's list of white space when the rule says it is trimmed, then its length counted in
 * scalars (an emoji counts once; zod's own min and max count UTF-16 units) and its line breaks. Half
 * of a surrogate pair is a string to JavaScript but not Unicode text, and the phone refuses a whole
 * record that has one, so the brief would never show.
 */
function text(rule: TextRule) {
  return z
    .string()
    .transform((value) => (rule.trimmed ? trim(value) : value))
    .superRefine((value, ctx) => {
      switch (textProblem(value, rule)) {
        case "not well-formed":
          ctx.addIssue({ code: "custom", message: "is not well-formed Unicode: it has half of a surrogate pair.", input: value });
          break;
        case "too short":
          ctx.addIssue({ code: "too_small", origin: "string", minimum: rule.min, inclusive: true, input: value });
          break;
        case "too long":
          ctx.addIssue({ code: "too_big", origin: "string", maximum: rule.max, inclusive: true, input: value });
          break;
        // The CLI prints point titles and option labels one to a line for the agent, so a line break
        // in one would read as the start of the next answer.
        case "not one line":
          ctx.addIssue({ code: "custom", message: "must be on one line.", input: value });
          break;
      }
    });
}

const optionalText = (rule: TextRule) => text(rule).nullish();
// Short labels where an empty string, or one of white space alone, means "not given".
const optionalLabel = (rule: TextRule) =>
  text({ ...rule, min: 0 })
    .nullish()
    .transform((value) => value || null);

const imageInput = z.strictObject({
  // Checked before the file is looked up: the file system would read half a surrogate pair as
  // U+FFFD, and so open a file of another name.
  path: text({ min: 0, max: Infinity }),
  caption: optionalText(TEXT.caption),
});

const optionInput = z.strictObject({
  label: text(TEXT.label),
  description: optionalText(TEXT.description),
  recommended: z.boolean().nullish(),
  requiresNote: z.boolean().nullish(),
  details: optionalText(TEXT.details),
});

const pointInput = z
  .strictObject({
    title: text(TEXT.pointTitle),
    tag: optionalLabel(TEXT.tag),
    tagColor: z.enum(TAG_COLORS, { error: `must be one of ${TAG_COLORS.join(", ")}` }).nullish(),
    body: optionalText(TEXT.pointBody),
    images: z.array(imageInput).max(COUNTS.images.max).nullish(),
    select: z.enum(SELECTS, { error: `must be one of ${SELECTS.join(", ")}` }).nullish(),
    options: z.array(optionInput).max(COUNTS.options.max).nullish(),
  })
  .superRefine((point, ctx) => {
    const options = point.options ?? [];
    const problem = pointProblem({ select: point.select ?? "one", options: options.map((option) => ({ ...option, recommended: option.recommended ?? false })) });
    // Several recommendations only make sense where several options can be chosen.
    if (problem === "recommended") {
      ctx.addIssue({ code: "custom", message: 'at most one option can be recommended, unless `select` is "many".', path: ["options"], input: point });
    }
    // With nothing to tick, a free-text question would need `options` to be answered.
    if (problem === "no options") ctx.addIssue({ code: "custom", message: 'is "many", so the point needs options.', path: ["select"], input: point });
    // The agent reads the answer by label, so two options with one label could not be told apart. Labels
    // that differ only by case are refused too, as help to the agent writing them, though a reader
    // only refuses labels that are the same scalar for scalar (the spec's Writing and reading).
    const seen = new Set<string>();
    options.forEach((option, i) => {
      const key = option.label.toLowerCase();
      if (seen.has(key)) ctx.addIssue({ code: "custom", message: "repeats an earlier option's label.", path: ["options", i, "label"], input: point });
      seen.add(key);
    });
  });

const briefInput = z.strictObject({
  title: text(TEXT.title),
  body: optionalText(TEXT.body),
  repo: optionalLabel(TEXT.origin),
  branch: optionalLabel(TEXT.origin),
  agent: optionalLabel(TEXT.origin),
  points: z.array(pointInput).min(COUNTS.points.min).max(COUNTS.points.max),
});

// The brief as the agent wrote it, after the CLI has filled repo, branch and agent. Returns the
// content of the spec's Plaintexts without `spec`, points numbered p1.. and options o1..,
// every field filled in, and each image still { path, caption } for the caller to replace once
// it is uploaded. Throws CliError naming the field.
export function checkBrief(input: unknown): BriefDraft {
  const brief = parse(briefInput, input);
  return {
    title: brief.title,
    body: brief.body ?? "",
    repo: brief.repo,
    branch: brief.branch,
    agent: brief.agent,
    points: brief.points.map((point, p) => ({
      id: `p${p + 1}`,
      title: point.title,
      tag: point.tag,
      tagColor: point.tagColor ?? null,
      body: point.body ?? "",
      images: (point.images ?? []).map((image) => ({ path: image.path, caption: image.caption ?? "" })),
      select: point.select ?? "one",
      options: (point.options ?? []).map((option, o) => ({
        id: `o${o + 1}`,
        label: option.label,
        description: option.description ?? "",
        recommended: option.recommended ?? false,
        requiresNote: option.requiresNote ?? false,
        details: option.details ?? "",
      })),
    })),
  };
}

// What each spec version after the first added that a brief can use. A change that raises the
// spec version and gives briefs something new adds its line here, e.g.
// { spec: 2, usedBy: (brief) => brief.points.some((point) => ...) }.
const LATER_FEATURES: { spec: number; usedBy: (brief: BriefDraft) => boolean }[] = [];

// The lowest spec version that can express this brief. An app that speaks an older one shows it
// without its points and can't answer it, so a brief that uses nothing new stays at 1 for every app.
export function specFor(brief: BriefDraft): number {
  return Math.max(1, ...LATER_FEATURES.filter((feature) => feature.usedBy(brief)).map((feature) => feature.spec));
}

const outcomeInput = z.strictObject({ text: text(TEXT.outcome) });
const cancelInput = z.strictObject({ reason: optionalLabel(TEXT.reason) });

// An outcome's text is 1-2,000 scalars, trimmed.
export function checkOutcomeText(value: string): string {
  return parse(outcomeInput, { text: value }, { text: "The outcome text" }).text;
}

// A cancel reason is up to 300 scalars, trimmed; none given, an empty one or one of white space alone is null.
export function checkCancelReason(reason: string | undefined): string | null {
  return parse(cancelInput, { reason }, { reason: "The cancel reason" }).reason;
}

// `names` words a top-level field the way the agent knows it, for inputs that are not a brief
// (the outcome text and cancel reason are command arguments, not fields).
function parse<T extends z.ZodType>(schema: T, input: unknown, names: Record<string, string> = {}): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const message = describeIssue(issue, names);
  // The message names a field, never the agent's words, except an unknown field, which quotes
  // the agent's own key: the log keeps only where it is, and that path is the spec's own.
  const logMessage =
    issue.code === "unrecognized_keys"
      ? `The brief has an unknown field${issue.path.length ? ` in \`${fieldPath(issue.path)}\`` : ""}.`
      : message;
  throw new CliError(message, { logMessage });
}

function fieldPath(path: readonly PropertyKey[]): string {
  return path
    .map((part, i) => (typeof part === "number" ? `[${part}]` : i === 0 ? String(part) : `.${String(part)}`))
    .join("");
}

function describeIssue(issue: z.core.$ZodIssue, names: Record<string, string>): string {
  const field = fieldPath(issue.path);
  const subject = names[field] ?? (field ? `\`${field}\`` : "The brief");
  switch (issue.code) {
    case "invalid_type":
      // zod reports a missing key as an invalid type whose input was undefined.
      return issue.message.endsWith("received undefined")
        ? `${subject} is required.`
        : `${subject} must be ${field ? article(issue.expected) : "a JSON object"}.`;
    case "too_big":
      return issue.origin === "array"
        ? `${subject} must have at most ${issue.maximum} ${plural(issue.maximum, "item")}.`
        : `${subject} must be at most ${issue.maximum} characters.`;
    case "too_small":
      if (issue.origin === "array") {
        return `${subject} must have at least ${issue.minimum} ${plural(issue.minimum, "item")}.`;
      }
      return issue.minimum === 1
        ? `${subject} must not be empty.`
        : `${subject} must be at least ${issue.minimum} characters.`;
    case "unrecognized_keys": {
      const keys = issue.keys.map((key) => `\`${fieldPath([...issue.path, key])}\``).join(", ");
      return `Unknown ${plural(issue.keys.length, "field")} ${keys}.`;
    }
    default:
      return `${subject}: ${issue.message}`;
  }
}

function article(type: string): string {
  if (type === "object") return "an object";
  if (type === "array") return "an array";
  return `a ${type}`;
}

function plural(n: number | bigint, word: string): string {
  return Number(n) === 1 ? word : `${word}s`;
}
