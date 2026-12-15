use crate::crypto::MAX_IMAGE_BYTES;
use crate::error::{Error, Result};
use crate::strict_json::{self, MAX_NUMBER};
use serde_json::{Map, Value, json};
use std::collections::HashSet;

const CURRENT_SPEC: u64 = 1;

/// An entry of the protocol's changelog (spec/changelog.md).
#[derive(Clone, Copy)]
struct Entry<'a> {
    date: &'a str,
    decision_rules: bool,
}

/// The changelog's entries this CLI implements, oldest first. Dates are constants, never a clock's.
const ENTRIES: &[Entry<'static>] = &[Entry {
    date: "2026-12-15",
    decision_rules: true,
}];

/// What `Briefing-Protocol-Version` says of this CLI on every request: the newest entry it implements.
pub const NEWEST_ENTRY: &str = ENTRIES[ENTRIES.len() - 1].date;

const MAX_POINTS: usize = 10;
const MAX_OPTIONS: usize = 10;
const MAX_IMAGES: usize = 10;
pub const MAX_IMAGE_PIXELS: u64 = 50_000_000;
const IMAGE_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const TAG_COLORS: [&str; 6] = ["gray", "red", "orange", "yellow", "green", "blue"];
const SELECTS: [&str; 2] = ["one", "many"];

type Object = Map<String, Value>;

enum TextProblem {
    TooShort,
    TooLong,
    Untrimmed,
    LineBreak,
}

#[derive(Clone, Copy)]
struct TextRule {
    min: usize,
    max: usize,
    trimmed: bool,
    one_line: bool,
}

impl TextRule {
    const fn new(min: usize, max: usize) -> Self {
        Self {
            min,
            max,
            trimmed: false,
            one_line: false,
        }
    }

    const fn trimmed(self) -> Self {
        Self {
            trimmed: true,
            ..self
        }
    }

    const fn one_line(self) -> Self {
        Self {
            one_line: true,
            ..self
        }
    }

    fn problem(self, value: &str) -> Option<TextProblem> {
        let length = value.chars().count();
        if length < self.min {
            Some(TextProblem::TooShort)
        } else if length > self.max {
            Some(TextProblem::TooLong)
        } else if self.trimmed && trim(value) != value {
            Some(TextProblem::Untrimmed)
        } else if self.one_line && value.contains(is_line_break) {
            Some(TextProblem::LineBreak)
        } else {
            None
        }
    }
}

const TITLE: TextRule = TextRule::new(1, 120).trimmed();
const BODY: TextRule = TextRule::new(0, 2000);
const ORIGIN: TextRule = TextRule::new(1, 80).trimmed();
const POINT_TITLE: TextRule = TextRule::new(1, 160).trimmed().one_line();
const TAG: TextRule = TextRule::new(1, 40).trimmed();
const POINT_BODY: TextRule = TextRule::new(0, 6000);
const CAPTION: TextRule = TextRule::new(0, 80);
const LABEL: TextRule = TextRule::new(1, 80).trimmed().one_line();
const DESCRIPTION: TextRule = TextRule::new(0, 300);
const DETAILS: TextRule = TextRule::new(0, 4000);
const NOTE: TextRule = TextRule::new(0, 2000);
const OUTCOME: TextRule = TextRule::new(1, 2000).trimmed();
const REASON: TextRule = TextRule::new(1, 300).trimmed();

pub fn trim(text: &str) -> &str {
    text.trim_matches(|c| matches!(c, '\u{0009}'..='\u{000d}' | ' ' | '\u{0085}' | '\u{00a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'))
}

fn is_line_break(c: char) -> bool {
    matches!(c, '\n'..='\r' | '\u{0085}' | '\u{2028}' | '\u{2029}')
}

pub fn is_upload_id(id: &str) -> bool {
    id.strip_prefix("up_").is_some_and(|suffix| {
        suffix.len() == 12
            && suffix
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
    })
}

