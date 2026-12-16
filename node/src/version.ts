// This CLI's version, in a module that imports nothing, so the modules a web page runs (README, In a
// browser) can ask for it without pulling in the files and processes the rest of the CLI touches.

// package.json's version and the commit, put in by build.mjs: "0.1.1 (1f3c9a2)". Only the built CLI
// has it: where these sources run unbundled, as in a web page, it is not defined.
declare const BRIEF_VERSION: string;

/** The release alone, "0.1.1", or undefined where the sources run unbundled. */
export function ownVersion(): string | undefined {
  return typeof BRIEF_VERSION === "undefined" ? undefined : BRIEF_VERSION.split(" ")[0];
}
