// The name a computer proposes for itself in a pairing link (spec/pairing.md, "Pairing a computer
// by QR code", The name). Apart from pair-code.ts so tests can check it against the vectors without
// loading the command, whose skill text only the bundle can import.
import { hostname } from "node:os";
import { CliError } from "./errors.ts";
import { lowercaseEachScalar } from "./text.ts";

// At most 4 bytes of UTF-8 a code point, so 40 of them are within the link's 160 bytes for a name.
const MAX_NAME_CHARACTERS = 40;
// What the app refuses in a name (step 7 of reading a link): control, format and line and paragraph separators.
const REFUSED_IN_NAME = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/**
 * The name the computer proposes: --name, or the host name up to its first dot, trimmed by
 * JavaScript's trim() and lowercased one scalar at a time, as the app lowercases, so `ΟΣ` is `οσ`
 * from both (toLowerCase() of the whole name would give `ος`, by the final-sigma rule). Refused
 * here, before anything is drawn, when the app would refuse it. Messages never quote it.
 */
export function proposedName(given: string | undefined): string {
  const name = lowercaseEachScalar((given ?? hostname().split(".")[0]).trim());
  const problem = problemWith(name);
  if (problem) {
    const what = given === undefined ? "This computer's host name can't be used" : "That --name can't be used";
    throw new CliError(`${what}: ${problem}. Choose a name with --name, for example: brief pair --name studio-mbp`);
  }
  return name;
}

function problemWith(name: string): string | undefined {
  if (name === "") return "it is empty";
  if ([...name].length > MAX_NAME_CHARACTERS) return `it is longer than ${MAX_NAME_CHARACTERS} characters`;
  if (REFUSED_IN_NAME.test(name)) return "it has characters that aren't allowed";
  return undefined;
}

/**
 * Whether a name saved in the config file is one pairing by QR code could have saved: a string that
 * proposedName gives back unchanged. The file is JSON anyone can edit, and the name is printed to
 * agents and drawn into the next pairing link.
 */
export function isSavedName(value: unknown): value is string {
  // Half of a surrogate pair, which JSON can spell, is no name the CLI could have written.
  return typeof value === "string" && value === lowercaseEachScalar(value.trim()) && problemWith(value) === undefined && !/\p{Cs}/u.test(value);
}
