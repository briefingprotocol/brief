use super::{
    MAX_DELAY, configured_delay, in_words, log, parse_delay, repository_root, state::clear_sessions,
};
use crate::{
    config,
    error::{Error, Result},
};
use regex::Regex;
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{self, IsTerminal, Write},
    path::{Path, PathBuf},
    sync::LazyLock,
};

const FILES: [(&str, &str); 2] = [
    ("SKILL.md", include_str!("../../skills/brief/SKILL.md")),
    (
        "BRIEFING.md",
        include_str!("../../skills/brief/BRIEFING.md"),
    ),
];
const CONFIG_SHOWN: &str = "~/.config/briefingroom/config.json";
const GUARD: &str = "command -v brief >/dev/null 2>&1 || exit 0; exec ";
const STOP_TIMEOUT: u64 = MAX_DELAY + 30;

struct Copy {
    harness: &'static str,
    dir: PathBuf,
    shown: String,
}

struct Settings {
    file: PathBuf,
    shown: String,
    command: &'static str,
}

const RELATIVE_CONFIG_DIR: &str =
    "CLAUDE_CONFIG_DIR is not an absolute path. Set it to its absolute path, or unset it.";

// Claude Code's own directory, $CLAUDE_CONFIG_DIR when it is set, and how messages name it. None
// where that isn't fully qualified (config::fully_qualified), as with a relative HOME: it would be a
// folder under the directory a command runs in, taken for the user's own settings and skills.
fn claude_config(home: &Path) -> Option<(PathBuf, String)> {
    let Some(dir) = env::var_os("CLAUDE_CONFIG_DIR").filter(|dir| !dir.is_empty()) else {
        return Some((home.join(".claude"), "~/.claude".to_owned()));
    };
    let path = PathBuf::from(dir);
    let shown = path.display().to_string();
    config::fully_qualified(&path).then_some((path, shown))
}

// Claude Code's is left out where its directory can't be used.
fn user_copies(home: &Path) -> Vec<Copy> {
    let claude = claude_config(home).map(|(claude, shown)| Copy {
        harness: "Claude Code",
        dir: claude.join("skills/brief"),
        shown: format!("{shown}/skills/brief"),
    });
    let codex = Copy {
        harness: "Codex",
        dir: home.join(".agents/skills/brief"),
        shown: "~/.agents/skills/brief".to_owned(),
    };
    claude.into_iter().chain([codex]).collect()
}

fn repo_copies(root: &Path) -> [Copy; 2] {
    [
        Copy {
            harness: "Claude Code",
            dir: root.join(".claude/skills/brief"),
            shown: ".claude/skills/brief".to_owned(),
        },
        Copy {
            harness: "Codex",
            dir: root.join(".agents/skills/brief"),
            shown: ".agents/skills/brief".to_owned(),
        },
    ]
}

fn repo_in_current_dir() -> Option<PathBuf> {
    repository_root(&env::current_dir().ok()?)
}

fn home_repository(root: &Path) -> bool {
    config::home().is_some_and(|home| fs::canonicalize(&home).unwrap_or(home) == root)
}

fn current_repo_copies() -> Option<[Copy; 2]> {
    let root = repo_in_current_dir().filter(|root| !home_repository(root))?;
    Some(repo_copies(&root))
}

fn write_skill(copies: impl IntoIterator<Item = Copy>) -> Result<()> {
    for copy in copies {
        let updated = FILES.iter().any(|(name, _)| copy.dir.join(name).exists());
        let failed = |_| {
            Error::new(format!("Could not write the skill in {}.", copy.shown))
                .with_log(config::UNEXPECTED)
        };
        fs::create_dir_all(&copy.dir).map_err(failed)?;
        for (name, text) in FILES {
            fs::write(copy.dir.join(name), text).map_err(failed)?;
        }
        let verb = if updated { "Updated" } else { "Wrote" };
        println!(
            "{verb} {}/SKILL.md and BRIEFING.md ({})",
            copy.shown, copy.harness
        );
    }
    Ok(())
}

fn differing(copies: impl IntoIterator<Item = Copy>) -> Vec<String> {
    copies
        .into_iter()
        .filter(|copy| {
            copy.dir.join("SKILL.md").exists()
                && FILES.iter().any(|(name, contents)| {
                    fs::read_to_string(copy.dir.join(name)).as_deref().ok() != Some(*contents)
                })
        })
        .map(|copy| copy.shown)
        .collect()
}

fn note_differing(copies: impl IntoIterator<Item = Copy>, whose: &str, command: &str) {
    let stale = differing(copies);
    if !stale.is_empty() {
        println!(
            "{whose} copy of the skill ({}) differs from this CLI's and was left as it is: {command} updates it.",
            stale.join(" and ")
        );
    }
}

