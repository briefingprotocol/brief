use std::collections::HashMap;
use std::io::{self, IsTerminal};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::api::Client;
use crate::commands;
use crate::config;
use crate::error::{Error, Result};
use crate::pair::signal_status;
use crate::workflow::{Signals, log};

/// A point's demo image, which the server serves at `/welcome/<file>`. Only the bytes with this
/// hash are used, so the server can't choose the picture.
struct DemoImage {
    file: &'static str,
    sha256: &'static str,
    caption: &'static str,
}

/// One a point, in the points' order, each showing the swipe its point teaches.
const DEMO_IMAGES: [DemoImage; 3] = [
    DemoImage {
        file: "swipe-right.png",
        sha256: "cb29d01ea6b56cf5dbbf0e81ddfb35e6fbee88e190363d581bfa281f1de65a72",
        caption: "A point card swiped right",
    },
    DemoImage {
        file: "swipe-left.png",
        sha256: "c6115961f9b6ccb462ba548b612331fb1d6380ea847a736a5bd9194edb683e61",
        caption: "A point card swiped left",
    },
    DemoImage {
        file: "swipe-down.png",
        sha256: "6ed7e0797189a33c94908cfe334ff3ee8922c5f9672631b87da89387140fe49e",
        caption: "A point card swiped down",
    },
];
const STOPPED: &str = "Stopped waiting. The welcome brief is on your device; answer it anytime.";

pub(crate) fn run(client: &Client, paired_with_code: bool, signals: &Signals) -> Result<u8> {
    if let Some(signal) = signals.pending() {
        return Ok(stopped_after_save(signal, paired_with_code));
    }
    let welcome = send(client, signals);
    if let Some(signal) = signals.pending() {
        return Ok(stopped_after_save(signal, paired_with_code));
    }
    let brief = match welcome {
        Ok(brief) => brief,
        Err(mut error)
            if error.status == Some(401) || !paired_with_code && error.status == Some(403) =>
        {
            if paired_with_code {
                log("pair saved", &[("welcome", "refused")]);
                error.message = "The credential is saved, but it no longer works: this computer was removed in the Briefing Room app, or replaced by another pairing. Run brief pair again.".to_owned();
            } else {
                let failed = if error.status == Some(401) {
                    "didn't accept it"
                } else {
                    "refused it (403)"
                };
                error.message = format!(
                    "The credential is saved, but the server {failed}, so no welcome brief was sent. This computer may have been removed or replaced in the Briefing Room app: run brief pair again."
                );
            }
            return Err(error);
        }
        Err(error) => {
            let message = if paired_with_code {
                log("pair saved", &[("welcome", "failed")]);
                "the credential is saved, but the welcome brief could not be delivered"
            } else {
                "could not send the welcome brief"
            };
            eprintln!("Warning: {message}: {}.", why_not_sent(&error));
            return Ok(0);
        }
    };
    let id = brief["id"]
        .as_str()
        .ok_or_else(|| Error::new("The welcome brief was stored but has no id."))?;
    if paired_with_code {
        let image = if brief["points"][0]["images"]
            .as_array()
            .is_some_and(|v| !v.is_empty())
        {
            "yes"
        } else {
            "no"
        };
        log("pair saved", &[("welcome", "sent"), ("image", image)]);
    }
    println!("Sent a welcome brief ({id}). Answer it on your device.");
    if io::stdout().is_terminal() {
        return close(client, id, signals);
    }
    Ok(0)
}

fn stopped_after_save(signal: &'static str, paired_with_code: bool) -> u8 {
    if paired_with_code {
        log("pair stopped", &[("signal", signal), ("saved", "yes")]);
        eprintln!(
            "\nPairing stopped. The credential is saved, but the welcome brief may not have been sent."
        );
    }
    signal_status(signal)
}

