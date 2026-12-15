mod terminal;

use std::io::{self, IsTerminal, Write};
use std::time::{Duration, Instant, SystemTime};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use qrcode::{Color, EcLevel, QrCode, Version, bits::Bits};
use reqwest::Method;
use serde_json::{Value, json};
use unicode_general_category::{GeneralCategory, get_general_category};
use url::Url;
use zeroize::Zeroizing;

use crate::api::{Body, Client, Reply};
use crate::config;
use crate::crypto::{Credential, MAX_PAIRING_SERVER_BYTES, PairingCode, PairingKey};
use crate::error::{Error, Result};
use crate::welcome;
use crate::workflow::{Signals, log, pair_install};

const MAKE_CREDENTIAL: &str =
    "tap \"Prefer to paste instead?\", name this computer, then tap \"Make a credential\".";
const PASTE_IN_TERMINAL: &str = "Paste it into the terminal where brief pair is waiting, then press Enter. What you paste won't show.";
const TOO_LONG: &str = "That is longer than a credential, so it was not read. Copy the credential again from the Briefing Room app.";
const INPUT_TICK: Duration = Duration::from_millis(25);
const CODE_LIFETIME: Duration = Duration::from_secs(600);
const REGISTER_WINDOW: Duration = Duration::from_secs(60);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
const KEY_TIMEOUT: Duration = Duration::from_secs(10);
const PAIRING_GONE: &str = "The pairing expired or was lost before it could be completed.";
const PAIRING_CANT_COMPLETE: &str = "This pairing can't be completed: this computer may have been removed in the app, or the code was already used.";
const PAIRING_NAME_CHANGED: &str =
    "The computers in the Briefing Room app changed since the code was scanned.";

pub(crate) fn run(name: Option<String>, token: bool, print_link: bool) -> Result<u8> {
    if config::env_credential().map(Zeroizing::new).is_some() {
        return Err(Error::new(
            "BRIEFING_TOKEN is set, so a saved pairing wouldn't be used. Unset BRIEFING_TOKEN (and remove it from your shell startup file if it's there), then run brief pair again.",
        ));
    }
    let origin = config::pair_origin()?;
    let config_path = config::config_path()?;
    terminal::prevent_core_dump();
    let signals = Signals::new(true)
        .map_err(|_| Error::new("Could not watch for pairing signals. Run brief pair again."))?;
    let (credential, name) = if token {
        (read_secret(&signals, "")?, None)
    } else {
        let origin_text = origin.origin().ascii_serialization();
        let server = config::pair_source().server_name();
        if origin_text.len() > MAX_PAIRING_SERVER_BYTES {
            return Err(Error::new(format!(
                "The address of {server} is longer than a code can hold ({MAX_PAIRING_SERVER_BYTES} bytes), so this computer can't pair with a code. {}",
                pair_without_code()
            )));
        }
        let name = propose_name(name.or_else(config::saved_name))?;
        let terminal = io::stdout().is_terminal();
        if !terminal && !print_link {
            return Err(Error::new(format!(
                "The user pairs this computer in their own terminal. {} The user can also pipe the copied credential into brief pair --token (on a Mac: pbpaste | brief pair --token).",
                how_to_pair()
            )));
        }
        let takes_paste = terminal && io::stdin().is_terminal();
        let layout = terminal
            .then(|| quiet_zone(link_length(&origin_text, &name), print_link))
            .transpose();
        match layout {
            Ok(quiet) => pair_by_code(
                &signals,
                &origin,
                &origin_text,
                name,
                print_link,
                quiet,
                takes_paste,
            )?,
            Err((size, fix)) if takes_paste => {
                let prefix = format!(
                    "{size}\n{fix}\nthen press Ctrl-C and run brief pair again.\n\nOr tap \"Prefer to paste instead?\" in the Briefing Room app.\nName this computer, tap \"Make a credential\", then copy it.\n"
                );
                (read_secret(&signals, &prefix)?, None)
            }
            Err((size, fix)) => {
                return Err(Error::new(format!(
                    "{size} {fix} then run brief pair again."
                )));
            }
        }
    };
    if let Some(signal) = signals.pending() {
        return Err(stopped(signal));
    }
    let replacement = config::save(&credential.to_text(), &origin, name.as_deref())?;
    println!(
        "{} is paired with {}.\nThe credential is saved in {}.",
        name.as_deref().unwrap_or("This computer"),
        config::pair_source().server_name(),
        config_path.display()
    );
    if let Some(replacement) = replacement {
        println!("{replacement}");
    }
    let _ = pair_install();
    let client = Client::new(origin, Some(credential))?;
    welcome::run(&client, name.is_some(), &signals)
}

