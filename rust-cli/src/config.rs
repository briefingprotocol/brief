use crate::{
    crypto::Credential,
    error::{Error, Result},
};
use serde::de::{Deserialize, Deserializer, MapAccess, Visitor};
use serde_json::{Value, json};
use std::{
    env, fmt, fs,
    io::{self, Write},
    ops::Deref,
    path::{Path, PathBuf},
};
use url::Url;
use zeroize::{Zeroize, Zeroizing};

pub const DEFAULT_ORIGIN: &str = "https://briefingroom.dev";
// What the Node CLI logs for an error of the system's, such as a failed write: the log keeps no path.
pub const UNEXPECTED: &str = "Unexpected Error";
const NOT_SET_UP: &str = "Briefing Room is not set up here. Ask the user to run brief pair in a terminal themselves and either scan the code with the Briefing Room app or paste the credential the app makes; in a cloud environment, they set BRIEFING_TOKEN to the credential instead. Never ask for the credential in the conversation.";

pub enum Secret {
    Credential,
    Phone,
}

pub fn secret_in(text: &str) -> Option<Secret> {
    fn shaped(text: &str, prefix: &str, min: usize, boundary: bool) -> bool {
        text.match_indices(prefix).any(|(index, _)| {
            let bytes = text.as_bytes();
            let blocked = boundary && index > 0 && identifier(bytes[index - 1]);
            !blocked
                && bytes[index + prefix.len()..]
                    .iter()
                    .take_while(|&&byte| identifier(byte) || byte == b'-')
                    .take(min)
                    .count()
                    == min
        })
    }
    fn identifier(byte: u8) -> bool {
        byte.is_ascii_alphanumeric() || byte == b'_'
    }
    if shaped(text, "bpk1_", 40, false) || shaped(text, "bpa_", 43, true) {
        Some(Secret::Credential)
    } else if shaped(text, "bpp_", 43, true) {
        Some(Secret::Phone)
    } else {
        None
    }
}

/// Whether `path` names the same place from any directory a command runs in. On Windows that is a
/// drive with its root (`C:\`, `C:/`) or a share on a server (`\\server\share`, either slash), as in
/// the Node CLI (fullyQualified).
pub fn fully_qualified(path: &Path) -> bool {
    if cfg!(windows) {
        fully_qualified_on_windows(&path.to_string_lossy())
    } else {
        path.is_absolute()
    }
}

// On Windows `\Users\alex` is absolute to `is_absolute` but on the current drive, and `C:Users` is
// relative to C:'s current directory. A server without its share would put the config file in that
// server's `.config` share, and the `\\?\` and `\\.\` forms have spellings that do the same
// (`//?/UNC/server` parses as the server `?` and the share `UNC`), so neither is taken: `.`, `..` and
// `?` are never a server or a share. On text, so it is tested on every platform.
fn fully_qualified_on_windows(path: &str) -> bool {
    let bytes = path.as_bytes();
    let separator = |byte: &u8| matches!(byte, b'\\' | b'/');
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && separator(&bytes[2])
    {
        return true;
    }
    if bytes.len() < 2 || !bytes[..2].iter().all(separator) {
        return false;
    }
    let mut parts = path[2..].split(['\\', '/']);
    let (Some(server), Some(share)) = (parts.next(), parts.next()) else {
        return false;
    };
    [server, share]
        .iter()
        .all(|part| !part.is_empty() && !matches!(*part, "." | ".." | "?"))
}

pub fn home() -> Option<PathBuf> {
    env::home_dir().filter(|path| fully_qualified(path))
}

pub fn require_home() -> Result<PathBuf> {
    home().ok_or_else(|| {
        Error::new("Could not determine the home directory. Set HOME to its absolute path.")
    })
}

pub fn config_path() -> Result<PathBuf> {
    Ok(require_home()?.join(".config/briefingroom/config.json"))
}

pub fn display_path() -> String {
    config_path().map_or_else(
        |_| "~/.config/briefingroom/config.json".into(),
        |path| path.display().to_string(),
    )
}

fn var(key: &str) -> Option<String> {
    env::var_os(key)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string_lossy().into_owned())
}

