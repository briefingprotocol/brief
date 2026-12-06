use crate::{api::Site, config::Source, error::Error};
use std::time::Duration;

#[derive(Default)]
pub struct About<'a> {
    pub id: Option<&'a str>,
    pub record: Option<&'a str>,
    pub image: bool,
}

const TRY_AGAIN: &str = "Try again, and tell the user if it keeps happening.";
const TELL_USER: &str = "Stop and tell the user, who decides whether to update the brief CLI.";

fn start(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map_or_else(String::new, |ch| {
        format!("{}{}", ch.to_ascii_uppercase(), chars.as_str())
    })
}

fn said(why: impl Into<String>, step: &str, status: u16) -> Error {
    let why = why.into();
    let mut error = Error::new(if step.is_empty() {
        why.clone()
    } else {
        format!("{why} {step}")
    });
    error.status = Some(status);
    error.while_retrying = why;
    // The status and code say what happened; a few statuses give fixed words (http below).
    error.log_message = None;
    error
}

fn check(site: Site, subject: &str) -> String {
    if site.is_default {
        "Check this computer's internet connection and try again.".into()
    } else {
        format!("Check that {subject} is running and the address is right, then try again.")
    }
}

pub fn malformed(site: Site) -> Error {
    said(
        format!(
            "The reply from {} wasn't what it should be.",
            site.source.server_name()
        ),
        &check(site, "the server"),
        502,
    )
    .with_log("The server sent a reply that is not what it should be.")
}

pub fn network(site: Site, timeout: bool) -> Error {
    let server = site.source.server_name();
    if timeout {
        let mut error = said(
            format!("{} didn't reply in time.", start(&server)),
            &check(site, "it"),
            0,
        );
        error.deadline = true;
        return error.with_log("The server did not reply in time.");
    }
    let mut error = said(format!("Can't reach {server}."), &check(site, "it"), 0);
    error.while_retrying = if site.is_default {
        format!("Can't reach {server}; check your internet connection.")
    } else {
        format!("Can't reach {server}. Check that it is running and the address is right.")
    };
    error.with_log("Can't reach the server.")
}

