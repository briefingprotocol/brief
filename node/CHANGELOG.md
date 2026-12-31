# Changelog

What changed in each release of the `brief` CLI, newest first, in the shape of [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

### Added

- Every brief `brief` posts, the welcome brief included, declares in its encrypted content the date of the protocol rules it was written under, as `protocol`: the newest entry of the specification's changelog that changed the decision rules and that this CLI implements. The date is a constant of the CLI, never a clock's. A brief file still may not hold `protocol`, as it may not hold `spec`.
- Every request, pairing's included, sends `Briefing-Protocol-Version` with the date of the newest changelog entry this CLI implements, beside `Briefing-Protocol-Spec: 1`. A server decides from it whether this CLI is too old for a request, and answers `426` when it is.
- Every request to the server, pairing's included, names this CLI and its version as `User-Agent: brief-node/<version>` (the version `brief --version` prints, without the commit), so the server can tell which CLI and which release is in use. Nothing else about your computer goes with it: no operating system, Node version or host name. Before, Node sent its own `User-Agent: node`. The check of npm for a newer version is unchanged.

### Changed

- The welcome brief `brief pair` posts shows a picture on each of its three points, of the swipe that point teaches: right to accept, left for Later, down to go back up to the brief. Before, only the first had one. The CLI fetches all three from the server and uses them only if each is exactly the picture it expects, within the same time limits as the one before (10 seconds to fetch, 15 with the uploads, for the three together); if any is missing or can't be uploaded, the brief is sent without pictures.
- The `brief` skill that `brief install` writes tells the agent that when every point was left to the overall note, the person approved nothing, its own recommendations included: the note is what to follow.
- A brief whose `protocol` this CLI does not support, a date after the newest entry it implements or anything that is not a date, is treated as a brief of a newer spec version already is: `show`, `wait`, `post --wait` and `done` stop once its brief record has opened, say this CLI is too old to read it and exit 1, before they fetch its answer, so it is never marked picked up and gets no outcome; `list` shows its title followed by "(this CLI is too old to read the rest)", and under `--json` an empty `body`, a `null` `branch` and no `points`; `cancel` withdraws it as any other. A brief without `protocol`, as every brief posted before this version, is read as before.
- `brief install --user` (or with no flag, `--no-hooks` or `--remove-hooks`) refuses a `CLAUDE_CONFIG_DIR` that is not an absolute path, before writing anything, as a relative `HOME` is refused: it would make a folder in the directory a command runs in pass for Claude Code's own, and the user's settings and skill would be written there. `brief pair` still pairs, and says in a warning that it installed nothing. `brief install --repo` and `brief when` leave Claude Code's user copy of the skill out of what they compare. On Windows it needs a drive with its root or a share on a server, as a home does. An empty `CLAUDE_CONFIG_DIR` still means unset.
- Two checks that only a server that lies would fail are gone, as the spec's new trust model says: brief metadata that names another well-formed brief id is read as the brief asked for (the id must still have a brief id's shape, and the id printed is still always the one you gave), and an image upload is stored once the server answers `200`, without its receipt having to repeat the upload's id and size (any other `2xx` still fails the post). Nothing an honest server sends is handled differently.
- The validation cases say the names reserved in a brief's content are reserved for a later entry of the protocol's changelog, where they said a later 1.x revision, as the specification now dates its changes instead of numbering revisions. No case's verdict changes, and nothing the CLI does changes.
- References to the specification's files follow its new layout (`spec/wire.md`, `spec/protocol.md`, and `cli/README.md` for the CLI's command contract), in comments and documentation only. Nothing the CLI does, prints or writes changes.
- The tests check the stub server they run the CLI against with the specification's cases for the version header: the spec version it gives each request's date, and when it answers `426`. Nothing the CLI does changes.

### Removed

- The line "This CLI may be out of date: the server speaks spec <n> ..." is gone, from every command and from `brief pair`. A server newer than the CLI is no sign the CLI is behind: one that needs a newer CLI answers `426`, which `brief` already reports, and a newer CLI is announced only by the CLI's own check of npm. Nothing a server says of its own version is printed or logged.

## 0.1.2 - 2026-12-15

### Added

- `brief when` and `brief --version` say when a newer version is published, tell an agent to tell you rather than update it itself, and say how you can update it: with `npm install -g @briefingprotocol/brief`, or however you installed it. They learn it from npm, never from the Briefing Room server, in a check that runs in the background at most once a day, reads at most 64 KiB, and never slows a command. `brief when` says so at most once a day too, and at once for an even newer version; `brief --version` every time. Nothing is installed for you. `"updateCheck"` in the config file, or `BRIEFING_UPDATE_CHECK` over it, sets how often both happen: whole seconds, or a number with `s`, `m`, `h` or `d` (`12h`, `7d`), from 1 hour up to 365 days, or `off` (or `0`); one it can't use, or under an hour, is the default of a day, and `brief when` asks the agent to tell you, as for the delay. `brief install` and `brief pair` never set it, and `pair` keeps it. No check where `BRIEFING_TOKEN` is set.

