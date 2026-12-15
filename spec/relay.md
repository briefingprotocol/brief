# Relay API

Part of [spec 1.0](README.md). The HTTP API of a relay: the server that stores an inbox's briefs and their records and passes them on, and can open none of them. The records are those of [Brief format](format.md). The requests of pairing a computer and linking a device are in [Pairing](pairing.md). Below, "the server" is the relay.

Base path `/api/v1`. Requests carry `Authorization: Bearer <token>`. A **phone token** is a device's, whatever the device: it starts `bpp_`, and the server makes the first device's when it creates the inbox, while a device being linked makes its own ([Linking a device by QR code](pairing.md#linking-a-device-by-qr-code)). Below, "the phone" is any device of the inbox. An environment's token starts `bpa_` and is made by the app ([The credential](format.md#the-credential)). Both are a prefix and the base64url of 32 random bytes, and the database stores only the hex SHA-256 of the token's text.

Three ids are the server's own, and clients only pass them back: an upload's id is `up_`, and an environment's `id` and a device's `id` (each a row of the server's tokens) are `tk_`, each then followed by 12 characters each `a` to `z` or `0` to `9`, 15 in all, and nothing else (`^up_[a-z0-9]{12}$`, `^tk_[a-z0-9]{12}$`). The server draws each of the 12 independently and uniformly from the same 36 characters with its secure random source, and answers a request whose `:id` is not of its form `404 not_found`.

**Bodies are JSON or a record.** Metadata and environments are JSON, in and out, and so are an upload's reservation (`POST /uploads`) and its receipt; the upload's bytes, an image record, travel raw (`PUT /uploads/:id`, `GET /uploads/:id`). A record travels as its raw bytes, one record per request: the body is the record and nothing else, sent and served as `Content-Type: application/octet-stream`. A record is never base64 inside JSON, and no response holds more than one. The server takes a record's body as bytes whatever content type the request claims.

**Keys that start `x-`.** The spec never defines a key whose first two scalars are `x` and `-` (U+0078 and U+002D) in any JSON body of this API, request or response, error replies and the [pairing and linking](pairing.md) requests included, at any depth: they are kept for [extensions](README.md#extensions). A relay adds a field of its own to a JSON body this spec defines only under such a key; the body a server asks of `POST /inboxes` is the server's own, not one this spec defines. A client ignores it, as it ignores any field it does not know.

**What the server does with a record.** It stores the bytes it received and serves exactly those bytes. It reads only the clear header, to check three things before storing: the type byte is the type the endpoint takes, the key id is the key id of the brief's environment (the caller's own, when the caller is an environment), and the brief id is the one in the path. A record shorter than 53 bytes or failing a check is `422 invalid`. It does not check the version byte, so a later record version needs no change to the server, and it never looks past byte 52. An upload's bytes are checked for their size and nothing else: the server stores them without looking at them.

### Size caps

**Size caps** are counted in bytes of the body as sent. Over a cap: `413 too_large`, and nothing is stored. Every reader holds a record it fetches or takes from a cache to the same cap ([Opening any record](format.md#opening-any-record)).

| Body | Cap |
|---|---|
| A record | Its type's cap in [Opening any record](format.md#opening-any-record) |
| An upload's bytes (`PUT /uploads/:id`) | The `size` the upload was created with, at most the image record's cap |
| `POST /pairings` JSON | 8 KiB (8,192) |
| A body the server asks of `POST /inboxes` ([Phone](#phone)) | The server's own |
| Every other JSON body | 4 KiB (4,096) |

A relay may take only image records smaller than their cap, and answers the bytes of one it won't take `413 too_large`.

A compact pairing request with the largest name and a replacement id takes up to 3,868 bytes with UTF-8 text, or 4,188 bytes when the name uses JSON Unicode escapes. Only that request needs a larger JSON cap.

### Errors

Errors are `{ "error": { "code": "snake_case", "message": "For a person to read." } }` with the status shown. The message is for someone reading the server's replies directly: the CLI never prints or logs it, or anything else of an error reply but its status and a code from this list ([CLI](clients.md#an-agent-side-client), "Its own words"). Unknown or missing token: `401 unauthorized`; a bearer token that starts `bpk1_` is a whole credential sent by mistake, and the message says so and that the environment should be added again. A phone token whose device was removed ([Devices](#devices)) is `401 device_removed` instead, wherever the server looks a bearer token up, so the app can say so rather than that the server doesn't know it: on an endpoint only an environment may use too, since the token is judged before its kind (`403`). The requests without a token ignore one, and registering a linked device compares its token with an entry instead of looking it up and answers in its own order ([Linking](pairing.md#linking)); an environment's token that was removed or replaced stays `401 unauthorized`. The wrong kind of token for an endpoint, such as a phone token storing a brief: `403 forbidden`. A `POST /inboxes` the server does not admit: `403 not_admitted` ([Phone](#phone)). A brief, upload or environment in another inbox, a brief or upload another environment of the inbox created when the request uses an environment's token, a record a brief does not have, and any path the API does not define: `404 not_found`, always in this JSON shape, and the request changes nothing. The [pairing](pairing.md#pairing-requests) requests have a `404` of their own, `no_pairing`, for a pairing with no entry, and the [linking](pairing.md#linking) requests theirs, `no_link`. Invalid JSON body: `422 invalid` with a message that names the field; unknown fields are invalid. An answer from an app whose spec version is older than the brief declared: `426 upgrade_required` (see Spec version). A brief id in a path that does not have the brief id's shape is `404 not_found`, except on `PUT /briefs/:id`, where it is `422 invalid`. A method an endpoint does not take, `HEAD` included, is `405 method_not_allowed` with an `Allow` header listing the ones it does take: a `HEAD` never has the effect of a `GET`.

When a request fails more than one check, the token is checked first (`401`, `403`), then the rate limit (`429`), then the size cap (`413`), then whether the caller can reach the brief or upload (`404`). The order among the other checks (`422`, `409`, `426`) is not fixed, except that `POST /uploads` checks its body (`422`) before the inbox's upload allowance (`413 quota_exceeded`), and `PUT /uploads/:id` settles all it can before it reads a byte of its body, in this order: the token (`401`, `403`), the rate limit (`429`), whether the caller can reach the upload (`404`), whether it is attached (`409 id_taken`), whether it is past the age at which the server removes an upload that is not attached (`404 not_found`), and, when the request has a `Content-Length`, whether that is the `size` the upload was created with (more `413 too_large`, fewer `422 invalid`). A rate limit that counts the writes of one upload can only be checked once the upload is found, so its `429` comes after these. Only then does the server read the body, and only until it has more than the `size`, and hold what arrived to the `size` the same way. `POST /inboxes` has no token to check, and checks the rate limit (`429`) before admission (`403 not_admitted`). The three [pairing](pairing.md#pairing-requests) requests and the three [linking](pairing.md#linking) requests have orders of their own.

What the server always sends, so clients need no fallbacks:

- Timestamps are ISO 8601 in UTC with whole seconds (`2026-11-26T21:00:00Z`).
- Every response has the `Briefing-Protocol-Spec` header.
- A brief's metadata has every field below, with `null` for a timestamp that has not happened.

### Brief metadata

What the server keeps in the clear about a brief, and all that `GET /briefs/:id` returns and `GET /briefs` lists. Below it is called `Meta`.

```jsonc
{
  "id": "br_8f3k2m9xq4tz5w7n1c6v",
  "status": "waiting",              // waiting | answered | done | cancelled
  "spec": 1,                        // what the CLI declared when it stored the brief
  "environment": {
    "keyId": "ek_7q2m9xk4t8vb3n6w1c5z0rj2h",
    "name": "studio-mbp",
    "nameTag": "yXmW1W61LmCKpowyloc7nvzrqWItRahsywacPnIQ68s"
  },
  "createdAt": "2026-11-26T21:00:00Z",
  "answeredAt": null,
  "pickedUpAt": null,
  "doneAt": null,
  "cancelledAt": null,
  "outcomeAt": null,                // when the outcome record was last stored
  "records": {                      // the SHA-256 of each record the brief has, 64 lowercase hex characters
    "brief": "3f9a…",
    "answer": null,                 // null when the brief has no such record
    "cancellation": null,
    "outcome": null
  }
}
```

`environment` is the environment that stored the brief, and stays on its briefs after the environment is removed or replaced. Which records a brief has follows from the metadata: always a brief record; an answer record when `status` is `answered` or `done`; a cancellation record when it is `cancelled`; an outcome record when `outcomeAt` is not `null`. The brief record, the answer and the cancellation never change once stored. The outcome can be replaced, and `outcomeAt` changes when it is.

`records` holds, for each of the four records, the SHA-256 of every byte of it as `GET /briefs/:id/record`, `/answer`, `/cancellation` or `/outcome` serves it, as 64 lowercase hex characters, or `null` when the brief has no such record. It is the same value a client computes over a record it holds: `records.brief` is the hash an answer record names in bytes 53 to 84, and `records.answer` the hash an outcome record names ([Opening any record](format.md#opening-any-record), step 6). A replaced outcome has a new hash, also when it is replaced within the second its `outcomeAt` already names, since a record sealed again never has the same bytes. The hashes are the server's word, like the rest of the metadata. A client uses them only to decide which records to fetch (a record it already holds with the hash listed it need not fetch again) and to tell one outcome from the next. It still opens every record it fetches or takes from a cache as [Opening any record](format.md#opening-any-record) says, and concludes nothing from a hash matching: a server can list any hash, and a record is genuine only once it opens.

### Phone

| Request | Result |
|---|---|
| `POST /inboxes` (no auth) | `201 { "token": "bpp_…" }`. Creates the inbox and its first device, with no name. `403 not_admitted` when the server does not admit the caller. See below. |
| `GET /environments` | `200 { "environments": [{ "id", "keyId", "name", "nameTag", "createdAt", "lastSeenAt" }] }`, oldest first. `lastSeenAt` is `null` until the token is first used; it is set on that first use, and after that the server writes it at most once a minute, so it can be up to a minute behind. Removed and replaced environments are not listed. |
| `POST /environments` `{ "keyId", "name", "nameTag", "tokenHash" }`, and optionally `"replaces"` | `201 { "id", "keyId", "name", "nameTag", "createdAt", "lastSeenAt": null }`. Registers an environment the app has made a credential for. No token is returned, since the server never has one. See below. |
| `DELETE /environments/:id` | `204`. The environment's token stops working at once. Its briefs stay in the inbox and keep its key id, name and name tag. One that isn't listed, removed already or never this inbox's, is `404 not_found`. |
| `GET /poll` | `200` with change markers for the caller’s inbox, described below. |
| `GET /briefs` | `200 { "briefs": [Meta], "waiting": n }`, newest first: the 500 waiting briefs that have waited longest, plus the 100 newest of the rest, read at one moment, and `waiting`, how many briefs are waiting in all. No records. The app puts the waiting ones on its pile and the rest in History, and fetches each record it does not already hold, but the answer and the outcome of a brief of a newer spec version ([An app older than a brief](clients.md#a-brief-of-a-newer-spec-version)). See below. |
| `POST /briefs/:id/answer` | Body is an answer record. `200 Meta`, `409 already_answered`, `409 cancelled` when the agent has withdrawn the brief, or `426 upgrade_required` when the request's `Briefing-Protocol-Spec` is lower than the brief's `spec`. Exactly the bytes of the answer already stored return `200 Meta` unchanged, so the app can retry a request whose reply it lost; any other bytes once an answer exists are `409 already_answered`. |

`POST /inboxes` in full:

- It takes no token and ignores one, and this spec's clients send it with no body.
- **A server may admit only some callers**, by rules of its own that this spec does not define. For them it may ask more of this one request: a header or a JSON body, of a form and size the server defines, never `Authorization` and never a header whose name starts `Briefing-Protocol-`, which this spec keeps for its own. What it asks for is its own, so it is not an unknown field ([Errors](#errors)). A request it does not admit, one that lacks or fails what it asks included, is `403 not_admitted` and creates nothing.
- Admission is asked only when an inbox is created. Linking a device adds it to an inbox that exists and creates none ([Linking](pairing.md#linking)), so it is never refused `not_admitted`.

**`GET /poll`** returns a JSON object with three required fields, `briefs`, `environments` and `devices`. Each is an opaque string or `null`. A relay may add fields of its own, only under keys that start `x-`. A client ignores fields it does not know.

A marker changes when its collection changes in this inbox. This covers stored briefs, answers, cancellations, pick-ups and outcomes (including replacements), environment registration, replacement and removal, and device linking, naming and removal. Activity times such as `lastSeenAt` and push registration are excluded. A marker can also change when the visible result stays the same. A relay must not reuse a marker after an intervening change, even if writes overlap. `null` is a marker like any other: a relay returns `null` for a collection only until the first change it records for that collection, and never returns `null` for it again after that. A null marker can cover existing data. A marker must not show a change before the reads it guards ([Checking for changes](clients.md#checking-for-changes)) can see it: a list read made after a marker was read sees every change that marker reflects, as when the relay advances the marker in the same transaction as the change. The [first example](../vectors/relay/poll.json) shows an initial response, and the [second](../vectors/relay/poll-later.json) a response after changes, with a field the relay added.

`GET /briefs` in full:

- **The list.** Of the briefs the caller can reach, the 500 waiting ones stored earliest (the smaller id first on an exact tie) and the 100 newest of those that are not waiting, all ordered newest first: by when each was stored, which is finer than `createdAt` shows, and on an exact tie by `id`, the larger first. `?newest` is cut the same way. A client keeps the order it is given and does not re-sort by `createdAt`, since briefs stored within one second share it. The pile works oldest first, so the oldest 500 are the ones the person answers next, and the rest are listed as those are answered. `waiting` is the number of briefs waiting for the caller, listed or not, read in the same moment as the list, so the app can show the true count when more are waiting than are listed. It is a whole number from 0 to 2^53 − 1 (9007199254740991); the app, which shows it, takes a reply with any other `waiting` as unreadable. `brief list` reads neither `waiting` nor any row's `records`, and refuses a reply for neither ([CLI](clients.md#an-agent-side-client)). A `Meta` is about 750 bytes, and at most about 970 with an environment name that JSON escapes throughout, so the 600 a list can hold come to under 600,000 bytes, which a client reads whole within a 1 MiB cap on a JSON reply.
- **`?newest=n`** lists instead the `n` newest briefs the caller can reach, of any status, ordered as above, with `waiting` as above. `n` is a whole number from 1 to 100, in decimal without a sign or leading zeros, given once. Any other value of `newest`, `newest` with no value, or `newest` given more than once, is `422 invalid`.

`POST /environments` in full:

- `keyId` has the key id's shape, `name` is 1–40 characters of well-formed Unicode with no U+0000 and is stored exactly as sent, `nameTag` is 43 base64url characters, and `tokenHash` is 64 lowercase hex characters. `replaces`, when present, is `null` or has the key id's shape. Anything else is `422 invalid`.
- **A name already in use is taken over.** When the inbox has a live environment with exactly that name, as the app sent it (the app trims and lowercases it first), the new one replaces it in the same transaction, whichever environment it is, or, when `replaces` is sent, only once the name check below has passed: the old one is removed as `DELETE` would remove it and its token stops working at once. So adding a computer again leaves one entry, under the new key id. Names are compared as they are, with no folding of case or normalisation: `Studio-MBP` and `studio-mbp` are two environments.
- **A key id is never reused.** A `keyId` or a `tokenHash` the server has ever stored, in any inbox, live or removed, is `409 already_registered`, with the same message whoever it belongs to. The reply says that the value is in use and nothing else: not who holds it, in which inbox, or anything about it. Both are random, so this is no way to find one. The one exception is the request repeated: the same four values for an environment that is still live in this inbox return it as it is now with `200` (so its `lastSeenAt` may no longer be `null`), whatever `replaces` says, so the app can retry a request whose reply it lost.
- **The name check, when `replaces` is sent.** `replaces` is what the person was shown holding the name: that environment's key id, or `null` for none. The QR registration always carries it, from its entry ([Pairing requests](pairing.md#pairing-requests)), and the app sends it on the QR pairing screen's paste offer, `null` included; the app's other add screens send none. The check passes when, at the moment of registration, the inbox's live environment of exactly this name is the one with that key id, or there is none and `replaces` is `null`. Otherwise the answer is `409 name_changed` and nothing changes, also when the environment `replaces` names has been removed and left the name free. It checks the holder at that moment, not what happened since the person was shown it: a name that was free, briefly held and free again passes, and the server keeps no history of who held a name. It comes after the request repeated (`200`) and a value in use (`409 already_registered`) and before the take-over. It is decided in the transaction that takes over, under the inbox's lock and with the row of the environment holding the name locked, so another registration or a removal at the same moment comes wholly before it or wholly after it. When it passes, the registration replaces exactly the environment `replaces` names, or nothing.

### Devices

The devices of the inbox, each a phone token. Every device has every right the first has: any can link another, remove another, and add and remove environments. All three take a phone token.

| Request | Result |
|---|---|
| `GET /devices` | `200 { "devices": [Device] }`, oldest first: the inbox's live devices. |
| `PUT /devices/current` `{ "name", "nameTag" }` | `200 Device`. Sets the caller's own name and tag. |
| `DELETE /devices/:id` | `204`. The device's token stops working at once. |

`/devices/current` takes `PUT` and `/devices/:id` takes `DELETE`, so any other method on either is `405 method_not_allowed`, with `Allow: PUT` and `Allow: DELETE`: a `PUT` to another device's id included. The one exception is `DELETE /devices/current`, which is `404 not_found` once the token has passed, since `current` is not a device id (below). `/devices/current/push` takes `PUT` and `DELETE`, so any other method is `405 method_not_allowed` with `Allow: PUT, DELETE`, and `/devices/:id/push` for any other id is `404 not_found`, whatever the method ([Push notifications](#push-notifications)).

```jsonc
{
  "id": "tk_4m8q2x7c9v1z",                // the server's own: tk_ and 12 of a–z, 0–9 (Ids)
  "name": "iPad",                         // null until the device names itself
  "nameTag": "…",                         // 43 base64url characters; null while name is
  "createdAt": "2026-12-02T10:00:00Z",    // when it was created by POST /inboxes or added by a link
  "lastSeenAt": "2026-12-02T10:05:00Z",   // as an environment's: null until the token is first used
  "current": true                         // the device whose token made this request
}
```

- **`GET /devices`** lists every live device of the caller's inbox, oldest first, with `current` true on exactly one: the caller. If the caller's own row is not among the live rows it read (it was removed between the token's check and the list), the answer is `401 device_removed`, never a list with no current device. `lastSeenAt` is set on the token's first use and after that written at most once a minute, as an environment's is. A phone's [notification extension](clients.md#the-notification-extension) uses the token too, so an alert the extension fetches for can move a device's `lastSeenAt`, whether or not anyone opens it: a lost phone that is merely switched on can look recently used. Removed devices are not listed.
- **`PUT /devices/current`** names the caller's own device and no other. `name` is 1–40 characters of well-formed Unicode with no U+0000, and `nameTag` is 43 base64url characters; anything else, unknown fields included, is `422 invalid`. The server stores both exactly as sent, replacing what the device had, and answers with the device. The app sends it whenever its own row in `GET /devices` has a name it would not show ([The name tag](format.md#the-name-tag): none, a tag that does not verify, or a name that breaks the rules), and at no other time; so the first device names itself on its first list, and a linked device once it is in the inbox.
- **`DELETE /devices/:id`** removes another device of the inbox. `:id` is a device's `id` from `GET /devices`; one that isn't listed (removed already, another inbox's, an environment's, or not a device id at all, such as `current`) is `404 not_found`. The caller's own device is `409 own_device`, and nothing changes: a device can't remove itself, so an inbox always keeps at least one. It is decided in one transaction under the inbox's lock, inside which the caller's own token is checked again, so a caller removed a moment before is `401 device_removed`: two devices removing each other at once leave one of them. The removed device's token is refused from then on with `401 device_removed`, the links it left pending can no longer be registered ([Linking](pairing.md#linking), case 7), and its push registration is cleared in the same write, so it is not chosen for a notification again; a notification whose recipients were chosen before the removal can still reach it, with the inbox's waiting count on its badge ([Push notifications](#push-notifications)). Nothing else changes: the environments it added stay, and it keeps the root it had, cut off from the server only. The computer pairings it left pending stay too, and each can still register its environment while its entry lives: a pairing's entry does not record its writer, and checking it would close nothing, since the environments the device added before it was removed stay as well. So when a device is removed because it may be in the wrong hands, the person also looks at the computers it may have added, and looks again once every pending pairing written before the removal has expired: at least ten minutes after removing it, and as long after as the server keeps a pending pairing ([Pairing requests](pairing.md#pairing-requests), The entry). Registering checks only that the entry lives, not the computer's own ten minutes, so a computer that ignores its deadline can register until then. No request says how long the server keeps a pending pairing, so a client that tells the person when to look again takes that time from the server it is using, when it knows that server's time, and otherwise names no time. Two requests can still land late: a pairing written by a request authenticated just before the removal can be stored just after it, and its expiry counts from that write, and a registration that read an entry just before it expired can commit just after; so the second look is advice, not a promise that nothing can land later.

`DELETE /environments/:id` and `GET /environments` never take or list a device, nor these requests an environment.

### Push notifications

Where each device is notified of a new brief, and of one that stopped waiting. A device has at most one registration, and only it can set or clear it.

| Request | Result |
|---|---|
| `PUT /devices/current/push` `{ "token", "topic", "apnsEnvironment" }` | `204`. Registers where the caller's own device is notified, replacing what it had. `409 push_token_taken` when another device holds the token. |
| `DELETE /devices/current/push` (no body; any body is ignored) | `204`. Clears the caller's own registration. With none to clear it is still `204`. |

Both take a phone token; an environment's token is `403 forbidden`. Neither returns or lists a registration, and `Device` JSON ([Devices](#devices)) is unchanged: no request ever gives a push token out.

`PUT /devices/current/push` in full:

- The body is a JSON body like any other request's ([API](#relay-api)), not a plaintext: the [strict JSON rules](format.md#strict-json) and the rules of [Text](format.md#text) are for what a reader decrypts and don't apply to it, as they don't to `PUT /devices/current`.
- `token` is the device's APNs token as lowercase hex, 1 to 200 bytes: an even number of characters from 2 to 400, each `0` to `9` or `a` to `f`, and nothing else, defined by these words as every form is ([Forms](format.md#encryption); `^(?:[0-9a-f]{2}){1,200}$` only illustrates it). Apple fixes no length, so the rule only bounds it.
- `topic` is the app's bundle id, and must be one of the topics this server is configured to notify, compared exactly.
- `apnsEnvironment` is `"sandbox"` or `"production"`: which APNs host issued the token. (Not `environment`, which in this spec means a place agents run.)
- Anything else, unknown fields and a topic the server is not configured for included, is `422 invalid`. A body over the 4 KiB cap for JSON is `413 too_large`.
- **One token belongs to one device row.** When any other row holds this token, in any inbox, the answer is `409 push_token_taken` and nothing changes: the server never moves a registration. The message says only that another device holds the token. This is a deliberate exception to inbox scoping, as the uniqueness of key ids and token hashes is ([Phone](#phone), "A key id is never reused"). A device that leaves an inbox releases its registration there first ([The devices during linking](pairing.md#the-devices-during-linking), step 6).
- The same token again from the same device is `204`, and replaces the topic and the APNs environment.
- A caller removed between its token's check and the write is `401 device_removed`, as for `PUT /devices/current`.
- `DELETE` is not rate limited: it is one idempotent write, and a `429` to it would stop a device from joining an inbox.
- Order of checks, as everywhere ([API](#relay-api)): the token (`401`, `403`), the rate limit (`429`), the size cap (`413`), the body (`422`), then the holder (`409`).

#### The new-brief notification

Sent when `PUT /briefs/:id` answers `201` (a `200` retry sends nothing), once to each live device of the brief's inbox that has a registration whose topic the server is configured for, after the reply to the CLI has gone out. For each:

- `POST /3/device/<token>` over HTTP/2 to `api.sandbox.push.apple.com` for `sandbox`, `api.push.apple.com` for `production`
- `authorization: bearer <provider token>`, `apns-push-type: alert`, `apns-priority: 10`, `apns-topic`: the registration's topic, `apns-collapse-id`: the brief id, `apns-expiration`: 24 hours after sending, in seconds since 1970

```json
{
  "aps": {
    "alert": { "title": "A brief is waiting" },
    "sound": "default",
    "badge": 1,
    "mutable-content": 1
  },
  "briefId": "br_8f3k2m9xq4tz5w7n1c6v"
}
```

Its id is `vectors/briefs/brief-waiting.json`'s. `badge` is the inbox's waiting count, `waiting` as a phone's `GET /briefs` gives it, read when the alert is sent: the brief just stored counts, and so do briefs set aside, briefs this phone can't read and briefs of a removed environment. If that count is 0 (the brief stopped waiting before it was read), `badge` is left out: no push carries a badge of 0 ([The stopped-waiting notification](#the-stopped-waiting-notification) says why). The push carries nothing a brief says, and not the environment's name either: iOS draws the alert without running the app, so a name the server wrote would reach the lock screen without its tag being checked ([The name tag](format.md#the-name-tag)). `mutable-content` lets a notification extension in the app replace the alert's words on the phone before iOS shows them, and the app's shows the brief's title there, read and checked on the phone ([The notification extension](clients.md#the-notification-extension)); an app without one shows the alert as sent.

- **Best effort.** No retries, and a failure never changes the reply to `PUT /briefs/:id`. A brief nobody was notified of shows at the app's next refresh.
- **Dead registrations.** The server clears a registration when APNs answers `410` (`Unregistered` or `ExpiredToken`), unless the device registered again after the `timestamp` the `410` gives (milliseconds since 1970), or `400` with `BadDeviceToken` or `DeviceTokenNotForTopic`. It clears only the exact registration it sent to, its token, topic and APNs environment: a device that registered meanwhile, a new token or the same one with another topic or APNs environment, keeps what it registered. Any other answer is logged and the registration kept.
- **A removed device** is left out when the recipients are chosen, and that choice is the cutoff: a device removed after it can still be sent the alert, and an alert APNs accepted can still arrive. Such an alert tells it what any alert carries: that a brief arrived in the inbox, when, the brief's id and the inbox's waiting count, never anything the brief says. Its id is only a hint, which the app resolves under whatever inbox it holds then. A device leaving the inbox by linking can likewise be sent a notification chosen before its release ([The devices during linking](pairing.md#the-devices-during-linking), step 6). The same holds for the stopped-waiting notification below.

#### The stopped-waiting notification

Sent when a brief stops waiting: when `POST /briefs/:id/answer` stores its answer, or `POST /briefs/:id/cancellation` its cancellation, for the first time. A retry that returns the brief unchanged sends nothing. It goes once to each live device of the inbox that has a registration whose topic the server is configured for, except, for an answer, the device whose token sent it; a cancellation comes from an environment, so every device gets it. It is one event for both, and never says whether the brief was answered or cancelled; who receives it does, since only an answer leaves a device out. After the reply has gone out, the server reads the inbox's waiting count, as for the new-brief notification, and sends:

- `authorization`, `apns-push-type: alert` and `apns-topic` as for the new-brief notification; `apns-priority: 10`, so APNs sends it at once (at 5 APNs holds a push until it suits the phone, and with expiration 0 a held push is dropped); `apns-collapse-id`: the brief id, so it replaces on the phone a delivered new-brief alert for the same brief; `apns-expiration: 0`, so APNs tries once and stores nothing for a phone that is offline (APNs stores one notification per app, and a stored replacement would push out a stored new-brief alert)

```json
{
  "aps": {
    "alert": { "title": "Open Briefing Room to see where this brief stands" },
    "interruption-level": "passive",
    "badge": 1,
    "mutable-content": 1
  },
  "briefId": "br_2c7h5n9d3w8k4m6t1x9q"
}
```

Its id is `vectors/briefs/brief-done.json`'s. Its words are fixed and written by the server: they claim nothing the phone hasn't checked, since `status` is the server's word. It is passive, with no sound: on the phone a replacement shows no banner, plays no sound and doesn't wake the screen, for all its priority 10. `mutable-content` lets the app's [notification extension](clients.md#the-notification-extension) show the brief's title and how it stopped in place of these words, once it has opened the record that ended the wait on the phone; these words are what shows when it can't, and what an app without an extension shows. `badge` is the count while briefs are still waiting. A tap opens the brief as for the new-brief notification: from History once it has stopped waiting.

When nothing is waiting, the same push with no `badge` key. No push carries a badge of 0: a badge going to 0 clears every delivered notification of the app, and APNs may deliver pushes out of order, so a late 0 would clear a newer brief's alert and show 0 while that brief waits. A push that only badges runs no code on the phone, so nothing there could check it first. The icon instead keeps its last count until the next new-brief alert, which carries the current count, or until the app next applies a list; the device that answered sets its own badge from the list that follows its answer.

- **Best effort**, as the new-brief notification is: no retries, a failure never changes the reply, and dead registrations are cleared the same way. An offline phone misses it; the next new-brief alert or the app's next list puts the badge right.
- **A collapse id only replaces or adds.** Where the new-brief alert was dismissed, opened or never arrived, the notification adds an entry for a brief that has stopped waiting.
- **The badge converges, and can be wrong until it does.** The count is read before sending and APNs may hold, reorder or drop pushes, so a badge can show an old count, by more than one, until the next push arrives or the app applies a list; once nothing waits, it shows the last count it was sent until then.

- Nothing else sends a notification: only the new-brief notification and the stopped-waiting notification.

### Agent

| Request | Result |
|---|---|
| `POST /uploads` `{ "size", "briefId" }` | `201 { "id": "up_…" }`, and nothing else. `size` is the image record's length in bytes, from 1 to the cap. `briefId` is the id of the brief the image is for, the one the CLI made, with the brief id's shape. `413 quota_exceeded` when the inbox's uploads and this `size` would pass the upload allowance the server sets for an inbox, from all its environments together. `422 invalid` for a size outside the limits. The server is told and learns nothing about what the bytes are: no image type, no dimensions. |
| `PUT /uploads/:id` | Body is the image record's bytes, sent as `application/octet-stream`; the server takes them as bytes whatever type the request claims. `200 { "id", "size" }`: the upload's id and its `size`, the receipt. The body is exactly the `size` the upload was created with: more is `413 too_large` and fewer `422 invalid`, with a message that names the size, and either stores nothing; a `Content-Length` that says so is refused before the body is read ([Errors](#errors), the order of checks). An upload that is not attached by the age at which the server removes such uploads (below) is `404 not_found`, as if already removed. Only the environment that created the upload writes it. Sending the bytes again replaces them and returns the same receipt, so a client whose reply was lost sends them again, until the upload is attached (below): from then on it can't be written, `409 id_taken`, and its bytes stay as they were. Until its bytes have arrived, `GET /uploads/:id` of it is `404 not_found`. |
| `PUT /briefs/:id` | Body is a brief record; `:id` is the brief id the CLI made. With the header `Briefing-Protocol-Brief-Spec: <n>`, the brief's `spec`. `201 Meta`. See below. |
| `GET /briefs` | As the phone's, `?newest=n` included, but only the briefs this environment stored: `waiting` counts only those. |
| `POST /briefs/:id/cancellation` | Body is a cancellation record. `200 Meta`, status becomes `cancelled`. `409 already_answered` once an answer exists. Cancelling a cancelled brief returns it unchanged and keeps the first record. |
| `POST /briefs/:id/outcome` | Body is an outcome record. `200 Meta`. The brief is `done` afterwards if it was not already, with `pickedUpAt` and `doneAt` set if they were not. `409 not_answered` while it is waiting or after it was cancelled. Calling it again replaces the record. |

`PUT /briefs/:id` in full:

- `:id` must have the brief id's shape, and the record's header must name it and the caller's key id, with type `0x01`: otherwise `422 invalid`. `Briefing-Protocol-Brief-Spec` must be present and a positive whole number: otherwise `422 invalid`. A number above the request's `Briefing-Protocol-Spec` is `426 upgrade_required`, saying how to update the CLI, as [Spec version](README.md#spec-version) says.
- **The same id with the same bytes, from the same environment, returns the brief that is already there** (`200 Meta`), unchanged. A retry must therefore send the record it already sealed: sealing again gives different bytes.
- **The same id with any other bytes, or an id another environment or inbox has used, is `409 id_taken`**, with the same message in every case. The reply says that the id is in use, and nothing else: not who holds it, in which inbox, or anything about the brief. Brief ids are random, so this is no way to find one.
- An image record's clear header carries its environment's key id and its brief id ([Records](format.md#records)), so the server can tie an upload to its brief. What stays hidden is the image itself, its type and dimensions, which point it belongs to and its caption: those are only in the sealed records. The order in which a brief's images are uploaded can be seen, and the CLI uploads them one after another in the brief's order. Its size is not hidden: the record is 81 bytes longer than the image. The CLI sends every upload's bytes before it stores the brief that lists them. A brief can name an upload whose bytes never arrived: the server can't see which uploads a brief names, and the phone finds that image not found.
- **An upload is attached** once the environment that created it stores a brief under the `briefId` it was created with (`PUT /briefs/:id`). An upload whose bytes never arrived, or that is not attached, is removed with its bytes once it is as old as the server chooses, and is then not found: the CLI uploads a brief's images and stores the brief within minutes.
- **Where the bytes go is the relay's own business.** A relay stores an upload's bytes however and wherever it likes, and serves them back through `GET /uploads/:id`. No reply ever directs a client to another address: a client sends both steps of an upload to the relay's own origin, never to an address or with headers that a reply names, and follows no redirect from either.

### Either token

| Request | Result |
|---|---|
| `GET /briefs/:id` | `200 Meta`. An environment reads only the briefs it stored. Reading metadata never changes a brief. |
| `GET /briefs/:id/record` | The brief record. |
| `GET /briefs/:id/answer` | The answer record. When the caller is the environment that stored the brief and the brief is `answered`, this read makes it `done`: `pickedUpAt` and `doneAt` are set. The phone's read never does. |
| `GET /briefs/:id/cancellation` | The cancellation record. |
| `GET /briefs/:id/outcome` | The outcome record. |
| `GET /uploads/:id` | The upload's bytes, as `application/octet-stream`, private to the caller: `Cache-Control: private, no-store` until the upload is attached, since sending the bytes again can replace them until then, and a long private cache lifetime once it is, with `Vary: Authorization`, since what a cache keeps is for the token that fetched it. Read by the server from wherever it stores them. Uploads never have public URLs. An environment reads only the uploads it created; the phone, any in its inbox. |

Each of the four record reads returns `200` with the bytes, or `404 not_found` when the brief has no such record or the caller can't reach the brief. They are sent with `Cache-Control: no-store`, since the outcome can be replaced.

Any request but `DELETE /devices/current/push` may be rate limited. Over a limit the answer is `429 rate_limited` with a `Retry-After` header in seconds.

### One-time keys

The drawing client publishes the public key before displaying the link. The scanner fetches it by the id in the code. Both calls omit authorization, ignore any bearer presented, and return `Cache-Control: no-store`. A removed device can publish a key to link back.

| Request | Success | Checks in order |
|---|---|---|
| `PUT /one-time-keys/:id` with `{ "key" }` | `201 { "id" }` on first write, `200 { "id" }` on repeat | Rate limit (429), id shape (`404 no_key`), 4 KiB body cap (413), body and hash (422), store availability (503), write |
| `GET /one-time-keys/:id` | `200 { "key" }` | Rate limit (429), id shape (`404 no_key`), store availability (503), lookup (`404 no_key` if absent) |

Each limit returns 429. The id must be `pa_` followed by exactly 64 lowercase hex characters. The body must contain only a string `key` matching `^[A-Za-z0-9_-]{1621}[AQgw]$`. Hash its decoded 1,216 bytes with the pairing id label and require the id to match. The server does no KEM import. Store it atomically, only where no one-time key is stored under the id, with an expiry the server chooses, at least the ten minutes a client has for its code. A one-time key, a pending pairing and a pending link are stored independently: one stored under an id never occupies or blocks the others under the same id, so a published key never makes the scanner's write under that id `pairing_used` or `link_used`. Repeating the PUT changes neither key nor expiry. When the store is unavailable return `503 unavailable`. A server may lose a key sooner, which a client must cope with: an eviction can make a still-visible code answer `no_key`, and the drawing client never refreshes it while waiting. A cancelled scan can still correlate the publisher and scanner by id, address and the timing of the scanner’s authenticated list read.
