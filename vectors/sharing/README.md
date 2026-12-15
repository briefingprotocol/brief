# Sharing test vectors

Worked values and judged cases for [Sharing](../../spec/sharing.md): an owner shares a waiting brief with a contact (a **share**, record type `0x06`), each person asked replies with a signed **signoff** (`0x07`), a **card slip** (`0x08`) tells the owner's other devices who was asked, and a **passed-on** record (`0x09`) carries the outcome or cancellation the owner read; around them, each inbox's published key pair, signed **profile** and **contact-book entries**, and the **invite link** with its signed invite, pending invite and acceptance. An implementation is right when it reproduces every derived value of `examples.json`, opens every record of `examples.json` and `records.json`, and gives every case of `tampered.json` its verdict. The vectors are of the changelog's first entry, [`2026-12-15`](../../spec/changelog.md#2026-12-15), of which sharing is the optional part.

All values are hex unless the field is plainly text (an id, a note, a time, a name, an origin, a link, a card's text form). The roots are public, so nothing made from them may ever hold a real brief or a real contact. The brief, its answer, outcome and cancellations are the ordinary records of [`../crypto/records.json`](../crypto/records.json), under the root, environment and brief id of [`../crypto/keys.json`](../crypto/keys.json): sharing never changes them, and `examples.json` repeats the ones it uses under `inputs`.

| File | What it is | How to use it |
|---|---|---|
| `examples.json` | The [worked examples](../../spec/sharing.md#worked-examples). `inputs`: the fixed inputs (the relay origin, the brief's ids, its record, content and key, the answer, outcome and cancellation records with their hashes, a later outcome, the device-only brief, the invite secret, filing time and expiry, and the two X-Wing encapsulation seeds). `owner` and `peer`: each root and everything derived from it ([Keys](../../spec/sharing.md#keys), [Addresses, signers and cards](../../spec/sharing.md#addresses-signers-and-cards)): the inbox's X-Wing and ML-DSA-87 seeds and public keys, the published pair, signer, address, profile key, the book keys of key versions 1, 2 and 4,294,967,295, the device-only contacts key, the contacts writer key, the pending-invite key and the card in binary and text; for the owner also the environment secret, sender key, brief key, the brief key's children, the shared key's six children and the address computed from the credential's two fields. `invite`: the secret, id, tag key, payload L, H(L), the link and the expiry. `values`: B, C, E, I, G (the peer's and the owner's all-zero one), A (the owner's and the peer's all-zero one) and S. `statements`: the eight [signed statements](../../spec/sharing.md#signatures-and-statements), each with its `bytes` and its `name`. `payloads`: the exact JSON of each record's payload ([JSON payloads](../../spec/sharing.md#json-payloads)), and `ownerSignoffResponse`, the stored answer's response as the owner's signoff carries it. `records`: the twelve example records (below), each with its whole `record` and `sha256`, the `clearPrefix`, the AES `aad`, `nonce` and `plaintext`, and as applicable the HPKE `info`, `aad`, `plaintext`, `enc` and `sealed` (a share has both), an acceptance's `macInput` and `tag`, an entry's `keyVersion`, `writerTagInput` and `writerTag`, and the signed invite's `clearPrefix` before its raw `signature`. | Reproduce every value of `owner`, `peer`, `invite`, `values`, `statements` and `payloads` from `inputs` and the two roots. Open each of `records` with the keys and context the spec gives it, get its plaintext, verify its signature, and check that SHA-256 of `record` is `sha256` and that each statement's `name` is SHA-256 of its `bytes`. Each AES step can also be reproduced: AES-256-GCM under the record's key with `nonce` and `aad` turns `plaintext` into the record's ciphertext and tag. A signature is never reproduced (below). |
| `keys.json` | The derivations from the two roots as a second implementation computed them, under `owner` and `peer`: sixteen values each. | Each value equals the one of the same name in `examples.json`. It is a convenience: a test that reads only keys can read this file. |
| `records.json` | Records an implementation wrote under the worked examples' roots, brief and payloads, with fresh randomness: every kind of record, some written twice or in sequence, and the request bodies those writes send (below). | Open each as the reader the spec names, with the inputs below, and get what was written. Nothing in it is compared byte for byte with a write of your own, except where the spec fixes the bytes: the owner's signoff payload, the passed-on payloads and commitments, and the request bodies' framing. |
| `tampered.json` | 831 cases, each an operation of a sharing implementation (below) with its input and its verdict: 683 refused at a stated procedure, kind and step, 6 left pending at a stated step, and 142 accepted with stated values in the output. | Run each case through your implementation's operation and check the verdict, as below. |

## The worked examples

The owner is `../crypto/keys.json`'s root, the environment its first, with key id `ek_7q2m9xk4t8vb3n6w1c5z0rj2h`, and the brief its first brief id, `br_8f3k2m9xq4tz5w7n1c6v`: the brief record and content are `../crypto/records.json`'s `brief`, outside `deviceOnly`. The peer's root is the 32 bytes `0x20` to `0x3f`, and the invite secret the 32 bytes `0x40` to `0x5f`. The owner invites the peer and shares the brief with it. The relay origin is `https://briefingroom.dev`. The answer sent and stored is `../crypto/records.json`'s `answer`, and the outcome its `outcome`; the answering device recorded the answer at `2026-12-10T01:10:51Z`, the peer signed off at `2026-12-10T01:10:50Z`, and the invite was filed at `2026-12-10T01:00:00Z` (`inputs.filedAt`, 1,796,864,400) with expiry 1,797,469,200, seven days later.

The twelve records are numbered: 1 the share, 2 the peer's signoff, 3 the owner's signoff, 4 the passed-on outcome (Q = 1), 5 the owner's profile, 6 the peer's profile, 7 the acceptance, 8 the card slip, 9 the owner's active entry for the peer (key version 1), 10 its tombstone (key version 0), 11 the pending invite and 12 the signed invite. So that they can be printed here, each was made with fixed randomness: record N's AES nonce is the byte N twelve times, and its ML-DSA-87 signing randomness `rnd` (FIPS 204) the byte N 32 times; the share's X-Wing encapsulation is the deterministic one of draft-11 with the 64 bytes of `../crypto/xwing-kem.json`'s `draft[0].eseed` (`inputs.shareEseed`), and the acceptance's with those bytes reversed (`inputs.acceptanceEseed`). These are inputs for the vectors only. An implementation signs and encrypts with fresh randomness, verifies the examples' signatures and opens their records, and never compares a signature or a record it makes with these.

`inputs.laterOutcomeRecord` is 200 made-up bytes, not a record: a passed-on writer only hashes the ordinary record its caller opened, so `records.json`'s second passed-on copy names it with `inputs.laterOutcomeText`. `inputs.readmission` is the entry JSON of the peer admitted again after its removal (generation 3, at `2026-12-11T09:00:00Z`), which `records.json` writes. `inputs.deviceOnlyCardSlipKey` is the card slip key under the device-only brief's key.

## The written records

`records.json` is one implementation's writes, under the worked examples' inputs, for another to open. Its `writer` names the implementation. Open them as follows, with the owner's and peer's values from `examples.json`, the owner's verified brief made from `inputs` (B, C, I and the shared key), and the clock at `inputs.filedAt` plus 3,600 seconds:

- `share`: open as the peer (the owner an active contact, with its published pair, no saved grant), and get the note `Proceed?`; `shareGrant` is the grant the writer returned. Open it too as the owner's device reading its outgoing share, with a listing of itself alone. `cardSlip`: open as the owner's device with that grant as the roster and the peer's card accepted, and get the peer's card.
- `shareDeviceOnly` and `cardSlipDeviceOnly`: the same for the device-only brief of `../crypto/records.json`, whose brief key is random rather than derived, so they open only under the key the owner actually opened; the note is 2,000 scalars of `é`.
- `peerSignoff` and `peerSignoffAgain`: the peer's signoff on `share`'s grant, written twice; `ownerSignoff` and `ownerSignoffAgain`: the owner's, of the stored answer, written twice. The owner's two are the same statement (one signoff, no conflict), and each of the peer's is served beside the owner's two. A reader of the owner's signoff gets the same A as `passedOn`.
- `passedOn` (Q = 1, the outcome), `passedOnNext` (Q = 2, the later outcome, written against `passedOn` as the head), `passedOnCancellation` (Q = 1, the cancellation, for a brief with no head) and `passedOnAgain` (Q = 3, the first outcome again, against `passedOnNext`). A writer given `passedOnNext` as the head and the later outcome as the source writes nothing.
- `ownerProfile` (n = 1, `Ana`, `A`), `ownerProfileNext` (n = 2, written over it) and `peerProfile` (n = 1, `Jo`, `J`).
- `entry` (active, generation 1, key version 1), `tombstone` (generation 2, key version 0, though the writer was given key version 2) and `readmission` (generation 3, key version 2). Opened in that order by the owner's device holding nothing at first, each is held; `entry` read again after the tombstone is refused as **stale** at step 4.
- `invite`: the owner's `link`, `signedInvite` and `pending` invite, and the peer's `acceptance`, written twice. Read the link as the peer, check the signed invite, open the pending invite as the owner, and open each acceptance as the owner, getting the peer's card.
- `bodies`: the request bodies of [Relay checks and reach](../../spec/sharing.md#relay-checks-and-reach): the share with its slip, the four passed-on writes, the invite filing, the admission of the peer with no entry before, and the re-admission replacing the tombstone.

## The cases

`tampered.json` is `{ "about", "count", "blobs", "cases" }`. `blobs` holds every byte string of 256 bytes or more that an input uses, as hex, under an id (the first 16 hex digits of its SHA-256): records, published pairs, public keys and contents recur across cases, and are written once. Each case is:

| Field | What it is |
|---|---|
| `name` | Unique: the object it is about, a slash, and what is wrong or tested, in kebab-case. |
| `op` | The operation (below). |
| `input` | The operation's input, an object with the fields the operation names. |
| `expect` | The verdict: `{ "refusal": [procedure, kind, step] }`, `{ "pending": [procedure, step] }`, or `{ "ok": value }`. |
| `state` | Optional: what a state passed in (`held`) must hold after the call. |
| `then` | Optional: a second call of the same operation after the first, whatever the first returned. |
| `covers` | The `[procedure, step]` pairs the case exercises. A refusal's own step is always among them. |

**Bytes and text.** In an input, a byte string is lowercase hex, or `{ "$blob": id }` with optional changes applied to the blob in this order: cut to `truncate` bytes, append `pad` zero bytes, XOR `0x01` into byte `flip`, then write each `[offset, byte]` of `set`. Whether a field holds bytes or text is the operation's (below): an empty byte string is `""`. An unsigned 64-bit time (`now`, `expiry`) is a string of decimal digits; other integers (`generation`, `keyVersion`, `q`, `n`) are JSON numbers. Text is compared by its UTF-8 bytes, never by canonical equivalence.

**The verdict.** A case with `refusal` must be refused, and the refusal must name exactly that procedure, [kind](../../spec/sharing.md#conventions-and-refusals) and step. "Refused with kind X at step Y of procedure P" means the reader ran P's numbered list and the first step to fail was Y, failing as X; when a step opens another object, its own procedure's kind and step are the ones reported (an acceptance's pending invite fails as `pending invite`). Step 0 is a writer's own check before it writes. A case with `pending` must neither be accepted nor refused: the reader lacks a prerequisite the spec names at that step, and keeps the object until it arrives. A case with `ok` must be accepted, and the output must hold the listed values as a subset: an object by its listed keys only (`{}` by any value), an array of objects as a set, each expected element matched by a different actual one, an array of byte strings as a set, and `"ok": null` only by an output of null (a writer that writes nothing, or an operation that returns nothing). A refusal should carry nothing of the input: a test may check that it reports only its procedure, kind and step.

**State.** Only the contact entry a device holds for an address is kept between reads: `held`, `{ "entry": ContactEntry or null, "unsupported"?: bytes }`, which `openContactEntry` updates in place, its `entry` only when it accepts, and its `unsupported` when step 3 keeps an entry of a kind or source it does not know. `state.held` is what `held` must be afterwards. After a refusal or a pending, it is the whole state: every field the step does not record is left as it came in. `unsupported` is compared exactly: absent from `state.held` means absent afterwards. `then.input` is laid over the first call's input, `held` passed on as the first call left it, and `then.expect` judged as `expect` is.

The procedures a refusal names, and where the spec numbers their steps:

| Procedure | Spec |
|---|---|
| `published pair`, `card` | [Addresses, signers and cards](../../spec/sharing.md#addresses-signers-and-cards): checking published keys; a card in binary or text, step 1 |
| `share`, `peer share` | [Share (0x06)](../../spec/sharing.md#share-0x06): a person asked opens their share; reading a share addressed to somebody else |
| `signoff` | [Signoff (0x07)](../../spec/sharing.md#signoff-0x07): opening a signoff |
| `card slip` | [Card slip (0x08)](../../spec/sharing.md#card-slip-0x08) |
| `passed-on`, `passed-on writer` | [Passed-on (0x09)](../../spec/sharing.md#passed-on-0x09): opening and writing a passed-on record |
| `profile` | [Profile](../../spec/sharing.md#profile): opening a profile |
| `contact entry` | [Contact-book entry](../../spec/sharing.md#contact-book-entry): opening one's own entry |
| `invite link`, `signed invite` | [Invite link](../../spec/sharing.md#invite-link): reading an invite link; opening a signed invite |
| `pending invite` | [Pending invite](../../spec/sharing.md#pending-invite) |
| `acceptance` | [Acceptance](../../spec/sharing.md#acceptance) |

Every numbered step of every procedure is refused by at least one case, except step 6 of opening an acceptance (the admission rules), which is the caller's and the relay's. Every versioned object has cases for the prefix checks of [Size and version](../../spec/sharing.md#size-and-version) (**size**, **too short** and **unknown version**). Many refused records are validly encrypted and signed and wrong in one way only, so that a reader that skips that one check accepts them.

## The operations

The operations are a sharing implementation's units, each one numbered procedure or one write. An implementation need not have these names or shapes; its test maps each case onto its own functions. Bytes are written `bytes`, text `text`.

The types they share:

| Type | Fields |
|---|---|
| Card | `address`, `profileKey` (bytes) |
| Principal | the brief owner's `address`, `signer`, `signingPublicKey` (bytes) |
| OwnerBrief | `keyId`, `briefId` (text), `briefRecord`, `content`, `briefKey` (bytes): the brief as its owner opened it, with the brief key actually opened |
| VerifiedBrief | `keyId`, `briefId` (text), `briefRecordHash` (B), `contentHash` (C), `imageKeyCommitment` (the reader's own I), `sharedKey`, `content` (bytes) |
| Grant | `recipient`, `toSigner`, `name` (the share statement's name), `briefRecordHash`, `contentHash`, `imageKeyCommitment` (bytes) |
| SavedGrant | `owner` (Principal), `ownerPair` (bytes), `ownerCard` (Card), `grant` (Grant): what a recipient saves the first time it opens a share |
| ContactEntry | `address`, `signer`, `payload` (the entry JSON as carried) (bytes), `card` (Card), `addedAt`, `state` (`active` or `removed`) (text), `generation`, `keyVersion` (numbers) |
| CheckedPair | `xwingPublicKey`, `signingPublicKey`, `signer`, `address` (bytes) |
| OrdinarySource | `{ kind: "outcome", text, record, answer }` or `{ kind: "cancellation", reason (text or null), record }`: the current ordinary outcome or cancellation as the owner opened it, `answer` H of the ordinary answer record the outcome names |
| StoredAnswer | `record`, `plaintext` (bytes): the ordinary answer record and its response |
| ParsedInvite | `payload` (L), `secret`, `id` (bytes), `inviter` (Card), `origin` (text) |
| VerifiedInvite | `invite` (ParsedInvite), `expiry` (time), `inviterPair` (CheckedPair) |

| Operation | Input | Output |
|---|---|---|
| `checkPublishedPair` | `pair`; `expectedAddress`, `{ binary: bytes }` or `{ text }` (as it came, from a path or JSON); `expectedSigner` (bytes or null, from a contact or grant); `root` (bytes or null, when checking one's own pair) | CheckedPair |
| `parseCard` | `bytes`, a binary card | Card |
| `parseCardText` | `text`, a card's text form | Card |
| `makeShare` | `root`, `brief` (OwnerBrief), `held` (the recipient's held entry), `removalRequested` (a local removal of the recipient is under way), `recipientPair`, `note` (text) | `record`, `name`, `grant`, `slip`, `body` |
| `checkShareRecipient` | `held`, `removalRequested`, `recipientPair`: the owner's checks just before sending a share | CheckedPair |
| `openShare` | `record`, `ids` (`keyId`, `briefId`), `root`, `owned` (this device holds the brief as owner), `sharer` (the accepted contact for the expected owner address, or null), `sharerPair`, `saved` (SavedGrant or null), `briefRecord` (the original brief record) | `contentKey`, `imageKey`, `sharedKey`, `brief` (VerifiedBrief), `note`, `contentSupported` (false for content of a newer spec), `grant`, `saved` |
| `recheckShare` | `opened` (openShare's output), `saved`, `sharer` as they are now: the share's last step, inside the transaction that saves the grant | SavedGrant |
| `openPeerShare` | `record`, `brief`, `owner` (Principal), `recipient`, `recipientPair`, `listing` (every share record the relay served for the brief) | Grant |
| `openCardSlip` | `record`, `brief`, `owner`, `grants` (the roster's verified grants), `root`, `acceptedCard` (a card this reader accepted for the slip's address, or null), `recipientPair` | `card`, `pair` |
| `makeSignoff` | `root`, `brief`, `shareName` (G: the saved grant's name, or 32 zero bytes for the owner), `response` (the response JSON as carried), `at` (text), `answer` (`{ sent, stored }` for the owner: `sent` the hash the answering device saved, `stored` a StoredAnswer; null for a peer) | `record`, `name` |
| `openSignoff` | `record`, `brief`, `owner`, `reader` (`{ role: "owner", answer: StoredAnswer or null }` or `{ role: "recipient" }`), `roster` (the verified grants of the listing), `fetchOutstanding` (a fetch of grants is under way), `requestedSigner` (bytes or null), `forGrant` (the grant name a reply is shown beside, or null), `listing` (every signoff record of the listing) | `signer`, `shareName`, `answerCommitment`, `name`, `isOwner`, `payload`, `at` |
| `makePassedOn` | `root`, `brief`, `source` (OrdinarySource or null), `head` (the stored head as fetched, or null), `saved` (this device's earlier write, or null) | `record`, `name`, `q`, `sourceCommitment`, `body`, `ifMatch` (H of the head, or null), or null when the head already carries the source |
| `openPassedOn` | `record`, `brief`, `owner` | `q`, `source` (`{ kind: "outcome", text }` or `{ kind: "cancellation", reason }`), `name`, `answerCommitment`, `sourceCommitment` |
| `makeProfile` | `root`, `stored` (the inbox's own profile as served, or null), `name`, `initials` (text) | `record`, `name` (the statement's name, bytes), `n` |
| `openProfile` | `record`, `card`, `root`, `pair` (null only for the inbox's own profile) | `n`, `name`, `initials` (text), `statementName` |
| `makeContactEntry` | `root`, `peer` (the address), `payload` (the entry JSON), `keyVersion` | the record |
| `openContactEntry` | `record`, `peer`, `root`, `peerPair` (needed for an active entry), `others` (the other active entries held, each `{ address, signer }`), `held` (updated in place) | ContactEntry |
| `makeInvite` | `root`, `origin` (text), `now` | `link` (text), `payload`, `secret`, `id`, `expiry`, `signedInvite`, `pending`, `filing` |
| `parseInviteLink` | `text`, `origin` (the reader's own relay origin), `root` | ParsedInvite |
| `checkSignedInvite` | `invite` (ParsedInvite), `signedInvite`, `inviterPair`, `now` | VerifiedInvite |
| `makeAcceptance` | `root`, `invite` (VerifiedInvite), `now` | the record |
| `openPendingInvite` | `record`, `id`, `root`, `origin`, `now` | `expiry`, `secret`, `origin`, `payload` |
| `openAcceptance` | `record`, `id`, `root`, `origin`, `pending` (the pending invite filed for `id`), `now`, `acceptingAddress` (the address the relay authenticated), `inviteePair` | `invitee` (Card), `pair` |
| `makeAdmissionBody` | `entry`, `previousEntry` (bytes or null) | the body |

Times are whole seconds since 1970-01-01T00:00:00Z on the device's own clock. A reader draws no randomness; a writer draws a fresh 12-byte AES nonce for each encryption and a fresh 32-byte secret for each invite, and HPKE and ML-DSA-87 draw their own.

## Regenerating

The four files are written by the tests of an implementation of sharing that is not in this repository, from the ordinary records of `../crypto/`. `examples.json` and `tampered.json` come out the same on every run from the same `../crypto/` files; `keys.json` too; `records.json` holds fresh randomness on every run. They are rewritten only when a format of sharing changes or `../crypto/records.json` is regenerated, all four together.
