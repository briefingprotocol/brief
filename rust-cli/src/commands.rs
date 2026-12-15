use crate::{
    api::{Body, Client, REQUEST_LIMIT},
    config, crypto,
    crypto::RecordType,
    error::{Error, Result},
    pair, plaintext, presentation,
    refusal::{self, About},
    workflow::{self, Signals},
};
use reqwest::Method;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, Instant},
};

use time::{OffsetDateTime, format_description::well_known::Rfc3339};

pub use crate::plaintext::ImageSource as Images;

const TIMES: &[&str] = &[
    "answeredAt",
    "pickedUpAt",
    "doneAt",
    "cancelledAt",
    "outcomeAt",
];
const STATUSES: &[&str] = &["waiting", "answered", "done", "cancelled"];

pub fn authed_client() -> Result<Client> {
    Client::configured(config::load()?)
}

pub fn check_id(id: &str) -> Result<()> {
    if !crypto::is_brief_id(id) {
        let message = "That is not a brief id. A brief id is br_ and 20 lowercase letters and digits, as brief post printed it.";
        return Err(Error::new(message).with_log(message));
    }
    Ok(())
}

struct OpenedBrief {
    record: Vec<u8>,
    content: plaintext::Content,
}

fn text<'a>(value: &'a Value, field: &str) -> &'a str {
    value[field].as_str().unwrap_or_default()
}

fn status(meta: &Value) -> &str {
    text(meta, "status")
}

fn newer(content: &Value) -> bool {
    content["spec"].as_u64().is_some_and(|spec| spec > 1)
}

pub fn timestamp(value: &Value) -> Option<OffsetDateTime> {
    let time = value.as_str()?;
    if time.len() != 20 || time.as_bytes().get(10) != Some(&b'T') || !time.ends_with('Z') {
        return None;
    }
    OffsetDateTime::parse(time, &Rfc3339)
        .ok()
        .filter(|datetime| datetime.nanosecond() == 0)
}

/// The id is checked for its shape only: a command prints and acts on the id it asked for, never
/// the reply's (`assemble`).
fn kept_meta(client: &Client, meta: &Value) -> Result<()> {
    if !meta["id"].as_str().is_some_and(crypto::is_brief_id)
        || !meta["status"].is_string()
        || !meta["spec"]
            .as_f64()
            .is_some_and(|spec| (1.0..(1_u64 << 53) as f64).contains(&spec) && spec.fract() == 0.0)
        || timestamp(&meta["createdAt"]).is_none()
        || !["keyId", "name", "nameTag"]
            .iter()
            .all(|field| meta["environment"][field].is_string())
    {
        return Err(client.malformed());
    }
    Ok(())
}

fn full_meta(client: &Client, meta: &mut Value, unfamiliar: bool) -> Result<()> {
    if !STATUSES.contains(&status(meta)) {
        if !unfamiliar {
            return Err(client.malformed());
        }
        meta["status"] = json!("unknown");
    }
    for field in TIMES {
        if meta.get(field).is_some_and(Value::is_null) || timestamp(&meta[field]).is_some() {
            continue;
        }
        if !unfamiliar {
            return Err(client.malformed());
        }
        meta[field] = Value::Null;
    }
    Ok(())
}

fn metadata(
    client: &Client,
    id: &str,
    limit: Duration,
    abort: impl FnMut() -> bool,
) -> Result<Value> {
    let reply =
        client.request_interruptible(Method::GET, &format!("/briefs/{id}"), None, limit, abort)?;
    let meta = client.checked_json(
        reply,
        &[],
        About {
            id: Some(id),
            ..About::default()
        },
    )?;
    kept_meta(client, &meta)?;
    Ok(meta)
}

fn open_brief_record(
    client: &Client,
    id: &str,
    named: bool,
    limit: Duration,
    abort: impl FnMut() -> bool,
) -> Result<OpenedBrief> {
    let record = client.record(id, RecordType::Brief, named, limit, abort)?;
    let named = named.then_some(id);
    let plaintext = crypto::open_own_brief(client.credential(), id, &record)
        .map_err(|error| refusal::record(named, "brief", &error, error.refusal))?;
    let content = plaintext::read_content(&plaintext)
        .map_err(|error| refusal::record(named, "brief", &error, "plaintext"))?;
    Ok(OpenedBrief { record, content })
}

