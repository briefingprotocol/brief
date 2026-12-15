mod hooks;
mod install;
mod signals;
mod state;

use crate::{
    config,
    error::{Error, Result},
};
use regex::Regex;
use serde_json::Value;
use std::{
    env, fs,
    path::{Path, PathBuf},
    process,
    sync::LazyLock,
    time::Duration,
};

pub(crate) use hooks::hook;
pub(crate) use install::{install, pair_install, stale_skill_copies};
pub(crate) use signals::Signals;
pub(crate) use state::{answered, brief_out, create_private_dir, log, read_state_file, state_dir};

use state::{agent_session, now, read_session, update_session};

const DEFAULT_DELAY: u64 = 180;
const MAX_DELAY: u64 = 3600;
pub(crate) const EARLIER_LIMIT: u64 = 210;
pub(crate) const OPT_OUT: &str = "brief: off";

pub(crate) fn hooks_active() -> bool {
    agent_session().is_some_and(|id| read_session(&id).hooks_active)
}

pub(crate) fn hook_sleep_limit(limit: Option<u64>) -> u64 {
    limit.unwrap_or(EARLIER_LIMIT).saturating_sub(20)
}

pub(crate) struct Delay {
    pub seconds: u64,
    pub problem: Option<String>,
    pub invalid: Option<&'static str>,
}

/// What one setting takes: the units a number may end in (of s, m, h and d), at most how many
/// digits it has, and the most seconds.
pub(crate) struct DurationForms {
    pub units: &'static str,
    pub digits: usize,
    pub max: u64,
}

// The delay takes what it always has: up to four digits, seconds or minutes.
const DELAY: DurationForms = DurationForms {
    units: "sm",
    digits: 4,
    max: MAX_DELAY,
};

/// A length of time in seconds, from a variable's text or the config file's string or number:
/// whole seconds (90), or a number with one of `forms.units` (90s, 5m, 12h, 7d). The delay and the
/// update check's interval (update.rs) are both read with it, each with its own forms, as in the
/// Node CLI.
pub(crate) fn parse_duration(value: &Value, forms: &DurationForms) -> Option<u64> {
    if let Some(seconds) = value.as_f64() {
        return (seconds >= 0.0 && seconds <= forms.max as f64 && seconds.fract() == 0.0)
            .then_some(seconds as u64);
    }
    let text = value.as_str()?;
    let (number, scale) = match text.strip_suffix(|unit: char| forms.units.contains(unit)) {
        Some(number) => match text.as_bytes()[number.len()] {
            b's' => (number, 1),
            b'm' => (number, 60),
            b'h' => (number, 60 * 60),
            _ => (number, 24 * 60 * 60),
        },
        None => (text, 1),
    };
    if !(1..=forms.digits).contains(&number.len())
        || !number.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    let seconds = number.parse::<u64>().ok()? * scale;
    (seconds <= forms.max).then_some(seconds)
}

fn parse_delay(value: &Value) -> Option<u64> {
    parse_duration(value, &DELAY)
}

pub(crate) fn configured_delay() -> Delay {
    let setting = env::var("BRIEFING_DELAY")
        .ok()
        .filter(|text| !text.is_empty())
        .map(|text| (Value::String(text), "variable"))
        .or_else(|| config::saved_setting("delay").map(|value| (value, "config")));
    if let Some((value, source)) = setting {
        if let Some(seconds) = parse_delay(&value) {
            return Delay {
                seconds,
                invalid: None,
                problem: None,
            };
        }
        let setting = if source == "variable" {
            String::from("BRIEFING_DELAY")
        } else {
            format!("The \"delay\" in {}", config::display_path())
        };
        return Delay {
            seconds: DEFAULT_DELAY,
            invalid: Some(source),
            problem: Some(format!(
                "{setting} is not a delay brief can use, so the default of 3 minutes is used. Tell the user so they can fix it. It takes whole seconds (90), seconds or minutes (90s, 5m), or 0 to send briefs at once, up to 60 minutes."
            )),
        };
    }
    Delay {
        seconds: DEFAULT_DELAY,
        invalid: None,
        problem: None,
    }
}

pub(crate) fn in_words(seconds: f64) -> String {
    let (quantity, unit) = if seconds >= 60.0 && seconds % 60.0 == 0.0 {
        (seconds / 60.0, "minute")
    } else {
        (seconds, "second")
    };
    let plural = if quantity == 1.0 { "" } else { "s" };
    format!("{quantity} {unit}{plural}")
}

