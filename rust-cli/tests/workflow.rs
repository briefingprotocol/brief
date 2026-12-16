#![cfg(unix)]

use serde_json::{Value, json};
use std::{
    fs,
    io::{Read, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tempfile::TempDir;

struct Scratch {
    dir: TempDir,
    home: PathBuf,
    repo: PathBuf,
}

impl Scratch {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let repo = dir.path().join("repo");
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        Self { dir, home, repo }
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_brief"));
        command
            .args(args)
            .current_dir(&self.repo)
            .env("HOME", &self.home)
            .env("XDG_STATE_HOME", self.dir.path().join("state"))
            // No test asks crates.io whether a newer brief is out; the tests of that check turn it
            // back on.
            .env("BRIEFING_UPDATE_CHECK", "0")
            .env_remove("BRIEFING_ROOM_REGISTRY_URL")
            .env_remove("BRIEFING_TOKEN")
            .env_remove("BRIEFING_API_URL")
            .env_remove("BRIEFING_DELAY")
            .env_remove("CLAUDE_CONFIG_DIR")
            .env_remove("CLAUDE_CODE_SESSION_ID");
        command
    }

    fn hook(&self, event: &str, input: Value, args: &[&str]) -> Output {
        let mut child = self
            .command(&["hook", event])
            .args(args)
            .env("BRIEFING_TOKEN", "configured")
            .env("BRIEFING_DELAY", "5s")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(input.to_string().as_bytes())
            .unwrap();
        child.wait_with_output().unwrap()
    }
}

fn load(path: &Path) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

#[test]
fn missing_absolute_home_never_writes_in_the_repository() {
    let scratch = Scratch::new();
    for args in [&["pair", "--token"][..], &["install", "--user"][..]] {
        let output = scratch
            .command(args)
            .env("HOME", ".")
            .env_remove("XDG_STATE_HOME")
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert!(
            String::from_utf8_lossy(&output.stderr)
                .contains("Could not determine the home directory")
        );
    }
    for path in [".config", ".local", ".claude", ".agents"] {
        assert!(!scratch.repo.join(path).exists());
    }
}

#[test]
fn a_relative_claude_config_dir_is_never_taken_for_the_users_own() {
    let scratch = Scratch::new();
    // Relative, it would name the checkout's .claude, where nothing of the user's may go.
    fs::create_dir_all(scratch.repo.join(".claude")).unwrap();
    let refused = "brief: CLAUDE_CONFIG_DIR is not an absolute path. Set it to its absolute path, or unset it.\n";
    for args in [
        &["install"][..],
        &["install", "--user"],
        &["install", "--no-hooks"],
        &["install", "--remove-hooks"],
    ] {
        let output = scratch
            .command(args)
            .env("CLAUDE_CONFIG_DIR", ".claude")
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1), "{args:?}");
        assert_eq!(String::from_utf8_lossy(&output.stdout), "", "{args:?}");
        assert_eq!(String::from_utf8_lossy(&output.stderr), refused, "{args:?}");
    }
    let untouched = |scratch: &Scratch| {
        assert_eq!(
            fs::read_dir(scratch.repo.join(".claude")).unwrap().count(),
            0
        );
        assert!(!scratch.home.join(".agents").exists());
    };
    untouched(&scratch);
    assert!(!scratch.home.join(".config").exists());

    // Pairing works, and its install is refused as a warning, as any failure of it is. The fake
    // relay answers the welcome brief with what no server would, which is only a warning too.
    let (relay, _) = fake_index(200, r#"{"briefs":[]}"#.into());
    let mut pair = scratch
        .command(&["pair", "--token"])
        .env("CLAUDE_CONFIG_DIR", ".claude")
        .env("BRIEFING_API_URL", &relay)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    pair.stdin
        .take()
        .unwrap()
        .write_all(test_credential().as_str().unwrap().as_bytes())
        .unwrap();
    let paired = pair.wait_with_output().unwrap();
    let stderr = String::from_utf8_lossy(&paired.stderr);
    assert!(paired.status.success(), "{stderr}");
    assert!(
        stderr.lines().any(|line| line
            == "Warning: could not install the skill: CLAUDE_CONFIG_DIR is not an absolute path. Set it to its absolute path, or unset it."),
        "{stderr}"
    );
    untouched(&scratch);

    // --repo never uses it, and with when reads the user's copies without Claude Code's.
    let in_repo = scratch
        .command(&["install", "--repo"])
        .env("CLAUDE_CONFIG_DIR", ".claude")
        .output()
        .unwrap();
    assert!(in_repo.status.success());
    assert!(scratch.repo.join(".claude/skills/brief/SKILL.md").is_file());
    fs::create_dir_all(scratch.home.join(".agents/skills/brief")).unwrap();
    fs::write(
        scratch.home.join(".agents/skills/brief/SKILL.md"),
        "an older skill",
    )
    .unwrap();
    fs::write(
        scratch.repo.join(".claude/skills/brief/SKILL.md"),
        "an older skill",
    )
    .unwrap();
    let when = scratch
        .command(&["when"])
        .env("CLAUDE_CONFIG_DIR", ".claude")
        .env("BRIEFING_API_URL", &relay)
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&when.stdout);
    assert!(when.status.success(), "{stdout}");
    assert_eq!(
        stdout
            .lines()
            .filter(|line| line.starts_with("The brief skill"))
            .collect::<Vec<_>>(),
        [
            "The brief skill in ~/.agents/skills/brief and this repository's .claude/skills/brief is not the one this brief CLI installs. Tell the user: one of them is out of date. brief install --user updates their user's copy, and brief install --repo the repository's, for them to commit."
        ]
    );

    let unset = scratch
        .command(&["install", "--user"])
        .env("CLAUDE_CONFIG_DIR", "")
        .output()
        .unwrap();
    assert!(unset.status.success());
    assert!(scratch.home.join(".claude/skills/brief/SKILL.md").is_file());
    assert!(scratch.home.join(".claude/settings.json").is_file());

    // An absolute one is where Claude Code's skill and settings go.
    let absolute = scratch.dir.path().join("claude-config");
    let moved = scratch
        .command(&["install", "--user"])
        .env("CLAUDE_CONFIG_DIR", &absolute)
        .output()
        .unwrap();
    assert!(moved.status.success());
    assert!(absolute.join("skills/brief/SKILL.md").is_file());
    assert!(absolute.join("settings.json").is_file());
}