pub fn env_credential() -> Option<String> {
    var("BRIEFING_TOKEN")
}

enum ReadConfig {
    Unreadable,
    Corrupt,
}

/// The config file's JSON object. Its credential is wiped when it is dropped, as the file's bytes
/// and the parsed `Credential` are. Reading the file (`parse`) builds it field by field, so the
/// credential's string, which serde_json allocates once and nothing else holds, is in a `File`
/// from the moment it is parsed: a later syntax error drops it wiped, and a repeated key wipes
/// the copy it replaces. The one copy left unwiped is that of a credential written with an escape
/// (the KNOWN ISSUE in `deserialize`). Only `insert` changes it afterwards, and never the
/// credential.
pub struct File(Value);

impl File {
    fn new(value: Value) -> Self {
        debug_assert!(value.is_object());
        Self(value)
    }

    fn parse(bytes: &[u8]) -> Option<Self> {
        serde_json::from_slice(bytes).ok()
    }

    pub fn insert(&mut self, key: &str, value: Value) {
        assert_ne!(
            key, "credential",
            "the credential is set only by saving a pairing"
        );
        self.0
            .as_object_mut()
            .expect("config object")
            .insert(key.to_owned(), value);
    }
}

impl<'de> Deserialize<'de> for File {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        struct Fields;
        impl<'de> Visitor<'de> for Fields {
            type Value = File;

            fn expecting(&self, out: &mut fmt::Formatter) -> fmt::Result {
                out.write_str("a JSON object")
            }

            fn visit_map<A: MapAccess<'de>>(
                self,
                mut map: A,
            ) -> std::result::Result<File, A::Error> {
                let mut file = File::new(json!({}));
                while let Some(key) = map.next_key::<String>()? {
                    // KNOWN ISSUE: serde_json unescapes a string with a `\` escape in a scratch
                    // buffer of its own, which it frees without wiping. A config file edited by
                    // hand to write the credential with an escape leaves a copy of it in freed
                    // memory of this short-lived process, on the person's own computer. Pairing
                    // never writes the credential with an escape.
                    let value = map.next_value()?;
                    let fields = file.0.as_object_mut().expect("config object");
                    if let Some(Value::String(mut replaced)) = fields.insert(key, value) {
                        replaced.zeroize();
                    }
                }
                Ok(file)
            }
        }
        deserializer.deserialize_map(Fields)
    }
}

impl Deref for File {
    type Target = Value;

    fn deref(&self) -> &Value {
        &self.0
    }
}

impl Drop for File {
    fn drop(&mut self) {
        if let Some(Value::String(credential)) = self.0.get_mut("credential") {
            credential.zeroize();
        }
    }
}

fn load_file(path: &Path) -> std::result::Result<File, ReadConfig> {
    let bytes = match fs::read(path) {
        Ok(bytes) => Zeroizing::new(bytes),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(File::new(json!({}))),
        Err(_) => return Err(ReadConfig::Unreadable),
    };
    File::parse(&bytes).ok_or(ReadConfig::Corrupt)
}

pub fn read_file() -> Result<File> {
    let path = config_path()?;
    load_file(&path).map_err(|error| match error {
        ReadConfig::Corrupt => Error::new(format!(
            "{} is not valid JSON. Ask the user to pair again to rewrite it: brief pair",
            path.display()
        ))
        .with_log("The config file is not valid JSON."),
        ReadConfig::Unreadable => Error::new(format!(
            "{} can't be read. Ask the user to check that it belongs to them and they can read it, or to pair again: brief pair",
            path.display()
        ))
        .with_log("The config file can't be read."),
    })
}

pub fn write_file(file: &File) -> Result<()> {
    let path = config_path()?;
    let parent = path.parent().expect("config directory");
    let write = || -> io::Result<()> {
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(parent)?;
        let mut temp = tempfile::NamedTempFile::new_in(parent)?;
        serde_json::to_writer_pretty(temp.as_file_mut(), &file.0)?;
        temp.write_all(b"\n")?;
        temp.as_file().sync_all()?;
        temp.persist(&path)?;
        Ok(())
    };
    write().map_err(|_| {
        Error::new(format!(
            "Could not save the configuration at {}.",
            path.display()
        ))
        .with_log(UNEXPECTED)
    })
}