pub(crate) fn delay(given: Option<f64>) -> Result<u8> {
    if !config::locally_set_up() {
        return Err(Error::new(
            "Briefing Room is not set up here, so there is nothing to wait for. Carry on without it.",
        ));
    }
    let setting = configured_delay();
    let seconds = given.unwrap_or(setting.seconds as f64);
    let invalid = setting.invalid.map(|source| format!("invalid-{source}"));
    let mut fields = Vec::new();
    if let Some(invalid) = &invalid {
        fields.push(("delay", invalid.as_str()));
    }
    let id = agent_session();
    if setting.seconds > 0
        && let Some(id) = &id
        && read_session(id).hooks_active
    {
        update_session(id, |session| session.waiting_since = Some(now()))
            .map_err(|_| Error::new("Could not mark this session as waiting."))?;
        log("delay hooks-own-wait", &fields);
        println!(
            "The Briefing Room hook is watching this session and will wake you if the user does not reply. End your turn; in this session you only need brief delay when your turn ends waiting on the user without a question."
        );
        if let Some(problem) = setting.problem {
            println!("{problem}");
        }
        return Ok(0);
    }
    let signals =
        Signals::new(false).map_err(|_| Error::new("Could not set up the delay timer."))?;
    if let Some(id) = &id {
        update_session(id, |session| session.delay_pid = Some(process::id()))
            .map_err(|_| Error::new("Could not record this session's delay timer."))?;
    }
    let length = in_words(seconds);
    let seconds_field = seconds.to_string();
    fields.insert(0, ("seconds", &seconds_field));
    log("delay start", &fields);
    println!("Waiting {length}. Nothing is sent; stop this process to cancel.");
    if let Some(problem) = setting.problem {
        println!("{problem}");
    }
    let ms = (seconds * 1000.0).ceil();
    // Node's timer treats an out-of-range millisecond count as 1, so existing scripts do not hang.
    let duration = Duration::from_millis(if ms > i32::MAX as f64 { 1 } else { ms as u64 });
    let signal = signals.wait(duration);
    if let Some(id) = &id {
        let _ = update_session(id, |session| {
            if session.delay_pid == Some(process::id()) {
                session.delay_pid = None;
            }
        });
    }
    if let Some(signal) = signal {
        log("delay stopped", &[("signal", signal)]);
        return Ok(4);
    }
    log("delay done", &[]);
    let verb = if length.starts_with("1 ") {
        "has"
    } else {
        "have"
    };
    println!(
        "{length} {verb} passed. If the user has not replied since you started this, send what you are waiting on as a brief now, following the brief skill (or your Briefing Room instructions), and post it with brief post <file> --wait. If they have replied, do nothing."
    );
    Ok(0)
}

fn repository_root(dir: &Path) -> Option<PathBuf> {
    let start = fs::canonicalize(dir).unwrap_or_else(|_| {
        env::current_dir()
            .map(|pwd| pwd.join(dir))
            .unwrap_or_else(|_| dir.to_owned())
    });
    start
        .ancestors()
        // Any `.git`, a directory or a worktree's or a submodule's file, as in the Node CLI
        // (repo.ts), so both agree on which repository opts out and where install --repo writes.
        .find(|path| path.join(".git").exists())
        .map(Path::to_owned)
}

pub(crate) fn opted_out(dir: &Path) -> bool {
    repository_root(dir)
        .and_then(|root| fs::read_to_string(root.join("BRIEFING.md")).ok())
        .is_some_and(|text| opt_out_text(&text))
}

fn opt_out_text(text: &str) -> bool {
    static OFF: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)^[ \t]*brief:[ \t]*off[ \t]*$").unwrap());
    static FENCE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^ {0,3}(`{3,}|~{3,})").unwrap());
    let mut fence: Option<&str> = None;
    for line in text.split(['\r', '\n']) {
        let marker = FENCE.captures(line).and_then(|captures| captures.get(1));
        if let Some(open) = fence {
            if let Some(close) = marker
                && close.as_str().starts_with(open)
                && line[close.end()..].trim_matches([' ', '\t']).is_empty()
            {
                fence = None;
            }
            continue;
        }
        fence = marker.map(|m| m.as_str());
        if fence.is_none() && OFF.is_match(line) {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn repository_lookup_stops_at_the_nearest_git_of_any_kind() {
        let scratch = tempfile::tempdir().unwrap();
        let root = scratch.path().canonicalize().unwrap();
        let child = root.join("child");
        let marker = child.join(".git");
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::create_dir_all(&child).unwrap();
        assert_eq!(repository_root(&child), Some(root.clone()));
        // An empty `.git` directory counts, as in the Node CLI.
        fs::create_dir(&marker).unwrap();
        assert_eq!(repository_root(&child), Some(child.clone()));
        fs::remove_dir(&marker).unwrap();
        fs::write(marker, "gitdir: ../.git\n").unwrap();
        assert_eq!(repository_root(&child), Some(child));
    }

    #[test]
    fn the_delay_and_repository_override_match_the_node_forms() {
        assert_eq!(parse_delay(&json!("5m")), Some(300));
        assert_eq!(parse_delay(&json!(0.0)), Some(0));
        assert_eq!(parse_delay(&json!("60m")), Some(3600));
        assert_eq!(parse_delay(&json!("61m")), None);
        assert_eq!(parse_delay(&json!("5m\n")), None);
        assert_eq!(parse_delay(&json!(2.5)), None);
        assert_eq!(parse_delay(&json!("1h")), None);
        assert_eq!(parse_delay(&json!("00000")), None);
        let any = DurationForms {
            units: "smhd",
            digits: 8,
            max: u64::MAX,
        };
        assert_eq!(parse_duration(&json!("7d"), &any), Some(604_800));
        assert_eq!(parse_duration(&json!("12h"), &any), Some(43_200));
        assert_eq!(parse_duration(&json!("d"), &any), None);
        assert!(!opt_out_text("Text\n~~~ md\nBRIEF: OFF\n~~~\n"));
        assert!(opt_out_text("Text\r\n BrIeF:\t OfF \r\n"));
    }
}
