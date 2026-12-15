import { parseArgs, type ParseArgsConfig } from "node:util";
import { Api } from "./api.ts";
import { formatAnswer, formatCancelled, formatList, formatWaiting, type Brief } from "./brief.ts";
import { connection, secretIn } from "./config.ts";
import { isBriefId } from "./crypto.ts";
import { ApiError, CliError } from "./errors.ts";
import { COMMAND_HELP, MAIN_HELP } from "./help.ts";
import { LIMIT_FLAG, promptHook, stopHook } from "./hook.ts";
import { installForUser, installInRepository } from "./install.ts";
import { log, logTo } from "./log.ts";
import { writeLogLine } from "./log-file.ts";
import { CREDENTIAL_AS_ARGUMENT, PHONE_TOKEN_AS_ARGUMENT, pairWithToken } from "./pair.ts";
import { pairByCode } from "./pair-code.ts";
import { post } from "./post.ts";
import { delay } from "./delay.ts";
import { agentSession, briefOut, heardFromUser } from "./state.ts";
import { CANCELLED } from "./wait.ts";
import { waitInTerminal } from "./terminal-wait.ts";
import { printable, printableJson } from "./text.ts";
import { when } from "./when.ts";
import { checkCancelReason, checkOutcomeText } from "./validate.ts";
import { CHECK_COMMAND, UPDATE_COMMAND, availableUpdate, checkForUpdate, startUpdateCheck } from "./update.ts";

type Values = Record<string, string | boolean | undefined>;

// package.json's version, put in by build.mjs.
declare const BRIEF_VERSION: string;

interface Command {
  options: ParseArgsConfig["options"];
  positionals: [min: number, max: number];
  // Free text that may start with "-" (an outcome) is taken as is, not parsed for flags.
  rawArgs?: boolean;
  run(args: string[], flags: Values): Promise<void>;
}

const json = { type: "boolean" } as const;

function authedApi(): Api {
  const { server, credential, fromVariable, environmentName } = connection();
  return new Api(server, credential, { fromVariable, environmentName });
}

// Keys derive from the id, so one of another shape never gets as far as a request.
function briefId(value: string): string {
  if (!isBriefId(value)) {
    throw new CliError("That is not a brief id. A brief id is br_ and 20 lowercase letters and digits, as brief post printed it.");
  }
  return value;
}

// pair is parsed by hand, so its usage error never quotes what it was given.
async function runPair(args: string[]): Promise<void> {
  const usage = () => new CliError(`${COMMAND_HELP.pair.split("\n\n")[0]}\nRun: brief pair --help`, { logMessage: "Invalid arguments." });
  let token = false;
  let printLink = false;
  let name: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--token") token = true;
    else if (arg === "--print-link") printLink = true;
    else if (arg === "--name" && i + 1 < args.length) name = args[++i];
    else if (arg.startsWith("--name=")) name = arg.slice("--name=".length);
    else throw usage();
  }
  if (!token) return pairByCode({ name, printLink });
  if (name !== undefined || printLink) {
    throw new CliError(
      "--name and --print-link belong to pairing with a code (brief pair). With --token, the computer takes the name it was given in the Briefing Room app.",
    );
  }
  return pairWithToken();
}

// Everything printed from a record goes through one of these two, so its control characters reach
// the terminal, or the agent reading --json, only as escapes (spec/clients.md, An agent-side client).
function printJson(value: unknown): void {
  console.log(printableJson(value));
}

function printText(text: string): void {
  console.log(printable(text));
}

function printBrief(brief: Brief, asJson: boolean): void {
  if (asJson) printJson(brief);
  else if (brief.status === "cancelled") printText(formatCancelled(brief));
  else printText(brief.response ? formatAnswer(brief) : formatWaiting(brief));
}

// A wait ends with the answers (exit 0) or with the brief cancelled (exit 3).
function printWaitResult(brief: Brief, asJson: boolean): void {
  printBrief(brief, asJson);
  if (brief.status === "cancelled") process.exitCode = CANCELLED;
  else answerDelivered();
}

// In a Claude Code session, an answer read from the phone is the user's turn,
// so the Stop hook can wake the agent on its next question. Hook state must
// never change what wait prints or how it exits.
function answerDelivered(): void {
  const sessionId = agentSession();
  if (!sessionId) return;
  try {
    heardFromUser(sessionId);
  } catch {
    // The answer is already out; the hooks tolerate a missed update.
  }
}

function parseTimeout(value: string | boolean | undefined): number | undefined {
  if (value === undefined) return undefined;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new CliError(`--timeout takes a number of seconds, got "${value}".`, { logMessage: "--timeout takes a number of seconds." });
  }
  return seconds;
}