fn how_to_pair() -> String {
    format!(
        "Run brief pair in a terminal and scan its code with the Briefing Room app. To paste instead, {MAKE_CREDENTIAL} {PASTE_IN_TERMINAL}"
    )
}

fn pair_without_code() -> String {
    format!(
        "In the Briefing Room app, {MAKE_CREDENTIAL} Copy the credential and pipe it into brief pair --token (on a Mac: pbpaste | brief pair --token)."
    )
}

fn name_problem(name: &str) -> Option<&'static str> {
    if name.is_empty() {
        return Some("it is empty");
    }
    if name.chars().count() > 40 {
        return Some("it is longer than 40 characters");
    }
    if name.chars().any(|c| {
        matches!(
            get_general_category(c),
            GeneralCategory::Control
                | GeneralCategory::Format
                | GeneralCategory::LineSeparator
                | GeneralCategory::ParagraphSeparator
        )
    }) {
        return Some("it has characters that aren't allowed");
    }
    None
}

fn lowercase_name(name: &str) -> String {
    name.trim_matches(|c: char| (c.is_whitespace() && c != '\u{0085}') || c == '\u{feff}')
        .chars()
        .flat_map(char::to_lowercase)
        .collect()
}

pub(crate) fn is_saved_name(name: &str) -> bool {
    name_problem(name).is_none() && lowercase_name(name) == name
}

fn propose_name(name: Option<String>) -> Result<String> {
    let given = name.is_some();
    let name = lowercase_name(&name.unwrap_or_else(terminal::host_name));
    if let Some(problem) = name_problem(&name) {
        let what = if given {
            "That --name can't be used"
        } else {
            "This computer's host name can't be used"
        };
        return Err(Error::new(format!(
            "{what}: {problem}. Choose a name with --name, for example: brief pair --name studio-mbp"
        )));
    }
    Ok(name)
}

fn read_secret(signals: &Signals, prefix: &str) -> Result<Credential> {
    let bytes = if io::stdin().is_terminal() {
        let bytes = read_prompt(signals, prefix);
        eprintln!();
        bytes?
    } else {
        read_pipe(signals)?
    };
    let text = std::str::from_utf8(&bytes)
        .map_err(|_| Error::new("That is not a Briefing Room credential."))?;
    if text.trim().is_empty() {
        return Err(Error::new(format!(
            "No credential on standard input. {}",
            how_to_pair()
        )));
    }
    Credential::parse(text).map_err(|error| {
        Error::new(error.to_string())
            .with_log(format!("The credential can't be used ({}).", error.refusal))
    })
}

fn read_prompt(signals: &Signals, prefix: &str) -> Result<Zeroizing<Vec<u8>>> {
    let cannot_read =
        || Error::new("Could not read the credential from the terminal. Run the command again.");
    let mut hidden = terminal::Hidden::new().map_err(|_| cannot_read())?;
    eprint!("{prefix}What you paste won't show. Paste the credential here, then press Enter: ");
    let _ = io::stderr().flush();
    loop {
        if let Some(signal) = signals.pending() {
            drop(hidden);
            if signal != "SIGQUIT" {
                eprintln!();
                emulate_signal(signal, true);
            }
            return Err(prompt_stopped(signal));
        }
        match hidden.event(INPUT_TICK, false).map_err(|_| cannot_read())? {
            Some(terminal::Event::Line(bytes)) => return Ok(bytes),
            Some(terminal::Event::TooLong) => return Err(Error::new(TOO_LONG)),
            Some(terminal::Event::Signal(signal)) => return Err(prompt_stopped(signal)),
            Some(terminal::Event::End) => return Err(cannot_read()),
            None => {}
        }
    }
}

fn read_pipe(signals: &Signals) -> Result<Zeroizing<Vec<u8>>> {
    let mut result = Zeroizing::new(Vec::with_capacity(terminal::LIMIT + 1));
    let mut bytes = Zeroizing::new([0; 512]);
    let cannot_read = || {
        Error::new(
            "Could not read the credential from standard input. Check what is piped in and try again.",
        )
    };
    loop {
        if let Some(signal) = signals.pending() {
            return Err(prompt_stopped(signal));
        }
        let room = (terminal::LIMIT + 1 - result.len()).min(bytes.len());
        match terminal::read(&mut bytes[..room], INPUT_TICK).map_err(|_| cannot_read())? {
            terminal::Input::Bytes(n) => result.extend_from_slice(&bytes[..n]),
            terminal::Input::End => return Ok(result),
            terminal::Input::Idle => {}
        }
        if result.len() > terminal::LIMIT {
            return Err(Error::new(TOO_LONG));
        }
    }
}

