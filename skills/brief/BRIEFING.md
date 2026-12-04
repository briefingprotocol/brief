## What a brief is for

1. **A UI change to approve.** Attach before and after screenshots for each changed screen or state, captioned by what they show (`"Before"`, `"After"`, `"After · dark mode"`, `"Empty state"`). State what changed and what it affects. Options: approve; approve with changes (user specifies in the note); show me another round first; don't ship.
2. **Review findings to triage.** Most severe first. A finding with its own fix and alternatives gets a point of its own. Findings that are only "fix it or not" (which low findings to fix in this PR) go together in a `"select": "many"` point; past five, split them by kind into more such points, and never merge two into one option. The title states the finding as a fact (`"Tabs sit under the grid at narrow widths"`, not `"Tabs issue"`). `tag` gives severity and confidence (`"High · confirmed"`, `"Low · plausible"`); use `tagColor` `red` or `orange` only for severe ones. `body` gives the consequence and file. Options: fix as proposed (recommended, with steps in `details`), an alternative fix if one exists, leave it for the follow-up list.
3. **A question or block only the user can resolve:**
   - **Decision:** choices differing in cost, risk, or behaviour; scope or product calls; risky or irreversible steps not already asked for (migration, delete, deploy, spending money, changing a public interface); questions only the user can answer.
   - **Action only the user can take:** login approval, one-time code, access grant, unreachable secret, password-gated command. Title is the instruction (`"Approve the sign-in request for the build dashboard"`); `body` says why and exactly what to do, with the link or command; options report back what they did and what you'll do next (`"Done"`, `"Can't right now"`), none recommended unless there is a real choice.

Not for what your own work can settle, progress reports (`"I can't continue until you do X"` is kind 3, not a progress report), or incidental visual side effects of other work (mention those in your summary).

**One brief per moment.** Finish independent work first, then put every open point into one brief, most important first.

## When to send it

When your turn is about to end waiting on the user for one of the above:

1. Say it in the session as usual.
2. Wait the way `brief when` said this session: end your turn where the Briefing Room hook wakes you, or, as your last action, start `brief delay` in the background (in Claude Code, Bash with `run_in_background: true`). It waits for the delay `brief when` gave and sends nothing; if it returns at once, do what it says. With a delay of 0, skip the wait and post at once.
3. If the user replies first, stop or ignore the timer; nothing is sent.
4. If the delay passes with no reply, write and post the brief, noting you asked in the session.

**Post at once** when the user asks for it on their phone, when there is no session (a scheduled or background run), or when a wait on them already ran out (woken with no reply, or a background wait timed out).

Where background commands don't outlive your turn, post at once without `--wait`.