#[test]
fn installs_to_the_selected_scope_and_removes_only_its_hooks() {
    let scratch = Scratch::new();
    let settings = scratch.home.join(".claude/settings.json");
    fs::create_dir_all(settings.parent().unwrap()).unwrap();
    let original = json!({
        "env": {"COLOR":"blue"},
        "hooks": {"Stop":[{"hooks":[{"type":"command", "command":"other-tool"}]}]}
    });
    fs::write(&settings, original.to_string()).unwrap();
    let override_file = scratch.repo.join("BRIEFING.md");
    fs::write(&override_file, "Our own instructions.\n").unwrap();

    assert!(
        scratch
            .command(&["install", "--user"])
            .output()
            .unwrap()
            .status
            .success()
    );
    assert!(scratch.home.join(".agents/skills/brief/SKILL.md").is_file());
    assert!(
        scratch
            .home
            .join(".claude/skills/brief/BRIEFING.md")
            .is_file()
    );
    assert!(!scratch.repo.join(".claude").exists());
    let installed = load(&settings);
    assert_eq!(installed["hooks"]["Stop"][0], original["hooks"]["Stop"][0]);
    assert_eq!(installed["hooks"]["Stop"][1]["hooks"][0]["timeout"], 3630);
    assert_eq!(
        load(&scratch.home.join(".config/briefingroom/config.json"))["delay"],
        "3m"
    );

    assert!(
        scratch
            .command(&["install", "--repo", "--no-hooks"])
            .output()
            .unwrap()
            .status
            .success()
    );
    assert!(scratch.repo.join(".agents/skills/brief/SKILL.md").is_file());
    assert!(!scratch.repo.join(".claude/settings.json").exists());
    assert_eq!(
        fs::read_to_string(&override_file).unwrap(),
        "Our own instructions.\n"
    );
    assert_eq!(load(&settings), installed);

    assert!(
        scratch
            .command(&["install", "--remove-hooks"])
            .output()
            .unwrap()
            .status
            .success()
    );
    assert_eq!(load(&settings), original);
    assert!(scratch.home.join(".agents/skills/brief/SKILL.md").is_file());

    // A new settings file gets the mode any new file gets, since a repository's is committed and
    // shared; the config file, which holds the credential once paired, stays the owner's alone.
    assert!(
        scratch
            .command(&["install", "--repo"])
            .output()
            .unwrap()
            .status
            .success()
    );
    let probe = scratch.dir.path().join("probe");
    fs::write(&probe, "").unwrap();
    assert_eq!(
        mode(&scratch.repo.join(".claude/settings.json")),
        mode(&probe)
    );
    assert_eq!(
        mode(&scratch.home.join(".config/briefingroom/config.json")),
        0o600
    );
}

fn mode(path: &Path) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    fs::metadata(path).unwrap().permissions().mode() & 0o777
}