fn prompt_stopped(signal: &str) -> Error {
    let mut error = Error::new("Pairing cancelled.");
    error.exit = signal_status(signal);
    error
}

fn stopped(signal: &'static str) -> Error {
    log("pair stopped", &[("signal", signal)]);
    eprintln!("\nPairing stopped. Nothing was saved.");
    emulate_signal(signal, false);
    let mut error = Error::new("Pairing stopped. Nothing was saved.");
    error.exit = signal_status(signal);
    error.logged = true;
    error
}

fn emulate_signal(signal: &str, interrupt: bool) {
    let signal = match signal {
        "SIGINT" if interrupt => libc::SIGINT,
        "SIGTERM" => libc::SIGTERM,
        "SIGHUP" => libc::SIGHUP,
        _ => return,
    };
    // The terminal is already restored. SIGQUIT always exits normally to leave no core dump.
    let _ = signal_hook::low_level::emulate_default_handler(signal);
}

pub(crate) fn signal_status(signal: &str) -> u8 {
    match signal {
        "SIGHUP" => 129,
        "SIGINT" => 130,
        "SIGQUIT" => 131,
        "SIGTERM" => 143,
        _ => 1,
    }
}

struct Deadline {
    monotonic: Instant,
    wall: SystemTime,
    duration: Duration,
}

impl Deadline {
    fn new(duration: Duration) -> Self {
        Self {
            monotonic: Instant::now(),
            wall: SystemTime::now(),
            duration,
        }
    }

    fn left(&self) -> Duration {
        let elapsed = self
            .monotonic
            .elapsed()
            .max(self.wall.elapsed().unwrap_or_default());
        self.duration.saturating_sub(elapsed)
    }
}

fn expired() -> Error {
    Error::new(
        "The code expired. Run brief pair again: it shows a new code, and takes a pasted credential too.",
    )
    .with_log("The pairing code expired.")
}

enum Interrupted {
    Pasted,
    Expired,
    Stopped(&'static str),
    Error(Error),
}

impl From<Error> for Interrupted {
    fn from(error: Error) -> Self {
        Self::Error(error)
    }
}

struct PairState<'a> {
    signals: &'a Signals,
    deadline: Deadline,
    hidden: Option<terminal::Hidden>,
    pasted: Option<Credential>,
    redraw: Option<Zeroizing<String>>,
    swallowing: bool,
    terminal_signal: Option<&'static str>,
}

type Flow<T> = std::result::Result<T, Interrupted>;

