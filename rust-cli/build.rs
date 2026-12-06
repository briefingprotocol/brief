use std::process::Command;

fn main() {
    println!("cargo:rerun-if-env-changed=BRIEF_BUILD_COMMIT");
    let commit = std::env::var("BRIEF_BUILD_COMMIT").ok().or_else(|| {
        // A crate from crates.io names the commit cargo packaged it from. Asking git there would
        // find whatever repository holds the registry's sources, such as a home directory's.
        if let Ok(info) = std::fs::read_to_string(".cargo_vcs_info.json") {
            return packaged_commit(&info);
        }
        let output = git(&["rev-parse", "--short", "HEAD"])?;
        if let Some(head) = git(&["rev-parse", "--path-format=absolute", "--git-path", "HEAD"]) {
            println!("cargo:rerun-if-changed={head}");
        }
        if let Some(reference) = git(&["symbolic-ref", "-q", "HEAD"])
            && let Some(path) = git(&[
                "rev-parse",
                "--path-format=absolute",
                "--git-path",
                &reference,
            ])
            && std::path::Path::new(&path).is_file()
        {
            println!("cargo:rerun-if-changed={path}");
        }
        Some(output)
    });
    if let Some(commit) = commit.filter(|text| {
        (7..=64).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_hexdigit())
    }) {
        println!("cargo:rustc-env=BRIEF_BUILD_COMMIT={commit}");
    }
}

fn packaged_commit(info: &str) -> Option<String> {
    let rest = info.split_once("\"sha1\"")?.1.trim_start();
    let rest = rest.strip_prefix(':')?.trim_start().strip_prefix('"')?;
    Some(rest.split_once('"')?.0.to_owned())
}

fn git(args: &[&str]) -> Option<String> {
    let output = Command::new("git")
        .env_remove("BRIEFING_TOKEN")
        .args(args)
        .output()
        .ok()?;
    if output.status.success() {
        Some(String::from_utf8(output.stdout).ok()?.trim().to_owned())
    } else {
        None
    }
}
