# Sharing

Part of [the Briefing Protocol spec](README.md). How a person shares a waiting brief with someone else and gets a signed reply: how two inboxes become contacts, the records a share writes, how each is opened, and the requests of the relay that carry them. It is built on [Wire format](wire.md), [Brief format](format.md) and [Relay API](relay.md), and changes none of their records, keys, requests or checks. It is part of the changelog's first entry, [2026-12-15](changelog.md#2026-12-15): every relay serves it, and an answering client may offer it or not ([Sharing](clients.md#sharing)).

The **owner** is the inbox the environment posted the brief to. A **share** gives one other inbox, a **person asked**, the keys to read that brief and its images, with the owner's question. A **signoff** is one signer's reply to that content, and the owner signs one too once it has answered. A **card slip** carries the card of a share's recipient, so that everyone on the brief can show their name. A **passed-on** record carries the outcome or cancellation the owner read. Two inboxes can share only once they are **contacts**, which an **invite** makes them.

**What does not change.** Only the owner's ordinary answer, its [answer record](wire.md#the-answer-record), goes back to the posting environment and closes the brief. A signoff, even the owner's, is never an answer record and never fills `records.answer`, which holds one answer record's hash or `null` ([Brief metadata](relay.md#brief-metadata)). A brief's response, outcome and cancellation are written and read as [Decision protocol](protocol.md) says, whatever was shared. Everything here happens between answering clients and the relay: an agent-side client does nothing of it ([Clients](clients.md#an-agent-side-client)), and an answering client that does not offer sharing never requests it.

## Terms

| Term | Meaning |
|---|---|
| **Owner** | The inbox the environment posted the brief to: the inbox whose devices opened the brief record as [The brief record](wire.md#the-brief-record) says, under their own root, for the key id and brief id they asked for. |
| **Person asked** | An inbox a share is addressed to. |
| **Published pair** | An inbox's two public keys, which it publishes so that others can seal to it and check its signatures ([Addresses, signers and cards](#addresses-signers-and-cards)). |
| **Signer** | The SHA-256 of an inbox's ML-DSA-87 public key. With the algorithm, it names who signed. |
| **Address** | The hash that names an inbox's published pair. Requests name an inbox by its address. |
| **Card** | An address and that inbox's profile key: what lets someone look up and read the inbox's name. Holding a card claims nothing about who holds it. |
| **Profile** | An inbox's signed name and initials, encrypted under its profile key. |
| **Contact** | An inbox another has accepted by an invite, kept as an entry of its **contact book**, which only its own devices read and write. |
| **Connection** | The relay's record that two inboxes may write contact entries for each other and, once admitted, share: made by an acceptance, confirmed by the inviter's admission, ended by a removal. |
| **Grant** | A share that verified: the owner's signed statement that one recipient may read the brief, with that recipient's question. |
| **On the brief** | The owner, and each recipient of a grant the reader verified ([The saved grant](#the-saved-grant-and-who-is-on-the-brief)). A row the relay serves puts no one on a brief. |

## Conventions and refusals

### Notation

The notation, forms and algorithms are those of [Encryption](wire.md#encryption), the HKDF of [Keys](wire.md#keys), and AES-256-GCM as in [Records](wire.md#records). Offsets and lengths count bytes. `R` is the complete record, and `R[i:j]` its bytes from `i` up to, not including, `j`. `||` concatenates. Numbers wider than a byte are unsigned and big-endian. A label is its ASCII bytes, with no terminator and no length in front. `H(x)` is the SHA-256 of the exact bytes of `x`, all 32 bytes. Every hash in a binary field is raw. In text (a path, a header or JSON), it is exactly 64 characters, each `0` to `9` or `a` to `f`, and nothing else: the **hash form**. Hashes, tags, keys, signers and addresses are compared in constant time.

A base64url field uses only ASCII letters, digits, `-` and `_`, has no padding, and is canonical: encoding the bytes it decodes to gives exactly the same text. Every form consumes its whole input, with no trimming, case folding, normalisation, URL unescaping or skipping of white space. A cap on encoded text counts its UTF-8 bytes before it is parsed. A length in scalars is counted as [Text](format.md#text) counts it.

**AES-256-GCM** in every record here is as in [Records](wire.md#records): a fresh random 12-byte nonce for every encryption, the ciphertext, then the 16-byte tag, and the additional data is exactly the record's bytes before the nonce. **HPKE** is one fresh single-shot seal of the [Algorithms](wire.md#encryption) suite, X-Wing in base mode, with empty additional data, no PSK and no exported secret, its encapsulation and ciphertext kept as they are on the wire, and the decapsulation checks of [Encryption](wire.md#encryption) kept. A retry of a stored write sends the original bytes. A new encryption, also of the same plaintext, draws fresh randomness.

### Refusals

A reader runs each numbered procedure below in order and stops at the first step that fails. It does so on every read, also of an object from its own cache. A refusal names the procedure, its kind and the step, and quotes none of the input; [`vectors/sharing/`](../vectors/sharing) gives each tampered case as those three. A writer's own checks, made before it writes, are step 0 of its record's procedure: of `invite link` for making an invite (its link, signed invite and pending invite), of `acceptance` for writing an acceptance (but for the expiry, which the writer checks again first as step 6 of `invite link`, `stale`), of `contact entry` for a contact-book entry, and so on; writing a passed-on record has a numbered procedure of its own, `passed-on writer`. Where a step opens another object (a published pair inside a share, a signed invite inside an invite link, a pending invite inside an acceptance), a refusal there names the inner procedure and its step.

| Procedure | Section |
|---|---|
| `published pair` | [Checking published keys](#checking-published-keys) |
| `card` | [Cards](#cards) |
| `share` | [Opening one's own share](#opening-ones-own-share) |
| `peer share` | [Reading a share addressed to another](#reading-a-share-addressed-to-another) |
| `card slip` | [The card slip](#card-slip-0x08) |
| `signoff` | [The signoff](#signoff-0x07) |
| `passed-on`, `passed-on writer` | [The passed-on record](#passed-on-0x09) |
| `profile` | [The profile](#profile) |
| `contact entry` | [The contact book](#contact-book-entry) |
| `invite link` | [Reading an invite link](#reading-an-invite-link) |
| `signed invite` | [The signed invite](#signed-invite) |
| `pending invite` | [The pending invite](#pending-invite) |
| `acceptance` | [The acceptance](#acceptance) |

| Kind | Meaning |
|---|---|
| `size` | Over the cap of the object expected. |
| `too short` | No version byte, or fewer bytes than the minimum the step names. |
| `unknown version` | A first byte other than the version this reader reads for the object expected. |
| `malformed` | The wrong form, framing, type, ids or plaintext schema. |
| `authentication` | A cryptographic check, or a required binding to what the reader already trusts, failed. |
| `image key mismatch` | The signature verifies, but the image key commitment it signed differs from the reader's own. |
| `key` | A public key failed its import, or a published pair failed its address check. |
| `algorithm` | A signature algorithm that is not assigned, or not permitted here. |
| `purpose` | An invite link of a purpose this reader does not read. |
| `server` | An invite or a pending invite for another relay than the reader's own. |
| `unsupported` | A form this reader knows, with a meaning it can't use. |
| `stale` | An invite that has expired, a contact that is removed, or a contact entry of a lower generation than the one held. |
| `conflict` | Statements or identities that can't both stand, as the procedures say. |

**Pending.** A step that needs an object the reader does not have yet, or a key it can't yet check, keeps the operation pending rather than refusing it: the reader shows nothing of the object and grants it nothing until it verifies.

### Size and version

The cap comes from the request or the object expected, never from a type byte. A reader reads no more of an object than its cap and one byte, and checks the cap **before it reads any field, the version byte included, and before it hashes, decodes, imports a key, parses or decrypts**. This holds for a writer's own output, a relay's input, a detached input and a cached object alike. Of an encoded object it checks the outer cap first, then the decoded cap. A field inside authenticated JSON is checked against its schema once the record holding it has passed its cap and authentication. Caps are inclusive. A fixed-size object's size is its cap and its minimum.

| Object | Minimum | Cap |
|---|---:|---:|
| Published pair | 3,808 | 3,808 |
| Card, binary / text | 64 / 86 | 64 / 86 |
| Signature block, algorithm `0x01` | 7,220 | 7,220 |
| Share | 8,693 | 32,768 |
| Signoff | 7,493 | 278,528 (272 KiB) |
| Card slip | 177 | 177 |
| Passed-on | 7,465 | 32,768 |
| Profile | 7,281 | 16,384 |
| Contact-book entry | 97 | 4,096 |
| Invite link text | the prefix and a non-empty canonical encoding | 2,048 UTF-8 bytes |
| Invite link payload | 1 to read its version, 99 for purpose `0x03` | 1,512 |
| Signed invite | 4,636 | 4,636 |
| Pending invite | 134 | 233 |
| Acceptance | 8,517 | 8,517 |

The minimum counts the fixed fields and any variable field at its shortest. A record whose JSON is empty can reach authentication and then fails its JSON check. A raw key, seed, secret, id, hash, tag, signature or other fixed field supplied on its own has its width as its cap: longer is `size`, shorter binary is `too short`, and text of the wrong form is `malformed`.

**Prefix checks.** A versioned object is opened with these steps first, in this order:

1. Over the expected cap: `size`.
2. Empty: `too short`. Otherwise its first byte is `0x01`, or `unknown version`, even in a one-byte input.
3. For a record scoped to a brief: it has the full 53-byte header of [Records](wire.md#records) (`too short`), whose type byte is the type expected and whose key id (bytes 2 to 29) and brief id (bytes 30 to 52) are the ones the reader asked for, both of the forms in [Ids](wire.md#ids) (`malformed`).
4. Shorter than the object's minimum: `too short`. An invite link checks its purpose before this last check.

**Versions.** Each versioned object has its own version byte at offset 0, `0x01` for every one here, and each may change on its own. A signed invite, a profile, a contact-book entry, a pending invite and an acceptance have no type byte: the operation says which is expected. The four records scoped to a brief take record version `0x01` and the type bytes after a brief's five: `0x06` share, `0x07` signoff, `0x08` card slip and `0x09` passed-on ([Records](wire.md#records)). A card and a published pair have fixed forms with no version; another form needs another operation or a versioned encoding. A new signature algorithm needs a new version byte on every record that carries a signature. A new meaning of a signature needs a new signed purpose. A version never gives an old statement a new meaning.

## Keys

Every key below is the HKDF of [Keys](wire.md#keys): the input key shown, an empty salt, the label as its ASCII `info`, 32 bytes out. The root is the inbox's own. The keys of [Keys](wire.md#keys) keep their labels and uses, with this addition: the brief key also gives the **shared key**. Every label is in [Labels](wire.md#labels).

| Key | Input key | `info` | Who holds it, and what it is for |
|---|---|---|---|
| Profile key | root | `briefingprotocol/v1/inbox/profile` | The inbox's devices, and every holder of its card. Encrypts its profile. |
| Book key, version V | root | `briefingprotocol/v1/inbox/contacts/<V>` | The inbox's devices, for any V from 1 to 4,294,967,295. Encrypts its active contact-book entries. `<V>` is the four bytes of V as eight lowercase hex characters. |
| Device-only contacts key | root | `briefingprotocol/v1/inbox/contacts-device-only` | The inbox's devices alone, never given to anyone else. Encrypts its contact-book tombstones, which carry key version 0. |
| Contacts writer key | root | `briefingprotocol/v1/inbox/contacts-writer` | The inbox's devices alone. HMAC-SHA256 key for the writer tag on each of its contact-book entries. |
| Pending invite key | root | `briefingprotocol/v1/inbox/pending-invites` | The inbox's devices alone. Encrypts each of its pending invites. |
| Shared key | brief key | `briefingprotocol/v1/shared` | Delivered in a share. The parent of the six keys below. |
| Share key | shared key | `briefingprotocol/v1/shared/share` | AES key of the shares. |
| Signoff key | shared key | `briefingprotocol/v1/shared/signoff` | AES key of the signoffs. |
| Card slip key | shared key | `briefingprotocol/v1/shared/card-slip` | AES key of the card slips. |
| Passed-on key | shared key | `briefingprotocol/v1/shared/passed-on` | AES key of the passed-on record. |
| Answer commitment key | shared key | `briefingprotocol/v1/shared/answer-commitment` | HMAC-SHA256 key that commits to the ordinary answer record's hash. |
| Source commitment key | shared key | `briefingprotocol/v1/shared/source-commitment` | HMAC-SHA256 key that commits to the ordinary outcome or cancellation record's hash. |
| Invite tag key | invite secret | `briefingprotocol/v1/invite/tag` | HMAC-SHA256 key of an acceptance's outer tag. Only holders of the invite secret derive it. |

The inbox's X-Wing key pair and ML-DSA-87 key pair are the two of [Keys](wire.md#keys): sharing seals to the first and signs with the second.

**The brief key actually opened.** The owner opens the original brief record in full, its sender tag and its seal included, and derives the content, image and shared keys from the brief key it unsealed, as every device of the inbox does ([The brief record](wire.md#the-brief-record)): a valid brief record can seal a key other than the one the environment would derive. The owner and the posting environment can derive the content, image and shared keys and the six children of the shared key; no other environment can. Anyone given the three keys of a share can read the content and images and derive the six children. None of the three gives its parent, the sender key, or a key of the ordinary answer, outcome or cancellation. The relay receives none of these secrets, and no key gives a token.

## Addresses, signers and cards

`X` is the inbox's 1,216-byte X-Wing public key and `D` its 2,592-byte ML-DSA-87 public key, each in its algorithm's encoding. The **published pair** is exactly `X || D`, 3,808 bytes, `X` at offset 0 and `D` at 1,216.

```
signer  = H(D)                                        (algorithm 0x01)
address = H("briefingprotocol/v1/address" || X || signer)
```

Both are 32 bytes in binary and of the hash form in text. They are never computed over base64url, hex, a key wrapper or a key a library imported and wrote out again. A **signing principal** is the pair (algorithm, signer). Every inbox's `D` is algorithm `0x01`, the only one assigned; principals of different algorithms are never matched by their digest alone. A later algorithm's signer will be `H("briefingprotocol/v1/signer" || algorithm byte || its public key)`, with an encoding whose length is not 2,592 bytes; no signer of that form exists yet.

An environment can compute its inbox's address from its [credential](wire.md#the-credential), which holds `X` and `H(D)`. A credential does not hold `D`, so it can't publish the pair.

### Checking published keys

A reader runs these steps before it uses either key of a pair, whenever the pair comes from the relay or a cache. The **expected address** is one it holds independently of the pair: from a contact entry, a grant, a card, a request or its own keys.

1. The pair is at most 3,808 bytes (`size`), and the expected address is 32 bytes in binary (`size` longer, `too short` shorter) or of the hash form in text (`size` over 64 bytes, else `malformed`).
2. The pair is 3,808 bytes (`too short`). The address computed from its `X` and `H(D)` is the expected address (`key`).
3. `X` passes the two checks of step 10 of [reading a pairing link](pairing.md#pairing-a-computer-by-qr-code), the modulus check and the low-order check, and `D` is 2,592 bytes, which every ML-DSA-87 encoding of that length passes (`key`). Where a contact entry or a grant gives an expected signer, `H(D)` is that signer (`authentication`). For the inbox's own pair, both keys equal the ones it derives from its root (`authentication`). Only then is either key used.

### Cards

A **card** is 64 bytes: the address at 0 and the profile key at 32. Its text form is the canonical base64url of those 64 bytes, exactly 86 characters, whose last is one of `A`, `Q`, `g` and `w`. A binary card is checked for its cap (`size`) and then its length (`too short`), and a text card for its 86-byte cap (`size`) and then its form, decoded length and canonical spelling (`malformed`), all at step 1 of `card`. Where a card comes from decides which address the reader expects of it.

## Signatures and statements

### The signature block

A signature block appears only inside an encryption, at the offsets its record gives.

| Offset | Length | Field |
|---:|---:|---|
| 0 | 1 | Algorithm: `0x01`, pure ML-DSA-87, the only one assigned |
| 1 | 2,592 | The signer's public key `D` |
| 2,593 | 4,627 | The FIPS 204 signature |

Signing and verifying are FIPS 204's external pure ML-DSA-87 Sign and Verify over the whole statement as the message, with an empty context string, no pre-hash and no prefix of the application's own. A writer signs hedged, with fresh randomness. A signed invite carries the 4,627-byte signature alone, in the clear: its algorithm is `0x01` by its version, and the inviter's checked pair gives `D`.

### Statements

`P` is the purpose's ASCII bytes and `J` the payload, exactly as carried.

```
statement = len(P) || P || algorithm byte || bound fields || J
name      = H(statement)
```

`len(P)` is one byte. The bound fields have fixed widths and come in the order the table gives; everything after them is the payload, JSON white space at either end included. `K` is the brief's key id (28 ASCII bytes) and `F` its brief id (23 ASCII bytes), as the reader asked for them. The statement adds no record version or type; a hash of a whole record includes them.

- `B = H(the original brief record)`, its sender tag included.
- `C = H(the brief's decrypted content)`, as decrypted, before any JSON is parsed.
- `E = H(share[117:1349])`: the share's encapsulation and sealed keys, 1,232 bytes, in that order.
- `I = H("briefingprotocol/v1/image-key" || image key)`: the owner computes it from the image key it seals in a share, and a signer from its own image key. A share and a signoff carry `I` inside their encryption and sign it, also for a brief with no images.
- `G` is the name of the verified share addressed to the signer, or 32 zero bytes for the owner's signoff. A share is never named 32 zero bytes: a writer that meets one seals again and makes a new share, and a reader refuses one (`authentication`).
- `A` is the answer commitment: `HMAC-SHA256(answer commitment key, H(the complete ordinary answer record))` for the owner's signoff and a passed-on outcome, and 32 zero bytes for a person asked's signoff and a passed-on cancellation. A person asked can compare two commitments without learning the answer record's hash.
- `S` is the source commitment: `HMAC-SHA256(source commitment key, H(the complete ordinary outcome or cancellation record))`.
- `Q` is a four-byte sequence number from 1 to 4,294,967,295. A reader may first see any `Q`, and may miss some.

| Purpose `P` | Bound fields, in order | `J` |
|---|---|---|
| `briefingprotocol/v1/sign/share` | K, F, the recipient's address (32), the sharer's signer (32), B, C, E, I | The share's JSON |
| `briefingprotocol/v1/sign/signoff` | K, F, the signer (32), B, C, I, G, A | The signoff's JSON |
| `briefingprotocol/v1/sign/passed-on` | K, F, the signer (32), B, C, Q, A, S | The passed-on JSON |
| `briefingprotocol/v1/sign/profile` | The profile's address (32) | The profile's JSON |
| `briefingprotocol/v1/sign/invite` | The invite id (32), the inviter's address (32), the expiry (8), `H(L)` (32) ([The invite link](#invite-link)) | Empty |
| `briefingprotocol/v1/sign/acceptance` | The invite id (32), the inviter's address (32), the invitee's address (32) | Empty |

A writer encodes its JSON once and carries those bytes. A reader verifies the bytes as carried, and never serialises a parsed object again to verify a signature, hash a content, compare two statements or resolve a reference. A second signature or encryption of an unchanged statement has the same name; sealing a share's keys again changes `E`, and so names another grant.

A statement given on its own, as a verifier outside these records might get it, is bounded by its purpose before a byte of it is read:

| Purpose | Fixed prefix (its minimum) | Largest `J` | Largest statement |
|---|---:|---:|---:|
| Share | 275 | 24,075 | 24,350 |
| Signoff | 277 | 271,035 | 271,312 |
| Passed-on | 251 | 25,303 | 25,554 |
| Profile | 66 | 9,103 | 9,169 |
| Acceptance | 133 | 0 | 133 |
| Invite | 137 | 0 | 137 |

### Verifying a block

The record that holds a block gives its bounds and the purpose expected: the signer never chooses a purpose. Once the encryption around it has authenticated, a reader checks, in the step its procedure names:

1. The algorithm byte is `0x01` and permitted for the principal expected (`algorithm`). This comes before any carried commitment is compared, and a reader never guesses a parameter length or tries another algorithm.
2. `D` hashes to the expected signer where one is bound, and equals the expected public key where a checked pair gives one (`authentication`).
3. The block verifies over the statement built for this purpose from the bound fields and the payload as carried (`authentication`).

For a block scoped to a brief, the reader compares the brief and content hashes it holds before it verifies the signature, and compares the image key commitment only after.

## JSON payloads

Every payload keeps the [strict JSON rules](format.md#strict-json), on its whole bytes, the fields nobody reads included, and its strings and keys are counted as [Text](format.md#text) counts them. Each field below is required and holds only the types named. The cap of the record holding a payload bounds its actual bytes. A payload that breaks these rules is `malformed`, unless a step says `unsupported`.

A **timestamp** (`at`, `addedAt`) is a string of exactly 20 ASCII characters, `YYYY-MM-DDTHH:MM:SSZ`: a real day of the Gregorian calendar from year `0001` to `9999`, an hour from `00` to `23`, minutes and seconds from `00` to `59`, an uppercase `T` and `Z`, and no fraction, offset, leap second or other spelling. A timestamp is its writer's claim and orders nothing.

| Payload | Fields |
|---|---|
| Share | Exactly `toSigner`, the recipient's signer in the hash form, and `note`, the owner's question: a string of 0 to 2,000 scalars that may hold line breaks. |
| Signoff | Exactly `response` ([The signoff's response](#the-signoffs-response)), `at` (a timestamp), `supersedes` and `device`. `supersedes` is `null`; a string of the hash form is kept for the name of a statement this one replaces and is `unsupported`, and any other value `malformed`. `device` is `null` when written; a string of the hash form is accepted and ignored (it is kept for the signer of a key that belongs to one device of the signer's inbox), and any other value is `malformed`. |
| Passed-on | Exactly `kind` and `text`. For `"outcome"`, `text` is as an [outcome's](format.md#outcome): a trimmed string of 1 to 2,000 scalars. For `"cancellation"`, `text` is as a cancellation's `reason` ([Cancellation](format.md#cancellation)): `null` or a trimmed string of 1 to 300 scalars. No other kind. |
| Profile | `n`, a whole number from 1 to 9,007,199,254,740,991; `name`, 1 to 60 scalars; `initials`, 1 to 3 scalars. Both strings are checked as carried by the profile text rules below. Other fields are ignored. |
| Contact-book entry | `kind` and `source`, both strings, read first. For `"person"` and `"link"` together: `card` (a text card), `signer` (the hash form), `addedAt` (a timestamp of the admission), `state` (`"active"` or `"removed"`) and `generation` (a whole number from 1 to 9,007,199,254,740,991). Other fields are ignored. |

A share's, a signoff's and a passed-on payload's fields are exact: a field they do not name, one whose key starts `x-` included, makes them `malformed`. A profile and a contact-book entry ignore a field they do not name.

**Profile text.** A profile's `name` and `initials` hold none of these scalars, as of Unicode 15.1, which a reader refuses (`malformed`) whatever its own Unicode tables say. The two joiners U+200C and U+200D are allowed anywhere, and no other scalar is refused, an unassigned one included.

| Where | Category | Scalars |
|---|---|---|
| Anywhere | Cc | U+0000 to U+001F, U+007F to U+009F |
| Anywhere | Cf | U+00AD, U+0600 to U+0605, U+061C, U+06DD, U+070F, U+0890 to U+0891, U+08E2, U+180E, U+200B, U+200E to U+200F, U+202A to U+202E, U+2060 to U+2064, U+2066 to U+206F, U+FEFF, U+FFF9 to U+FFFB, U+110BD, U+110CD, U+13430 to U+1343F, U+1BCA0 to U+1BCA3, U+1D173 to U+1D17A, U+E0001, U+E0020 to U+E007F |
| Anywhere | Zl, Zp | U+2028, U+2029 |
| First or last | Zs | U+0020, U+00A0, U+1680, U+2000 to U+200A, U+202F, U+205F, U+3000 |

### The signoff's response

A signoff's `response` has exactly `note`, the overall note, a string of 0 to 2,000 scalars, and `points`, an array of at most 10 entries, which may be empty. Each entry has exactly `id` (a string), `note` (a string of 0 to 2,000 scalars) and one choice field: `options`, an array of at most 10 strings, when the entry has an `options` key, and otherwise `option`, `null` or a string. A reader checks, in this order and at one step:

1. The form above and the timestamp, `supersedes` and `device`, which need no brief (`malformed`).
2. A `supersedes` that is not `null`, or a brief whose content's `spec` is not 1, the spec version these rules read (`unsupported`).
3. Against the brief's content: each entry's `id` is a point's, the entries come in the brief's order with no point twice, each entry has the choice field its point's `select` asks for (`options` for `"many"`, `option` for `"one"`), every option it chooses is one of that point's, in the point's order and none twice, a chosen option with `requiresNote: true` has a note that is not empty, and no entry chooses nothing with an empty note (`malformed`).

So unlike an [answer](format.md#response), a signoff **leaves a point out by leaving its entry out**: an entry that chooses nothing (`option: null` or `options: []`) with an empty note is refused, even with an overall note. An entry that chooses nothing and has a note is a decision and stays. A person asked may leave out any number of points, whatever the overall note; empty `points` and an empty overall note abstain from everything. The app trims a note before it signs. A reader asks of a needed note only that it is not empty.

### The owner's signoff

The owner's response is the ordinary answer's, converted: the same overall note, and every entry but those [left to the overall note](protocol.md#answering-a-brief), with their known fields, in order, every scalar of every note kept. So an owner's signoff that leaves out any point of the brief has an overall note that is not empty (`malformed` at step 3 above otherwise). Its payload is encoded exactly so, with no white space between tokens, in UTF-8, each scalar written as itself but for the escapes JSON requires, which use the two-character escape where JSON has one and `\u` with lowercase hex otherwise:

- the outer keys in the order `response`, `at`, `supersedes`, `device`, the last two `null`;
- the response's keys in the order `note`, `points`;
- each entry's keys in the order `id`, `option`, `note` on a point whose `select` is `"one"`, and `id`, `options`, `note` on one whose `select` is `"many"`, the option ids in the point's order.

The answer sent, the time saved for it (below) and this encoding fix the statement's bytes, so two devices that sign the same owner's signoff sign the same statement.

## Share (0x06)

One share is addressed to one inbox, and goes with one [card slip](#card-slip-0x08).

### Writing a share

The owner opens the original brief as [The brief record](wire.md#the-brief-record) says. Immediately before it sends a share, a new one or one it queued, it checks that the entry it holds for the recipient is still active and runs [Checking published keys](#checking-published-keys) on the recipient's pair against that entry's address and signer. At step 0 it refuses a recipient whose removal the person has asked for on this device, even before the removal is sent (`stale`), an entry it holds as unsupported (`unsupported`), a removed entry (`stale`), no entry at all (`authentication`), a recipient whose address or signer is the owner's own (`authentication`), and a note a reader would refuse (`malformed`). It fills `toSigner` from the checked pair, computes `I` from the image key it is about to seal, and seals the content, image and shared keys of the brief key it opened to the recipient's `X`. It saves the finished share and its slip before it sends them, and after a lost reply sends those exact bytes again.

### Layout

`p` is the length of the share's JSON.

| Offset | Length | Field |
|---:|---:|---|
| 0 | 53 | Header, type `0x06` |
| 53 | 32 | The recipient's address |
| 85 | 32 | The sharer's signer |
| 117 | 1,120 | HPKE `enc` |
| 1,237 | 112 | HPKE ciphertext, its tag included, sealed to the recipient's `X` |
| 1,349 | 12 | Nonce |
| 1,361 | 7,316 + p | AES ciphertext under the share key |
| 8,677 + p | 16 | Tag |

The HPKE `info` is `R[0:117]`, and its 96-byte plaintext is the content key at 0, the image key at 32 and the shared key at 64. The AES additional data is `R[0:1349]`, and its plaintext is `B` at 0, `C` at 32, `I` at 64, the signature block at 96 and the share's JSON at 7,316. The signature is of the share purpose, with `I` as carried and `E` computed from `R[117:1349]`. The record is 8,693 + p bytes. It carries no brief key. Everyone who holds the shared key can read the owner's question to each recipient.

### Opening one's own share

A person asked opens the share addressed to its inbox with the owner's address from an accepted contact, or from the grant it saved with the brief. The relay may say which contact to try; the reader checks the signing key itself, also from a cached pair.

1. The prefix checks, type `0x06` (`size`, `too short`, `unknown version`, `malformed`).
2. The recipient is this inbox's own address, and this device does not hold the brief as owner (`authentication`).
3. HPKE opens under this inbox's X-Wing private key with that `info`, to exactly 96 bytes, and the AES part opens under the share key derived from the last 32 of them (`authentication`).
4. The block's algorithm (`algorithm`). With no grant saved for these ids, the owner is the reader's active contact for the expected owner address; with one saved, the owner is the saved one, and a contact given must have its address. The card is that contact's or the saved one, and names the owner's address. The clear sharer is the owner's signer. Any of these failing is `authentication`. Then [Checking published keys](#checking-published-keys) for the owner's address and signer, on the saved pair once a grant is saved and on the pair fetched before (pending without one), and, with a grant saved, `D` is the saved one (`authentication`). A removed contact's saved pair suffices.
5. The original brief record, from `GET /shared-briefs/:id/record` or a cache: its cap of 4,194,304 bytes (`size`), not empty (`too short`), first byte `0x01` (`unknown version`), at least 53 bytes (`too short`), type `0x01` and both ids asked for (`malformed`), and at least 1,281 bytes (`too short`). Its `H` is `B` (`authentication`).
6. The content decrypts under the delivered content key with the brief record's layout: for a brief record of length `m`, its bytes `[0:1221]` are the additional data, `[1221:1233]` the nonce, `[1233:m−48]` the ciphertext and `[m−48:m−32]` the tag; and `H` of the plaintext is `C` (`authentication`). A person asked can't check the sender tag, which needs the owner's keys.
7. The block verifies for the clear signer and the checked `D`, with `B`, `C` and `I` as carried and `E` computed (`authentication`). The signed `I` is the commitment to the image key opened at step 3 (`image key mismatch`). The share's JSON (`malformed`). `toSigner` is this inbox's own signer (`authentication`).
8. The content by [Content](format.md#content), its strict JSON and its newer spec version's branch included (`malformed`). The share's name is not 32 zero bytes (`authentication`). A share of a content whose `spec` is not 1 verifies, but its brief can't be signed off or counted (`unsupported` there), and is shown only as its spec version allows.
9. In one local transaction, the reader looks up the grant saved for these ids. With one saved, this share must be that grant, with the same name, recipient, `toSigner`, `B`, `C`, `I` and owner (`conflict`). With none, the contact used at step 4 must still be active, with the same address and signer (`stale`), and the grant is saved, in the same transaction.

**Images.** A person asked reads each image with the delivered image key, the content's entry for it and the [image record's opening order](wire.md#opening-any-record), its cap of 10,485,841 bytes first, its hash also on a read from a cache, and the [image checks](clients.md#checking-an-image). An image that fails leaves only itself unreadable. A shared brief's metadata carries no environment name or name tag, which a person asked has no key to check: the sharer's card names the sharer, and no environment.

### The saved grant and who is on the brief

The first time a device opens a share addressed to its inbox, it saves the verified grant with the brief, under its own inbox, the relay's origin, the key id and the brief id: the owner's address, signer and checked pair, the accepted card, and the share's name, `B`, `C` and `I`. From then on it uses that grant, also after the contact is removed, and leaves a share of another name for the same ids unopened.

On a device of the owner, the owner is the inbox itself; on a recipient's device, the saved grant names it. **On the brief** are the owner and, for each address, the recipient and `toSigner` of the verified share from that owner to that address. A signoff is shown only for a principal on the brief, and a card slip only for a verified recipient. A later version may tie a brief to its owner by an environment's signature or a voucher; this one refuses a share that relies on such authority.

### Reading a share addressed to another

How the owner's other devices check an outgoing share, and how anyone on the brief checks the other grants. The owner first opens the brief in full and computes `B`, `C` and `I` itself; a person asked first finishes opening its own share, and uses the shared key and the owner's established signing key from it. The recipient's address is the one the reader asked for. The roster is the owner and the grants that verify, never the rows alone.

1. The prefix checks, type `0x06` (`size`, `too short`, `unknown version`, `malformed`).
2. The recipient is the address asked for and not the owner's, and the clear sharer is the owner's established signer: on a device of the owner its own, on a person asked's the one its saved grant names (`authentication`). A sharer that is anyone else, an environment included, is refused.
3. The AES part opens under the share key (`authentication`). The block's algorithm (`algorithm`). `B` and `C` are the reader's own (`authentication`).
4. The block verifies with `E` computed, `B`, `C` and `I` as carried and the owner's key (`authentication`). The signed `I` is the reader's own (`image key mismatch`). The share's JSON (`malformed`).
5. [Checking published keys](#checking-published-keys) for the recipient's pair against the recipient's address. `toSigner` is the signer of that pair and not the owner's, and the share's name is not 32 zero bytes (`authentication`). If another share in the same listing passes steps 1 to 5 for the same recipient and has another name, neither counts (`conflict`). A share that fails any of those steps is ignored: one the owner signed whose `toSigner` is not the signer of the recipient's pair counts for nothing, and makes no conflict.

A removal stops new grants to the contact removed; it recalls none. The owner's earlier grants can still be verified, even for the first time after the removal, and replies they authorise count. A share verifies what the owner signed of the capsule: only its addressee can open it and test its keys. No card slip or profile is needed to verify a signoff.

## Card slip (0x08)

The owner writes one slip with each share, holding that recipient's card, so that everyone on the brief can look up the recipient's name. A person asked looks up the owner's name with the card saved with its grant.

| Offset | Length | Field |
|---:|---:|---|
| 0 | 53 | Header, type `0x08` |
| 53 | 32 | The address of the recipient of the share it goes with |
| 85 | 12 | Nonce |
| 97 | 64 | AES ciphertext of that recipient's binary card, under the card slip key |
| 161 | 16 | Tag |

The additional data is `R[0:85]`. Opening a slip:

1. The prefix checks, type `0x08` (`size`, `too short`, `unknown version`, `malformed`).
2. The clear address is the recipient of a grant on the roster, verified under the owner's signer for these ids, whose `B`, `C` and `I` are the reader's own, and is not the owner's address (`authentication`). A slip for any other address is hidden.
3. The AES part opens under the card slip key (`authentication`). The card inside names the clear address. For the reader's own address both halves equal its own card, and for an address whose card the reader accepted independently the card is that one (`authentication`).
4. [Checking published keys](#checking-published-keys) for that address, with the grant's `toSigner` as the expected signer. Only then is the [profile](#profile) opened under the card's key, before the name is shown. A slip that does not verify leaves the name unknown. A slip is a hint for looking up a profile on this brief: it never edits a contact, admits a signer or changes a grant.

## Signoff (0x07)

`p` is the length of the signoff's JSON.

| Offset | Length | Field |
|---:|---:|---|
| 0 | 53 | Header, type `0x07` |
| 53 | 32 | The signer |
| 85 | 12 | Nonce |
| 97 | 7,380 + p | AES ciphertext under the signoff key |
| 7,477 + p | 16 | Tag |

The additional data is `R[0:85]`. The plaintext is `B` at 0, `C` at 32, `I` at 64, `G` at 96 and `A` at 128, 32 bytes each, the signature block at 160, and the JSON at 7,380. The record is 7,493 + p bytes.

### Writing a signoff

A signer writes a signoff only for a content of a spec version it reads. A person asked uses its saved grant's name as `G` and 32 zero bytes as `A`. The owner uses 32 zero bytes as `G` and computes `A` from the answer it sent. Each computes `I` from its own image key.

**The owner's evidence.** Before it first sends its ordinary answer, the answering device saves the hash of the exact record it will send and its own UTC time, rounded down to the whole second, and keeps both across retries; the saved time is the owner's `at`. An answer this device has queued and not yet sent authorises no signature. On a brief it has shared, only that device signs the owner's signoff: it fetches the stored answer with the owner's ordinary read, holds it to its cap, requires `H` of the whole record to be the hash it saved (`authentication`), opens it as [The answer record](wire.md#the-answer-record) says and converts its response ([The owner's signoff](#the-owners-signoff)). With no saved evidence of its own sent answer, a device refuses to sign the owner's signoff (`authentication`): the posting environment also holds the answer key and could write an answer record, and the owner's signoff says that the answering device saw the record it sent stored. Losing the evidence can leave the owner's signoff missing.

**One signature.** A signer signs once, encrypts once and keeps the finished signoff before it first sends it. After a lost request or reply, a restart included, it sends those exact bytes until the relay stores them; it never sends a newly signed or encrypted replacement, since a statement built again can't give the same randomised signature or nonce. If the finished record is lost after it was sent, a device uses a saved copy, or verifies the stored signoff against the fixed statement.

### Opening a signoff

Also when a device reads its own inbox's signoff. The owner principal is the inbox's own on a device of the owner, and the saved grant's on a recipient's device. The roster is the verified grants of the listing served for this brief, and the caller says whether a fetch of grants is still under way.

1. The prefix checks, type `0x07` (`size`, `too short`, `unknown version`, `malformed`).
2. The clear signer is the signer asked for, if one was (`authentication`), and is the owner's or the `toSigner` of a grant on the roster: otherwise pending while a fetch of grants is under way (the signoff is hidden and its bytes dropped, and once the fetch ends the reader asks for signoffs by authorised signer, keeping no queue of unknown signers), and `authentication` when none is. The AES part opens under the signoff key (`authentication`).
3. The block's algorithm (`algorithm`). `B` and `C` are the reader's own (`authentication`). For the owner's signer, `G` is 32 zero bytes; for any other, `G` is not, `A` is 32 zero bytes, and `G` names a grant on the roster whose `toSigner` is the clear signer (`authentication`, even while a fetch is under way).
4. The block verifies for the clear signer, with `D` the owner's established key for the owner's signoff, and `B`, `C`, `I`, `G` and `A` as carried (`authentication`). Within the listing served, a signing principal with two statements of different names counts for neither (`conflict`). Another record of the listing counts as a statement here only if it passes steps 1 to 4 for the same signer, its block verifying included; its `I` and its payload play no part, so a second statement with another image key, or with a payload step 5 would refuse, still conflicts, while a record that fails any of those steps, one whose signature does not verify included, is ignored. A record byte for byte the same as this one is the same statement. Then the signed `I` is the reader's own (`image key mismatch`).
5. The payload, as [JSON payloads](#json-payloads) says (`malformed`, `unsupported`). When a device of the owner reads the owner's signoff, it opens the stored ordinary answer (pending until it has it; over 262,144 bytes is `size`), and `A` is the commitment to that record and the signed response is the conversion of its response, overall note and every entry kept compared in order, scalar for scalar (`authentication`). A person asked sees the owner's signed word.
6. When a reply is shown beside one question, `G` names that question's grant (`authentication`).

Within one listing, the same statement twice is one signoff, and two addresses with one signing principal count once. A reader keeps no names or conflicts from one read to the next. A signoff is shown or counted only once every step has passed.

## Passed-on (0x09)

A device of the owner opens the ordinary cancellation, or the answer and the outcome that names it, as [Wire format](wire.md#records) says, and passes the kind and the text on, a `null` reason included. `S` commits to the whole ordinary outcome or cancellation record. For an outcome, `A` commits to the answer record whose hash the outcome names; for a cancellation, `A` is 32 zero bytes. The JSON's keys are in the order `kind`, `text`, encoded as the owner's signoff is, so that two devices passing the same source at the same `Q` sign the same statement. `p` is the length of the JSON.

| Offset | Length | Field |
|---:|---:|---|
| 0 | 53 | Header, type `0x09` |
| 53 | 32 | The owner's signer |
| 85 | 4 | Sequence `Q` |
| 89 | 12 | Nonce |
| 101 | 7,348 + p | AES ciphertext under the passed-on key |
| 7,449 + p | 16 | Tag |

The additional data is `R[0:89]`. The plaintext is `B` at 0, `C` at 32, `A` at 64 and `S` at 96, 32 bytes each, the signature block at 128 and the JSON at 7,348. The record is 7,465 + p bytes. The signature binds `Q`'s four bytes.

**Opening a passed-on record**, also on a read of a device's own write:

1. The prefix checks, type `0x09` (`size`, `too short`, `unknown version`, `malformed`).
2. The clear signer is the owner's: the inbox's own on a device of the owner, the saved grant's on a recipient's (`authentication`). `Q` is not zero (`malformed`). The AES part opens under the passed-on key (`authentication`).
3. The block's algorithm (`algorithm`). `B` and `C` are the reader's own (`authentication`). The block verifies with the owner's key and `B`, `C`, `Q`, `A` and `S` as carried (`authentication`).
4. The JSON, its kind and its text (`malformed`). A cancellation has `A` of 32 zero bytes and `Q` of 1 (`malformed`).

The opening ends there for a person asked and for the owner alike. A reader shows the verified record the relay serves, and a cancellation is final. A reader pairs a passed-on outcome with the owner's signoff only when both verify for this owner and brief, the owner's signoff counts in the listing, and their `A` match.

**Writing a passed-on record** (`passed-on writer`):

1. Fetch the stored head. If there is one, open it by steps 1 to 4 above, whose refusals are that procedure's.
2. Open the current ordinary source, and for an outcome its answer; with one missing, the write is pending. The source record is held to its cap (`size`). If the head's `S` commits to this source, the write is done, with nothing signed. A head already there and a source or head that is a cancellation is `conflict`: a cancellation is written only where there is no head, and never replaced.
3. `Q` is the head's plus one, or 1 with no head; past 4,294,967,295 is `unsupported`. A device signs one record at a time. If the record it saved carries this source at this `Q`, it sends those exact bytes; otherwise it signs and encrypts once. The write sends `H` of the exact ordinary source, and names either no head or `H` of the exact head it just fetched ([Relay checks and reach](#relay-checks-and-reach)). It saves the finished record and both of those before it sends, retries an uncertain write with them, and after a refusal starts again at step 1.

## Profile

One encrypted profile belongs to one address. `p` is the length of the profile's JSON.

| Offset | Length | Field |
|---:|---:|---|
| 0 | 1 | Version: `0x01` |
| 1 | 32 | The address |
| 33 | 12 | Nonce |
| 45 | 7,220 + p | AES ciphertext under the profile key |
| 7,265 + p | 16 | Tag |

The additional data is `R[0:33]`. The plaintext is the signature block at 0 and the JSON at 7,220. The profile purpose binds the address. An edit opens the stored profile and writes its `n` plus one, or 1 with none stored; past 9,007,199,254,740,991 the writer refuses (`unsupported`). It is stored with `PUT /profile` under a conditional write. After an uncertain write a device may send the same bytes with the same condition again. On a read after uncertainty or a failed condition it opens the profile stored: the same bytes confirm the edit; if any write of this edit was uncertain, it keeps another verified profile it finds and the person makes the edit again if they still want it; after a definite refusal with nothing uncertain, it makes the edit again at the next `n` over the profile it found.

**Opening a profile**, also an inbox's own on another of its devices:

1. The prefix checks (`size`, `too short`, `unknown version`).
2. The address is the expected card's (`authentication`). For the inbox's own profile, the address, profile key and keys are those of its root; otherwise [Checking published keys](#checking-published-keys) for the expected address (pending without the pair).
3. The AES part opens under the card's profile key, or the inbox's own (`authentication`). The block verifies with the expected signer and key and the profile purpose (`algorithm`, `authentication`).
4. The JSON and the profile's fields (`malformed`).

A reader shows the profile the relay serves once it verifies. A profile vouches for a name; an inbox's signed invite vouches for the act of inviting, so a holder of a card can't make an invite that shows that name.

## Contact-book entry

Each entry is private to the devices of the inbox that accepted the contact, and names one peer. `p` is the length of the entry's JSON.

| Offset | Length | Field |
|---:|---:|---|
| 0 | 1 | Version: `0x01` |
| 1 | 32 | The peer's address |
| 33 | 4 | Key version V, 0 to 4,294,967,295 |
| 37 | 12 | Nonce |
| 49 | p | AES ciphertext of the JSON, under the key V selects |
| 49 + p | 16 | Tag |
| 65 + p | 32 | Writer tag |

The additional data is `R[0:37]`, so the address and V are authenticated. The **writer tag** is `HMAC-SHA256(contacts writer key, R[0:65 + p])`: it covers the whole encrypted entry, V and the AES tag included, and only a device of the inbox can make it. V = 0 selects the device-only contacts key and V from 1 up the book key of version V. A **tombstone**, the encrypted record of a removal, has V = 0, and an active entry V of at least 1. An accepted invite gives the card; sharing a brief gives no entry.

### Key version

The relay serves the book's current key version, `keyVersion`, with `GET /contacts`: a whole number from 1 to 4,294,967,295 that it never lowers. It is 1 today. A later entry may raise it, to give other readers access to the book, and a device written to this spec keeps working when it does:

- A writer encrypts an active entry under the `keyVersion` of the listing it read for the write, and a tombstone under V = 0, so a removal never meets a stale version.
- The relay takes a retry of exactly the bytes it holds before it checks any key version. It then requires V to be `keyVersion` for an active write and 0 for a tombstone. A stale V, at least 1 and below `keyVersion`, is `409 precondition_failed`, which a device answers by reading the book again, which brings the new `keyVersion`, and treating the entry it finds as after any lost race.
- An inviter's admission of a contact it already holds as active sends the held entry again only if its V is `keyVersion`. Otherwise it encrypts the same JSON again under `keyVersion` with a fresh nonce, keeping the generation, card, signer and `addedAt`, under the condition of the exact entry held.

### Opening one's own entry

The same for an active entry and a tombstone.

1. The prefix checks (`size`, `too short`, `unknown version`).
2. The address is the peer asked for and not the reader's own (`authentication`). The writer tag verifies, in constant time, under the contacts writer key of the reader's root (`authentication`). Only then does the AES part open, under the device-only contacts key for V = 0 and the book key of version V otherwise (`authentication`). An entry whose writer tag fails is never decrypted, so a reader given a book key, who can't make the tag, can make no entry a device opens.
3. The strict JSON rules, and `kind` and `source` are strings (`malformed`). If either names a kind or source this reader does not know, it keeps the whole encrypted entry byte for byte, refuses it as `unsupported`, hides it, and never shares from it, rewrites it or deletes it: not while syncing the book, removing the contact, or taking a new invite for the same address. A list that leaves an entry out never asks to delete it. The device stops holding the unsupported entry only when an entry of a kind and source it knows, for the same address, opens by every step of this procedure with a generation higher than that of the entry it holds, or with none held: that entry then becomes the held one and the unsupported record is dropped. One of the held generation opens and leaves the unsupported record held, and a lower one is `stale` and changes nothing. While a device holds an unsupported record for an address, it writes no share to it (`unsupported` at step 0 of `share`), whatever entry it holds beside it.
4. For a person and a link: every field, the card's form included (`malformed`); the card's address is the clear address (`authentication`); V is 0 for `"removed"` and at least 1 for `"active"` (`malformed`). The entry is compared with the one this device holds for the address in this inbox's book at this relay: the last it verified on a read, or the relay confirmed stored under a conditional write. A write it has not seen confirmed never takes the held entry's place, and a write the relay reports stored takes it only if its generation is not lower, so a retried admission answered with success never replaces a newer tombstone; such a success confirms receipt only, and the device reads the book before it holds the entry. A lower generation is `stale` and changes nothing. Otherwise the entry becomes the held one if none is held, and an equal or higher generation replaces the held one, but only once the whole opening succeeds: a removed entry after this step, an active one after step 5. A refusal or a pending check at any step changes nothing.
5. For an active entry, [Checking published keys](#checking-published-keys) for its address and signer (pending without the pair). Its signer is not the reader's own (`authentication`), and no other active entry this device holds has its signing principal (`conflict`): the entry held first stays usable until the person removes one. A removed entry can still confirm the signer of an owner's grant, also one first verified after the removal. A name is shown from the [profile](#profile), opened under the card's key.

### Writing and removing

Admissions of one address are made one at a time. The writer checks the peer's pair, the signer rules of step 5 and the profile. For the first accepted invite it writes an active entry with the card chosen, the checked signer, the time of the admission and generation 1. A second invite from a peer already active with the same card and signer leaves the entry as it is; another card or signer is `conflict`.

Removing an active contact writes the same JSON with `state` set to `"removed"` and the generation plus one, as a tombstone. A new admission over a tombstone needs the person's confirmation on that device, and writes the active entry with the new admission time and the generation plus one, under the condition of that tombstone. If the relay refuses a new admission, the device keeps its held entry and can still open the relay's. A write that leaves the entry's state as it was keeps the generation. A generation past 9,007,199,254,740,991 is `unsupported`.

Every edit of a known entry keeps the fields it does not know. An active entry's `state` is written as the literal ASCII `"active"`, with no escape, and its generation in decimal digits, and its JSON is at most 3,997 bytes (`size`), so that its tombstone fits the 4,096-byte cap: `"removed"` is one byte longer, and the generation may gain a digit. An active entry's key version is 1 to 4,294,967,295 (`malformed`). A writer refuses an entry for its own address, and an active entry with its own signer (`malformed`). A removal that can't fit while keeping every field is refused (`size`), and one that can't keep an unknown field or raise the generation is refused (`unsupported`): the entry stays as it was and the removal is reported failed.

A book write sends the encrypted entry as the whole body of `PUT /contacts/:address`, or the tombstone as that of `DELETE /contacts/:address`, under a conditional write on the exact entry it replaces or, for a new one, on there being none; a removal always replaces an entry. An inviter's admission sends its condition in its body ([Relay checks and reach](#relay-checks-and-reach)). A removal stores the tombstone and ends the connection in one request. After a lost race a device reads and opens the entry that won, and applies these rules to it before it writes again.

## Invites

An inbox invites one person by a link it sends them over a channel of its own choosing. The link gives the invitee the inviter's card and an **invite secret**; the inviter files a signed invite and a pending invite with the relay; the invitee checks the invitation and leaves an **acceptance**, which connects the two inboxes for the rest of the invite's life; the inviter's device then opens the acceptance and **admits** the invitee, which makes the connection lasting and uses the invite, or **withdraws** the invite. An invite grants no access to any brief.

### Invite link

| Offset | Length | Field |
|---:|---:|---|
| 0 | 1 | Link version: `0x01` |
| 1 | 1 | Purpose: `0x03`, a person inviting one person |
| 2 | 32 | The inviter's address |
| 34 | 32 | The inviter's profile key |
| 66 | 32 | The invite secret: 32 bytes from the system's secure random source, new for each invite |
| 98 | s | The relay's origin: every remaining byte |

`L` is the decoded payload exactly, and `s` its origin's length. Bytes 2 to 65 are the inviter's card. For purpose `0x03`, `s` is 1 to 100 and `L` is 99 to 198 bytes. The origin is the inviter's own relay origin, serialised as [the server of a pairing link](pairing.md#pairing-a-computer-by-qr-code) is, and limited as an API URL is ([An agent-side client](clients.md#an-agent-side-client), Configuration): `https://`, or `http://` for `localhost` or `127.0.0.1`, with no path; it is ASCII, with no length in front, no `/` after the authority, and no path, query or fragment. Writers copy those bytes, and readers compare them, byte for byte, with the origin they are configured with.

The link's text is exactly the 32 ASCII bytes `https://briefingroom.dev/invite#` and then the canonical base64url of `L`: for purpose `0x03`, 164 to 296 characters. A reader takes an invite only under exactly this prefix, and never reads an invite under the prefix of a pairing link, `briefingprotocol://pair/`. Purpose `0x03` is assigned in the purposes the [pairing links](pairing.md#pairing-a-computer-by-qr-code) share, so no pairing or linking purpose will ever be `0x03`, and a pairing scanner refuses one by its own rules. The relay is named by the origin inside the payload, not by the prefix. The secret travels in the fragment, which a browser does not send to a server; a page served at the link could still read it.

```
invite id = H("briefingprotocol/v1/invite/id" || invite secret)
```

The **expiry** is eight bytes, an unsigned count of seconds since 1970-01-01T00:00:00Z without leap seconds. When it files an invite, the inviter takes its UTC time rounded down to the whole second and adds 604,800 seconds (seven days). A device or a relay holds an invite expired once its own clock reaches that second. A device compares the authenticated expiry with its own whole UTC second at every check, holding all 64 bits, so every value is an expiry and no two different ones compare equal. Acceptance and admission each happen before the expiry.

### Signed invite

| Offset | Length | Field |
|---:|---:|---|
| 0 | 1 | Version: `0x01` |
| 1 | 8 | The expiry |
| 9 | 4,627 | The inviter's ML-DSA-87 signature of the invite statement over the id, its own address, this expiry and `H(L)` |

It is exactly 4,636 bytes. So the inviter vouches for the whole link, its origin and profile key included, without giving the relay the link.

**Opening a signed invite**, given the invite id, the inviter's address and `L`:

1. The prefix checks (`size`, `too short`, `unknown version`).
2. [Checking published keys](#checking-published-keys) for the inviter's address.
3. `L` is at most 1,512 bytes (`size`), holds the card and secret given, and the id is the one its secret gives (`authentication`). With algorithm `0x01` and the pair's `D`, the signature verifies over the invite statement for the id, the address, this record's expiry and `H(L)` (`authentication`). The authenticated expiry is returned.

### Reading an invite link

1. The text is at most 2,048 UTF-8 bytes (`size`), checked before any prefix matching, URL parsing or decoding. It starts with exactly the invite prefix, and the rest is a non-empty canonical base64url encoding (`malformed`). The text is read as it was spelled, never as a URL library writes it out again.
2. The payload is at most 1,512 bytes (`size`), and its first byte is `0x01` (`unknown version`).
3. It has a purpose byte (`too short`), which is `0x03` (`purpose`). Then it is at least 99 bytes (`too short`) and at most 198 (`malformed`).
4. The origin is exactly the reader's own relay origin (`server`), and the inviter is not the reader's own address (`authentication`). The reader makes no request before these checks pass, and never goes to an origin a payload names.
5. The reader computes the id, fetches the signed invite by it (`GET /invites/:id/signed`) and opens it by [its procedure](#signed-invite), whose refusals are its own. An expired invite is `stale`. It opens the inviter's [profile](#profile) with the link's card, and checks the expiry again against its clock (`stale`) before it shows the invitation and the inviter's name.
6. On the person's confirmation it checks the expiry again (`stale`) and writes the [acceptance](#acceptance) for the id and the inviter's address. The relay may refuse an invite that is withdrawn, missing, expired or used, and a definite refusal makes no contact. An uncertain write is sent again with the same bytes while the invite lives. Once the relay confirms the write for this id and inviter, the reader saves the inviter's card by the rules of [Writing and removing](#writing-and-removing). An id or inviter other than the one written is `authentication`.

A genuine link can be passed on. Whoever holds it can accept it once.

### Pending invite

The inviting inbox files one encrypted record for each invite, so that any of its devices can recover the link and admit the invitee. A pending invite of version `0x01` is for an invite link of version `0x01` and purpose `0x03`.

| Offset | Length | Field |
|---:|---:|---|
| 0 | 1 | Version: `0x01` |
| 1 | 32 | The invite id |
| 33 | 32 | The inviter's address |
| 65 | 8 | The expiry, as in the signed invite |
| 73 | 12 | Nonce |
| 85 | 32 + s | AES ciphertext under the pending invite key |
| 117 + s | 16 | Tag |

The additional data is `R[0:73]`. The plaintext is the 32-byte secret and then the `s` bytes of the link's origin, with `s` from 1 to 100, so the record is 134 to 233 bytes.

**Opening a pending invite:**

1. The prefix checks (`size`, `too short`, `unknown version`).
2. The id is the one asked for and the address the reader's own (`authentication`). The AES part opens under the reader's pending invite key (`authentication`).
3. The authenticated expiry is later than the device's whole UTC second (`stale`).
4. The id is the one the decrypted secret gives (`authentication`), and the decrypted origin is exactly the reader's own relay origin (`server`). `L` is rebuilt as `0x01 || 0x03 || own address || own profile key || secret || origin`.

A device erases its copy of a secret once the relay reports the invite withdrawn, used or expired.

### Acceptance

The invitee checks the signed invite and the inviter's profile as [Reading an invite link](#reading-an-invite-link) says, signs the acceptance statement, and seals its own binary card and that block to the inviter's checked `X`. There is no JSON, and the invitee never gives the relay `L`.

| Offset | Length | Field |
|---:|---:|---|
| 0 | 1 | Version: `0x01` |
| 1 | 32 | The invite id |
| 33 | 32 | The inviter's address, copied from `L` |
| 65 | 1,120 | HPKE `enc` |
| 1,185 | 7,300 | HPKE ciphertext, its tag included |
| 8,485 | 32 | Outer tag |

The HPKE `info` is the 37 ASCII bytes `briefingprotocol/v1/invite/acceptance` and then `L`, 136 to 235 bytes, with empty additional data. The plaintext is exactly 7,284 bytes: the invitee's card at 0 and the signature block at 64. The record is exactly 8,517 bytes. The signature binds the id, the inviter's address and the invitee's address, and holds no card key or secret. The **outer tag** is `HMAC-SHA256(invite tag key, L || R[0:8485])`, binding `L` and every byte before it, the clear inviter included: it shows a holder of the link wrote the acceptance before anything is decapsulated. The relay records the accepting inbox's address beside the record, from the token that sent it.

**Opening an acceptance**, on each device of the inviting inbox:

1. The prefix checks (`size`, `too short`, `unknown version`).
2. The id is the one asked for and the clear inviter is the reader's own address (`authentication`). The reader fetches the live [pending invite](#pending-invite) for this id and opens it by its procedure, whose refusals are its own, and uses its rebuilt `L` and the tag key of its secret.
3. The outer tag verifies, in constant time (`authentication`). Only then does HPKE open under the reader's X-Wing private key, to exactly 7,284 bytes (`authentication`).
4. The block's algorithm (`algorithm`). The card's address is not the inviter's and is the accepting address the relay recorded for this id (`authentication`). [Checking published keys](#checking-published-keys) for that address, and the block's `D` is the pair's (`authentication`).
5. The acceptance statement verifies for the id and both addresses, in that order (`authentication`). The reader opens the invitee's [profile](#profile) under the card's key.
6. The admission, by the rules of [Writing and removing](#writing-and-removing) (`stale`, `conflict`, `unsupported`, or the entry's own refusals), with the expiry checked again just before (`stale`). It sends the entry under the book's condition; for a contact already active, the entry it holds, under its exact condition, encrypted again under the current key version if its own is older ([Key version](#key-version)). If the relay reports the invite used, the reader reads its book. A retry of an admission never restores a removed contact. No connection row alone allows a grant.

If the relay reports the invite used when a device asks for its pending invite, the device reads its book too. A device missing something it needs for a live invite (its secret, origin, published keys or a usable profile) leaves a new admission pending and tries again within the invite's life. Once the pending invite has verified, a bad tag, seal, signature or binding refuses those bytes. A failure for lack of evidence never deletes anything.

## Relay checks and reach

Requests of the [Relay API](relay.md), under its base path, with its errors, version header, rate limits and [Notifications](relay.md#notifications). Every one takes a phone token: an environment's token is `403 forbidden`, so **an environment has no reach of sharing at all**. A path holding a `%` is `404 not_found`, before the token is read: every id and address in these paths is of the hash form, which needs no escape, so each has one spelling. An id, address or brief id in a path that is not of its form is `404 not_found`. Records go in and out as raw bytes, `application/octet-stream`, served with `Cache-Control: no-store` and with nothing changed; a list gives each record as base64url in JSON. A body is held to its cap, `413 too_large` over it, and its other lengths are `422 invalid`.

**The relay opens nothing.** It can compute public hashes, check public keys and compare bytes; it verifies no signature, checks no secret tag and decrypts nothing. Of each new record it reads the version byte, the type and both ids where there is a header, and the clear fields the table below names, and refuses with `422 invalid` a version or framing it does not read. The rules of [Relay API](relay.md) for a brief's own records (What the server does with a record) are unchanged. On a write, the caller's token and rate limit are checked first, and the body's cap before anything in it is read.

**Conditional writes.** A profile, a contact entry and the passed-on head are replaced only under a condition: `If-None-Match: *` for a first write, or `If-Match` with the SHA-256 of the exact record replaced, as 64 lowercase hex characters in double quotes. Both headers, or either of another form, is `422 invalid`; neither is `428 precondition_required`; and these are checked before the body is read. A condition that does not hold is `409 precondition_failed`, which leaves the stored record as it was. The same bytes as the record stored, sent again, are `200` whatever the condition, except where the table says otherwise.

**Reach and `409 no_keys`.** A brief, invite, address or record the caller can't reach, or that does not exist, is `404 not_found`. The poll's four markers for sharing are in [Phone](relay.md#phone). Each write that names the caller's address, signer or inbox (a profile, an invite, an acceptance, a share, a signoff or a passed-on record) is `409 no_keys` until the caller's inbox has published its pair.

**Every relay serves these requests**, as a relay requirement of [2026-12-15](changelog.md#2026-12-15): a relay that states that date or a later one serves them all ([The version header](relay.md#the-version-header)), and an answering client that offers sharing makes them only of such a relay ([Sharing](clients.md#sharing)).

| Request | Result |
|---|---|
| `GET /sharing` | `200 { "address", "contacts", "pendingInvites", "waitingSharedBriefs" }`: the inbox's published address (`null` before it publishes), how many entries of its book are not removed, how many of its invites are live and unexpired, accepted or not, and how many briefs shared with it are waiting. |
| `PUT /keys` | Body: the 3,808-byte published pair. `201 { "address" }` when it binds the pair to the caller's inbox and its address to that inbox, for good; `200 { "address" }` for the same pair again. `413 too_large` for a longer body, `422 invalid` for a shorter one, or a pair that fails the `X` checks of [Checking published keys](#checking-published-keys); `409 keys_published` when the inbox has published another pair; `409 address_taken` when another inbox holds the address. |
| `GET /keys/:address` | `200` with the pair as stored, to any device; `404 not_found` when no inbox has published one. |
| `PUT /profile` | Body: the caller's profile, at most 16,384 bytes, under a conditional write. `201` for the first, `200` for a replacement or the same bytes again, with no body. `422 invalid` for an empty profile, another version byte, fewer than 7,281 bytes, or an address that is not the caller's. |
| `GET /profiles/:address` | `200` with the profile as stored, to any device; `404 not_found` when there is none. |
| `GET /contacts` | `200 { "keyVersion", "contacts": [{ "address", "entry", "connection" }] }`: the book's current key version, then every entry of the caller's book, tombstones included, in the order first stored, `entry` its record as base64url and `connection` `"admitted"`, `"provisional"` or `null`; then each connected peer with no entry, `entry` `null`. |
| `PUT /contacts/:address` | Body: an active entry for the address, at most 4,096 bytes, under a conditional write. `201` for a new entry, `200` otherwise, with no body. See below. |
| `DELETE /contacts/:address` | Body: the tombstone for the address, under `If-Match` (`If-None-Match: *` is `428 precondition_required`). `200`, no body. It stores the tombstone in place of the entry and ends every connection between the two inboxes, admitted or provisional, either way round. The tombstone already stored, sent again, is `200`, ends every connection again, and counts as a removal at that moment. |
| `POST /invites` | Body: the signed invite, then the pending invite, 4,770 to 4,869 bytes, split at byte 4,636. `201 { "id" }`, or `200 { "id" }` for the same two records again from the same inbox while the invite is live, which does not renew it. See below. |
| `GET /invites` | `200 { "invites": [{ "id", "state", "expiresAt", "acceptedBy" }] }`: the caller's invites that have not expired, oldest filed first, `state` `"live"`, `"withdrawn"` or `"used"`, and `acceptedBy` the accepting address or `null`. `expiresAt` is the expiry with milliseconds, `2027-01-17T01:00:00.000Z`. |
| `DELETE /invites/:id` | No body: one byte is `413 too_large`. `200`, no body: the invite is withdrawn, and a provisional connection its acceptance made ends. Again on a withdrawn invite, `200`, until the relay forgets it (below). `409 invite_used` for a used one, `409 invite_expired` past its expiry; another inbox's invite, or one the relay has forgotten, is `404 not_found`. |
| `GET /invites/:id/signed` | `200` with the signed invite, to any device, until it expires, unless withdrawn; `404 not_found` otherwise. |
| `GET /invites/:id/pending` | `200` with the pending invite, to the inviter's devices, while it is live and unexpired. `409 invite_withdrawn` or `409 invite_used` once it is no longer live, `404 not_found` past its expiry or for another inbox. |
| `PUT /invites/:id/acceptance` | Body: the acceptance, exactly 8,517 bytes. `201`, or `200` for the same bytes again from the same inbox until the invite expires, unless withdrawn; no body. See below. |
| `GET /invites/:id/acceptance` | `200` with the acceptance as stored, to the inviter's devices until the invite expires, with the header `Briefing-Protocol-Accepted-By` holding the accepting inbox's address as the relay recorded it; `404 not_found` when there is none. |
| `PUT /invites/:id/admission` | Body: a one-byte condition on the book, a 32-byte field, then the active entry for the invitee, 130 to 4,129 bytes. `200`, no body. See below. |
| `PUT /briefs/:id/shares/:address` | Body: the share, then its 177-byte card slip, 8,870 to 32,945 bytes. `201`, or `200` for the same two records again, which adds no one, whatever has changed since; no body. See below. |
| `GET /briefs/:id/shares` | `200 { "shares": [{ "address", "share", "slip", "sharedAt" }] }`, in the order stored, to anyone on the brief; `404 not_found` to anyone else. |
| `PUT /briefs/:id/signoffs` | Body: the caller's signoff, at most 278,528 bytes. `201`, or `200` for the same bytes again from the same inbox, also once the brief has stopped waiting; no body. See below. |
| `GET /briefs/:id/signoffs` | `200 { "signoffs": [{ "address", "signoff", "signedAt", "device" }] }`, in the order stored, to anyone on the brief. `device` is `null` but on the caller's own inbox's row, where it is the `id` of a device ([Devices](relay.md#devices)): for the owner's signoff, the device that stored the brief's answer, and otherwise the device that stored the signoff. |
| `PUT /briefs/:id/passed-on` | Body: the raw 32-byte SHA-256 of the complete ordinary outcome or cancellation record it copies, then the passed-on record, 7,497 to 32,800 bytes, under a conditional write on the head. `201` for the first head, `200` for a replacement or the head stored sent again; no body. See below. |
| `GET /briefs/:id/passed-on` | `200` with the head as stored, to anyone on the brief; `404 not_found` when there is none. |
| `GET /shared-briefs` | `200 { "briefs": [Shared] }`: the briefs shared with the caller's inbox, the 500 waiting ones stored earliest, oldest first, then the 100 newest of the rest, newest first. |
| `GET /shared-briefs/:id` | `200 Shared` for a brief shared with the caller's inbox. |
| `GET /shared-briefs/:id/record` | `200` with its brief record as stored. |
| `GET /shared-briefs/:id/uploads/:uploadId` | `200` with the bytes of an upload the brief's own environment made for that brief and finished, served as `GET /uploads/:id` serves an attached one. |
| `GET /sharing/sent` | `200` with what the caller's `GET /briefs` returns, and `"sharedIds"`, the ids of those briefs it has shared. |

A brief shared with the caller is described by `Shared`, which has no environment name or name tag, and no record or hash of the answer, outcome or cancellation:

```jsonc
{
  "id": "br_8f3k2m9xq4tz5w7n1c6v",
  "keyId": "ek_7q2m9xk4t8vb3n6w1c5z0rj2h",
  "status": "waiting",                    // as Meta's
  "sharedBy": "c4f1…",                    // the owner's address
  "createdAt": "2026-12-10T01:00:00Z",
  "sharedAt": "2026-12-10T01:05:00Z",     // when the share to the caller was stored
  "answeredAt": null,
  "doneAt": null,
  "cancelledAt": null,
  "signoffs": 0,                          // how many inboxes have a signoff stored on it
  "signed": false                         // whether the caller's inbox is one of them
}
```

`signoffs` counts inboxes, not signers: an inbox that published another's signing key could file a copy of that signer's signoff as its own. A client counts signers from the records that verify, never from these numbers.

**`PUT /contacts/:address` in full.** The entry's version byte is `0x01`, it is at least 97 bytes, and its clear address is the one in the path, which is not the caller's own (`422 invalid`). Unless it is exactly the entry stored, in the same state, which is `200`, its V is from 1 to `keyVersion` (`422 invalid`); a V below `keyVersion` is `409 precondition_failed`; the caller has a connection to the address, admitted or provisional and unexpired (`409 not_connected`); the condition holds (`409 precondition_failed`); and a relay may limit how many entries that are not removed a book holds (`409 too_many_contacts`). A tombstone sent to `DELETE` has V = 0 (`422 invalid`), needs no connection, and always replaces an entry, so a book with none is `409 precondition_failed`.

**`POST /invites` in full.** Both records' version bytes are `0x01`, their expiries are the same, and the pending invite's address is the caller's (`422 invalid`). An id already filed is `409 invite_exists`, but for the same two records again as above. The expiry is later than the relay's clock and at most 605,100 seconds after it, the seven days and 300 seconds for an inviter's fast clock (`422 invalid`); the signed expiry still governs acceptance and admission. A relay may limit how many live invites an inbox has (`409 too_many_invites`). The relay files both records under the pending invite's id and the caller's address, together, and never receives `L` or verifies the signature.

**`PUT /invites/:id/acceptance` in full.** The version byte is `0x01` and the clear id is the path's (`422 invalid`). The inviter's own inbox is `409 own_invite`. Every other acceptance that can't be taken is the one answer `409 invite_unavailable`, so that a caller holding an id and a guessed address learns neither whether the guess was right nor what became of the invite: an invite never filed, expired, withdrawn, used or already accepted; an acceptance whose clear inviter is not the address the invite was filed under; and one from an address the inviter has removed at or after the moment the invite was filed. Otherwise the relay stores it with the caller's inbox and address, and connects the two inboxes provisionally until the invite's expiry, unless admission makes the connection lasting first or withdrawal ends it.

**`PUT /invites/:id/admission` in full.** The condition byte is `0x00`, for no entry, with a field of 32 zero bytes, or `0x01`, with the field the raw SHA-256 of the exact entry replaced; anything else is `422 invalid`. The entry's version byte is `0x01` and it is at least 97 bytes (`422 invalid`). Only a device of the inviting inbox acts on the id (`404 not_found`, also once the relay has forgotten the invite). The same body again on the invite it used is `200`, writing nothing, even past expiry or after a later removal, until the relay forgets the invite. Otherwise, in this order, the invite is live and unexpired (`409 invite_withdrawn`, `409 invite_used`, `409 invite_expired`), has an acceptance (`409 not_accepted`), the entry is for the address that accepted (`422 invalid`), and its provisional connection still stands (`409 not_connected`: the invitee has removed the inviter since); the book's condition holds for the entry stored, also when the entry is the same (`409 precondition_failed`), with the key version rules of `PUT /contacts/:address`; and a new entry, or one in place of a tombstone, is refused `409 too_many_contacts` where the book is at the relay's limit, as `PUT /contacts/:address` refuses it. In one transaction the relay stores the entry, makes the connection lasting and marks the invite used.

**`PUT /briefs/:id/shares/:address` in full.** Only a device of the brief's owner shares it: another inbox's brief, one shared with the caller included, is `404 not_found`. Both records' headers name the brief's key id and id, with types `0x06` and `0x08` (`422 invalid`). The address is not the caller's own, both records' recipient is the address in the path, and the share's clear sharer is the caller's signer (`422 invalid`). A share stored already for this brief and address, with other bytes, is `409 share_exists`. Then the brief is waiting (`409 not_waiting`); the two inboxes have an admitted connection and neither book holds a tombstone for the other (`409 not_connected`); and fewer than five inboxes are on the brief, the owner included, before this one (`409 too_many_people`). The relay stores the share and its slip together, once for each brief and recipient. The clear fields give the recipient reach at the relay; only the signed share lets a client count the recipient's signoff.

**`PUT /briefs/:id/signoffs` in full.** The caller's inbox owns the brief or it was shared with it (`404 not_found`). The header names the brief, type `0x07`, and the clear signer is the caller's signer (`422 invalid`). Each inbox stores one signoff a brief: another with other bytes is `409 signoff_exists`. The owner's needs the brief shared (`409 not_shared`) and its ordinary answer stored (`409 not_answered`, so never on a cancelled brief); a person asked's needs the brief waiting (`409 not_waiting`).

**`PUT /briefs/:id/passed-on` in full.** Only the owner writes it (`404 not_found` otherwise). The record's header names the brief, type `0x09`, its clear signer is the caller's, and `Q` is not zero (`422 invalid`). Unless the record is exactly the head stored (`200`, writing nothing): the brief has been shared (`409 not_shared`); a head that copies a cancellation is final (`409 passed_on_final`); the condition names the head stored, or its absence (`409 precondition_failed`); the source hash is the brief's current outcome or its cancellation, which gives the kind (`409 source_changed`); a cancellation is written only where there is no head (`409 passed_on_final`); and `Q` is above the head's, or above zero with no head (`409 sequence_too_low`). The relay can't compare `A`, `S`, the text or the kind inside the encryption with the source.

**Reach.** Only the owner and the inboxes a share is addressed to reach a shared brief, and only through the requests of this section: a share gives no reach of the owner's list, other briefs or uploads, the ordinary answer, outcome or cancellation or their hashes, or any other request of the Relay API. Shares, slips, signoffs and the passed-on record last as long as their brief. A removal ends the connection and stops new shares between the two; it recalls no grant and changes nothing already fetched.

**Checks only the relay makes.** No device repeats these, so they hold only as far as the relay keeps them ([Trust model](README.md#trust-model)): only a device of the owner shares its brief, and only to another inbox; a share is stored once for each brief and recipient; a brief has at most five inboxes on it; a new share needs an admitted connection and no tombstone in either book; each inbox stores one signoff a brief, and a person asked only while the brief waits; the owner's signoff only once the ordinary answer is stored, and an answer and a cancellation never both exist for one brief; only the owner's devices write the passed-on head, under a condition, from the current source, at a higher `Q`, and a passed-on cancellation is final; each inbox writes a profile only at its own address, and entries only in its own book, both under a condition, and an active entry needs a connection; the relay takes at most one acceptance for an invite and none after withdrawal, use or expiry, and none from an address the inviter removed after filing it; only the inviter's devices admit, and only the address that accepted; withdrawal stands even with an acceptance stored; and once an invite is no longer live the relay admits nothing and stops serving its pending invite.

**Connections.** An acceptance connects the two inboxes provisionally while the inviter's admission is pending, tracked by the invite's id. Acceptance, withdrawal, admission and expiry of one invite are taken one at a time. If withdrawal comes before an acceptance, the acceptance is refused; if the acceptance comes first, withdrawal or expiry before admission ends the provisional connection, even if the invitee already saved a contact. Admission makes the connection lasting and uses the invite; withdrawal can no longer end it, and only a removal does. Another invite's connection, and one made before, stay. A relay may forget an invite once it has expired and no connection it made still stands, some time after the expiry: from then on a request of the inviting inbox naming it is `404 not_found`, and an acceptance of it is `409 invite_unavailable`, as for an invite never filed. A device that gets `404 not_found` for an invite of its own past the invite's expiry takes it as expired, erases its copy of the secret, and for an admission it may have made reads its book.

## What sharing defends and what it does not

The [trust model](README.md#trust-model) holds for sharing, with these additions. The relay is trusted for order, time and completeness, and for the checks above. It holds no key that decrypts anything sharing carries. Devices never take its word for a public key, a name or a signature. Even with an honest relay, two reads of one object can finish out of order, so a device may for a moment show an older outcome or name.

A relay that breaks that trust can:

- show any device an older profile, an older passed-on record, or neither;
- show a removed contact's older active entry to a device that never saw the removal; if the person picks that contact, the removed person receives the keys of the new brief. A device that holds the tombstone refuses the older entry;
- show a device that holds an [unsupported entry](#opening-ones-own-entry) for an address, one of a kind or source it does not know, an older entry of a kind it knows that it has not seen: with no entry held for the address, or one of a lower generation, that entry opens, the unsupported record is dropped, and the device shares with the address again;
- within an invite's seven days, take an acceptance from anyone who holds the link after it was withdrawn or used and present it to any inviting device, or fill the one acceptance an invite takes with bytes nobody can use;
- store a second reply from one person, or a second share to one person, and show different readers different ones;
- serve a share made by a contact who holds the brief's keys: that contact appears as the owner, under their own name. It can also serve a share of a reader's own brief, which a device holding the brief as owner ignores;
- show a cancellation beside an outcome or the owner's signoff for one brief; and withhold, delay or reorder records, and show different devices different records.

None of this lets it read a content, forge a record or a name, or change bytes a key authenticates. It sees the records' lengths, who is connected to whom, and who shared which brief with whom, and when.

**What the people on a brief take on trust.** A person asked takes the owner's word that the agent wrote the brief, and for the text the owner passes on: it can check neither the sender tag nor the ordinary records. A signature names an inbox, not a person or a device: every device that holds the root, a removed one included, signs as the inbox ([Keys](wire.md#keys)). Whoever holds an invite link can become the contact, once, within seven days and until it is withdrawn. Someone removed keeps what they fetched, a profile key included, can still read the briefs shared with them before the removal, and can reply while those briefs wait.

**Publishing keys proves nothing.** An inbox can publish keys it does not hold, a removed device that still holds the root can publish the inbox's pair first, and a relay that refuses or misassigns a publication can keep an address from being used. Before the first publication only the inbox's devices hold `D`, and an environment's credential gives only `X` and `H(D)`. A copied pair alone can't decrypt or sign, and readers check a pair against an address they hold independently before they use either key.

**Between one person's devices.** If two of an inbox's devices sign a reply at once, the relay keeps the first. A retried removal can end a connection another device of the same inbox made in the meantime. The relay still takes a delayed acceptance sent before another device of the accepting inbox removed the inviter, and the inviter's admission makes it lasting; the accepting inbox's tombstone still blocks shares between the two, but the person sees the connection again until either side removes the other.

## Worked examples

[`vectors/sharing/`](../vectors/sharing) has every key, statement and record of this part worked out from the [crypto vectors](../vectors/crypto) and a second inbox, and records and requests that must be refused, each with its procedure, kind and step; [its README](../vectors/sharing/README.md) says how to test against them. The example signatures there come from fixed randomness so that they can be reproduced; an implementation signs with fresh randomness and verifies the examples' signatures, and never compares a signature it made with one of theirs.