#[test]
fn the_log_says_why_a_command_failed_without_quoting_its_arguments() {
    let scratch = Scratch::new();
    for args in [&["list"][..], &["nosuch-command"][..]] {
        assert_eq!(
            scratch.command(args).output().unwrap().status.code(),
            Some(1)
        );
    }
    let log = fs::read_to_string(scratch.dir.path().join("state/briefingroom/brief.log")).unwrap();
    assert!(
        log.contains(r#"error command=list exit=1 message="Briefing Room is not set up here. "#)
    );
    assert!(log.contains(r#"error command=- exit=1 message="Unknown command.""#));
    assert!(!log.contains("nosuch-command"));
}

// As the Node CLI does: output to a reader that has gone is lost, and the command still does all
// its work and exits as it would have.
#[test]
fn a_closed_output_pipe_loses_the_output_but_not_the_work() {
    let scratch = Scratch::new();
    let closed = || {
        let (reader, writer) = std::io::pipe().unwrap();
        drop(reader);
        writer
    };
    let install = scratch
        .command(&["install", "--user"])
        .stdout(closed())
        .output()
        .unwrap();
    assert_eq!(install.status.code(), Some(0), "{install:?}");
    assert!(install.stderr.is_empty(), "{install:?}");
    assert!(scratch.home.join(".agents/skills/brief/SKILL.md").is_file());
    assert!(scratch.home.join(".claude/settings.json").is_file());

    let unknown = scratch
        .command(&["nosuch-command"])
        .stderr(closed())
        .output()
        .unwrap();
    assert_eq!(unknown.status.code(), Some(1), "{unknown:?}");
}

#[test]
fn a_real_prompt_interrupts_a_timer_but_a_task_notification_leaves_it_running() {
    let scratch = Scratch::new();
    let mut timer = scratch
        .command(&["delay", "4"])
        .env("BRIEFING_TOKEN", "configured")
        .env("CLAUDE_CODE_SESSION_ID", "interruption-test")
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let session = scratch
        .dir
        .path()
        .join("state/briefingroom/sessions/interruption-test.json");
    let deadline = Instant::now() + Duration::from_secs(2);
    while !session.is_file() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }
    let notification = scratch.hook(
        "prompt",
        json!({"session_id":"interruption-test","prompt":"<task-notification>"}),
        &[],
    );
    assert!(notification.status.success(), "{notification:?}");
    assert!(timer.try_wait().unwrap().is_none());
    let prompt = scratch.hook(
        "prompt",
        json!({"session_id":"interruption-test","prompt":"I have an answer."}),
        &[],
    );
    assert!(prompt.status.success(), "{prompt:?}");
    assert_eq!(timer.wait_with_output().unwrap().status.code(), Some(4));
    assert!(load(&session).get("delayPid").is_none());
}

#[test]
fn a_stop_wakes_once_and_an_opted_out_repository_stays_quiet() {
    let scratch = Scratch::new();
    let question = json!({"session_id":"stop-test","last_assistant_message":"Should I proceed?"});
    let wake = scratch.hook("stop", question.clone(), &["--limit", "20"]);
    assert_eq!(wake.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&wake.stderr).contains("send it as a brief now"));
    let duplicate = scratch.hook("stop", question, &["--limit", "20"]);
    assert!(duplicate.status.success());
    assert!(duplicate.stderr.is_empty());
    fs::write(scratch.repo.join("BRIEFING.md"), "brief: off\n").unwrap();
    let opted_out = scratch.hook(
        "stop",
        json!({"session_id":"opt-out","last_assistant_message":"A second question?"}),
        &["--limit", "20"],
    );
    assert!(opted_out.status.success());
    assert!(opted_out.stdout.is_empty() && opted_out.stderr.is_empty());
    let when = scratch
        .command(&["when"])
        .env("BRIEFING_TOKEN", "configured")
        .output()
        .unwrap();
    assert_eq!(when.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&when.stdout).contains("This repository opts out"));
}

#[test]
fn installed_stop_hook_passes_the_wake_through_the_shell() {
    let scratch = Scratch::new();
    assert!(
        scratch
            .command(&["install", "--user"])
            .output()
            .unwrap()
            .status
            .success()
    );
    let settings = load(&scratch.home.join(".claude/settings.json"));
    let stop = settings["hooks"]["Stop"][0]["hooks"][0]["command"]
        .as_str()
        .unwrap();
    let bin = scratch.dir.path().join("bin");
    let empty = scratch.dir.path().join("empty");
    for dir in [&bin, &empty] {
        fs::create_dir(dir).unwrap();
    }
    std::os::unix::fs::symlink(env!("CARGO_BIN_EXE_brief"), bin.join("brief")).unwrap();
    let input = scratch.dir.path().join("hook.json");
    fs::write(
        &input,
        r#"{"session_id":"installed","last_assistant_message":"Should I proceed?"}"#,
    )
    .unwrap();
    let invoke = |path: &Path| {
        Command::new("/bin/sh")
            .args(["-c", stop])
            .current_dir(&scratch.repo)
            .env_clear()
            .env("PATH", path)
            .env("HOME", &scratch.home)
            .env("BRIEFING_TOKEN", "configured")
            .env("BRIEFING_DELAY", "1")
            .env("XDG_STATE_HOME", scratch.dir.path().join("state"))
            .stdin(fs::File::open(&input).unwrap())
            .output()
            .unwrap()
    };
    let installed = invoke(&bin);
    assert_eq!(installed.status.code(), Some(2));
    assert!(
        String::from_utf8_lossy(&installed.stderr)
            .starts_with("The user has not replied for 1 second.")
    );
    let missing = invoke(&empty);
    assert!(missing.status.success());
    assert!(missing.stdout.is_empty() && missing.stderr.is_empty());
}

// A stand-in for crates.io's sparse index: answers every request with `status` and `body`, and
// keeps each request's path.
fn fake_index(status: u16, body: String) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let requests = Arc::new(Mutex::new(Vec::new()));
    let seen = requests.clone();
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut request = [0; 4096];
            let read = stream.read(&mut request).unwrap_or(0);
            let line = String::from_utf8_lossy(&request[..read]);
            let path = line.split(' ').nth(1).unwrap_or_default().to_owned();
            seen.lock().unwrap().push(path);
            let _ = write!(
                stream,
                "HTTP/1.1 {status} Reply\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    (url, requests)
}

const OWN: &str = env!("CARGO_PKG_VERSION");

// What a check against the fake index found: a run with BRIEFING_ROOM_REGISTRY_URL keeps it in a
// file of its own, never crates-latest.json.
fn override_cache(scratch: &Scratch) -> Option<PathBuf> {
    fs::read_dir(scratch.dir.path().join("state/briefingroom"))
        .ok()?
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .find(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with("crates-latest-"))
        })
}

const NOTICE: &str = "brief: A newer version, 99.0.0, is out. If you are an agent, don't update it yourself: tell the user, who can update it with cargo install --locked briefingprotocol-cli, or however they installed it.\n";

