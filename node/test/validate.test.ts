// The brief's rules (spec/format.md, The brief): checkBrief and the small checks, and inspectImage.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { CliError } from "../src/errors.ts";
import { inspectImage } from "../src/image.ts";
import { checkBrief, checkCancelReason, checkOutcomeText, specFor } from "../src/validate.ts";

const BRIEFS = new URL("../../vectors/briefs/", import.meta.url);
const s = (n: number) => "x".repeat(n);
const point = (overrides: Record<string, unknown> = {}) => ({ title: "A point", ...overrides });
const option = (overrides: Record<string, unknown> = {}) => ({ label: "An option", ...overrides });
const minimalBrief = (overrides: Record<string, unknown> = {}) => ({ title: "Pick a colour", points: [point()], ...overrides });

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (err) {
    assert.ok(err instanceof CliError, "throws a CliError");
    return err.message;
  }
  assert.fail("expected a CliError");
}

describe("checkBrief", () => {
  test("accepts every field at its limit", () => {
    const atLimits = {
      title: s(120),
      body: s(2000),
      repo: s(80),
      branch: s(80),
      agent: s(80),
      points: Array.from({ length: 10 }, () =>
        point({
          title: s(160),
          tag: s(40),
          body: s(6000),
          images: Array.from({ length: 10 }, () => ({ path: "a.png", caption: s(80) })),
          options: Array.from({ length: 10 }, (_, i) =>
            option({ label: s(79) + i, description: s(300), details: s(4000), recommended: i === 0 }),
          ),
        }),
      ),
    };
    const checked = checkBrief(atLimits);
    assert.equal(checked.points.length, 10);
    assert.deepEqual([checked.points[9].id, checked.points[0].options[9].id], ["p10", "o10"]);
  });

  test("counts characters as a person sees them", () => {
    assert.equal(checkBrief(minimalBrief({ title: "😀".repeat(120) })).title.length, 240);
    assert.match(refusal(() => checkBrief(minimalBrief({ title: "😀".repeat(121) }))), /`title`/);
  });

  test("refuses text with half of a surrogate pair, naming the field", () => {
    const half = "Ship it \ud83d";
    for (const [field, overrides] of [
      ["title", { title: half }],
      ["branch", { branch: half }],
      ["points[0].body", { points: [point({ body: half })] }],
      ["points[0].images[0].caption", { points: [point({ images: [{ path: "a.png", caption: "\ude00" }] })] }],
      ["points[0].images[0].path", { points: [point({ images: [{ path: "shot-\ud83d.png" }] })] }],
      ["points[0].options[0].label", { points: [point({ options: [option({ label: half })] })] }],
    ] as const) {
      assert.equal(refusal(() => checkBrief(minimalBrief(overrides))), `\`${field}\`: is not well-formed Unicode: it has half of a surrogate pair.`);
    }
    assert.equal(checkBrief(minimalBrief({ title: "Ship it 🚀" })).title, "Ship it 🚀");
    assert.match(refusal(() => checkOutcomeText(half)), /^The outcome text: is not well-formed Unicode/);
    assert.match(refusal(() => checkCancelReason(half)), /^The cancel reason: is not well-formed Unicode/);
  });

  test("fills in optional fields", () => {
    const draft = checkBrief({ title: " Q ", repo: "  ", points: [point()] });
    assert.deepEqual(draft, {
      title: "Q",
      body: "",
      repo: null,
      branch: null,
      agent: null,
      points: [{ id: "p1", title: "A point", tag: null, tagColor: null, body: "", images: [], select: "one", options: [] }],
    });
  });

  test("numbers points and options by position and fills in their fields", () => {
    const draft = checkBrief({
      title: "Q",
      points: [
        point({ tagColor: "red", tag: " Low ", images: [{ path: "shots/a.png" }, { path: "b.png", caption: "After" }], options: [option({ label: "A" }), option({ label: "B", requiresNote: true })] }),
        point({ title: "Second", select: "many", options: [option({ recommended: true }), option({ label: "Other", recommended: true })] }),
      ],
    });
    assert.deepEqual(draft.points.map((p) => p.id), ["p1", "p2"]);
    assert.deepEqual(draft.points[0].options, [
      { id: "o1", label: "A", description: "", recommended: false, requiresNote: false, details: "" },
      { id: "o2", label: "B", description: "", recommended: false, requiresNote: true, details: "" },
    ]);
    assert.deepEqual(draft.points[0].images, [
      { path: "shots/a.png", caption: "" },
      { path: "b.png", caption: "After" },
    ]);
    assert.equal(draft.points[0].tag, "Low");
    assert.equal(draft.points[0].tagColor, "red");
    assert.deepEqual(draft.points[1].options.map((o) => o.id), ["o1", "o2"]);
    assert.equal(draft.points[1].select, "many");
  });

  const refused: [string, Record<string, unknown>][] = [
    ["title", { title: "" }],
    ["title", { title: "   " }],
    ["title", { title: s(121) }],
    ["body", { body: s(2001) }],
    ["repo", { repo: s(81) }],
    ["points", { points: [] }],
    ["points", { points: Array.from({ length: 11 }, () => point()) }],
    ["points[0].title", { points: [point({ title: s(161) })] }],
    ["points[0].title", { points: [point({ title: "two\nlines" })] }],
    ["points[0].title", { points: [{}] }],
    ["points[0].tag", { points: [point({ tag: s(41) })] }],
    ["points[0].tagColor", { points: [point({ tag: "UI change", tagColor: "purple" })] }],
    ["points[0].tagColor", { points: [point({ tagColor: "Orange" })] }],
    ["points[0].body", { points: [point({ body: s(6001) })] }],
    ["points[0].images", { points: [point({ images: Array.from({ length: 11 }, () => ({ path: "a.png" })) })] }],
    ["points[0].images[0].caption", { points: [point({ images: [{ path: "a.png", caption: s(81) }] })] }],
    ["points[0].images[0].path", { points: [point({ images: [{ caption: "No file" }] })] }],
    ["points[0].images[0].upload", { points: [point({ images: [{ path: "a.png", upload: "up_x" }] })] }],
    ["points[0].options", { points: [point({ options: Array.from({ length: 11 }, (_, i) => option({ label: `Option ${i}` })) })] }],
    ["points[0].options", { points: [point({ options: [option({ recommended: true }), option({ label: "B", recommended: true })] })] }],
    ["points[0].select", { points: [point({ select: "several" })] }],
    ["points[0].select", { points: [point({ select: "many" })] }],
    ["points[0].options[1].label", { points: [point({ options: [option(), option({ label: s(81) })] })] }],
    ["points[0].options[1].label", { points: [point({ options: [option({ label: "Fix now" }), option({ label: "fix NOW" })] })] }],
    ["points[0].options[0].label", { points: [point({ options: [option({ label: "a\u2028b" })] })] }],
    ["points[0].options[0].description", { points: [point({ options: [option({ description: s(301) })] })] }],
    ["points[0].options[0].details", { points: [point({ options: [option({ details: s(4001) })] })] }],
    ["points[0].options[0].recommended", { points: [point({ options: [option({ recommended: "yes" })] })] }],
    ["status", { status: "done" }],
    // The CLI writes the brief's date itself, as it does its spec version.
    ["protocol", { protocol: "2000-01-01" }],
    // Reserved for a later entry of the changelog, and the x- prefix, are unknown fields in a brief file.
    ["parentId", { parentId: "br_00000000000000000000" }],
    ["x-sketch", { points: [point({ "x-sketch": "a board" })] }],
  ];
  for (const [field, overrides] of refused) {
    test(`refuses a bad ${field} with a message naming it`, () => {
      assert.ok(refusal(() => checkBrief(minimalBrief(overrides))).includes(field));
    });
  }

  test("holds a point title and a label to one line by the spec's seven line breaks, and trims by its list of white space", () => {
    for (const lineBreak of ["\n", "\u000b", "\u000c", "\r", "\u0085", "\u2028", "\u2029"]) {
      assert.equal(refusal(() => checkBrief(minimalBrief({ points: [point({ title: `Merge${lineBreak}now` })] }))), "`points[0].title`: must be on one line.");
      assert.equal(
        refusal(() => checkBrief(minimalBrief({ points: [point({ options: [option({ label: `Merge${lineBreak}now` })] })] }))),
        "`points[0].options[0].label`: must be on one line.",
      );
    }
    // A tab and a no-break space are white space but no line break.
    assert.equal(checkBrief(minimalBrief({ points: [point({ title: "Merge\tnow\u00a0please" })] })).points[0].title, "Merge\tnow\u00a0please");
    // JavaScript's trim() keeps U+0085, which the spec's list holds; U+200B is not white space.
    const draft = checkBrief(minimalBrief({ title: "\u0085Ship it\u0085", repo: "\u0085", points: [point({ title: "\u200bMerge" })] }));
    assert.deepEqual([draft.title, draft.repo, draft.points[0].title], ["Ship it", null, "\u200bMerge"]);
    assert.equal(checkOutcomeText("\u0085Done\u0085"), "Done");
    assert.equal(checkCancelReason("\u0085"), null);
  });

  test("keeps an unknown field's name out of the log", () => {
    for (const [input, logMessage] of [
      [minimalBrief({ secret: 1 }), "The brief has an unknown field."],
      [minimalBrief({ points: [point({ secret: 1 })] }), "The brief has an unknown field in `points[0]`."],
    ] as const) {
      try {
        checkBrief(input);
        assert.fail("expected a refusal");
      } catch (err) {
        assert.ok(err instanceof CliError);
        assert.match(err.message, /secret/);
        assert.equal(err.logMessage, logMessage);
      }
    }
  });

  test("words its messages as the server did", () => {
    assert.equal(refusal(() => checkBrief(minimalBrief({ title: "" }))), "`title` must not be empty.");
    assert.equal(refusal(() => checkBrief(minimalBrief({ body: s(2001) }))), "`body` must be at most 2000 characters.");
    assert.equal(refusal(() => checkBrief(minimalBrief({ points: [] }))), "`points` must have at least 1 item.");
    assert.equal(refusal(() => checkBrief(minimalBrief({ points: [{}] }))), "`points[0].title` is required.");
    assert.equal(refusal(() => checkBrief(minimalBrief({ status: "done" }))), "Unknown field `status`.");
    assert.equal(refusal(() => checkBrief("nope")), "The brief must be a JSON object.");
    assert.equal(
      refusal(() => checkBrief(minimalBrief({ points: [point({ tagColor: "purple" })] }))),
      "`points[0].tagColor`: must be one of gray, red, orange, yellow, green, blue",
    );
  });

  test("accepts the new brief fixture", () => {
    const brief = JSON.parse(readFileSync(new URL("new-brief.json", BRIEFS), "utf8"));
    const draft = checkBrief(brief);
    assert.equal(draft.points.length, brief.points.length);
    assert.equal(draft.points[0].options[0].id, "o1");
  });
});

