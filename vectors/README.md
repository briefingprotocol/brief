# Vectors

Shared test data for every implementation of the Briefing Protocol. Each implementation in this repository reads these files in its tests. They are worked values for [the spec](../spec), and each README links the part of it its files test.

| Directory | What it holds |
|---|---|
| [`relay/`](relay/) | Example responses to the [phone poll](../spec/relay.md#phone), written by hand: `poll.json` an initial one, all seven markers `null`, and `poll-later.json` one after changes, with all seven as strings and a field the relay added under an `x-` key, which a client ignores. |
| [`crypto/`](crypto/) | Encryption: every key derived from a fixed root, the credential, one record of each type, records that must be refused, records sealed by the iOS app, pairing a computer and linking a device by QR code, and the X-Wing KEM vectors with the cases the Rust core and the app must refuse. See its [README](crypto/README.md). |
| [`validation/`](validation/) | What a reader checks of a decrypted plaintext (`cases.json`, each case with its verdict), which entry of the changelog a brief is read under and how the version header is read (`dates.json`), and real image files with the verdict the app gives each after decrypting it (`images/`). See its [README](validation/README.md). |
| [`sharing/`](sharing/) | [Sharing](../spec/sharing.md): the worked examples (every key, statement and record of an owner sharing a brief with a peer, from two fixed roots and the brief in `crypto/`), the same derivations from a second implementation, records one implementation wrote for another to open, and 831 judged cases, each refused at a stated procedure, kind and step, left pending, or accepted. See its [README](sharing/README.md). |
| [`briefs/`](briefs/) | Example briefs. `new-brief.json` is a brief file as an agent writes it for `brief post`, with the screenshots it attaches in `shots/`; the tests post it, seal it and read it back. `brief-waiting.json`, `brief-many.json` and `brief-done.json` are the brief object `brief show --json` prints, in three states. |

Every key here is a test vector, derived from a root that is published in `crypto/keys.json`, or for sharing's second inbox in `sharing/examples.json`. Nothing made from them may ever hold a real brief.

The vectors are written by scripts in [`../node/scripts`](../node/scripts), except the two files in `relay/`, `validation/dates.json` (made once from `validation/cases.json` and changed by hand), `crypto/xwing-kem.json` (the X-Wing draft's Appendix C, with derived fields written by the Rust core's tests; see [`../rust`](../rust)), `crypto/from-swift.json` (written by the iOS app's tests), `sharing/` (written by the tests of an implementation of sharing that is not in this repository; see its [README](sharing/README.md)) and `validation/images/` (written by `validation/images/make.mjs`). The Node tests check that each committed file is what its script writes.