fn readable(client: &Client, id: &str, meta: &mut Value, opened: &OpenedBrief) -> Result<()> {
    if opened.content.rules.is_none() || !STATUSES.contains(&status(meta)) {
        return Err(refusal::too_old(id));
    }
    full_meta(client, meta, false)
}

fn open_brief(client: &Client, id: &str) -> Result<(Value, OpenedBrief)> {
    let mut meta = metadata(client, id, REQUEST_LIMIT, || false)?;
    let opened = open_brief_record(client, id, true, REQUEST_LIMIT, || false)?;
    readable(client, id, &mut meta, &opened)?;
    Ok((meta, opened))
}

fn assemble(id: &str, meta: &Value, content: &Value, name: Option<&str>) -> Value {
    let mut brief = json!({
        "id": id,
        "status": meta["status"],
        "spec": content["spec"],
        "title": content["title"],
        "body": content["body"],
        "repo": content["repo"],
        "branch": content["branch"],
        "agent": content["agent"]
    });
    if let Some(name) = name {
        brief["environment"] = json!(name);
    }
    for field in [
        "createdAt",
        "answeredAt",
        "pickedUpAt",
        "doneAt",
        "cancelledAt",
    ] {
        brief[field] = meta[field].clone();
    }
    brief["points"] = content["points"].clone();
    brief
}

fn assemble_full(id: &str, meta: &Value, content: &Value, name: Option<&str>) -> Value {
    let mut brief = assemble(id, meta, content, name);
    let obj = brief.as_object_mut().expect("assembled brief");
    let points = obj
        .shift_remove("points")
        .expect("points in assembled brief");
    obj.insert("cancelReason".into(), Value::Null);
    obj.insert("points".into(), points);
    obj.insert("response".into(), Value::Null);
    obj.insert("outcome".into(), Value::Null);
    brief
}

fn answer(
    client: &Client,
    id: &str,
    keys: &crypto::BriefKeys<'_>,
    opened: &OpenedBrief,
    abort: impl FnMut() -> bool,
) -> Result<(Vec<u8>, Value)> {
    let answer = client.record(id, RecordType::Answer, true, REQUEST_LIMIT, abort)?;
    let bytes = crypto::open_answer(keys, &answer, &crypto::record_hash(&opened.record))
        .map_err(|error| refusal::record(Some(id), "answer", &error, error.refusal))?;
    let response = plaintext::read_response(&bytes, &opened.content)
        .map_err(|error| refusal::record(Some(id), "answer", &error, "plaintext"))?;
    Ok((answer, response))
}

