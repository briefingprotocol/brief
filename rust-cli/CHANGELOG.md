# Changelog

What changed in each release of the native `brief` CLI, newest first, in the shape of [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

### Added

- Every brief `brief post` and `brief pair` post carries the date of the protocol's decision rules it was written under, `"protocol": "2026-12-15"`, right after `"spec"` in its encrypted content (spec/protocol.md, The brief's date). A brief file still may not contain `protocol`, and `--json` output does not show it.
- Every request to the server, pairing's included, sends `Briefing-Protocol-Version: 2026-12-15`, the newest entry of the protocol's changelog this CLI implements, beside `Briefing-Protocol-Spec: 1`.
- Every request to the server, pairing's included, names this CLI and its version as `User-Agent: brief-rust/<version>` (the version `brief --version` prints, without the commit), so the server can tell which CLI and which release is in use. Nothing else about your computer goes with it: no operating system, architecture or host name. Before, it sent no `User-Agent`. The check of crates.io for a newer version is unchanged.

### Changed

- The welcome brief `brief pair` posts shows a picture on each of its three points, of the swipe that point teaches: right to accept, left for Later, down to go back up to the brief. Before, only the first had one. The CLI fetches all three from the server and uses them only if each is exactly the picture it expects, within the same time limits as the one before (10 seconds to fetch, 15 with the uploads, for the three together); if any is missing or can't be uploaded, the brief is sent without pictures.
- The `brief` skill that `brief install` writes tells the agent that when every point was left to the overall note, the person approved nothing, its own recommendations included: the note is what to follow.
- A brief whose date this CLI does not support (one later than 2026-12-15, or a `protocol` that is not a date) is treated as a brief of a newer spec version: `brief show`, `brief wait`, `brief post --wait` and `brief done` stop once its brief record has opened, say this CLI is too old to read it and exit 1, before fetching its answer, so it is never marked picked up; `brief list` shows its row with `(this CLI is too old to read the rest)`, and under `--json` with `body` `""`, `branch` `null` and no points; `brief cancel` withdraws it as any other. A brief with no `protocol`, as every brief posted before, is read as before.
- `brief install --user` (or with no flag, `--no-hooks` or `--remove-hooks`) refuses a `CLAUDE_CONFIG_DIR` that is not an absolute path, before writing anything, as a relative `HOME` is refused: it would make a folder in the directory a command runs in pass for Claude Code's own, and the user's settings and skill would be written there. `brief pair` still pairs, and says in a warning that it installed nothing. `brief install --repo` and `brief when` leave Claude Code's user copy of the skill out of what they compare. On Windows it needs a drive with its root or a share on a server, as a home does. An empty `CLAUDE_CONFIG_DIR` still means unset.
- `brief pair`'s warning when it could not install the skill or the hooks says why, as the Node CLI's does.
- Two checks that only a server that lies would fail are gone, as the spec's new trust model says: brief metadata that names another well-formed brief id is read as the brief asked for (the id must still have a brief id's shape, and the id printed is still always the one you gave), and an image upload is stored once the server answers `200`, without its receipt having to repeat the upload's id and size (any other `2xx` still fails the post). Nothing an honest server sends is handled differently.
- References to the specification's files follow its new layout (`spec/wire.md`, `spec/protocol.md`, and `cli/README.md` for the CLI's command contract), in comments and documentation only. Nothing the CLI does, prints or writes changes.

### Removed

- The line "This CLI may be out of date: the server speaks spec <n> ..." that a server stating a newer spec version made every command print. The CLI now says nothing about what version or date a server states; a server that needs a newer CLI answers `426 upgrade_required`, which `brief` already reports, and a newer CLI is announced only by its own check of crates.io.

## 0.1.2 - 2026-12-15

### Added

