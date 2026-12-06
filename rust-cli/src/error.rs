use std::{fmt, time::Duration};

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug)]
pub struct Error {
    pub message: String,
    pub exit: u8,
    pub status: Option<u16>,
    pub code: Option<&'static str>,
    pub retry_after: Option<Duration>,
    pub while_retrying: String,
    pub deadline: bool,
    pub logged: bool,
    // The signal that stopped the command, which it dies of once main has unwound its guards.
    pub signal: Option<i32>,
    // What the log keeps of the failure: the message itself by default, so the log says why.
    // A message that quotes an argument, a path, the brief or the server gives fixed words in its
    // place (with_log), and a refusal from the server keeps only its status and code (refusal.rs).
    pub log_message: Option<String>,
}

impl Error {
    pub fn new(message: impl Into<String>) -> Self {
        let message = message.into();
        Self {
            while_retrying: message.clone(),
            log_message: Some(message.clone()),
            message,
            exit: 1,
            status: None,
            code: None,
            retry_after: None,
            deadline: false,
            logged: false,
            signal: None,
        }
    }

    pub fn with_log(mut self, message: impl Into<String>) -> Self {
        self.log_message = Some(message.into());
        self
    }

    pub fn retryable(&self) -> bool {
        self.status
            .is_some_and(|status| !matches!(status, 300..=399 | 401 | 403 | 404))
    }
}

impl fmt::Display for Error {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.message.fmt(out)
    }
}

impl std::error::Error for Error {}

impl From<crate::crypto::Error> for Error {
    fn from(error: crate::crypto::Error) -> Self {
        Self::new(error.to_string())
    }
}
