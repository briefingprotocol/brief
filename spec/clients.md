# Clients

Part of [spec 1.0](README.md). What the two kinds of client must do to work with a relay ([Relay API](relay.md)) and with each other through the records of [Brief format](format.md): an **agent-side client**, which an agent runs to post briefs and read their answers, and an **answering client**, which a person answers them in. Pairing a computer and linking a device are in [Pairing](pairing.md). The `brief` CLI's commands, what they print and their exit codes are in [its command contract](../cli/README.md).

## The environment's name

On the phone, `environment` is the server's name for the brief's environment (metadata) only when its name tag verifies ([The name tag](format.md#the-name-tag)); otherwise the app shows "Unverified environment". The CLI holds no key that can check a tag, so it never prints the server's name: its `environment` is the name the computer saved when it was paired by QR code (the one in its pairing link, which the person confirmed on the phone; `name` in the config file, [CLI](#an-agent-side-client)), and the field is absent, not empty, when it has none: paired by pasting, or configured by `BRIEFING_TOKEN`. Every brief a CLI can read is its own environment's, so that is the one name it needs.

## Records a client can't open or fetch

A record that can't be fetched leaves out only what it was for (the brief, an image, the response, the outcome or the reason), while a failed connection or a `401 unauthorized` fails the whole listing. A `2xx` reply not served as `application/octet-stream` (its type and subtype, compared without regard to case and without parameters; no `Content-Type` at all included) is a record that can't be fetched, never one refused, whatever its length.

## An answering client

Below, "the app" and "the phone" are any answering client: an app a person answers briefs in, on any device of the inbox.

### Checking for changes

An answering client may use [`GET /poll`](relay.md#phone) before refreshing an inbox. Each marker guards its own reads: `briefs` guards `GET /briefs` and the record fetches it leads to, `environments` guards `GET /environments`, and `devices` guards `GET /devices`. Compare each marker only for equality within that inbox; two `null`s are equal. On the first check, fetch each collection even if its marker is null. Remember the marker read **before** fetching a collection only after the reads it guards succeed. A failed or incomplete read still needs retrying. Discard markers when switching inboxes or losing the corresponding local data. The poll is unavailable or unreadable when the request fails or the reply is anything but a `200` whose body is a JSON object with the three fields, each a string or `null`; the client then uses the ordinary reads for that refresh, and may try the poll again at the next. An authentication refusal such as `401 device_removed` is handled as on any other request, not by falling back. All record checks still apply.

### Names from the server

Whenever the app shows an environment's name the server gave, it checks its tag as [The name tag](format.md#the-name-tag) says. When the tag does not verify the app shows "Unverified environment" and never the server's text.

An app shows the server's name for a device only when there is a tag, it verifies (computed again from the name and compared with the server's 43 characters as text and in constant time, never decoded, as an environment's is), and the name, untrimmed, keeps those rules; otherwise it shows "Unnamed device" and never the server's text.

### Records it can't open

**A brief whose brief record the phone refuses is shown all the same, as a brief it can't read**, so its agent is not left waiting on a brief nobody sees. While it is waiting it is a card on the pile, drawn and behaving as the card of a brief from a newer spec version ([A brief of a newer spec version](#a-brief-of-a-newer-spec-version)): it shows what the metadata gives (the environment's name when its name tag verifies, otherwise "Unverified environment", and how long the brief has waited) and says the brief can't be read, or that the app must be updated to read it when the record was refused at step 1 for a version byte the app does not know (a record over its cap never reaches step 1, so it is one that can't be read). It can't be gone into or answered, Later puts it aside, and it counts as waiting. Once it is not waiting, it is a line in History with the same words. Nothing but the server's metadata ties a record that did not open to an environment, so such a card is the server's word: a dishonest server can make any number of them under a real environment's name. A refused answer, outcome or cancellation leaves its brief shown without what it was for, as one that can't be fetched does.
An app that could not open the answer record does not open the outcome, which names the answer record it follows.

### Checking an image

**The app checks an image after decrypting it**, in this order, and only an image that passes every step is drawn. The content's entry for the image has already been checked ([Content](format.md#content)): its `type` is one of the four, its `bytes` at most 10,485,760, and its `width` × `height` at most 50,000,000. The aim is that only the four formats reach the decoder, and nothing that expands enormously.

1. **The size.** The decrypted file is exactly `bytes` bytes long.
2. **The signature.** The app's own code finds that the file begins with the signature of the `type` the content declares, compared byte for byte:
   - `image/png`: `89 50 4e 47 0d 0a 1a 0a`.
   - `image/jpeg`: `ff d8 ff`.
   - `image/gif`: `47 49 46 38 37 61` or `47 49 46 38 39 61` (`GIF87a` or `GIF89a`).
   - `image/webp`: `52 49 46 46` (`RIFF`) at bytes 0 to 3 and `57 45 42 50` (`WEBP`) at bytes 8 to 11; bytes 4 to 7 may be anything, and a file shorter than 12 bytes fails.
3. **The header.** A header reader reads the file without decoding any pixels, from one source made from it, with its calls in this order. The order is fixed because with some readers it changes the answer. A file whose header the reader can't read, or that has no first image, fails.
   1. **The type**, asked immediately after the source is created, before any other call on it, is the type the content declares. That first answer is the one compared.
   2. **The first image's size.** Then the properties of the first image report a pixel width and height whose product is at most 50,000,000. A file for which they report no width or no height fails.
   3. **The whole file's size.** Then the properties of the file as a whole: where they report a size for the whole file, a canvas, that size's product is at most 50,000,000 too. The canvas is a GIF's logical screen, which may be larger than its first frame, or an animated PNG's or a WebP's canvas. A file whose properties report no canvas passes this step; one that reports a canvas width without its height, or a height without its width, fails.
4. **Decoding.** Only then are pixels decoded, from that first image itself, never from a preview embedded in the file, and only through the path that decodes no more than the size it is drawn at.

The declared `width` and `height` place the image before it loads: they give the shape of the space kept for it. Beyond the content's rules (each at least 1, their product at most 50,000,000), nothing checks them against the file.

The app parses nothing of an image itself but its signature: every other byte of the header is read by the system's reader, and the pixels by its decoder, never by code of the app's own. An image that fails a step, or that the decoder refuses, shows as unreadable in its place; the rest of the brief is shown and answered as usual.
