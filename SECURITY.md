# Security

## Reporting a vulnerability

Report vulnerabilities privately through GitHub: open this repository's **Security** tab and choose **Report a vulnerability**. Please don't open a public issue, discussion or pull request for one.

That covers the `brief` CLI, the Rust core it seals and opens records with, the skill, and the test vectors in this repository, and anything in the protocol itself: key derivation, the credential, sealing and opening records, and pairing. A problem you find in the Briefing Room app or its hosted service can be reported the same way.

It helps to include:

- what an attacker could do, and what they need first (a stolen credential, control of the server, a position on the network);
- the steps to reproduce it, with the CLI's version (`brief --version`) and your Node.js version;
- any proof of concept.

Never include a real credential (`bpk1_...`), token (`bpa_...`, `bpp_...`) or the contents of a real brief in a report. Reproduce with a fresh environment made for the purpose.

## Supported versions

Fixes go into the latest release of `@briefingprotocol/brief`. Older versions are not patched.
