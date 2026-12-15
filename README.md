<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/protocol-mark-dark.svg">
    <img src="assets/protocol-mark.svg" alt="The Briefing Protocol mark" width="96" height="96">
  </picture>
</p>

# Briefing Protocol

**The human decision layer for autonomous agents.**

The Briefing Protocol lets a coding agent that is blocked on a decision ask a person for it and get the answer back, end-to-end encrypted.

The agent writes a **brief**: a title, a short body, and one **point** per decision, each with context, screenshots, options and the agent's recommendation. The person reads it on their phone, decides every point, adds notes if they like, and sends their answers together. The agent reads the answers as text and carries on, and can report back what it did.

This repository holds the protocol's specification and its open client side: the `brief` command-line tool that agents run, the Rust core that encrypts and decrypts its records, the agent skill that tells them when and how to use it, and the test vectors every implementation is checked against.

## Briefing Room

[Briefing Room](https://briefingroom.dev) is the iOS app and hosted service where people receive and answer briefs. It is separate from this repository. The CLI here talks to the Briefing Room server by default.

Briefs are encrypted on the agent's computer with a credential the app makes, and decrypted on the person's devices. The server stores and relays records it cannot read. The key exchange is X-Wing, a hybrid of ML-KEM-768 and X25519, so a record captured today stays protected if a quantum computer later breaks X25519.

## Status

Early. The specification is at the first entry of its [changelog](spec/changelog.md), the CLI at 0.1.2, and the formats may still change. The specification in [`spec/`](spec) is the authority: the Node CLI is one implementation of it, and the vectors in [`vectors/`](vectors) are worked values every implementation is checked against.

## Install

The npm CLI needs Node.js 22 or later:

```sh
npm install -g @briefingprotocol/brief
```

Then connect it to your Briefing Room inbox. On a computer, run `brief pair` and scan the QR code with the app. In a cloud environment, add the environment in the app, set `BRIEFING_TOKEN` to the credential it shows, as a secret, and add `npm install -g @briefingprotocol/brief && brief install --user` to its setup script. See [`node/README.md`](node/README.md) for the commands, configuration and the local log.

The [native Rust CLI](rust-cli/README.md) also builds from source on Linux and macOS.

## Teach your agents

- **Claude Code and Codex:** run `brief install`, or `brief pair`, which does the same. It writes the skill for both for your user and adds Claude Code's hooks to your settings, which wake an agent that has been waiting on you for the delay so it can send the brief. The delay is 5 minutes when you run `brief install` or `brief pair` yourself, 3 when an agent does; see [`node/README.md`](node/README.md#set-up) to change it. `brief install --repo` writes the same files into a repository instead, for a team to commit.
- **What to ask about, and when:** the skill keeps that in `BRIEFING.md`, beside `SKILL.md`. A `BRIEFING.md` at a repository's root overrides it wherever the two differ, and a line `brief: off` in it turns Briefing Room off in that repository.
- **Other harnesses that load skills:** `npx skills add briefingprotocol/brief`.
- **Harnesses without skills:** add [`skills/prompt.md`](skills/prompt.md), word for word, to the instructions file the harness always loads.

[`skills/install.md`](skills/install.md) is a setup guide written for an agent: point one at it to set up a repository for every harness that works there.

## Layout

| Path | What it is |
|---|---|
| [`spec/`](spec) | The protocol's specification: the brief format and its encryption, the relay API, pairing, and what clients must do. |
| [`cli/`](cli) | The `brief` CLI's command contract, which both CLIs implement. |
| [`node/`](node) | The `brief` CLI, published to npm as [`@briefingprotocol/brief`](https://www.npmjs.com/package/@briefingprotocol/brief). |
| [`rust/`](rust) | The Rust core, the crate `briefingprotocol`: HPKE with X-Wing, compiled to WebAssembly for the CLI. The module is committed in `rust/dist/` and rebuilt reproducibly in a pinned container. |
| [`rust-cli/`](rust-cli) | The native `brief` CLI, built with the Rust HPKE core. |
| [`skills/brief/`](skills/brief) | The `brief` agent skill. |
| [`skills/`](skills) | Also the prompt for harnesses without skills, and the setup guide for agents. |
| [`vectors/`](vectors) | Shared test vectors and example briefs: encryption, pairing, what a reader checks of a decrypted brief, and image files. |
| [`assets/`](assets) | The protocol mark. |

Each implementation's directory has its own manifest, README and tests. Both CLI implementations use the shared skill in `skills/brief/` and test against `vectors/`. The Node CLI bundles the committed WebAssembly core, and the native CLI builds against the Rust core directly.

## Releases

Releases are published only by this repository's GitHub workflows, through npm's and crates.io's trusted publishing: a maintainer approves each one, and no long-lived publish token is involved. Each package's 0.1.0, and the placeholder versions before it that reserved the names, were published by hand, because a registry sets up trusted publishing only for a package that already exists. The native CLI's release binaries also carry a GitHub attestation of the workflow that built them, and its Linux binaries can be rebuilt byte for byte ([rust-cli/README.md](rust-cli/README.md#release-binaries)).

Trusted publishing shows which workflow and commit a release came from. It does not show that the code is safe for you. In a secure environment, pin the exact version you have audited, yourself or with your agents, and move to a newer one only after auditing that too:

```sh
npm install -g @briefingprotocol/brief@<version>
cargo install --locked briefingprotocol-cli --version <version>
```

## Code review

Every change that affects cryptography (keys, credentials, pairing, encryption, record formats) gets two independent reviews before it merges: one by Anthropic's best available model and one by OpenAI's. Each medium or high finding is fixed and the fixes are reviewed again, for up to five rounds, until none is left. If one is still open after five rounds, a person decides how to proceed.

## Contributing

Issues are welcome: bugs, questions, and briefs the format can't express. Outside pull requests are not being accepted yet.

To report a security problem, see [SECURITY.md](SECURITY.md). Please don't open a public issue for one.

## License

Copyright 2026 Fresko Digital LLC. Licensed under Apache-2.0, the code and the specification alike; see [LICENSE](LICENSE).

### Names and marks

The code, the specification and the rest of the documentation in this repository are licensed under Apache-2.0. The name "Briefing Room" and the Briefing Room app's mark are not licensed for reuse; the Apache license grants no rights to them (section 6). A fork or another client of the protocol is welcome, but must not present itself as Briefing Room.

Anyone may use the Briefing Protocol mark in [`assets/`](assets) to say that their software implements the Briefing Protocol. That use does not mean the software is endorsed by, or affiliated with, this project or Briefing Room.