const commands: Record<string, Command> = {
  pair: {
    options: {},
    positionals: [0, Infinity],
    rawArgs: true,
    run: runPair,
  },

  post: {
    options: { wait: { type: "boolean" }, json, agent: { type: "string" } },
    positionals: [1, 1],
    async run([source], flags) {
      const api = authedApi();
      const brief = await post(api, source, { agent: flags.agent as string | undefined });
      log("post ok", {
        id: brief.id,
        points: brief.points.length,
        images: brief.points.reduce((sum, point) => sum + point.images.length, 0),
        wait: flags.wait ? "yes" : "no",
      });
      const waited = briefOut(agentSession(), Boolean(flags.wait));
      if (!flags.wait) {
        if (flags.json) printJson(brief);
        else console.log(brief.id);
        return;
      }
      // The id goes out as soon as the brief is stored, as post's own output, so an agent reading a
      // background task's output can find the brief even before it is answered. The wait says it is
      // waiting only once it has opened the brief: a brief it stops on gets the stop's one sentence.
      if (!flags.json) console.log(brief.id);
      const opened = () => console.error(`Waiting for the user to answer ${brief.id}...`);
      try {
        printWaitResult(await waitInTerminal(api, brief.id, { opened }), Boolean(flags.json));
      } finally {
        waited();
      }
    },
  },

  wait: {
    options: { json, timeout: { type: "string" } },
    positionals: [1, 1],
    async run([id], flags) {
      const timeout = parseTimeout(flags.timeout);
      const api = authedApi();
      const waited = briefOut(agentSession(), true);
      try {
        printWaitResult(await waitInTerminal(api, briefId(id), { timeoutSeconds: timeout }), Boolean(flags.json));
      } finally {
        waited();
      }
    },
  },

  show: {
    options: { json },
    positionals: [1, 1],
    async run([given], flags) {
      const id = briefId(given);
      const api = authedApi();
      const { meta, opened } = await api.openBrief(id);
      printBrief(await api.getBrief(id, meta, opened), Boolean(flags.json));
    },
  },

  list: {
    options: { json },
    positionals: [0, 0],
    async run(_, flags) {
      const rows = await authedApi().listBriefs();
      if (flags.json) printJson(rows.map(({ brief }) => brief));
      else printText(formatList(rows));
    },
  },

  done: {
    options: {},
    positionals: [2, Infinity],
    rawArgs: true,
    async run([given, ...words]) {
      const id = briefId(given);
      if (!words.join(" ").trim()) throw new CliError('Say what you did: brief done <id> "<what you did>"');
      const text = checkOutcomeText(words.join(" "));
      const api = authedApi();
      // The brief record first: a brief this CLI is too old to read gets no outcome.
      const { meta, opened } = await api.openBrief(id);
      // An answer record exists only once the brief is answered, so the status says why there is none.
      // It is the server's word alone, unchecked by any record, so the sentence says whose it is.
      const { status } = meta;
      if (status === "waiting") throw new CliError(`The server says brief ${id} has not been answered yet. Wait for it first: brief wait ${id}`);
      if (status === "cancelled") {
        throw new CliError(`The server says brief ${id} was cancelled, so there is no answer to report on. Check it: brief show ${id}`);
      }
      await api.attachOutcome(id, text, opened);
      log("done", { id });
      console.log(`Recorded the outcome of ${id}.`);
    },
  },

  cancel: {
    options: {},
    positionals: [1, Infinity],
    rawArgs: true,
    async run([given, ...words]) {
      const id = briefId(given);
      const reason = checkCancelReason(words.join(" "));
      await authedApi().cancelBrief(id, reason);
      log("cancel", { id });
      console.log(`Cancelled brief ${id}.`);
    },
  },

  install: {
    // --user names the default, which it was not before.
    options: { user: { type: "boolean" }, repo: { type: "boolean" }, "no-hooks": { type: "boolean" }, "remove-hooks": { type: "boolean" } },
    positionals: [0, 0],
    async run(_, flags) {
      if (flags.user && flags.repo) throw new CliError("Give --user or --repo, not both.");
      const options = { hooks: !flags["no-hooks"], removeHooks: Boolean(flags["remove-hooks"]) };
      if (flags.repo) installInRepository(options);
      else installForUser(options);
    },
  },

  when: {
    options: {},
    positionals: [0, 0],
    async run() {
      process.exitCode = await when(authedApi);
    },
  },

  delay: {
    options: {},
    positionals: [0, 1],
    async run([seconds]) {
      const value = seconds === undefined ? undefined : Number(seconds);
      if (value !== undefined && !(Number.isFinite(value) && value >= 0)) {
        throw new CliError(`brief delay takes a number of seconds, got "${seconds}".`, {
          logMessage: "brief delay takes a number of seconds.",
        });
      }
      await delay(value);
    },
  },

  hook: {
    options: { [LIMIT_FLAG]: { type: "string" } },
    positionals: [1, 1],
    async run([event], flags) {
      // A limit it can't read counts as none: the shorter limit of an earlier entry.
      const given = flags[LIMIT_FLAG];
      const limit = typeof given === "string" && /^[0-9]{1,6}$/.test(given) ? Number(given) : undefined;
      if (event === "prompt") promptHook();
      else if (event === "stop") process.exitCode = await stopHook(limit);
      else throw new CliError(`Unknown hook "${event}". The hooks are: brief hook stop, brief hook prompt`, { logMessage: "Unknown hook." });
    },
  },
};

