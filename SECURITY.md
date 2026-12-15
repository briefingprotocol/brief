# Security

## Reporting a vulnerability

Report vulnerabilities privately through GitHub: open this repository's **Security** tab and choose **Report a vulnerability**. Please don't open a public issue, discussion or pull request for one.

That covers the `brief` CLI, the Rust core it encrypts and decrypts records with, the skill, and the test vectors in this repository, and anything in the protocol itself: key derivation, the credential, encrypting and decrypting records, and pairing. A problem you find in the Briefing Room app or its hosted service can be reported the same way.

It helps to include:

- what an attacker could do, and what they need first (a stolen credential, control of the server, a position on the network);
- the steps to reproduce it, with the CLI's version (`brief --version`) and your Node.js version;
- any proof of concept.

Never include a real credential (`bpk1_...`), token (`bpa_...`, `bpp_...`) or the contents of a real brief in a report. Reproduce with a fresh environment made for the purpose.

## What counts as a vulnerability

The protocol's [trust model](spec/README.md#trust-model) says what it defends. In short: a relay must never be able to read a brief, an answer, an outcome, a cancellation or an image, but for the two limits named at the end of this section, and nobody, the relay included, may forge one; beyond that, the relay is trusted to store and deliver honestly.

**A vulnerability**, and worth a private report:

- a way for the relay, the network or anyone without the right keys to read any of those records, or to learn a key, a credential or a secret, or, for anyone but the relay, a token;
- a way around a check the spec requires against a dishonest relay, such as the check codes of linking a device and the order in which a client shows their numbers;
- a way for anyone without the right keys to make a client accept a record, an answer, a name or an image as genuine when it isn't, or to move a genuine record to another brief, environment or type;
- a way for a reply from the server, or anything on the way to it, to make the CLI send a request anywhere but its configured server, send a secret anywhere, run something, write outside its own files, or print text the server chose (a message, an address, an instruction) as its own words;
- a parsing, size or resource bug that a reply or a record can trigger (a crash, unbounded memory, a hang that no time limit ends);
- a mistake in the spec or the test vectors that would lead an implementation to any of the above.

**Not a vulnerability** under this model, though a bug report is welcome where a client handles it badly:

- a relay that withholds, delays, reorders or replays records, rolls a client back, shows two clients different genuine records, reports a status no record backs, keeps both an answer and a cancellation for one brief, or words a notification as it likes, where the phone's system shows it without the app checking it;
- metadata the relay reports wrongly: timestamps, counts, lists, devices, which environment a token belongs to;
- anything that needs a stolen credential, a device's root or control of the computer the CLI runs on, beyond what the spec already says such a holder can do;
- a hostile checkout given to `brief install --repo`, such as one with committed links that lead outside it: the command trusts the repository it runs in, as running any of that repository's code does;
- the limits the spec states: pairing a computer with no check code yet (one is planned), where a dishonest relay helped by someone who saw the code can put the computer in that person's inbox; linking a device after the person revealed the scanning device's number before the new device showed its own, where the same pair can give the new device another inbox's root; and a record being written by any holder of its keys, such as an answer by the environment that posted the brief.

## Supported versions

Fixes go into the latest release of `@briefingprotocol/brief`. Older versions are not patched.