#[test]
fn a_daily_check_of_crates_io_tells_of_a_newer_release_once_known() {
    let scratch = Scratch::new();
    let index = [
        format!(r#"{{"name":"briefingprotocol-cli","vers":"{OWN}","yanked":false}}"#),
        r#"{"name":"briefingprotocol-cli","vers":"99.0.0","yanked":false}"#.into(),
        r#"{"name":"briefingprotocol-cli","vers":"100.0.0","yanked":true}"#.into(),
        r#"{"name":"briefingprotocol-cli","vers":"101.0.0-rc.1","yanked":false}"#.into(),
    ]
    .join("\n");
    let (url, requests) = fake_index(200, index);
    let version = |check: &str, token: bool| {
        let mut command = scratch.command(&["--version"]);
        command
            .env("BRIEFING_UPDATE_CHECK", check)
            .env("BRIEFING_ROOM_REGISTRY_URL", &url);
        if token {
            command.env("BRIEFING_TOKEN", "configured");
        }
        let output = command.output().unwrap();
        assert!(output.status.success());
        assert!(String::from_utf8_lossy(&output.stdout).starts_with(OWN));
        String::from_utf8(output.stderr).unwrap()
    };
    // Unset, so the default of a day. The first run only starts the check, in the background, so it
    // has nothing to say yet.
    assert_eq!(version("", false), "");
    let started = Instant::now();
    while !override_cache(&scratch)
        .and_then(|cache| fs::read_to_string(cache).ok())
        .is_some_and(|text| text.contains("99.0.0"))
    {
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "the check never wrote what the index said"
        );
        thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(*requests.lock().unwrap(), ["/br/ie/briefingprotocol-cli"]);

    // A person asking for the version is told every time.
    assert_eq!(version("", false), NOTICE);
    assert_eq!(version("1d", false), NOTICE);
    // A cloud environment installs brief afresh each session, and the variable turns it all off.
    assert_eq!(version("1d", true), "");
    assert_eq!(version("0", false), "");
    // Once a day: none of those started another check.
    thread::sleep(Duration::from_millis(200));
    assert_eq!(requests.lock().unwrap().len(), 1);

    // A run without the test registry reads crates.io's own answer, which says nothing newer, so
    // what the test registry said never reaches it.
    let state = scratch.dir.path().join("state/briefingroom");
    assert!(!state.join("crates-latest.json").exists());
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis();
    fs::write(
        state.join("crates-latest.json"),
        format!(r#"{{"checkedAt":{now},"latest":"{OWN}"}}"#),
    )
    .unwrap();
    let plain = scratch
        .command(&["--version"])
        .env("BRIEFING_UPDATE_CHECK", "1d")
        .output()
        .unwrap();
    assert!(plain.status.success() && plain.stderr.is_empty());
}

#[test]
fn with_a_relative_home_a_checkouts_config_file_never_sets_the_interval() {
    let scratch = Scratch::new();
    let config = scratch.repo.join(".config/briefingroom");
    fs::create_dir_all(&config).unwrap();
    fs::write(config.join("config.json"), r#"{"updateCheck":"off"}"#).unwrap();
    let state = scratch.dir.path().join("state/briefingroom");
    fs::create_dir_all(&state).unwrap();
    fs::write(
        state.join("crates-latest.json"),
        json!({"checkedAt": now_ms(), "latest": "99.0.0"}).to_string(),
    )
    .unwrap();
    let output = scratch
        .command(&["--version"])
        .env("HOME", ".")
        .env("BRIEFING_UPDATE_CHECK", "")
        .output()
        .unwrap();
    assert!(output.status.success());
    assert_eq!(String::from_utf8(output.stderr).unwrap(), NOTICE);
}

#[test]
fn the_check_run_directly_keeps_to_the_rules_and_a_failure_says_nothing() {
    let scratch = Scratch::new();
    let (url, requests) = fake_index(500, r#"{"vers":"99.0.0"}"#.into());
    let check = |setting: &str| {
        let output = scratch
            .command(&["__check-for-update"])
            .env("BRIEFING_UPDATE_CHECK", setting)
            .env("BRIEFING_ROOM_REGISTRY_URL", &url)
            .output()
            .unwrap();
        assert!(output.status.success());
        assert!(output.stdout.is_empty() && output.stderr.is_empty());
    };

    // Off is off, even for the hidden command.
    check("0");
    assert_eq!(requests.lock().unwrap().len(), 0);

    // Run directly, it claims the day itself, so a second run that day asks nothing.
    check("1d");
    check("1d");
    assert_eq!(requests.lock().unwrap().len(), 1);
    let cache: Value =
        serde_json::from_str(&fs::read_to_string(override_cache(&scratch).unwrap()).unwrap())
            .unwrap();
    assert!(cache["checkedAt"].is_u64() && cache.get("latest").is_none());
    assert!(
        fs::read_to_string(scratch.dir.path().join("state/briefingroom/brief.log"))
            .unwrap()
            .ends_with(" update-check failed reason=status-500\n")
    );
}

const HOUR_MS: u64 = 60 * 60 * 1000;

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

// The file a run against the index at `url` keeps what it found in ("latest"), or what `brief when`
// said of it ("notice").
fn state_for(scratch: &Scratch, url: &str, name: &str) -> PathBuf {
    use sha2::{Digest, Sha256};
    let digest = hex::encode(Sha256::digest(url.as_bytes()));
    scratch.dir.path().join(format!(
        "state/briefingroom/crates-{name}-{}.json",
        &digest[..16]
    ))
}

fn cache_for(scratch: &Scratch, url: &str) -> PathBuf {
    state_for(scratch, url, "latest")
}

fn write_cache(scratch: &Scratch, url: &str, cache: Value) {
    let path = cache_for(scratch, url);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, cache.to_string()).unwrap();
}

fn write_config(scratch: &Scratch, config: Value) {
    let dir = scratch.home.join(".config/briefingroom");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("config.json"), config.to_string()).unwrap();
}

const FORMS: &str = "Tell the user so they can fix it. It takes whole seconds (3600), or a number with s, m, h or d (3600s, 90m, 12h, 7d), from 1 hour up to 365 days, or off (or 0) to turn the check off.";

#[test]
fn the_interval_comes_from_the_variable_then_the_config_file_then_a_day() {
    let scratch = Scratch::new();
    let index = format!(r#"{{"name":"briefingprotocol-cli","vers":"{OWN}","yanked":false}}"#);
    let (url, requests) = fake_index(200, index);
    // The last check started 13 hours ago: due at 12h, not at a day.
    let checks = |update_check: Option<Value>, variable: &str| {
        let mut config = json!({});
        if let Some(value) = update_check {
            config["updateCheck"] = value;
        }
        write_config(&scratch, config);
        write_cache(
            &scratch,
            &url,
            json!({"checkedAt": now_ms() - 13 * HOUR_MS, "latest": OWN}),
        );
        let before = requests.lock().unwrap().len();
        let output = scratch
            .command(&["__check-for-update"])
            .env("BRIEFING_UPDATE_CHECK", variable)
            .env("BRIEFING_ROOM_REGISTRY_URL", &url)
            .output()
            .unwrap();
        assert!(output.status.success());
        assert!(output.stdout.is_empty() && output.stderr.is_empty());
        requests.lock().unwrap().len() - before
    };
    assert_eq!(checks(None, ""), 0);
    assert_eq!(checks(Some(json!("1d")), ""), 0);
    assert_eq!(checks(Some(json!("12h")), ""), 1);
    assert_eq!(checks(Some(json!(43200)), ""), 1);
    // The variable wins over the file, both ways.
    assert_eq!(checks(Some(json!("1d")), "12h"), 1);
    assert_eq!(checks(Some(json!("12h")), "7d"), 0);
    assert_eq!(checks(Some(json!("off")), "12h"), 1);
    for off in ["off", "0", "0d"] {
        assert_eq!(checks(Some(json!("12h")), off), 0, "{off}");
    }
    assert_eq!(checks(Some(json!("off")), ""), 0);
    assert_eq!(checks(Some(json!(0)), ""), 0);
    // One it doesn't take is the default of a day, never passed over for the file.
    assert_eq!(checks(Some(json!("12h")), "soon"), 0);
    assert_eq!(checks(Some(json!("12 hours")), ""), 0);
    assert_eq!(checks(Some(json!("366d")), ""), 0);
    // Nor is one under an hour, but an hour is.
    for short in ["59m", "3599", "3599s", "1s", "1"] {
        assert_eq!(checks(Some(json!("12h")), short), 0, "{short}");
    }
    assert_eq!(checks(Some(json!(3599)), ""), 0);
    assert_eq!(checks(Some(json!("1h")), ""), 1);
    assert_eq!(checks(Some(json!("12h")), "3600"), 1);
    assert_eq!(checks(Some(json!("12h")), "60m"), 1);
    assert_eq!(requests.lock().unwrap().len(), 7);

    // Off, there is no notice either.
    write_cache(
        &scratch,
        &url,
        json!({"checkedAt": now_ms(), "latest": "99.0.0"}),
    );
    write_config(&scratch, json!({"updateCheck": "off"}));
    let version = scratch
        .command(&["--version"])
        .env("BRIEFING_UPDATE_CHECK", "")
        .env("BRIEFING_ROOM_REGISTRY_URL", &url)
        .output()
        .unwrap();
    assert!(version.status.success() && version.stderr.is_empty());
}

#[test]
fn brief_when_gives_the_notice_once_an_interval_and_a_newer_version_at_once() {
    let scratch = Scratch::new();
    let (relay, _) = fake_index(200, r#"{"briefs":[]}"#.into());
    let (url, requests) = fake_index(200, String::new());
    let credential = test_credential();
    let paired = |update_check: Value| {
        write_config(
            &scratch,
            json!({"credential": credential, "apiUrl": relay, "updateCheck": update_check}),
        );
    };
    let when = |interval: &str| {
        let output = scratch
            .command(&["when"])
            .env("BRIEFING_UPDATE_CHECK", interval)
            .env("BRIEFING_ROOM_REGISTRY_URL", &url)
            .output()
            .unwrap();
        let stdout = String::from_utf8(output.stdout).unwrap();
        assert!(output.status.success(), "{stdout}");
        assert!(stdout.starts_with("Briefing Room can be used here"));
        stdout
    };
    let notice = |latest: &str| {
        format!(
            "A newer brief CLI is out: {latest} (this one is {OWN}). Don't update it yourself: tell the user, who can update it with cargo install --locked briefingprotocol-cli, or however they installed it.\n"
        )
    };

    // Pairing keeps the interval, as it keeps the delay. The fake relay answers the welcome brief
    // with what no server would, which is only a warning.
    write_config(&scratch, json!({"delay": "5m", "updateCheck": "7d"}));
    let mut pair = scratch
        .command(&["pair", "--token"])
        .env("BRIEFING_API_URL", &relay)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    pair.stdin
        .take()
        .unwrap()
        .write_all(credential.as_str().unwrap().as_bytes())
        .unwrap();
    assert!(pair.wait_with_output().unwrap().status.success());
    let saved = load(&scratch.home.join(".config/briefingroom/config.json"));
    assert_eq!(
        (&saved["delay"], &saved["updateCheck"]),
        (&json!("5m"), &json!("7d"))
    );

    paired(json!("1d"));
    let found = json!({"checkedAt": now_ms(), "latest": "99.0.0"});
    write_cache(&scratch, &url, found.clone());
    assert!(when("12h").ends_with(&notice("99.0.0")));
    // It records that in a file of its own, never writing over what a check found, which a check
    // could be replacing at that moment; and a check writing its answer again keeps the record.
    assert_eq!(load(&cache_for(&scratch, &url)), found);
    write_cache(&scratch, &url, found);
    assert!(!when("12h").contains("A newer brief CLI"));
    // A newer one than it gave is news.
    write_cache(
        &scratch,
        &url,
        json!({"checkedAt": now_ms(), "latest": "99.1.0"}),
    );
    assert!(when("12h").ends_with(&notice("99.1.0")));
    assert!(!when("12h").contains("A newer brief CLI"));
    // An interval after it gave it, it gives it again; the config file's interval when the
    // variable is unset.
    fs::write(
        state_for(&scratch, &url, "notice"),
        json!({"shownAt": now_ms() - 13 * HOUR_MS, "shown": "99.1.0"}).to_string(),
    )
    .unwrap();
    assert!(!when("").contains("A newer brief CLI"));
    paired(json!("12h"));
    assert!(when("").ends_with(&notice("99.1.0")));

    // A setting it can't use, or under an hour, is the default, and brief when names where it is
    // set.
    for value in ["weekly", "30m"] {
        assert!(when(value).ends_with(&format!(
            "BRIEFING_UPDATE_CHECK is not an interval brief can use for its update check, so the default of 1 day is used. {FORMS}\n"
        )), "{value}");
    }
    // The delay takes what it always has: four digits at most, seconds or minutes.
    for value in ["00000", "1h"] {
        let output = scratch
            .command(&["when"])
            .env("BRIEFING_DELAY", value)
            .output()
            .unwrap();
        assert!(
            String::from_utf8_lossy(&output.stdout).contains(
                "BRIEFING_DELAY is not a delay brief can use, so the default of 3 minutes is used."
            ),
            "{value}"
        );
    }
    paired(json!(true));
    let config = scratch.home.join(".config/briefingroom/config.json");
    assert!(when("").ends_with(&format!(
        "The \"updateCheck\" in {} is not an interval brief can use for its update check, so the default of 1 day is used. {FORMS}\n",
        config.display()
    )));
    assert!(
        fs::read_to_string(scratch.dir.path().join("state/briefingroom/brief.log"))
            .unwrap()
            .ends_with(" when usable delay=180 hooks=no update=invalid-config\n")
    );
    // None of these was due a check.
    assert_eq!(requests.lock().unwrap().len(), 0);
}

// A credential the test vectors accept, for a config file that is set up.
fn test_credential() -> Value {
    let keys: Value = serde_json::from_str(
        &fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/vectors/crypto/keys.json"
        ))
        .unwrap(),
    )
    .unwrap();
    keys["acceptedCredentials"][0]["text"].clone()
}

// Runs `command` with `input` on its standard input, and fails the test if it is still running
// after `limit`, so a read that waits on a FIFO for ever can't hang the suite.
fn output_within(command: &mut Command, input: &str, limit: Duration) -> Output {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let _ = child.stdin.take().unwrap().write_all(input.as_bytes());
    let started = Instant::now();
    while child.try_wait().unwrap().is_none() {
        if started.elapsed() > limit {
            let _ = child.kill();
            let _ = child.wait();
            panic!("a brief command was still running after {limit:?}");
        }
        thread::sleep(Duration::from_millis(20));
    }
    child.wait_with_output().unwrap()
}

fn mkfifo(path: &Path) {
    assert!(Command::new("mkfifo").arg(path).status().unwrap().success());
}

#[test]
fn a_fifo_or_a_file_bigger_than_brief_writes_is_no_file_and_never_stalls_a_command() {
    let scratch = Scratch::new();
    let (relay, _) = fake_index(200, r#"{"briefs":[]}"#.into());
    let index = format!(r#"{{"name":"briefingprotocol-cli","vers":"{OWN}","yanked":false}}"#);
    let (url, requests) = fake_index(200, index);
    write_config(
        &scratch,
        json!({"credential": test_credential(), "apiUrl": relay}),
    );
    let limit = Duration::from_secs(10);
    let run = |args: &[&str], input: &str| {
        let mut command = scratch.command(args);
        command
            .env("BRIEFING_UPDATE_CHECK", "1d")
            .env("BRIEFING_ROOM_REGISTRY_URL", &url);
        output_within(&mut command, input, limit)
    };
    let sessions = scratch.dir.path().join("state/briefingroom/sessions");
    fs::create_dir_all(&sessions).unwrap();

    mkfifo(&cache_for(&scratch, &url));
    let version = run(&["--version"], "");
    assert!(version.status.success() && version.stderr.is_empty());
    // No claim was read, so one was made, replacing the FIFO; wait for the check it started.
    let started = Instant::now();
    while !fs::read_to_string(cache_for(&scratch, &url)).is_ok_and(|text| text.contains("latest")) {
        assert!(
            started.elapsed() < limit,
            "the check never wrote what the index said"
        );
        thread::sleep(Duration::from_millis(50));
    }
    write_cache(
        &scratch,
        &url,
        json!({"checkedAt": now_ms(), "latest": "99.0.0"}),
    );
    mkfifo(&state_for(&scratch, &url, "notice"));
    let when = run(&["when"], "");
    assert!(
        String::from_utf8_lossy(&when.stdout).ends_with(&format!(
            "A newer brief CLI is out: 99.0.0 (this one is {OWN}). Don't update it yourself: tell the user, who can update it with cargo install --locked briefingprotocol-cli, or however they installed it.\n"
        )),
        "{when:?}"
    );
    let record = sessions.join("fifo1.json");
    mkfifo(&record);
    let prompt = output_within(
        scratch
            .command(&["hook", "prompt"])
            .env("BRIEFING_TOKEN", "configured"),
        &json!({"session_id": "fifo1", "prompt": "hi"}).to_string(),
        limit,
    );
    assert!(prompt.status.success(), "{prompt:?}");
    let mut fields: Vec<String> = load(&record).as_object().unwrap().keys().cloned().collect();
    fields.sort();
    assert_eq!(fields, ["hooksActive", "promptAt"]);
    assert_eq!(requests.lock().unwrap().len(), 1);
    // These files are a few dozen bytes: one over 4 KiB is not one brief wrote.
    write_cache(
        &scratch,
        &url,
        json!({"checkedAt": now_ms(), "latest": "99.0.0", "padding": "x".repeat(4096)}),
    );
    assert!(run(&["--version"], "").stderr.is_empty());
    assert!(
        !fs::read_to_string(cache_for(&scratch, &url))
            .unwrap()
            .contains("99.0.0")
    );
}

#[test]
fn with_no_state_directory_no_check_is_made() {
    let scratch = Scratch::new();
    let index = r#"{"name":"briefingprotocol-cli","vers":"99.0.0","yanked":false}"#;
    let (url, requests) = fake_index(200, index.into());
    for _ in 0..3 {
        let output = scratch
            .command(&["--version"])
            .env("HOME", ".")
            .env_remove("XDG_STATE_HOME")
            .env("BRIEFING_UPDATE_CHECK", "1d")
            .env("BRIEFING_ROOM_REGISTRY_URL", &url)
            .output()
            .unwrap();
        assert!(output.status.success() && output.stderr.is_empty());
    }
    // Long enough for a check started in the background to have asked.
    thread::sleep(Duration::from_millis(500));
    assert_eq!(requests.lock().unwrap().len(), 0);
    assert!(!scratch.repo.join(".local").exists());
}

#[test]
fn a_version_with_a_leading_zero_or_none_at_all_is_never_taken_shown_or_kept() {
    let scratch = Scratch::new();
    let index = r#"{"name":"briefingprotocol-cli","vers":"099.0.0","yanked":false}"#;
    let (url, requests) = fake_index(200, index.into());
    let log = scratch.dir.path().join("state/briefingroom/brief.log");
    let run = |args: &[&str], url: &str| {
        let output = scratch
            .command(args)
            .env("BRIEFING_UPDATE_CHECK", "1d")
            .env("BRIEFING_ROOM_REGISTRY_URL", url)
            .output()
            .unwrap();
        assert!(output.status.success());
        String::from_utf8(output.stderr).unwrap()
    };
    let fields = |url: &str| {
        load(&cache_for(&scratch, url))
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect::<Vec<_>>()
    };
    assert_eq!(run(&["__check-for-update"], &url), "");
    assert_eq!(fields(&url), ["checkedAt"]);
    assert!(
        fs::read_to_string(&log)
            .unwrap()
            .ends_with(" update-check failed reason=unusable-reply\n")
    );
    for latest in ["0099.0.0", "99.00.0", "99.0.01"] {
        write_cache(
            &scratch,
            &url,
            json!({"checkedAt": now_ms(), "latest": latest}),
        );
        assert_eq!(run(&["--version"], &url), "", "{latest}");
    }
    // The next claim writes the file again without it, as it does anything that is no version.
    let (failing, _) = fake_index(500, String::new());
    for latest in ["0099.0.0", "not a version"] {
        write_cache(
            &scratch,
            &failing,
            json!({"checkedAt": 0, "latest": latest}),
        );
        assert_eq!(run(&["__check-for-update"], &failing), "");
        assert_eq!(fields(&failing), ["checkedAt"], "{latest}");
    }
    assert_eq!(requests.lock().unwrap().len(), 1);
    // A redirect is followed nowhere, and logged as its status, as in the Node CLI.
    let (redirect, _) = fake_index(302, String::new());
    assert_eq!(run(&["__check-for-update"], &redirect), "");
    assert!(
        fs::read_to_string(&log)
            .unwrap()
            .ends_with(" update-check failed reason=status-302\n")
    );
}

// The same cases as the Node CLI's tests (node/test/cli.test.ts), which must read each record alike.
#[test]
fn a_session_record_is_read_only_when_each_field_holds_its_own_kind_of_value() {
    let scratch = Scratch::new();
    let sessions = scratch.dir.path().join("state/briefingroom/sessions");
    fs::create_dir_all(&sessions).unwrap();
    let records = [
        (r#"{"waitPid":5,"wokeAt":1}"#, true),
        (r#"{"promptAt":9007199254740991,"wokeAt":1}"#, true),
        (r#"{"waitToken":"t1","wokeAt":1}"#, true),
        (r#"{"waitPid":5.0,"wokeAt":1}"#, false),
        (r#"{"wokeAt":1e0}"#, false),
        (r#"{"promptAt":10000000000000000,"wokeAt":1}"#, false),
        (r#"{"waitToken":null,"wokeAt":1}"#, false),
        (r#"{"waitPid":-1,"wokeAt":1}"#, false),
    ];
    for (i, (record, kept)) in records.into_iter().enumerate() {
        let id = format!("kind{i}");
        let path = sessions.join(format!("{id}.json"));
        fs::write(&path, record).unwrap();
        let prompt = scratch.hook("prompt", json!({"session_id": id, "prompt": "hi"}), &[]);
        assert!(prompt.status.success(), "{prompt:?}");
        // The prompt keeps wokeAt, so it is there afterwards only if the record was read.
        let expected = if kept { json!(1) } else { Value::Null };
        assert_eq!(load(&path)["wokeAt"], expected, "{record}");
    }
}

// A relay that states a later date and spec version than this CLI's: it lists no briefs and
// answers every other request 503. It keeps the head of each request, lowercased.
fn later_relay() -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let requests = Arc::new(Mutex::new(Vec::new()));
    let seen = requests.clone();
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut request = Vec::new();
            let mut chunk = [0; 4096];
            while !request.windows(4).any(|end| end == b"\r\n\r\n") {
                match stream.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(read) => request.extend_from_slice(&chunk[..read]),
                }
            }
            let head = String::from_utf8_lossy(&request).to_lowercase();
            let head = head.split("\r\n\r\n").next().unwrap_or_default().to_owned();
            let (status, body) = if head.starts_with("get /api/v1/briefs?newest=20 ") {
                ("200 OK", r#"{"briefs":[]}"#)
            } else {
                (
                    "503 Unavailable",
                    r#"{"error":{"code":"unavailable","message":"Later."}}"#,
                )
            };
            seen.lock().unwrap().push(head);
            let _ = write!(
                stream,
                "HTTP/1.1 {status}\r\ncontent-type: application/json\r\nbriefing-protocol-version: 2099-01-01\r\nbriefing-protocol-spec: 2\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    (url, requests)
}

#[test]
fn every_request_states_the_cli_s_date_and_name_and_a_later_relay_s_is_never_mentioned() {
    let dates: Value = serde_json::from_str(
        &fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/vectors/validation/dates.json"
        ))
        .unwrap(),
    )
    .unwrap();
    let newest = dates["entries"].as_array().unwrap().last().unwrap();
    let date_header = format!(
        "\r\nbriefing-protocol-version: {}\r\n",
        newest.as_str().unwrap()
    );
    let scratch = Scratch::new();
    let (url, requests) = later_relay();

    let credential = test_credential();
    let listed = scratch
        .command(&["list"])
        .env("BRIEFING_TOKEN", credential.as_str().unwrap())
        .env("BRIEFING_API_URL", &url)
        .output()
        .unwrap();
    assert!(listed.status.success());
    assert_eq!(
        String::from_utf8(listed.stdout).unwrap(),
        "No briefs yet.\n"
    );
    assert_eq!(String::from_utf8(listed.stderr).unwrap(), "");

    // Pairing's requests too, by code (no token) and by a pasted credential.
    for (args, input) in [
        (
            &["pair", "--name", "test", "--print-link"][..],
            String::new(),
        ),
        (
            &["pair", "--token"][..],
            format!("{}\n", credential.as_str().unwrap()),
        ),
    ] {
        let paired = output_within(
            scratch.command(args).env("BRIEFING_API_URL", &url),
            &input,
            Duration::from_secs(30),
        );
        let said = String::from_utf8(paired.stderr).unwrap();
        assert!(
            !said.contains("2099") && !said.contains("out of date"),
            "{said}"
        );
    }

    let requests = requests.lock().unwrap();
    let paths = requests
        .iter()
        .map(|head| head.split(' ').take(2).collect::<Vec<_>>().join(" "))
        .collect::<Vec<_>>();
    assert_eq!(paths[0], "get /api/v1/briefs?newest=20");
    assert!(
        paths[1].starts_with("put /api/v1/one-time-keys/"),
        "{paths:?}"
    );
    // The welcome brief, which `pair --token` posts once it has saved the credential.
    assert!(paths[3].starts_with("put /api/v1/briefs/br_"), "{paths:?}");
    // The welcome brief's demo image is a public file, not a request of the relay API: it carries
    // none of these, not even the CLI's name.
    let user_agent = format!(
        "\r\nuser-agent: brief-rust/{}\r\n",
        env!("CARGO_PKG_VERSION")
    );
    for head in requests.iter() {
        if head.contains(" /api/v1/") {
            assert!(head.contains(&date_header), "{head}");
            assert!(head.contains("\r\nbriefing-protocol-spec: 1\r\n"), "{head}");
            assert!(head.contains(&user_agent), "{head}");
        } else {
            assert!(!head.contains("\r\nuser-agent:"), "{head}");
        }
    }
}
