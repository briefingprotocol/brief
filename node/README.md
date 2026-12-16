# brief

`brief` is the command-line client of the [Briefing Protocol](https://github.com/briefingprotocol/brief). A coding agent that needs a decision from a person writes a **brief** (a title, a short body and one **point** per decision, each with options and the agent's recommendation), posts it with `brief post`, and waits. The person answers every point on their phone in the Briefing Room app, and the agent gets the decisions and notes back as text.

Its commands, flags, config and output follow the [command contract](../cli/README.md); how it fits a coding harness (`when`, `delay`, the delay setting, `install`, the hooks, the log, `--version`), which the command contract leaves to each client, is in [docs/harness.md](docs/harness.md).

Briefs are end-to-end encrypted: the CLI encrypts each brief and its images on this computer with the environment's credential, and the server only stores records it cannot decrypt.

## Install

Needs Node.js 22 or later.

```sh
npm install -g @briefingprotocol/brief
brief --help
```

To update it, `npm install -g @briefingprotocol/brief` again. A brief posted by a newer `brief` that this one can't read, written in a newer version of the format or under protocol rules dated after any it knows, makes `brief` say it is too old to read it, and a server that needs a newer `brief` says so (`426`); either way it leaves the update to you: it never runs an installer itself.

What changed in each version is in [CHANGELOG.md](CHANGELOG.md).

## Set up

`brief` talks to the Briefing Room server at `https://briefingroom.dev`. It needs a credential for an **environment** (a place agents run that can post to your inbox), which the Briefing Room app makes.

- **This computer:** run `brief pair` in a terminal and scan the QR code it shows with the app. If you'd rather not scan it, tap "Prefer to paste instead?" in the app and paste the credential it makes (`bpk1_...`) into that same terminal; what you paste stays hidden. `brief pair --token` reads a credential from a pipe or a hidden prompt instead. Either way the credential is saved to `~/.config/briefingroom/config.json` (mode 600), and `brief pair` sends a short welcome brief to try answering.
- **A cloud environment:** add one in the app under Settings, Environments, and set `BRIEFING_TOKEN` to the credential it shows, as a secret. It is 1,797 characters on one line; a value cut short or wrapped is refused. With `BRIEFING_TOKEN` set, no config file is read. Its home directory is fresh every session, so add `npm install -g @briefingprotocol/brief && brief install --user` to its setup script.

Then teach your agents when to use it:

- `brief install` sets up every agent your user runs on this computer, in any directory: it writes the `brief` skill, `SKILL.md` and `BRIEFING.md`, for Claude Code (`~/.claude/skills/brief/`, or `$CLAUDE_CONFIG_DIR/skills/brief/` when that is set) and Codex (`~/.agents/skills/brief/`), and adds Claude Code's hooks to your settings (`~/.claude/settings.json`, or `$CLAUDE_CONFIG_DIR/settings.json`). A `CLAUDE_CONFIG_DIR` that is not an absolute path is refused, so a folder in the directory you run it in is never taken for your own. The hooks do nothing where Briefing Room is not set up. `brief pair` does the same, wherever you run it. `--no-hooks` writes the skill files, and the delay, but no hooks.
- `brief install --repo` writes the same files into the git repository you are in instead, at its root (`.claude/skills/brief/`, `.agents/skills/brief/`, `.claude/settings.json`), for a team to commit, so every session that starts from the repository has them. It refuses a repository whose root is your home directory. Each level writes only its own copies; when the other level's copy of the skill differs, it says so in one line and leaves it, and `brief when` tells the agent to tell you.
- A `BRIEFING.md` at a repository's root is yours: the skill follows it wherever it differs from the skill's own, and `brief install` never touches it. A line in it that says only `brief: off`, outside a code block, turns Briefing Room off in that repository.
- Or install the skill alone with `npx skills add briefingprotocol/brief`. See [the skill](https://github.com/briefingprotocol/brief/blob/main/skills/brief/SKILL.md), and [the prompt](https://github.com/briefingprotocol/brief/blob/main/skills/prompt.md) for harnesses without skills.

The **delay** is how long you have to reply in the session before an agent waiting on you sends a brief instead. `brief install` and `brief pair` set it in the config file when it has none: 5 minutes when you run them at a terminal, 3 otherwise (an agent or a script). Edit the file's `"delay"` (`90`, `90s`, `5m`, up to 60 minutes, or `0` for briefs at once) or set `BRIEFING_DELAY` to change it.

Never paste the credential into a conversation with an agent, and never pass it as an argument: `brief` refuses any argument that looks like a credential or a token.

## Use

```
brief when                  Whether Briefing Room can be used here, the delay, and how to wait. Once per session.
brief delay [seconds]       Wait for the delay (or the seconds given), sending nothing, then say what to do.
brief post <file | -> [--wait] [--json] [--agent <name>]
                            Send a brief. Prints its id, or with --wait, the answers.
brief wait <id> [--json] [--timeout <seconds>]
                            Block until a brief is answered, then print the answers.
brief show <id> [--json]    Print a brief's status, or its answers once it has them.
brief list [--json]         List this environment's recent briefs, newest first.
brief done <id> <outcome>   Optionally tell the person what you did about the answers.
brief cancel <id> [reason]  Withdraw a brief that is no longer needed.
brief pair [--name <name>] [--print-link]
brief pair --token          Set this computer up (once; the person runs it).
brief install [--user | --repo] [--no-hooks | --remove-hooks]
                            Add the skill and Claude Code's hooks, for your user or (--repo) to this repository.
brief hook stop|prompt      Claude Code's hooks, added by brief install.
```

`brief post --help` has the brief format and its limits, and `brief <command> --help` the details of each command. The skill says when an agent should send a brief and how to write one.

`brief --version` prints the version and the commit it was built from, such as `0.1.0 (1f3c9a2)`.

**Updates.** `brief` never updates itself. Once a day at most, `brief when` and `brief --version` ask npm, in the background, whether a newer version is published (never the Briefing Room server). Once one is, `brief when` tells the agent to let you know, not to update it itself, once a day at most (at once for an even newer one), and `brief --version` says so on stderr every time. Set `"updateCheck"` in the config file, or `BRIEFING_UPDATE_CHECK` over it, to change how often: whole seconds, or a number with `s`, `m`, `h` or `d` (`12h`, `7d`), from 1 hour up to 365 days, or `off` (or `0`). It names `npm install -g @briefingprotocol/brief`, or however you installed it. Then `brief install --user` updates your copy of the skill if it changed. There is no check where `BRIEFING_TOKEN` is set, since a cloud environment installs `brief` afresh each session. [docs/harness.md](docs/harness.md) has the details.

Exit codes: 0 success, 1 error (the message says why; for `brief when`, Briefing Room can't be used here), 2 still waiting after `--timeout`, 3 the brief was cancelled while waiting, 4 `brief delay` was stopped before it finished.

| Environment variable | What it does |
|---|---|
| `BRIEFING_TOKEN` | The credential, for a cloud environment. With it set no config file is read. |
| `BRIEFING_API_URL` | The server's origin, for development. Default `https://briefingroom.dev`. `https://` except for `localhost` and `127.0.0.1`, with no path. `brief pair` saves it to the config file; every other command uses the saved address, and this variable over it when set. Empty counts as unset. |
| `BRIEFING_AGENT` | Who is asking, shown on each brief. |
| `BRIEFING_DELAY` | How long the user has to reply in the session before a brief goes: whole seconds (`90`), `90s` or `5m`, up to 60 minutes; `0` sends briefs at once. Over the config file's `"delay"`; without either, 3 minutes. |
| `BRIEFING_UPDATE_CHECK` | How often to check npm for a newer version, and the most often `brief when` says so: whole seconds (`3600`), or a number with `s`, `m`, `h` or `d` (`90m`, `12h`, `7d`), from 1 hour up to 365 days; `off` or `0` turns both off. Over the config file's `"updateCheck"`; without either, `1d`. |

The server is sent only the credential's server token (`bpa_...`) as the bearer token, and encrypted records. Every request also names this CLI and its version, as `User-Agent: brief-node/<version>`, and nothing else about your computer. Nothing prints or logs the credential or any part of it, and no message prints the API URL's value: messages say where it came from. API requests never follow redirects.

`wait` keeps polling through anything that can pass: no network, a request past its time limit or cut off, a 5xx, 408 or 429, or a reply that is not what it should be. Only a 401, 403, 404 or a redirect end it, each as an error with exit 1, and only a status of `answered`, `done` or `cancelled` whose record opens ends it with a result. `--timeout` bounds how long it waits for an answer, not how long fetching one takes, so an answer found at the last moment is still printed. A brief written under a newer spec version than this CLI knows, or dated after the newest protocol rules it implements, ends the wait with exit 1 and a sentence saying the CLI is too old to read it, before its answer is fetched.

### Reading the log

`$XDG_STATE_HOME/briefingroom/brief.log` (default `~/.local/state/briefingroom/brief.log`, with one older `brief.log.1`) records what the hooks decided and what each command did, to find out why a brief did not reach the phone. Each line is `<time> <session> <pid> <event> key=value ...`, the session cut to 8 characters. It logs ids, counts, statuses, codes and reasons, never a credential, a token, a key id, an environment's name, the server's error text or what the agent or the person wrote. The events:

- `install scope=repo|user|pair hooks=installed|updated|already|skipped-broken-settings|removed|absent|none [delay=5m|3m|kept|corrupt|unreadable|variable|failed]` (`none`: `--no-hooks`; `absent`: `--remove-hooks` found none; pair also logs `failed`, when writing the skill failed; `delay`: what it set in the config file, `kept` one already there, `corrupt` a file that isn't JSON, `unreadable` one that is there but can't be read, both left alone, `variable` none written since `BRIEFING_TOKEN` is set, `failed` the write failed, a warning).
- Stop hook, one line per run: `stop skip reason=bad-input|not-set-up|opted-out|duplicate|stop-hook-active|no-delay|brief-running|no-message|no-question|already-woke|delay-running` (`opted-out`: the session's repository has `brief: off` in its root `BRIEFING.md`; `duplicate`: another Stop hook, from the other level's settings, took this stop; `no-delay`: `BRIEFING_DELAY` is 0) (`brief-running`: a `brief post` or `brief wait` in Claude Code's background tasks, or one the session record holds, and `ended=wait` when that ended a wait an earlier stop left pending; `no-question` adds `chars=` the prose's length after code, URLs and quoted text are dropped and `mark=` how far from its end the last `?` is, or `none`, and leaves a pending wait alone; the last two add `asked=`), or `stop wait seconds= asked=yes|delay [chars= mark=] [replaced=yes] [deadline=kept] [capped=yes limit=]` (`seconds`: how long it will sleep; `deadline=kept`: it took over a live wait, so it wakes when that one would have; `capped=yes`: the delay runs past the hook's time limit, `limit` seconds, less 20, so it sleeps only that long: `limit=210` is an entry from an earlier install, and `brief install --user` gives it the whole delay if it is in the user's settings, `brief install --repo` if it is in a repository's), either adding `delay=invalid-variable` or `delay=invalid-config` when `BRIEFING_DELAY` or the config file's `delay` was a value it doesn't take and the default was used, then `stop stopped signal=`, `stop superseded`, `stop quiet reason=brief-sent|brief-running` (it woke to find the session had sent a brief since the wait began, or was waiting on one, so it said nothing) or `stop wake`; `stop error`.
- Prompt hook: `prompt skip reason=not-set-up|opted-out`, `prompt user stopped=wait|delay|wait,delay|none`, `prompt task-notification`, `prompt agent-message` (a background subagent's report or another session's message, which isn't the user), `prompt error`.
- `when usable delay= hooks=yes|no [invalid=variable|config] [update=invalid-variable|invalid-config]` (`invalid`: the delay set there isn't one it takes, so it used the default and asked the agent to tell the user; `update`: the same for the update check's interval), `when not-set-up`, `when opted-out`, `when unreachable status=<http status>|unreachable [code=]` (the server can't be reached or failed in a way that can pass), `when refused status= [code=]` (it refused the credential or the request), or `when broken message=` (the config, the credential or the API URL can't be used). A delay it doesn't take is no error: see `invalid` above.
- `update-check latest=` (what npm says is the newest version) or `update-check failed reason=timeout|unreachable|status-<http status>|unusable-reply|spawn` (`unusable-reply`: not JSON, or no release version as `latest`; `spawn`: the check's process could not start).
- `delay hooks-own-wait`, or `delay start seconds=` (either with `delay=invalid-variable|invalid-config` as the Stop hook logs it) then `delay done` or `delay stopped signal=`. Its session column is `-` when the agent's command carried no session id, so it ran as a plain timer the hooks can't see.
- `post ok id= points= images= wait=yes|no`; `wait start id=`, `wait retrying id= status=<http status>|unreachable` at the first failed poll, `wait recovered id= failures=`, then `wait answered id= seconds=`, `wait cancelled id=`, `wait timeout id= [reachable=no]` or `wait stopped id= signal=`; `done id=`, `cancel id=`. `pair`'s wait for its welcome brief's answer logs the same, and `wait error id= kind=api|cli|unexpected [status= code=]` when it ends on an error, or `done error` with the same fields when the outcome can't be attached, both a warning that `main` doesn't log.
- `pair drawn`, `pair read` or `pair pasted` (a credential pasted while the code showed), `pair retrying step=read|register status=<http status>|unreachable` (the first failure of a run of them; for registering, the first attempt whose outcome was unknown), `pair recovered step=read failures=`, `pair registered status=200|201 [after=unknown]`, `pair saved welcome=sent|failed|refused [image=yes|no]` (`image`: whether the welcome brief carries its demo image), `pair stopped signal= [saved=yes]` (`saved=yes`: a SIGQUIT while the welcome brief was being sent). Never the link, the pairing id, a key, the name or the credential: a refusal is the `error` line, whose message names only what failed, such as `The sealed credential did not open (authentication).` or `The registration could not be confirmed.`
- `error command= exit= [status= code=] [message=]`, once per failure (not for a `wait timeout`, which is its own line); `status` and `code` when the server answered (`code` is one the spec defines, or `unknown`), `status=unreachable` when it couldn't be reached. The message is our own, never the server's text, so an error from the server may have none. A record that did not open logs `message="The <brief|answer|outcome|cancellation> record did not open (<refusal>)."`, the refusal being `CryptoError.refusal`.

What it tells you:

- No `stop` lines for a session: the Stop hook never ran. The hooks aren't installed, or `brief` isn't on the PATH Claude Code runs hooks with; look for an `install` line. A `stop skip reason=duplicate` beside each stop means the hooks are installed twice, for the user and in the repository, which is harmless.
- `stop skip` gives the reason it didn't wait.
- `stop wake` should be followed by `prompt task-notification` (the wake reached the session); with no later `post ok`, the agent ignored it.
- A `stop` line is one per turn end, not per message: a question followed by a tool call and a closing line is judged by the closing line, and `asked=delay` means `brief delay` marked the turn.
- `post ok` means the server accepted the brief, not that the phone showed it. Without a later `wait answered`, the answer was never picked up.
- `did not open` means the server served a record that is not what this environment wrote or the phone sealed for it: changed on the way, written for another brief, or written with another credential.
- `wait retrying` without `wait recovered`: the server stayed unreachable until the wait ended, or, before a `wait answered`, the poll that delivered the answer could not fetch its outcome or look at the metadata again.
- `pair drawn` with neither `pair read` nor `pair pasted`: no credential came in the ten minutes (not scanned, its write failed, or nothing pasted). `pair read` with no `pair registered`: the registration was refused or could not be confirmed; the `error` line says which.
- `stop wait` or `wait start` with no later line from that pid: the process was killed outright (SIGKILL), not stopped.

## Develop

TypeScript, which esbuild bundles into one executable file, `dist/brief.mjs`, for the package; the bundle runs on Node 22.0 and later. The tests and scripts run the sources directly with Node's type stripping, and act as the phone with ML-DSA-87 keys, so they need a Node built with OpenSSL 3.5 or later: among the official builds, 22.20.0 or later on 22.x, 24.5.0 or later on 24.x, and every 26.x. The skill, `../skills/brief/SKILL.md` and `BRIEFING.md`, is inlined into the bundle as text, so `brief install` writes the copy the package was built with: rebuild after editing it. So are `package.json`'s version and the short commit hash (`git rev-parse`, else `unknown`), which `brief --version` prints. So is the WebAssembly build of the Rust core in `../rust/dist/`, which does the X-Wing sealing and opening (see [`../rust`](../rust)): the build reads the committed module and never compiles Rust.

```sh
npm ci
npm run build   # type-checks, bundles dist/brief.mjs and writes dist/THIRD_PARTY_NOTICES.md
npm test        # builds, then runs test/*.test.ts with node --test
```

The run-time dependencies are bundled and pinned to exact versions: `zod` for the brief's rules, `image-size` for an image's type and dimensions, and `qr` for the matrix of `brief pair`'s QR code. The build writes `dist/THIRD_PARTY_NOTICES.md` with the licence files of every package esbuild put in the bundle and the Rust core's notices (`../rust/THIRD-PARTY-NOTICES.txt`), and the package ships it; the bundle also carries the Rust core's notices as a comment at its end.

### Layout

- `src/main.ts`: argument parsing, dispatch and error printing. `src/help.ts`: all help text.
- `src/api.ts`: the server, as the commands see it. Images go up in two requests, both to the server: `POST /uploads` with the record's size, then `PUT /uploads/:id` with the record. Every reply is checked against a schema before it is used, every record is opened before anything of it is printed, every request has a time limit and a cap on what it reads, and nothing an error reply holds is printed: the sentences come from `src/refusal.ts`.
- `src/crypto.ts`: end-to-end encryption for an environment: the credential, key derivation, sealing and opening records, and pairing by QR code. Pure functions. `src/xwing.ts` loads the Rust core's wasm on first use: the bytes inlined in the bundle, or `../rust/dist/` when run from source. `src/crypto-device.ts` is the device's side, for the tests and the vector scripts only: nothing under `src/main.ts` imports it, and a test checks that the bundle carries none of it.
- `src/plaintext.ts`, `src/strict-json.ts`, `src/text.ts`: what a decrypted content, response, outcome or cancellation must hold, the strict JSON rules, and the rules for text (length in scalars, white space, line breaks). `src/validate.ts` builds the brief file's checks from the same rules. `src/changelog.ts`: the dates of the protocol's changelog entries this CLI implements, the one place they are written, which every brief declares as `protocol` and every request sends as `Briefing-Protocol-Version`, and how a brief's date is read.
- `src/send.ts`, `src/image.ts`: checking a brief and its images, sealing, uploading and storing, wherever the images come from. `src/post.ts`: `brief post`, reading the brief file and its image files. `src/wait.ts`: polling; `src/terminal-wait.ts`, the same with a wait a signal ends logged.
- `src/pair.ts`, `src/pair-code.ts`, `src/pair-name.ts`, `src/qr.ts`: pairing, by pasting a credential or by QR code, at a terminal. `src/pairing.ts`: the requests of pairing by QR code (leaving the one-time key, reading the seal, registering), with no terminal. `src/welcome.ts`: the welcome brief `pair` sends once it has saved the credential; `src/terminal-welcome.ts`: the wait for its answer at a terminal.
- `src/when.ts`: `brief when`, what an agent runs once per session before its first brief: whether Briefing Room can be used here, the delay, and how to wait in this harness.
- `src/harnesses/`: register harnesses in `index.ts`. Each adapter identifies its sessions, filters prompts and background tasks, and delivers the wake. The timer, cancellation and duplicate checks stay in `hook.ts`.
- `src/install.ts`, `src/hook.ts`, `src/delay.ts`, `src/state.ts`: the skill and Claude Code's hooks, for the user or a repository, the delay (`BRIEFING_DELAY`, then the config file's `delay`, then 3 minutes) and the wait for it, and the per-session records they share. Installed for the user, the hooks run in every session, so both first check that Briefing Room is set up and that the session's repository doesn't opt out. `src/repo.ts`: a directory's repository root, found without starting git, and the opt-out line `brief: off` in its `BRIEFING.md`.
- `src/update.ts`: the check of npm for a newer version, once an interval (a day by default), in a process of its own, and the notice `brief when` and `brief --version` give.
- `src/config.ts`: the credential, the API URL, the saved `delay` and `updateCheck`, and the config file; `src/server.ts`, the server's address as requests and messages use it. `src/log.ts`: where events go, which `src/main.ts` points at the local log, `src/log-file.ts`. `src/sleep.ts`: a timer as a promise. `src/child.ts`: the one way the CLI runs `git` and `ps`, without `BRIEFING_TOKEN` in their environment.

### In a browser

A web page can run this code in a browser as an agent-side client of its own: pairing by QR code, the welcome brief, the wait and the outcome. So `pairing.ts`, `send.ts`, `welcome.ts`, `wait.ts`, `api.ts` and `crypto.ts` touch no file, terminal or process, and two imports have a browser version, chosen by `package.json`'s `imports` under the `browser` condition: `#crypto` (node:crypto, or the few functions `crypto.ts` uses on `@noble/hashes` and `@noble/ciphers`, `src/runtime/browser-crypto.ts`) and `#wasm` (the core read from disk or the bundle, or compiled asynchronously, `src/runtime/browser-wasm.ts`). A page awaits `prepareBrowser()` (`src/runtime/browser.ts`) before it loads the rest: it gives the code a Buffer that knows base64url (`src/runtime/browser-buffer.ts`) and compiles the core. The CLI's bundle has none of these: esbuild builds it for Node. A page's requests name no CLI: only the built CLI has a version to send as its `User-Agent`, and the browser sends its own. `test/browser-bundle.test.ts` bundles those modules for a browser, so one that comes to import a file, a terminal or a process fails the tests.

### Tests

- `test/cli.test.ts` runs the built CLI as a subprocess against `test/stub-server.ts`, an in-memory stand-in for the API, uploads included, that can also misbehave on purpose (drop, stall, redirect, lie). `test/phone.ts` plays the phone: it adds environments, and opens and answers what the CLI posts. `test/swipe-right.png` is a copy of the welcome brief's demo image, which the stub serves as the real server does. Every run gets a temporary `HOME`, so tests never touch your real config, `~/.claude` or `~/.agents`, and every process a test starts gets an environment without the runner's `BRIEFING_` or Claude Code variables. `BRIEFING_ROOM_POLL_INTERVAL_MS` shortens `pair`'s 3-second poll for tests, and a wait's schedule in the same proportion; every run sets `BRIEFING_UPDATE_CHECK=0`, and the tests of the update check turn it on with `BRIEFING_ROOM_REGISTRY_URL` pointed at a local stand-in for npm; the hook tests set `BRIEFING_DELAY` to a second or a few.
- `pair`'s QR code is read back by an independent decoder (jsQR) from what a terminal of a given size would show (`test/pty-run.py`, `test/scan.ts`, `test/qr.test.ts`), and its hidden prompt is tested through a pseudo-terminal (`test/pty-pair.py`) where `python3` has the `pty` module, and skipped otherwise.
- `test/crypto.test.ts`, `test/crypto-swift.test.ts` and `test/plaintext.test.ts` test the encryption and the readers against the shared vectors in `../vectors`, which other implementations are tested against too: a change that makes them fail has changed a byte format. They also check that the committed vectors are what the scripts in `scripts/` write. `npm test` runs `test/crypto.test.ts` a second time under the `browser` condition (`npm run test:browser`, with `test/browser-env.ts` preloaded), so the vectors also run against the browser's crypto, and `test/browser-buffer.test.ts` holds the browser's Buffer to Node's. `test/plaintext.test.ts` also fails when a file under `src`, `test` or `scripts` holds a raw invisible or look-alike character, since a tool that normalises a file could change one unseen; write those as escapes.

The last test runs the whole loop against a real server of the protocol and is skipped unless you name one, by its origin. It adds an inbox and an environment there on each run, so point it only at a server meant for testing:

```sh
BRIEFING_TEST_API_URL=<the server's origin> npm test
```

### Vectors

The scripts in `scripts/` write the shared vectors:

```sh
npm run vectors            # vectors/crypto: keys.json, records.json, tampered.json (runs cargo in ../rust)
npm run vectors:pairing    # vectors/crypto/pairing.json
npm run vectors:linking    # vectors/crypto/linking.json
npm run cases:validation   # vectors/validation/cases.json
```

Read `vectors/crypto/README.md` before regenerating: `records.json` and `tampered.json` are sealed afresh on every run, so regenerate them only when a format changes.

### Running it by hand

Point `HOME` at a scratch directory unless you mean to pair this computer for real:

```sh
HOME=$(mktemp -d) node dist/brief.mjs --help
npm link        # puts `brief` on PATH, pointing at dist/brief.mjs
```

## License

Copyright 2026 Fresko Digital LLC. Apache-2.0; see [LICENSE](LICENSE). The bundled packages' licences are in `dist/THIRD_PARTY_NOTICES.md` in the published package.