fn assemble_opened(
    client: &Client,
    id: &str,
    mut meta: Value,
    opened: &OpenedBrief,
    metadata_deadline: Option<Instant>,
    abort: impl Fn() -> bool + Copy,
) -> Result<(Value, bool)> {
    let keys = crypto::brief_keys(client.credential(), id)?;
    let mut response = Value::Null;
    let mut outcome = Value::Null;
    let mut cancellation = Value::Null;
    let mut missing = false;
    match status(&meta) {
        "answered" | "done" => {
            let (record, read) = answer(client, id, &keys, opened, abort)?;
            response = read;
            if status(&meta) == "answered" {
                let limit = allowed(metadata_deadline);
                if limit.is_zero() {
                    missing = true;
                } else {
                    let again = metadata(client, id, limit, abort).and_then(|mut meta| {
                        full_meta(client, &mut meta, false)?;
                        Ok(meta)
                    });
                    match again {
                        Ok(again) if matches!(status(&again), "answered" | "done") => meta = again,
                        Ok(_) => (),
                        Err(_) => missing = true,
                    }
                }
            }
            if !meta["outcomeAt"].is_null() {
                match client.record(id, RecordType::Outcome, true, REQUEST_LIMIT, abort) {
                    Ok(bytes) => {
                        let bytes =
                            crypto::open_outcome(&keys, &bytes, &crypto::record_hash(&record))
                                .map_err(|error| {
                                    refusal::record(Some(id), "outcome", &error, error.refusal)
                                })?;
                        outcome = json!(plaintext::read_outcome(&bytes).map_err(|error| {
                            refusal::record(Some(id), "outcome", &error, "plaintext")
                        })?);
                    }
                    Err(error) if error.status.is_some() => {
                        missing = true;
                        eprintln!(
                            "The server says brief {id} has an outcome, but it could not be fetched: {} To see it, run: brief show {id}",
                            error.message
                        );
                    }
                    Err(error) => return Err(error),
                }
            }
        }
        "cancelled" => {
            let bytes = client.record(id, RecordType::Cancellation, true, REQUEST_LIMIT, abort)?;
            let bytes = crypto::open_cancellation(&keys, &bytes).map_err(|error| {
                refusal::record(Some(id), "cancellation", &error, error.refusal)
            })?;
            cancellation = json!(
                plaintext::read_cancellation(&bytes).map_err(|error| refusal::record(
                    Some(id),
                    "cancellation",
                    &error,
                    "plaintext"
                ))?
            );
        }
        _ => (),
    }
    let mut brief = assemble_full(id, &meta, &opened.content.fields, client.name.as_deref());
    brief["response"] = response;
    brief["outcome"] = outcome;
    brief["cancelReason"] = cancellation;
    Ok((brief, missing))
}

pub fn show(client: &Client, id: &str) -> Result<Value> {
    let (meta, opened) = open_brief(client, id)?;
    assemble_opened(client, id, meta, &opened, None, || false).map(|(brief, _)| brief)
}

/// Each brief, and whether this CLI can read its decisions.
pub fn list(client: &Client) -> Result<Vec<(Value, bool)>> {
    let reply = client.json(
        Method::GET,
        "/briefs?newest=20",
        None,
        REQUEST_LIMIT,
        &[],
        About::default(),
    )?;
    let mut rows = reply["briefs"]
        .as_array()
        .ok_or_else(|| client.malformed())?
        .iter()
        .take(20)
        .cloned()
        .collect::<Vec<_>>();
    for row in &rows {
        kept_meta(client, row)?;
    }
    let mut briefs = Vec::with_capacity(rows.len());
    for row in &mut rows {
        let id = text(row, "id").to_owned();
        let opened = open_brief_record(client, &id, false, REQUEST_LIMIT, || false)?;
        // A brief of an unsupported date still has its metadata checked as ever: only a newer
        // spec version may hold metadata this CLI does not know.
        let unfamiliar = newer(&opened.content.fields) || !STATUSES.contains(&status(row));
        full_meta(client, row, unfamiliar)?;
        briefs.push((
            assemble(&id, row, &opened.content.fields, client.name.as_deref()),
            opened.content.rules.is_some(),
        ));
    }
    Ok(briefs)
}

pub fn done(client: &Client, id: &str, text: &str) -> Result<()> {
    let (meta, opened) = open_brief(client, id)?;
    match status(&meta) {
        "waiting" => {
            return Err(Error::new(format!(
                "The server says brief {id} has not been answered yet. Wait for it first: brief wait {id}"
            )));
        }
        "cancelled" => {
            return Err(Error::new(format!(
                "The server says brief {id} was cancelled, so there is no answer to report on. Check it: brief show {id}"
            )));
        }
        _ => (),
    }
    let keys = crypto::brief_keys(client.credential(), id)?;
    let (answer, _) = answer(client, id, &keys, &opened, || false)?;
    let record = crypto::seal_outcome(
        &keys,
        &crypto::record_hash(&answer),
        &encode(&json!({"text": text}))?,
    )?;
    mutate(client, id, "outcome", record)?;
    workflow::log("done", &[("id", id)]);
    Ok(())
}

