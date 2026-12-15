use crate::config;
use regex::Regex;
use serde::{Deserialize, Deserializer, Serialize, de::Error as _};
use sha2::{Digest, Sha256};
use std::{
    cell::RefCell,
    env, fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process,
    sync::LazyLock,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use time::{OffsetDateTime, macros::format_description};

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};

// A record is read as the Node CLI reads one (node/docs/harness.md): a field that is there holds its
// own kind of value or the whole record is empty, so null is not taken for a missing field, a time is
// at most 2^53 - 1, the most the Node CLI holds exactly, and serde takes no 5.0 for a whole number.
#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Session {
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub hooks_active: bool,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "time")]
    pub prompt_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "present")]
    pub wait_pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "present")]
    pub wait_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "time")]
    pub wait_started_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "time")]
    pub wait_until: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "present")]
    pub delay_pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "time")]
    pub waiting_since: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "time")]
    pub woke_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "time")]
    pub brief_out_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "present")]
    pub brief_pid: Option<u32>,
}

fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    field: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(field).map(Some)
}

fn time<'de, D: Deserializer<'de>>(field: D) -> Result<Option<u64>, D::Error> {
    const MAX_TIME: u64 = (1 << 53) - 1;
    match u64::deserialize(field)? {
        time if time <= MAX_TIME => Ok(Some(time)),
        _ => Err(D::Error::custom("a time past 2^53 - 1")),
    }
}

impl Session {
    pub fn forget_wait(&mut self) {
        self.wait_pid = None;
        self.wait_token = None;
        self.wait_started_at = None;
        self.wait_until = None;
    }
}

pub(super) fn now() -> u64 {
    timestamp(SystemTime::now())
}

