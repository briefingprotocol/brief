use super::{
    EARLIER_LIMIT, Signals, configured_delay, hook_sleep_limit, in_words, log, opted_out,
    state::{
        Recorded, claim_stop, heard_from_user, live, log_session, now, prune_sessions,
        stop_process, update_session,
    },
};
use crate::{
    config,
    error::{Error, Result},
};
use regex::{Regex, RegexBuilder};
use serde_json::Value;
use std::{
    env,
    io::{self, Read},
    path::Path,
    process,
    sync::LazyLock,
    time::Duration,
};

pub(crate) fn hook(event: &str, limit: Option<u64>) -> Result<u8> {
    let outcome = match event {
        "prompt" => prompt(),
        "stop" => stop(limit),
        _ => return Err(Error::new("Run brief hook stop or brief hook prompt.")),
    };
    Ok(outcome.unwrap_or_else(|_| {
        log(
            if event == "prompt" {
                "prompt error"
            } else {
                "stop error"
            },
            &[],
        );
        0
    }))
}

fn input() -> Option<(String, Value)> {
    let mut text = String::new();
    io::stdin().read_to_string(&mut text).ok()?;
    let data: Value = serde_json::from_str(&text).ok()?;
    log_session(data.get("session_id")?.as_str()?);
    Some((text, data))
}

fn off_here(data: &Value) -> Option<&'static str> {
    if !config::locally_set_up() {
        return Some("not-set-up");
    }
    let dir = data["cwd"]
        .as_str()
        .map(Path::new)
        .map(Path::to_owned)
        .or_else(|| env::current_dir().ok());
    dir.filter(|dir| opted_out(dir)).map(|_| "opted-out")
}

fn prompt() -> io::Result<u8> {
    let Some((_, data)) = input() else {
        return Ok(0);
    };
    if let Some(reason) = off_here(&data) {
        log("prompt skip", &[("reason", reason)]);
        return Ok(0);
    }
    let id = data["session_id"].as_str().unwrap_or_default();
    update_session(id, |session| session.hooks_active = true)?;
    let text = data["prompt"].as_str().unwrap_or_default().trim_start();
    if text.starts_with("<task-notification>") {
        log("prompt task-notification", &[]);
    } else if text.starts_with("Another Claude session sent a message")
        || text.starts_with("<agent-message")
    {
        log("prompt agent-message", &[]);
    } else {
        log("prompt user", &[("stopped", heard_from_user(id)?)]);
    }
    prune_sessions();
    Ok(0)
}

fn running(data: &Value, pattern: &Regex) -> bool {
    data["background_tasks"].as_array().is_some_and(|tasks| {
        tasks.iter().any(|task| {
            task["command"]
                .as_str()
                .is_some_and(|command| pattern.is_match(command))
        })
    })
}

struct Shape {
    chars: String,
    mark: String,
    asked: bool,
}

fn message_shape(message: &str) -> Shape {
    static OMIT: LazyLock<Regex> =
        LazyLock::new(|| {
            RegexBuilder::new(
        r#"```.*?(?:```|$)|`[^`\n]*`|https?://\S+|"[^"\n]*"|\u{201c}[^\u{201d}\n]*\u{201d}"#
    ).dot_matches_new_line(true).build().unwrap()
        });
    let text = OMIT.replace_all(message, " ");
    let mut prose = String::new();
    let mut rest = 0;
    let mut scan = 0;
    while let Some(open) = text[scan..].find('\'').map(|index| scan + index) {
        scan = open + 1;
        let preceded = text[..open]
            .chars()
            .next_back()
            .is_none_or(|c| c.is_whitespace() || matches!(c, '(' | '['));
        if !preceded {
            continue;
        }
        let Some(close) = text[scan..].find(['\'', '\n']).map(|index| scan + index) else {
            break;
        };
        let followed = text[close + 1..].chars().next().is_none_or(|c| {
            c.is_whitespace() || matches!(c, '.' | ',' | ';' | ':' | '!' | '?' | ')' | ']')
        });
        if text.as_bytes()[close] == b'\'' && followed {
            prose.push_str(&text[rest..open]);
            prose.push(' ');
            rest = close + 1;
            scan = rest;
        }
    }
    prose.push_str(&text[rest..]);
    let prose = prose.trim_end();
    let mark = prose
        .rfind('?')
        .map(|index| prose[index + 1..].encode_utf16().count());
    Shape {
        chars: prose.encode_utf16().count().to_string(),
        mark: mark
            .map(|count| count.to_string())
            .unwrap_or_else(|| "none".to_owned()),
        asked: mark.is_some_and(|count| count < 300),
    }
}

