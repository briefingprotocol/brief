use crate::{
    config::{self, DEFAULT_ORIGIN, Source},
    crypto::{Credential, RecordType},
    error::{Error, Result},
    refusal::{self, About},
};
use reqwest::{Method, Response, header};
use serde_json::{Value, json};
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tokio::runtime::{Builder, Runtime};
use url::Url;

pub const REQUEST_LIMIT: Duration = Duration::from_secs(60);
const JSON_CAP: usize = 1024 * 1024;
const SPEC_HEADER: &str = "briefing-protocol-spec";
const BRIEF_SPEC_HEADER: &str = "briefing-protocol-brief-spec";
const OCTET_STREAM: &str = "application/octet-stream";
const ERROR_CODES: &[&str] = &[
    "unauthorized",
    "forbidden",
    "not_admitted",
    "not_found",
    "invalid",
    "too_large",
    "quota_exceeded",
    "upgrade_required",
    "rate_limited",
    "already_answered",
    "cancelled",
    "not_answered",
    "already_registered",
    "id_taken",
    "method_not_allowed",
    "unavailable",
    "no_pairing",
    "no_key",
    "pairing_used",
    "name_changed",
    "device_removed",
    "no_link",
    "link_used",
    "own_device",
    "push_token_taken",
];
static WARNED_SPEC: AtomicBool = AtomicBool::new(false);

pub enum Body {
    Json(Value),
    Record(Vec<u8>),
    Brief(Vec<u8>, u64),
}

pub struct Reply {
    pub status: u16,
    pub code: Option<&'static str>,
    pub retry_after: Option<Duration>,
    bytes: Option<Vec<u8>>,
    site: Site,
}

#[derive(Clone, Copy)]
enum Read {
    Json,
    Record(RecordType),
}

#[derive(Clone, Copy)]
pub(crate) struct Site {
    pub source: Source,
    pub is_default: bool,
    pub from_variable: bool,
}

impl Reply {
    pub fn json(&self) -> Result<Value> {
        self.bytes
            .as_ref()
            .and_then(|bytes| serde_json::from_slice(bytes).ok())
            .ok_or_else(|| refusal::malformed(self.site))
    }

    pub fn error(&self) -> Error {
        self.error_about(About::default())
    }

    pub fn require(self, statuses: &[u16]) -> Result<Self> {
        if (200..300).contains(&self.status) {
            if statuses.is_empty() || statuses.contains(&self.status) {
                return Ok(self);
            }
            return Err(refusal::malformed(self.site));
        }
        Err(self.error())
    }

    fn error_about(&self, about: About<'_>) -> Error {
        refusal::http(
            self.site,
            self.status,
            self.code,
            self.retry_after
                .map(|delay| delay.min(Duration::from_secs(300))),
            about,
        )
    }
}

pub struct Client {
    pub origin: Url,
    pub credential: Option<Credential>,
    pub name: Option<String>,
    pub(crate) site: Site,
    http: reqwest::Client,
    runtime: Runtime,
}

