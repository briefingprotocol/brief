// Rust ignores SIGPIPE, so writing to a pipe whose reader has gone fails with EPIPE, and std's print
// macros panic on that. These shadow them for the whole crate and drop the failed output instead, as
// the Node CLI does: the command still does its work and exits as it would have. SIGPIPE stays
// ignored, so a socket write never kills the process.
macro_rules! print {
    ($($arg:tt)*) => {{
        use std::io::Write as _;
        let _ = write!(std::io::stdout(), $($arg)*);
    }};
}
macro_rules! println {
    ($($arg:tt)*) => {{
        use std::io::Write as _;
        let _ = writeln!(std::io::stdout(), $($arg)*);
    }};
}
macro_rules! eprint {
    ($($arg:tt)*) => {{
        use std::io::Write as _;
        let _ = write!(std::io::stderr(), $($arg)*);
    }};
}
macro_rules! eprintln {
    ($($arg:tt)*) => {{
        use std::io::Write as _;
        let _ = writeln!(std::io::stderr(), $($arg)*);
    }};
}

mod api;
mod commands;
mod config;
mod crypto;
mod error;
mod help;
mod pair;
mod plaintext;
mod presentation;
mod refusal;
mod strict_json;
mod update;
mod welcome;
mod when;
mod workflow;

use error::{Error, Result};
use std::{env, process::ExitCode, time::Duration};

const COMMANDS: &[&str] = &[
    "pair", "post", "wait", "show", "list", "done", "cancel", "install", "when", "delay", "hook",
];

fn main() -> ExitCode {
    let argv = env::args_os()
        .skip(1)
        .map(|arg| arg.into_string())
        .collect::<std::result::Result<Vec<_>, _>>();
    let Ok(argv) = argv else {
        eprintln!("brief: Command-line arguments must be valid UTF-8.");
        return ExitCode::FAILURE;
    };
    match run(&argv) {
        Ok(code) => ExitCode::from(code),
        Err(error) => {
            if !matches!(error.exit, 129 | 130 | 131 | 143) || !error.logged {
                eprintln!("brief: {}", presentation::printable(&error.message));
            }
            if !error.logged {
                let command = argv
                    .first()
                    .map(String::as_str)
                    .filter(|name| COMMANDS.contains(name))
                    .unwrap_or("-");
                let exit = error.exit.to_string();
                let status = error.status.map(|status| {
                    if status == 0 {
                        "unreachable".into()
                    } else {
                        status.to_string()
                    }
                });
                let mut fields = vec![("command", command), ("exit", &exit)];
                if let Some(status) = &status {
                    fields.push(("status", status));
                }
                if let Some(code) = error.code {
                    fields.push(("code", code));
                }
                if let Some(message) = &error.log_message {
                    fields.push(("message", message));
                }
                workflow::log("error", &fields);
            }
            // Every guard is dropped by now, so the session record is tidied before the process
            // dies; the exit status stays as a fallback.
            if let Some(signal) = error.signal {
                let _ = signal_hook::low_level::emulate_default_handler(signal);
            }
            ExitCode::from(error.exit)
        }
    }
}

fn run(argv: &[String]) -> Result<u8> {
    const PASTE: &str = "In the app, tap \"Prefer to paste instead?\", name this computer, then tap \"Make a credential\". Paste it into the terminal where brief pair is waiting, then press Enter. What you paste won't show.";
    let mut phone = false;
    for arg in argv {
        match config::secret_in(arg) {
            Some(config::Secret::Credential) => return Err(Error::new(format!(
                "Never give the credential as an argument: it is now in your shell history and visible to other processes on this computer, so replace it. Remove this computer in the Briefing Room app. Run brief pair in a terminal. {PASTE} In a cloud environment, add the environment again and set BRIEFING_TOKEN to the new credential."
            )).with_log("A credential was given as an argument.")),
            Some(config::Secret::Phone) => phone = true,
            None => (),
        }
    }
    if phone {
        return Err(Error::new(format!(
            "Never give the app's own credential as an argument. It belongs only on the device and is now in your shell history and visible to other processes on this computer. Tell the user it has left their device. To pair this computer, run brief pair in a terminal. {PASTE}"
        )).with_log("The phone's token was given as an argument."));
    }
    let Some((command, args)) = argv.split_first() else {
        println!("{}", help::for_command(""));
        return Ok(0);
    };
    match command.as_str() {
        "--help" | "-h" => println!("{}", help::for_command("")),
        "--version" => {
            let version = env!("CARGO_PKG_VERSION");
            match option_env!("BRIEF_BUILD_COMMIT") {
                Some(commit) => println!("{version} ({commit})"),
                None => println!("{version}"),
            }
            // On stderr, so stdout stays the version alone for whatever reads it.
            if let Some(latest) = update::available() {
                eprintln!(
                    "brief: A newer version, {latest}, is out. If you are an agent, don't update it yourself: tell the user, who can update it with {}, or however they installed it.",
                    update::UPDATE_COMMAND
                );
            }
            update::start_check();
        }
        update::CHECK_COMMAND => return Ok(update::check(args.first().map(String::as_str))),
        "help" => println!(
            "{}",
            help::for_command(args.first().map(String::as_str).unwrap_or_default())
        ),
        command if COMMANDS.contains(&command) => return dispatch(command, args),
        command => {
            return Err(
                Error::new(format!("Unknown command \"{command}\". Run: brief --help"))
                    .with_log("Unknown command."),
            );
        }
    }
    Ok(0)
}

