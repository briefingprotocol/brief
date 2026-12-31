// The readers of spec/format.md's Plaintexts (src/plaintext.ts, src/strict-json.ts): every case in
// vectors/validation/cases.json, which the app's reader is tested against too; what the strict JSON
// scan does with inputs built to exhaust it; and the writer against its own reader.
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { Meta } from "../src/api.ts";
import { CONTENT_SPEC, CryptoError, openOwnBrief } from "../src/crypto.ts";
import { CliError } from "../src/errors.ts";
import { makeCredential, newKeyId, newRoot, newServerToken } from "../src/crypto-device.ts";
import { ENTRIES, WRITES, entryFor, written, type Entry } from "../src/changelog.ts";
import { readCancellation, readContent, readOutcome, readResponse, readsDecisions } from "../src/plaintext.ts";
import { sendBrief, type BriefPoster } from "../src/post.ts";
import { StrictJsonError, parseStrictJson } from "../src/strict-json.ts";
import { checkCancelReason, checkOutcomeText } from "../src/validate.ts";
import { needsUpgrade, requestSpec } from "./stub-server.ts";

const VECTORS = new URL("../../vectors/", import.meta.url);
const BRIEFS = new URL("briefs/", VECTORS);

// The spec's 26 scalars of white space (Text), as code points, so none is in this file raw.
const WHITE_SPACE = [
  ...range(0x09, 0x0d), 0x20, 0x85, 0xa0, 0x1680, ...range(0x2000, 0x200a), 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
];

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

interface Case {
  name: string;
  type: "content" | "response" | "outcome" | "cancellation";
  plaintext: string;
  brief?: string;
  valid: boolean;
  rule: string;
}

// Whether the CLI's reader for the case's type accepts its bytes: a response against the content case it names.
function accepts(entry: Case, byName: Map<string, Case>): boolean {
  const bytes = Buffer.from(entry.plaintext, "base64");
  try {
    if (entry.type === "content") readContent(bytes);
    else if (entry.type === "outcome") readOutcome(bytes);
    else if (entry.type === "cancellation") readCancellation(bytes);
    else readResponse(bytes, readContent(Buffer.from(byName.get(entry.brief!)!.plaintext, "base64")));
    return true;
  } catch (err) {
    if (err instanceof CryptoError && err.refusal === "plaintext") return false;
    throw err;
  }
}

describe("the validation cases", () => {
  test("the CLI's readers give every case in cases.json its verdict", () => {
    const { cases } = JSON.parse(readFileSync(new URL("validation/cases.json", VECTORS), "utf8")) as { cases: Case[] };
    assert.ok(cases.length > 400);
    const byName = new Map(cases.map((entry) => [entry.name, entry]));
    const wrong = cases
      .filter((entry) => accepts(entry, byName) !== entry.valid)
      .map((entry) => `${entry.name}: ${entry.valid ? "refused" : "accepted"} (${entry.rule})`);
    assert.deepEqual(wrong, []);
  });
});

