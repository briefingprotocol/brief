import { execFileSync } from "node:child_process";
import { TOKEN_VARIABLE } from "./config.ts";

/**
 * Runs a helper (git, ps) and returns its stdout, with stderr ignored. It gets the CLI's
 * environment without BRIEFING_TOKEN: whatever is first on PATH under that name is not ours to
 * hand the credential to. Throws as execFileSync does.
 */
export function runChild(command: string, args: string[]): string {
  const { [TOKEN_VARIABLE]: _credential, ...env } = process.env;
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env });
}
