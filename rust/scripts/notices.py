#!/usr/bin/env python3
"""Print the notices for the locked wasm dependencies and Rust standard library."""
import html
import json
import os
from collections import defaultdict
from pathlib import Path
import re
import subprocess

os.chdir(Path(__file__).resolve().parents[1])
target = "wasm32-unknown-unknown"
tree = subprocess.check_output([
    "cargo", "tree", "--locked", "--target", target, "--edges", "normal,no-proc-macro",
    "--prefix", "depth", "--format", " {p}", "--charset", "ascii",
], text=True)
built = set()
branch = []
for line in tree.splitlines():
    depth, name, version = line.split()[:3]
    branch[int(depth):] = [(name, version)]
    # Only the binding generator calls this crate's JS identifier validation.
    # Keep unicode-ident if another dependency uses it in the future.
    if branch[-2:] != [("wasm-bindgen-shared", "v0.2.130"), ("unicode-ident", "v1.0.27")]:
        built.add((name, version))
metadata = json.loads(subprocess.check_output([
    "cargo", "metadata", "--locked", "--format-version", "1", "--filter-platform", target,
]))
packages = sorted(metadata["packages"], key=lambda p: (p["name"], p["version"]))
notices = defaultdict(list)
rust_version = subprocess.check_output(["rustc", "--version"], text=True).split()[1]
sysroot = Path(subprocess.check_output(["rustc", "--print", "sysroot"], text=True).strip())
docs = sysroot / "share/doc/rust"
builtins = sysroot / "lib/rustlib/src/rust/library/compiler-builtins"
if not (builtins / "LICENSE.txt").is_file() or not (docs / "COPYRIGHT-library.html").is_file():
    raise SystemExit("Missing toolchain notices. Run 'rustup component add rust-src' from rust/.")
print(f"Third-party notices for briefingprotocol ({target}, Rust {rust_version})\n")
for package in packages:
    name, version = package["name"], package["version"]
    if (name, "v" + version) not in built or package["id"] in metadata["workspace_members"]:
        continue
    crate = f"{name} {version}"
    root = Path(package["manifest_path"]).parent
    files = sorted(p for p in root.iterdir() if p.is_file() and
                   p.name.lower().startswith(("license", "licence", "copyright", "notice", "acknowledg")))
    if not files or not any(p.name.lower().startswith(("license", "licence")) for p in files):
        raise SystemExit(f"Missing licence text for {crate}")
    print(f'{crate} — {package["license"]}')
    for path in files:
        notices[path.read_text(encoding="utf-8").strip()].append(f"{crate}/{path.name}")
    if name == "polyval":
        # cpubits selects mul64.rs for wasm32. The adapted code carries its own MIT notice.
        source = "src/field_element/mul64.rs"
        header = (root / source).read_text(encoding="utf-8").split("\n\n", 1)[0]
        credit = next(line.removeprefix("//! ") for line in header.splitlines()
                      if line.startswith("//! Copyright"))
        mit = (root / "LICENSE-MIT").read_text(encoding="utf-8").split("\n\n", 1)[1].strip()
        notices[f"{credit}\n\n{mit}"].append(f"{crate}/{source} (adapted from BearSSL)")

# The prebuilt toolchain components are outside Cargo.lock.
library = f"Rust standard library {rust_version}"
print(f"{library} — Apache-2.0 OR MIT")
copyrights = (docs / "COPYRIGHT-library.html").read_text(encoding="utf-8")
holder = re.search(r"<b>Copyright:</b> ([^<]+)</p>", copyrights)[1]
for filename in ("Apache-2.0.txt", "MIT.txt"):
    body = (docs / "licenses" / filename).read_text(encoding="utf-8").strip()
    notices[body.replace("<year> <copyright holders>", holder)].append(f"{library}/{filename}")

allocator = "dlmalloc-0.2.10"
print(f"{allocator} — MIT OR Apache-2.0")
section = copyrights.split(f"{allocator}</h3>", 1)[1].split("<h3>", 1)[0]
licences = re.findall(r"<summary><code>([^<]+)</code></summary>\s*<pre>(.*?)</pre>", section, re.S)
if {filename for filename, _ in licences} != {"LICENSE-APACHE", "LICENSE-MIT"}:
    raise SystemExit(f"Missing {allocator} licences in {docs}/COPYRIGHT-library.html")
for filename, body in licences:
    notices[html.unescape(body).strip()].append(f"{allocator}/{filename}")

# The wasm links memcmp from compiler_builtins; rust-src carries its full notice.
manifest = (builtins / "compiler-builtins/Cargo.toml").read_text(encoding="utf-8")
version = re.search(r'^version = "([^"]+)"$', manifest, re.M)[1]
licence = re.search(r'^license = "([^"]+)"$', manifest, re.M)[1]
crate = f"compiler_builtins {version} (memcmp)"
print(f"{crate} — {licence}")
notices[(builtins / "LICENSE.txt").read_text(encoding="utf-8").strip()].append(f"{crate}/LICENSE.txt")

for body, sources in notices.items():
    print("\n" + "-" * 72)
    print("\n".join(sources))
    print("\n" + body)
