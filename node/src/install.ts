import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CliError } from "./errors.ts";
import { log } from "./log.ts";
import { readConfigFile, saveConfig, tokenVariable } from "./config.ts";
import { fullyQualified, homeDir, requireHome } from "./local-files.ts";
import { DEFAULT_DELAY_SECONDS, MAX_DELAY_SECONDS, delaySetting, inWords, parseDelay } from "./delay.ts";
import { LIMIT_FLAG } from "./hook.ts";
import { repositoryRootOf } from "./repo.ts";
import { clearSessions } from "./state.ts";
import skill from "../../skills/brief/SKILL.md";
import briefing from "../../skills/brief/BRIEFING.md";

// The skill's files, written side by side in each harness's skill directory.
// SKILL.md reads BRIEFING.md from its own directory; a BRIEFING.md at the
// repository root overrides it where they differ, and is the user's own, never
// written here.
const FILES = { "SKILL.md": skill, "BRIEFING.md": briefing } as const;

// A copy of the skill: the directory a harness reads it from, and how messages name it.
interface SkillCopy {
  harness: "Claude Code" | "Codex";
  dir: string;
  shown: string;
}

const RELATIVE_CONFIG_DIR = "CLAUDE_CONFIG_DIR is not an absolute path. Set it to its absolute path, or unset it.";

// Claude Code's own directory, $CLAUDE_CONFIG_DIR when it is set, and how messages name it. None
// where that isn't fully qualified (local-files.ts), as with a relative HOME: it would be a folder
// under the directory a command runs in, taken for the user's own settings and skills.
function claudeDir(home: string): { dir: string; shown: string } | undefined {
  const configDir = process.env.CLAUDE_CONFIG_DIR;
  if (!configDir) return { dir: join(home, ".claude"), shown: join("~", ".claude") };
  return fullyQualified(configDir) ? { dir: configDir, shown: configDir } : undefined;
}

// Where each harness reads the user's skills. Claude Code reads them from $CLAUDE_CONFIG_DIR when
// it is set, as it does its settings; Codex (per the Agent Skills spec) from ~/.agents. Both read
// the same files: they need only `name` and `description` in SKILL.md's frontmatter. Claude Code's
// is left out where its directory can't be used.
function userCopies(home: string): SkillCopy[] {
  const claude = claudeDir(home);
  const codex = join(".agents", "skills", "brief");
  return [
    ...(claude === undefined
      ? []
      : [{ harness: "Claude Code" as const, dir: join(claude.dir, "skills", "brief"), shown: join(claude.shown, "skills", "brief") }]),
    { harness: "Codex", dir: join(home, codex), shown: join("~", codex) },
  ];
}

// The user's copies where there is a home directory to find them in (local-files.ts), else none.
function userCopiesIfHome(): SkillCopy[] {
  const home = homeDir();
  return home === undefined ? [] : userCopies(home);
}

// Where each harness reads a repository's skills, relative to its root.
function repositoryCopies(root: string): SkillCopy[] {
  return [
    { harness: "Claude Code", dir: join(root, ".claude", "skills", "brief"), shown: join(".claude", "skills", "brief") },
    { harness: "Codex", dir: join(root, ".agents", "skills", "brief"), shown: join(".agents", "skills", "brief") },
  ];
}

// Writes the bundled skill to each copy and says, per harness, whether it was there before.
function writeSkill(copies: SkillCopy[]): void {
  for (const { harness, dir, shown } of copies) {
    const updated = Object.keys(FILES).some((name) => existsSync(join(dir, name)));
    mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(FILES)) writeFileSync(join(dir, name), text);
    console.log(`${updated ? "Updated" : "Wrote"} ${join(shown, "SKILL.md")} and BRIEFING.md (${harness})`);
  }
}

