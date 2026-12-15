//! Whether a newer version of this CLI is published. The answer comes from crates.io's index, never
//! from the Briefing Room server, which must not be able to tell people to install its code beside
//! their credential. Nothing is ever installed: `brief when` and `brief --version` only say so, and
//! the person updates it. How often it checks, and how often `brief when` says so, is the interval:
//! BRIEFING_UPDATE_CHECK, then the config file's `updateCheck`, then a day. The Node CLI does the
//! same against npm (node/docs/harness.md, "A newer version").

use crate::{
    api::read_capped,
    config,
    workflow::{
        DurationForms, create_private_dir, log, parse_duration, read_state_file, state_dir,
    },
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    env,
    io::Write,
    path::PathBuf,
    process::{Command, Stdio},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const CRATE: &str = "briefingprotocol-cli";
// The command the website and the README give. The notice names it with "or however they installed
// it" rather than work out how this copy was installed: the CLI never runs it.
pub(crate) const UPDATE_COMMAND: &str = "cargo install --locked briefingprotocol-cli";
const INDEX: &str = "https://index.crates.io";
// The sparse index keeps a crate of four or more characters at <first two>/<next two>/<name>.
const INDEX_PATH: &str = "br/ie/briefingprotocol-cli";
/// The hidden command a check runs as, in a process of its own.
pub(crate) const CHECK_COMMAND: &str = "__check-for-update";
const UPDATE_CHECK_VARIABLE: &str = "BRIEFING_UPDATE_CHECK";
const DAY_SECONDS: u64 = 24 * 60 * 60;
const INTERVAL: DurationForms = DurationForms {
    units: "smhd",
    digits: 8,
    max: 365 * DAY_SECONDS,
};
// Below an hour, a check could still be under way when the next starts, and the older answer could
// be saved over the newer; and an agent would be told the same news over and over.
const MIN_INTERVAL_SECONDS: u64 = 60 * 60;
const INTERVAL_FORMS: &str = "It takes whole seconds (3600), or a number with s, m, h or d (3600s, 90m, 12h, 7d), from 1 hour up to 365 days, or off (or 0) to turn the check off.";
const TIMEOUT: Duration = Duration::from_secs(5);
// One line of a few kilobytes per published version.
const MAX_REPLY: usize = 4 * 1024 * 1024;

/// What the checks write.
#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Cache {
    // When a check last started, so there is at most one an interval, whether or not it got an
    // answer.
    #[serde(skip_serializing_if = "Option::is_none")]
    checked_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    latest: Option<String>,
}

/// What `brief when` writes, in a file of its own so neither ever writes over what the other found:
/// when it last gave the notice, and of which version, so it gives it once an interval.
#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Notice {
    #[serde(skip_serializing_if = "Option::is_none")]
    shown_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shown: Option<String>,
}

pub(crate) struct Interval {
    /// Between checks, and between notices from `brief when`; 0 is off.
    pub seconds: u64,
    /// A line for `brief when`, when the one set is not an interval this takes, so the default is
    /// used.
    pub problem: Option<String>,
    pub invalid: Option<&'static str>,
}

/// The interval, read as the delay is: BRIEFING_UPDATE_CHECK when it is set and not empty, then the
/// config file's `updateCheck`, then a day; `off` or 0 turns the check and the notice off. One set
/// to a value it doesn't take is the default, never passed over for the next, and `problem` says so
/// without quoting it. Always off where BRIEFING_TOKEN is set: a cloud environment installs brief
/// afresh every session, so it is always current.
pub(crate) fn interval() -> Interval {
    let setting = |seconds| Interval {
        seconds,
        problem: None,
        invalid: None,
    };
    if config::env_credential().is_some() {
        return setting(0);
    }
    let value = env::var(UPDATE_CHECK_VARIABLE)
        .ok()
        .filter(|text| !text.is_empty())
        .map(|text| (Value::String(text), "variable"))
        .or_else(|| config::saved_setting("updateCheck").map(|value| (value, "config")));
    let Some((value, source)) = value else {
        return setting(DAY_SECONDS);
    };
    if value == "off" {
        return setting(0);
    }
    if let Some(seconds) = parse_duration(&value, &INTERVAL)
        .filter(|&seconds| seconds == 0 || seconds >= MIN_INTERVAL_SECONDS)
    {
        return setting(seconds);
    }
    let place = if source == "variable" {
        UPDATE_CHECK_VARIABLE.to_owned()
    } else {
        format!("The \"updateCheck\" in {}", config::display_path())
    };
    Interval {
        seconds: DAY_SECONDS,
        problem: Some(format!(
            "{place} is not an interval brief can use for its update check, so the default of 1 day is used. Tell the user so they can fix it. {INTERVAL_FORMS}"
        )),
        invalid: Some(source),
    }
}