impl PairState<'_> {
    fn input(&mut self, wait: Duration) {
        let Some(hidden) = self.hidden.as_mut() else {
            if !wait.is_zero() {
                self.signals.wait(wait);
            }
            return;
        };
        match hidden.event(wait, self.swallowing) {
            Ok(Some(terminal::Event::Signal(signal))) => self.terminal_signal = Some(signal),
            Ok(Some(terminal::Event::Line(bytes))) => {
                if let Ok(text) = std::str::from_utf8(&bytes) {
                    if text.trim().is_empty() {
                        return;
                    }
                    if let Ok(credential) = Credential::parse(text) {
                        self.pasted = Some(credential);
                        return;
                    }
                }
                self.bad_paste();
            }
            Ok(Some(terminal::Event::TooLong)) => self.bad_paste(),
            Ok(Some(terminal::Event::End)) | Err(_) if !self.swallowing => self.hidden = None,
            _ => {}
        }
    }

    fn bad_paste(&self) {
        if let Some(code) = &self.redraw {
            eprintln!("That wasn't a credential. The code still works.");
            println!("{}", code.as_str());
        } else {
            eprintln!("That wasn't a credential.");
        }
    }

    fn check(&mut self) -> Flow<()> {
        if let Some(signal) = self.signals.pending().or(self.terminal_signal) {
            return Err(Interrupted::Stopped(signal));
        }
        if self.deadline.left().is_zero() {
            return Err(Interrupted::Expired);
        }
        if self.pasted.is_some() {
            return Err(Interrupted::Pasted);
        }
        Ok(())
    }

    fn call(
        &mut self,
        client: &Client,
        method: Method,
        path: &str,
        body: Option<Body>,
        timeout: Duration,
        quiet: bool,
    ) -> Flow<Result<Reply>> {
        self.check()?;
        self.input(Duration::ZERO);
        self.check()?;
        let timeout = timeout.min(self.deadline.left());
        let reply = client.request_interruptible(method, path, body, timeout, quiet, || {
            if self.check().is_err() {
                return true;
            }
            self.input(Duration::ZERO);
            self.check().is_err()
        });
        self.check()?;
        self.input(Duration::ZERO);
        self.check()?;
        Ok(reply)
    }

    // A reply's JSON body. The clock is read as soon as it is parsed, as in the Node CLI: a reply
    // past the deadline by then is ignored, and one parsed in time is kept however long reading
    // it takes afterwards. `call` checks only before parsing.
    fn body(&self, reply: &Reply) -> Flow<Option<Value>> {
        let body = reply.json().ok();
        if self.deadline.left().is_zero() {
            return Err(Interrupted::Expired);
        }
        Ok(body)
    }

    fn pause(&mut self, wait: Duration) -> Flow<()> {
        let pause = Deadline::new(wait);
        loop {
            self.check()?;
            if pause.left().is_zero() {
                return Ok(());
            }
            self.input(INPUT_TICK.min(pause.left()).min(self.deadline.left()));
        }
    }

    fn settle(&mut self) {
        if self.hidden.is_none() || !self.swallowing {
            return;
        }
        let pause = Deadline::new(Duration::from_millis(100));
        while !pause.left().is_zero() && self.signals.pending().or(self.terminal_signal).is_none() {
            self.input(INPUT_TICK.min(pause.left()));
        }
    }
}

fn pair_by_code(
    signals: &Signals,
    origin: &Url,
    origin_text: &str,
    name: String,
    print_link: bool,
    quiet: Option<usize>,
    takes_paste: bool,
) -> Result<(Credential, Option<String>)> {
    let hidden = if takes_paste {
        Some(terminal::Hidden::new().map_err(|_| {
            Error::new("Could not hide typing in the terminal. Run brief pair again.")
        })?)
    } else {
        None
    };
    let key = PairingKey::generate()?;
    let code = PairingCode::generate(&key, origin_text, &name)?;
    let client = Client::new(origin.clone(), None)?;
    let id = code.id();
    let path = format!("/pairings/{id}");
    let mut state = PairState {
        signals,
        deadline: Deadline::new(CODE_LIFETIME),
        hidden,
        pasted: None,
        redraw: None,
        swallowing: false,
        terminal_signal: None,
    };

    let registration = (|| -> Flow<Credential> {
        leave_key(&mut state, &client, &id, &key.public_key)?;
        let link = Zeroizing::new(code.link());
        state.redraw = draw(&link, print_link, quiet, takes_paste)?.map(Zeroizing::new);
        drop(link);
        log("pair drawn", &[]);
        let (seal, tag) = read_seal(&mut state, &client, &path, takes_paste)?;
        if let Some(hidden) = state.hidden.as_mut() {
            state.swallowing = true;
            hidden.swallow();
            println!("The code was scanned. Pairing this computer...");
        }
        log("pair read", &[]);
        let credential = code.open_credential(key, &seal, &tag).map_err(|error| {
            let mut refusal =
                Error::new(format!("{error} Nothing was saved. Run brief pair again."));
            refusal.log_message = Some(format!(
                "The sealed credential did not open ({}).",
                error.refusal
            ));
            refusal
        })?;
        let authenticated = Client::new(origin.clone(), Some(credential))?;
        register(&mut state, &authenticated, &path)?;
        // Recover the credential from the client that authenticated registration.
        Ok(authenticated
            .credential
            .expect("registration client has credential"))
    })();
    state.settle();
    let signal = state.signals.pending().or(state.terminal_signal);
    let pasted = state.pasted.take();
    drop(state);
    if let Some(signal) = signal {
        return Err(stopped(signal));
    }
    match registration {
        Ok(credential) => Ok((credential, Some(name))),
        Err(Interrupted::Pasted) => {
            log("pair pasted", &[]);
            Ok((pasted.expect("a complete paste ended QR pairing"), None))
        }
        Err(Interrupted::Expired) => Err(expired()),
        Err(Interrupted::Stopped(signal)) => Err(stopped(signal)),
        Err(Interrupted::Error(error)) => Err(error),
    }
}

