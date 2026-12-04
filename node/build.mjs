// Bundles the CLI into one executable file. The skill's SKILL.md and BRIEFING.md are inlined as
// text so the published package carries its own copy of it, and the committed WebAssembly build of
// the Rust core (../rust/dist) is inlined too, so the package needs nothing beside brief.mjs at run
// time.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { chmodSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The commit this build is of, so two builds of one version can be told apart.
function commitHash() {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "unknown";
  }
}

const outfile = "dist/brief.mjs";
const { metafile } = await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile,
  define: {
    BUNDLED_WASM: JSON.stringify(readFileSync("../rust/dist/briefingprotocol_bg.wasm").toString("base64")),
    // brief --version: the version and commit, not the whole package.json a JSON import would bundle.
    BRIEF_VERSION: JSON.stringify(`${JSON.parse(readFileSync("package.json", "utf8")).version} (${commitHash()})`),
  },
  // The wasm's notices travel inside the file too, for a copy of brief.mjs taken out of the package.
  footer: { js: readFileSync("../rust/THIRD-PARTY-NOTICES.txt", "utf8").split("\n").map((line) => "// " + line).join("\n") },
  loader: { ".md": "text" },
  banner: { js: "#!/usr/bin/env node" },
  logLevel: "warning",
  metafile: true,
});
chmodSync(outfile, 0o755);

// The bundle carries third-party code, so the package carries its licences. The npm packages come
// from what esbuild put in the bundle, so the list can't drift from the dependencies; the Rust
// core's crates and toolchain parts are in ../rust/THIRD-PARTY-NOTICES.txt, written with the wasm.
const packages = new Set();
for (const input of Object.keys(metafile.inputs)) {
  const match = input.match(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\//);
  if (match) packages.add(match[1]);
}
const sections = [...packages].sort().map((name) => {
  const dir = join("node_modules", name);
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const texts = readdirSync(dir)
    .filter((file) => /^(licen[cs]e|copying|notice)/i.test(file))
    .sort()
    .map((file) => `${file}:\n\n\`\`\`\n${readFileSync(join(dir, file), "utf8").trim()}\n\`\`\``);
  if (texts.length === 0) throw new Error(`${name} has no licence file to carry into the notices.`);
  return `## ${name} ${manifest.version}\n\nLicense: ${manifest.license}\n\n${texts.join("\n\n")}\n`;
});
const rust = readFileSync("../rust/THIRD-PARTY-NOTICES.txt", "utf8").trim();
writeFileSync(
  "dist/THIRD_PARTY_NOTICES.md",
  "# Third-party notices\n\n`dist/brief.mjs` bundles the npm packages below, and a WebAssembly build of the " +
    "Briefing Protocol's Rust core with the Rust crates and toolchain parts it compiles in. Each one's licence follows.\n\n" +
    sections.join("\n") +
    "\n## The Rust core's crates and toolchain\n\n```\n" + rust + "\n```\n",
);