pub fn is_sha256(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub(crate) fn pixels_within(width: u64, height: u64) -> bool {
    width > 0
        && height > 0
        && width
            .checked_mul(height)
            .is_some_and(|area| area <= MAX_IMAGE_PIXELS)
}

fn reading<T>(bytes: &[u8], message: &str, read: impl FnOnce(&Object) -> Option<T>) -> Result<T> {
    strict_json::parse(bytes)
        .and_then(|value| read(value.as_object()?))
        .ok_or_else(|| Error::new(message))
}

fn checked_text(value: &Value, rule: TextRule) -> Option<&str> {
    let value = value.as_str()?;
    rule.problem(value).is_none().then_some(value)
}

fn text<'a>(object: &'a Object, key: &str, rule: TextRule) -> Option<&'a str> {
    checked_text(object.get(key)?, rule)
}

fn nullable_text<'a>(object: &'a Object, key: &str, rule: TextRule) -> Option<Option<&'a str>> {
    match object.get(key)? {
        Value::Null => Some(None),
        value => Some(Some(checked_text(value, rule)?)),
    }
}

fn array<'a>(object: &'a Object, key: &str, min: usize, max: usize) -> Option<&'a [Value]> {
    let items = object.get(key)?.as_array()?;
    (min..=max).contains(&items.len()).then_some(items)
}

fn number(object: &Object, key: &str, min: u64, max: u64) -> Option<u64> {
    let n = object.get(key)?.as_u64()?;
    (min..=max).contains(&n).then_some(n)
}

/// Exactly `YYYY-MM-DD` in ASCII digits, naming a real Gregorian day (spec/README.md, Dates).
fn is_date(text: &str) -> bool {
    let bytes = text.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    let digits = |part: &[u8]| {
        part.iter().try_fold(0_u32, |n, &digit| {
            digit
                .is_ascii_digit()
                .then(|| n * 10 + u32::from(digit - b'0'))
        })
    };
    let (Some(year), Some(month), Some(day)) = (
        digits(&bytes[..4]),
        digits(&bytes[5..7]),
        digits(&bytes[8..]),
    ) else {
        return false;
    };
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let last = match month {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => return false,
    };
    (1..=last).contains(&day)
}

/// The entry a content's `protocol` says its decisions are read under, or `None` when its date is
/// unsupported (spec/protocol.md, The brief's date): missing is the first entry, as is a date before
/// it, and a later date than the newest entry or anything that is not a date is unsupported.
fn rules<'a>(protocol: Option<&Value>, entries: &[Entry<'a>]) -> Option<&'a str> {
    let first = entries[0].date;
    let Some(protocol) = protocol else {
        return Some(first);
    };
    let date = protocol.as_str().filter(|date| is_date(date))?;
    if date > entries[entries.len() - 1].date {
        return None;
    }
    Some(
        entries
            .iter()
            .rev()
            .find(|entry| entry.date <= date)
            .map_or(first, |entry| entry.date),
    )
}

/// The `protocol` a writer puts in a content: the newest entry it implements that changed the
/// decision rules, by which it reads the brief's answer.
fn written<'a>(entries: &[Entry<'a>]) -> &'a str {
    entries
        .iter()
        .rev()
        .find(|entry| entry.decision_rules)
        .expect("the first entry changed the decision rules")
        .date
}

/// An opened content.
pub struct Content {
    /// The content's fields of the brief object (spec/format.md, The brief); of a brief this CLI
    /// can't read, only those every spec version keeps, with `body` `""`, `branch` `null` and no
    /// points.
    pub fields: Value,
    /// The changelog entry whose decision rules the brief is read under, or `None` when this CLI
    /// can't read its decisions: its spec version is newer, or its date is unsupported.
    pub rules: Option<&'static str>,
}