describe("specFor", () => {
  test("is 1 for every brief today", () => {
    assert.equal(specFor(checkBrief(minimalBrief())), 1);
  });
});

describe("checkOutcomeText", () => {
  test("keeps 1 to 2,000 characters, trimmed", () => {
    assert.equal(checkOutcomeText("  Merged. "), "Merged.");
    assert.equal(checkOutcomeText("😀".repeat(2000)).length, 4000);
    assert.match(refusal(() => checkOutcomeText("")), /The outcome text/);
    assert.match(refusal(() => checkOutcomeText("   ")), /The outcome text/);
    assert.match(refusal(() => checkOutcomeText("😀".repeat(2001))), /The outcome text must be at most 2000 characters/);
  });
});

describe("checkCancelReason", () => {
  test("is null when none was given, and at most 300 characters", () => {
    assert.equal(checkCancelReason(undefined), null);
    assert.equal(checkCancelReason("  "), null);
    assert.equal(checkCancelReason(" They answered. "), "They answered.");
    assert.equal(checkCancelReason(s(300)), s(300));
    assert.match(refusal(() => checkCancelReason(s(301))), /The cancel reason must be at most 300 characters/);
  });
});

describe("inspectImage", () => {
  const shot = (name: string) => new Uint8Array(readFileSync(new URL(`shots/${name}`, BRIEFS)));
  const tinyGif = () => {
    const bytes = new Uint8Array(32);
    bytes.set(new TextEncoder().encode("GIF89a"));
    bytes.set([3, 0, 2, 0], 6);
    return bytes;
  };

  // The smallest JPEG image-size reads: a start-of-frame of `height` x `width`, with an EXIF
  // block holding the orientation (image-size needs it to read the file).
  const jpeg = (height: number, width: number, orientation = 1) => {
    const tiff = [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0];
    const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
    const app1 = [0xff, 0xe1, (exif.length + 2) >> 8, (exif.length + 2) & 255, ...exif];
    const sof = [0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
    return new Uint8Array([0xff, 0xd8, ...app1, ...sof, 0xff, 0xd9]);
  };

  test("reads a GIF's type and size from its bytes", () => {
    assert.deepEqual(inspectImage(tinyGif()), { type: "image/gif", width: 3, height: 2 });
  });

  test("detects a JPEG and a WebP", () => {
    assert.deepEqual(inspectImage(jpeg(20, 30)), { type: "image/jpeg", width: 30, height: 20 });
    // RIFF header, then a lossy "VP8 " chunk whose frame header holds 3 x 2.
    const webp = new Uint8Array([
      ...[..."RIFF"].map((c) => c.charCodeAt(0)), 22, 0, 0, 0, ...[..."WEBPVP8 "].map((c) => c.charCodeAt(0)),
      10, 0, 0, 0, 0, 0, 0, 0x9d, 0x01, 0x2a, 3, 0, 2, 0,
    ]);
    assert.deepEqual(inspectImage(webp), { type: "image/webp", width: 3, height: 2 });
  });

  test("swaps width and height for an EXIF orientation of 5 to 8, which rotate the image, and for no other", () => {
    for (const orientation of [5, 6, 7, 8]) assert.deepEqual(inspectImage(jpeg(20, 30, orientation)), { type: "image/jpeg", width: 20, height: 30 }, `${orientation}`);
    for (const orientation of [1, 4, 9, 200]) assert.deepEqual(inspectImage(jpeg(20, 30, orientation)), { type: "image/jpeg", width: 30, height: 20 }, `${orientation}`);
  });

  test("reads the fixture screenshots as PNGs", () => {
    for (const name of ["person-after-phone.png", "person-after-desktop.png", "person-before-phone.png", "walls-diagram.png"]) {
      const image = inspectImage(shot(name));
      assert.equal(image?.type, "image/png", name);
      assert.ok(image!.width > 0 && image!.height > 0, name);
    }
  });

  test("refuses what is not one of the four types", () => {
    assert.equal(inspectImage(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>")), null);
    assert.equal(inspectImage(new Uint8Array(0)), null);
    assert.equal(inspectImage(new Uint8Array(40)), null);
  });
});
