import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CryptoError, parseCredential, type Credential } from "./crypto.ts";
import { CliError } from "./errors.ts";
import { isSavedName } from "./pair-name.ts";

export const DEFAULT_API_URL = "https://briefingroom.dev";

// The one variable that configures a cloud environment: the credential alone.
export const TOKEN_VARIABLE = "BRIEFING_TOKEN";

// What `brief pair` writes. Nothing else in the file is read. The file is JSON anyone can edit, so
// no field is trusted to be a string. `name` is the name this computer proposed in its pairing link
// and the person confirmed on the phone, saved only by pairing by QR code: the one name for this
// environment the CLI prints, since it holds no key that can check the server's. A file without one
// (paired by pasting, or before names were saved) is a computer without a name.
export interface ConfigFile {
  credential?: unknown;
  apiUrl?: unknown;
  name?: unknown;
  // How long the user has to reply in the session before a brief goes (src/delay.ts). Written by
  // `brief install` when there is none, kept by `brief pair`, and never what makes a computer set up.
  delay?: unknown;
}

// Something shaped like a credential (whole, or cut off well into it) or the environment's server
// token, and the phone's token, alone or inside other text. A token's prefix must not follow a
// letter, a digit or an underscore, so words and identifiers that hold one (webpa_, sbpp_,
// add_bpa_requests_table) are not taken for it; after a dash it still counts, as in --bpa_….
const CREDENTIAL_SHAPE = /bpk1_[A-Za-z0-9_-]{40,}|(?<![A-Za-z0-9_])bpa_[A-Za-z0-9_-]{43,}/;
const PHONE_TOKEN_SHAPE = /(?<![A-Za-z0-9_])bpp_[A-Za-z0-9_-]{43,}/;

/** Which secret the text holds, if any: this environment's credential or token, or the phone's token. */
export function secretIn(text: string): "credential" | "phone token" | undefined {
  if (CREDENTIAL_SHAPE.test(text)) return "credential";
  if (PHONE_TOKEN_SHAPE.test(text)) return "phone token";
  return undefined;
}

// homedir() follows $HOME, which is how tests keep away from the real config.
export function configPath(): string {
  return join(homedir(), ".config", "briefingroom", "config.json");
}

// An empty variable counts as unset, so `BRIEFING_API_URL= brief ...` falls back.
function env(name: string): string | undefined {
  return process.env[name] || undefined;
}

// "corrupt" rather than an exception, so pair can overwrite a broken file
// while other commands refuse it. Only a missing file is an empty one: a file that is there but can't
// be read ("unreadable": its mode, or owned by root after a sudo) may hold a credential, so nothing
// but pair writes over it.
export function readConfigFile(): ConfigFile | "corrupt" | "unreadable" {
  let text: string;
  try {
    text = readFileSync(configPath(), "utf8");
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? {} : "unreadable";
  }
  try {
    const parsed = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as ConfigFile) : "corrupt";
  } catch {
    return "corrupt";
  }
}