pub fn locally_set_up() -> bool {
    env_credential().is_some() || read_file().is_ok_and(|file| file["credential"].is_string())
}

/// One of the config file's settings ("delay" or "updateCheck"), unchecked: None where
/// BRIEFING_TOKEN is set, the file is broken or has none.
pub fn saved_setting(name: &str) -> Option<Value> {
    if env_credential().is_some() {
        return None;
    }
    read_file().ok()?.get(name).cloned()
}

pub fn saved_name() -> Option<String> {
    let file = read_file().ok()?;
    let name = file["name"].as_str()?;
    crate::pair::is_saved_name(name).then(|| name.to_owned())
}

pub fn save(credential: &str, origin: &Url, name: Option<&str>) -> Result<Option<&'static str>> {
    let previous = load_file(&config_path()?);
    let mut file = File::new(json!({"credential": credential}));
    let address = origin.origin().ascii_serialization();
    if address != DEFAULT_ORIGIN {
        file.insert("apiUrl", json!(address));
    }
    if let Some(name) = name {
        file.insert("name", json!(name));
    }
    // Pairing retains the person's settings even with an older saved credential.
    if let Ok(previous) = &previous {
        for setting in ["delay", "updateCheck"] {
            if let Some(value) = previous.get(setting) {
                file.insert(setting, value.clone());
            }
        }
    }
    write_file(&file)?;
    Ok(match previous {
        Err(ReadConfig::Corrupt) => Some("Replaced the config file, which was not valid JSON."),
        Err(ReadConfig::Unreadable) => Some("Replaced the config file, which couldn't be read."),
        Ok(file)
            if file["credential"]
                .as_str()
                .is_some_and(|text| !text.is_empty()) =>
        {
            Some("Replaced the credential saved earlier.")
        }
        Ok(_) => None,
    })
}

pub struct Settings {
    pub origin: Url,
    pub credential: Credential,
    pub name: Option<String>,
    pub from_variable: bool,
    pub source: Source,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Default,
    Variable,
    File,
}

impl Source {
    pub fn server_name(self) -> String {
        match self {
            Self::Default => "the Briefing Room server".into(),
            Self::Variable => {
                "the Briefing Room server at the API URL from BRIEFING_API_URL".into()
            }
            Self::File => format!(
                "the Briefing Room server at the API URL from {}",
                display_path()
            ),
        }
    }
}

fn check_origin(value: Option<&str>, source: &str, logged_source: &str) -> Result<Url> {
    let refuse = |problem, hint| {
        Error::new(format!("The API URL from {source} {problem}. {hint}"))
            .with_log(format!("The API URL from {logged_source} {problem}."))
    };
    let Some((value, url)) = value.and_then(|value| Url::parse(value).ok().map(|url| (value, url)))
    else {
        return Err(refuse(
            "is not a full URL",
            "Use one like https://briefingroom.dev",
        ));
    };
    if !matches!(url.scheme(), "http" | "https") {
        return Err(refuse(
            "is not a full URL",
            "Use one like https://briefingroom.dev",
        ));
    }
    if secret_in(value).is_some() {
        return Err(refuse(
            "has a credential or a token in it",
            "Use the server's address alone, like https://briefingroom.dev, and replace that secret.",
        ));
    }
    let valid_raw_origin = value.split_once("://").is_some_and(|(_, rest)| {
        let authority = rest.strip_suffix('/').unwrap_or(rest);
        !authority.contains(['/', '\\', '@', '?', '#'])
            && !authority.chars().any(char::is_whitespace)
    });
    if !valid_raw_origin
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
    {
        return Err(refuse(
            "has a path, user name, password, query or fragment in it",
            "Use the server's address alone, like https://briefingroom.dev. If a secret was in it, replace that secret.",
        ));
    }
    if url.scheme() == "http" && !matches!(url.host_str(), Some("localhost" | "127.0.0.1")) {
        return Err(refuse(
            "must use https://, so the token is not sent in the clear",
            "http:// is allowed only for localhost and 127.0.0.1.",
        ));
    }
    Ok(url)
}