pub fn read_content(bytes: &[u8]) -> Result<Content> {
    reading(
        bytes,
        "That brief record does not hold a brief.",
        |object| {
            let spec = number(object, "spec", 1, MAX_NUMBER)?;
            let title = text(object, "title", TITLE)?;
            let repo = nullable_text(object, "repo", ORIGIN)?;
            let agent = nullable_text(object, "agent", ORIGIN)?;
            let unreadable = || Content {
                fields: json!({"spec":spec,"title":title,"body":"","repo":repo,"branch":null,"agent":agent,"points":[]}),
                rules: None,
            };
            if spec > CURRENT_SPEC {
                object.get("points")?.as_array()?;
                return Some(unreadable());
            }
            let body = text(object, "body", BODY)?;
            let branch = nullable_text(object, "branch", ORIGIN)?;
            let mut uploads = HashSet::new();
            let points: Vec<_> = array(object, "points", 1, MAX_POINTS)?
                .iter()
                .enumerate()
                .map(|(index, point)| read_point(point.as_object()?, index, &mut uploads))
                .collect::<Option<_>>()?;
            // Only once the content has passed its spec version's rules: a date that is not one
            // never makes the record fail to open.
            let Some(rules) = rules(object.get("protocol"), ENTRIES) else {
                return Some(unreadable());
            };
            Some(Content {
                fields: json!({"spec":spec,"title":title,"body":body,"repo":repo,"branch":branch,"agent":agent,"points":points}),
                rules: Some(rules),
            })
        },
    )
}

fn read_point<'a>(
    point: &'a Object,
    index: usize,
    uploads: &mut HashSet<&'a str>,
) -> Option<Value> {
    let id = numbered_id('p', index);
    if point.get("id")?.as_str()? != id {
        return None;
    }
    let title = text(point, "title", POINT_TITLE)?;
    let tag = nullable_text(point, "tag", TAG)?;
    let tag_color = point.get("tagColor")?;
    if !tag_color.is_null() && !tag_color.is_string() {
        return None;
    }
    let body = text(point, "body", POINT_BODY)?;
    let select = point.get("select")?.as_str()?;
    if !SELECTS.contains(&select) {
        return None;
    }
    let images = array(point, "images", 0, MAX_IMAGES)?
        .iter()
        .map(|image| read_image(image.as_object()?, uploads))
        .collect::<Option<Vec<_>>>()?;
    let options = array(point, "options", 0, MAX_OPTIONS)?
        .iter()
        .enumerate()
        .map(|(index, option)| read_option(option.as_object()?, index))
        .collect::<Option<Vec<_>>>()?;
    if point_problem(select, &options, false).is_some() {
        return None;
    }
    Some(
        json!({"id":id,"title":title,"tag":tag,"tagColor":tag_color,"body":body,"images":images,"select":select,"options":options}),
    )
}

fn numbered_id(prefix: char, index: usize) -> String {
    format!("{prefix}{}", index + 1)
}

fn read_option(option: &Object, index: usize) -> Option<Value> {
    let id = numbered_id('o', index);
    if option.get("id")?.as_str()? != id {
        return None;
    }
    let label = text(option, "label", LABEL)?;
    let description = text(option, "description", DESCRIPTION)?;
    let recommended = option.get("recommended")?.as_bool()?;
    let requires_note = option.get("requiresNote")?.as_bool()?;
    let details = text(option, "details", DETAILS)?;
    Some(
        json!({"id":id,"label":label,"description":description,"recommended":recommended,"requiresNote":requires_note,"details":details}),
    )
}

fn read_image<'a>(image: &'a Object, uploads: &mut HashSet<&'a str>) -> Option<Value> {
    let id = image.get("id")?.as_str()?;
    let sha256 = image.get("sha256")?.as_str()?;
    let image_type = image.get("type")?.as_str()?;
    let width = number(image, "width", 1, MAX_IMAGE_PIXELS)?;
    let height = number(image, "height", 1, MAX_IMAGE_PIXELS)?;
    if !is_upload_id(id)
        || !uploads.insert(id)
        || !is_sha256(sha256)
        || !IMAGE_TYPES.contains(&image_type)
        || !pixels_within(width, height)
    {
        return None;
    }
    let bytes = number(image, "bytes", 1, MAX_IMAGE_BYTES as u64)?;
    let caption = text(image, "caption", CAPTION)?;
    Some(
        json!({"id":id,"sha256":sha256,"type":image_type,"width":width,"height":height,"bytes":bytes,"caption":caption}),
    )
}