### Changed

- The README names `npm install -g @briefingprotocol/brief` as the way to update, the command the update notice gives, where it said `npm update -g`.
- The README says encrypts and decrypts where its introduction and its note on what the server is sent said seals and opens.
- A wait on a brief's answer (`brief wait`, `brief post --wait`, and `brief pair`'s wait for the welcome brief) polls less often the longer the brief has waited: every 5 seconds for its first minute, then every 10, 15 and 30 seconds, and once a minute after half an hour, timed from when the brief was posted, so running `brief wait` again does not start over at the fast pace. Once a brief has waited half an hour, its answer can take up to a minute to reach the agent, where it took at most 3 seconds; in return a wait makes far fewer requests to the relay, of which polling is most.
- The help for `post` no longer states a figure for the image upload allowance: the server sets it, and it can differ by inbox.
- The refusal for a brief whose images would go over the inbox's image upload allowance (`413 quota_exceeded`) no longer names a 30-day window: the server sets the allowance and its window.
- The pairing, sending and waiting code no longer depends on a terminal, the filesystem or `node:crypto`, so it can run in a web browser. Under the `browser` import condition, `node:crypto` is replaced by a shim on `@noble/hashes` and `@noble/ciphers`, and the crypto vectors are run again against it (`npm run test:browser`). The CLI itself is unchanged: it still uses `node:crypto`, and the browser libraries are dev dependencies, not in the bundle.
- A relative `XDG_STATE_HOME` is ignored, as the XDG spec says and the native CLI already does: the log, the session records and the update check's answer then go under `~/.local/state`, never into the directory a command runs in. A relative `HOME` (on Windows, one without its drive, like `\Users\alex`) is refused too, as the native CLI refuses it, so the CLI's own files are never read from or written to the directory a command runs in: no config file, so no credential (`brief when` says Briefing Room is not set up, other commands say to set `HOME` to its absolute path, and `brief pair` refuses before it starts) and no settings; no state directory unless `XDG_STATE_HOME` is fully qualified, which still holds the log, the session records and the update check's files, so otherwise no log, no session records, and no update check or notice; and `brief install` refuses, `--user` and `--repo` alike, since without a home it can't tell a repository from it. On Windows a home or `XDG_STATE_HOME` needs a drive with its root (`C:\`) or a share on a server (`\\server\share`, either slash): a server alone, `.`, `..` or `?` as a server or share, and every `\\?\` and `\\.\` path are refused.
- A session record with a field the native CLI can't read, such as a negative process id, `null` or a whole number written `5.0`, is read as empty, as the native CLI reads it.
- The session records, and the update check's files, are written as the config file is: to a new file with a random name, created only where nothing is and never readable by anyone else, then renamed over the old one; and with only the fields they hold, so a file linked in their place is never copied into them. They are read only when a regular file of at most 4 KiB is at their name, so a FIFO put there no longer stalls a command.
- The package's description on npm leads with the project's tagline: "The human decision layer for autonomous agents: send decision briefs from coding agents to a person's phone and wait for the answers."

### Fixed

- Output that can't be written, to a pipe whose reader has already gone or to a full disk, is now dropped in every command, and the command exits as it would have, as the native CLI does. `brief pair --token`, after saving the credential and sending the welcome brief, and `brief post --wait`, after the answer came, used to exit 1 with a `write EPIPE` stack trace.

## 0.1.1 - 2026-12-04

No change to the CLI. The first release published from the repository's GitHub workflow, with npm provenance.

## 0.1.0 - 2026-12-04

The first release. It was published by hand and carries no npm provenance.

### Added

- `brief post`, `wait`, `show`, `list`, `done` and `cancel`: send a brief to the person's phone, wait for the answers, read them, report what was done, or withdraw it.
- `brief when` and `brief delay`: whether Briefing Room can be used here, and the wait before a brief goes.
- `brief pair`: set up this computer by scanning a QR code with the Briefing Room app or pasting the credential it makes; `--token` reads one from a pipe.
- `brief install`: the `brief` skill for Claude Code and Codex, and Claude Code's hooks, for the user or, with `--repo`, a repository.
- `brief --version`: the version and the commit it was built from.
- End-to-end encryption: briefs, images and answers are encrypted on the computer and the phone, with X-Wing HPKE from the bundled Rust core (WebAssembly), and the server stores only records it cannot decrypt.
- Implements version 1.0 of the Briefing Protocol's spec.
- Needs Node.js 22 or later.
