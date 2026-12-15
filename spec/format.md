# Brief format

Part of [spec 1.0](README.md). What a brief, a response, an outcome and a cancellation hold, and the rules every writer and every reader keeps of them. How each is encrypted, sealed and opened is in [Wire format](wire.md), and what a response means and when it is valid is in [Decision protocol](protocol.md). Nothing here depends on how the records travel: how a relay stores and serves them is in [Relay API](relay.md), how a computer or a device gets its keys is in [Pairing](pairing.md), and what the programs on either side do with a brief is in [Clients](clients.md).

## The brief

One point type covers review findings, UI changes and questions. What differs is what the agent writes, not the structure.

This is the brief as the CLI and the app hold it once they have fetched and decrypted its parts, and what `--json` prints. The server never has it in this form: it has the metadata ([API](relay.md)) and the records ([Records](#records)), and the comments say which part each field comes from.

```jsonc
{
  "id": "br_8f3k2m9xq4tz5w7n1c6v",  // metadata; made by the CLI
  "status": "waiting",              // metadata: waiting | answered | done | cancelled
  "spec": 1,                        // content: the lowest spec version that can express this brief
  "title": "Wall page: review findings and the new person page",   // content, as is everything down to points
  "body": "Markdown. Why this brief exists and what happens after it is answered.",
  "repo": "gallery-web",            // optional
  "branch": "claude/wall-library",  // optional
  "agent": "Claude Code",           // optional
  "environment": "studio-mbp",      // the name of the environment that posted it: see Clients, "The environment's name"
  "createdAt": "2026-11-26T21:00:00Z",   // metadata, as are the other timestamps
  "answeredAt": null,
  "pickedUpAt": null,
  "doneAt": null,
  "cancelledAt": null,
  "cancelReason": null,             // the cancellation record's reason; may stay null
  "points": [
    {
      "id": "p1",                   // p1, p2, ... by position, set by the CLI
      "title": "People with no frame now get a page that lists their library",
      "tag": "Medium · confirmed",  // optional short label, free text
      "tagColor": "orange",         // optional: gray, red, orange, yellow, green or blue
      "body": "Markdown context for this decision.",
      "images": [
        {
          "id": "up_3n8v1c7w5k2d",  // the upload that holds the image record
          "sha256": "9f2c…",        // SHA-256 of that image record, 64 lowercase hex characters
          "type": "image/png",      // image/png, image/jpeg, image/webp or image/gif
          "width": 1170,            // the stored size in pixels, after the orientation rule (Rules)
          "height": 2532,
          "bytes": 48213,           // the image file's size, before encryption
          "caption": "After · phone"
        }
      ],
      "select": "one",              // one (the default): choose one option; many: any number
      "options": [
        {
          "id": "o1",               // o1, o2, ... by position, set by the CLI
          "label": "Show the grid only to people with a frame",
          "description": "Everyone else gets the same not-found page they had before.",
          "recommended": true,
          "requiresNote": false,    // true: choosing it needs a note on the point
          "details": "Markdown: how the agent will carry this option out."
        }
      ]
    }
  ],
  "response": null,                 // the answer record's plaintext
  "outcome": null                   // the outcome record's text
}
```

The response, once sent:

```jsonc
{
  "note": "Merge if CI is green, then watch prod for 10 minutes.",   // may be "", unless a point is left to it
  "points": [
    { "id": "p1", "option": "o1", "note": "" },
    { "id": "p2", "option": null, "note": "Leave it, but file an issue." },
    { "id": "p3", "options": ["o1", "o3"], "note": "" }   // a point with select: "many"
  ]
}
```

### Rules

The server can't read a brief or a response, so it enforces none of these. **The CLI enforces the rules about a brief before it encrypts anything**: a brief that breaks one is never sent, and the CLI names the field. **The app enforces the rules about a response before it encrypts the answer.** **Every reader checks them all again after decrypting**, the CLI as the app does: [Plaintexts](#plaintexts) states each as a reader checks it, and a plaintext that breaks one is refused as a record that did not open. Below, "invalid" means refused by the writer before sealing and by every reader after opening. Writing and reading differ in four places only, which [Writing and reading](#writing-and-reading) names.

- Every point has an answer: the response lists each point id exactly once, in the brief's order.
- A point's answer is an option id, a note, or both, unless the point is left to the overall note (below). `option: null` with a note is what "Something else" in the app sends; agents never send that option themselves.
- **A point left to the overall note** is one whose answer chooses no option (`option: null` on a `one` point, `options: []` on a `many` point, and so always on a point with no options) and has an empty note (`""`). It is valid only when the response's own `note` is not empty, which then answers for it. Any number of a response's points may be left to the overall note, from one to all of them, and the others are answered as the rest of these rules say. With an empty overall note, no point may be left: choosing no option needs the point's own note.
- Where a note is needed, the app sends the answer only when the note [says something](#text): it holds at least one scalar that is not white space. It sends a point left to the overall note only when the overall note says something. A reader asks of a needed note, and of the overall note a left point needs, only that it is not empty (`""`), since an answer the app has sealed can't be sent again ([Writing and reading](#writing-and-reading)).
- A point with `select: "many"` lets the person choose any number of its options. Its answer carries `options`, a list of option ids with none repeated, in the brief's order, instead of `option`; `option` on it, or `options` on any other point, is invalid. An empty list needs a note, as `option: null` does, unless the point is left to the overall note. `select` is optional in a brief file and defaults to `"one"`, the single choice. Use it for "which of these" over like items that have no alternatives of their own; findings that each have their own fix and alternatives stay one point each. It needs at least one option: `select: "many"` on a point with none is invalid. There is no minimum or maximum count.
- An option with `requiresNote: true` only means something with words, such as "Approve with changes": a response that chooses it (alone, or among several on a `many` point) needs a note on that point, or it is invalid, whatever the overall note says: a point that chooses an option is never left to the overall note. It is optional in a brief file and defaults to `false`, and it is a property of the option, not a kind of point: a free-text point's note is required already, unless the point is left to the overall note.
- A note may have white space at its ends: the app trims a note before sealing, and a reader never refuses one for it. Its length is counted as it was sealed, white space included ([Writing and reading](#writing-and-reading)).
- A point may have no options, which makes it a free-text question.
- A point's `title` and every option `label` are one line: one that holds a [line break](#text) anywhere is invalid. Options on one point have different labels, compared scalar for scalar ([Text](#text)); two that are the same are invalid (the options on different points may share labels). `wait` prints titles and labels one to a line, so either would make the answer it prints ambiguous. Labels that differ only by case are different labels; the CLI refuses them in a brief file all the same ([Writing and reading](#writing-and-reading)).
- How many options may have `recommended: true` follows `select`: at most one on a `one` point, any number on a `many` point. The recommendation is what a swipe right in the app accepts: the one option, or every recommended option of a `many` point.
- `tagColor` colours the tag chip and nothing else. In a brief file it is optional and is one of `gray`, `red`, `orange`, `yellow`, `green`, `blue`, or `null`; the CLI rejects any other value, and writes an omitted one as `null`. In the plaintext the key is always present and is `null` or any string, `""` included: a reader accepts any of them, and the app draws `null`, and a value it does not know, as gray ([Writing and reading](#writing-and-reading)). There is no indigo or purple.
- An image is a PNG, JPEG, WebP or GIF file of at most 50,000,000 pixels (`width` × `height`). The CLI reads its type and dimensions from the file itself with its image library, whatever the file's name says, and refuses any other file and one of more pixels. `width` and `height` are the dimensions the library reports, swapped when it reports an EXIF orientation of 5 to 8. The app checks the file again after decrypting it ([Checking an image](clients.md#checking-an-image)).
- Each image is its own upload: no upload id appears twice in a brief, on one point or across points.
- Unknown fields in a brief file are invalid, the [reserved names](#content) and keys that start `x-` included; in a plaintext a reader ignores them ([Writing and reading](#writing-and-reading)).
- A brief is answered once. A second answer is rejected by the server.
- Only a waiting brief can be cancelled, and a cancelled brief can no longer be answered. It leaves the Waiting list and shows in History as cancelled by the agent, with the reason when one was given. The server enforces both.
- Every limit counts Unicode scalar values ([Text](#text)), not what a person sees as one character: a family emoji counts seven.
- Every string in a brief, an outcome's text and a cancel reason is well-formed Unicode. A string with half a surrogate pair (a `\ud83d` escape with no partner) is invalid, because the phone cannot read it; in a plaintext the [strict JSON rules](#strict-json) refuse it.

### Limits

The CLI enforces the limits on a brief, an outcome and a cancel reason before encrypting; the app enforces the limit on notes; every reader checks them all after decrypting ([Plaintexts](#plaintexts)); the server enforces the one on an environment's name, which it can see. What the server enforces on everything else is a size in bytes ([Size caps](relay.md#size-caps)). Lengths are counted in Unicode scalar values ([Text](#text)).

| Field | Limit |
|---|---|
| `title` | 1–120 scalars |
| `body` | up to 2,000 |
| `repo`, `branch`, `agent` | up to 80 each |
| environment `name` | 1–40 |
| `points` | 1–10 |
| point `title` | 1–160 |
| point `tag` | up to 40 |
| point `body` | up to 6,000 |
| point `images` | up to 10 |
| image `caption` | up to 80 |
| point `options` | 0–10 |
| option `label` | 1–80 |
| option `description` | up to 300 |
| option `details` | up to 4,000 |
| any `note` | up to 2,000 |
| outcome `text` | 1–2,000 |
| cancellation `reason` | up to 300 |
| an image | PNG, JPEG, WebP or GIF, up to 10 MB (10,485,760 bytes) before encryption |
| an image's pixels | up to 50,000,000 (`width` × `height`) |
| a number in a plaintext | a whole number from 0 to 9,007,199,254,740,991 ([Strict JSON](#strict-json)) |

### Text

Each of these is defined once, here, because JavaScript and Swift each have their own idea of it and the two differ. Every rule about the fields of a content, a response, an outcome or a cancellation that counts, trims, refuses white space or a line break, or compares text means exactly this: in a brief file, an outcome's text or a cancel reason as the CLI writes it, in a note as the app writes it, and in a plaintext as every reader checks it. An environment's name and a device's are counted in scalars as below, and nothing else here applies to them: they keep the trimming their own sections name, which is not this list. The app trims a name typed into it and a pairing link's name with Swift's `trimmingCharacters(in: .whitespacesAndNewlines)` (step 8 of [reading a pairing link](pairing.md#pairing-a-computer-by-qr-code)), the CLI trims the name it proposes in a link with JavaScript's `trim()`, and the app trims a device's name with Swift's `.whitespacesAndNewlines` ([The name tag](#the-name-tag)).

- **Length** is the number of Unicode scalar values: code points other than the surrogates (in JavaScript, `[...text].length`; in Swift, `text.unicodeScalars.count`). It is neither what a person sees as one character nor UTF-16 units, and nothing is normalised before counting. So a family emoji 👨‍👩‍👧‍👦 is seven (four people joined by three U+200D), 😀 is one, é written composed (U+00E9) is one, and é written decomposed (`e` and U+0301) is two.
- **White space** is exactly these 26 scalars, and no others: U+0009 to U+000D, U+0020, U+0085, U+00A0, U+1680, U+2000 to U+200A, U+2028, U+2029, U+202F, U+205F, U+3000 and U+FEFF. It is neither JavaScript's `trim()` (which keeps U+0085) nor Swift's `.whitespacesAndNewlines` (which keeps U+FEFF and removes U+200B), and nothing outside the list is white space here, though some libraries strip it: U+200B (zero width space) and U+180E (Mongolian vowel separator) are not white space.
- **Trimmed**: a value has no white space at either end: its first scalar and its last scalar are not white space. To trim is to remove white space from both ends until it has none. Every writer trims with this list each field this spec says is trimmed, and the app every note, and a reader refuses a field that must be trimmed and has white space at an end (but never a note).
- **A note that says something** holds at least one scalar that is not white space. Only the app asks it, of a note an answer needs and of the overall note a point [left to it](#rules) needs, before it seals the answer; a reader asks only that such a note is not empty ([Response](#response)).
- **Line breaks** are exactly these 7 scalars: U+000A to U+000D, U+0085, U+2028 and U+2029. A one-line field holds none of them, anywhere. U+0009 and the other white space are not line breaks.
- **Comparing**: two strings are the same only when they have the same scalars in the same order (equivalently, the same UTF-8 bytes), with no case mapping and no normalisation, everywhere a reader compares text: labels, ids and the keys of an object. So `Merge` and `merge`, `STRASSE` and `straße`, `ΟΣ` and `οσ`, and `Café` composed and decomposed are each two different strings. Swift's `==` on `String` takes canonically equivalent strings as equal, so it compares the scalars instead.

### Markdown

`body` and `details` use a small subset, and the app renders nothing else: paragraphs, bold, italic, inline code, links, bullet and numbered lists, and fenced code blocks. A heading renders as a bold paragraph. Tables, inline images and HTML render as plain text. Images go in `images`, not in the markdown.

## Plaintexts

What is encrypted inside a record. An image record holds the image file's bytes ([Checking an image](clients.md#checking-an-image) says what the app checks of them). Each of the others holds one JSON object: the content, the response, the outcome or the cancellation.

A writer writes and a reader checks each of them by one set of rules, below: the strict JSON rules, then what the type holds. **A reader checks every one of these rules after decrypting, the CLI and the app alike**, and refuses a plaintext that breaks any of them as a record that did not open (step 6 of opening a brief record, step 8 of [opening any other](#opening-any-record)): nothing of it is shown or printed. Which rule it found broken first does not matter, since the verdict is the same. Writing and reading differ in four places only, named in [Writing and reading](#writing-and-reading). [`vectors/validation/cases.json`](../vectors/validation) holds plaintexts of each type as exact bytes with the verdict every reader gives, and its README says how a test uses them.

### Strict JSON

Every JSON plaintext (a content, a response, an outcome or a cancellation) of every spec version, whatever `spec` it declares, keeps these rules; an image record's plaintext is the image file and keeps none of them. They are checked on its bytes, before anything a JSON parser made of them is used, because JSON parsers differ on every one: Node's takes the last of two equal keys and Swift's the first, Node's reads a lone surrogate escape and Swift's refuses it, one reads `9007199254740993` as `9007199254740992`, and `1e400` in a field nobody reads is infinity to one and an error to the other.

1. **UTF-8.** The bytes are UTF-8, strictly: no overlong form (such as `c0 af`), no surrogate (`ed a0 80` to `ed bf bf`), nothing above U+10FFFF (`f4 90 80 80` and up), no byte that can never appear (`c0`, `c1`, `f5` to `ff`), and no missing or stray continuation byte. They do not begin with a byte order mark (`ef bb bf`). This is checked before any JSON parsing, and the JSON is parsed from the text the bytes decode to, never from bytes a library may take for another encoding: so a plaintext in UTF-16 or UTF-32 is refused even where a JSON library would detect the encoding itself.
2. **One JSON value, by RFC 8259's grammar exactly.** The text is `ws value ws` of [RFC 8259](https://www.rfc-editor.org/rfc/rfc8259) and nothing else, where white space is only space, tab, line feed and carriage return. So there is no trailing comma, no comment, no second value, nothing after the value but that white space (not even U+00A0), no single quotes, no unquoted key, no `NaN`, no control character (U+0000 to U+001F) unescaped in a string, and no escape RFC 8259 does not define. The value is an object.
3. **No duplicate keys.** No object, at any depth, has two members whose keys are the same once their escapes are decoded, compared scalar for scalar ([Text](#text)): `"text"` and `"t\u0065xt"` are the same key, while a key holding `é` as U+00E9 and one holding it as `e` followed by U+0301 are two different keys. This holds whatever the values are, equal values and fields nobody reads included.
4. **No lone surrogates.** No string, key or value, holds a surrogate. A `\uD800` to `\uDBFF` escape is allowed only when a `\uDC00` to `\uDFFF` escape follows it at once, and the two are one scalar; a `\uDC00` to `\uDFFF` escape is allowed only as the second of such a pair. Any other is refused, in either case of hex digit. (A surrogate written as UTF-8 bytes is refused by rule 1.)
5. **Nesting.** The object that is the plaintext is at depth 1, and an array or object directly inside one at depth n is at depth n + 1. None is deeper than 32.
6. **Numbers.** Every number anywhere in the plaintext, in a field this spec names or in one nobody knows, is a whole number written as digits only, `0` or a digit from `1` to `9` followed by any digits, so with no sign, no fraction and no exponent (`-1`, `-0`, `1.0`, `1e2` and `1E+2` are all refused, though they parse), and its value is at most 9,007,199,254,740,991 (2^53 − 1), the largest whole number both languages hold exactly. That limit has 16 digits, so a number of 17 or more digits is refused by its length alone, without its value being worked out. No spec version will hold any other kind of number in a plaintext: a value that needs one is a string. A rule below about a number's value applies to a number that has passed this one.

A field nobody reads, however large, needs no limit of its own: the record's [size cap](#opening-any-record), checked before the plaintext is parsed, bounds its strings and its length, and rule 5 its depth.

### Content

The content of a brief record: the brief as the agent wrote it, checked and completed by the CLI. The fields are those of [The brief](#the-brief).

```jsonc
{
  "spec": 1,
  "title": "…", "body": "…", "repo": "…", "branch": "…", "agent": "…",
  "points": [
    {
      "id": "p1", "title": "…", "tag": "…", "tagColor": "orange", "body": "…",
      "images": [{ "id": "up_…", "sha256": "…", "type": "image/png", "width": 1170, "height": 2532, "bytes": 48213, "caption": "…" }],
      "select": "one",
      "options": [{ "id": "o1", "label": "…", "description": "…", "recommended": true, "requiresNote": false, "details": "…" }]
    }
  ]
}
```

**How the fields below are stated**, here and for the other three types. A field with a fixed form (an id, a hash) is stated by its exact length and the scalars allowed at each place, and the whole string must be consumed: a regular expression whose `$` matches before a final line feed, as Swift's `NSRegularExpression` does and JavaScript's does not, is not that check. Every field listed is required: an object without it is refused. A field a later 1.x revision adds is never required, nor refused for what it holds: a reader ignores a value of it that it cannot use, once the strict JSON rules and the size cap have passed ([Spec version](README.md#spec-version)). "Present" means its key is in the object, whatever its value. Any other field holds only what its line allows: `null` only where the line says so, and any other JSON type is refused. An empty string is allowed only where the length allows 0. A string's length, trimming, line breaks and comparison are as [Text](#text) defines them. A field the line does not name, at any level, is ignored, whatever it holds, once the strict JSON rules have passed. The CLI fills in every field when it writes the content, so the app needs no fallbacks.

The content, for a reader that speaks its `spec` (spec version 1 for every reader today):

- `spec`: a number of at least 1. Above the reader's own, the content is read as content of a newer spec version, below.
- `title`: a string of 1 to 120 scalars, trimmed. It may hold line breaks inside.
- `body`: a string of 0 to 2,000 scalars, not trimmed.
- `repo`, `branch` and `agent`: each `null`, or a string of 1 to 80 scalars, trimmed. (The CLI writes `null` for one left out, empty or all white space.)
- `points`: an array of 1 to 10 points.

Each point is an object:

- `id`: `p` followed by the point's position in `points`, counting from 1, in decimal digits with no leading zero (`p1`, `p2`, …, `p10`), compared byte for byte.
- `title`: a string of 1 to 160 scalars, trimmed, one line.
- `tag`: `null`, or a string of 1 to 40 scalars, trimmed.
- `tagColor`: present, and `null` or any string, `""` included: no length applies to it ([Writing and reading](#writing-and-reading)).
- `body`: a string of 0 to 6,000 scalars, not trimmed.
- `images`: an array of 0 to 10 images.
- `select`: the string `"one"` or the string `"many"`.
- `options`: an array of 0 to 10 options, and at least 1 when `select` is `"many"`.
- When `select` is `"one"`, at most one of its options has `recommended: true`.
- No two of its options have the same `label`, compared scalar for scalar.

Each option is an object:

- `id`: `o` followed by the option's position in its point's `options`, counting from 1, in decimal digits with no leading zero (`o1`, …, `o10`), compared byte for byte.
- `label`: a string of 1 to 80 scalars, trimmed, one line.
- `description`: a string of 0 to 300 scalars, not trimmed.
- `recommended`: `true` or `false`.
- `requiresNote`: `true` or `false`.
- `details`: a string of 0 to 4,000 scalars, not trimmed.

Each image is an object:

- `id`: a string of exactly 15 scalars: `u`, `p`, `_`, then 12 each from `a` to `z` or `0` to `9`, and nothing else, not even a line feed after them. It goes into the request that fetches the upload ([Either token](relay.md#either-token)). No two images in the content have the same `id`, on one point or on two, compared byte for byte.
- `sha256`: a string of exactly 64 scalars, each from `0` to `9` or `a` to `f`, and nothing else.
- `type`: one of the strings `"image/png"`, `"image/jpeg"`, `"image/webp"` and `"image/gif"`, exactly.
- `width` and `height`: numbers of at least 1, whose product is at most 50,000,000. The product is computed exactly, never with arithmetic that wraps or traps: two numbers each up to 2^53 − 1 can multiply past what a 64-bit integer holds. Since each is at least 1, neither can be above 50,000,000, and a reader may refuse one that is before it multiplies.
- `bytes`: a number from 1 to 10,485,760.
- `caption`: a string of 0 to 80 scalars, not trimmed. Never `null`: the CLI writes `""` for an image without one.

**Reserved names.** In the content object itself, the names `agentId`, `sessionId`, `projectId`, `externalId` and `parentId` are reserved for a later 1.x revision, which will define what they hold (`parentId` is for follow-up briefs: it will name the brief this one continues). A writer of spec 1.0 does not write them. A reader of 1.0 ignores them, whatever they hold, as it ignores any field the lines above do not name, and they keep the strict JSON rules as every field does. A reader of the revision that defines them still never refuses a content for leaving them out, or for what they hold beyond those rules and the size cap ([Spec version](README.md#spec-version)).

**Content of a newer spec version**, one whose `spec` is above the reader's own, is read from the fields [every spec version keeps](README.md#spec-version) alone. Of it the reader checks the strict JSON rules, that it is an object, and only these fields, by the rules above: `spec`; `title`; `repo` and `agent`, each present and `null` or a string of 1 to 80 scalars, trimmed; and `points`, an array, of which neither the length nor the items are looked at. Any other field, `body` and `branch` included, is not looked at. What the reader does with such a brief is under [Spec version](README.md#spec-version).

### Response

The plaintext of an answer record: the object under [The brief](#the-brief). The app writes it.

```jsonc
{ "note": "", "points": [{ "id": "p1", "option": "o1", "note": "" }, { "id": "p2", "options": ["o1", "o3"], "note": "" }] }
```

A response is read against the content of the brief it answers, which a reader that checks an answer always holds (the answer record names that brief record's hash, [The answer record](#the-answer-record)), and only when the reader speaks that content's `spec`. A response to a brief of a newer spec version is never accepted, whatever it holds: no rule the reader knows says what it means, so it is not checked against that content and nothing of it is shown or printed. The app shows the brief as one from a newer spec version, without its answer, and the CLI's `show`, `wait` and `done` stop once they have opened the brief record, saying the CLI is too old to read the brief, before they fetch its answer ([Spec version](README.md#spec-version), [CLI](clients.md#an-agent-side-client)). Against content of a spec version the reader speaks:

- `note`: a string of 0 to 2,000 scalars.
- `points`: an array with exactly one answer for each of the brief's points, in the brief's order: as many items as the brief has points, the first for its first point, and so on.

Each answer is an object, for the brief's point in the same position:

- `id`: a string, the same as that point's `id`, byte for byte.
- `note`: a string of 0 to 2,000 scalars.
- On a point whose `select` is `"one"`: `option` is present, and is `null` or a string that is the `id` of one of the point's options, byte for byte; `options` is not present at all, not even as `null`. On a point with no options, `option` can only be `null`.
- On a point whose `select` is `"many"`: `options` is present, and is an array of strings, each the `id` of one of the point's options, byte for byte, none twice, in the order the point lists those options; `option` is not present at all, not even as `null`.
- The answer's `note` is not empty (`""`) when any option it chooses has `requiresNote: true`.
- An answer that chooses no option (`option` is `null`, or `options` is empty) and whose `note` is empty is a point [left to the overall note](#rules), and is accepted only when the response's `note` is not empty. Any number of a response's answers may be so.

That is all a reader asks of a note an answer needs, and of the overall note a left point needs: one of nothing but white space, such as U+0020 or U+FEFF alone, is accepted. A note's length is counted as it was sealed, white space at its ends included: 2,000 scalars is valid and 2,001 is invalid, whatever they are. A note is never refused for white space at its ends. Only the app, as it writes, trims a note and asks that a needed one, and the overall note a left point needs, [says something](#text). The app always writes both `option` on a `one` point (`null` included) and `options` on a `many` point (empty included), so a reader refuses an answer missing the one its point needs.

### Outcome

The plaintext of an outcome record, which the CLI writes: `{ "text": "Merged as 4c1d2e9." }`.

- `text`: a string of 1 to 2,000 scalars, trimmed. It may hold line breaks inside.

### Cancellation

The plaintext of a cancellation record, which the CLI writes: `{ "reason": "They answered in the session." }` or `{ "reason": null }`.

- `reason`: present, and `null` or a string of 1 to 300 scalars, trimmed. (The CLI writes `null` for no reason, an empty one or one all white space.)

### Writing and reading

What a writer writes and what a reader accepts are the rules above, with exactly four differences. Everything else a writer guarantees, a reader checks.

1. **Unknown fields** are invalid in a brief file an agent writes, and ignored in a plaintext a reader decrypts.
2. **`tagColor`** is one of the six colours or `null` when the CLI writes it: it refuses any other value in a brief file, and writes one the file leaves out as `null`. In a plaintext a reader requires the key and accepts `null` or any string, `""` included, and the app draws `null`, and a string it does not know, as gray.
3. **Notes.** The app trims every note, by the list in [Text](#text), before it seals the response, and sends a note an answer needs, and a point left to the overall note, only when that note says something. A reader does not refuse a note for white space at its ends, counts its length as it was sealed, and asks of a needed note, and of the overall note a left point needs, only that it is not empty. An answer can't be sent again, so a difference in trimming must never cost one.
4. **Labels that differ only by case.** The CLI refuses, in a brief file, two labels on one point that are the same once lowercased by its own lowercasing, as help to the agent writing it. The rule itself, which readers check, is that the labels on one point differ scalar for scalar. No case mapping and no normalisation is part of any rule a reader checks.

**Keys that start `x-`.** The spec never defines a key whose first two scalars are `x` and `-` (U+0078 and U+002D, so not `X-`), in any object of any plaintext: a content and its points, options and images, a response and its answers, an outcome and a cancellation, at any depth. Another implementation may use such keys for fields of its own. A reader ignores them as it ignores any field it does not know, and they keep the strict JSON rules. The CLI refuses them in a brief file all the same, as it refuses every unknown field (difference 1).