fn timestamp(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub(crate) fn state_dir() -> Option<PathBuf> {
    let base = env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .filter(|path| config::fully_qualified(path))
        .or_else(|| config::home().map(|home| home.join(".local/state")))?;
    Some(base.join("briefingroom"))
}

fn sessions_dir() -> Option<PathBuf> {
    state_dir().map(|dir| dir.join("sessions"))
}

fn valid_session(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn session_path(id: &str) -> Option<PathBuf> {
    sessions_dir()
        .filter(|_| valid_session(id))
        .map(|dir| dir.join(format!("{id}.json")))
}

pub(crate) fn create_private_dir(path: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    builder.mode(0o700);
    builder.create(path)
}

// The state files are a few dozen bytes: a bigger one is none that brief wrote.
const MAX_STATE_FILE: u64 = 4 * 1024;

/// One of the state files (the update check's, the notice's, a session record), or None unless a
/// regular file of at most 4 KiB is there, as when none is. It is opened without blocking and
/// checked once open, so a FIFO put at its name can't stall the command, and nothing can be swapped
/// in between a check and the open. Windows has no FIFOs.
pub(crate) fn read_state_file(path: &Path) -> Option<Vec<u8>> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    options.custom_flags(libc::O_NONBLOCK);
    let file = options.open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(MAX_STATE_FILE + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= MAX_STATE_FILE).then_some(bytes)
}

pub(super) fn read_session(id: &str) -> Session {
    session_path(id)
        .and_then(|path| read_state_file(&path))
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

pub(super) fn update_session(id: &str, change: impl FnOnce(&mut Session)) -> io::Result<Session> {
    let mut session = read_session(id);
    change(&mut session);
    if let Some(path) = session_path(id) {
        let folder = path.parent().expect("session directory");
        create_private_dir(folder)?;
        let mut file = tempfile::NamedTempFile::new_in(folder)?;
        serde_json::to_writer(file.as_file_mut(), &session)?;
        file.persist(path).map_err(|failure| failure.error)?;
    }
    Ok(session)
}

pub(super) fn agent_session() -> Option<String> {
    env::var("CLAUDE_CODE_SESSION_ID")
        .ok()
        .filter(|id| !id.is_empty())
}

pub(super) fn heard_from_user(id: &str) -> io::Result<&'static str> {
    let mut previous = (None, None);
    update_session(id, |session| {
        previous = (session.wait_pid, session.delay_pid);
        session.prompt_at = Some(now());
        session.forget_wait();
        session.delay_pid = None;
        session.waiting_since = None;
    })?;
    let wait = stop_process(previous.0, Recorded::Stop);
    let delay = stop_process(previous.1, Recorded::Delay);
    Ok(match (wait, delay) {
        (true, true) => "wait,delay",
        (true, false) => "wait",
        (false, true) => "delay",
        (false, false) => "none",
    })
}

pub(crate) fn answered() {
    if let Some(id) = agent_session() {
        let _ = heard_from_user(&id);
    }
}

pub(crate) struct BriefOut(Option<String>);

pub(crate) fn brief_out(waiting: bool) -> BriefOut {
    let id = agent_session();
    if let Some(id) = &id {
        let _ = update_session(id, |session| {
            session.brief_out_at = Some(now());
            if waiting {
                session.brief_pid = Some(process::id());
            }
        });
    }
    BriefOut(id.filter(|_| waiting))
}

impl Drop for BriefOut {
    fn drop(&mut self) {
        if let Some(id) = &self.0 {
            let _ = update_session(id, |session| {
                if session.brief_pid == Some(process::id()) {
                    session.brief_pid = None;
                }
            });
        }
    }
}

// A Stop hook installed at both levels receives identical input twice.
pub(super) fn claim_stop(id: &str, input: &str) -> io::Result<bool> {
    if !valid_session(id) {
        return Ok(true);
    }
    let hash = hex::encode(Sha256::digest(input));
    let Some(dir) = sessions_dir() else {
        return Ok(false);
    };
    let path = dir.join(format!("{id}.stop-{}", &hash[..16]));
    create_private_dir(&dir)?;
    let create = || {
        let mut options = fs::OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        options.mode(0o600);
        match options.open(&path) {
            Ok(_) => Ok(true),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(false),
            Err(error) => Err(error),
        }
    };
    if create()? {
        return Ok(true);
    }
    let modified = |path: &Path| fs::metadata(path).and_then(|metadata| metadata.modified());
    let claimed_at = modified(&path).ok();
    let time = claimed_at.map(timestamp).unwrap_or(0);
    let session = read_session(id);
    if now().saturating_sub(time) < 60_000
        && time
            >= session
                .prompt_at
                .unwrap_or(0)
                .max(session.waiting_since.unwrap_or(0))
    {
        return Ok(false);
    }
    let aside = path.with_extension(format!("{}.{}", &hash[..16], process::id()));
    if fs::rename(&path, &aside).is_err() {
        return create();
    }
    if modified(&aside).ok() != claimed_at {
        // Reinstall a claim created between our inspection and the rename without clobbering a newer one.
        let _ = fs::hard_link(&aside, &path);
        fs::remove_file(&aside)?;
        return Ok(false);
    }
    fs::remove_file(&aside)?;
    create()
}

pub(super) fn prune_sessions() {
    let day = Duration::from_secs(86_400);
    if let Some(paths) = sessions_dir().and_then(|dir| fs::read_dir(dir).ok()) {
        for entry in paths.flatten() {
            if entry
                .metadata()
                .ok()
                .and_then(|meta| meta.modified().ok())
                .and_then(|time| time.elapsed().ok())
                .is_some_and(|age| age > day)
            {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
}

pub(super) fn clear_sessions() {
    if let Some(paths) = sessions_dir().and_then(|dir| fs::read_dir(dir).ok()) {
        for entry in paths.flatten() {
            let _ = fs::remove_file(entry.path());
        }
    }
}

#[derive(Clone, Copy)]
pub(super) enum Recorded {
    Stop,
    Delay,
    Brief,
}

pub(super) fn live(pid: Option<u32>, recorded: Recorded) -> Option<u32> {
    let pid = pid.filter(|pid| *pid > 1 && *pid != process::id())?;
    let kind = running_command(pid)?;
    matches!(
        (recorded, kind),
        (Recorded::Stop, Recorded::Stop)
            | (Recorded::Delay, Recorded::Delay)
            | (Recorded::Brief, Recorded::Brief)
    )
    .then_some(pid)
}

#[cfg(target_os = "linux")]
fn running_command(pid: u32) -> Option<Recorded> {
    use std::os::unix::ffi::OsStrExt;
    let args = fs::read(format!("/proc/{pid}/cmdline")).ok()?;
    let mut args = args.split(|byte| *byte == 0);
    let basename = |arg| Path::new(std::ffi::OsStr::from_bytes(arg)).file_name();
    let mut binary = basename(args.next()?)?;
    if binary == "node" {
        binary = basename(args.next()?)?;
    }
    if binary != "brief" && binary != "brief.mjs" {
        return None;
    }
    match args.next()? {
        b"hook" if args.next()? == b"stop" => Some(Recorded::Stop),
        b"delay" => Some(Recorded::Delay),
        b"post" | b"wait" => Some(Recorded::Brief),
        _ => None,
    }
}

#[cfg(not(target_os = "linux"))]
fn running_command(pid: u32) -> Option<Recorded> {
    // An old pid can belong to an unrelated process. Only the executable and its leading
    // arguments can identify a brief command, not a later mention in the process's command line.
    let pid = pid.to_string();
    let output = process::Command::new("ps")
        .args(["-p", &pid, "-o", "command="])
        .env_remove("BRIEFING_TOKEN")
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    static BRIEF_PROCESS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:(?:[^\s]*/)?node\s+)?(?:[^\s]*/)?brief(?:\.mjs)?\s+(hook\s+stop|delay|post|wait)(?:\s|$)").unwrap()
    });
    let text = std::str::from_utf8(&output.stdout).ok()?.trim();
    match BRIEF_PROCESS.captures(text)?.get(1)?.as_str() {
        "delay" => Some(Recorded::Delay),
        "post" | "wait" => Some(Recorded::Brief),
        _ => Some(Recorded::Stop),
    }
}

pub(super) fn stop_process(pid: Option<u32>, command: Recorded) -> bool {
    #[cfg(unix)]
    if let Some(pid) = live(pid, command).and_then(|id| i32::try_from(id).ok()) {
        // The pid was positive and its current command matched the recorded kind.
        return unsafe { libc::kill(pid, libc::SIGTERM) } == 0;
    }
    #[cfg(not(unix))]
    let _ = (pid, command);
    false
}

thread_local! {
    static LOG_SESSION: RefCell<Option<String>> = const { RefCell::new(None) };
}

pub(super) fn log_session(id: &str) {
    LOG_SESSION.with(|current| *current.borrow_mut() = Some(id.to_owned()));
}

pub(crate) fn log(event: &str, fields: &[(&str, &str)]) {
    let _ = write_log(event, fields);
}

fn write_log(event: &str, fields: &[(&str, &str)]) -> io::Result<()> {
    let Some(dir) = state_dir() else {
        return Ok(());
    };
    create_private_dir(&dir)?;
    let file = dir.join("brief.log");
    if fs::metadata(&file).is_ok_and(|m| m.len() > 1024 * 1024) {
        fs::rename(&file, dir.join("brief.log.1"))?;
    }
    let mut options = fs::OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut out = options.open(&file)?;
    let session = LOG_SESSION
        .with(|current| current.borrow().clone())
        .or_else(agent_session);
    let time = OffsetDateTime::now_utc()
        .format(&format_description!(
            "[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z"
        ))
        .map_err(io::Error::other)?;
    let session: String = session.as_deref().unwrap_or("-").chars().take(8).collect();
    let mut line = format!("{time} {} {} {event}", field(&session), process::id());
    for (key, value) in fields {
        use std::fmt::Write as _;
        let _ = write!(line, " {key}={}", field(value));
    }
    line.push('\n');
    out.write_all(line.as_bytes())
}

fn field(value: &str) -> String {
    static URL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)([a-z][a-z0-9+.-]*://)[^\s/@]*@").unwrap());
    static SECRETS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?:bpk1|bp[ap])_[A-Za-z0-9_-]*").unwrap());
    let urls = URL.replace_all(value, "${1}<redacted>@");
    let safe: String = SECRETS
        .replace_all(&urls, "<redacted>")
        .chars()
        .take(300)
        .collect();
    if safe.is_empty()
        || safe
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '"' | '=' | '\\'))
    {
        serde_json::to_string(&safe).unwrap_or_default()
    } else {
        safe
    }
}