pub fn read_response(bytes: &[u8], content: &Content) -> Result<Value> {
    reading(
        bytes,
        "That answer record does not answer this brief's points.",
        |object| {
            // No rule this CLI knows says what an answer to such a brief means.
            content.rules?;
            let content_points = content.fields.get("points")?.as_array()?;
            let note = text(object, "note", NOTE)?;
            let points = array(object, "points", content_points.len(), content_points.len())?
                .iter()
                .zip(content_points)
                .map(|(answer, point)| read_answer(answer.as_object()?, point.as_object()?, note))
                .collect::<Option<Vec<_>>>()?;
            Some(json!({"note":note,"points":points}))
        },
    )
}

fn read_answer(answer: &Object, point: &Object, overall_note: &str) -> Option<Value> {
    let id = point.get("id")?.as_str()?;
    if answer.get("id")?.as_str()? != id {
        return None;
    }
    let note = text(answer, "note", NOTE)?;
    let options = point.get("options")?.as_array()?;
    let many = point.get("select")?.as_str()? == "many";
    let (key, chosen) = if many {
        if answer.contains_key("option") {
            return None;
        }
        let choices = array(answer, "options", 0, options.len())?;
        ("options", choices)
    } else {
        if answer.contains_key("options") {
            return None;
        }
        let choice = answer.get("option")?;
        (
            "option",
            if choice.is_null() {
                &[][..]
            } else {
                std::slice::from_ref(choice)
            },
        )
    };
    let mut remaining = options.iter();
    for choice in chosen {
        let choice = choice.as_str()?;
        // Searching only the remaining options also requires ascending, non-repeated ids.
        let item = remaining.find(|item| item.get("id").and_then(Value::as_str) == Some(choice))?;
        if note.is_empty() && item.get("requiresNote")?.as_bool()? {
            return None;
        }
    }
    if chosen.is_empty() && note.is_empty() && overall_note.is_empty() {
        return None;
    }
    Some(json!({"id":id,(key):answer.get(key)?,"note":note}))
}

pub fn read_outcome(bytes: &[u8]) -> Result<String> {
    reading(
        bytes,
        "That outcome record does not hold an outcome.",
        |object| text(object, "text", OUTCOME).map(str::to_owned),
    )
}

pub fn read_cancellation(bytes: &[u8]) -> Result<Option<String>> {
    reading(
        bytes,
        "That cancellation record does not hold a cancellation.",
        |object| nullable_text(object, "reason", REASON).map(|value| value.map(str::to_owned)),
    )
}

#[derive(Clone, Copy)]
enum PointProblem {
    MultipleRecommended,
    NoOptions,
    RepeatedLabel(usize),
}

fn point_problem(select: &str, options: &[Value], ignore_case: bool) -> Option<PointProblem> {
    if select == "one" && options.iter().filter(|o| o["recommended"] == true).count() > 1 {
        return Some(PointProblem::MultipleRecommended);
    }
    if select == "many" && options.is_empty() {
        return Some(PointProblem::NoOptions);
    }
    let mut labels = HashSet::new();
    for (index, option) in options.iter().enumerate() {
        let label = option["label"].as_str().expect("validated option label");
        let form = if ignore_case {
            label.to_lowercase()
        } else {
            label.to_owned()
        };
        if !labels.insert(form) {
            return Some(PointProblem::RepeatedLabel(index));
        }
    }
    None
}