fn resolve(file: &Value) -> Result<(Url, Source)> {
    if let Some(value) = var("BRIEFING_API_URL") {
        return Ok((
            check_origin(Some(&value), "BRIEFING_API_URL", "BRIEFING_API_URL")?,
            Source::Variable,
        ));
    }
    if let Some(value) = file.get("apiUrl") {
        let url = check_origin(value.as_str(), &display_path(), "the config file")?;
        return Ok((url, Source::File));
    }
    Ok((
        Url::parse(DEFAULT_ORIGIN).expect("default origin"),
        Source::Default,
    ))
}

pub fn pair_origin() -> Result<Url> {
    resolve(&Value::Null).map(|(url, _)| url)
}

pub fn pair_source() -> Source {
    if var("BRIEFING_API_URL").is_some() {
        Source::Variable
    } else {
        Source::Default
    }
}

pub fn load() -> Result<Settings> {
    let variable = env_credential().map(Zeroizing::new);
    let file = if variable.is_some() {
        File::new(json!({}))
    } else {
        read_file()?
    };
    let saved = variable
        .as_ref()
        .map(|secret| secret.as_str())
        .or_else(|| file["credential"].as_str())
        .ok_or_else(|| Error::new(NOT_SET_UP))?;
    let name = match file.get("name") {
        Some(field) => Some(
            field
                .as_str()
                .filter(|name| crate::pair::is_saved_name(name))
                .ok_or_else(|| Error::new(format!(
                    "The name in {} is not one pairing could have saved. Ask the user to pair again to rewrite it: brief pair",
                    display_path()
                )).with_log("The name in the config file can't be used."))?
                .to_owned(),
        ),
        None => None,
    };
    let (origin, source) = resolve(&file)?;
    let from_variable = variable.is_some();
    let credential = Credential::parse(saved).map_err(|error| {
        let location = if from_variable {
            "BRIEFING_TOKEN".into()
        } else {
            display_path()
        };
        Error::new(format!(
            "The credential in {location} can't be used. {error}"
        ))
        .with_log(format!("The credential can't be used ({}).", error.refusal))
    })?;
    Ok(Settings {
        origin,
        credential,
        name,
        from_variable,
        source,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_config_file_is_one_json_object_whose_last_repeated_key_counts() {
        let file = File::parse(br#"{"credential":"a","credential":"b"}"#).unwrap();
        assert_eq!(file["credential"], "b");
        // A number too large for a double is refused with the rest of the file.
        for text in [
            &b"{\"credential\":\"a\",}"[..],
            b"{\"credential\":\"a\",\"x\":1e400}",
            b"5",
            b"[]",
            b"{} x",
        ] {
            assert!(File::parse(text).is_none());
        }
    }

    #[test]
    fn fully_qualified_on_windows_is_a_drive_with_its_root_or_a_share_on_a_server() {
        // The same cases as the Node CLI's (cli.test.ts, "fully qualified").
        for path in [
            r"C:\Users\alex",
            "d:/home/alex",
            "C:/",
            r"\\server\share\alex",
            r"\\server\share",
            "//server/share",
            r"\\server/share",
        ] {
            assert!(fully_qualified_on_windows(path), "{path}");
        }
        for path in [
            r"\Users\alex",
            "/home/alex",
            r"C:Users\alex",
            "C:",
            ".",
            "Users",
            "",
            r"\\fileserver",
            r"\\fileserver\",
            "//fileserver",
            "//fileserver/",
            r"\\\server\share",
            r"\\server\.",
            r"\\server\..\alex",
            r"\\..\share",
            r"\\server\?",
            r"\\?\C:\Users",
            r"\\?\UNC\server\share\alex",
            r"\\?\UNC\fileserver",
            r"\\?\UNC\server\.",
            "//?/UNC/server",
            "//?/C:/Users",
            r"\\.\C:\Users",
            "//./C:/Users",
            r"\\?\Volume{x}\",
        ] {
            assert!(!fully_qualified_on_windows(path), "{path}");
        }
    }
}
