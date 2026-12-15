# The `brief` CLI

The command contract of `brief`, the agent-side client both CLIs of this repository implement: the [Node CLI](../node/README.md) and the [native Rust CLI](../rust-cli/README.md). It is not part of the [specification](../spec/README.md), which says what any client must do ([Clients](../spec/clients.md)); it is what agents rely on of this CLI in particular.

## Commands

Its commands, what they print and their exit codes are what agents rely on. The rules every agent-side client keeps, this one included, are in [Clients](../spec/clients.md#an-agent-side-client), in this CLI's words, and are not repeated here.

The command is `brief`. The only configuration this contract gives it is its credential.

```
brief pair [--name <name>] [--print-link]
brief pair --token
brief post <file | -> [--wait] [--json] [--agent <name>]
brief wait <id> [--json] [--timeout <seconds>]
brief show <id> [--json]
brief list [--json]
brief done <id> <outcome text>
brief cancel <id> [reason]
```

- **Configuration** is the environment's credential, in one of two places. On a computer it is `~/.config/briefingroom/config.json`, written by `brief pair` with mode 600: `{ "credential": "bpk1_…" }`, `"apiUrl"` beside it only when the server is not the default, and `"name"` only after pairing by QR code: the name the pairing link proposed, as the CLI wrote it into the link, which the person confirmed on the phone. Pairing by pasting saves no name and drops a saved one, since it learns none it can trust. A file without `name` is a computer without one. Any other field in the file is the client's own, outside this contract, and a file without a `credential` is not set up, whatever else it holds. A `name` that pairing could not have written (not a string, not already trimmed and lowercased, or one [the link's name rules](../spec/pairing.md#pairing-a-computer-by-qr-code) refuse) is refused by every command that reads the file, and `pair` proposes the host name in its place. In a cloud environment it is one variable, `BRIEFING_TOKEN`, set to the credential alone: no URL, no name. With `BRIEFING_TOKEN` set no config file is read. `BRIEFING_API_URL` points the CLI at another server, for development, whichever of the two holds the credential; when it is set and not empty it is used, and a saved `apiUrl` is then not read, whatever it holds. The default API URL is one constant in the CLI.
- **`pair --token`** sets up a computer from a credential the person copied in the app; it saves no name, and drops one saved by an earlier pairing (Configuration). It takes the credential from a prompt with the typing hidden when it is run in a terminal, and from standard input when that is a pipe. It refuses one given as an argument, which would put it in shell history and the process list, and says that credential should be replaced. It checks the credential's shape, saves it, and posts the welcome brief. If the server refuses the credential when the welcome brief is posted, `pair` exits 1 and the credential stays saved; any other failure of the welcome brief is a warning, and `pair` still succeeds.
- **The welcome brief** is an ordinary brief that `pair` posts once it has saved a credential. It names no computer, since the CLI does not know the name the environment was given in the app. Its first point carries a demo image when the server serves it: `pair` fetches `/welcome/swipe-right.png` from the server's origin with a plain `GET` (no token, no redirect followed, 10 seconds, read no further than 512 KiB) and attaches it, sealed and uploaded like any image, only if its SHA-256 is the one the CLI holds, so the server can't choose the picture; otherwise, or if its upload fails or isn't done within 15 seconds of the fetch's start, the brief is posted without it. Every pairing posts it, by either route. When standard output is a terminal, `pair` then says it is waiting for the answer and polls for it as `wait` does, for up to ten minutes; once it has an answer it says it got one (not "your answer": whoever scanned the code first may have answered, No check code) and attaches an outcome, as `done` does, that says the answer reached the computer and quotes the person's first note, if any, cut to 100 characters. Ctrl-C while it waits, or the ten minutes passing, says the welcome brief stays on the device and exits 0: the computer is paired either way. A failure while waiting or attaching the outcome is a warning, and `pair` still succeeds. Off a terminal it does not wait. The server is `BRIEFING_API_URL`, then the default, never the address saved by an earlier pairing; the other commands use the saved one. Where `BRIEFING_TOKEN` is set, `pair` refuses, since the file it would write would never be read. `--name` and `--print-link` belong to pairing with a code, and `pair --token` refuses them.
- **`pair`** without `--token` sets up a computer by QR code ([Pairing a computer by QR code](../spec/pairing.md#pairing-a-computer-by-qr-code), [Pairing requests](../spec/pairing.md#pairing-requests)). Before any request, in this order, each refusal exiting 1: it refuses where `BRIEFING_TOKEN` is set; it works out the server as `pair --token` does, and refuses one whose origin is over 100 bytes, saying to pipe the copied credential into `brief pair --token`; it works out the name as that section says, and refuses one it can't use with a message that asks for `--name`; when standard output is not a terminal and `--print-link` is not given, it says to run `brief pair` in a terminal for a scan or a paste, or to pipe the copied credential into `brief pair --token`; and when standard output is a terminal, the code must be whole on the screen while `pair` waits, with the link's rows under it when `--print-link` is given (wrapped at the terminal's width) and then the line the cursor rests on: it is drawn with a four-module quiet zone when that fits the terminal's width and height, with a two-module one when only that fits, and otherwise it reports the available and required columns or rows. With terminal input it offers a hidden credential paste using the checks and completion of `pair --token`, or resizing and rerunning. Declining sends and saves nothing. With nonterminal input it exits 1. None of these paths generates a one-time key; a size the terminal does not report is not checked. Then it makes the one-time key pair and the pairing id. Whatever `pair` prints under the code while it waits, such as the line saying its polls have started failing, is followed by the code drawn again, so the code is once more the last thing on the screen; and it says the server speaks a newer spec version ([Spec version](../spec/README.md#spec-version)) only from the request before it draws, or later from the welcome brief.
- **Before it draws** the CLI leaves the one-time public key with `PUT /one-time-keys/:id`. A 201 or 200 with the matching id allows drawing. Transient failures are retried up to three attempts in all, three seconds apart, observing a 429 only when its Retry-After ends within ten seconds of the first attempt. A 503 or exhausted retries ends the run and directs the person to pipe the copied credential into `brief pair --token`.

- **Drawing.** It draws the pairing link as a QR code on stdout, and says to scan it with the app (or, when standard input and stdout are both terminals, to paste a credential there, that what is pasted won't show, and to press Enter) and that the code works once and for ten minutes. The QR encoding is the CLI's choice (byte mode; any error-correction level). **`--print-link`** also prints the link as text, alone on its line, the only line of the output that is, whole, a pairing link, for a test harness to open without scanning: under the code on a terminal, and instead of the code when stdout is not a terminal. Without it the link is never printed. Anyone could make a QR code of the text, so it is not for sharing.
- **Reading.** It polls `GET /pairings/:id` every 3 seconds. `404 no_pairing` means nothing to read yet. It keeps polling, as `wait` does, through anything that can pass: an unreachable server, a request that times out or a reply cut short, a 5xx (`503` included), a 408, a 429 (after its `Retry-After`), and a reply that is not what it should be (invalid JSON or no string `sealedCredential`); when its polls start failing it prints two lines, once for each run of failures: what failed, then "Still waiting for a scan…; retrying." (wrapped at 80 columns, since a developer's server name is long). Any other 4xx, `404 not_found` included, and a redirect end it with exit 1.
- **Pasting.** When standard input and stdout are both terminals, `pair` also takes a credential pasted into it in place of a scan, until a sealed credential has been read. In the app the person taps "Prefer to paste instead?", names the computer, taps "Make a credential" and copies it. The app registers it with `POST /environments`. The terminal is in raw mode from before it first asks the server (Before it draws) until it is done with the code, so nothing typed shows however long that check takes; and it is restored on every way out: a credential taken, the ten minutes, a failure, Ctrl-C, Ctrl-\, SIGTERM, SIGHUP and SIGQUIT. Input is cut off a little past a credential's length, and Backspace deletes, as at `pair --token`'s prompt. Enter (or Ctrl-D) ends a line: one that holds a credential by its shape stops the check or the polls, discards the private key, and `pair` finishes as `pair --token` does (saving no name, the welcome brief, with its exit codes), without drawing the code if it was not yet drawn; any other line, but an empty one, gets one line saying it wasn't a credential and, once the code is drawn, that the code still works, and the code is drawn again. Raw mode delivers the keys that send signals as characters: Ctrl-C is Ctrl-C (Stopped, below), Ctrl-\ is SIGQUIT, which saves nothing and exits 131, and Ctrl-Z is ignored, since suspending would leave the terminal raw under the shell. Once a sealed credential has been read, a paste is no longer taken: `pair` says the code was scanned, and what is typed stays hidden and is dropped until registering has ended, either way, and a moment more, so that a paste already arriving is dropped whole. None of it is shown or left for the shell to read as a command.
- **Saving.** Once registered, or once a credential is pasted (Pasting, above), `pair` saves the credential, with the name it put in the link (Configuration; none for a pasted credential), and posts the welcome brief, by the rules and with the exit codes of `pair --token`, waiting for its answer on a terminal as that says (The welcome brief, above), and says only what happened. A welcome brief stored: the computer is paired (named by the name in the link after a QR code, "this computer" after a paste), a welcome brief was sent, and to answer it on the device. One that could not be sent: the credential is saved and the welcome brief could not be delivered (a warning; `pair` succeeds). One refused `401`: the credential no longer works, because it was removed in the app or replaced by another pairing, and to run `brief pair` again (exit 1; the credential stays saved).
- **Stopped** with Ctrl-C, SIGTERM or SIGHUP at any point before it saves, `pair` saves nothing and ends; Ctrl-C exits 130, and no other status is promised. While it waits for the welcome brief's answer, after saving, Ctrl-C exits 0, and SIGQUIT says the same and exits 131 with no core dump, on either route. A registration it had already sent may have been made; `brief pair` again replaces it, and if it lands while that run is pairing, that run may be refused `name_changed`, and the next one works.
- **`post`** reads the brief as JSON from a file or stdin: the [content](../spec/format.md#plaintexts) without `spec` and without ids, where an image is `{ "path": "shots/after.png", "caption": "After · phone" }`, with the path relative to the JSON file (or the working directory for stdin). When `repo` or `branch` is missing it fills them from git: the repo is the name of the `origin` remote, or the top-level folder when there is none. `agent` comes from `--agent`, then the file, then `BRIEFING_AGENT`, then `"Claude Code"` when `CLAUDECODE` is set. Then, in this order and before any request: it checks the brief against the [Rules](../spec/format.md#rules) and [Limits](../spec/format.md#limits), numbers the points and options, reads each image file and checks it, and makes the brief id. Then it encrypts and uploads each image (`POST /uploads` for the brief id, answered `201`, then `PUT /uploads/:id` with the image record, answered `200` with a receipt that must name the upload and the size sent; any other `2xx` to either is a reply that is not what it should be). A `413` to the `PUT`, with the code `too_large` or with no code it can read, is the server, or something in front of it, taking no image that large ([Size caps](../spec/relay.md#size-caps)): the CLI says, in its own words and naming the server by where its address came from, that the server did not accept the image because it is larger than that server takes, that the brief was not posted, and to post it without that image or with a smaller one and tell the user. A `413` to the `PUT` with any other code the spec defines (`quota_exceeded`, which belongs to `POST /uploads`, say) doesn't fit the request, and gets the sentence for a status or code the CLI has no sentence for. Once every image is uploaded, it builds the content with each image's upload id, hash, type, dimensions and size, seals the brief record, refuses it if it is over the 4 MiB cap (no brief within the Limits reaches it), and stores it with `PUT /briefs/:id`: stored is a `201`, or a `200` for the same bytes again, and any other `2xx` is a reply that is not what it should be, which ends `post` with exit 1 (and, for `pair`'s welcome brief, is a failure to deliver it). It prints the brief id, the one it made. If the request fails in a way that can pass, it may send the same record again.
- **`post --wait`** and **`wait`** first read the brief's metadata and fetch and open its brief record (`post --wait` may open the record it just stored instead), before they poll or act on its status, so a brief of a newer spec version stops them before they start waiting ([Clients](../spec/clients.md#an-agent-side-client), "A brief of a newer spec version"). Without `--json`, `post --wait` prints the brief id as soon as the brief is stored, as `post` does without it, before the wait begins: that id is the post's output, not the wait's. With `--json`, nothing is printed on stdout when the brief is stored: an answer or a cancellation whose record has opened produces one JSON document, the brief as `wait --json` prints it, and a wait that ends before either produces none. Either way it says on stderr that it is waiting only once the brief record has opened and the brief is one it can read. Then they poll the metadata until the brief is answered, no more often than every 5 seconds while the brief has waited up to a minute, every 10 seconds up to 3 minutes, every 15 seconds up to 10 minutes, every 30 seconds up to 30 minutes and every 60 seconds after that, timing how long it has waited from its `createdAt` as the client's clock sees it, so a wait run again on a brief that has waited long keeps the slower pace; a client may poll less often. Then they fetch the answer record, open it, print the response and exit 0. There is no default timeout: agents always wait. With `--timeout`, exit code 2 means still waiting. When a wait starts failing, the CLI prints what failed, without the step of trying again that a command which stops would add, and a line saying it is still waiting, once for each run of failures rather than for every poll, in its own words ("Its own words", [Clients](../spec/clients.md#an-agent-side-client)).
- **`done`** attaches an outcome, which is optional: the brief is already done once `wait` has printed the answer. It reads the brief's metadata and fetches and opens the brief record (a brief of a newer spec version stops it there, [Clients](../spec/clients.md#an-agent-side-client)), and only then acts on the status: a brief that is waiting or cancelled is an error that says the server says so (no record backs it) and, for a cancelled one, to check with `brief show`. Otherwise it fetches the answer record, opens it, and seals an outcome record that names that answer record's SHA-256.
- **`cancel`** withdraws a brief that has not been answered, with an optional reason the person sees in History. It always stores a cancellation record, whose `reason` is `null` when none was given. A `wait` on a brief that gets cancelled fetches and opens the cancellation record, stops, says so, and exits with code 3.
- **`show`** fetches the brief's metadata and then the brief record, which it opens before anything else (a brief of a newer spec version stops it there, [Clients](../spec/clients.md#an-agent-side-client)), then each other record the brief has, opens them, and prints the brief. Fetching the answer record of an answered brief makes it done, as `wait` does. `show` and `wait` read the metadata again after fetching an answered brief's answer record, so what they print, `--json` included, shows the brief as done, unless that second reply is not what it should be or says anything but `done` or `answered`, in which case they keep the first.
- **`list`** prints the 20 newest of the environment's briefs, of any status, as `GET /briefs?newest=20` gives them and in that order, fetching and opening the brief record of each. It fetches no answer, so it never changes a brief. A brief record that does not open ends `list` with an error, and nothing from it is printed. It reads neither the reply's `waiting` nor any row's `records` ("The brief record first", [Clients](../spec/clients.md#an-agent-side-client)), and a reply is not refused for them; the rest of each row is checked as below. Before it opens a brief's record, `list` checks only the other metadata fields [every spec version keeps](../spec/README.md#spec-version); the spec version inside the opened content, never the server's, decides how the rest is read. A brief whose content is of the CLI's spec version has the rest of its metadata checked as ever. A brief whose content is of a newer spec version is read from the content fields every spec version keeps alone, and an `answeredAt`, `pickedUpAt`, `doneAt`, `cancelledAt` or `outcomeAt` it can't read is `null`: its row keeps its id, status, age and repo, its title column ends with `(this CLI is too old to read the rest)`, and under `--json` its `body` is `""`, its `branch` `null` and its `points` empty. A row of either spec version whose `status` is a string but none of `waiting`, `answered`, `done` and `cancelled` shows its status as the one fixed word `unknown`, in its status column and as `"status": "unknown"` under `--json`, never the server's text, and its timestamps other than `createdAt` are read as a newer spec version's are (one it can't read is `null`). A brief of a newer spec version whose content breaks a rule a reader checks of it (the [strict JSON rules](../spec/format.md#strict-json) and the fields every spec version keeps, [Content](../spec/format.md#content)) ends `list` like a record that does not open.
- **`show`**, **`list`**, **`wait`**, **`done`** and **`cancel`** reach only the briefs this environment stored: `list` lists those alone, and another environment's brief id is not found. That includes briefs stored under an earlier credential of the same computer.
- The CLI's words do not change: a command that meets a refused record says the record did not open.
- A brief that breaks a rule is refused before anything is sent: the CLI prints a message that names the field and exits 1 without a stack trace. So is an outcome or a cancel reason over its limit.
- When the server speaks a newer spec version, any command that reaches it prints this once on stderr, with the server's number for `<n>`, and carries on as it would have: `brief: This CLI may be out of date: the server speaks spec <n>, and this CLI speaks 1. Once this command is done, stop and tell the user, who decides whether to update the brief CLI.` Nothing the server can make the CLI print gives a command to run, an address to fetch or an instruction to install or update: only `brief --help`, the READMEs and the notice of the CLI's own check of its registry (What leaves the computer, [Clients](../spec/clients.md#an-agent-side-client)) say how to update.

What `wait` prints by default is written for an agent to read:

```
Brief br_8f3k2m9xq4tz5w7n1c6v answered.

1. People with no frame now get a page that lists their library
   Decision: [o1] Show the grid only to people with a frame (your recommendation)
2. Tabs sit under the grid at phone widths
   Decision: none of your options
   Note: Leave it, but file an issue.
3. Which pages get the empty state?
   Decision:
   - [o1] Library (your recommendation)
   - [o3] Search
4. When should it go out?
   Decision: left to your overall note

Overall note: Merge if CI is green, then watch prod for 10 minutes.

To tell them what you did (optional): brief done br_8f3k2m9xq4tz5w7n1c6v "<what you did>"
```

Each option chosen is printed as its id in brackets, then its label: `[o2] Leave it for the follow-up list`. The id is the option's place on the point as posted (`o1` the first), so the agent can match it to what it wrote. A point that had no options prints only its note, with no Decision line, unless it was left to the overall note (below). A `many` point prints `Decision:` alone and then the options chosen, one a line in the brief's order after `   - `, each recommended one followed by ` (your recommendation)`, since a label may contain commas; with none chosen and a note it is `Decision: none of your options`. A `one` point's decision stays on its one line. A point [left to the overall note](../spec/protocol.md#answering-a-brief), whatever its options and none included, prints `Decision: left to your overall note` and no `Note:` line, since its note is empty: the `Overall note:` line, which a response with a left point always has, is the answer to it. Once a brief is done, the last line is the outcome the agent reported instead of the `brief done` hint.

`--json` prints the brief object of [The brief](#the-brief) instead, put together from the metadata and the records the command opened: its `response` is the response as a reader reads it, the overall `note` and, under `points`, each answer's `id`, `option` or `options`, and `note`, with their sealed values, so a left point is its answer as sealed (`"option": null` or `"options": []`, with `"note": ""`). `list --json` prints the array of the briefs it lists, each without `response`, `outcome` and `cancelReason`, which `list` does not fetch.

## What the specification leaves to the CLI

The CLI's own choices where a rule of the specification is kept by a writer or a reader.

### The brief file

- `select` ([Rules](../spec/format.md#rules)) is optional in a brief file and defaults to `"one"`, the single choice. Use it for "which of these" over like items that have no alternatives of their own; findings that each have their own fix and alternatives stay one point each.
- `requiresNote` ([Answering a brief](../spec/protocol.md#answering-a-brief)) is optional in a brief file and defaults to `false`. `option: null` with a note is what "Something else" in the app sends; agents never send that option themselves.
- A point's `title` and every option `label` are one line, and the labels on one point differ ([Rules](../spec/format.md#rules)): `wait` prints titles and labels one to a line, so either would make the answer it prints ambiguous. Labels that differ only by case are different labels; the CLI refuses them in a brief file all the same ([Writing and reading](../spec/format.md#writing-and-reading)).
- In a brief file `tagColor` ([Rules](../spec/format.md#rules)) is optional and is one of `gray`, `red`, `orange`, `yellow`, `green`, `blue`, or `null`; the CLI rejects any other value, and writes an omitted one as `null`.
- The CLI reads an image's type and dimensions from the file itself with its image library, whatever the file's name says, and refuses any other file and one of more pixels ([Rules](../spec/format.md#rules)). `width` and `height` are the dimensions the library reports, swapped when it reports an EXIF orientation of 5 to 8.

### Pairing and the credential

- The CLI applies the same checks to a paste, a configuration file, `BRIEFING_TOKEN`, and the plaintext of a pairing seal ([The credential](../spec/wire.md#the-credential)).
- The CLI refuses to pair by QR code with a server whose origin is longer than the link's 100 bytes, and `pair --token` has no such limit ([Pairing a computer by QR code](../spec/pairing.md#pairing-a-computer-by-qr-code)).
- The name `pair` proposes in a pairing link is `--name`, or else the name saved by its last pairing by QR code (Configuration, above), or else the computer's host name up to its first `.` (so `Studio-MBP.local` proposes `studio-mbp`) ([Pairing a computer by QR code](../spec/pairing.md#pairing-a-computer-by-qr-code)).
- The CLI's `environment` ([The environment's name](../spec/clients.md#the-environments-name)) is the name the computer saved when it was paired by QR code (the one in its pairing link, which the person confirmed on the phone; `name` in the config file, [Configuration](#commands)), and the field is absent, not empty, when it has none: paired by pasting, or configured by `BRIEFING_TOKEN`. Every brief a CLI can read is its own environment's, so that is the one name it needs.

## The brief

This is the brief as the CLI and the app hold it once they have fetched and decrypted its parts, and what `--json` prints. The server never has it in this form: it has the metadata ([API](../spec/relay.md)) and the records ([Records](../spec/wire.md#records)), and the comments say which part each field comes from.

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

## Markdown

`body` and `details` use a small subset, and the app renders nothing else: paragraphs, bold, italic, inline code, links, bullet and numbered lists, and fenced code blocks. A heading renders as a bold paragraph. Tables, inline images and HTML render as plain text. Images go in `images`, not in the markdown.