/// Turns a draft into content. Each image still carries a path until its upload completes.
pub fn check_brief(input: &Value) -> Result<Value> {
    let input = Input::object(input, "")?;
    let title = input.required_text("title", TITLE)?;
    let body = input.optional_text("body", BODY)?.unwrap_or_default();
    let repo = input.optional_text("repo", ORIGIN)?;
    let branch = input.optional_text("branch", ORIGIN)?;
    let agent = input.optional_text("agent", ORIGIN)?;
    let points = input
        .list("points", 1, MAX_POINTS)?
        .iter()
        .enumerate()
        .map(|(i, point)| draft_point(point, i))
        .collect::<Result<Vec<_>>>()?;
    input.known(&["title", "body", "repo", "branch", "agent", "points"])?;
    Ok(
        json!({"spec":CURRENT_SPEC,"protocol":written(ENTRIES),"title":title,"body":body,"repo":repo,"branch":branch,"agent":agent,"points":points}),
    )
}

fn draft_point(value: &Value, index: usize) -> Result<Value> {
    let input = Input::object(value, &format!("points[{index}]"))?;
    let id = numbered_id('p', index);
    let title = input.required_text("title", POINT_TITLE)?;
    let tag = input.optional_text("tag", TAG)?;
    let tag_color = input.choice("tagColor", &TAG_COLORS)?;
    let body = input.optional_text("body", POINT_BODY)?.unwrap_or_default();
    let images = input
        .list("images", 0, MAX_IMAGES)?
        .iter()
        .enumerate()
        .map(|(i, image)| draft_image(image, &format!("{}.images[{i}]", input.path)))
        .collect::<Result<Vec<_>>>()?;
    let select = input.choice("select", &SELECTS)?.unwrap_or("one");
    let options = input
        .list("options", 0, MAX_OPTIONS)?
        .iter()
        .enumerate()
        .map(|(i, option)| draft_option(option, &format!("{}.options[{i}]", input.path), i))
        .collect::<Result<Vec<_>>>()?;
    input.known(&[
        "title", "tag", "tagColor", "body", "images", "select", "options",
    ])?;
    let problem = match point_problem(select, &options, true) {
        Some(PointProblem::MultipleRecommended) => Some((
            input.field("options"),
            "at most one option can be recommended, unless `select` is \"many\".",
        )),
        Some(PointProblem::NoOptions) => Some((
            input.field("select"),
            "is \"many\", so the point needs options.",
        )),
        Some(PointProblem::RepeatedLabel(i)) => Some((
            input.field(&format!("options[{i}].label")),
            "repeats an earlier option's label.",
        )),
        None => None,
    };
    if let Some((field, reason)) = problem {
        return Err(Error::new(format!("{field}: {reason}")));
    }
    Ok(
        json!({"id":id,"title":title,"tag":tag,"tagColor":tag_color,"body":body,"images":images,"select":select,"options":options}),
    )
}

fn draft_option(value: &Value, path: &str, index: usize) -> Result<Value> {
    let input = Input::object(value, path)?;
    let id = numbered_id('o', index);
    let label = input.required_text("label", LABEL)?;
    let description = input
        .optional_text("description", DESCRIPTION)?
        .unwrap_or_default();
    let recommended = input.boolean("recommended")?;
    let requires_note = input.boolean("requiresNote")?;
    let details = input.optional_text("details", DETAILS)?.unwrap_or_default();
    input.known(&[
        "label",
        "description",
        "recommended",
        "requiresNote",
        "details",
    ])?;
    Ok(
        json!({"id":id,"label":label,"description":description,"recommended":recommended,"requiresNote":requires_note,"details":details}),
    )
}

fn draft_image(value: &Value, path: &str) -> Result<Value> {
    let input = Input::object(value, path)?;
    let path = input.required_text("path", TextRule::new(0, usize::MAX))?;
    let caption = input.optional_text("caption", CAPTION)?.unwrap_or_default();
    input.known(&["path", "caption"])?;
    Ok(json!({"path":path,"caption":caption}))
}

pub fn check_outcome_text(value: &str) -> Result<String> {
    writer_text(value, "The outcome text", OUTCOME).map(str::to_owned)
}

pub fn check_cancel_reason(value: Option<&str>) -> Result<Option<String>> {
    value
        .map(trim)
        .filter(|text| !text.is_empty())
        .map(|text| writer_text(text, "The cancel reason", REASON).map(str::to_owned))
        .transpose()
}

