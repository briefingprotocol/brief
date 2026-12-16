---
name: brief
description: Send the user a brief on their phone and wait for answers. Only where Briefing Room is set up (BRIEFING_TOKEN is set, or this computer is paired). For when you need the user's input to proceed: approving a UI change, triaging review findings, or a question or action only they can resolve. Not for incidental visual side effects, what your own work can settle, or progress reports.
---

# Briefing Room

`brief` sends a **brief** (title, short body, and one **point** with options per open item) to the user's phone and returns their answers as text.

- **Only where set up:** run `brief when` once per session, before your first brief, and follow what it says. If `brief` is missing or `brief when` says Briefing Room is not set up or can't be used, ignore this skill for the session and don't install, pair, or mention Briefing Room unless asked. Never ask the user for the credential or print it.
- **Never as a subagent:** don't run `brief`. If you need the user's decision, report back to the agent that started you with the question and a proposed brief as JSON.

What to ask the user about, and when, is in the `BRIEFING.md` in this skill's directory. If the repository has a `BRIEFING.md` at its root, it overrides that file: its rules win wherever they differ, and the skill's `BRIEFING.md` covers the rest. If it has a line `brief: off`, don't send briefs in this repository.

If the user asked questions in the brief response, reply in the session as usual, but in addition, send a new brief with the answers and any follow-up points immediately.
If the user answers in the session after a brief is posted, run `brief cancel <id> "Answered in the session"` and stop waiting.

## Write the brief

Each point must stand on its own (the user reads it away from your work, possibly hours later).

