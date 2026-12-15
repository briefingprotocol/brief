// The brief as spec/format.md's "The brief" defines it: put together from the server's
// metadata and the records the CLI opened. What --json prints, and the text agents read.
import { printable } from "./text.ts";
import type { ImageType, Select } from "./plaintext.ts";

export interface Option {
  id: string;
  label: string;
  description: string;
  recommended: boolean;
  requiresNote: boolean;
  details: string;
}

export interface Image {
  // The upload that holds the image record, and that record's SHA-256.
  id: string;
  sha256: string;
  type: ImageType;
  width: number;
  height: number;
  bytes: number;
  caption: string;
}

export interface Point {
  id: string;
  title: string;
  tag: string | null;
  // A writer writes one of validate.ts's TAG_COLORS or null; a reader accepts any string.
  tagColor: string | null;
  body: string;
  images: Image[];
  // "many": the user may choose several options, and the answer has `options`.
  select: Select;
  options: Option[];
}

// What the brief record holds, but its `protocol`, which send.ts writes and plaintext.ts reads.
export interface Content {
  spec: number;
  title: string;
  body: string;
  repo: string | null;
  branch: string | null;
  agent: string | null;
  points: Point[];
  // Set by the reader alone, when the brief's date is one this CLI does not support: then body,
  // branch and points are left empty, as for a newer spec version (plaintext.ts, readsDecisions).
  unsupportedDate?: true;
}

// `option` on a point with select "one", `options` on one with select "many".
export interface PointAnswer {
  id: string;
  option?: string | null;
  options?: string[];
  note: string;
}

export interface BriefResponse {
  note: string;
  points: PointAnswer[];
}

export type Status = "waiting" | "answered" | "done" | "cancelled";

// What list shows for a status this CLI does not know, which a later spec version may add: one fixed
// word, never the server's text.
export const UNKNOWN_STATUS = "unknown";

export interface Brief {
  id: string;
  status: Status;
  // The lowest spec version that can express the brief.
  spec: number;
  title: string;
  body: string;
  repo: string | null;
  branch: string | null;
  agent: string | null;
  // The name this computer saved when it was paired by QR code, the one the person confirmed on the
  // phone. Absent when it has none: the server's name for it is never printed, since the CLI holds
  // no key that can check its tag.
  environment?: string;
  createdAt: string;
  answeredAt: string | null;
  pickedUpAt: string | null;
  doneAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  points: Point[];
  response: BriefResponse | null;
  outcome: string | null;
}

// What list prints: it opens only the brief record, so there is no response, outcome or reason.
export type ListedBrief = Omit<Brief, "response" | "outcome" | "cancelReason" | "status"> & { status: Status | typeof UNKNOWN_STATUS };

// A row of list: the brief, and whether this CLI reads its decisions, which `--json` does not print.
export interface ListedRow {
  brief: ListedBrief;
  readable: boolean;
}

// Continuation lines of a multi-line note line up under its first line.
function labelled(label: string, text: string): string {
  const prefix = `   ${label}: `;
  return prefix + text.split("\n").join("\n" + " ".repeat(prefix.length));
}

export function formatAnswer(brief: Brief): string {
  const response = brief.response;
  if (!response) throw new Error(`Brief ${brief.id} has no response`);
  const lines = [`Brief ${brief.id} answered.`, ""];

  brief.points.forEach((point, i) => {
    const answer = response.points.find((a) => a.id === point.id);
    lines.push(`${i + 1}. ${point.title}`);
    if (isLeftToOverallNote(answer)) {
      // Its answer is the overall note, printed below; it has no note of its own.
      lines.push("   Decision: left to your overall note");
      return;
    }
    // A point with no options is a free-text question: its note is the whole answer.
    if (point.options.length > 0) {
      const chosen = point.options.filter((o) => (answer?.options ?? [answer?.option]).includes(o.id));
      // The id ties the decision to the option as posted, even if the agent has lost the brief.
      const labels = chosen.map((o) => `[${o.id}] ${o.label}${o.recommended ? " (your recommendation)" : ""}`);
      if (labels.length === 0) {
        lines.push("   Decision: none of your options");
      } else if (point.select === "many") {
        // One option a line: a label may itself contain commas.
        lines.push("   Decision:", ...labels.map((label) => `   - ${label}`));
      } else {
        lines.push(`   Decision: ${labels[0]}`);
      }
    }
    if (answer?.note) lines.push(labelled("Note", answer.note));
  });

  if (response.note) lines.push("", `Overall note: ${response.note}`);
  lines.push("");
  // Reading the answer already marks the brief done, so the outcome is optional.
  if (brief.outcome) {
    lines.push(`Outcome you reported: ${brief.outcome}`);
  } else {
    lines.push(`To tell them what you did (optional): brief done ${brief.id} "<what you did>"`);
  }
  return lines.join("\n");
}

// No option chosen and no note: the reader accepts that only with an overall note, which answers for it.
function isLeftToOverallNote(answer: PointAnswer | undefined): boolean {
  return answer !== undefined && answer.note === "" && !answer.option && !answer.options?.length;
}

// Only what the opened cancellation shows: no answer was looked for, so nothing is said of one.
export function formatCancelled(brief: Brief): string {
  const reason = brief.cancelReason ? `: ${brief.cancelReason}` : ".";
  return `Brief ${brief.id} was cancelled${reason}`;
}

export function formatWaiting(brief: Brief, now = new Date()): string {
  const lines = [
    `Brief ${brief.id} is waiting for an answer (posted ${ago(brief.createdAt, now)}).`,
    "",
    brief.title,
    "",
  ];
  brief.points.forEach((point, i) => lines.push(`${i + 1}. ${point.title}`));
  return lines.join("\n");
}

export function formatList(listed: ListedRow[], now = new Date()): string {
  if (listed.length === 0) return "No briefs yet.";
  // Escaped before the columns are measured, so a control character in a repo can't shift them.
  const rows = listed.map(({ brief: b, readable }) => [
    b.id,
    b.status,
    ago(b.createdAt, now),
    printable(b.repo ?? ""),
    printable(readable ? b.title : `${b.title} (this CLI is too old to read the rest)`),
  ]);
  const widths = [0, 1, 2, 3].map((col) => Math.max(...rows.map((r) => r[col].length)));
  return rows.map((r) => r.map((cell, col) => (col < 4 ? cell.padEnd(widths[col]) : cell)).join("  ")).join("\n");
}

export function ago(iso: string, now = new Date()): string {
  const seconds = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}