fn draft_rule(message: String) -> Error {
    Error::new(message.clone()).with_log(message)
}

fn writer_text<'a>(value: &'a str, field: &str, rule: TextRule) -> Result<&'a str> {
    let value = if rule.trimmed { trim(value) } else { value };
    let message = match rule.problem(value) {
        Some(TextProblem::TooShort) => format!("{field} must not be empty."),
        Some(TextProblem::TooLong) => format!("{field} must be at most {} characters.", rule.max),
        Some(TextProblem::LineBreak) => format!("{field}: must be on one line."),
        Some(TextProblem::Untrimmed) => format!("{field} must be trimmed."),
        None => return Ok(value),
    };
    Err(Error::new(message))
}

struct Input<'a> {
    object: &'a Object,
    path: String,
}

impl<'a> Input<'a> {
    fn object(value: &'a Value, path: &str) -> Result<Self> {
        let object = value.as_object().ok_or_else(|| {
            if path.is_empty() {
                Error::new("The brief must be a JSON object.")
            } else {
                Error::new(format!("`{path}` must be an object."))
            }
        })?;
        Ok(Self {
            object,
            path: path.to_owned(),
        })
    }

    fn field_path(&self, key: &str) -> String {
        if self.path.is_empty() {
            key.to_owned()
        } else {
            format!("{}.{key}", self.path)
        }
    }

    fn field(&self, key: &str) -> String {
        format!("`{}`", self.field_path(key))
    }

    fn known(&self, keys: &[&str]) -> Result<()> {
        let unknown = self
            .object
            .keys()
            .filter(|key| !keys.contains(&key.as_str()))
            .map(|key| self.field(key))
            .collect::<Vec<_>>();
        if unknown.is_empty() {
            return Ok(());
        }
        let name = if unknown.len() == 1 {
            "field"
        } else {
            "fields"
        };
        // The agent's own keys stay out of the log: only where they are, a path the spec names.
        let logged = if self.path.is_empty() {
            "The brief has an unknown field.".to_owned()
        } else {
            format!("The brief has an unknown field in `{}`.", self.path)
        };
        Err(Error::new(format!("Unknown {name} {}.", unknown.join(", "))).with_log(logged))
    }

    fn required_text(&self, key: &str, rule: TextRule) -> Result<&'a str> {
        let field = self.field(key);
        let value = self
            .object
            .get(key)
            .ok_or_else(|| Error::new(format!("{field} is required.")))?;
        let value = value
            .as_str()
            .ok_or_else(|| Error::new(format!("{field} must be a string.")))?;
        writer_text(value, &field, rule)
    }

    fn optional_text(&self, key: &str, rule: TextRule) -> Result<Option<&'a str>> {
        match self.object.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(value)) if rule.trimmed && trim(value).is_empty() => Ok(None),
            _ => self.required_text(key, rule).map(Some),
        }
    }

    fn choice(&self, key: &str, choices: &[&str]) -> Result<Option<&'a str>> {
        match self.object.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(value)) if choices.contains(&value.as_str()) => Ok(Some(value)),
            _ => Err(Error::new(format!(
                "{}: must be one of {}",
                self.field(key),
                choices.join(", ")
            ))),
        }
    }

    fn boolean(&self, key: &str) -> Result<bool> {
        match self.object.get(key) {
            None | Some(Value::Null) => Ok(false),
            Some(Value::Bool(value)) => Ok(*value),
            _ => Err(Error::new(format!(
                "{} must be a boolean.",
                self.field(key)
            ))),
        }
    }

    fn list(&self, key: &str, min: usize, max: usize) -> Result<&'a [Value]> {
        let field = self.field(key);
        let items = match self.object.get(key) {
            None if min > 0 => return Err(draft_rule(format!("{field} is required."))),
            None | Some(Value::Null) if min == 0 => return Ok(&[]),
            Some(Value::Array(items)) => items,
            _ => return Err(draft_rule(format!("{field} must be an array."))),
        };
        if items.len() < min {
            return Err(draft_rule(format!(
                "{field} must have at least {min} item."
            )));
        }
        if items.len() > max {
            return Err(draft_rule(format!(
                "{field} must have at most {max} items."
            )));
        }
        Ok(items)
    }
}