fn stop(limit: Option<u64>) -> io::Result<u8> {
    static RUNNING_BRIEF: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(^|[\s;&|(])brief\s+(post|wait)\b").unwrap());
    static RUNNING_DELAY: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(^|[\s;&|(])brief\s+delay\b").unwrap());
    let delay = configured_delay();
    let invalid = delay.invalid.map(|source| format!("invalid-{source}"));
    let skip = |reason: &str, fields: &[(&str, &str)]| {
        let mut all = vec![("reason", reason)];
        all.extend_from_slice(fields);
        if let Some(invalid) = &invalid {
            all.push(("delay", invalid));
        }
        log("stop skip", &all);
        Ok(0)
    };
    let Some((text, data)) = input() else {
        return skip("bad-input", &[]);
    };
    if let Some(reason) = off_here(&data) {
        return skip(reason, &[]);
    }
    let id = data["session_id"].as_str().unwrap_or_default();
    if !claim_stop(id, &text)? {
        return skip("duplicate", &[]);
    }
    update_session(id, |session| session.hooks_active = true)?;
    if data["stop_hook_active"] == Value::Bool(true) {
        return skip("stop-hook-active", &[]);
    }
    if delay.seconds == 0 {
        return skip("no-delay", &[]);
    }
    let mut marked = false;
    let record = update_session(id, |session| {
        marked = session.waiting_since.take().is_some()
    })?;
    if running(&data, &RUNNING_BRIEF) || live(record.brief_pid, Recorded::Brief).is_some() {
        update_session(id, |session| {
            if session.wait_token == record.wait_token {
                session.forget_wait();
            }
        })?;
        let stopped = stop_process(record.wait_pid, Recorded::Stop);
        return if stopped {
            skip("brief-running", &[("ended", "wait")])
        } else {
            skip("brief-running", &[])
        };
    }

    let shape = data["last_assistant_message"].as_str().map(message_shape);
    let asked = shape.as_ref().is_some_and(|shape| shape.asked);
    if !asked && !marked {
        return if let Some(shape) = &shape {
            skip(
                "no-question",
                &[("chars", &shape.chars), ("mark", &shape.mark)],
            )
        } else {
            skip("no-message", &[])
        };
    }
    let asked_yes_no = if asked { "yes" } else { "no" };
    if record
        .woke_at
        .is_some_and(|woke| record.prompt_at.unwrap_or(0) <= woke)
    {
        return skip("already-woke", &[("asked", asked_yes_no)]);
    }
    if live(record.delay_pid, Recorded::Delay).is_some() || running(&data, &RUNNING_DELAY) {
        return skip("delay-running", &[("asked", asked_yes_no)]);
    }

    let signals = Signals::new(false)?;
    let now_ms = now();
    let kept = if live(record.wait_pid, Recorded::Stop).is_some() {
        record.wait_started_at.zip(record.wait_until)
    } else {
        None
    };
    let (started, until) = kept.unwrap_or((now_ms, now_ms + delay.seconds * 1000));
    let mut nonce = [0_u8; 16];
    getrandom::fill(&mut nonce).map_err(io::Error::other)?;
    let token = hex::encode(nonce);
    update_session(id, |session| {
        session.wait_pid = Some(process::id());
        session.wait_token = Some(token.clone());
        session.wait_started_at = Some(started);
        session.wait_until = Some(until);
    })?;
    let replaced = stop_process(record.wait_pid, Recorded::Stop);
    let remaining = until.saturating_sub(now_ms);
    let limit_ms = hook_sleep_limit(limit).saturating_mul(1_000);
    let wait_ms = remaining.min(limit_ms);
    let wait_secs = ((wait_ms as f64 / 100.0).round() / 10.0).to_string();
    let limit_secs = limit.unwrap_or(EARLIER_LIMIT).to_string();
    let mut fields = vec![
        ("seconds", wait_secs.as_str()),
        ("asked", if asked { "yes" } else { "delay" }),
    ];
    if let Some(shape) = &shape {
        let (chars, mark) = (shape.chars.as_str(), shape.mark.as_str());
        fields.extend([("chars", chars), ("mark", mark)]);
    }
    if replaced {
        fields.push(("replaced", "yes"));
    }
    if kept.is_some() {
        fields.push(("deadline", "kept"));
    }
    if remaining > limit_ms {
        fields.extend([("capped", "yes"), ("limit", &limit_secs)]);
    }
    if let Some(invalid) = &invalid {
        fields.push(("delay", invalid));
    }
    log("stop wait", &fields);

    if let Some(signal) = signals.wait(Duration::from_millis(wait_ms)) {
        log("stop stopped", &[("signal", signal)]);
        return Ok(0);
    }
    let mut decided = false;
    let mut reason = None;
    update_session(id, |session| {
        if session.wait_token.as_deref() != Some(&token) {
            return;
        }
        decided = true;
        reason = if session.brief_out_at.unwrap_or(0) >= started {
            Some("brief-sent")
        } else if live(session.brief_pid, Recorded::Brief).is_some() {
            Some("brief-running")
        } else {
            None
        };
        session.forget_wait();
        if reason.is_none() {
            session.woke_at = Some(now());
        }
    })?;
    if !decided {
        log("stop superseded", &[]);
        return Ok(0);
    }
    if let Some(reason) = reason {
        log("stop quiet", &[("reason", reason)]);
        return Ok(0);
    }
    log("stop wake", &[]);
    let waited = now_ms.saturating_add(wait_ms).saturating_sub(started);
    let duration = in_words((waited as f64 / 1000.0).round());
    eprintln!(
        "The user has not replied for {duration}. If you are waiting on them, send it as a brief now, following the brief skill (or your Briefing Room instructions), and post it with brief post <file> --wait. If you are not waiting on them, do nothing."
    );
    Ok(2)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_question_must_belong_to_the_assistant_text() {
        assert!(message_shape("Do you want this?\n\n- Use A\n- Use B").asked);
        assert!(
            !message_shape(
                "The button says 'Are you sure?' and the answer is in https://example.org/?q=done."
            )
            .asked
        );
        assert!(!message_shape("Don't call it 'Continue?' in the interface.").asked);
        assert!(!message_shape("Here's code:\n\n```\nfn example() { bail!(); }\n?```").asked);
        assert!(!message_shape(&format!("An earlier question? {}", "a".repeat(300))).asked);
    }
}