pub fn cancel(client: &Client, id: &str, reason: Option<&str>) -> Result<()> {
    let keys = crypto::brief_keys(client.credential(), id)?;
    let record = crypto::seal_cancellation(&keys, &encode(&json!({"reason": reason}))?)?;
    mutate(client, id, "cancellation", record)?;
    workflow::log("cancel", &[("id", id)]);
    Ok(())
}

fn mutate(client: &Client, id: &str, action: &str, record: Vec<u8>) -> Result<()> {
    let mut meta = client.json(
        Method::POST,
        &format!("/briefs/{id}/{action}"),
        Some(Body::Record(record)),
        REQUEST_LIMIT,
        &[],
        About {
            id: Some(id),
            ..About::default()
        },
    )?;
    kept_meta(client, &meta)?;
    full_meta(client, &mut meta, false)
}

fn encode(value: &Value) -> Result<Vec<u8>> {
    serde_json::to_vec(value).map_err(|_| Error::new("Could not write the record's plaintext."))
}

pub fn post(client: &Client, source: &str, agent: Option<String>) -> Result<Value> {
    let from_stdin = source == "-";
    let bytes = if from_stdin {
        let mut input = Vec::new();
        io::stdin().read_to_end(&mut input).map(|_| input)
    } else {
        fs::read(source)
    }
    .map_err(|_| {
        Error::new(format!("Can't read the brief file {source}."))
            .with_log("Can't read the brief file.")
    })?;
    let src_name = if from_stdin { "stdin" } else { source };
    let mut input: Value = serde_json::from_slice(&bytes).map_err(|error| {
        Error::new(format!(
            "The brief in {src_name} is not valid JSON: {error}"
        ))
        .with_log("The brief is not valid JSON.")
    })?;
    let draft = input.as_object_mut().ok_or_else(|| {
        Error::new(format!(
            "The brief in {src_name} must be a JSON object. See: brief post --help"
        ))
        .with_log("The brief is not a JSON object.")
    })?;
    if !draft.contains_key("repo") {
        let repo = git(&["remote", "get-url", "origin"])
            .or_else(|| git(&["rev-parse", "--show-toplevel"]));
        if let Some(repo) = repo {
            let leaf = repo
                .trim_end_matches('/')
                .rsplit('/')
                .next()
                .unwrap_or_default();
            let leaf = leaf.strip_suffix(".git").unwrap_or(leaf);
            draft.insert(
                "repo".into(),
                json!(leaf.chars().take(80).collect::<String>()),
            );
        }
    }
    if !draft.contains_key("branch")
        && let Some(branch) = git(&["symbolic-ref", "--short", "-q", "HEAD"])
    {
        draft.insert(
            "branch".into(),
            json!(branch.chars().take(80).collect::<String>()),
        );
    }
    let default_agent = || {
        env::var("BRIEFING_AGENT")
            .ok()
            .filter(|name| !name.is_empty())
            .or_else(|| {
                env::var_os("CLAUDECODE")
                    .is_some_and(|value| !value.is_empty())
                    .then(|| "Claude Code".into())
            })
    };
    if let Some(agent) =
        agent.or_else(|| (!draft.contains_key("agent")).then(default_agent).flatten())
    {
        draft.insert("agent".into(), json!(agent));
    }
    let directory = if from_stdin {
        PathBuf::from(".")
    } else {
        Path::new(source)
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .to_path_buf()
    };
    send_brief(client, input, Images::Directory(&directory))
}

fn git(args: &[&str]) -> Option<String> {
    let output = Command::new("git")
        .env_remove("BRIEFING_TOKEN")
        .args(args)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    (!text.is_empty()).then_some(text)
}

pub fn send_brief(client: &Client, input: Value, images: Images<'_>) -> Result<Value> {
    send(client, input, images, None, None, || false)
}

pub fn send_welcome_brief(
    client: &Client,
    input: Value,
    images: &HashMap<String, Vec<u8>>,
    deadline: Option<Instant>,
    fallback: Value,
    signals: &Signals,
) -> Result<Value> {
    send(
        client,
        input,
        Images::Memory(images),
        deadline,
        Some(fallback),
        || signals.pending().is_some(),
    )
}

