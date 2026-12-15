# Changelog

The one history of the Briefing Protocol, newest entry first. Part of [the spec](README.md): [Versions](README.md#versions) says how a date, the spec version and the version bytes on the wire relate.

## How entries are made

- **An entry is a [date](README.md#dates)** and what changed in the protocol on that date. The protocol at a date is the first entry with the changes of every later entry up to that date; the newest entry is the protocol today.
- **An entry is added only when interoperable behaviour changes**: a decision rule ([Decision protocol](protocol.md)), what a relay must serve or how it answers ([Relay API](relay.md), [Pairing](pairing.md)), the message format, with or without a new spec version ([Brief format](format.md)), or the wire, with its version bytes ([Wire format](wire.md)). What [Clients](clients.md) requires of a client counts as a decision rule where it decides how a brief is answered or read, and as a relay requirement where it decides how a client uses the relay. A change to the spec's words that changes no behaviour adds no entry.
- **Its date is the one it is given when it is written**, never later than the day it is published in this repository, and never one another entry has: a later entry has a later date. It is never taken from a clock, a build date or a release: an implementation holds the dates of the entries it implements as constants, and writes and sends only those.
- **Each entry starts with the versions in force** on its date: the spec version, the record version, the credential's prefix and the pairing link's version. Then it says what changed under four headings, **Decision rules**, **Relay**, **Message format** and **Wire**, with "Unchanged." under each where nothing did. A brief declares the latest entry that changed the decision rules ([The brief's date](protocol.md#the-briefs-date)), so an entry that changes only what a relay serves never makes a brief unreadable to a client that does not know it. The first entry counts as one that changed the decision rules.
- **An entry is not edited once published**, but to fix a typo. A later entry says what it changes of an earlier one.
- **Where a date is used.** A brief's content declares one as `protocol` ([The brief's date](protocol.md#the-briefs-date)). A request and a response carry one in `Briefing-Protocol-Version`: on a request the latest entry the client implements, on a response the latest whose relay requirements the relay implements in full ([The version header](relay.md#the-version-header)).

## 2026-12-15

In force: spec version 1, record version `0x01`, credential prefix `bpk1_`, pairing link version `0x01`.

The first entry. It describes the protocol whole, as it stood on this date, and the [trust model](README.md#trust-model) it is built to. A brief whose content has no `protocol`, or a date earlier than this one, is read under this entry, so every brief written before the changelog keeps the meaning it was written with.

### Decision rules

- A brief is answered once, as a whole, by one response with exactly one answer for each of its points, in its order. A point's answer chooses an option (on a point with `select: "many"`, any number of its options), or has a note, or both; or the point is left to the overall note: its answer chooses no option and has an empty note, which is valid only when the response's own note is not empty ([Answering a brief](protocol.md#answering-a-brief)).
- An option with `requiresNote: true` needs a note on its point when it is chosen, whatever the overall note says. A point whose answer chooses no option needs its own note, unless it is left to the overall note.
- A reader holds a response to these rules as [Response](format.md#response) states them, against its brief's content: of a needed note, and of the overall note a left point needs, it asks only that it is not empty.
- An agent may attach an outcome once it has read the answer, and replace it. It may withdraw a waiting brief with a cancellation, with or without a reason. A cancelled brief can't be answered, and a brief is answered or cancelled, never both ([Answered once, or cancelled](protocol.md#answered-once-or-cancelled)).
- A client that can't read a brief, because the brief's spec version is above its own or the brief's date is one it does not support, does not draw its points, never answers it, and never fetches or reads its answer, so an agent-side client never marks it picked up ([A brief of a newer spec version](protocol.md#a-brief-of-a-newer-spec-version), [The brief's date](protocol.md#the-briefs-date)).
- Everything else [Clients](clients.md) requires of an agent-side client and an answering client.

### Relay

- Every request of [Relay API](relay.md) and [Pairing](pairing.md), answered as they say: creating an inbox, environments, devices, briefs and their four records, uploads, the two one-time key requests, the three pairing requests and the three linking requests, and the phone poll (`GET /poll`) with its markers `briefs`, `environments` and `devices`.
- `Briefing-Protocol-Version` read on every request and sent on every response, with `Briefing-Protocol-Spec: 1` sent beside it, and `426 upgrade_required` decided from the request's date ([The version header](relay.md#the-version-header)); `Briefing-Protocol-Brief-Spec` when a brief is stored.
- `401 device_removed` for the token of a removed device.
- Notifications by means of the relay's own, outside the spec, with what a client may take from one ([Notifications](relay.md#notifications)).
- Keys that start `x-` in every JSON body of the API are kept for [extensions](README.md#extensions).

### Message format

Spec version 1: a brief's content, with `select` on a point and `requiresNote` on an option, its response, with `option` or `options` in each answer, its outcome and its cancellation ([Brief format](format.md)); the [strict JSON rules](format.md#strict-json); `protocol` in a content, which a reader of spec version 1 checks only as it checks a field it does not name ([Content](format.md#content)); the names reserved in a content; and keys that start `x-` in every plaintext, kept for extensions.

### Wire

Record version `0x01`: the brief, image, answer, outcome and cancellation records ([Records](wire.md#records)), with record types `0xF0` to `0xFF` kept for extensions; the keys derived from an inbox's root under labels that start `briefingprotocol/v1/`, with those that start `briefingprotocol/v1/x-` kept for extensions; the credential, prefix `bpk1_`, and the name tags. Pairing link version `0x01`: purpose `0x01`, pairing a computer by QR code, with its key hash, code secret and tagged seal, and purpose `0x02`, linking a device by QR code, with the device link, its seal and its check code; purposes `0xF0` to `0xFF` kept for extensions.
