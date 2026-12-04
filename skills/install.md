# Set up Briefing Room

Briefing Room lets coding agents send the user a brief on their phone (screenshots to approve, a decision only they can make) and wait for the answer.

This setup is for the agents that work here later, often unattended and on other harnesses than yours. Nothing tells them Briefing Room exists unless their skills or instructions do, so it goes into files they always load, not your memory or a one-off note.

## 1. The CLI, set up for this user

Install the CLI, or update it, then set it up for this user:

```
npm install -g @briefingprotocol/brief
brief install --user
```

`brief install --user` sets up every agent of this user on this computer, in any directory: the skill for Claude Code and Codex under the home directory, and Claude Code's hooks in the user's settings. Running both again updates them. If `brief` says the credential is incomplete or damaged, copy it again from the app.

It needs Node 22 or later. If it can't work here, stop and tell the user why.

## 2. Teach every harness used here

Cover each harness that works in this repository, not only yours. The files already here show which (`.claude/`, `.agents/`, `AGENTS.md`, `GEMINI.md`, rules files); ask the user if it's unclear.

- Harnesses that load skills (Claude Code, Codex): step 1 covered them on this computer. Only if the user wants the setup committed for everyone who works in the repository, run `brief install --repo` here: it writes the skill under `.claude/` and `.agents/` and Claude Code's hooks to `.claude/settings.json`. For another harness that loads skills, `npx skills add briefingprotocol/brief` installs the same skill.
- Each harness without skills: fetch https://raw.githubusercontent.com/briefingprotocol/brief/main/skills/prompt.md and add it, word for word, as a section of the instructions file that harness always loads. If a section headed "Asking the user: Briefing Room" is already there, replace it. Leave out files only skills harnesses read; a shared file like `AGENTS.md` is fine.

## 3. Connect it

Briefing Room is set up when `BRIEFING_TOKEN` is set or `brief list` works. If neither, tell the user the two ways; they do either themselves:

- This computer: they run `brief pair` in a terminal and scan the code it shows with the Briefing Room app. If they'd rather not scan it, they tap "Prefer to paste instead?" in the app and paste the credential it makes into that same terminal; what they paste stays hidden.
- A cloud environment: they add one in the app under Settings, Environments, set `BRIEFING_TOKEN` to the credential it shows, as a secret there, and add the line the app shows to its setup script (it installs the CLI and runs `brief install --user`, every session). The credential is 1,797 characters on one line; a value cut short or wrapped is refused.

Never ask for the credential in the conversation, and never print it or a `BRIEFING_TOKEN` value.

## 4. Finish

Tell the user which files you wrote or changed. Those in the repository need committing; don't commit unless they ask.