pub fn http(
    site: Site,
    status: u16,
    code: Option<&'static str>,
    retry_after: Option<Duration>,
    about: About<'_>,
) -> Error {
    let server = start(&site.source.server_name());
    let named = about.id;
    let mut error = match (status, code) {
        (300..=399, _) => {
            let (why, step) = if site.is_default {
                (
                    "answered with a redirect: something between this computer and the server, such as a proxy, a VPN or a filter, is probably sending it elsewhere",
                    "Check your network",
                )
            } else if site.source == Source::File {
                (
                    "answered with a redirect, which the CLI doesn't follow",
                    "Set BRIEFING_API_URL to the server's own address (its origin, with no path), or run brief pair again with it set to save that address",
                )
            } else {
                (
                    "answered with a redirect, which the CLI doesn't follow",
                    "Set BRIEFING_API_URL to the server's own address (its origin, with no path)",
                )
            };
            said(format!("{server} {why}. {step} and try again."), "", status)
        }
        (401, _) => {
            let why = if site.from_variable {
                "The server did not accept the credential in BRIEFING_TOKEN. The environment may have been removed or replaced in the Briefing Room app: add it again there and set BRIEFING_TOKEN to the new credential."
            } else {
                "The server did not accept this computer's credential. It may have been removed or replaced in the Briefing Room app: ask the user to pair it again by running brief pair in a terminal themselves."
            };
            said(why, "", status)
        }
        (403, _) => said(
            "The server refused this request (403). The CLI acts as an environment, with the credential the Briefing Room app shows when an environment is added:",
            if site.from_variable {
                "set BRIEFING_TOKEN to that credential."
            } else {
                "ask the user to pair this computer again by running brief pair in a terminal themselves."
            },
            status,
        ),
        (404, _) if named.is_some() => {
            let id = named.unwrap();
            if let Some(record) = about.record {
                said(
                    format!(
                        "The server says it has no {record} record of brief {id} for this environment (404)."
                    ),
                    TRY_AGAIN,
                    status,
                )
            } else {
                said(
                    format!(
                        "The server says there is no brief {id} that this environment can read (404). Check the id: brief list shows this environment's recent briefs. A brief posted with an earlier credential of this computer can't be read with this one."
                    ),
                    "",
                    status,
                )
            }
        }
        (404 | 405, _) => said(
            format!("{server} did not take this request ({status})."),
            TRY_AGAIN,
            status,
        ),
        (408, _) => said(format!("{server} timed out (408)."), "Try again.", status),
        (409, Some("id_taken")) => said(
            "The server says an id this post uses is taken (409). Post the brief again: each post makes new ids.",
            "",
            status,
        ),
        (409, Some("already_answered" | "cancelled" | "not_answered")) if named.is_some() => {
            let id = named.unwrap();
            let reason = match code {
                Some("already_answered") => {
                    format!("the user already answered brief {id}, so it refused this request")
                }
                Some("cancelled") => {
                    format!("brief {id} was cancelled, so it refused this request")
                }
                _ => format!(
                    "brief {id} has no answer to report on: it is waiting, or it was cancelled"
                ),
            };
            said(
                format!("The server says {reason} (409). Check it: brief show {id}"),
                "",
                status,
            )
        }
        (409, _) => {
            let step = named.map_or_else(
                || TRY_AGAIN.to_owned(),
                |id| format!("Run brief show {id} to see where the brief stands."),
            );
            said(
                "The server refused this request as a conflict (409).",
                &step,
                status,
            )
        }
        (413, Some("quota_exceeded")) if !about.image => said(
            "This brief's images would go over this inbox's limit for image uploads over the last 30 days, so the brief wasn't posted.",
            "Post it again without images, or tell the user.",
            status,
        ),
        (413, None | Some("too_large" | "unknown")) if about.image => said(
            format!(
                "{server} did not accept this image because it is larger than that server takes (413), so the brief wasn't posted."
            ),
            "Post it without this image or with a smaller one, and tell the user.",
            status,
        ),
        (413, _) if !about.image => said(
            "The server refused what was sent as over its size limit (413). The CLI checks the spec's limits before it sends anything, so this CLI and the server don't agree.",
            TELL_USER,
            status,
        ),
        (422, _) => said(
            "The server refused what was sent as invalid (422). The CLI checks what it sends against the spec first, so this CLI and the server don't agree.",
            TELL_USER,
            status,
        ),
        (426, _) => said(
            "The server says this needs a newer CLI (426), so this CLI and the server don't agree.",
            TELL_USER,
            status,
        ),
        (429, _) => {
            let step = match retry_after.map(|value| value.as_secs()) {
                None | Some(0) => "Try again in a minute.".to_owned(),
                Some(1) => "Try again in 1 second.".to_owned(),
                Some(seconds) => format!("Try again in {seconds} seconds."),
            };
            said("Too many attempts.", &step, status)
        }
        (503, _) => said(
            format!("{server} is unavailable right now (503)."),
            "Try again in a minute.",
            status,
        ),
        (500..=599, _) => said(
            format!("{server} had an error ({status})."),
            "Try again in a minute.",
            status,
        ),
        _ => said(format!("{server} answered {status}."), TRY_AGAIN, status),
    };
    error.code = code;
    error.retry_after = retry_after;
    match status {
        300..=399 => error.with_log("The server redirected."),
        401 if site.from_variable => {
            error.with_log("The server did not accept the credential in BRIEFING_TOKEN.")
        }
        401 => error.with_log("The server did not accept the credential."),
        403 => error.with_log("The server refused the credential."),
        429 => error.with_log("Too many attempts."),
        _ => error,
    }
}

pub fn record(
    id: Option<&str>,
    what: &str,
    why: impl std::fmt::Display,
    category: impl std::fmt::Display,
) -> Error {
    let subject = id.map_or_else(
        || "A brief this environment listed".to_owned(),
        |id| format!("Brief {id}"),
    );
    let mut error = Error::new(format!(
        "{subject} can't be read: its {what} record did not open, so nothing from it is shown. {why}"
    ));
    error.log_message = Some(format!("The {what} record did not open ({category})."));
    error
}

pub fn too_old(id: &str) -> Error {
    Error::new(format!(
        "Brief {id} is from a newer version of Briefing Room than this CLI, which is too old to read it, so nothing from it is shown: stop and tell the user, who decides whether to update the brief CLI."
    ))
    .with_log("This CLI is too old to read the brief.")
}