pub(crate) fn stale_skill_copies() -> (Vec<String>, Vec<String>) {
    let user = config::home()
        .map(|home| differing(user_copies(&home)))
        .unwrap_or_default();
    let repo = if config::env_credential().is_none() {
        current_repo_copies()
            .map(differing)
            .unwrap_or_default()
            .into_iter()
            .map(|copy| format!("this repository's {copy}"))
            .collect()
    } else {
        Vec::new()
    };
    (user, repo)
}

// Every command that writes the user's level asks for these first, so a CLAUDE_CONFIG_DIR that can't
// be used is refused before anything is written.
fn user_settings(home: &Path) -> Result<Settings> {
    let (dir, shown) = claude_config(home).ok_or_else(|| Error::new(RELATIVE_CONFIG_DIR))?;
    Ok(Settings {
        file: dir.join("settings.json"),
        shown: format!("{shown}/settings.json"),
        command: "brief install --user",
    })
}

fn repo_settings(root: &Path) -> Settings {
    Settings {
        file: root.join(".claude/settings.json"),
        shown: ".claude/settings.json".to_owned(),
        command: "brief install --repo",
    }
}

fn entries() -> [(&'static str, Value); 2] {
    [
        (
            "Stop",
            json!({"type":"command", "command":format!("{GUARD}brief hook stop --limit {STOP_TIMEOUT}"), "asyncRewake":true, "timeout":STOP_TIMEOUT}),
        ),
        (
            "UserPromptSubmit",
            json!({"type":"command", "command":format!("{GUARD}brief hook prompt"), "timeout":10}),
        ),
    ]
}

fn ours(hook: &Value) -> bool {
    static COMMAND: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\bbrief hook (stop|prompt)\b").unwrap());
    hook["command"]
        .as_str()
        .is_some_and(|text| COMMAND.is_match(text))
}

fn read_settings(settings: &Settings) -> Option<Value> {
    let bytes = match fs::read(&settings.file) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Some(json!({})),
        Err(_) => return None,
    };
    let data: Value = serde_json::from_slice(&bytes).ok()?;
    let data_map = data.as_object()?;
    if let Some(hooks) = data_map.get("hooks") {
        let hooks = hooks.as_object()?;
        if ["Stop", "UserPromptSubmit"]
            .iter()
            .any(|name| hooks.get(*name).is_some_and(|event| !event.is_array()))
        {
            return None;
        }
    }
    Some(data)
}

fn write_settings(target: &Settings, value: &Value) -> Result<()> {
    let write = || -> io::Result<()> {
        let parent = target.file.parent().unwrap_or_else(|| Path::new("."));
        fs::create_dir_all(parent)?;
        // Claude's settings can be symlinked to maintained dotfiles.
        let path = fs::canonicalize(&target.file).unwrap_or_else(|_| target.file.clone());
        let folder = path.parent().unwrap_or(parent);
        // KNOWN ISSUE: the mode is looked up after the settings were read. A file moved aside in
        // between reads as new, so its contents are written with the umask's mode (0644 under
        // umask 022); restored before the rename, it is replaced by that wider file, and settings
        // that were 0600, with any secrets in their `env`, become readable by other users of the
        // computer. Only the person themself can cause it, within a few milliseconds.
        let existing = fs::metadata(&path)
            .ok()
            .map(|metadata| metadata.permissions());
        let mut builder = tempfile::Builder::new();
        // The temporary file is created no more open than the file it replaces, under the umask,
        // and given that file's mode before anything is written. A new settings file gets the
        // umask's mode, as any new file does and as in the Node CLI: a repository's is committed
        // and shared. tempfile's own 0600 is for secrets.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = existing
                .as_ref()
                .map_or(0o666, |existing| existing.mode() & 0o777);
            builder.permissions(fs::Permissions::from_mode(mode));
        }
        let mut temporary = builder.tempfile_in(folder)?;
        if let Some(existing) = existing {
            temporary.as_file().set_permissions(existing)?;
        }
        serde_json::to_writer_pretty(temporary.as_file_mut(), value)?;
        temporary.write_all(b"\n")?;
        temporary.persist(path).map_err(|failure| failure.error)?;
        Ok(())
    };
    write().map_err(|_| {
        Error::new(format!(
            "Could not write the Claude Code settings in {}.",
            target.shown
        ))
        .with_log(config::UNEXPECTED)
    })
}