// The copies that differ from this CLI's: a SKILL.md there whose text, or its BRIEFING.md's, isn't
// the bundled one. A directory without SKILL.md holds no copy.
function differing(copies: SkillCopy[]): SkillCopy[] {
  const read = (path: string) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  };
  return copies.filter(({ dir }) => existsSync(join(dir, "SKILL.md")) && Object.entries(FILES).some(([name, text]) => read(join(dir, name)) !== text));
}

// The copies in the repository the current directory is in: none outside one, or where its root is
// the home directory, whose skill is the user's.
function currentRepositoryCopies(): SkillCopy[] {
  const root = repositoryRoot();
  return root === "none" || root === "home" ? [] : repositoryCopies(root);
}

// Install writes one level, the user's or a repository's, and an agent may load the skill from the
// other. That one is never written: either may be the newer, and a repository's copies are its
// team's committed files. One line names the copies there that differ and the command that updates
// them.
function noteDiffering(copies: SkillCopy[], whose: string, command: string): void {
  const stale = differing(copies);
  if (stale.length === 0) return;
  console.log(
    `${whose} copy of the skill (${stale.map(({ shown }) => shown).join(" and ")}) differs from this CLI's and was left as it is: ${command} updates it.`,
  );
}

/**
 * For `brief when`: the installed copies it can see that differ from this CLI's skill, as messages
 * name them, the user's and the current repository's. With BRIEFING_TOKEN set (a cloud environment)
 * the repository's are left out: they are its committed files, which the setup script's install
 * never touches, so the advice could never apply there. Never throws.
 */
export function staleSkillCopies(): { user: string[]; repo: string[] } {
  try {
    return {
      user: differing(userCopiesIfHome()).map(({ shown }) => shown),
      repo: tokenVariable() === undefined ? differing(currentRepositoryCopies()).map(({ shown }) => `this repository's ${shown}`) : [],
    };
  } catch {
    return { user: [], repo: [] };
  }
}

// Claude Code hook entries. The command is silent and exits 0 when brief is
// not on the PATH, and otherwise hands over to brief with exec, so the Stop
// hook's exit code 2 and its stderr (the wake message) get through.
const GUARD = "command -v brief >/dev/null 2>&1 || exit 0; exec ";
// The timeout covers the longest delay and the hook's margin, and the command passes it, so the hook
// never sleeps past it (hook.ts, longestSleep).
const STOP_TIMEOUT = MAX_DELAY_SECONDS + 30;
export const HOOK_ENTRIES: Record<string, Record<string, unknown>> = {
  // asyncRewake: runs in the background and wakes the agent on exit 2.
  Stop: { type: "command", command: `${GUARD}brief hook stop --${LIMIT_FLAG} ${STOP_TIMEOUT}`, asyncRewake: true, timeout: STOP_TIMEOUT },
  UserPromptSubmit: { type: "command", command: `${GUARD}brief hook prompt`, timeout: 10 },
};
// Ours, in any form `brief` has installed: an earlier Stop entry has no --limit.
const OUR_COMMAND = /\bbrief hook (stop|prompt)\b/;
const isOurs = (hook: any) => typeof hook?.command === "string" && OUR_COMMAND.test(hook.command);

type Settings = Record<string, any>;

// What happened to the hooks, for the log: whether a Stop hook can run at all
// is the first question when a brief never reached the phone.
type HooksOutcome = "installed" | "updated" | "already" | "skipped-broken-settings" | "removed" | "absent" | "none";

interface SettingsFile {
  file: string;
  shown: string;
  // The command that installs into it again, once it is fixed.
  install: string;
}

function repositorySettings(root: string): SettingsFile {
  return { file: join(root, ".claude", "settings.json"), shown: join(".claude", "settings.json"), install: "brief install --repo" };
}