fn send(
    client: &Client,
    input: Value,
    images: Images<'_>,
    deadline: Option<Instant>,
    fallback: Option<Value>,
    abort: impl Fn() -> bool + Copy,
) -> Result<Value> {
    let mut content = plaintext::check_brief(&input)?;
    let checked = plaintext::check_images(&content, images)?;
    let id = crypto::new_brief_id()?;
    let keys = crypto::brief_keys(client.credential(), &id)?;
    let mut uploads = HashSet::new();
    for image in checked {
        let record = crypto::seal_image(&keys, &image.read(images)?)?;
        let digest = hex::encode(crypto::record_hash(&record));
        let available = || {
            deadline.map_or(Duration::MAX, |end| {
                end.saturating_duration_since(Instant::now())
            })
        };
        let uploaded = if available().is_zero() {
            Err(Error::new("The image upload timed out."))
        } else {
            client.upload(&id, record, available, abort)
        };
        let uploaded = uploaded.and_then(|upload| {
            if uploads.insert(upload.clone()) && !available().is_zero() {
                Ok(upload)
            } else {
                Err(client.malformed())
            }
        });
        let upload = match uploaded {
            Ok(upload) => upload,
            _ if fallback.is_some() => {
                content = plaintext::check_brief(fallback.as_ref().expect("welcome fallback"))?;
                break;
            }
            Err(error) if error.status == Some(401) => return Err(error),
            Err(mut error) => {
                error.message = format!(
                    "Uploading {} (`{}`) failed: {}",
                    image.path,
                    image.field(),
                    error.message
                );
                let message = format!("Uploading `{}` failed.", image.field());
                let message = match &error.log_message {
                    Some(reason) => format!("{message} {reason}"),
                    None => message,
                };
                return Err(error.with_log(message));
            }
        };
        content["points"][image.point]["images"][image.index] = json!({
            "id": upload,
            "sha256": digest,
            "type": image.image_type,
            "width": image.width,
            "height": image.height,
            "bytes": image.size,
            "caption": image.caption,
        });
    }
    let record = crypto::seal_brief(client.credential(), &id, &encode(&content)?)?;
    let spec = content["spec"].as_u64().expect("validated draft spec");
    let stored = client.request_interruptible(
        Method::PUT,
        &format!("/briefs/{id}"),
        Some(Body::Brief(record, spec)),
        REQUEST_LIMIT,
        abort,
    )?;
    let mut meta = client.checked_json(stored, &[200, 201], About::default())?;
    kept_meta(client, &meta)?;
    full_meta(client, &mut meta, false)?;
    Ok(assemble_full(&id, &meta, &content, client.name.as_deref()))
}

/// How often a wait may poll by how long the brief has waited (cli/README.md, `post --wait` and
/// `wait`): up to this age, at most once in this long, in seconds; after the last, once a minute.
/// Polling is most of a relay's requests.
const SCHEDULE: [(u64, u64); 4] = [(60, 5), (180, 10), (600, 15), (1800, 30)];
const SLOWEST: u64 = 60;

/// Timed from the brief's createdAt rather than from this command's start, so an agent whose harness
/// kills long commands, and which runs `brief wait --timeout` again and again, keeps an old brief's
/// slow pace. createdAt is by the server's clock and `now_utc` by this computer's: the age is the
/// longer of how long this wait has run and how long ago createdAt was by this clock, which counts
/// as no time when it is in the future. So a clock ahead of the server's only reaches the slower
/// steps sooner, and one behind it never makes the brief younger than this wait; whatever the clocks
/// say, the delay is one of the schedule's, 5 to 60 seconds. A createdAt that does not parse never
/// gets here: `kept_meta` refuses it as a reply that is not what it should be, which a wait polls
/// through on its own time. Tests shorten the whole schedule in the proportion they shorten pair's
/// 3-second interval.
fn poll_delay(waited: Duration, created_at: Option<OffsetDateTime>) -> Duration {
    let since_created = created_at
        .and_then(|created| Duration::try_from(OffsetDateTime::now_utc() - created).ok())
        .unwrap_or_default();
    let scale = pair::poll_interval().as_secs_f64() / 3.0;
    let age = waited.max(since_created).as_secs_f64() / scale;
    let every = SCHEDULE
        .iter()
        .find(|(up_to, _)| age < *up_to as f64)
        .map_or(SLOWEST, |(_, every)| *every);
    Duration::from_secs_f64(every as f64 * scale)
}