fn usage(command: &str) -> Error {
    let line = if command == "pair" {
        help::for_command(command).split("\n\n").next()
    } else {
        help::for_command(command).lines().next()
    }
    .unwrap_or("Usage: brief --help");
    Error::new(format!("{line}\nRun: brief {command} --help"))
}

// An argument that can't be parsed may be anything the caller typed, so the log keeps none of it.
fn invalid(command: &str) -> Error {
    usage(command).with_log("Invalid arguments.")
}

fn nonnegative(text: &str) -> Option<f64> {
    let text = text.trim();
    let value = if text.is_empty() {
        0.0
    } else if let Some(hex) = text.strip_prefix("0x").or_else(|| text.strip_prefix("0X")) {
        u64::from_str_radix(hex, 16).ok()? as f64
    } else {
        text.parse().ok()?
    };
    (value.is_finite() && value >= 0.0).then_some(value)
}

fn options(command: &str) -> (&'static [&'static str], &'static [&'static str]) {
    match command {
        "pair" => (&["token", "print-link"], &["name"]),
        "post" => (&["wait", "json"], &["agent"]),
        "wait" => (&["json"], &["timeout"]),
        "show" | "list" => (&["json"], &[]),
        "install" => (&["user", "repo", "no-hooks", "remove-hooks"], &[]),
        "hook" => (&[], &["limit"]),
        _ => (&[], &[]),
    }
}

#[derive(Default)]
struct Arguments<'a> {
    flags: Vec<&'a str>,
    values: Vec<(&'a str, &'a str)>,
    positionals: Vec<&'a str>,
}

impl<'a> Arguments<'a> {
    fn flag(&self, name: &str) -> bool {
        self.flags.contains(&name)
    }

    fn value(&self, name: &str) -> Option<&'a str> {
        self.values
            .iter()
            .rev()
            .find_map(|&(key, value)| (key == name).then_some(value))
    }
}

fn parse<'a>(command: &str, args: &'a [String]) -> Result<Arguments<'a>> {
    if matches!(command, "cancel" | "done") {
        let positionals = if args.first().is_some_and(|arg| arg == "--") {
            &args[1..]
        } else {
            args
        };
        return Ok(Arguments {
            positionals: positionals.iter().map(String::as_str).collect(),
            ..Arguments::default()
        });
    }
    let mut parsed = Arguments::default();
    let (flags, values) = options(command);
    let mut args = args.iter().map(String::as_str);
    while let Some(arg) = args.next() {
        if arg == "--" && command != "pair" {
            parsed.positionals.extend(args);
            break;
        }
        if matches!(arg, "--help" | "-h") && command != "pair" {
            parsed.flags.push("help");
            continue;
        }
        if let Some(long) = arg.strip_prefix("--") {
            let (name, inline) = long
                .split_once('=')
                .map_or((long, None), |(key, value)| (key, Some(value)));
            if flags.contains(&name) && inline.is_none() {
                parsed.flags.push(name);
            } else if values.contains(&name) {
                let value = inline
                    .or_else(|| args.next())
                    .ok_or_else(|| invalid(command))?;
                if command != "pair" && inline.is_none() && value.starts_with('-') && value != "-" {
                    return Err(invalid(command));
                }
                parsed.values.push((name, value));
            } else {
                return Err(invalid(command));
            }
        } else if command == "pair" || (arg.starts_with('-') && arg != "-") {
            return Err(invalid(command));
        } else {
            parsed.positionals.push(arg);
        }
    }
    Ok(parsed)
}

