# Wire format

Part of [the Briefing Protocol spec](README.md). The bytes: notation and forms, the algorithms, ids, keys, the credential, the name tags, the five records of a brief, how a reader opens a record before it reads its plaintext, the version numbers on the wire, and every label the spec defines. What each plaintext holds is in [Brief format](format.md). The records, keys and signatures of sharing are in [Sharing](sharing.md).

## Encryption

Everything here is exact: two implementations written from this text alone must derive the same keys and open each other's records. [`vectors/crypto/`](../vectors/crypto) has every value below worked out from one root, one record of each type, and records that must be refused, for pairing a computer and linking a device by QR code the links, pairing ids and seals, with links and seals that must be refused, and for linking the check codes, proofs, refused tokens and proofs, and device names; its README says how to test against them.

**Notation.** A byte is written `0x01`. `a || b` is the bytes of `a` followed by the bytes of `b`. Numbers wider than a byte are big-endian. A label or an id "as ASCII" is one byte per character, with no terminator and no length in front. base64url is RFC 4648 section 5 without `=` padding. Hex is lowercase.

**Forms.** An id, a hash, a token or a seal's text is defined in this file by its words: its prefix, its exact length and the characters allowed at each place. A string has the form only when it is exactly that long and every character is one the words allow, so the whole string is consumed, with nothing before or after it, not even a final line feed. A character here is one Unicode scalar value, never a Swift `Character` (a grapheme cluster), and every character any of these forms allows is ASCII, so a string of a form is one byte per character, and one holding any other scalar, a combining mark included, is never of the form: `br_`, 19 `a`, `0` and U+0301 is 24 scalars and not a brief id, though Swift counts it 23 `Character`s, each of which `("0"..."9").contains` or `("a"..."z").contains` accepts. A regular expression given beside the words (`^…$`) only illustrates them, and the words govern: its `$` matches before a final line feed in Swift's `NSRegularExpression` and not in JavaScript.

**Algorithms.** One fixed set, with no negotiation:

| Job | Algorithm |
|---|---|
| Derive a key | HKDF-SHA256 (RFC 5869) |
| Encrypt content, images, answers, outcomes, cancellations | AES-256-GCM with a 12-byte nonce and a 16-byte tag |
| Seal a brief key to the inbox, a credential to a computer, a root and link secret to a new device, a brief's keys to a person asked, or an acceptance to an inviter | HPKE (RFC 9180), base mode, single shot, X-Wing (ML-KEM-768 and X25519, KEM `0x647A`), HKDF-SHA256 (KDF `0x0001`), AES-256-GCM (AEAD `0x0002`) |
| Prove which environment wrote a brief; vouch for a name; authenticate a pairing or link seal with its code tag, and make a link's check code and proof; commit to an ordinary record's hash, tag a contact-book entry, and tag an acceptance ([Sharing](sharing.md)) | HMAC-SHA256 |
| Name a record; file a pending pairing or link; hash a token or a link's proof; make an address, a signer, an image key commitment, an invite id and a statement's name ([Sharing](sharing.md)) | SHA-256 |
| Sign what an inbox says in sharing: a share, a signoff, a passed-on record, a profile, an invite and an acceptance ([Signatures and statements](sharing.md#signatures-and-statements)) | ML-DSA-87 (FIPS 204) |

Implementations use their platform's or a maintained library's primitives and HPKE, never their own. They delegate X-Wing checks to their library and reject a noncontributory X25519 component on decapsulation.

X-Wing follows [draft-connolly-cfrg-xwing-kem-11](https://www.ietf.org/archive/id/draft-connolly-cfrg-xwing-kem-11.html). First check the KEM against [`vectors/crypto/xwing-kem.json`](../vectors/crypto/xwing-kem.json). Then check authenticated seals against `records.json`, `tampered.json`, `pairing.json` and `linking.json` in the same directory.

### Ids

Two ids are made by clients, because keys are derived from them before the server hears of anything. Each is a fixed prefix and then characters drawn independently and uniformly from the 36 characters `abcdefghijklmnopqrstuvwxyz0123456789`. Their length is fixed, so the server checks one by its exact shape and they go into labels and records with no length in front.

| Id | Made by | Text form | Length | Random bits |
|---|---|---|---|---|
| Brief id | the CLI, before it encrypts anything of the brief | `br_`, then 20 characters each `a` to `z` or `0` to `9`, 23 in all, and nothing else (`^br_[a-z0-9]{20}$`, [Forms](#encryption)) | 23 bytes as ASCII | 103 |
| Key id | the app, when it adds an environment | `ek_`, then 25 characters each `a` to `z` or `0` to `9`, 28 in all, and nothing else (`^ek_[a-z0-9]{25}$`) | 28 bytes as ASCII | 129 |

A key id is never used twice, by anyone: the server refuses one it has seen.

### Keys

There are three levels: the inbox **root** on each device, a **secret** per environment inside its credential, and a **brief key** per brief. Every key is 32 bytes. The root is 32 random bytes from the system's secure random source. Every other key is

```
HKDF-SHA256(input key, salt = empty, info = the label as ASCII, 32 bytes out)
```

with the key one level up as the input key. The salt is zero bytes long, which RFC 5869 defines to mean 32 zero bytes. Where a label holds an id, the id's text is written into it in place of `<key id>` or `<brief id>`. No key does two jobs, and none is used for anything not listed here, but for the keys [Sharing](sharing.md#keys) derives from the root and the brief key, the signatures it makes with the inbox signing key, and its two seals to an inbox's X-Wing public key (a share's keys to a person asked, and an acceptance to an inviter), and that an [extension](README.md#extensions) may derive keys of its own from the root, an environment secret or a brief key, and seal to the inbox's X-Wing public key under an HPKE `info` that starts `briefingprotocol/v1/x-`.

| Key | Input key | `info` | What it is for |
|---|---|---|---|
| Inbox private key | root | `briefingprotocol/v1/inbox/x-wing` | The X-Wing seed. Brief keys are sealed to its 1,216-byte public key, and, in [sharing](sharing.md), a share's keys to a person asked and an acceptance to an inviter. |
| Inbox signing key | root | `briefingprotocol/v1/inbox/ml-dsa-87` | The ML-DSA-87 seed. It signs what the inbox says in [sharing](sharing.md#signatures-and-statements), and every credential carries the SHA-256 of its 2,592-byte public key. |
| Inbox sign-in secret | root | `briefingprotocol/v1/inbox/sign-in` | Reserved: nothing uses it. The root by itself gets nothing from the server. |
| Names key | root | `briefingprotocol/v1/inbox/names` | HMAC key for an environment's [name tag](#the-name-tag). |
| Device names key | root | `briefingprotocol/v1/inbox/device-names` | HMAC key for a [device's name tag](#the-name-tag). |
| Environment secret | root | `briefingprotocol/v1/environment/<key id>` | One environment's secret. It goes into that environment's credential. |
| Sender key | environment secret | `briefingprotocol/v1/sender` | HMAC key for the sender tag on a brief record. |
| Brief key | environment secret | `briefingprotocol/v1/brief/<brief id>` | One brief's key. |
| Content key | brief key | `briefingprotocol/v1/content` | AES-256-GCM key for the brief's content. |
| Image key | brief key | `briefingprotocol/v1/image` | AES-256-GCM key for each of the brief's images. |
| Answer key | brief key | `briefingprotocol/v1/answer` | AES-256-GCM key for the answer. |
| Outcome key | brief key | `briefingprotocol/v1/outcome` | AES-256-GCM key for the outcome. |
| Cancellation key | brief key | `briefingprotocol/v1/cancellation` | AES-256-GCM key for the cancellation. |

- **The two private keys are 32-byte seeds.** Use each HKDF output directly as the seed for its algorithm. X-Wing expands its seed as specified in [draft-connolly-cfrg-xwing-kem-11, section 5.2](https://www.ietf.org/archive/id/draft-connolly-cfrg-xwing-kem-11.html#section-5.2). HPKE’s `DeriveKeyPair` produces different bytes. ML-DSA-87 expands its seed as ξ in FIPS 204 KeyGen. A signature carries its public key beside it, but for a signed invite, which carries the signature alone and is checked with the inviter's checked published pair ([Signed invite](sharing.md#signed-invite)), and a reader checks the SHA-256 of the serialized public key against a signer it holds independently before it verifies ([Verifying a block](sharing.md#verifying-a-block)).
- **Who can derive what.** Every device of the inbox holds the root and derives everything, including any environment's secret from its key id, so it stores no secret per environment. An environment holds its secret and derives its sender key and the brief key of any brief id, so it can read its own briefs again with nothing saved but the credential. It learns nothing about the root or about another environment.
- **Tokens derive from nothing.** The token an environment or a device shows the server is random, so no key leads to one.

### The credential

The credential is what the app hands a new environment, as one string: `bpk1_` and then the base64url of exactly these 1,344 bytes.

| Offset | Length | Field |
|---|---|---|
| 0 | 28 | The key id, as ASCII |
| 28 | 32 | The environment secret |
| 60 | 32 | The server token's 32 random bytes |
| 92 | 1,216 | The inbox's X-Wing public key |
| 1,308 | 32 | SHA-256 of the inbox’s 2,592-byte ML-DSA-87 public key |
| 1,340 | 4 | The first four bytes of SHA-256 of the five ASCII bytes `bpk1_` followed by bytes 0 through 1,339 |

A credential is exactly 1,797 ASCII characters and matches `^bpk1_[A-Za-z0-9_-]{1792}$`. The CLI applies the same checks to a paste, a configuration file, `BRIEFING_TOKEN`, and the plaintext of a pairing seal. It checks the spelling, the four-byte check value, the key id's shape, and an X-Wing public-key import on bytes 92 through 1,307. This import checks the ML-KEM encapsulation key under FIPS 203 and accepts any 32-byte X25519 half, including a low-order point. Every failure has the same refusal category, `credential`, and the CLI quotes none of the input. The public check value detects copying mistakes. A paste may have ASCII space, tab, carriage return or line feed at either end. A byte order mark, a no-break space or U+0085 makes it malformed.

**The server token** is the only part of a credential the server is ever sent. Its text is `bpa_` and the base64url of the 32 random bytes at offset 60 (43 characters, 47 in all), and the CLI presents that text to the server as its token ([Relay API](relay.md)). The app makes the 32 bytes from the system's secure random source when it adds the environment, and sends the server only the token's hash: the SHA-256 of the token's 47 ASCII characters, as 64 hex characters. That hash is what the server stores, and how it finds the environment when the token is presented.

The secret, the server token and the credential are secrets. Nothing prints or logs one, and a credential is never passed as a command-line argument or put in a URL.

### The name tag

An environment's name is stored by the server, which could change it or swap two around. So the app vouches for the name when it adds the environment:

```
tag = HMAC-SHA256(names key, len(key id) || key id || len(name) || name)
```

The key id is its 28 ASCII bytes and the name is its UTF-8 bytes, exactly as sent to the server, with no normalisation. Each `len` is two bytes: the number of bytes in the field that follows it, as an unsigned 16-bit number, so the key id's is always `0x00 0x1c`. The tag's text is the base64url of its 32 bytes: 43 characters.

The server stores the name and the tag exactly as it was given them and never trims or rewrites a name. Whenever the app shows a name the server gave for a key id, it computes the tag's 43 characters again from that key id and name and compares them with the 43 characters the server gave, as text and in constant time. It never decodes the server's tag, so a tag spelled any other way (the last character carries two spare bits) does not verify. A name whose UTF-8 is over 65,535 bytes has no tag and never verifies. The name is an input to no key.

**A device's name** is vouched for the same way, under a key of its own, over the name alone:

```
tag = HMAC-SHA256(device names key, len(name) || name)
```

`len` is the number of bytes of the name's UTF-8 as two bytes, as above, and the tag's text is the base64url of its 32 bytes: 43 characters. A device sets its own name and tag ([Devices](relay.md#devices)). A device's name is 1 to 40 Unicode scalars, with no scalar of category Cc, Cf, Zl or Zp anywhere and none of category Zs (a space of any width) first or last, each category judged as step 7 of [reading a pairing link](pairing.md#pairing-a-computer-by-qr-code) judges it. The app that sets a name trims it with Swift's `trimmingCharacters(in: .whitespacesAndNewlines)`, which removes every Zs at either end, and then checks it. The app that shows a name checks the name exactly as the server gave it, trimming nothing: so `" "`, `" iPad"` and `"iPad"` followed by a no-break space are not shown, and the 40 scalars are counted on the untrimmed name. Nothing is lowercased. The name is an input to no key.

The tag vouches that a holder of the root wrote the name, so the app never draws text the server chose. It does not bind the name to a device: the server could show one device's name on another, or a device's earlier name. The list of devices is the server's word anyway, since it could leave a device out of it.

### Records

A record is a sequence of bytes. A brief has five types of record here, and [Sharing](sharing.md) four more under the same header, and every one starts with the same 53-byte header in the clear:

| Offset | Length | Field |
|---|---|---|
| 0 | 1 | Record version: `0x01` |
| 1 | 1 | Record type: `0x01` brief, `0x02` image, `0x03` answer, `0x04` outcome, `0x05` cancellation; and [sharing's](sharing.md) `0x06` share, `0x07` signoff, `0x08` card slip, `0x09` passed-on |
| 2 | 28 | Key id of the environment the brief belongs to, as ASCII |
| 30 | 23 | Brief id, as ASCII |

Every record is bound to those four things: its authentication covers the header, and its keys derive from the key id and the brief id. A record moved to another brief or another environment, or presented as another type, does not open.

**Type bytes `0xF0` to `0xFF` are kept for [extensions](README.md#extensions)**: the spec never assigns one, so a record an extension binds to a brief under this header, with a key of its own ([Extensions](README.md#extensions)), can never be taken for a record of the spec's. A reader refuses a record whose type byte is not the type it asked for, an extension's included, and a relay refuses one where this spec stores a brief, answer, outcome or cancellation record ([Relay API](relay.md): `422 invalid`).

**AES-256-GCM in a record** always looks the same. The writer draws a fresh 12-byte nonce from the system's secure random source for every record it seals. The nonce is in the record, followed by the ciphertext (as long as the plaintext) and then the 16-byte tag: `nonce || ciphertext || tag`. **The additional data is every byte of the record that comes before the nonce.**

#### The brief record

Written by the CLI. `n` is the length of the content.

| Offset | Length | Field |
|---|---|---|
| 0 | 53 | Header, type `0x01` |
| 53 | 1,120 | `enc`, the X-Wing encapsulation |
| 1,173 | 48 | The sealed brief key: HPKE's ciphertext for the 32-byte brief key, its 16-byte tag included |
| 1,221 | 12 | Nonce |
| 1,233 | n | Ciphertext of the [content](format.md#plaintexts) under the content key |
| 1,233 + n | 16 | AES-GCM tag |
| 1,249 + n | 32 | Sender tag |

- **The sealed brief key.** One single-shot HPKE seal in base mode to the inbox's X-Wing public key: `info` is the 53-byte header, the additional data is empty, and the plaintext is the 32-byte brief key. HPKE's two outputs go into the record as they are: the 1,120-byte `enc`, then the 48-byte ciphertext. No PSK, no sender authentication and no exported secret is used.
- **The content.** AES-256-GCM under the content key. Its additional data is bytes 0 to 1,220: the header, `enc` and the sealed brief key.
- **The sender tag** is HMAC-SHA256 under the environment's sender key over every byte of the record before it: bytes 0 to 1,248 + n. It is what shows the phone which environment wrote the brief, since anyone who knows the inbox's public key can seal to it.

**The phone opens a brief record** in this order, and refuses the record at the first step that fails. Before the first, the record is held to its size cap, as every record is: one over the cap is refused for its size before anything of it is read, its version byte included ([Opening any record](#opening-any-record)).

1. Its first byte is `0x01`: any other is an unknown version, whatever the record's length within its cap. Then it is at least 53 bytes.
2. Its type byte is `0x01`, its key id is the one the server gave in the brief's metadata, and its brief id is the one that was asked for. It is at least 1,281 bytes.
3. The sender tag: the phone derives that key id's environment secret from the root, then the sender key, computes the tag and compares it in constant time.
4. The brief key: HPKE open with the inbox's private key, the record's `enc` and the header as `info`.
5. The content: derive the content key from the brief key just opened, and decrypt.
6. The plaintext is what the content holds, by every rule of [Plaintexts](format.md#plaintexts).

The phone uses the brief key it unsealed for the brief's other records too. It does not derive the brief key from the environment's secret instead, and does not compare the two: unsealing is the one way the phone opens a brief.

**The environment opens its own brief record** with steps 1 to 3, 5 and 6. It can't do step 4, so it derives the brief key from its secret and the brief id.

#### The image record

Written by the CLI, one per image, before the brief record. `n` is the size of the image file.

| Offset | Length | Field |
|---|---|---|
| 0 | 53 | Header, type `0x02` |
| 53 | 12 | Nonce |
| 65 | n | Ciphertext of the image file's bytes under the image key |
| 65 + n | 16 | AES-GCM tag |

The additional data is the header. The record is 81 bytes longer than the image. The CLI uploads the record and lists it in the brief's content with the SHA-256 of the whole record. A reader computes the SHA-256 of the bytes it fetched and compares it with the one the content lists before it decrypts anything ([Opening any record](#opening-any-record) says where in the order), and again whenever it takes the record from a cache.

#### The answer record

Written by the app. `n` is the length of the response.

| Offset | Length | Field |
|---|---|---|
| 0 | 53 | Header, type `0x03` |
| 53 | 32 | SHA-256 of the brief record this answers |
| 85 | 12 | Nonce |
| 97 | n | Ciphertext of the [response](format.md#plaintexts) under the answer key |
| 97 + n | 16 | AES-GCM tag |

The additional data is bytes 0 to 84: the header and the hash. The hash is over every byte of the brief record as the server served it, sender tag included. The CLI computes the SHA-256 of the brief record it holds and compares it with bytes 53 to 84 itself, as well as decrypting: an answer that names any other record is refused, however validly it is sealed. The phone opens answer records too, to show the response it sent (after a reinstall, one it no longer holds), and checks the hash the same way, against the SHA-256 of the brief record it holds. Both then check the response against the brief's content ([Response](format.md#response)): the CLI whenever it opens an answer, and the phone whenever it opens an answer record rather than showing a response it holds itself, such as one another device sent. A response that does not answer the brief by those rules is refused as a plaintext that is not what the type holds.

#### The outcome record

Written by the CLI. `n` is the length of the outcome.

| Offset | Length | Field |
|---|---|---|
| 0 | 53 | Header, type `0x04` |
| 53 | 32 | SHA-256 of the answer record the CLI read |
| 85 | 12 | Nonce |
| 97 | n | Ciphertext of the [outcome](format.md#plaintexts) under the outcome key |
| 97 + n | 16 | AES-GCM tag |

The additional data is bytes 0 to 84. The hash is over every byte of the answer record. The app compares it with the SHA-256 of the answer record it holds, as the CLI does for an answer.

#### The cancellation record

Written by the CLI. A cancelled brief always has one, with or without a reason. `n` is the length of the cancellation.

| Offset | Length | Field |
|---|---|---|
| 0 | 53 | Header, type `0x05` |
| 53 | 12 | Nonce |
| 65 | n | Ciphertext of the [cancellation](format.md#plaintexts) under the cancellation key |
| 65 + n | 16 | AES-GCM tag |

The additional data is the header. A cancellation names a brief id and no record hash on purpose: it withdraws the brief of that id, whichever record the server holds for it, and the server refuses a second brief record under an id.

#### Opening any record

**The size cap.** Every reader holds a brief, answer, outcome or cancellation record to its type's cap below, the server's limit on storing one, whether the record came from the server or from the reader's own cache. It reads no more of a record than the cap and one byte, and refuses a record over the cap for its size before anything else is read from it, its version byte included, and before anything of it is decrypted or parsed. An image record is held to the upload's cap. So the memory a reader needs for a record is bounded by its cap, a fixed multiple of it once the plaintext is parsed, whatever an unknown field or a newer spec version's `points` holds. (What the CLI's `wait` does with a reply over its cap is under [CLI](clients.md#an-agent-side-client).)

| Record | Cap |
|---|---|
| A brief record | 4 MiB (4,194,304 bytes) |
| An answer record | 256 KiB (262,144) |
| An outcome record | 16 KiB (16,384) |
| A cancellation record | 4 KiB (4,096) |
| An upload, the image record | 10,485,841 bytes: a 10 MB image and the 81 bytes its record adds |

For the four records other than the brief record, a reader then checks in this order and refuses at the first failure:

1. Its first byte is `0x01`. A record within its cap whose first byte is anything else is refused as an unknown version, whatever its length. A record with no bytes at all is too short.
2. It is at least 53 bytes.
3. Its type byte is the type it asked for.
4. Its key id and brief id are the ones it asked for.
5. It is long enough: 81 bytes, or 113 for an answer or an outcome.
6. The hash. For an answer or an outcome, the hash it names (bytes 53 to 84) is the SHA-256 of the record the reader holds. For an image, the SHA-256 of the whole record is the `sha256` the brief's content lists for it, compared as text with the 64-character lowercase hex of the SHA-256: any other form, uppercase hex included, does not match. A cancellation has no hash.
7. The AES-GCM tag verifies.
8. The plaintext is what the type holds: for an answer, an outcome or a cancellation, by every rule of [Plaintexts](format.md#plaintexts); for an image, by the app's checks under [Checking an image](clients.md#checking-an-image), where one that fails leaves only that image unreadable.

The key id and brief id a reader checks against, and derives keys from, are the ones it asked for: the brief id in the request it made, and the key id in its own credential (the CLI) or in the brief's metadata (the phone). They are never read out of the record. A record that is refused is not shown as if it had been read.

### Versions

- **The credential's prefix and a record's version byte are separate numbers**, and both are separate from the spec version and from the [changelog](changelog.md)'s dates, though each entry names the ones in force on its date. `bpk1_` changes only if what a credential holds changes. A record version names one fixed set of algorithms, labels and layouts: this section is version 1.
- **A pairing link's version byte is a third**, separate from all of these. It changes only when the payload, the pairing id or the seal changes. A new purpose is added beside `0x01` under the same version, as linking a device (`0x02`) was, and an invite (`0x03`), which has a prefix of its own ([The invite link](sharing.md#invite-link)). Each object of sharing that has a version byte of its own is versioned separately again ([Size and version](sharing.md#size-and-version)). A link of any later version is at most 2,048 characters and starts with the same prefix, so every app reads its version byte and says to update rather than calling it damaged.
- **A reader refuses a record whose version byte it does not know**, before anything else but the record's size cap: a record over its type's cap is refused for its size first, whatever its version byte ([Opening any record](#opening-any-record)).
- **The `v1` inside a label is part of the label**, not a number that moves with either of these. A later record version uses new labels under the same root, and the same credentials unless it changes the KEM: the credential holds the inbox's X-Wing public key, so a new KEM needs new credentials.
- **Labels that start `briefingprotocol/v1/x-` are kept for [extensions](README.md#extensions).** The spec never defines one: no HKDF `info`, no label that starts an HPKE `info` or a hashed input, and no purpose of a signature. Nor, should it give labels a later version `n`, one that starts `briefingprotocol/v<n>/x-`. An extension that derives a key from the root, an environment secret or a brief key (by the HKDF of [Keys](#keys), never expand alone), or labels anything of its own, uses `briefingprotocol/v1/x-`, a name of its own, not empty, in ASCII and with no `/` in it, then `/`, and then whatever it needs. Every label the spec defines has a byte other than `x` right after `briefingprotocol/v1/` (its 21st byte), every HKDF `info`, HPKE `info` and hashed input it builds from a label starts with the label, every signed statement starts with its purpose's one-byte length and then the purpose, and the two HPKE `info`s that are not built from one, a brief record's header and a share's first 117 bytes, start `0x01`, never the `b` of a label; so no HKDF `info`, no HPKE `info` and no hashed input that the spec starts with a label is a prefix of an extension's, and none of an extension's is a prefix of one of those. The spec also hashes bytes that no label starts (such as a record as the relay serves it, an upload, a token, a credential, a link proof, a public key, a decrypted content, an invite link's payload or a signed statement, which starts with its purpose's length), so an extension does not rely on its label to tell a hash of its own from one of those. Only that byte counts: `briefingprotocol/v1/inbox/x-wing` is the spec's own.
- **Nothing is unencrypted.** There is no plaintext brief, answer, outcome, cancellation or image anywhere in the API.

### Labels

Every label the spec defines, in one place, each as its complete ASCII bytes. Each starts `briefingprotocol/v1/`, and none of them is a prefix of another used with the same primitive and the same kind of input. `<key id>`, `<brief id>` and `<V>` are fixed-width fields at a label's end: 28 and 23 ASCII bytes ([Ids](#ids)), and eight lowercase hex characters.

| Label | Used as | Input key, or what follows the label | Defined in |
|---|---|---|---|
| `briefingprotocol/v1/inbox/x-wing`, `…/inbox/ml-dsa-87`, `…/inbox/sign-in`, `…/inbox/names`, `…/inbox/device-names`, `…/environment/<key id>` | HKDF `info` | The root | [Keys](#keys) |
| `briefingprotocol/v1/sender`, `…/brief/<brief id>` | HKDF `info` | An environment secret | [Keys](#keys) |
| `briefingprotocol/v1/content`, `…/image`, `…/answer`, `…/outcome`, `…/cancellation` | HKDF `info` | A brief key | [Keys](#keys) |
| `briefingprotocol/v1/pairing/code` | HKDF `info` | A pairing or link code secret | [Pairing](pairing.md#keys) |
| `briefingprotocol/v1/link/check`, `…/link/proof` | HKDF `info` | A link secret | [Pairing](pairing.md#keys) |
| `briefingprotocol/v1/inbox/profile`, `…/inbox/contacts-device-only`, `…/inbox/contacts-writer`, `…/inbox/pending-invites`, `…/inbox/contacts/<V>` | HKDF `info` | The root | [Sharing](sharing.md#keys) |
| `briefingprotocol/v1/shared` | HKDF `info` | A brief key | [Sharing](sharing.md#keys) |
| `briefingprotocol/v1/shared/share`, `…/shared/signoff`, `…/shared/card-slip`, `…/shared/passed-on`, `…/shared/answer-commitment`, `…/shared/source-commitment` | HKDF `info` | A shared key | [Sharing](sharing.md#keys) |
| `briefingprotocol/v1/invite/tag` | HKDF `info` | An invite secret | [Sharing](sharing.md#keys) |
| `briefingprotocol/v1/pairing/seal` | Start of an HPKE `info` | A pairing link's payload (purpose `0x01` or `0x02`) | [Pairing](pairing.md#pairing-a-computer-by-qr-code) |
| `briefingprotocol/v1/invite/acceptance` | Start of an HPKE `info` | An invite link's payload `L` | [The acceptance](sharing.md#acceptance) |
| `briefingprotocol/v1/pairing/id` | Start of a SHA-256 input | A one-time X-Wing public key (1,216 bytes) | [Pairing](pairing.md#pairing-a-computer-by-qr-code) |
| `briefingprotocol/v1/address` | Start of a SHA-256 input | An X-Wing public key and a signer (1,248 bytes) | [Addresses](sharing.md#addresses-signers-and-cards) |
| `briefingprotocol/v1/signer` | Start of a SHA-256 input | Kept for the signer of a later signature algorithm: its algorithm byte and public key. Unused. | [Addresses](sharing.md#addresses-signers-and-cards) |
| `briefingprotocol/v1/image-key` | Start of a SHA-256 input | An image key (32 bytes) | [Statements](sharing.md#statements) |
| `briefingprotocol/v1/invite/id` | Start of a SHA-256 input | An invite secret (32 bytes) | [The invite link](sharing.md#invite-link) |
| `briefingprotocol/v1/sign/share`, `…/sign/signoff`, `…/sign/passed-on`, `…/sign/profile`, `…/sign/invite`, `…/sign/acceptance` | Signature purpose, after its one-byte length | The algorithm byte, the purpose's bound fields, then its payload | [Statements](sharing.md#statements) |

`…/` stands for `briefingprotocol/v1/`. Two HPKE `info`s start with no label: a brief record's 53-byte header ([The brief record](#the-brief-record)) and a share's first 117 bytes ([The share](sharing.md#layout)), which start `0x01 0x01` and `0x01 0x06`. HKDF takes its whole `info`: `briefingprotocol/v1/shared` is a literal prefix of its six children, which have another parent key, and the six differ from one another before any of them ends; `briefingprotocol/v1/inbox/contacts/`, which ends in `/`, is no complete label, and neither it nor any complete label under `inbox/` is a prefix of another. The label `briefingprotocol/v1/inbox/contacts`, alone, is never used. `briefingprotocol/v1/image-key` begins with the HKDF label `briefingprotocol/v1/image`, but the two go to different primitives. A signature's purpose is counted by its length byte, so purposes of different lengths never meet, and the two of 32 bytes, `sign/signoff` and `sign/profile`, differ at their first byte after `sign/`. The two uses of `briefingprotocol/v1/pairing/seal` differ at the payload's purpose byte, before any field of variable length. The keys of HMACs (names, sender, code tag, link check and proof, commitments, writer tag, acceptance tag) are each derived for that one use, and the hashes no label starts are compared only where their type puts them.