pub(crate) fn poll_interval() -> Duration {
    let configured = std::env::var("BRIEFING_ROOM_POLL_INTERVAL_MS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|&v| v != 0)
        .unwrap_or(3000);
    Duration::from_millis(configured)
}

fn leave_key(state: &mut PairState<'_>, client: &Client, id: &str, public_key: &[u8]) -> Flow<()> {
    let path = format!("/one-time-keys/{id}");
    let body = json!({"key": URL_SAFE_NO_PAD.encode(public_key)});
    let first_window = Deadline::new(KEY_TIMEOUT);
    for attempt in 1..=3 {
        let reply = state.call(
            client,
            Method::PUT,
            &path,
            Some(Body::Json(body.clone())),
            KEY_TIMEOUT,
            false,
        )?;
        if let Ok(reply) = &reply
            && acknowledged(state, reply, "id", id)?
        {
            return Ok(());
        }
        let mut wait = poll_interval();
        if let Ok(reply) = &reply {
            if reply.status == 429 {
                if let Some(delay) = reply.retry_after {
                    if delay > first_window.left() {
                        return Err(not_available(reply.status, reply.code).into());
                    }
                    wait = wait.max(delay);
                }
            } else if reply.status == 503 {
                return Err(not_available(reply.status, reply.code).into());
            } else if !transient(reply.status) {
                return Err(step_failed("Starting pairing", reply).into());
            }
        } else if let Err(error) = &reply
            && !error_retryable(error)
        {
            return Err(Error::new(error.message.clone()).into());
        }
        if attempt == 3 {
            return Err(match reply {
                Ok(reply) if (200..300).contains(&reply.status) => not_available(502, None),
                Ok(reply) => not_available(reply.status, reply.code),
                Err(error) => not_available(error.status.unwrap_or(0), error.code),
            }
            .into());
        }
        state.pause(wait)?;
    }
    unreachable!()
}

fn acknowledged(state: &PairState<'_>, reply: &Reply, field: &str, expected: &str) -> Flow<bool> {
    if !matches!(reply.status, 200 | 201) {
        return Ok(false);
    }
    let body = state.body(reply)?;
    Ok(body
        .as_ref()
        .and_then(|json| json.get(field))
        .and_then(Value::as_str)
        == Some(expected))
}

fn transient(status: u16) -> bool {
    matches!(status, 0 | 200..=299 | 408 | 429 | 500..=599)
}

fn error_retryable(error: &Error) -> bool {
    error.status.is_some_and(transient)
}

fn reply_error(reply: &Reply, message: String) -> Error {
    let mut error = Error::new(message);
    error.status = Some(reply.status);
    error.code = reply.code;
    error
}

fn not_available(status: u16, code: Option<&'static str>) -> Error {
    let server = config::pair_source().server_name();
    let mut error = Error::new(format!(
        "Pairing with a code isn't available on {server} right now. {}",
        pair_without_code()
    ));
    error.status = Some(status);
    error.code = code;
    error.with_log("Pairing by QR code is not available right now.")
}

fn step_failed(step: &str, reply: &Reply) -> Error {
    let server = config::pair_source().server_name();
    if (300..400).contains(&reply.status) {
        let (why, next) = redirect_guidance();
        let message = format!("{step} failed: {server} {why}. {next}, then run brief pair again.");
        return reply_error(reply, message).with_log("The server redirected.");
    }
    let code = reply
        .code
        .filter(|code| *code != "unknown")
        .map(|code| format!(" ({code})"))
        .unwrap_or_default();
    let message = format!(
        "{step} failed: {server} answered {}{code}. Run brief pair again.",
        reply.status
    );
    reply_error(reply, message).with_log(format!("{step} failed."))
}

pub(crate) fn redirect_guidance() -> (&'static str, &'static str) {
    if matches!(config::pair_source(), config::Source::Default) {
        (
            "answered with a redirect: something between this computer and the server, such as a proxy, a VPN or a filter, is probably sending it elsewhere",
            "Check your network",
        )
    } else {
        (
            "answered with a redirect, which the CLI doesn't follow",
            "Set BRIEFING_API_URL to the server's own address (its origin, with no path)",
        )
    }
}

fn no_entry(reply: &Reply) -> bool {
    reply.status == 404 && matches!(reply.code, None | Some("no_pairing"))
}

fn read_seal(
    state: &mut PairState<'_>,
    client: &Client,
    path: &str,
    takes_paste: bool,
) -> Flow<(String, String)> {
    let mut failures = 0;
    loop {
        let reply = state.call(client, Method::GET, path, None, REQUEST_TIMEOUT, true)?;
        let mut wait = poll_interval();
        if let Ok(reply) = &reply {
            let seal = if reply.status == 200 {
                state.body(reply)?.and_then(|json| {
                    Some((
                        json["sealedCredential"].as_str()?.to_owned(),
                        json["codeTag"].as_str().unwrap_or_default().to_owned(),
                    ))
                })
            } else {
                None
            };
            if no_entry(reply) || seal.is_some() {
                if failures > 0 {
                    log(
                        "pair recovered",
                        &[("step", "read"), ("failures", &failures.to_string())],
                    );
                    failures = 0;
                }
                if let Some(seal) = seal {
                    return Ok(seal);
                }
                state.pause(wait)?;
                continue;
            }
            if !transient(reply.status) {
                return Err(step_failed("Waiting for the code to be scanned", reply).into());
            }
            if reply.status == 429 {
                wait = wait.max(reply.retry_after.unwrap_or_default());
            }
        } else if let Err(error) = &reply
            && !error_retryable(error)
        {
            return Err(Error::new(error.message.clone()).into());
        }
        if failures == 0 {
            let server = config::pair_source().server_name();
            let (reason, status) = match &reply {
                Ok(reply) if (200..300).contains(&reply.status) => (
                    format!("{} isn't answering as it should.", capital(&server)),
                    "502".to_owned(),
                ),
                Ok(reply) => (
                    format!("{} isn't answering as it should.", capital(&server)),
                    reply.status.to_string(),
                ),
                Err(error) if error.status == Some(0) => {
                    (error.while_retrying.clone(), "unreachable".to_owned())
                }
                Err(error) => (
                    format!("{} isn't answering as it should.", capital(&server)),
                    error.status.unwrap_or(502).to_string(),
                ),
            };
            eprintln!(
                "{}\nStill waiting for {}; retrying.",
                wrap(&reason),
                if takes_paste {
                    "a scan or a pasted credential"
                } else {
                    "a scan"
                }
            );
            if let Some(code) = &state.redraw {
                println!("{}", code.as_str());
            }
            log("pair retrying", &[("step", "read"), ("status", &status)]);
        }
        failures += 1;
        state.pause(wait)?;
    }
}

fn capital(text: &str) -> String {
    let mut chars = text.chars();
    chars
        .next()
        .map(|first| first.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

fn wrap(text: &str) -> String {
    let mut lines = Vec::<String>::new();
    for word in text.split_whitespace() {
        if let Some(last) = lines
            .last_mut()
            .filter(|line| line.len() + 1 + word.len() <= 80)
        {
            last.push(' ');
            last.push_str(word);
        } else {
            lines.push(word.to_owned());
        }
    }
    lines.join("\n")
}

fn unconfirmed() -> Error {
    let mut error = Error::new(
        "Couldn't confirm that this computer was registered, so nothing was saved. The app may now list this computer with a credential nothing has saved, and if it was paired before, that pairing may have stopped working. Run brief pair again to replace it.",
    );
    error.log_message = Some("The registration could not be confirmed.".to_owned());
    error
}

fn registration_time_up(unknown: bool, limited: bool) -> Error {
    if unknown {
        return unconfirmed();
    }
    if limited {
        let mut error = Error::new(
            "Too many attempts to register this computer. Nothing was saved. Run brief pair again in a minute.",
        );
        error.status = Some(429);
        error.code = Some("rate_limited");
        return error.with_log("Too many attempts to register.");
    }
    expired()
}

fn register(state: &mut PairState<'_>, client: &Client, path: &str) -> Flow<()> {
    let window = Deadline::new(REGISTER_WINDOW);
    let path = format!("{path}/environment");
    let key_id = &client
        .credential
        .as_ref()
        .expect("registration client has credential")
        .key_id;
    let mut unknown = false;
    let mut limited = false;
    loop {
        if window.left().is_zero() || state.deadline.left().is_zero() {
            return Err(registration_time_up(unknown, limited).into());
        }
        let reply = match state.call(
            client,
            Method::POST,
            &path,
            None,
            REQUEST_TIMEOUT.min(window.left()),
            true,
        ) {
            Err(Interrupted::Expired) => return Err(unconfirmed().into()),
            result => result?,
        };
        let confirmed = match &reply {
            Ok(reply) => match acknowledged(state, reply, "keyId", key_id) {
                Err(Interrupted::Expired) => return Err(unconfirmed().into()),
                result => result?,
            },
            Err(_) => false,
        };
        let mut wait = poll_interval();
        let mut lost = false;
        let status = match reply {
            Ok(reply) if confirmed => {
                let status = reply.status.to_string();
                if unknown {
                    log(
                        "pair registered",
                        &[("status", &status), ("after", "unknown")],
                    );
                } else {
                    log("pair registered", &[("status", &status)]);
                }
                return Ok(());
            }
            Ok(reply) if reply.status == 429 => {
                limited = true;
                wait = wait.max(reply.retry_after.unwrap_or_default());
                reply.status.to_string()
            }
            Ok(reply) if transient(reply.status) => {
                lost = true;
                reply.status.to_string()
            }
            Ok(reply) => {
                let completed = reply.status == 401
                    || reply.status == 409 && reply.code == Some("already_registered");
                let message = if no_entry(&reply) {
                    PAIRING_GONE
                } else if completed {
                    PAIRING_CANT_COMPLETE
                } else if reply.status == 409 && reply.code == Some("name_changed") {
                    PAIRING_NAME_CHANGED
                } else {
                    return Err(step_failed("Registering this computer", &reply).into());
                };
                if unknown && (completed || no_entry(&reply)) {
                    return Err(unconfirmed().into());
                }
                return Err(reply_error(
                    &reply,
                    format!("{message} Nothing was saved. Run brief pair again."),
                )
                .with_log(message)
                .into());
            }
            Err(error) if error_retryable(&error) => {
                lost = true;
                error
                    .status
                    .filter(|&s| s != 0)
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| "unreachable".to_owned())
            }
            Err(error) => return Err(error.into()),
        };
        if lost && !unknown {
            unknown = true;
            log(
                "pair retrying",
                &[("step", "register"), ("status", &status)],
            );
        }
        match state.pause(wait.min(window.left())) {
            Err(Interrupted::Expired) => return Err(registration_time_up(unknown, limited).into()),
            result => result?,
        }
    }
}

fn link_length(server: &str, name: &str) -> usize {
    "briefingprotocol://pair/".len() + ((54 + server.len() + name.len()) * 8).div_ceil(6)
}

fn qr_bits(data: &[u8], version: Version, correction: EcLevel) -> Option<Bits> {
    let mut bits = Bits::new(version);
    bits.push_byte_data(data).ok()?;
    bits.push_terminator(correction).ok()?;
    Some(bits)
}

fn version_for(data: &[u8]) -> Option<Version> {
    (1..=40)
        .map(Version::Normal)
        .find(|&version| qr_bits(data, version, EcLevel::L).is_some())
}

fn quiet_zone(
    length: usize,
    print_link: bool,
) -> std::result::Result<usize, (String, &'static str)> {
    let (columns, rows) = terminal::size();
    quiet_zone_at(length, print_link, columns, rows)
}

fn quiet_zone_at(
    length: usize,
    print_link: bool,
    columns: usize,
    rows: usize,
) -> std::result::Result<usize, (String, &'static str)> {
    let width = version_for(&vec![b'x'; length])
        .expect("a pairing link fits QR byte mode")
        .width() as usize;
    let under = 1 + if print_link && columns > 0 {
        length.div_ceil(columns)
    } else {
        usize::from(print_link)
    };
    let fit = |width: usize| {
        (columns == 0 || columns >= width) && (rows == 0 || rows >= width.div_ceil(2) + under)
    };
    if fit(width + 8) {
        return Ok(4);
    }
    if fit(width + 4) {
        return Ok(2);
    }
    if columns > 0 && columns < width + 4 {
        return Err((
            format!(
                "This terminal is {columns} columns wide, and the code needs {}.",
                width + 4
            ),
            "To show the code, widen the window or make its text smaller,",
        ));
    }
    Err((
        format!(
            "This terminal is {rows} rows tall, and the code needs {}.",
            (width + 4).div_ceil(2) + under
        ),
        "To show the code, make the window taller or its text smaller,",
    ))
}

fn render(link: &str, quiet: usize) -> Result<String> {
    let data = link.as_bytes();
    let version =
        version_for(data).ok_or_else(|| Error::new("Could not encode the pairing code."))?;
    let code = [EcLevel::H, EcLevel::Q, EcLevel::M, EcLevel::L]
        .into_iter()
        .find_map(|correction| {
            QrCode::with_bits(qr_bits(data, version, correction)?, correction).ok()
        })
        .ok_or_else(|| Error::new("Could not encode the pairing code."))?;
    let width = code.width();
    let padded = width + quiet * 2;
    let dark = |x: usize, y: usize| {
        (quiet..quiet + width).contains(&x)
            && (quiet..quiet + width).contains(&y)
            && code[(x - quiet, y - quiet)] == Color::Dark
    };
    let mut lines = Vec::with_capacity(padded.div_ceil(2));
    for y in (0..padded).step_by(2) {
        let mut line = "\x1b[38;5;16;48;5;231m".to_owned();
        for x in 0..padded {
            line.push(match (dark(x, y), dark(x, y + 1)) {
                (true, true) => '\u{2588}',
                (true, false) => '\u{2580}',
                (false, true) => '\u{2584}',
                (false, false) => ' ',
            });
        }
        line.push_str("\x1b[0m");
        lines.push(line);
    }
    Ok(lines.join("\n"))
}

fn draw(
    link: &str,
    print_link: bool,
    quiet: Option<usize>,
    takes_paste: bool,
) -> Result<Option<String>> {
    let code = if let Some(quiet) = quiet {
        let code = render(link, quiet)?;
        println!("Scan this code with the Briefing Room app. It works once, for ten minutes.");
        if takes_paste {
            println!(
                "Or paste the credential here, then press Enter. What you paste won't show.\nWaiting for a scan or a pasted credential..."
            );
        } else {
            println!("Waiting for a scan...");
        }
        println!("{code}");
        Some(code)
    } else {
        println!("Open this link in the Briefing Room app. It works once, for ten minutes.");
        None
    };
    if print_link {
        println!("{link}");
    }
    Ok(code)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairing_links_fit_the_claimed_terminal_space() {
        let fixtures: Value =
            serde_json::from_str(include_str!("../vectors/crypto/pairing.json")).unwrap();
        for vector in fixtures["links"].as_array().unwrap() {
            let text = vector["text"].as_str().unwrap();
            let server = vector["server"].as_str().unwrap();
            let name = vector["name"].as_str().unwrap();
            assert_eq!(link_length(server, name), text.len());
            let width = version_for(text.as_bytes()).unwrap().width() as usize;
            let with_full_border = width + 8;
            let with_small_border = width + 4;
            assert_eq!(
                quiet_zone_at(
                    text.len(),
                    false,
                    with_full_border,
                    with_full_border.div_ceil(2) + 1
                ),
                Ok(4)
            );
            assert_eq!(
                quiet_zone_at(
                    text.len(),
                    false,
                    with_small_border,
                    with_small_border.div_ceil(2) + 1
                ),
                Ok(2)
            );
            let link_rows = text.len().div_ceil(with_small_border);
            assert!(
                quiet_zone_at(
                    text.len(),
                    true,
                    with_small_border,
                    with_small_border.div_ceil(2) + link_rows
                )
                .is_err()
            );
            assert_eq!(
                quiet_zone_at(
                    text.len(),
                    true,
                    with_small_border,
                    with_small_border.div_ceil(2) + link_rows + 1
                ),
                Ok(2)
            );
            let rendered = render(text, 2).unwrap();
            assert_eq!(rendered.lines().count(), with_small_border.div_ceil(2));
            assert!(rendered.lines().all(|row| {
                row.strip_prefix("\x1b[38;5;16;48;5;231m")
                    .unwrap()
                    .strip_suffix("\x1b[0m")
                    .unwrap()
                    .chars()
                    .count()
                    == with_small_border
            }));
        }
    }

    #[test]
    fn pairing_name_normalizes_by_scalar_and_never_draws_formatting() {
        assert_eq!(
            propose_name(Some(" \u{039f}\u{03a3} ".to_owned())).unwrap(),
            "\u{03bf}\u{03c3}"
        );
        assert!(propose_name(Some("\u{0130}".repeat(21))).is_err());
        assert!(propose_name(Some("studio\u{202e}home".to_owned())).is_err());
        assert!(is_saved_name("studio"));
        assert!(!is_saved_name(" Studio "));
    }
}