// The interval in milliseconds, or None when the check is off.
fn interval_ms() -> Option<u64> {
    let seconds = interval().seconds;
    (seconds > 0).then(|| seconds * 1000)
}

// Whether `at` is within the last `span` milliseconds; a time in the future is not.
fn within(at: Option<u64>, span: u64) -> bool {
    let now = now();
    let at = at.unwrap_or(0);
    at <= now && now - at < span
}

// BRIEFING_ROOM_REGISTRY_URL is for tests. What a run with it finds, and the notice of it, are kept
// in files of their own, named for the address, so an index other than crates.io's can never put a
// version in front of a run without it.
fn registry() -> (String, String) {
    match env::var("BRIEFING_ROOM_REGISTRY_URL") {
        Ok(url) if !url.is_empty() => {
            let digest = hex::encode(Sha256::digest(url.as_bytes()));
            let suffix = format!("-{}", &digest[..16]);
            (url, suffix)
        }
        _ => (INDEX.to_owned(), String::new()),
    }
}

// `name` is "latest", what the checks found, or "notice", what `brief when` said.
fn state_path(name: &str) -> Option<PathBuf> {
    state_dir().map(|dir| dir.join(format!("crates-{name}{}.json", registry().1)))
}

fn read_state<T: Default + for<'de> Deserialize<'de>>(name: &str) -> T {
    state_path(name)
        .and_then(|path| read_state_file(&path))
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write_state(name: &str, value: &impl Serialize) -> std::io::Result<()> {
    let (Some(dir), Some(path)) = (state_dir(), state_path(name)) else {
        // Nothing kept means no claim, as in the Node CLI: a claim that succeeded without being kept
        // would start a check on every command.
        return Err(std::io::Error::other("no state directory"));
    };
    create_private_dir(&dir)?;
    let mut file = tempfile::NamedTempFile::new_in(&dir)?;
    file.write_all(&serde_json::to_vec(value)?)?;
    file.persist(path).map_err(|failure| failure.error)?;
    Ok(())
}

// A version is kept only as one that parses, as in the Node CLI, so whatever else a file there holds
// is never written back.
fn read_cache() -> Cache {
    let cache: Cache = read_state("latest");
    Cache {
        latest: cache.latest.filter(|latest| parse(latest).is_some()),
        ..cache
    }
}

fn read_notice() -> Notice {
    let notice: Notice = read_state("notice");
    Notice {
        shown: notice.shown.filter(|shown| parse(shown).is_some()),
        ..notice
    }
}

fn write_cache(cache: &Cache) -> std::io::Result<()> {
    write_state("latest", cache)
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

// A release version only: a prerelease, or anything else a registry could say, is never offered.
// Each part is a number as semver writes one, so never with a leading zero.
fn parse(version: &str) -> Option<[u64; 3]> {
    let mut parts = version.split('.').map(|part| {
        (!part.is_empty()
            && part.len() <= 9
            && part.bytes().all(|byte| byte.is_ascii_digit())
            && (part == "0" || !part.starts_with('0')))
        .then(|| part.parse().ok())
        .flatten()
    });
    let parsed = [parts.next()??, parts.next()??, parts.next()??];
    parts.next().is_none().then_some(parsed)
}

// Claims a check when none started within the interval: the time it wrote, or None when a check is
// not due or the claim can't be written.
// KNOWN ISSUE: the read and the write are separate, so two commands started together can both see
// no claim and both check, which costs one extra request of the registry. Rare, and harmless.
fn claim_check(interval: u64) -> Option<u64> {
    let mut cache = read_cache();
    if within(cache.checked_at, interval) {
        return None;
    }
    let now = now();
    cache.checked_at = Some(now);
    write_cache(&cache).ok()?;
    Some(now)
}

/// Starts a check in a process of its own, at most once an interval, and returns at once: the
/// command that starts it never waits for crates.io. The check is claimed before the process
/// starts, so one that fails is tried again an interval later.
pub(crate) fn start_check() {
    let Some(interval) = interval_ms() else {
        return;
    };
    let Some(claimed) = claim_check(interval) else {
        return;
    };
    let Ok(exe) = env::current_exe() else {
        return;
    };
    let mut command = Command::new(exe);
    command
        .arg(CHECK_COMMAND)
        .arg(claimed.to_string())
        .env_remove("BRIEFING_TOKEN")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // Its own process group, so a Ctrl-C at the terminal that ran the command doesn't reach it.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    if command.spawn().is_err() {
        log("update-check failed", &[("reason", "spawn")]);
    }
}

/// The check itself: one request to crates.io's index, the answer cached for `brief when` and
/// `brief --version`. Any failure is logged and otherwise silent. `claimed` is the start
/// `start_check` claimed for it; run any other way, it keeps to the same rules: nothing when the
/// check is off, and at most once an interval.
pub(crate) fn check(claimed: Option<&str>) -> u8 {
    let Some(interval) = interval_ms() else {
        return 0;
    };
    let holds_claim = claimed.is_some_and(|claimed| {
        read_cache().checked_at.map(|at| at.to_string()).as_deref() == Some(claimed)
    });
    if !holds_claim && claim_check(interval).is_none() {
        return 0;
    }
    match fetch_latest(&registry().0) {
        Ok(latest) => {
            let mut cache = read_cache();
            cache.latest = Some(latest.clone());
            let _ = write_cache(&cache);
            log("update-check", &[("latest", &latest)]);
        }
        Err(reason) => log("update-check failed", &[("reason", &reason)]),
    }
    0
}

fn fetch_latest(registry: &str) -> Result<String, String> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "runtime".to_owned())?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .no_proxy()
        .timeout(TIMEOUT)
        .build()
        .map_err(|_| "client".to_owned())?;
    let failed = |error: reqwest::Error| {
        if error.is_timeout() {
            "timeout"
        } else {
            "unreachable"
        }
        .to_owned()
    };
    let body = runtime.block_on(async {
        let mut reply = client
            .get(format!("{registry}/{INDEX_PATH}"))
            .send()
            .await
            .map_err(failed)?;
        if !reply.status().is_success() {
            return Err(format!("status-{}", reply.status().as_u16()));
        }
        read_capped(&mut reply, MAX_REPLY).await.map_err(failed)
    })?;
    body.as_deref()
        .and_then(newest_release)
        .ok_or_else(|| "unusable-reply".to_owned())
}