// Claude Code reads user settings from $CLAUDE_CONFIG_DIR when it is set. Every command that writes
// the user's level asks for these first, so one that can't be used is refused before anything is
// written.
function userSettings(home: string): SettingsFile {
  const claude = claudeDir(home);
  if (claude === undefined) throw new CliError(RELATIVE_CONFIG_DIR);
  return { file: join(claude.dir, "settings.json"), shown: join(claude.shown, "settings.json"), install: "brief install --user" };
}

// Reads Claude Code's settings and checks they can take the hooks. Undefined
// means the file is broken and must be left as it is.
function readSettings({ file }: SettingsFile): Settings | undefined {
  if (!existsSync(file)) return {};
  let settings: unknown;
  try {
    settings = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    settings = undefined;
  }
  const hooks = (settings as Settings | undefined)?.hooks;
  if (
    typeof settings !== "object" || settings === null || Array.isArray(settings) ||
    (hooks !== undefined && (typeof hooks !== "object" || hooks === null || Array.isArray(hooks))) ||
    Object.keys(HOOK_ENTRIES).some((event) => hooks?.[event] !== undefined && !Array.isArray(hooks[event]))
  ) {
    return undefined;
  }
  return settings as Settings;
}

// Adds our hooks, or says why it couldn't. A broken settings file makes
// install exit non-zero; pair carries on.
function installHooks(target: SettingsFile): HooksOutcome {
  const settings = readSettings(target);
  if (!settings) {
    console.error(
      `Skipped the Claude Code hooks: ${target.shown} couldn't be read as Claude Code settings, so it was left as it is. ` +
        `Fix it, then run ${target.install}.`,
    );
    return "skipped-broken-settings";
  }
  return addHooks(target, settings);
}

function writeSettings({ file }: SettingsFile, settings: Settings): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(settings, null, 2) + "\n");
}

// Puts our entry for each event in place: replaces an earlier one where it is,
// drops duplicates, or appends a group. Everything else is left alone.
function addHooks(target: SettingsFile, settings: Settings): HooksOutcome {
  let found = false;
  let changed = false;
  for (const [event, entry] of Object.entries(HOOK_ENTRIES)) {
    const groups: any[] = ((settings.hooks ??= {})[event] ??= []);
    let placed = false;
    for (const group of groups) {
      if (!Array.isArray(group?.hooks)) continue;
      group.hooks = group.hooks.flatMap((hook: any) => {
        if (!isOurs(hook)) return [hook];
        found = true;
        if (placed) {
          changed = true;
          return [];
        }
        placed = true;
        if (JSON.stringify(hook) !== JSON.stringify(entry)) changed = true;
        return [entry];
      });
    }
    settings.hooks[event] = groups.filter((group) => !Array.isArray(group?.hooks) || group.hooks.length > 0);
    if (!placed) {
      settings.hooks[event].push({ hooks: [entry] });
      changed = true;
    }
  }
  if (!changed) {
    console.log(`The Briefing Room hooks are already in ${target.shown}.`);
    return "already";
  }
  writeSettings(target, settings);
  console.log(
    `${found ? "Updated the Briefing Room hooks in" : "Added the Briefing Room hooks to"} ${target.shown}.\n` +
      "(Claude Code picks them up in new sessions.)",
  );
  return found ? "updated" : "installed";
}

