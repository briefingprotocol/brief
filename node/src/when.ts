import type { Api } from "./api.ts";
import { setUpLocally } from "./config.ts";
import { configuredDelay, inWords } from "./delay.ts";
import { longestSleep } from "./harnesses/index.ts";
import { claudeSession, claudeCodeHooks } from "./harnesses/claude-code.ts";
import { ApiError, CliError } from "./errors.ts";
import { staleSkillCopies } from "./install.ts";
import { log, type LogFields } from "./log.ts";
import { OPT_OUT_LINE, optedOut } from "./repo.ts";
import { agentSession, readSession } from "./state.ts";
import { UPDATE_COMMAND, startUpdateCheck, updateInterval, updateToAnnounce } from "./update.ts";
import { ownVersion } from "./version.ts";

// How long the one request may take: an agent runs this before its first brief and must not stall.
const REACH_MS = 10_000;

const CARRY_ON = "Carry on without it, asking in the session as usual.";

// brief when: what an agent runs once per session, before its first brief, to learn whether it can
// use Briefing Room here, the delay, and how to wait in this harness. It never posts, and writes
// nothing to the session record. Returns the exit code: 0 when it can be used, 1 when not.
//
// The hooks count as running when one has run in this session (hooksActive). The UserPromptSubmit
// hook runs on the user's first prompt, before the agent can run anything, so a session with the
// hooks has the mark by then. Settings files are not read: Claude Code loads hooks when a session
// starts, so hooks installed since would be named but never run, and nothing would wake the agent.
// The miss the other way is harmless: brief delay hands the wait to the hooks once they have run.
export async function when(connect: () => Api): Promise<number> {
  const unusable = (state: string, sentence: string, fields: LogFields = {}) => {
    log(`when ${state}`, fields);
    console.log(`${sentence}\n${CARRY_ON}`);
    return 1;
  };
  if (!setUpLocally()) {
    return unusable(
      "not-set-up",
      "Briefing Room is not set up here. BRIEFING_TOKEN is not set and this computer is not paired, so it can't be used in this session.",
    );
  }
  if (optedOut(process.cwd())) {
    return unusable(
      "opted-out",
      `This repository opts out of Briefing Room: its BRIEFING.md has the line "${OPT_OUT_LINE}". Don't send briefs here.`,
    );
  }
  const { seconds, problem, invalid } = configuredDelay();
  try {
    const api = connect();
    api.deadline = Date.now() + REACH_MS;
    await api.reach();
  } catch (err) {
    if (err instanceof ApiError) {
      // Only the CLI's own sentence, by status and the spec's code: never the server's text. One
      // that can pass is said without its "try again", since the agent is told to carry on instead.
      const fields = { status: err.status || "unreachable", code: err.code };
      if (err.retryable) return unusable("unreachable", `Briefing Room can't be used in this session: ${err.whileRetrying}`, fields);
      return unusable("refused", `Briefing Room can't be used in this session: ${err.message}`, fields);
    }
    // The config file, the credential or the API URL can't be used: each says why and what to do.
    if (err instanceof CliError) return unusable("broken", `Briefing Room can't be used in this session: ${err.message}`, { message: err.logMessage });
    throw err;
  }

  const sessionId = agentSession();
  const hooks = seconds > 0 && sessionId !== undefined && readSession(sessionId).hooksActive === true;
  const update = updateInterval();
  log("when usable", { delay: seconds, hooks: hooks ? "yes" : "no", invalid, update: update.invalid && `invalid-${update.invalid}` });
  const delay = inWords(seconds);
  const lines = ["Briefing Room can be used here: it is set up and the server answered."];
  if (seconds === 0) {
    lines.push(
      "The delay is 0: the user wants briefs at once.",
      "When your turn ends waiting on the user, post the brief at once instead of waiting.",
    );
  } else if (hooks) {
    lines.push(
      `The delay is ${delay}: how long the user has to reply in the session before you send a brief.`,
      `When your turn ends waiting on the user, say it in the session and end your turn. The Briefing Room hook wakes you after ${delay} ` +
        "if they haven't replied; then send the brief. The hook knows you are waiting when your last message ends on a question; " +
        "when it doesn't, run brief delay just before you end your turn, which tells the hook and returns at once.",
    );
    // This can't see the hook's entry, and one from an earlier brief install can't sleep this long.
    const earlier = longestSleep(claudeCodeHooks.defaultStopTimeout);
    if (claudeSession() && seconds > earlier) {
      lines.push(
        `If the hook's entry is from an older brief install, it wakes you after about ${inWords(Math.round(earlier / 60) * 60)} instead, ` +
          "until brief install --user updates an entry in the user's settings, or brief install --repo one in the repository's.",
      );
    }
  } else {
    lines.push(
      `The delay is ${delay}: how long the user has to reply in the session before you send a brief.`,
      "When your turn ends waiting on the user, say it in the session and, as your last action, start brief delay in the background. " +
        `It waits ${delay} and sends nothing; if they haven't replied when it finishes, send the brief.`,
    );
  }
  if (problem) lines.push(problem);
  // Either may be the older one, so the user decides which to update, each with its own command:
  // install writes only its own level.
  const { user, repo } = staleSkillCopies();
  if (user.length > 0 || repo.length > 0) {
    const fix =
      repo.length === 0
        ? "brief install --user updates their user's copy."
        : user.length === 0
          ? "brief install --repo updates the repository's, for them to commit."
          : "brief install --user updates their user's copy, and brief install --repo the repository's, for them to commit.";
    lines.push(
      `The brief skill in ${[...user, ...repo].join(" and ")} is not the one this brief CLI installs. Tell the user: one of them is out of date. ${fix}`,
    );
  }
  if (update.problem) lines.push(update.problem);
  // From the last check, an interval old at most; this one's answer is for a later session.
  const latest = updateToAnnounce();
  if (latest) {
    lines.push(
      `A newer brief CLI is out: ${latest} (this one is ${ownVersion()}). Don't update it yourself: tell the user, who can update it with ${UPDATE_COMMAND}, or however they installed it.`,
    );
  }
  startUpdateCheck();
  console.log(lines.join("\n"));
  return 0;
}