- `brief when` and `brief --version` say when a newer version is published, tell an agent to tell you rather than update it itself, and say how you can update it: with `cargo install --locked briefingprotocol-cli`, or however you installed it. They learn it from crates.io's index, never from the Briefing Room server, in a check that runs in the background at most once a day and never slows a command. `brief when` says so at most once a day too, and at once for an even newer version; `brief --version` every time. Nothing is installed for you. `"updateCheck"` in the config file, or `BRIEFING_UPDATE_CHECK` over it, sets how often both happen: whole seconds, or a number with `s`, `m`, `h` or `d` (`12h`, `7d`), from 1 hour up to 365 days, or `off` (or `0`); one it can't use, or under an hour, is the default of a day, and `brief when` asks the agent to tell you, as for the delay. `brief install` and `brief pair` never set it, and `pair` keeps it. No check where `BRIEFING_TOKEN` is set.

### Changed

- A wait on a brief's answer (`brief wait`, `brief post --wait`, and `brief pair`'s wait for the welcome brief) polls less often the longer the brief has waited: every 5 seconds for its first minute, then every 10, 15 and 30 seconds, and once a minute after half an hour, timed from when the brief was posted, so running `brief wait` again does not start over at the fast pace. Once a brief has waited half an hour, its answer can take up to a minute to reach the agent, where it took at most 3 seconds; in return a wait makes far fewer requests to the relay, of which polling is most.
- The help for `post` no longer states a figure for the image upload allowance: the server sets it, and it can differ by inbox.
- The refusal for a brief whose images would go over the inbox's image upload allowance (`413 quota_exceeded`) no longer names a 30-day window: the server sets the allowance and its window.
- Updated the locked `serde_json` from 1.0.154 to 1.0.157, which fixes RUSTSEC-2026-0649 and RUSTSEC-2026-0650.
- Updated the locked `serde`, `serde_core` and `serde_derive` from 1.0.229, which crates.io has yanked, to 1.0.230.
- On Windows a home or `XDG_STATE_HOME` needs a drive with its root (`C:\`) or a share on a server (`\\server\share`, either slash), as in the Node CLI: a server alone, `.`, `..` or `?` as a server or share, and every `\\?\` and `\\.\` path are refused.
- The session records, and the update check's files, are read only when a regular file of at most 4 KiB is at their name, so a FIFO put there no longer stalls a command; and a session record with `null` in a field, or a time past 2⁵³−1, is read as empty, as the Node CLI reads it.
- The crate's description on crates.io leads with the project's tagline: "The human decision layer for autonomous agents: the Briefing Protocol's native command-line client".

## 0.1.1 - 2026-12-06

The first release published to crates.io from the repository's GitHub workflow, with crates.io trusted publishing.

### Fixed

- Output sent to a pipe whose reader has already gone, as in `brief list | head -1`, is now dropped, and the command finishes its work and exits as it would have, as the Node CLI does. It used to stop with a "failed printing to stdout" panic and exit 101, sometimes before it had finished: `brief install` could stop before writing the Codex skill and Claude Code's hooks.

## 0.1.0 - 2026-12-06

The first release. Its binaries were built and attested by the repository's GitHub workflow; its crates were published by hand and carry no trusted-publishing record.

### Added

- A native `brief` executable for Linux and macOS, on x86_64 and arm64, that runs without Node.js. It uses the same configuration and relay as the Node CLI and gives the same output.
- `brief post`, `wait`, `show`, `list`, `done` and `cancel`: send a brief to the person's phone, wait for the answers, read them, report what was done, or withdraw it.
- `brief when` and `brief delay`: whether Briefing Room can be used here, and the wait before a brief goes.
- `brief pair`: set up this computer by scanning a QR code with the Briefing Room app or pasting the credential it makes; `--token` reads one from a pipe.
- `brief install`: the `brief` skill for Claude Code and Codex, and Claude Code's hooks, for the user or, with `--repo`, a repository.
- `brief --version`: the version and the commit it was built from.
- End-to-end encryption: briefs, images and answers are encrypted on the computer and the phone, with X-Wing HPKE from the `briefingprotocol` crate, and the server stores only records it cannot decrypt.
- Release binaries that anyone can rebuild from the tag, with a GitHub attestation of the workflow and tag that built them.
- Implements version 1.0 of the Briefing Protocol's spec.