fn dispatch(command: &str, raw: &[String]) -> Result<u8> {
    if raw
        .first()
        .is_some_and(|arg| matches!(arg.as_str(), "--help" | "-h"))
    {
        println!("{}", help::for_command(command));
        return Ok(0);
    }
    let args = parse(command, raw)?;
    if args.flag("help") {
        println!("{}", help::for_command(command));
        return Ok(0);
    }
    let json = args.flag("json");
    match (command, args.positionals.as_slice()) {
        ("pair", []) => {
            let name = args.value("name").map(str::to_owned);
            let token = args.flag("token");
            let print_link = args.flag("print-link");
            if token && (name.is_some() || print_link) {
                return Err(Error::new(
                    "--name and --print-link belong to pairing with a code (brief pair). With --token, the computer takes the name it was given in the Briefing Room app.",
                ));
            }
            return pair::run(name, token, print_link);
        }
        ("post", [file]) => {
            return commands::run_post(
                file,
                args.value("agent").map(str::to_owned),
                args.flag("wait"),
                json,
            );
        }
        ("wait", [id]) => {
            let timeout = args
                .value("timeout")
                .map(|value| {
                    nonnegative(value)
                        .map(|seconds| {
                            Duration::try_from_secs_f64(seconds).unwrap_or(Duration::MAX)
                        })
                        .ok_or_else(|| {
                            Error::new(format!(
                                "--timeout takes a number of seconds, got \"{value}\"."
                            ))
                            .with_log("--timeout takes a number of seconds.")
                        })
                })
                .transpose()?;
            return commands::run_wait(id, timeout, json);
        }
        ("show", [id]) => {
            commands::check_id(id)?;
            presentation::brief(&commands::show(&commands::authed_client()?, id)?, json);
        }
        ("list", []) => presentation::list(&commands::list(&commands::authed_client()?)?, json),
        ("done", [id, outcome @ ..]) if !outcome.is_empty() => {
            commands::check_id(id)?;
            let words = outcome.join(" ");
            if plaintext::trim(&words).is_empty() {
                return Err(Error::new(
                    "Say what you did: brief done <id> \"<what you did>\"",
                ));
            }
            let text = plaintext::check_outcome_text(&words)?;
            commands::done(&commands::authed_client()?, id, &text)?;
            println!("Recorded the outcome of {id}.");
        }
        ("cancel", [id, reason @ ..]) => {
            commands::check_id(id)?;
            let words = reason.join(" ");
            let reason = plaintext::check_cancel_reason(Some(&words))?;
            commands::cancel(&commands::authed_client()?, id, reason.as_deref())?;
            println!("Cancelled brief {id}.");
        }
        ("install", []) => {
            if args.flag("user") && args.flag("repo") {
                return Err(Error::new("Give --user or --repo, not both."));
            }
            return workflow::install(
                args.flag("repo"),
                args.flag("no-hooks"),
                args.flag("remove-hooks"),
            );
        }
        ("when", []) => return when::run(),
        ("delay", []) => return workflow::delay(None),
        ("delay", [seconds]) => {
            let value = nonnegative(seconds).ok_or_else(|| {
                Error::new(format!(
                    "brief delay takes a number of seconds, got \"{seconds}\"."
                ))
                .with_log("brief delay takes a number of seconds.")
            })?;
            return workflow::delay(Some(value));
        }
        ("hook", [hook @ ("stop" | "prompt")]) => {
            let limit = args
                .value("limit")
                .filter(|value| {
                    (1..=6).contains(&value.len())
                        && value.bytes().all(|byte| byte.is_ascii_digit())
                })
                .and_then(|value| value.parse().ok());
            return workflow::hook(hook, limit);
        }
        ("hook", [event]) => {
            return Err(Error::new(format!(
                "Unknown hook \"{event}\". The hooks are: brief hook stop, brief hook prompt"
            ))
            .with_log("Unknown hook."));
        }
        _ => return Err(usage(command)),
    }
    Ok(0)
}
