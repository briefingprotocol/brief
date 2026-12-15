pub fn for_command(command: &str) -> &'static str {
    match command {
        "post" => {
            r#####"Usage: brief post <file | -> [--wait] [--json] [--agent <name>]

Sends a brief to the user's phone and prints its id (br_...).

  <file | ->        Path to the brief JSON, or - to read it from stdin.
  --wait            Then block until the user answers and print the answers,
                    as "brief wait" does. No timeout. Run it in the background
                    if your harness allows, and keep working on anything that
                    does not depend on the answers.
  --json            Print the brief object instead of the id (with --wait, the
                    answered brief).
  --agent <name>    Who is asking, shown on the card. Defaults to the file's
                    "agent", then $BRIEFING_AGENT, then "Claude Code" when
                    $CLAUDECODE is set.

The brief:
  {
    "title": "Wall page: review findings",        1-120 chars
    "body": "Markdown. Why you are asking and what you will do once answered.",
    "repo": "gallery-web",                         optional, filled from git
    "branch": "claude/wall-library",               optional, filled from git
    "points": [                                    1-10, most important first
      {
        "title": "What is being decided",          1-160 chars
        "tag": "Migration",                        optional, up to 40 chars
        "tagColor": "orange",                      optional: gray (default), red, orange,
                                                   yellow, green or blue
        "body": "Markdown context: the fact that makes it matter, files, numbers.",
        "images": [                                optional, up to 10
          { "path": "shots/after-phone.png", "caption": "After · phone" }
        ],
        "select": "one",                           optional: "many" lets the user choose any
                                                   number of the options, for "which of
                                                   these" over a list of like items; then
                                                   several may be recommended
        "options": [                               0-10; none makes it a free-text question
          {
            "label": "What you will do",           1-80 chars
            "description": "One-line consequence.", up to 300
            "recommended": true,                   at most one per point, unless "many"
            "requiresNote": false,                 optional: true when the option only means
                                                   something with words ("Approve with
                                                   changes"); the user can't choose it
                                                   without writing a note
            "details": "Markdown: how you will carry it out."
          }
        ]
      }
    ]
  }

The CLI checks the brief against these rules before it sends anything, encrypts
it and its images, and prints the id it made for it.

Image paths are relative to the JSON file (the working directory for stdin):
PNG, JPEG, WebP or GIF, up to 10 MB and 50,000,000 pixels, judged from the file
itself whatever its name says. The CLI encrypts and uploads them. Each inbox can
upload images up to an allowance its server sets. Markdown supports
paragraphs, bold, italic, inline code, links, lists and fenced code blocks only.
Do not add a "Something else" option: the app adds one."#####
        }
        "wait" => {
            r#####"Usage: brief wait <id> [--json] [--timeout <seconds>]

Blocks until the user answers brief <id>, then prints each decision and note
and exits 0. There is no default timeout. It polls every 5 seconds at first and
less often the longer the brief has waited, once a minute after half an hour,
so an answer can take up to a minute to arrive.

  --json                Print the answered brief object instead of text.
  --timeout <seconds>   Give up after this long and exit 2 (still waiting).
                        Run "brief wait <id>" again to resume.

Output:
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

A note changes or conditions the decision it sits under, and the overall note may
add work. Follow them. "none of your options" means the note is the instruction;
"left to your overall note" means the overall note is the instruction for that point.
On a "many" point the Decision lists every option the user chose, one a line,
and only those.

Control characters in what the user or the brief wrote are printed as escapes
such as \u001b; tab and line feed are kept, and --json gives every string back.

If the brief is cancelled (brief cancel, from this or another process), the
wait prints that and exits 3. If it was posted by a newer brief CLI than this
one, which this one is too old to read, wait says so before it starts waiting
and exits 1 without fetching the answer: stop and tell the user."#####
        }
        "cancel" => {
            r#####"Usage: brief cancel <id> [reason]

Withdraws brief <id> before it is answered, for instance because the user
answered the same question in the session. It leaves their Waiting list and shows
in History as cancelled, with the reason (up to 300 chars) when given. A running
wait on it exits 3. Fails if the user has already answered; cancelling twice
is fine.

  brief cancel br_8f3k2m9xq4tz5w7n1c6v "Answered in the session""#####
        }
        "show" => {
            r#####"Usage: brief show <id> [--json]

Prints brief <id>: its points while it is waiting, the decisions once it is
answered (same text as "brief wait"), or that it was cancelled. Does not block.
A brief this CLI is too old to read is said so, with exit 1, and nothing of it
is shown.

  --json   Print the brief object."#####
        }
        "list" => {
            r#####"Usage: brief list [--json]

Lists the 20 newest briefs this environment posted, newest first: id, status
(waiting, answered, done once an agent has read the answer, or cancelled; unknown
for one a newer Briefing Room added), age, repo and title. Briefs from the
user's other environments are not listed.

  --json   Print the brief objects as a JSON array."#####
        }
        "done" => {
            r#####"Usage: brief done <id> <outcome text>

Adds a note to brief <id> that the user sees in History: what you did about
the answers. Optional: the brief is already done once "brief wait" (or show)
has printed the answer. Use it when there is something worth reading, in one or
two plain sentences: what you changed or found, what you skipped or did
differently. Running it again replaces the note. Fails while the brief is
waiting, after it was cancelled, or when this CLI is too old to read the brief.

  brief done br_8f3k2m9xq4tz5w7n1c6v "Merged #325, then #328. The repair script fixed 3 rows.""#####
        }
        "pair" => {
            r#####"Usage: brief pair [--name <name>] [--print-link]
       brief pair --token

Run brief pair in a terminal and scan its code with the Briefing Room app.
To paste instead, tap "Prefer to paste instead?", name this computer, then
tap "Make a credential". Paste it into the terminal where brief pair is
waiting, then press Enter. What you paste won't show.

A human runs this in their own terminal. Agents must never run it or ask for
the credential in a conversation.

It also adds the skill and Claude Code's hooks for your user, as
brief install --user does, wherever you run it, and writes nothing in the
repository you are in.

  --name <name>  Name to propose (default: last paired name or hostname)
  --print-link   Also print the pairing link as text (never share it)
  --token        Read a credential from a pipe (on a Mac: pbpaste | brief pair --token)
                 or a paste prompt. Never give it as an argument."#####
        }
        "install" => {
            r#####"Usage: brief install [--user | --repo] [--no-hooks | --remove-hooks]

Sets up Briefing Room for every agent your user runs on this computer, in any
directory: the skill, SKILL.md and BRIEFING.md, for Claude Code
(~/.claude/skills/brief/) and Codex (~/.agents/skills/brief/), and Claude
Code's Briefing Room hooks in ~/.claude/settings.json (with CLAUDE_CONFIG_DIR
set, its skills/brief/ and settings.json instead), merged into what is there:
a Stop hook that waits for the delay after a turn that ends waiting on the user
and wakes the agent if nobody replied, and a UserPromptSubmit hook that cancels
that wait when the user writes. The hooks do nothing where Briefing Room is not
set up, or in a repository that opts out. An earlier Briefing Room hook is
replaced in place. brief pair does the same, and running it again changes
nothing that is up to date. In a cloud environment, run brief install --user
in the setup script after installing brief, with BRIEFING_TOKEN set to the
credential the Briefing Room app shows under Settings, Environments, "Add a
cloud environment".

It writes nothing in the git repository you are in. If the repository has a
copy of the skill that differs from this CLI's, it says so in one line and
leaves it: the repository's files are its team's, and brief install --repo
updates them. When ~/.config/briefingroom/config.json has no "delay", it sets
one, 5 minutes when you run it at a terminal and 3 otherwise (an agent or a
script), and says so; one already there is kept. With BRIEFING_TOKEN set it
leaves the file alone.
Running it again updates everything. If the settings file is not valid JSON,
the skill is still written, the hooks are skipped with a note, and it exits 1.
It refuses a CLAUDE_CONFIG_DIR that is not an absolute path.

A BRIEFING.md at a repository's root is yours: the skill follows it where it
differs from the skill's own, and install never touches it. A line in it that
says only "brief: off", outside a code block, turns Briefing Room off in that
repository.

  --user          For your user, as above: what brief install does without a
                  flag, named.
  --repo          Into the git repository you are in instead, at its root:
                  .claude/skills/brief/, .agents/skills/brief/ and
                  .claude/settings.json, for a team to commit, so every
                  session that starts from the repository has them. Leaves
                  your user's skill and hooks alone, and says so in one line
                  if your user's copy of the skill differs. Fails outside a
                  git repository, and in one whose root is your home
                  directory.
  --no-hooks      Write the skill files, and the delay, but no hooks.
  --remove-hooks  Remove the Briefing Room hooks and nothing else; no skill
                  files or delay are written."#####
        }
        "when" => {
            r#####"Usage: brief when

Run it once per session, before your first brief (again after your context is
compacted is fine). It makes one request of the server, sends it nothing, and
prints:

  - whether Briefing Room can be used here: it is set up (BRIEFING_TOKEN is set,
    or this computer is paired) and the server answered;
  - the delay: how long the user has to reply in the session before you send a
    brief (BRIEFING_DELAY, then "delay" in the config file, then 3 minutes);
  - how to wait in this harness: in a Claude Code session where the Briefing
    Room hooks run, end your turn and the Stop hook wakes you; anywhere else,
    start "brief delay" in the background; with a delay of 0, post at once.

Do what it says. Exits 0 when Briefing Room can be used, and 1 when it isn't set
up here, the repository opts out (a line "brief: off" in the BRIEFING.md at its
root), or the server can't be reached or refuses this environment: then carry
on without it for the session. A delay it doesn't take is the default of 3
minutes, and it adds a line asking you to tell the user. So does a copy of the
skill, for the user or in this repository (not with BRIEFING_TOKEN set, where
the repository's are its committed files), that differs from this CLI's, and a
newer version of brief, which a check of crates.io in the background looks for,
and which it reports at most once a day, or once an interval that
BRIEFING_UPDATE_CHECK or the config file's "updateCheck" sets (whole seconds,
or a number with s, m, h or d, from 1 hour up to 365 days; one it doesn't take
is a day, and it adds a line asking you to tell the user; never with
BRIEFING_TOKEN set): don't update it yourself, but tell the user, who can
update it with cargo install --locked briefingprotocol-cli, or however they
installed it."#####
        }
        "hook" => {
            r#####"Usage: brief hook stop [--limit <seconds>]
       brief hook prompt

Claude Code's hooks, added by "brief install". Each reads the hook input on
stdin, never sends anything, makes no network calls, and on any error exits 0
silently. State lives in $XDG_STATE_HOME/briefingroom/sessions (default
~/.local/state/briefingroom/sessions), one record per session. Both exit at
once where Briefing Room is not set up (no BRIEFING_TOKEN and no saved
credential) or the session's repository opts out (a line "brief: off" in the
BRIEFING.md at its root). With the hooks installed both for your user and in
the repository, the second Stop hook to run for the same stop does nothing.

  hook stop     The Stop hook (asyncRewake). When Briefing Room is set up, the
                hook is not already continuing a stop, no "brief post" or
                "brief wait" is running, and the turn ends on a question (a "?"
                in the last 300 characters, ignoring code, URLs and quoted
                text) or "brief delay" marked it as waiting, it waits for the
                delay (as brief when says it; never with 0), but never past
                20 seconds short of --limit, the time limit Claude Code gives
                the hook (210 without it, as earlier installs set), then
                exits 2 with a message telling the agent to send a brief if it
                is still waiting on the user. A prompt cancels
                it; a newer stop takes it over, keeping its deadline; a stop
                that finds a brief running ends it. It stays quiet if the
                session sent a brief meanwhile. At most one wake per user
                message.
  hook prompt   The UserPromptSubmit hook. The user wrote: cancels any wait for
                the session, including an agent-started brief delay. Task
                notifications and agent messages aren't the user. Prints
                nothing."#####
        }
        "delay" => {
            r#####"Usage: brief delay [seconds]

The timer for a turn that ends waiting on the user. Start it in the background as
your last action, after saying what you need in the session. It waits for the
delay (as brief when says it) or the seconds given, sends nothing
and makes no requests, then prints:

  3 minutes have passed. If the user has not replied since you started this, send
  what you are waiting on as a brief now, following the brief skill (or your
  Briefing Room instructions), and post it with brief post <file> --wait. If they
  have replied, do nothing.

If the user replies first, stop it (it exits 4, silently) or ignore it. Exits 1 at
once when Briefing Room is not set up here. A delay it doesn't take is the
default of 3 minutes, and it adds a line asking you to tell the user. In a Claude Code session where the Briefing Room hooks run, it returns
at once instead (unless the delay is 0): the Stop hook does the waiting."#####
        }
        _ => {
            r#####"brief: ask the user a decision on their device and get the answer back.

Run "brief when" once per session, before your first brief: it says whether
Briefing Room can be used here, how long the user has to reply in the session,
and how to wait for them in this harness. If they don't reply in that time,
write a brief (a JSON file with a title, a body and one point per decision,
each with options), post it and wait. The user decides every point in the Briefing Room app and
sends; you get their decisions and notes back as text.

Commands:
  brief when                  Whether Briefing Room can be used here, the delay,
                              and how to wait. Run it once per session.
  brief delay [seconds]       Wait for the delay (or the seconds given), sending
                              nothing, then say what to do. Start it as your turn ends.
  brief post <file | -> [--wait] [--json] [--agent <name>]
                              Send a brief. Prints its id, or with --wait, the answers.
  brief wait <id> [--json] [--timeout <seconds>]
                              Block until a brief is answered, then print the answers.
  brief show <id> [--json]    Print a brief's status, or its answers once it has them.
  brief list [--json]         List this environment's recent briefs, newest first.
  brief done <id> <outcome text>
                              Optionally tell the user what you did about the answers.
  brief cancel <id> [reason]
                              Withdraw a brief that is no longer needed.
  brief pair [--name <name>] [--print-link]
                              The user runs this in a terminal, then scans the
                              code or pastes the app's credential there.
  brief pair --token
                              Read a credential from a pipe or a paste prompt.
  brief install [--user | --repo] [--no-hooks | --remove-hooks]
                              Add the skill for Claude Code and Codex, and Claude
                              Code's hooks, for your user (or, with --repo, to
                              this repository).
  brief hook stop|prompt      Claude Code's hooks, added by brief install.