// Removes exactly our entries, and any group, event list or hooks object that
// only held them.
function removeHooks(target: SettingsFile): HooksOutcome {
  if (!existsSync(target.file)) {
    console.log(`No Briefing Room hooks in ${target.shown}; nothing changed.`);
    return "absent";
  }
  const settings = readSettings(target);
  if (!settings) {
    throw new CliError(
      `${target.shown} couldn't be read as Claude Code settings, so nothing was changed. Fix it, then run ${target.install} --remove-hooks.`,
    );
  }
  let removed = 0;
  const hooks = settings.hooks;
  if (hooks && typeof hooks === "object") {
    for (const event of Object.keys(hooks)) {
      if (!Array.isArray(hooks[event])) continue;
      hooks[event] = hooks[event].flatMap((group: any) => {
        if (!Array.isArray(group?.hooks)) return [group];
        const kept = group.hooks.filter((hook: any) => !isOurs(hook));
        removed += group.hooks.length - kept.length;
        if (kept.length === group.hooks.length) return [group];
        return kept.length > 0 ? [{ ...group, hooks: kept }] : [];
      });
      if (hooks[event].length === 0) delete hooks[event];
    }
    if (Object.keys(hooks).length === 0) delete settings.hooks;
  }
  if (removed === 0) {
    console.log(`No Briefing Room hooks in ${target.shown}; nothing changed.`);
    return "absent";
  }
  writeSettings(target, settings);
  // Sessions that saw the hooks would otherwise keep treating brief delay
  // as handled by them.
  clearSessions();
  console.log(`Removed the Briefing Room hooks from ${target.shown}.`);
  return "removed";
}

interface InstallOptions {
  // Write the hook entries too (the default).
  hooks?: boolean;
  // Only take our hook entries out.
  removeHooks?: boolean;
}

// The delay in effect once setDelay has run: BRIEFING_DELAY's, the file's, or the default, as the hook reads it.
function hooksNote(target: SettingsFile): string {
  const setting = delaySetting();
  const seconds = "seconds" in setting ? setting.seconds : DEFAULT_DELAY_SECONDS;
  const wait =
    seconds === 0
      ? "With a delay of 0 the Claude Code hooks don't wait: agents send a brief at once."
      : `The Claude Code hooks wait ${inWords(seconds)}, the delay, for the user after a turn that ends waiting on them, and wake the ` +
        "agent to send a brief if nobody replied.";
  return `\n${wait} New sessions pick them up. To take them out: ${target.install} --remove-hooks.`;
}

const CONFIG_SHOWN = join("~", ".config", "briefingroom", "config.json");

// What setDelay did, for the log; "failed" when it threw.
type DelayOutcome = "5m" | "3m" | "kept" | "corrupt" | "unreadable" | "variable" | "failed";

// The delay goes in the config file when it has none: 5 minutes when a person runs this at a terminal
// (judged by stdout, so a person piping something into it counts), 3 when an agent or a script does. A
// delay already there is the person's and kept. With BRIEFING_TOKEN set no config file is read, so
// none is written. A file this creates holds the delay alone, which doesn't make the computer set
// up: that takes a credential (config.ts, setUpLocally), and pair keeps the delay when it saves one.
function setDelay(): DelayOutcome {
  if (tokenVariable() !== undefined) return "variable";
  // KNOWN ISSUE: this reads the file and renames a new one over it. A pair that saves a credential in
  // between (an agent running install while the user pairs) has it replaced by the file read before,
  // so the computer is unpaired again and the user pairs once more. Rare, and only the user's own doing.
  const file = readConfigFile();
  if (file === "corrupt") {
    console.log(`Left the delay unset: ${CONFIG_SHOWN} is not valid JSON. brief pair rewrites it.`);
    return "corrupt";
  }
  // It may hold a credential, which a write would lose.
  if (file === "unreadable") {
    console.log(`Left the delay unset: ${CONFIG_SHOWN} can't be read.`);
    return "unreadable";
  }
  if (file.delay !== undefined) {
    const seconds = parseDelay(file.delay);
    console.log(
      seconds === undefined
        ? `Kept the delay in ${CONFIG_SHOWN}, though it is not one brief can use: brief --help lists the forms it takes.`
        : `Kept the delay of ${inWords(seconds)} in ${CONFIG_SHOWN}.`,
    );
    return "kept";
  }
  const delay = process.stdout.isTTY ? "5m" : "3m";
  saveConfig({ ...file, delay });
  console.log(
    `Set the delay to ${inWords(parseDelay(delay)!)} in ${CONFIG_SHOWN}: how long the user has to reply in the session before an agent sends a brief.`,
  );
  return delay;
}