impl Client {
    pub fn new(origin: Url, credential: Option<Credential>) -> Result<Self> {
        let site = Site {
            is_default: origin.origin().ascii_serialization() == DEFAULT_ORIGIN,
            from_variable: false,
            source: config::pair_source(),
        };
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .no_proxy()
            .build()
            .map_err(|_| Error::new("Could not start the HTTP client."))?;
        let runtime = Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| Error::new("Could not start the HTTP client."))?;
        Ok(Self {
            origin,
            credential,
            name: None,
            site,
            http,
            runtime,
        })
    }

    pub fn configured(settings: config::Settings) -> Result<Self> {
        let mut client = Self::new(settings.origin, Some(settings.credential))?;
        client.site.source = settings.source;
        client.site.from_variable = settings.from_variable;
        client.name = settings.name;
        Ok(client)
    }

    pub fn credential(&self) -> &Credential {
        self.credential.as_ref().expect("authenticated command")
    }

    pub fn malformed(&self) -> Error {
        refusal::malformed(self.site)
    }

    pub fn request(
        &self,
        method: Method,
        path: &str,
        body: Option<Body>,
        timeout: Duration,
    ) -> Result<Reply> {
        self.request_interruptible(method, path, body, timeout, false, || false)
    }

    pub fn request_interruptible(
        &self,
        method: Method,
        path: &str,
        body: Option<Body>,
        timeout: Duration,
        quiet: bool,
        should_abort: impl FnMut() -> bool,
    ) -> Result<Reply> {
        self.interruptible(
            self.send(
                self.request_builder(method, path, body, timeout),
                Read::Json,
                quiet,
            ),
            should_abort,
        )
    }

    pub fn public_bytes(
        &self,
        path: &str,
        cap: usize,
        timeout: Duration,
        abort: impl FnMut() -> bool,
    ) -> Result<Vec<u8>> {
        let url = self.origin.join(path).expect("constant welcome image path");
        self.interruptible(
            async {
                let mut res = self
                    .http
                    .get(url)
                    .timeout(timeout)
                    .send()
                    .await
                    .map_err(|error| refusal::network(self.site, error.is_timeout()))?;
                if res.status() != 200 {
                    return Err(refusal::http(
                        self.site,
                        res.status().as_u16(),
                        None,
                        None,
                        About::default(),
                    ));
                }
                read_capped(&mut res, cap)
                    .await
                    .map_err(|error| refusal::network(self.site, error.is_timeout()))?
                    .ok_or_else(|| self.malformed())
            },
            abort,
        )
    }

    pub fn reach(&self) -> Result<()> {
        let list = self
            .request(
                Method::GET,
                "/briefs?newest=1",
                None,
                Duration::from_secs(10),
            )?
            .require(&[])?
            .json()?;
        if !list["briefs"].is_array() {
            return Err(self.malformed());
        }
        Ok(())
    }

    pub fn json(
        &self,
        method: Method,
        path: &str,
        body: Option<Body>,
        timeout: Duration,
        statuses: &[u16],
        about: About<'_>,
    ) -> Result<Value> {
        let reply = self.request(method, path, body, timeout)?;
        self.checked_json(reply, statuses, about)
    }

    pub fn checked_json(&self, reply: Reply, statuses: &[u16], about: About<'_>) -> Result<Value> {
        if !(200..300).contains(&reply.status) {
            return Err(reply.error_about(about));
        }
        reply.require(statuses)?.json()
    }

    pub fn record(
        &self,
        id: &str,
        kind: RecordType,
        named: bool,
        timeout: Duration,
        should_abort: impl FnMut() -> bool,
    ) -> Result<Vec<u8>> {
        let name = if matches!(kind, RecordType::Brief) {
            "record"
        } else {
            kind.name()
        };
        let path = format!("/briefs/{id}/{name}");
        let request = self.request_builder(Method::GET, &path, None, timeout);
        let reply =
            self.interruptible(self.send(request, Read::Record(kind), false), should_abort)?;
        if !(200..300).contains(&reply.status) {
            return Err(reply.error_about(About {
                id: named.then_some(id),
                record: Some(kind.name()),
                image: false,
            }));
        }
        reply.bytes.ok_or_else(|| self.malformed())
    }

    pub fn upload(
        &self,
        id: &str,
        record: Vec<u8>,
        allowance: impl Fn() -> Duration,
        abort: impl Fn() -> bool + Copy,
    ) -> Result<String> {
        let size = record.len();
        let reservation = self.request_interruptible(
            Method::POST,
            "/uploads",
            Some(Body::Json(json!({"size": size, "briefId": id}))),
            REQUEST_LIMIT.min(remaining(allowance())?),
            false,
            abort,
        )?;
        let reservation = self.checked_json(reservation, &[201], About::default())?;
        let upload = reservation["id"]
            .as_str()
            .filter(|id| crate::plaintext::is_upload_id(id))
            .ok_or_else(|| self.malformed())?;
        let receipt = self.request_interruptible(
            Method::PUT,
            &format!("/uploads/{upload}"),
            Some(Body::Record(record)),
            remaining(allowance())?,
            false,
            abort,
        )?;
        // A 200 is a stored upload: the relay is trusted to store what it accepted (spec/README.md,
        // Trust model), so the receipt's fields are not read.
        self.checked_json(
            receipt,
            &[200],
            About {
                image: true,
                ..About::default()
            },
        )?;
        Ok(upload.to_owned())
    }

    fn request_builder(
        &self,
        method: Method,
        path: &str,
        body: Option<Body>,
        timeout: Duration,
    ) -> reqwest::RequestBuilder {
        let url = self
            .origin
            .join(&format!("/api/v1{path}"))
            .expect("built API path");
        let mut request = self
            .http
            .request(method, url)
            .header(SPEC_HEADER, "1")
            .timeout(timeout);
        if let Some(credential) = &self.credential {
            request = request.bearer_auth(credential.server_token());
        }
        match body {
            Some(Body::Json(value)) => request.json(&value),
            Some(Body::Record(bytes)) => request
                .header(header::CONTENT_TYPE, OCTET_STREAM)
                .body(bytes),
            Some(Body::Brief(bytes, spec)) => request
                .header(header::CONTENT_TYPE, OCTET_STREAM)
                .header(BRIEF_SPEC_HEADER, spec.to_string())
                .body(bytes),
            None => request,
        }
    }

    async fn send(
        &self,
        request: reqwest::RequestBuilder,
        read: Read,
        quiet: bool,
    ) -> Result<Reply> {
        let mut res = request
            .send()
            .await
            .map_err(|error| refusal::network(self.site, error.is_timeout()))?;
        let status = res.status();
        if !quiet {
            warn_spec(&res);
        }
        let retry_after = (status.as_u16() == 429)
            .then(|| retry_after(res.headers()))
            .flatten();
        let mut code = None;
        let bytes = if status.is_redirection() {
            None
        } else if !status.is_success() {
            let details =
                tokio::time::timeout(Duration::from_secs(5), read_capped(&mut res, JSON_CAP)).await;
            if let Ok(Ok(Some(body))) = details {
                code = error_code(&body);
            }
            None
        } else {
            let cap = match read {
                Read::Json => JSON_CAP,
                Read::Record(kind) => {
                    if !record_media(res.headers()) {
                        return Err(self.malformed());
                    }
                    kind.cap()
                }
            };
            read_capped(&mut res, cap)
                .await
                .map_err(|error| refusal::network(self.site, error.is_timeout()))?
        };
        Ok(Reply {
            status: status.as_u16(),
            code,
            retry_after,
            bytes,
            site: self.site,
        })
    }

    fn interruptible<T>(
        &self,
        operation: impl Future<Output = Result<T>>,
        mut stop: impl FnMut() -> bool,
    ) -> Result<T> {
        self.runtime.block_on(async {
            if stop() {
                return Err(Error::new("The request was stopped."));
            }
            let interrupted = async {
                loop {
                    tokio::time::sleep(Duration::from_millis(25)).await;
                    if stop() {
                        return Err(Error::new("The request was stopped."));
                    }
                }
            };
            tokio::select! {
                biased;
                result = interrupted => result,
                result = operation => result,
            }
        })
    }
}