fn allowed(deadline: Option<Instant>) -> Duration {
    deadline.map_or(REQUEST_LIMIT, |end| {
        REQUEST_LIMIT.min(end.saturating_duration_since(Instant::now()))
    })
}

fn stopped(id: &str, signal: &str) -> Error {
    workflow::log("wait stopped", &[("id", id), ("signal", signal)]);
    let mut error = Error::new(format!("Stopped waiting for brief {id}."));
    // As in the Node CLI, a wait dies of the signal that stopped it, as it would have without its
    // handler; SIGQUIT exits 131 instead, leaving no core.
    (error.exit, error.signal) = match signal {
        "SIGHUP" => (129, Some(libc::SIGHUP)),
        "SIGINT" => (130, Some(libc::SIGINT)),
        "SIGQUIT" => (131, None),
        _ => (143, Some(libc::SIGTERM)),
    };
    error.logged = true;
    error
}

fn timed_out(id: &str, timeout: Option<Duration>, failure: Option<Error>) -> Error {
    let seconds = timeout.unwrap_or_default().as_secs_f64();
    let mut error = if let Some(failure) = failure {
        workflow::log("wait timeout", &[("id", id), ("reachable", "no")]);
        Error::new(format!(
            "Gave up after {seconds}s, and the server could not be reached at the end: {} Brief {id} may still be waiting; run: brief wait {id}",
            failure.message
        ))
    } else {
        workflow::log("wait timeout", &[("id", id)]);
        let mut error = Error::new(format!(
            "Brief {id} is still waiting for an answer after {seconds}s. To keep waiting, run: brief wait {id}"
        ));
        error.exit = 2;
        error
    };
    error.logged = true;
    error.deadline = true;
    error
}

pub fn wait_for_answer(
    client: &Client,
    id: &str,
    timeout: Option<Duration>,
    opened: impl FnOnce(),
) -> Result<Value> {
    let signals = Signals::new(true)
        .map_err(|_| Error::new("Could not set up the wait's signal handlers."))?;
    wait_for_answer_in(client, id, timeout, opened, &signals)
}