mod image;
pub use image::{ImageSource, check_images};

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine, engine::general_purpose::STANDARD};
    use std::collections::HashMap;

    #[test]
    fn published_plaintext_verdicts() {
        let fixtures: Value =
            serde_json::from_str(include_str!("../vectors/validation/cases.json")).unwrap();
        let cases = fixtures["cases"].as_array().unwrap();
        let decode = |case: &Value| {
            STANDARD
                .decode(case["plaintext"].as_str().unwrap())
                .unwrap()
        };
        let mut briefs = HashMap::new();
        for case in cases
            .iter()
            .filter(|case| case["type"] == "content" && case["valid"] == true)
        {
            let content =
                read_content(&decode(case)).unwrap_or_else(|e| panic!("{}: {e}", case["name"]));
            briefs.insert(case["name"].as_str().unwrap(), content);
        }
        for case in cases {
            let bytes = decode(case);
            let valid = match case["type"].as_str().unwrap() {
                "content" => read_content(&bytes).is_ok(),
                "response" => {
                    read_response(&bytes, &briefs[case["brief"].as_str().unwrap()]).is_ok()
                }
                "outcome" => read_outcome(&bytes).is_ok(),
                "cancellation" => read_cancellation(&bytes).is_ok(),
                other => panic!("unknown published case type: {other}"),
            };
            assert_eq!(
                valid,
                case["valid"].as_bool().unwrap(),
                "{}: {}",
                case["name"],
                case["rule"]
            );
        }
    }

    #[test]
    fn published_date_verdicts() {
        let fixtures: Value =
            serde_json::from_str(include_str!("../vectors/validation/dates.json")).unwrap();
        let dates = |list: &Value| -> Vec<String> {
            list.as_array()
                .unwrap()
                .iter()
                .map(|date| date.as_str().unwrap().to_owned())
                .collect()
        };
        let implemented = ENTRIES.iter().map(|entry| entry.date.to_owned());
        assert_eq!(dates(&fixtures["entries"]), implemented.collect::<Vec<_>>());
        let decode = |case: &Value| {
            STANDARD
                .decode(case["plaintext"].as_str().unwrap())
                .unwrap()
        };

        let mut briefs = HashMap::new();
        for case in fixtures["content"].as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let read = read_content(&decode(case));
            assert_eq!(
                read.is_ok(),
                case["valid"] == true,
                "{name}: {}",
                case["rule"]
            );
            let Ok(content) = read else { continue };
            let decision = case["decision"].as_str().unwrap();
            match decision {
                "newer-spec" | "unsupported" => {
                    assert_eq!(content.rules, None, "{name}");
                    assert_eq!(content.fields["spec"] == 1, decision == "unsupported");
                    assert_eq!(
                        [
                            &content.fields["body"],
                            &content.fields["branch"],
                            &content.fields["points"]
                        ],
                        [&json!(""), &Value::Null, &json!([])],
                        "{name}"
                    );
                }
                entry => assert_eq!(content.rules, Some(entry), "{name}"),
            }
            briefs.insert(name, content);
        }
        for case in fixtures["responses"].as_array().unwrap() {
            let brief = &briefs[case["brief"].as_str().unwrap()];
            assert_eq!(
                read_response(&decode(case), brief).is_ok(),
                case["valid"] == true,
                "{}: {}",
                case["name"],
                case["rule"]
            );
        }
        // Not even a response that would fit the points left of such a brief: none.
        for brief in briefs.values().filter(|brief| brief.rules.is_none()) {
            assert!(read_response(br#"{"note":"Ship it.","points":[]}"#, brief).is_err());
        }

        let changelog: Vec<Entry<'_>> = fixtures["changelog"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| Entry {
                date: entry["date"].as_str().unwrap(),
                decision_rules: entry["decisionRules"] == true,
            })
            .collect();
        for case in fixtures["resolve"].as_array().unwrap() {
            let protocol = case["protocol"]
                .as_str()
                .map(|text| serde_json::from_str::<Value>(text).unwrap());
            let decision = rules(protocol.as_ref(), &changelog).unwrap_or("unsupported");
            assert_eq!(decision, case["decision"], "{}", case["rule"]);
        }
        for case in fixtures["writes"].as_array().unwrap() {
            let implements = case["implements"].as_str().unwrap();
            let known: Vec<_> = changelog
                .iter()
                .copied()
                .filter(|entry| entry.date <= implements)
                .collect();
            assert_eq!(written(&known), case["protocol"], "{implements}");
        }

        // Where the CLI writes `protocol` is where the vectors put it, right after `spec`.
        let draft = check_brief(&json!({"title":"Ship?","points":[{"title":"Ship?"}]})).unwrap();
        assert_eq!(draft["protocol"], written(ENTRIES));
        let dated = fixtures["content"]
            .as_array()
            .unwrap()
            .iter()
            .find(|case| case["name"] == "date-first-entry")
            .unwrap();
        let dated: Value = serde_json::from_slice(&decode(dated)).unwrap();
        let keys = |value: &Value| {
            value
                .as_object()
                .unwrap()
                .keys()
                .cloned()
                .collect::<Vec<_>>()
        };
        assert_eq!(keys(&draft), keys(&dated));
    }

    #[test]
    fn an_object_is_never_read_as_a_number() {
        // serde_json's feature that keeps each number as its text reads this object as a number
        // wherever it is, so the CLI must not turn it on: the spec refuses an object for a number.
        let fixtures: Value =
            serde_json::from_str(include_str!("../vectors/validation/cases.json")).unwrap();
        let case = fixtures["cases"]
            .as_array()
            .unwrap()
            .iter()
            .find(|case| case["name"] == "content-valid")
            .unwrap();
        let valid: Value = serde_json::from_slice(
            &STANDARD
                .decode(case["plaintext"].as_str().unwrap())
                .unwrap(),
        )
        .unwrap();
        let read = |change: &dyn Fn(&mut Value)| {
            let mut content = valid.clone();
            change(&mut content);
            read_content(&serde_json::to_vec(&content).unwrap())
        };
        let number = |n: Value| json!({ "$serde_json::private::Number": n });
        assert!(read(&|content| content["spec"] = number(json!("1"))).is_err());
        let with_image = valid["points"]
            .as_array()
            .unwrap()
            .iter()
            .position(|point| point["images"].get(0).is_some())
            .unwrap();
        let width = |content: &mut Value| {
            content["points"][with_image]["images"][0]["width"] = number(json!("1"));
        };
        assert!(read(&width).is_err());
        // An unknown field is ignored whatever it holds (format.md).
        for n in [json!("1"), json!(5)] {
            assert!(read(&|content| content["later"] = number(n.clone())).is_ok());
        }
    }

    #[test]
    fn draft_defaults_share_the_reader_rules() {
        let content = check_brief(&json!({
            "title": "\u{feff}Should it ship?\u{0085}",
            "repo": "\u{0085}",
            "points": [{"title":"Ship it?", "options": [{"label":" Yes\t"}]}]
        }))
        .unwrap();
        assert_eq!(content["title"], "Should it ship?");
        assert_eq!(content["repo"], Value::Null);
        assert_eq!(content["points"][0]["options"][0]["label"], "Yes");
        let mut fields = content.clone();
        fields.as_object_mut().unwrap().shift_remove("protocol");
        assert_eq!(
            read_content(&serde_json::to_vec(&content).unwrap())
                .unwrap()
                .fields,
            fields
        );
        assert!(check_brief(&json!({"title":"Ship?","points":[{"title":"Ship?","options":[{"label":"Yes"},{"label":"yes"}]}]})).is_err());
    }
}