fn remaining(span: Duration) -> Result<Duration> {
    if span.is_zero() {
        return Err(Error::new("The image upload timed out."));
    }
    Ok(span.min(Duration::from_secs(300)))
}

pub(crate) async fn read_capped(
    res: &mut Response,
    cap: usize,
) -> reqwest::Result<Option<Vec<u8>>> {
    if res
        .content_length()
        .is_some_and(|length| length > cap as u64)
    {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await? {
        if chunk.len() > cap - bytes.len() {
            return Ok(None);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(Some(bytes))
}

// Only a string `error.code` counts, as in the Node CLI: any other value is no code at all.
fn error_code(body: &[u8]) -> Option<&'static str> {
    let value: Value = serde_json::from_slice(body).ok()?;
    let code = value.get("error")?.get("code")?.as_str()?;
    ERROR_CODES
        .iter()
        .copied()
        .find(|&known| code == known)
        .or(Some("unknown"))
}

fn digits(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit())
}

fn record_media(headers: &header::HeaderMap) -> bool {
    let types = headers.get_all(header::CONTENT_TYPE);
    let mut values = types.iter();
    let media = values.next().and_then(|value| value.to_str().ok());
    values.next().is_none()
        && media.is_some_and(|text| {
            text.split(';').next().is_some_and(|name| {
                name.trim_matches([' ', '\t'])
                    .eq_ignore_ascii_case(OCTET_STREAM)
            })
        })
}

fn retry_after(headers: &header::HeaderMap) -> Option<Duration> {
    let text = headers.get(header::RETRY_AFTER)?.to_str().ok()?;
    digits(text).then(|| {
        let significant = text.trim_start_matches('0');
        let seconds = if significant.is_empty() {
            0
        } else {
            significant.parse().unwrap_or(u64::MAX)
        };
        Duration::from_secs(seconds)
    })
}

fn warn_spec(res: &Response) {
    let Some(version) = res
        .headers()
        .get(SPEC_HEADER)
        .and_then(|header| header.to_str().ok())
        .filter(|text| text.len() <= 9 && digits(text))
        .and_then(|text| text.parse::<u32>().ok())
    else {
        return;
    };
    if version > 1 && !WARNED_SPEC.swap(true, Ordering::Relaxed) {
        eprintln!(
            "brief: This CLI may be out of date: the server speaks spec {version}, and this CLI speaks 1. Once this command is done, stop and tell the user, who decides whether to update the brief CLI."
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairing_retains_long_retry_delays_while_ordinary_waits_cap_them() {
        let mut headers = header::HeaderMap::new();
        for (value, seconds) in [
            ("600", Some(600)),
            ("0", Some(0)),
            ("99999999999999999999999", Some(u64::MAX)),
            ("1.5", None),
        ] {
            headers.insert(header::RETRY_AFTER, header::HeaderValue::from_static(value));
            assert_eq!(retry_after(&headers), seconds.map(Duration::from_secs));
        }
        let reply = Reply {
            status: 429,
            code: Some("rate_limited"),
            retry_after: Some(Duration::from_secs(600)),
            bytes: None,
            site: Site {
                source: Source::Default,
                is_default: true,
                from_variable: false,
            },
        };
        assert_eq!(reply.error().retry_after, Some(Duration::from_secs(300)));
    }

    #[test]
    fn an_error_code_that_is_not_a_string_is_no_code() {
        // A pairing poll keeps running through a 404 without a code, as through "no_pairing".
        assert_eq!(
            error_code(br#"{"error":{"code":"no_pairing"}}"#),
            Some("no_pairing")
        );
        assert_eq!(
            error_code(br#"{"error":{"code":"new_one"}}"#),
            Some("unknown")
        );
        assert_eq!(error_code(br#"{"error":{"code":5}}"#), None);
        assert_eq!(error_code(br#"{"error":{"code":null}}"#), None);
    }

    #[test]
    fn records_require_one_unambiguous_media_type() {
        let mut headers = header::HeaderMap::new();
        assert!(!record_media(&headers));
        headers.append(
            header::CONTENT_TYPE,
            header::HeaderValue::from_static("Application/Octet-Stream; version=1"),
        );
        assert!(record_media(&headers));
        headers.append(
            header::CONTENT_TYPE,
            header::HeaderValue::from_static("application/json"),
        );
        assert!(!record_media(&headers));
    }
}
