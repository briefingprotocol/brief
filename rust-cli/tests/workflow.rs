#![cfg(unix)]

use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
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