fn merge_hooks(settings: &mut Value) -> (bool, bool) {
    let parent = settings.as_object_mut().expect("checked settings object");
    let hooks = parent
        .entry("hooks")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .expect("checked hooks object");
    let mut changed = false;
    let mut found = false;
    for (name, entry) in entries() {
        let groups = hooks
            .entry(name)
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .expect("checked event array");
        let mut placed = false;
        groups.retain_mut(|group| {
            let Some(rules) = group.get_mut("hooks").and_then(Value::as_array_mut) else {
                return true;
            };
            rules.retain_mut(|rule| {
                if !ours(rule) {
                    return true;
                }
                found = true;
                if placed {
                    changed = true;
                    return false;
                }
                placed = true;
                if *rule != entry {
                    changed = true;
                    *rule = entry.clone();
                }
                true
            });
            !rules.is_empty()
        });
        if !placed {
            groups.push(json!({"hooks":[entry]}));
            changed = true;
        }
    }
    (changed, found)
}

fn add_hooks(target: &Settings) -> Result<&'static str> {
    let Some(mut settings) = read_settings(target) else {
        eprintln!(
            "Skipped the Claude Code hooks: {} couldn't be read as Claude Code settings, so it was left as it is. Fix it, then run {}.",
            target.shown, target.command
        );
        return Ok("skipped-broken-settings");
    };
    let (changed, found) = merge_hooks(&mut settings);
    if !changed {
        println!("The Briefing Room hooks are already in {}.", target.shown);
        return Ok("already");
    }
    write_settings(target, &settings)?;
    let verb = if found {
        "Updated the Briefing Room hooks in"
    } else {
        "Added the Briefing Room hooks to"
    };
    println!(
        "{verb} {}.\n(Claude Code picks them up in new sessions.)",
        target.shown
    );
    Ok(if found { "updated" } else { "installed" })
}

fn strip_hooks(settings: &mut Value) -> bool {
    let Some(hooks) = settings.get_mut("hooks").and_then(Value::as_object_mut) else {
        return false;
    };
    let mut removed = false;
    let mut empty = Vec::new();
    for (event, groups) in &mut *hooks {
        let Some(groups) = groups.as_array_mut() else {
            continue;
        };
        groups.retain_mut(|group| {
            let Some(rules) = group.get_mut("hooks").and_then(Value::as_array_mut) else {
                return true;
            };
            let length = rules.len();
            rules.retain(|rule| !ours(rule));
            let touched = length != rules.len();
            removed |= touched;
            !touched || !rules.is_empty()
        });
        if groups.is_empty() {
            empty.push(event.clone());
        }
    }
    for event in empty {
        hooks.remove(&event);
    }
    if hooks.is_empty() {
        settings
            .as_object_mut()
            .expect("checked settings object")
            .remove("hooks");
    }
    removed
}

fn remove_hooks(target: &Settings) -> Result<&'static str> {
    let Some(mut settings) = read_settings(target) else {
        return Err(Error::new(format!(
            "{} couldn't be read as Claude Code settings, so nothing was changed. Fix it, then run {} --remove-hooks.",
            target.shown, target.command
        )));
    };
    if !strip_hooks(&mut settings) {
        println!(
            "No Briefing Room hooks in {}; nothing changed.",
            target.shown
        );
        return Ok("absent");
    }
    write_settings(target, &settings)?;
    clear_sessions();
    println!("Removed the Briefing Room hooks from {}.", target.shown);
    Ok("removed")
}

fn set_delay() -> &'static str {
    if config::env_credential().is_some() {
        return "variable";
    }
    // KNOWN ISSUE: a simultaneous pair can save a credential after this read and before the
    // rewrite, so the computer would need to be paired once more.
    let mut file = match config::read_file() {
        Ok(file) => file,
        Err(_) => {
            if let Ok(path) = config::config_path()
                && fs::metadata(&path).is_ok_and(|metadata| metadata.is_file())
                && fs::File::open(path).is_ok()
            {
                println!(
                    "Left the delay unset: {CONFIG_SHOWN} is not valid JSON. brief pair rewrites it."
                );
                return "corrupt";
            }
            println!("Left the delay unset: {CONFIG_SHOWN} can't be read.");
            return "unreadable";
        }
    };
    if let Some(value) = file.get("delay") {
        if let Some(seconds) = parse_delay(value) {
            println!(
                "Kept the delay of {} in {CONFIG_SHOWN}.",
                in_words(seconds as f64)
            );
        } else {
            println!(
                "Kept the delay in {CONFIG_SHOWN}, though it is not one brief can use: brief --help lists the forms it takes."
            );
        }
        return "kept";
    }
    let delay = if io::stdout().is_terminal() {
        "5m"
    } else {
        "3m"
    };
    file.insert("delay", json!(delay));
    if config::write_file(&file).is_err() {
        eprintln!("Warning: could not save the delay in {CONFIG_SHOWN}.");
        return "failed";
    }
    let length = if delay == "5m" {
        "5 minutes"
    } else {
        "3 minutes"
    };
    println!(
        "Set the delay to {length} in {CONFIG_SHOWN}: how long the user has to reply in the session before an agent sends a brief."
    );
    delay
}

