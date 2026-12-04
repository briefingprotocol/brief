// vectors/crypto/from-swift.json: records the iOS app's crypto module sealed (a brief, its image,
// an outcome and two cancellations from its stand-in environment, an answer from its phone side, a
// credential sealed to a pairing link),
// opened here with the CLI's module. The other direction of the vectors in crypto.test.ts.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import {
  briefKeys,
  openAnswer,
  openCancellation,
  openOutcome,
  openOwnBrief,
  openSealedCredential,
  pairingId,
  pairingKeyHash,
  pairingLink,
  pairingPayload,
  pairingSealInfo,
  parseCredential,
} from "../src/crypto.ts";
import { openBrief, openImage } from "../src/crypto-device.ts";
import { readCancellation, readContent, readOutcome, readResponse } from "../src/plaintext.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../vectors/crypto/${name}`, import.meta.url), "utf8"));
const bytes = (hex: string) => Buffer.from(hex, "hex");
const json = (entry: { plaintext: string }) => JSON.parse(bytes(entry.plaintext).toString("utf8"));

describe("records sealed by the iOS app", () => {
  const keys = fixture("keys.json");
  const swift = fixture("from-swift.json");
  const root = bytes(keys.root);
  const credential = parseCredential(keys.environments[0].credential.text);
  const { keyId, briefId } = swift;

  test("are for the first environment and brief id of keys.json, and hash as listed", () => {
    assert.equal(keyId, keys.environments[0].keyId);
    assert.equal(briefId, keys.environments[0].briefs[0].briefId);
    for (const name of ["brief", "image", "answer", "outcome", "cancellation", "cancellationWithoutReason"]) {
      assert.equal(createHash("sha256").update(bytes(swift[name].record)).digest("hex"), swift[name].sha256, name);
    }
    assert.equal(swift.answer.namedHash, swift.brief.sha256);
    assert.equal(swift.outcome.namedHash, swift.answer.sha256);
  });

  test("each opens with the CLI's module to its plaintext", async () => {
    const opened = await openBrief(root, keyId, briefId, bytes(swift.brief.record));
    assert.deepEqual(opened.content, json(swift.brief));
    assert.equal(opened.recordHash.toString("hex"), swift.brief.sha256);
    assert.deepEqual(readContent(openOwnBrief(credential, briefId, bytes(swift.brief.record))), json(swift.brief));

    const [image] = (opened.content as { points: { images: { sha256: string; bytes: number }[] }[] }).points[0].images;
    assert.equal(image.sha256, swift.image.sha256);
    assert.equal(openImage(opened.keys, bytes(swift.image.record), image.sha256).toString("hex"), swift.image.plaintext);
    assert.equal(bytes(swift.image.plaintext).length, image.bytes);

    // The environment reads the phone's answer with the brief key it derives, as `wait` does.
    const keysFromCredential = briefKeys(credential, briefId);
    assert.deepEqual(readResponse(openAnswer(keysFromCredential, bytes(swift.answer.record), opened.recordHash), opened.content), json(swift.answer));
    assert.equal(readOutcome(openOutcome(opened.keys, bytes(swift.outcome.record), bytes(swift.answer.sha256))), json(swift.outcome).text);
    assert.equal(readCancellation(openCancellation(opened.keys, bytes(swift.cancellation.record))), json(swift.cancellation).reason);
    assert.equal(readCancellation(openCancellation(opened.keys, bytes(swift.cancellationWithoutReason.record))), null);
  });

  // The direction pairing by QR code uses: the phone seals, `brief pair` opens. The payload, the
  // pairing id and the info are all the CLI's own, made from the link's key, server and name, so a
  // difference in how either side builds them fails here, not on a phone.
  test("a credential the app sealed to a pairing link opens with the CLI's module", async () => {
    const link = fixture("pairing.json").links.find((entry: { case: string }) => entry.case === swift.pairing.link);
    assert.ok(link, `pairing.json has no link "${swift.pairing.link}"`);
    const publicKey = bytes(link.oneTimeKey.publicKey);
    const payload = pairingPayload(pairingKeyHash(publicKey), bytes(link.codeSecret), link.server, link.name);
    assert.equal(pairingLink(payload), swift.pairing.text);
    assert.equal(pairingId(publicKey), swift.pairing.pairingId);
    assert.equal(pairingSealInfo(payload).toString("hex"), swift.pairing.info);

    const opened = await openSealedCredential(swift.pairing.sealedCredential, swift.pairing.codeTag, bytes(link.oneTimeKey.privateKey), payload);
    assert.equal(swift.pairing.plaintext, keys.environments[0].credential.bytes);
    assert.deepEqual(opened, parseCredential(`bpk1_${bytes(swift.pairing.plaintext).toString("base64url")}`));
    assert.deepEqual(opened, credential);
  });
});