- Brief `title` (topic) and `body` (current state and what you'll do once answered, 2-3 sentences; link the PR, issue, or doc).
- Point `title`: the decision, the finding as a fact, or the action as an instruction.
- `tag`: short kind or severity label (`"UI change"`, `"High · confirmed"`, `"Question"`, `"Migration"`, `"Action"`).
- `tagColor` (optional): `gray`, `red`, `orange`, `yellow`, `green`, `blue`. Use sparingly: `red` blocks or is dangerous, `orange` needs attention, `green` is a safe or routine approval, `blue` is a question; omit otherwise. The tag's words must still say it.
- `body`: facts that make it matter, with numbers; name files, commands, and services; quote code or logs only when the decision turns on them; state what you verified vs inferred.
- `options`: what you will do (`label`) and a one-line consequence (`description`).
  - At most one `"recommended": true` (on a `"many"` point, every one you would pick) when you have a view, with execution steps, files, and size in `details`.
  - Offer deferral (`"Leave it for the follow-up list"`) when it is a real choice.
  - Set `"requiresNote": true` on an option that only means something with the user's words (`"Approve with changes"`, or a description asking for a note); they can't choose it without one.
  - Set `"select": "many"` on a point asking "which of these" over like items with no alternatives of their own (which pages get the empty state, which low findings to fix in this PR); the user ticks any number. Needs options; at most five, so split a longer list by kind into more points rather than merging items. Findings with their own fix and alternatives stay one point each.
  - Labels on a point differ; titles and labels are one line.
  - Never add `"Other"` or `"Something else"` (the app adds that).
  - No options makes the point a free-text question.
- `images`: `{ "path", "caption" }` for screenshots, diagrams, charts, or terminal output. Short caption of what it shows; name a device or width only when several differ. Paths are absolute or relative to the JSON file.
- **Markdown** in `body` and `details`: paragraphs, bold, italic, inline code, links, lists, fenced code only (images go in `images`).
- **Limits:** `title` 120 chars; `body` 2,000; 1-10 `points`; point `title` 160, `tag` 40, `body` 6,000; 0-10 `options`; option `label` 80, `description` 300, `details` 4,000; 10 `images` per point (PNG, JPEG, WebP or GIF, up to 10 MB), `caption` 80.

### Examples

UI-change brief:

```json
{
  "title": "Settings screen: new layout ready for review",
  "body": "The redesign is built behind a flag. Once you approve I'll turn it on in the next release.",
  "points": [
    {
      "title": "Settings are grouped into four sections, with search on top",
      "tag": "UI change",
      "body": "The same 23 settings, now under Account, Notifications, Privacy and Advanced. Search matches names and descriptions.",
      "images": [
        { "path": "shots/settings-before.png", "caption": "Before" },
        { "path": "shots/settings-after.png", "caption": "After" },
        { "path": "shots/settings-after-dark.png", "caption": "After · dark mode" },
        { "path": "shots/settings-search-empty.png", "caption": "Search with no results" }
      ],
      "options": [
        { "label": "Approve", "description": "Ships in the next release.", "recommended": true },
        { "label": "Approve with changes", "description": "I'll make the changes in your note and ship without asking again.", "requiresNote": true },
        { "label": "Show me another round first", "description": "I'll send new screenshots in a new brief." },
        { "label": "Don't ship this", "description": "I'll remove the new layout and the flag." }
      ]
    }
  ]
}
```

Review-findings brief with an action point:

```json
{
  "title": "Rate limiter PR #212: two findings and deploy access",
  "body": "[PR #212](https://github.com/example/api/pull/212) is ready apart from these. Once you answer I'll apply the fixes and merge when CI is green.",
  "points": [
    {
      "title": "A customer gets double the limit when requests hit two servers",
      "tag": "High · confirmed",
      "tagColor": "red",
      "body": "Each server counts in memory (`src/limits/counter.ts:41`), giving 200 req/min instead of 100 across 2 servers. Reproduced on staging.",
      "options": [
        {
          "label": "Count in the shared cache",
          "description": "One limit across servers; adds ~1 ms per request.",
          "recommended": true,
          "details": "1. Move the counter to the existing cache client.\n2. Add a two-server test.\n\n2 files, ~60 lines."
        },
        { "label": "Divide the limit by the server count", "description": "No new calls, but drifts when servers scale." },
        { "label": "Leave it for the follow-up list" }
      ]
    },
    {
      "title": "Error responses omit the remaining-requests header",
      "tag": "Low · plausible",
      "body": "`X-RateLimit-Remaining` is only set on successful responses. Inferred from code; not checked on every error path.",
      "options": [
        { "label": "Fix now", "description": "Set the header in the shared error handler.", "recommended": true },
        { "label": "Leave it for the follow-up list" }
      ]
    },
    {
      "title": "Approve the staging deploy access request from ci-bot",
      "tag": "Action",
      "body": "Verifying the two-server fix on staging needs ci-bot access. Approve at https://deploy.example.com/requests/4821.",
      "options": [
        { "label": "Done", "description": "I'll run the staging check." },
        { "label": "Can't right now", "description": "I'll rely on unit tests and skip staging." }
      ]
    }
  ]
}
```

## Send and wait

Write the JSON and any images to a scratch directory outside the repo, then run:

```
brief post /path/to/brief.json --wait
```

Pass `--agent "<your name>"`. `repo` and `branch` come from git.

`post --wait` prints the brief id (`br_...`) and blocks until answered, maybe for hours. Run it in the background while finishing independent work; with nothing else left, wait for it rather than ending your turn. If you can't stay running, post without `--wait`, give the brief id in your final output, and on your next run read the answer with `brief wait <id>`. Never poll in your own loop or post again.

- **Harness kills long commands:** post without `--wait`, then repeat `brief wait <id> --timeout <seconds>` under the harness limit (e.g. `420` for ten minutes: an answer found at the end can take a few minutes more to fetch on a slow connection). Exit code `2` = still waiting; `3` = cancelled.
- **Interrupted wait:** resume with `brief wait <id>`; `brief list` shows recent ids.
- **`"Still waiting for br_...; retrying"`:** still waiting; leave it running.
- **An error naming a field (`` `points[0].title` must not be empty.``):** fix that field and post again.
- **`"Can't reach the Briefing Room server"`:** carry on without it, quoting the error.

## Act on the answers

```
Brief br_8f3k2m9xq4tz5w7n1c6v answered.

1. A customer gets double the limit when requests hit two servers
   Decision: [o1] Count in the shared cache (your recommendation)
   Note: Also log when a customer hits the limit.
2. Error responses omit the remaining-requests header
   Decision: none of your options
   Note: Leave it, but file an issue.

Overall note: Merge once CI is green.

To tell them what you did (optional): brief done br_8f3k2m9xq4tz5w7n1c6v "<what you did>"
```

- Carry out each decision per its `details`; if a `Note` disagrees, the note wins.
- `[o2]` is the option's place on the point as posted: `o1` the first.
- `Decision: none of your options` means the note is the instruction.
- `Decision: left to your overall note` means the user answered that point in the `Overall note`: it is the instruction for that point. If it doesn't settle the point, reply and send a new brief.
- If every point says so, the user answered none of them: nothing is approved, your recommendations included. Follow the `Overall note`, and send a new brief for anything it leaves open.
- On a `"many"` point, `Decision:` lists every chosen option, one a line, each marked `(your recommendation)` where it was. Do those, and only those.
- `Overall note` can add work or conditions. Do it.
- Don't ask again about anything decided. If a note is ambiguous, take the closest reading and state it in the outcome.

## Close the loop

Reading the answer closes the brief. Optionally record a 1-2 sentence outcome for History (what you changed, found, skipped, or did differently):

```
brief done br_8f3k2m9xq4tz5w7n1c6v "Moved the counter to the shared cache with limit logging, filed #231 for the header, merged #212."
```

A later question is a new brief.

Other commands: `brief show <id>`, `brief list`, `brief cancel <id> [reason]`, `brief <command> --help`.