fn print_hooks_note(target: &Settings) {
    let seconds = configured_delay().seconds;
    let wait = if seconds == 0 {
        "With a delay of 0 the Claude Code hooks don't wait: agents send a brief at once."
            .to_owned()
    } else {
        format!(
            "The Claude Code hooks wait {}, the delay, for the user after a turn that ends waiting on them, and wake the agent to send a brief if nobody replied.",
            in_words(seconds as f64)
        )
    };
    println!(
        "\n{wait} New sessions pick them up. To take them out: {} --remove-hooks.",
        target.command
    );
}

fn install_user(home: &Path, target: &Settings, hooks: bool) -> Result<&'static str> {
    write_skill(user_copies(home))?;
    if let Some(copies) = current_repo_copies() {
        note_differing(copies, "This repository's", "brief install --repo");
    }
    if hooks { add_hooks(target) } else { Ok("none") }
}

pub(crate) fn install(repo: bool, no_hooks: bool, remove: bool) -> Result<u8> {
    let (scope, target, hooks) = if repo {
        let root = repo_in_current_dir().ok_or_else(|| Error::new("Not inside a git repository. Run brief install --repo in the repository your agents work in, or brief install --user to set up Briefing Room for your user on this computer."))?;
        if home_repository(&root) {
            return Err(Error::new(
                "This repository's root is your home directory, whose skill and settings are your user's: run brief install --user for them.",
            ));
        }
        let target = repo_settings(&root);
        if remove {
            log(
                "install",
                &[("scope", "repo"), ("hooks", remove_hooks(&target)?)],
            );
            return Ok(0);
        }
        write_skill(repo_copies(&root))?;
        if let Some(home) = config::home() {
            note_differing(user_copies(&home), "Your user's", "brief install --user");
        }
        let hooks = if no_hooks {
            "none"
        } else {
            add_hooks(&target)?
        };
        ("repo", target, hooks)
    } else {
        let home = config::require_home()?;
        let target = user_settings(&home)?;
        if remove {
            log(
                "install",
                &[("scope", "user"), ("hooks", remove_hooks(&target)?)],
            );
            return Ok(0);
        }
        let hooks = install_user(&home, &target, !no_hooks)?;
        ("user", target, hooks)
    };
    log(
        "install",
        &[("scope", scope), ("hooks", hooks), ("delay", set_delay())],
    );
    if repo {
        println!(
            "\nNext:\n  1. Commit these files.\n  2. Set BRIEFING_TOKEN in the cloud environment to the credential the Briefing Room app shows under\n     Settings, Environments, \"Add a cloud environment\"."
        );
    }
    if hooks == "skipped-broken-settings" {
        return Ok(1);
    }
    if hooks != "none" {
        print_hooks_note(&target);
    }
    Ok(0)
}

pub(crate) fn pair_install() -> Result<()> {
    let home = config::require_home()?;
    let hooks = user_settings(&home)
        .and_then(|target| install_user(&home, &target, true))
        .unwrap_or_else(|err| {
            eprintln!("Warning: could not install the skill: {err}");
            "failed"
        });
    log(
        "install",
        &[("scope", "pair"), ("hooks", hooks), ("delay", set_delay())],
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installation_and_removal_preserve_other_settings_and_hooks() {
        let mut settings = json!({
            "env": {"some": "value"},
            "hooks": {
                "Stop": [
                    {"matcher": "one", "hooks": [{"command": "brief hook stop"}, {"command": "other"}]},
                    {"hooks": [{"command": "brief hook stop"}]}
                ],
                "Other": [{"hooks": [{"command":"other event command"}]}]
            }
        });
        assert_eq!(merge_hooks(&mut settings), (true, true));
        assert_eq!(merge_hooks(&mut settings), (false, true));
        assert_eq!(settings["hooks"]["Stop"].as_array().unwrap().len(), 1);
        assert_eq!(settings["hooks"]["Stop"][0]["matcher"], "one");
        assert!(strip_hooks(&mut settings));
        assert_eq!(
            settings,
            json!({
                "env": {"some": "value"},
                "hooks": {
                    "Stop": [{"matcher":"one", "hooks":[{"command":"other"}]}],
                    "Other": [{"hooks": [{"command":"other event command"}]}]
                }
            })
        );
    }
}
