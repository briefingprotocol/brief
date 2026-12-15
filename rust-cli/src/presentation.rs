use crate::commands::timestamp;
use serde_json::Value;
use std::fmt::Write;
use time::OffsetDateTime;

fn escape(text: &str, only_upper: bool) -> String {
    let mut result = String::with_capacity(text.len());
    for ch in text.chars() {
        if matches!(ch, '\u{7f}'..='\u{9f}')
            || (!only_upper && matches!(ch, '\u{0}'..='\u{8}' | '\u{b}'..='\u{1f}'))
        {
            write!(result, "\\u{:04x}", u32::from(ch)).expect("write to string");
        } else {
            result.push(ch);
        }
    }
    result
}

pub fn printable(text: &str) -> String {
    escape(text, false)
}

pub fn json(value: &impl serde::Serialize) {
    let json = serde_json::to_string_pretty(value).expect("serialize CLI output");
    println!("{}", escape(&json, true));
}

fn text<'a>(value: &'a Value, field: &str) -> &'a str {
    value[field].as_str().unwrap_or_default()
}

fn array<'a>(value: &'a Value, field: &str) -> &'a [Value] {
    value[field]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
}

fn age(date: &Value) -> String {
    let seconds = timestamp(date).map_or(0, |date| {
        (((OffsetDateTime::now_utc() - date).whole_milliseconds() + 500) / 1000).max(0)
    });
    match seconds {
        0..=59 => format!("{seconds}s ago"),
        60..=3599 => format!("{}m ago", seconds / 60),
        3600..=86399 => format!("{}h ago", seconds / 3600),
        _ => format!("{}d ago", seconds / 86400),
    }
}

pub fn brief(value: &Value, as_json: bool) {
    if as_json {
        json(value);
        return;
    }
    let id = text(value, "id");
    let brief = if value["status"] == "cancelled" {
        value["cancelReason"].as_str().map_or_else(
            || format!("Brief {id} was cancelled."),
            |reason| format!("Brief {id} was cancelled: {reason}"),
        )
    } else if value["response"].is_object() {
        answer(value, id)
    } else {
        let mut lines = vec![
            format!(
                "Brief {id} is waiting for an answer (posted {}).",
                age(&value["createdAt"])
            ),
            String::new(),
            text(value, "title").to_owned(),
            String::new(),
        ];
        lines.extend(
            array(value, "points")
                .iter()
                .enumerate()
                .map(|(i, point)| format!("{}. {}", i + 1, text(point, "title"))),
        );
        lines.join("\n")
    };
    println!("{}", printable(&brief));
}

fn answer(value: &Value, id: &str) -> String {
    let response = &value["response"];
    let mut lines = vec![format!("Brief {id} answered."), String::new()];
    for (i, point) in array(value, "points").iter().enumerate() {
        lines.push(format!("{}. {}", i + 1, text(point, "title")));
        let Some(answer) = array(response, "points")
            .iter()
            .find(|answer| answer["id"] == point["id"])
        else {
            continue;
        };
        let note = text(answer, "note");
        if note.is_empty() && answer["option"].is_null() && array(answer, "options").is_empty() {
            lines.push("   Decision: left to your overall note".into());
            continue;
        }
        let options = array(point, "options");
        if !options.is_empty() {
            let chosen = options.iter().filter(|option| {
                let id = &option["id"];
                answer["option"] == *id || array(answer, "options").contains(id)
            });
            let labels = chosen
                .map(|option| {
                    let recommendation = if option["recommended"] == true {
                        " (your recommendation)"
                    } else {
                        ""
                    };
                    format!(
                        "[{}] {}{recommendation}",
                        text(option, "id"),
                        text(option, "label")
                    )
                })
                .collect::<Vec<_>>();
            if labels.is_empty() {
                lines.push("   Decision: none of your options".into());
            } else if point["select"] == "many" {
                lines.push("   Decision:".into());
                lines.extend(labels.iter().map(|label| format!("   - {label}")));
            } else {
                lines.push(format!("   Decision: {}", labels[0]));
            }
        }
        if !note.is_empty() {
            lines.push(format!("   Note: {}", note.replace('\n', "\n         ")));
        }
    }
    if let Some(note) = response["note"].as_str().filter(|note| !note.is_empty()) {
        lines.push(String::new());
        lines.push(format!("Overall note: {note}"));
    }
    lines.push(String::new());
    lines.push(value["outcome"].as_str().map_or_else(
        || format!("To tell them what you did (optional): brief done {id} \"<what you did>\""),
        |outcome| format!("Outcome you reported: {outcome}"),
    ));
    lines.join("\n")
}

/// Each brief, and whether this CLI can read its decisions.
pub fn list(briefs: &[(Value, bool)], as_json: bool) {
    if as_json {
        json(&briefs.iter().map(|(brief, _)| brief).collect::<Vec<_>>());
        return;
    }
    if briefs.is_empty() {
        println!("No briefs yet.");
        return;
    }
    let rows = briefs
        .iter()
        .map(|(brief, readable)| {
            let mut title = text(brief, "title").to_owned();
            if !readable {
                title.push_str(" (this CLI is too old to read the rest)");
            }
            [
                text(brief, "id").to_owned(),
                text(brief, "status").to_owned(),
                age(&brief["createdAt"]),
                printable(text(brief, "repo")),
                printable(&title),
            ]
        })
        .collect::<Vec<_>>();
    let widths: [usize; 4] = std::array::from_fn(|col| {
        rows.iter()
            .map(|row| row[col].encode_utf16().count())
            .max()
            .unwrap_or_default()
    });
    for row in rows {
        for (cell, width) in row.iter().zip(widths) {
            let padding = width - cell.encode_utf16().count() + 2;
            print!("{cell}{:padding$}", "");
        }
        println!("{}", row[4]);
    }
}