// The root of the git repository the current directory is in: "none" outside
// one, and "home" for a repository whose root is the home directory (dotfiles
// kept in git), whose skill and settings are the user's own.
function repositoryRoot(): string | "none" | "home" {
  const root = repositoryRootOf(process.cwd());
  if (!root) return "none";
  // The home directory may be reached through a symlink.
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  const home = homeDir();
  return home !== undefined && real(root) === real(home) ? "home" : root;
}

// brief install --repo: into the current repository, for a team to commit, or for cloud sessions
// that start from it.
export function installInRepository(options: InstallOptions = {}): void {
  // Without a home directory (a relative HOME) there is no telling whether this repository is it.
  requireHome();
  const root = repositoryRoot();
  if (root === "none" || root === "home") {
    throw new CliError(
      root === "none"
        ? "Not inside a git repository. Run brief install --repo in the repository your agents work in, " +
            "or brief install --user to set up Briefing Room for your user on this computer."
        : "This repository's root is your home directory, whose skill and settings are your user's: run brief install --user for them.",
    );
  }
  const target = repositorySettings(root);
  if (options.removeHooks) {
    log("install", { scope: "repo", hooks: removeHooks(target) });
    return;
  }
  writeSkill(repositoryCopies(root));
  noteDiffering(userCopiesIfHome(), "Your user's", "brief install --user");
  const hooks = options.hooks === false ? "none" : installHooks(target);
  log("install", { scope: "repo", hooks, delay: setDelaySafely() });
  console.log(
    "\nNext:\n" +
      "  1. Commit these files.\n" +
      "  2. Set BRIEFING_TOKEN in the cloud environment to the credential the Briefing Room app shows under\n" +
      '     Settings, Environments, "Add a cloud environment".',
  );
  if (hooks === "skipped-broken-settings") process.exitCode = 1;
  else if (hooks !== "none") console.log(hooksNote(target));
}

// The user-level install, brief install's and pair's: the skill for the user and the hooks in the
// user's Claude Code settings. Nothing in the repository it is run in is written.
function installUserLevel(home: string, target: SettingsFile, hooks: boolean): HooksOutcome {
  writeSkill(userCopies(home));
  noteDiffering(currentRepositoryCopies(), "This repository's", "brief install --repo");
  return hooks ? installHooks(target) : "none";
}

// brief install --user, or with no flag: for every agent this user runs on this computer, in any
// directory. Refused, as the native CLI refuses it, without a home directory (a relative HOME), which
// could be the directory it runs in.
export function installForUser(options: InstallOptions = {}): void {
  const home = requireHome();
  const target = userSettings(home);
  if (options.removeHooks) {
    log("install", { scope: "user", hooks: removeHooks(target) });
    return;
  }
  const hooks = installUserLevel(home, target, options.hooks !== false);
  log("install", { scope: "user", hooks, delay: setDelaySafely() });
  if (hooks === "skipped-broken-settings") process.exitCode = 1;
  else if (hooks !== "none") console.log(hooksNote(target));
}

// pair does what brief install --user does. The delay is this computer's, so it is set even when the
// rest fails, and nothing here fails pairing, which has already worked.
export function installForPairing(): void {
  let hooks: HooksOutcome | "failed";
  try {
    const home = requireHome();
    hooks = installUserLevel(home, userSettings(home), true);
  } catch (err) {
    hooks = "failed";
    console.error(`Warning: could not install the skill: ${(err as Error).message}`);
  }
  log("install", { scope: "pair", hooks, delay: setDelaySafely() });
}

// The skill and hooks are written by then, so a delay that can't be saved (a full disk, a read-only
// ~/.config) is a warning, never what fails install or pair.
function setDelaySafely(): DelayOutcome {
  try {
    return setDelay();
  } catch {
    console.error(`Warning: could not save the delay in ${CONFIG_SHOWN}.`);
    return "failed";
  }
}