Typical use:
  brief when                       # once per session; do what it says
  brief delay                      # in the background, as your turn ends waiting on the user
  # ...it finished and they have not replied: write brief.json, then
  brief post brief.json --wait     # blocks until answered; run it in the background
  # ...act on every decision and note; optionally report back:
  brief done br_8f3k2m9xq4tz5w7n1c6v "Merged #325, then #328 on a quiet deploy."

Run "brief <command> --help" for details. "brief post --help" has the brief format.
"brief --version" prints this CLI's version and the commit it was built from, such as "0.1.0 (1f3c9a2)",
and says on stderr when a newer version is out.

Exit codes: 0 success, 1 error (the message says why; for brief when, Briefing
Room can't be used here), 2 still waiting after --timeout, 3 the brief was
cancelled while waiting, 4 brief delay was stopped before it finished.
Configuration: the environment's credential (bpk1_...), which the Briefing Room
app shows when the user adds an environment, in
~/.config/briefingroom/config.json, written by "brief pair". Briefs are
encrypted with it before they leave this computer. Never ask the user for the
credential in the conversation or print it. Never give it, any part of it,
or the app's own credential as an argument to any command. The same file's
"delay" (as BRIEFING_DELAY takes it) is how long the user has to reply in the
session before a brief goes; "brief install" sets it when it has none: 5m when
a person runs it at a terminal, 3m otherwise. Edit it to change the delay.
"updateCheck" (as BRIEFING_UPDATE_CHECK takes it) is how often brief checks for
a newer version of itself and says so; nothing sets it.
Log: ~/.local/state/briefingroom/brief.log ($XDG_STATE_HOME/briefingroom when set):
what the hooks decided and what each command did, to find out why a brief did
not reach their device. It never holds the credential or what the agent or
user wrote.

Environment variables:
  BRIEFING_TOKEN      How a cloud environment is configured: the credential
                      alone. With it set no config file is read.
  BRIEFING_API_URL    The server's address, for development; default
                      https://briefingroom.dev. Empty counts as unset.
  BRIEFING_AGENT      Who is asking, shown on each brief.
  BRIEFING_DELAY      How long the user has to reply in the session before a
                      brief goes: whole seconds (90), 90s or 5m, up to 60
                      minutes; 0 sends briefs at once. Over the config
                      file's "delay"; without either, 3 minutes.
  BRIEFING_UPDATE_CHECK
                      How often to check for a newer version of brief, which
                      brief when then reports at most as often and brief
                      --version every time: whole seconds (3600), or a
                      number with s, m, h or d (90m, 12h, 7d), from 1 hour
                      up to 365 days; off or 0 turns both off. Over the
                      config file's "updateCheck"; without either, 1d."#####
        }
    }
}
