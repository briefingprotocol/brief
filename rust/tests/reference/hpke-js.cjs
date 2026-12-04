// Comparison only. Resolve the pinned probe library from the caller's test installation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { XWing } = require(require.resolve('@hpke/hybridkem-x-wing', { paths: [process.cwd()] }));
const vectors = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../vectors/crypto/xwing-kem.json')));
const bytes = hex => Uint8Array.from(Buffer.from(hex, 'hex'));

async function main() {
  const kem = new XWing();
  const keys = await kem.generateKeyPairDerand(bytes(vectors.draft[0].seed));
  const decap = ct => kem.decap({ recipientKey: keys.privateKey, enc: bytes(ct) });
  assert.equal(Buffer.from(await decap(vectors.draft[0].ct)).toString('hex'), vectors.draft[0].ss);
  assert.ok(vectors.lowOrder.length);
  for (const v of [...vectors.lowOrder, ...vectors.acceptedNoncanonical]) {
    let secret;
    try {
      secret = await decap(v.ct);
    } catch (error) {
      assert.equal(error.name, 'DecapError', v.name);
      assert.equal(v.hpkeJsDecap, false, v.name);
      console.log(v.name, 'rejected', error.name);
      continue;
    }
    assert.equal(Buffer.from(secret).toString('hex'), v.ss, v.name);
    assert.equal(v.hpkeJsDecap, true, v.name);
    console.log(v.name, 'accepted');
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