pub fn wait_for_answer_in(
    client: &Client,
    id: &str,
    timeout: Option<Duration>,
    opened: impl FnOnce(),
    signals: &Signals,
) -> Result<Value> {
    let start = Instant::now();
    let deadline = timeout.and_then(|span| start.checked_add(span));
    let request_deadline =
        timeout.and_then(|span| start.checked_add(span.max(Duration::from_secs(1))));
    let interrupted = || signals.pending().is_some();
    let mut opened_callback = Some(opened);
    let mut first_opened = None;
    let mut failure = None;
    let mut failures = 0;
    let mut polled = false;
    // The latest the metadata said, which never changes for a brief.
    let mut created_at = None;
    workflow::log("wait start", &[("id", id)]);
    loop {
        let mut cap = allowed(request_deadline);
        let poll = (|| {
            if cap.is_zero() {
                return Err(refusal::network(client.site, true));
            }
            let mut meta = metadata(client, id, cap, interrupted)?;
            created_at = timestamp(&meta["createdAt"]);
            if first_opened.is_none() {
                cap = if matches!(status(&meta), "answered" | "done" | "cancelled") {
                    REQUEST_LIMIT
                } else {
                    allowed(request_deadline)
                };
                if cap.is_zero() {
                    return Err(refusal::network(client.site, true));
                }
                first_opened = Some(open_brief_record(client, id, true, cap, interrupted)?);
            }
            let opened = first_opened.as_ref().expect("first brief record");
            readable(client, id, &mut meta, opened)?;
            if let Some(callback) = opened_callback.take() {
                callback();
            }
            cap = REQUEST_LIMIT;
            if status(&meta) == "waiting" {
                Ok(None)
            } else {
                assemble_opened(client, id, meta, opened, request_deadline, interrupted).map(Some)
            }
        })();
        if let Some(signal) = signals.pending() {
            return Err(stopped(id, signal));
        }
        let mut delay = poll_delay(start.elapsed(), created_at);
        match poll {
            Ok(result) => {
                let recovered = result.as_ref().is_none_or(|(_, missing)| !missing);
                if recovered && failures > 0 {
                    workflow::log(
                        "wait recovered",
                        &[("id", id), ("failures", &failures.to_string())],
                    );
                }
                if let Some((brief, _)) = result {
                    if brief["status"] == "cancelled" {
                        workflow::log("wait cancelled", &[("id", id)]);
                    } else {
                        let seconds = start.elapsed().as_secs_f64().round().to_string();
                        workflow::log("wait answered", &[("id", id), ("seconds", &seconds)]);
                    }
                    return Ok(brief);
                }
                failures = 0;
                failure = None;
            }
            Err(error) if error.retryable() => {
                if error.deadline && cap < REQUEST_LIMIT && polled {
                    return Err(timed_out(id, timeout, failure));
                }
                if failures == 0 {
                    eprintln!(
                        "{}\nStill waiting for {id}; retrying.",
                        error.while_retrying
                    );
                    let status = error
                        .status
                        .filter(|status| *status != 0)
                        .map_or_else(|| "unreachable".into(), |status| status.to_string());
                    workflow::log("wait retrying", &[("id", id), ("status", &status)]);
                }
                failures += 1;
                delay = delay.max(error.retry_after.unwrap_or_default());
                failure = Some(error);
            }
            Err(error) => return Err(error),
        }
        polled = true;
        let remaining = deadline.map_or(Duration::MAX, |end| {
            end.saturating_duration_since(Instant::now())
        });
        if let Some(signal) = signals.wait(delay.min(remaining)) {
            return Err(stopped(id, signal));
        }
        if delay >= remaining || deadline.is_some_and(|end| Instant::now() >= end) {
            return Err(timed_out(id, timeout, failure));
        }
    }
}

pub fn run_post(source: &str, agent: Option<String>, wait: bool, json: bool) -> Result<u8> {
    let client = authed_client()?;
    let brief = post(&client, source, agent)?;
    let id = text(&brief, "id");
    let points = brief["points"].as_array().expect("validated points");
    let images = points
        .iter()
        .map(|point| point["images"].as_array().map_or(0, Vec::len))
        .sum::<usize>();
    workflow::log(
        "post ok",
        &[
            ("id", id),
            ("points", &points.len().to_string()),
            ("images", &images.to_string()),
            ("wait", if wait { "yes" } else { "no" }),
        ],
    );
    let _waited = workflow::brief_out(wait);
    if !wait {
        if json {
            presentation::json(&brief);
        } else {
            println!("{id}");
        }
        return Ok(0);
    }
    if !json {
        println!("{id}");
        let _ = io::stdout().flush();
    }
    wait_and_print(&client, id, None, json, || {
        eprintln!("Waiting for the user to answer {id}...")
    })
}

pub fn run_wait(id: &str, timeout: Option<Duration>, as_json: bool) -> Result<u8> {
    check_id(id)?;
    let client = authed_client()?;
    let _waited = workflow::brief_out(true);
    wait_and_print(&client, id, timeout, as_json, || ())
}

fn wait_and_print(
    client: &Client,
    id: &str,
    timeout: Option<Duration>,
    json: bool,
    opened: impl FnOnce(),
) -> Result<u8> {
    let brief = wait_for_answer(client, id, timeout, opened)?;
    presentation::brief(&brief, json);
    if brief["status"] == "cancelled" {
        return Ok(3);
    }
    workflow::answered();
    Ok(0)
}
