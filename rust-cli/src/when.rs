use crate::{
    commands::authed_client,
    config,
    error::Result,
    update,
    workflow::{
        OPT_OUT, configured_delay, hook_sleep_limit, hooks_active, in_words, log, opted_out,
        stale_skill_copies,
    },
};
use std::env;

const CARRY_ON: &str = "Carry on without it, asking in the session as usual.";

fn unusable(event: &str, sentence: &str, fields: &[(&str, &str)]) -> Result<u8> {
    log(event, fields);
    println!("{sentence}\n{CARRY_ON}");
    Ok(1)
}

pub(crate) fn run() -> Result<u8> {
    if !config::locally_set_up() {
        return unusable(
            "when not-set-up",
            "Briefing Room is not set up here. BRIEFING_TOKEN is not set and this computer is not paired, so it can't be used in this session.",
            &[],
        );
    }
    if env::current_dir().is_ok_and(|dir| opted_out(&dir)) {
        return unusable(
            "when opted-out",
            &format!(
                "This repository opts out of Briefing Room: its BRIEFING.md has the line \"{OPT_OUT}\". Don't send briefs here."
            ),
            &[],
        );
    }
    let setting = configured_delay();
    let client = match authed_client() {
        Ok(client) => client,
        Err(error) => {
            let fields = error
                .log_message
                .as_deref()
                .map(|message| ("message", message));
            return unusable(
                "when broken",
                &format!("Briefing Room can't be used in this session: {error}"),
                fields.as_slice(),
            );
        }
    };
    if let Err(error) = client.reach() {
        let status = error
            .status
            .filter(|status| *status != 0)
            .map(|status| status.to_string())
            .unwrap_or_else(|| "unreachable".to_owned());
        let mut fields = vec![("status", status.as_str())];
        if let Some(code) = error.code {
            fields.push(("code", code));
        }
        let (event, guidance) = if error.retryable() {
            ("when unreachable", &error.while_retrying)
        } else {
            ("when refused", &error.message)
        };
        return unusable(
            event,
            &format!("Briefing Room can't be used in this session: {guidance}"),
            &fields,
        );
    }
    let seconds = setting.seconds;
    let delay = in_words(seconds as f64);
    let hooks = seconds > 0 && hooks_active();
    let seconds_field = seconds.to_string();
    let mut fields = vec![
        ("delay", seconds_field.as_str()),
        ("hooks", if hooks { "yes" } else { "no" }),
    ];
    if let Some(invalid) = setting.invalid {
        fields.push(("invalid", invalid));
    }
    let update = update::interval();
    let update_invalid = update.invalid.map(|source| format!("invalid-{source}"));
    if let Some(invalid) = &update_invalid {
        fields.push(("update", invalid));
    }
    log("when usable", &fields);
    println!("Briefing Room can be used here: it is set up and the server answered.");
    if seconds == 0 {
        println!(
            "The delay is 0: the user wants briefs at once.\nWhen your turn ends waiting on the user, post the brief at once instead of waiting."
        );
    } else {
        println!(
            "The delay is {delay}: how long the user has to reply in the session before you send a brief."
        );
        if hooks {
            println!(
                "When your turn ends waiting on the user, say it in the session and end your turn. The Briefing Room hook wakes you after {delay} if they haven't replied; then send the brief. The hook knows you are waiting when your last message ends on a question; when it doesn't, run brief delay just before you end your turn, which tells the hook and returns at once."
            );
            let earlier = hook_sleep_limit(None);
            if seconds > earlier {
                let approx = in_words((earlier as f64 / 60.0).round() * 60.0);
                println!(
                    "If the hook's entry is from an older brief install, it wakes you after about {approx} instead, until brief install --user updates an entry in the user's settings, or brief install --repo one in the repository's."
                );
            }
        } else {
            println!(
                "When your turn ends waiting on the user, say it in the session and, as your last action, start brief delay in the background. It waits {delay} and sends nothing; if they haven't replied when it finishes, send the brief."
            );
        }
    }
    if let Some(problem) = setting.problem {
        println!("{problem}");
    }
    let (user, repo) = stale_skill_copies();
    if !user.is_empty() || !repo.is_empty() {
        let fix = if repo.is_empty() {
            "brief install --user updates their user's copy."
        } else if user.is_empty() {
            "brief install --repo updates the repository's, for them to commit."
        } else {
            "brief install --user updates their user's copy, and brief install --repo the repository's, for them to commit."
        };
        let copies = user
            .into_iter()
            .chain(repo)
            .collect::<Vec<_>>()
            .join(" and ");
        println!(
            "The brief skill in {copies} is not the one this brief CLI installs. Tell the user: one of them is out of date. {fix}"
        );
    }
    if let Some(problem) = update.problem {
        println!("{problem}");
    }
    // From the last check, an interval old at most; this one's answer is for a later session.
    if let Some(latest) = update::to_announce() {
        println!(
            "A newer brief CLI is out: {latest} (this one is {}). Don't update it yourself: tell the user, who can update it with {}, or however they installed it.",
            env!("CARGO_PKG_VERSION"),
            update::UPDATE_COMMAND
        );
    }
    update::start_check();
    Ok(0)
}