fn send(client: &Client, signals: &Signals) -> Result<Value> {
    let deadline = Instant::now() + Duration::from_secs(15);
    // Together or not at all: without one of them, the brief goes without any.
    let images = fetch_demo_images(client, signals).unwrap_or_default();
    commands::send_welcome_brief(
        client,
        draft(!images.is_empty()),
        &images,
        Some(deadline),
        draft(false),
        signals,
    )
}

/// One after another, all within 10 seconds, ending at the first that isn't exactly its bytes.
fn fetch_demo_images(client: &Client, signals: &Signals) -> Option<HashMap<String, Vec<u8>>> {
    let deadline = Instant::now() + Duration::from_secs(10);
    DEMO_IMAGES
        .iter()
        .map(|image| {
            client
                .public_bytes(
                    &format!("/welcome/{}", image.file),
                    512 * 1024,
                    deadline.saturating_duration_since(Instant::now()),
                    || signals.pending().is_some(),
                )
                .ok()
                .filter(|bytes| hex::encode(Sha256::digest(bytes)) == image.sha256)
                .map(|bytes| (image.file.to_owned(), bytes))
        })
        .collect()
}

fn draft(has_images: bool) -> Value {
    let images = |point: usize| {
        if has_images {
            let image = &DEMO_IMAGES[point];
            json!([{ "path": image.file, "caption": image.caption }])
        } else {
            json!([])
        }
    };
    let shown = if has_images {
        ", as shown in the Approved picture"
    } else {
        ""
    };
    json!({
        "title": "Swipe right to continue",
        "body": "Tap this card, or swipe right, to get to the points. When all three are decided, this card comes back; drag it all the way right, or hold **Send**, to send.\n\nThis is just practice. All this computer does is read your answer.",
        "agent": "Briefing Room",
        "points": [
            {
                "title": "Accept the recommendation",
                "tag": "Swipe right",
                "body": format!("Swipe right to accept and move on{shown}. Tapping the option only ticks it; swiping is what moves on."),
                "images": images(0),
                "options": [{ "label": "Swiped right to accept", "recommended": true }]
            },
            {
                "title": "Put a point aside for later",
                "tag": "Swipe left",
                "body": "Swipe left for Later to set this aside. When the review shows Continue, swipe right to bring it back, then swipe right to accept.",
                "images": images(1),
                "options": [
                    { "label": "Tried Later, then accepted", "recommended": true },
                    { "label": "Accepted without trying Later" }
                ]
            },
            {
                "title": "Go back up to the brief",
                "tag": "Swipe down",
                "body": "Swipe down to go back up to the brief card. Swipe right on Continue for the next open point, which may be this one or one you set aside. You can tick more than one option here; a swipe right accepts the recommended ones.",
                "images": images(2),
                "select": "many",
                "options": [
                    { "label": "Went back up to the brief", "recommended": true },
                    { "label": "Came back with Continue", "recommended": true },
                    { "label": "Ticked this one too" }
                ]
            }
        ]
    })
}

fn why_not_sent(error: &Error) -> String {
    let server = config::pair_source().server_name();
    match error.status {
        None => "it could not be sent".to_owned(),
        Some(0) => format!("{server} couldn't be reached. {}", check_server("it")),
        Some(300..=399) => {
            let (why, step) = crate::pair::redirect_guidance();
            format!("{server} {why}. {step}")
        }
        Some(502) if error.while_retrying.ends_with("wasn't what it should be.") => {
            format!(
                "the reply from {server} wasn't what it should be. {}",
                check_server("the server")
            )
        }
        Some(status) => {
            let code = error
                .code
                .filter(|code| *code != "unknown")
                .map(|code| format!(" ({code})"))
                .unwrap_or_default();
            format!("{server} answered {status}{code}")
        }
    }
}

fn check_server(subject: &str) -> String {
    if matches!(config::pair_source(), config::Source::Default) {
        "Check this computer's internet connection".to_owned()
    } else {
        format!("Check that {subject} is running and the address is right")
    }
}