function usageError(name: string): CliError {
  return new CliError(`${COMMAND_HELP[name].split("\n")[0]}\nRun: brief ${name} --help`);
}

// Any argument that holds a credential or a token, the environment's or the phone's, is already in
// shell history and the process list. It ends the command before lookup, help or parsing, any of
// which could quote it (an unknown command, a bad flag) or send it (the text of done or cancel).
// What is refused is the shape of one, not its prefix, so "Added the bpa_requests table" is text.
function refuseSecretArguments(argv: string[]): void {
  const kinds = new Set(argv.map(secretIn));
  if (kinds.has("credential")) throw new CliError(CREDENTIAL_AS_ARGUMENT, { logMessage: "A credential was given as an argument." });
  if (kinds.has("phone token")) throw new CliError(PHONE_TOKEN_AS_ARGUMENT, { logMessage: "The phone's token was given as an argument." });
}

async function main(argv: string[]): Promise<void> {
  refuseSecretArguments(argv);
  const [name, ...rest] = argv;
  if (name === undefined || name === "--help" || name === "-h") {
    console.log(MAIN_HELP);
    return;
  }
  if (name === "--version") {
    console.log(BRIEF_VERSION);
    // On stderr, so stdout stays the version alone for whatever reads it.
    const latest = availableUpdate();
    if (latest) {
      console.error(
        `brief: A newer version, ${latest}, is out. If you are an agent, don't update it yourself: tell the user, who can update it with ${UPDATE_COMMAND}, or however they installed it.`,
      );
    }
    startUpdateCheck();
    return;
  }
  if (name === CHECK_COMMAND) return checkForUpdate(rest[0]);
  if (name === "help") {
    console.log(COMMAND_HELP[rest[0]] ?? MAIN_HELP);
    return;
  }
  const command = commands[name];
  if (!command) throw new CliError(`Unknown command "${name}". Run: brief --help`, { logMessage: "Unknown command." });

  if (rest[0] === "--help" || rest[0] === "-h") {
    console.log(COMMAND_HELP[name]);
    return;
  }
  if (command.rawArgs) {
    const args = rest[0] === "--" ? rest.slice(1) : rest;
    const [min, max] = command.positionals;
    if (args.length < min || args.length > max) throw usageError(name);
    await command.run(args, {});
    return;
  }

  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      options: { ...command.options, help: { type: "boolean", short: "h" } },
      allowPositionals: true,
    });
  } catch (err) {
    // parseArgs quotes the arguments it rejects.
    throw new CliError(`${(err as Error).message}\nRun: brief ${name} --help`, { logMessage: "Invalid arguments." });
  }
  if (parsed.values.help) {
    console.log(COMMAND_HELP[name]);
    return;
  }
  const [min, max] = command.positionals;
  if (parsed.positionals.length < min || parsed.positionals.length > max) throw usageError(name);
  await command.run(parsed.positionals, parsed.values as Values);
}

// Every failure is logged once, here, unless it was logged where it happened.
// status says the server answered with it, or could not
// be reached; a local failure has none.
function logError(err: unknown, exit: number): void {
  if (err instanceof CliError && err.logged) return;
  // Only a known command's name: the first argument could be anything.
  const command = Object.hasOwn(commands, argv[0] ?? "") ? argv[0] : "-";
  const api = err instanceof ApiError ? { status: err.status || "unreachable", code: err.code } : {};
  // An unexpected error's message can quote anything, so only its kind.
  const message = err instanceof CliError ? err.logMessage : err instanceof Error ? `Unexpected ${err.name}` : "Unexpected error";
  log("error", { command, exit, ...api, message });
}

// Output that can't be written is lost, whatever the error: a reader that has gone, as in
// `brief list | head -1`, or a full disk. The command still does its work and exits as it would
// have, as the native CLI's print macros have it, so don't narrow this to EPIPE. console drops only
// a stream's first failed write: once that error has been emitted, a write in a later turn of the
// event loop (after an await) emits another with no listener, which would end the process with a
// stack trace and exit 1.
for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});

const argv = process.argv.slice(2);
logTo(writeLogLine);
main(argv).catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`brief: ${message}`);
  process.exitCode = err instanceof CliError ? err.exitCode : 1;
  logError(err, process.exitCode);
});
