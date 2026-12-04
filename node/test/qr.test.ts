// The pairing code as brief pair draws it, read back by an independent decoder (jsQR): every link
// of the vectors, the shortest link of version 1 and the longest, come back exactly, with the full
// quiet zone and with the narrower one a short terminal gets.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { DEFAULT_API_URL } from "../src/config.ts";
import { pairingLink, pairingPayload } from "../src/crypto.ts";
import { NARROW_QUIET_ZONE, QUIET_ZONE, drawQr, qrSize } from "../src/qr.ts";
import { modulesOf, scan as decode } from "./scan.ts";

const pairing = JSON.parse(readFileSync(new URL("../../vectors/crypto/pairing.json", import.meta.url), "utf8"));

const shortest = pairingLink(pairingPayload(Buffer.alloc(32, 7), Buffer.alloc(16), "h", "a"));
const longest = pairing.links.find((link: { case: string }) => link.case === "longest").text;

describe("the pairing code", () => {
  for (const quietZone of [QUIET_ZONE, NARROW_QUIET_ZONE]) {
    test(`with a quiet zone of ${quietZone}: the shortest and the longest link of version 1 scan back to exactly the link`, () => {
      assert.equal(shortest.length, 99);
      assert.equal(longest.length, pairing.maxLinkLength);
      for (const link of [shortest, longest]) {
        const read = decode(drawQr(link, quietZone));
        assert.ok(read, `${link.length} characters did not scan`);
        assert.equal(read.data, link);
        assert.deepEqual(read.bytes, [...Buffer.from(link, "ascii")]);
      }
    });

    test(`with a quiet zone of ${quietZone}: every link of the vectors scans back to itself`, () => {
      for (const link of pairing.links) assert.equal(decode(drawQr(link.text, quietZone))?.data, link.text, link.case);
    });

    test(`with a quiet zone of ${quietZone}: is the size qrSize says, light on every side`, () => {
      for (const link of [shortest, ...pairing.links.map((l: { text: string }) => l.text)]) {
        const lines = drawQr(link, quietZone);
        const modules = modulesOf(lines);
        const width = modules[0].length;
        // Half blocks: two rows of modules a line, so the code is about half as many lines as columns.
        assert.deepEqual(qrSize(link.length, quietZone), { columns: width, lines: lines.length });
        assert.equal(lines.length, Math.ceil(width / 2));
        for (let i = 0; i < quietZone; i++) {
          assert.ok(modules[i].every((dark) => !dark) && modules.at(-1 - i)!.every((dark) => !dark), `row ${i}`);
          assert.ok(modules.every((row) => !row[i] && !row.at(-1 - i)), `column ${i}`);
        }
      }
    });
  }

  // The borders as numbers, not the constants: a quiet zone made narrower than the standard's four, or
  // than the two a short terminal gets, must fail here. A finder pattern's dark corner sits exactly
  // inside the border, so the border is no wider either.
  test("the full quiet zone is 4 modules and the narrower one 2, on every side", () => {
    for (const [quietZone, border] of [[QUIET_ZONE, 4], [NARROW_QUIET_ZONE, 2]]) {
      for (const link of [shortest, longest]) {
        const modules = modulesOf(drawQr(link, quietZone));
        // Measured against the width: the half blocks add a light row under an odd height.
        const darkRows = modules.flatMap((row, y) => (row.some((dark) => dark) ? [y] : []));
        const darkColumns = modules[0].flatMap((_, x) => (modules.some((row) => row[x]) ? [x] : []));
        const width = modules[0].length;
        assert.equal(darkRows[0], border, `${quietZone}: top`);
        assert.equal(darkColumns[0], border, `${quietZone}: left`);
        assert.equal(width - 1 - darkColumns.at(-1)!, border, `${quietZone}: right`);
        assert.equal(width - 1 - darkRows.at(-1)!, border, `${quietZone}: bottom`);
      }
    }
  });

  test("the ordinary code fits 60 columns, and 80×26 with the narrower quiet zone and the cursor's line under it", () => {
    const ordinary = pairingLink(pairingPayload(Buffer.alloc(32), Buffer.alloc(16), DEFAULT_API_URL, "studio")).length;
    assert.ok(qrSize(ordinary).columns <= 60);
    assert.ok(qrSize(ordinary, NARROW_QUIET_ZONE).lines + 1 <= 26);
    // Which is why there is a narrower one: the full quiet zone needs more than 26 rows.
    assert.ok(qrSize(ordinary).lines + 1 > 26);
    assert.ok(qrSize(longest.length).columns > 60);
  });
});