fn close(client: &Client, id: &str, signals: &Signals) -> Result<u8> {
    println!(
        "Waiting for your answer...\n(Ctrl-C to stop waiting; this computer stays paired either way.)"
    );
    let answered =
        commands::wait_for_answer_in(client, id, Some(Duration::from_secs(600)), || {}, signals);
    let signal =
        signals
            .pending()
            .or_else(|| match answered.as_ref().err().map(|error| error.exit) {
                Some(130) => Some("SIGINT"),
                Some(131) => Some("SIGQUIT"),
                _ => None,
            });
    if let Some(signal) = signal {
        if matches!(signal, "SIGINT" | "SIGQUIT") {
            println!("\n{STOPPED}");
            return Ok(if signal == "SIGINT" { 0 } else { 131 });
        }
        return Ok(signal_status(signal));
    }
    let answered = match answered {
        Ok(answered) => answered,
        Err(error) if error.exit == 2 && error.status.is_none() => {
            println!("{STOPPED}");
            return Ok(0);
        }
        Err(error) if error.exit == 3 => return Ok(0),
        Err(error) => {
            if !error.logged {
                log_failed("wait error", id, &error);
            }
            eprintln!(
                "Warning: stopped waiting for the welcome brief's answer: {}",
                why_failed(&error)
            );
            return Ok(0);
        }
    };
    if answered["response"].is_null() {
        return Ok(0);
    }
    println!("Got an answer to the welcome brief. Agents on this computer can now send briefs.");
    let text = outcome(&answered["response"]);
    if let Err(error) = commands::done(client, id, &text) {
        log_failed("done error", id, &error);
        eprintln!(
            "Warning: could not record the welcome brief's outcome: {}",
            why_failed(&error)
        );
    }
    Ok(0)
}

fn why_failed(error: &Error) -> String {
    if error.deadline && error.exit == 1 {
        return "gave up after 10 minutes, and the server could not be reached at the end. The welcome brief is on your device; answer it anytime.".to_owned();
    }
    match error.status {
        None | Some(300..=399) => error.message.clone(),
        Some(0) => "the server could not be reached.".to_owned(),
        Some(401) => "the server didn't accept this computer's credential (it may have been removed or replaced in the Briefing Room app). Run brief pair again.".to_owned(),
        Some(403) => "the server refused this computer's credential (403). It may have been removed or replaced in the Briefing Room app: run brief pair again.".to_owned(),
        Some(404) => "the server no longer has it (404). This computer is still paired.".to_owned(),
        Some(status) => format!("the server answered {status}."),
    }
}

fn log_failed(event: &str, id: &str, error: &Error) {
    if let Some(status) = error.status {
        let status = if status == 0 {
            "unreachable".to_owned()
        } else {
            status.to_string()
        };
        let mut fields = vec![("id", id), ("kind", "api"), ("status", &status)];
        if let Some(code) = error.code {
            fields.push(("code", code));
        }
        log(event, &fields);
    } else {
        log(event, &[("id", id), ("kind", "cli")]);
    }
}

fn outcome(response: &Value) -> String {
    let mut text = "Your answer reached this computer, and it's all set up. Agents on this computer can now send briefs like this one, and you'll answer them the same way.".to_owned();
    let flatten = |note: &str| {
        note.split(|c: char| (c.is_whitespace() && c != '\u{0085}') || c == '\u{feff}')
            .filter(|word| !word.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    };
    let note = response["points"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|point| &point["note"])
        .chain(std::iter::once(&response["note"]))
        .filter_map(Value::as_str)
        .map(flatten)
        .find(|note| !note.is_empty());
    if let Some(note) = note {
        let quoted = if note.chars().count() > 100 {
            let shorter = note.chars().take(100).collect::<String>();
            format!("{}\u{2026}", shorter.trim_end())
        } else {
            note
        };
        text.push_str(&format!(
            " Your note reached it too: \u{201c}{quoted}\u{201d}."
        ));
    }
    text
}