// The index has one JSON line per published version; the newest that is a release and not yanked.
fn newest_release(body: &[u8]) -> Option<String> {
    body.split(|&byte| byte == b'\n')
        .filter_map(|line| serde_json::from_slice::<Value>(line).ok())
        .filter(|entry| entry["name"] == CRATE && entry["yanked"] == false)
        .filter_map(|entry| {
            let version = entry["vers"].as_str()?.to_owned();
            Some((parse(&version)?, version))
        })
        .max()
        .map(|(_, version)| version)
}

// The newer version crates.io has, as the last check found it, which comes from crates.io and
// never from the server. None when this is the newest, or nothing is known.
fn newer(cache: &Cache) -> Option<String> {
    let latest = cache.latest.as_deref()?;
    (parse(latest)? > parse(env!("CARGO_PKG_VERSION"))?).then(|| latest.to_owned())
}

/// For `brief --version`: the newer version, every time it is asked, since a person asking for the
/// version wants to know, and stderr keeps it out of the way. It doesn't count as `brief when`'s
/// notice.
pub(crate) fn available() -> Option<String> {
    interval_ms()?;
    newer(&read_cache())
}

/// For `brief when`: the newer version, unless `brief when` gave the notice of it within the
/// interval, so an agent that runs it every session doesn't tell the user every time. A version
/// newer than the one last given is given at once. Recorded as given, in the notice's own file,
/// when it is returned.
/// KNOWN ISSUE: the read and the write of that record are separate, so two `brief when` run at the
/// same moment can both give the notice. Rare, and harmless: the user hears the same news twice.
pub(crate) fn to_announce() -> Option<String> {
    let interval = interval_ms()?;
    let latest = newer(&read_cache())?;
    let notice = read_notice();
    let newer_than_shown = notice
        .shown
        .as_deref()
        .and_then(parse)
        .is_none_or(|shown| parse(&latest) > Some(shown));
    if !newer_than_shown && within(notice.shown_at, interval) {
        return None;
    }
    let notice = Notice {
        shown_at: Some(now()),
        shown: Some(latest.clone()),
    };
    // A read-only state directory: the notice is given again next time.
    let _ = write_state("notice", &notice);
    Some(latest)
}