// The file holds the credential, so it is never readable by anyone else, not even for a moment: a
// new file is created at 600 beside it and renamed over the old one, whatever mode that had.
export function saveConfig(config: ConfigFile): void {
  const path = configPath();
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(config, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function tokenVariable(): string | undefined {
  return env(TOKEN_VARIABLE);
}

export interface Connection {
  server: ApiAddress;
  credential: Credential;
  // The credential came from BRIEFING_TOKEN, so messages say to replace that rather than pair again.
  fromVariable: boolean;
  // The saved name (ConfigFile); never one with BRIEFING_TOKEN, which holds the credential alone.
  environmentName: string | undefined;
}

// Briefing Room is set up here, judged without parsing the credential or calling the server, for
// brief delay and the Stop hook, which must be instant and quiet. The same test as connection()'s
// before it reads the credential, so they agree on what "set up" means.
export function setUpLocally(): boolean {
  if (tokenVariable() !== undefined) return true;
  const file = readConfigFile();
  return typeof file === "object" && savedCredential(file) !== undefined;
}

/** The config file's `delay`, unchecked: undefined where BRIEFING_TOKEN is set, the file is broken or has none. */
export function savedDelay(): unknown {
  if (tokenVariable() !== undefined) return undefined;
  const file = readConfigFile();
  return typeof file === "object" ? file.delay : undefined;
}

// Any string counts, unparsed and unchecked: an empty or broken one is a credential that can't be
// used, which the commands say, not a computer that was never paired.
function savedCredential(file: ConfigFile): string | undefined {
  return typeof file.credential === "string" ? file.credential : undefined;
}

// It starts as the skill quotes it ("Briefing Room is not set up here."), which agents match.
export const NOT_SET_UP =
  "Briefing Room is not set up here. Ask the user to run brief pair in a terminal themselves and either scan the code with " +
  "the Briefing Room app or paste the credential the app makes; in a cloud environment, they set BRIEFING_TOKEN to the " +
  "credential instead. Never ask for the credential in the conversation.";

// The API URL and credential for every command but pair. BRIEFING_TOKEN (a cloud environment)
// means the config file is never read.
export function connection(): Connection {
  const variable = tokenVariable();
  if (variable) {
    return { server: resolveApiUrl({}), credential: readCredential(variable, TOKEN_VARIABLE), fromVariable: true, environmentName: undefined };
  }
  const file = readConfigFile();
  if (file === "corrupt") {
    throw new CliError(`${configPath()} is not valid JSON. Ask the user to pair again to rewrite it: brief pair`, {
      logMessage: "The config file is not valid JSON.",
    });
  }
  if (file === "unreadable") {
    throw new CliError(`${configPath()} can't be read. Ask the user to check that it belongs to them and they can read it, or to pair again: brief pair`, {
      logMessage: "The config file can't be read.",
    });
  }
  const saved = savedCredential(file);
  if (saved === undefined) throw new CliError(NOT_SET_UP);
  // A name given wrong is refused, as an address is, never printed or quietly dropped.
  const name = file.name;
  if (name !== undefined && !isSavedName(name)) {
    throw new CliError(`The name in ${configPath()} is not one pairing could have saved. Ask the user to pair again to rewrite it: brief pair`, {
      logMessage: "The name in the config file can't be used.",
    });
  }
  return {
    server: resolveApiUrl(file),
    credential: readCredential(saved, configPath()),
    fromVariable: false,
    environmentName: name,
  };
}

/**
 * The name saved by the last pairing by QR code, for `brief pair` to propose again, so the phone sees
 * the computer it already has and says confirming replaces it. A file that is broken, or holds no name
 * pairing could have saved, has none: pairing again is what rewrites it.
 */
export function savedName(): string | undefined {
  const file = readConfigFile();
  return typeof file === "object" && isSavedName(file.name) ? file.name : undefined;
}

// The credential's own errors never quote it, so they can be shown and logged as they are.
export function readCredential(text: unknown, source?: string): Credential {
  try {
    if (typeof text !== "string") throw new CryptoError("credential", "That is not a Briefing Room credential.");
    return parseCredential(text);
  } catch (err) {
    if (!(err instanceof CryptoError)) throw err;
    throw new CliError(source ? `The credential in ${source} can't be used. ${err.message}` : err.message, {
      logMessage: `The credential can't be used (${err.refusal}).`,
    });
  }
}

/** The server's address, and how messages name it: never by its value, which may hold a secret. */
export interface ApiAddress {
  url: string;
  name: string;
  // Read from the config file, not BRIEFING_API_URL: a fix is to pair again as well as to set the variable.
  savedInFile?: boolean;
}

// BRIEFING_API_URL, then the saved address (pair passes none), then the default. A value that is
// given and wrong is an error, never a quiet fall back to the default server, which would send it
// this deployment's token. Only an empty variable counts as unset.
export function resolveApiUrl(config: ConfigFile): ApiAddress {
  const fromEnv = env("BRIEFING_API_URL");
  if (fromEnv) return checkApiUrl(fromEnv, "BRIEFING_API_URL", false);
  if (config.apiUrl !== undefined) return checkApiUrl(config.apiUrl, configPath(), true);
  return { url: DEFAULT_API_URL, name: "the Briefing Room server", savedInFile: false };
}

// The server token travels in a header, so it must never go over plain http to anything but this
// computer. And an address is no place for a secret: it is an origin and nothing else, with no
// path, user name, password, query or fragment, and nothing shaped like a credential or a token.
// The messages name where the address came from and never quote it, since what is wrong with it
// may be a secret pasted into it.
function checkApiUrl(value: unknown, source: string, savedInFile: boolean): ApiAddress {
  const refuse = (problem: string, hint: string) =>
    new CliError(`The API URL from ${source} ${problem}. ${hint}`, { logMessage: `The API URL from ${source} ${problem}.` });
  let url: URL | undefined;
  try {
    url = typeof value === "string" ? new URL(value) : undefined;
  } catch {
    url = undefined;
  }
  if (typeof value !== "string" || !url || (url.protocol !== "https:" && url.protocol !== "http:")) {
    throw refuse("is not a full URL", `Use one like ${DEFAULT_API_URL}`);
  }
  if (secretIn(value)) {
    throw refuse("has a credential or a token in it", `Use the server's address alone, like ${DEFAULT_API_URL}, and replace that secret.`);
  }
  if (url.username || url.password || url.pathname !== "/" || value.includes("?") || value.includes("#")) {
    throw refuse(
      "has a path, user name, password, query or fragment in it",
      `Use the server's address alone, like ${DEFAULT_API_URL}. If a secret was in it, replace that secret.`,
    );
  }
  if (url.protocol === "http:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
    throw refuse("must use https://, so the token is not sent in the clear", "http:// is allowed only for localhost and 127.0.0.1.");
  }
  return { url: url.origin, name: `the Briefing Room server at the API URL from ${source}`, savedInFile };
}