describe("a brief's date", () => {
  interface Dates {
    entries: string[];
    content: { name: string; plaintext: string; valid: boolean; decision?: string; rule: string }[];
    responses: { name: string; brief: string; plaintext: string; valid: boolean; rule: string }[];
    changelog: (Entry & { spec: number })[];
    resolve: { protocol: string | null; decision: string; rule: string }[];
    writes: { implements: string; protocol: string }[];
    requests: {
      name: string;
      headers: Record<string, string>;
      spec: number | null;
      storeBriefSpec1: string;
      storeBriefSpec2: string;
      answerBriefSpec2: string;
      rule: string;
    }[];
  }
  const dates = JSON.parse(readFileSync(new URL("validation/dates.json", VECTORS), "utf8")) as Dates;

  // What the reader makes of a content: refused, or the entry it is read under, `unsupported`, or `newer-spec`.
  function decision(plaintext: Buffer): string {
    let content;
    try {
      content = readContent(plaintext);
    } catch (err) {
      if (err instanceof CryptoError && err.refusal === "plaintext") return "refused";
      throw err;
    }
    if (content.spec > CONTENT_SPEC) return "newer-spec";
    if (!readsDecisions(content)) return "unsupported";
    // Which entry is the reader's to say only when there are several: its `protocol`, as entryFor reads it.
    const { protocol } = parseStrictJson(plaintext) as { protocol?: unknown };
    return entryFor(protocol) ?? "entryFor disagrees with the reader";
  }

  test("the cases are for exactly the entries this CLI implements", () => {
    assert.deepEqual(dates.entries, ENTRIES.map((entry) => entry.date));
    assert.equal(WRITES, written(ENTRIES));
  });

  test("the reader gives every content case its verdict and its decision, and every response case its verdict", () => {
    assert.ok(dates.content.length > 40);
    const wrong = dates.content
      .filter((entry) => decision(Buffer.from(entry.plaintext, "base64")) !== (entry.valid ? entry.decision : "refused"))
      .map((entry) => `${entry.name}: ${decision(Buffer.from(entry.plaintext, "base64"))} (${entry.rule})`);
    assert.deepEqual(wrong, []);

    const byName = new Map(dates.content.map((entry) => [entry.name, entry]));
    for (const entry of dates.responses) {
      const content = readContent(Buffer.from(byName.get(entry.brief)!.plaintext, "base64"));
      let accepted = true;
      try {
        readResponse(Buffer.from(entry.plaintext, "base64"), content);
      } catch (err) {
        if (!(err instanceof CryptoError && err.refusal === "plaintext")) throw err;
        accepted = false;
      }
      assert.equal(accepted, entry.valid, `${entry.name} (${entry.rule})`);
    }
  });

  test("an unsupported date leaves a content its kept fields alone, as a newer spec version does", () => {
    const later = dates.content.find((entry) => entry.decision === "unsupported")!;
    const content = readContent(Buffer.from(later.plaintext, "base64"));
    assert.deepEqual([content.body, content.branch, content.points, content.unsupportedDate], ["", null, [], true]);
    assert.ok(content.title.length > 0);
  });

  test("finds the entry a date is read under, and the date a writer writes, in a made-up changelog", () => {
    for (const entry of dates.resolve) {
      const protocol = entry.protocol === null ? undefined : JSON.parse(entry.protocol);
      assert.equal(entryFor(protocol, dates.changelog) ?? "unsupported", entry.decision, `${entry.protocol} (${entry.rule})`);
    }
    for (const entry of dates.writes) {
      assert.equal(written(dates.changelog.filter((known) => known.date <= entry.implements)), entry.protocol, entry.implements);
    }
  });

  // The stub relay stands in for a real one in the CLI's tests, so it is held to the same cases a relay is.
  test("the stub relay reads the version header and decides 426 as the request cases say", () => {
    assert.ok(dates.requests.length > 10);
    for (const entry of dates.requests) {
      const req = { headers: Object.fromEntries(Object.entries(entry.headers).map(([name, value]) => [name.toLowerCase(), value])) };
      const verdict = (briefSpec: number) => (needsUpgrade(req, briefSpec) ? "426" : "stored");
      assert.deepEqual(
        [requestSpec(req), verdict(1), verdict(2), verdict(2)],
        [entry.spec, entry.storeBriefSpec1, entry.storeBriefSpec2, entry.answerBriefSpec2],
        `${entry.name} (${entry.rule})`,
      );
    }
  });
});

describe("the strict JSON scan", () => {
  const MEGABYTE = 1024 * 1024;
  // Refused, quickly, by a StrictJsonError: never a stack overflow, a hang or a parse.
  const refusedQuickly = (text: string) => {
    const started = performance.now();
    assert.throws(() => parseStrictJson(Buffer.from(text, "utf8")), StrictJsonError);
    assert.ok(performance.now() - started < 1000, `${Math.round(performance.now() - started)} ms`);
  };

  test("a megabyte of brackets, of a number and of nested keys is refused quickly", () => {
    refusedQuickly("[".repeat(MEGABYTE));
    refusedQuickly(`{"text":"Done.","n":${"9".repeat(MEGABYTE)}}`);
    refusedQuickly(`{"text":"Done.","n":1${"0".repeat(MEGABYTE)}}`);
    refusedQuickly('{"a":'.repeat(MEGABYTE / 5) + "1" + "}".repeat(MEGABYTE / 5));
    refusedQuickly(`{${'"a":{'.repeat(MEGABYTE / 5)}`);
  });

  test("the plaintext is an object: any other value is refused, however well it is written", () => {
    for (const text of ["[]", "null", "42", '"Done."', "true", ' [{"text":"Done."}]']) {
      assert.throws(() => parseStrictJson(Buffer.from(text)), StrictJsonError, text);
    }
    assert.deepEqual(parseStrictJson(Buffer.from(' \n{"text":"Done."}\t')), { text: "Done." });
  });

  test("a high surrogate escape followed by an escape that is not a low one is refused, in a field or key nobody reads too", () => {
    for (const text of ['{"text":"Done.","extra":"\\ud83d\\u0041"}', '{"text":"Done.","\\ud83d\\ud83d":1}', '{"text":"Done.","extra":"\\uD83D\\uD83D"}']) {
      assert.throws(() => parseStrictJson(Buffer.from(text)), StrictJsonError, text);
      assert.throws(() => readOutcome(Buffer.from(text)), CryptoError, text);
    }
    assert.equal(readOutcome(Buffer.from('{"text":"Done.","extra":"\\ud83d\\ude00"}')), "Done.");
  });

  test("a megabyte of members, keys and strings is read in full", () => {
    const members = Array.from({ length: 50_000 }, (_, i) => `"k${i}":${i}`).join(",");
    assert.equal(Object.keys(parseStrictJson(Buffer.from(`{${members}}`)) as object).length, 50_000);
    const escapes = 170_000; // a megabyte of \u00e9
    assert.equal((parseStrictJson(Buffer.from(`{"text":"${"\\u00e9".repeat(escapes)}"}`)) as { text: string }).text, "\u00e9".repeat(escapes));
    // The same megabyte with one duplicate key at its very end.
    assert.throws(() => parseStrictJson(Buffer.from(`{${members},"k0":0}`)), StrictJsonError);
  });
});

