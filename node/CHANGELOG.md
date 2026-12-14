# Changelog

What changed in each release of the `brief` CLI, newest first, in the shape of [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

### Changed

- The help for `post` no longer states a figure for the image upload allowance: the server sets it, and it can differ by inbox.
- The refusal for a brief whose images would go over the inbox's image upload allowance (`413 quota_exceeded`) no longer names a 30-day window: the server sets the allowance and its window.
- The pairing, sending and waiting code no longer depends on a terminal, the filesystem or `node:crypto`, so it can run in a web browser. Under the `browser` import condition, `node:crypto` is replaced by a shim on `@noble/hashes` and `@noble/ciphers`, and the crypto vectors are run again against it (`npm run test:browser`). The CLI itself is unchanged: it still uses `node:crypto`, and the browser libraries are dev dependencies, not in the bundle.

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