describe("the writer and its own reader", () => {
  // sendBrief's server: uploads get fresh ids, and the brief record is kept to be opened.
  type TestPoster = BriefPoster & { uploaded: number; stored?: { id: string; record: Uint8Array } };
  function poster(): TestPoster {
    const credential = makeCredential(newRoot(), newKeyId(), newServerToken());
    const server: TestPoster = {
      server: { url: "http://localhost", name: "the test server" },
      credential,
      uploaded: 0,
      async uploadRecord() {
        return `up_${String(++server.uploaded).padStart(12, "0")}`;
      },
      async storeBrief(id, record) {
        server.stored = { id, record };
        const at = "2026-12-02T10:00:00Z";
        const environment = { keyId: credential.keyId, name: "test", nameTag: "" };
        return { id, status: "waiting", spec: 1, environment, createdAt: at, answeredAt: null, pickedUpAt: null, doneAt: null, cancelledAt: null, outcomeAt: null } satisfies Meta;
      },
    };
    return server;
  }

  async function sealedAndRead(input: unknown, baseDir: string) {
    const server = poster();
    const brief = await sendBrief(server, input, baseDir);
    const content = readContent(openOwnBrief(server.credential, server.stored!.id, server.stored!.record));
    assert.deepEqual(content.points, brief.points);
    return content;
  }

  test("new-brief.json, sealed, is a brief its reader accepts", async () => {
    const input = JSON.parse(readFileSync(new URL("new-brief.json", BRIEFS), "utf8"));
    const content = await sealedAndRead(input, new URL(".", BRIEFS).pathname);
    assert.equal(content.title, input.title);
  });

  test("every brief declares the date of the newest entry that changed the decision rules, right after its spec version", async () => {
    const server = poster();
    await sendBrief(server, JSON.parse(readFileSync(new URL("new-brief.json", BRIEFS), "utf8")), new URL(".", BRIEFS).pathname);
    const plaintext = openOwnBrief(server.credential, server.stored!.id, server.stored!.record);
    assert.ok(plaintext.toString("utf8").startsWith(`{"spec":1,"protocol":${JSON.stringify(WRITES)},"title":`));
    assert.ok(readsDecisions(readContent(plaintext)));
  });

  test("a brief at every limit is accepted once sealed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "briefingroom-writer-"));
    copyFileSync(new URL("shots/walls-diagram.png", BRIEFS), join(dir, "a.png"));
    const s = (n: number) => "x".repeat(n);
    await sealedAndRead(
      {
        title: s(120),
        body: s(2000),
        repo: s(80),
        branch: s(80),
        agent: s(80),
        points: Array.from({ length: 10 }, (_, p) => ({
          title: s(160),
          tag: s(40),
          tagColor: "blue",
          body: s(6000),
          images: p < 2 ? Array.from({ length: 10 }, () => ({ path: "a.png", caption: s(80) })) : [],
          select: p % 2 ? "many" : "one",
          options: Array.from({ length: 10 }, (_, i) => ({ label: s(79) + i, description: s(300), details: s(4000), recommended: i === 0 || p % 2 === 1 })),
        })),
      },
      dir,
    );
    rmSync(dir, { recursive: true, force: true });
  });

  test("each scalar of white space the spec lists, at both ends of every trimmed field, is trimmed into a brief its reader accepts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "briefingroom-writer-"));
    try {
      assert.equal(WHITE_SPACE.length, 26);
      for (const scalar of WHITE_SPACE) {
        const padded = (text: string) => `${String.fromCodePoint(scalar)}${text}${String.fromCodePoint(scalar)}`;
        const content = await sealedAndRead(
          {
            title: padded("Ship it?"),
            repo: padded("gallery-web"),
            branch: padded(""),
            agent: padded("Claude Code"),
            points: [{ title: padded("Merge?"), tag: padded("Low"), options: [{ label: padded("Yes") }, { label: padded("Yes, but") }] }],
          },
          dir,
        );
        assert.deepEqual(
          [content.title, content.repo, content.branch, content.agent, content.points[0].title, content.points[0].tag, content.points[0].options[0].label],
          ["Ship it?", "gallery-web", null, "Claude Code", "Merge?", "Low", "Yes"],
          `U+${scalar.toString(16).padStart(4, "0")}`,
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an image of more than 50,000,000 pixels is refused before anything is sent, one of exactly that many is not", async () => {
    const dir = mkdtempSync(join(tmpdir(), "briefingroom-writer-"));
    // A PNG's signature and header chunk alone: enough for its type and dimensions to be read.
    const png = (width: number, height: number) => {
      const header = Buffer.alloc(13);
      header.writeUInt32BE(width, 0);
      header.writeUInt32BE(height, 4);
      header.set([8, 2, 0, 0, 0], 8);
      return Buffer.concat([Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"), header, Buffer.alloc(4)]);
    };
    writeFileSync(join(dir, "wide.png"), png(3561, 14041));
    writeFileSync(join(dir, "exact.png"), png(10000, 5000));
    const brief = (...paths: string[]) => ({ title: "Look", points: [{ title: "This one?", images: paths.map((path) => ({ path })) }] });
    // A valid image first, so a writer that uploaded each image as it checked it would be seen to.
    const server = poster();
    await assert.rejects(sendBrief(server, brief("exact.png", "wide.png"), dir), (err) => err instanceof CliError && /`points\[0\]\.images\[1\]\.path` is wide\.png, which is over 50,000,000 pixels/.test(err.message));
    assert.deepEqual([server.uploaded, server.stored], [0, undefined]);
    const content = await sealedAndRead(brief("exact.png"), dir);
    assert.deepEqual([content.points[0].images[0].width, content.points[0].images[0].height], [10000, 5000]);
    rmSync(dir, { recursive: true, force: true });
  });

  test("an outcome and a cancel reason the writer accepts are ones the reader accepts", () => {
    const json = (value: object) => Buffer.from(JSON.stringify(value), "utf8");
    const text = checkOutcomeText("\u0085Merged as 4c1d2e9.\ufeff");
    assert.equal(readOutcome(json({ text })), "Merged as 4c1d2e9.");
    for (const given of ["\u0085", " They answered in the session.\u0085", undefined, ""]) {
      const reason = checkCancelReason(given);
      assert.equal(readCancellation(json({ reason })), reason);
    }
    assert.equal(checkCancelReason("\u0085"), null);
  });
});

// Raw invisible characters in source come back whenever a tool normalises a file: a line separator
// becomes a line break, a no-break space a space, a zero-width space nothing, and a test of any of
// them quietly tests nothing. Every such character is written as an escape.
describe("the CLI's own source", () => {
  test("holds no raw white space but space, tab and line feed, and no raw control or format character", () => {
    const walk = (dir: URL): URL[] =>
      readdirSync(dir).flatMap((name) => {
        const path = new URL(name, dir);
        if (statSync(path).isDirectory()) return walk(new URL(`${name}/`, dir));
        // An image is bytes, not source: the welcome brief's demo images.
        return name.endsWith(".png") ? [] : [path];
      });
    const control = (code: number) => code < 0x20 || (code >= 0x7f && code <= 0x9f);
    // Unicode's format characters (Cf): zero-width ones, the soft hyphen, the bidirectional marks.
    const format = /\p{Cf}/u;
    const found: string[] = [];
    for (const dir of ["src/", "test/", "scripts/"]) {
      for (const file of walk(new URL(`../${dir}`, import.meta.url))) {
        readFileSync(file, "utf8").split("\n").forEach((line, i) => {
          for (const scalar of line) {
            const code = scalar.codePointAt(0)!;
            if (code === 0x20 || code === 0x09) continue;
            if (WHITE_SPACE.includes(code) || control(code) || format.test(scalar)) found.push(`${dir}${file.pathname.split(`/${dir}`).pop()}:${i + 1} U+${code.toString(16).padStart(4, "0")}`);
          }
        });
      }
    }
    assert.deepEqual(found, []);
  });
});
