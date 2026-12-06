//! Environment-side keys and byte formats from spec/format.md and spec/pairing.md.
use std::fmt;

use aes_gcm::{
    Aes256Gcm, KeyInit,
    aead::{Aead, Payload},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

pub(crate) type Result<T> = std::result::Result<T, Error>;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Refusal {
    Credential,
    Randomness,
    Size,
    Malformed,
    Version,
    Type,
    KeyId,
    BriefId,
    Hash,
    Authentication,
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Credential => "credential",
            Self::Randomness => "randomness",
            Self::Size => "size",
            Self::Malformed => "malformed",
            Self::Version => "version",
            Self::Type => "type",
            Self::KeyId => "key-id",
            Self::BriefId => "brief-id",
            Self::Hash => "hash",
            Self::Authentication => "authentication",
        })
    }
}

#[derive(Debug)]
pub(crate) struct Error {
    pub(crate) refusal: Refusal,
    #[cfg(test)]
    step: u8,
    message: &'static str,
}

impl Error {
    fn new(refusal: Refusal, message: &'static str) -> Self {
        Self {
            refusal,
            #[cfg(test)]
            step: 0,
            message,
        }
    }

    fn at(self, step: u8) -> Self {
        #[cfg(test)]
        return Self { step, ..self };
        #[cfg(not(test))]
        {
            let _ = step;
            self
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.message)
    }
}

impl std::error::Error for Error {}

const ID_ALPHABET: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
const BRIEF_ID_LEN: usize = 23;
const KEY_ID_LEN: usize = 28;

fn is_id(value: &str, prefix: &str, len: usize) -> bool {
    value.len() == len
        && value
            .strip_prefix(prefix)
            .is_some_and(|suffix| suffix.bytes().all(|byte| ID_ALPHABET.contains(&byte)))
}

pub(crate) fn is_brief_id(value: &str) -> bool {
    is_id(value, "br_", BRIEF_ID_LEN)
}

pub(crate) fn is_key_id(value: &str) -> bool {
    is_id(value, "ek_", KEY_ID_LEN)
}

pub(crate) fn new_brief_id() -> Result<String> {
    let mut id = String::from("br_");
    while id.len() < BRIEF_ID_LEN {
        let mut random = [0; BRIEF_ID_LEN - 3];
        fill_random(&mut random)?;
        // 252 is the largest multiple of 36 at most 256. Reject the rest to avoid modulo bias.
        for byte in random.into_iter().filter(|byte| *byte < 252) {
            id.push(ID_ALPHABET[usize::from(byte) % ID_ALPHABET.len()].into());
            if id.len() == BRIEF_ID_LEN {
                break;
            }
        }
    }
    Ok(id)
}

fn check_ids(key_id: &str, brief_id: &str) -> Result<()> {
    if !is_key_id(key_id) {
        return Err(Error::new(Refusal::KeyId, "That is not a key id."));
    }
    if !is_brief_id(brief_id) {
        return Err(Error::new(Refusal::BriefId, "That is not a brief id."));
    }
    Ok(())
}

fn fill_random(bytes: &mut [u8]) -> Result<()> {
    getrandom::fill(bytes).map_err(|_| {
        Error::new(
            Refusal::Randomness,
            "This computer couldn't get the random bytes it needs. Try again.",
        )
    })
}

fn derive_key(input: &[u8], label: &str) -> Zeroizing<[u8; 32]> {
    let mut key = Zeroizing::new([0; 32]);
    Hkdf::<Sha256>::new(None, input)
        .expand(label.as_bytes(), key.as_mut())
        .expect("32 bytes is a valid HKDF output length");
    key
}

fn hmac(key: &[u8], parts: &[&[u8]]) -> [u8; 32] {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC accepts any key length");
    for part in parts {
        mac.update(part);
    }
    mac.finalize().into_bytes().into()
}

const CREDENTIAL_PREFIX: &str = "bpk1_";
const CREDENTIAL_BODY_TEXT_LEN: usize = 1792;
const SECRET_OFFSET: usize = KEY_ID_LEN;
const TOKEN_OFFSET: usize = SECRET_OFFSET + 32;
const PUBLIC_KEY_OFFSET: usize = TOKEN_OFFSET + 32;
const SIGNING_HASH_OFFSET: usize = PUBLIC_KEY_OFFSET + 1216;
const CHECK_OFFSET: usize = SIGNING_HASH_OFFSET + 32;
const CREDENTIAL_LEN: usize = CHECK_OFFSET + 4;

pub(crate) struct Credential {
    pub(crate) key_id: String,
    bytes: Zeroizing<Vec<u8>>,
    server_token: Zeroizing<String>,
}

impl Credential {
    pub(crate) fn parse(text: &str) -> Result<Self> {
        let text = text.trim_matches([' ', '\t', '\r', '\n']);
        let body = text.strip_prefix(CREDENTIAL_PREFIX).ok_or(Error::new(
            Refusal::Credential,
            "That isn't a Briefing Room credential (it should start with bpk1_). Copy it again from the Briefing Room app.",
        ))?;
        let malformed = || {
            Error::new(
                Refusal::Credential,
                "That credential is incomplete or has stray characters in it. Copy it again from the Briefing Room app.",
            )
        };
        if body.len() != CREDENTIAL_BODY_TEXT_LEN {
            return Err(malformed());
        }
        let mut bytes = Zeroizing::new(vec![0; CREDENTIAL_LEN]);
        let size = URL_SAFE_NO_PAD
            .decode_slice(body, bytes.as_mut_slice())
            .map_err(|_| malformed())?;
        if size != CREDENTIAL_LEN {
            return Err(malformed());
        }
        Self::from_bytes(bytes)
    }

    fn from_bytes(bytes: Zeroizing<Vec<u8>>) -> Result<Self> {
        let damaged = || {
            Error::new(
                Refusal::Credential,
                "That credential is damaged. Copy it again from the Briefing Room app.",
            )
        };
        if bytes.len() != CREDENTIAL_LEN {
            return Err(damaged());
        }
        let mut digest = Sha256::new();
        digest.update(CREDENTIAL_PREFIX.as_bytes());
        digest.update(&bytes[..CHECK_OFFSET]);
        let check = digest.finalize();
        if !bool::from(bytes[CHECK_OFFSET..].ct_eq(&check[..4])) {
            return Err(damaged());
        }
        let key_id = std::str::from_utf8(&bytes[..KEY_ID_LEN]).map_err(|_| damaged())?;
        if !is_key_id(key_id)
            || !briefingprotocol::check_public_key(&bytes[PUBLIC_KEY_OFFSET..SIGNING_HASH_OFFSET])
        {
            return Err(damaged());
        }
        let mut server_token = Zeroizing::new(String::with_capacity(47));
        server_token.push_str("bpa_");
        URL_SAFE_NO_PAD.encode_string(&bytes[TOKEN_OFFSET..PUBLIC_KEY_OFFSET], &mut server_token);
        Ok(Self {
            key_id: key_id.to_owned(),
            bytes,
            server_token,
        })
    }

    pub(crate) fn to_text(&self) -> Zeroizing<String> {
        let mut text = Zeroizing::new(String::with_capacity(
            CREDENTIAL_PREFIX.len() + CREDENTIAL_BODY_TEXT_LEN,
        ));
        text.push_str(CREDENTIAL_PREFIX);
        URL_SAFE_NO_PAD.encode_string(&*self.bytes, &mut text);
        text
    }

    pub(crate) fn server_token(&self) -> &str {
        self.server_token.as_str()
    }

    fn secret(&self) -> &[u8] {
        &self.bytes[SECRET_OFFSET..TOKEN_OFFSET]
    }

    fn inbox_public_key(&self) -> &[u8] {
        &self.bytes[PUBLIC_KEY_OFFSET..SIGNING_HASH_OFFSET]
    }
}

pub(crate) struct BriefKeys<'a> {
    key_id: &'a str,
    brief_id: &'a str,
    brief_key: Zeroizing<[u8; 32]>,
}

fn derived_brief_key(secret: &[u8], brief_id: &str) -> Zeroizing<[u8; 32]> {
    derive_key(secret, &format!("briefingprotocol/v1/brief/{brief_id}"))
}

pub(crate) fn brief_keys<'a>(
    credential: &'a Credential,
    brief_id: &'a str,
) -> Result<BriefKeys<'a>> {
    check_ids(&credential.key_id, brief_id)?;
    Ok(BriefKeys {
        key_id: &credential.key_id,
        brief_id,
        brief_key: derived_brief_key(credential.secret(), brief_id),
    })
}

const SENDER_LABEL: &str = "briefingprotocol/v1/sender";
const RECORD_VERSION: u8 = 1;
const HEADER_LEN: usize = 2 + KEY_ID_LEN + BRIEF_ID_LEN;
const NONCE_LEN: usize = 12;
const GCM_TAG_LEN: usize = 16;
const SENDER_TAG_LEN: usize = 32;
const BRIEF_NONCE_OFFSET: usize = HEADER_LEN + 1120 + 32 + GCM_TAG_LEN;
const BRIEF_OVERHEAD: usize = BRIEF_NONCE_OFFSET + NONCE_LEN + GCM_TAG_LEN + SENDER_TAG_LEN;
const SIMPLE_OVERHEAD: usize = HEADER_LEN + NONCE_LEN + GCM_TAG_LEN;
pub(crate) const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u8)]
pub(crate) enum RecordType {
    Brief = 1,
    Image = 2,
    Answer = 3,
    Outcome = 4,
    Cancellation = 5,
}

impl RecordType {
    pub(crate) fn cap(self) -> usize {
        match self {
            Self::Brief => 4 * 1024 * 1024,
            Self::Image => MAX_IMAGE_BYTES + SIMPLE_OVERHEAD,
            Self::Answer => 256 * 1024,
            Self::Outcome => 16 * 1024,
            Self::Cancellation => 4 * 1024,
        }
    }

    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Brief => "brief",
            Self::Image => "image",
            Self::Answer => "answer",
            Self::Outcome => "outcome",
            Self::Cancellation => "cancellation",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Brief => "briefingprotocol/v1/content",
            Self::Image => "briefingprotocol/v1/image",
            Self::Answer => "briefingprotocol/v1/answer",
            Self::Outcome => "briefingprotocol/v1/outcome",
            Self::Cancellation => "briefingprotocol/v1/cancellation",
        }
    }

    fn hold_to_cap(self, len: usize) -> Result<()> {
        if len > self.cap() {
            return Err(Error::new(
                Refusal::Size,
                "That record is over its size cap.",
            ));
        }
        Ok(())
    }
}

pub(crate) fn record_hash(record: &[u8]) -> [u8; 32] {
    Sha256::digest(record).into()
}

fn header(record_type: RecordType, keys: &BriefKeys<'_>) -> Vec<u8> {
    [
        &[RECORD_VERSION, record_type as u8][..],
        keys.key_id.as_bytes(),
        keys.brief_id.as_bytes(),
    ]
    .concat()
}

fn check_header(
    record: &[u8],
    record_type: RecordType,
    keys: &BriefKeys<'_>,
    minimum: usize,
) -> Result<()> {
    record_type.hold_to_cap(record.len())?;
    let brief = record_type == RecordType::Brief;
    let short = || Error::new(Refusal::Malformed, "That record is too short.");
    if record.first().is_some_and(|byte| *byte != RECORD_VERSION) {
        return Err(Error::new(Refusal::Version, "That record has an unknown version.").at(1));
    }
    if record.len() < HEADER_LEN {
        return Err(short().at(if brief { 1 } else { 2 }));
    }
    if record[1] != record_type as u8 {
        return Err(
            Error::new(Refusal::Type, "That record is not the type requested.").at(if brief {
                2
            } else {
                3
            }),
        );
    }
    if &record[2..2 + KEY_ID_LEN] != keys.key_id.as_bytes() {
        return Err(Error::new(
            Refusal::KeyId,
            "That record names another environment's key.",
        )
        .at(if brief { 2 } else { 4 }));
    }
    if &record[2 + KEY_ID_LEN..HEADER_LEN] != keys.brief_id.as_bytes() {
        return Err(
            Error::new(Refusal::BriefId, "That record belongs to another brief.").at(if brief {
                2
            } else {
                4
            }),
        );
    }
    if record.len() < minimum {
        return Err(short().at(if brief { 2 } else { 5 }));
    }
    Ok(())
}

fn seal_content(
    record_type: RecordType,
    keys: &BriefKeys<'_>,
    aad: &[u8],
    plaintext: &[u8],
) -> Result<Vec<u8>> {
    let key = derive_key(keys.brief_key.as_ref(), record_type.label());
    let mut nonce = [0; NONCE_LEN];
    fill_random(&mut nonce)?;
    let ciphertext = Aes256Gcm::new((&*key).into())
        .encrypt(
            (&nonce).into(),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| Error::new(Refusal::Size, "That record could not be encrypted."))?;
    Ok([aad, &nonce, &ciphertext].concat())
}

fn decrypt_content(
    record_type: RecordType,
    keys: &BriefKeys<'_>,
    clear: &[u8],
    sealed: &[u8],
) -> Result<Vec<u8>> {
    let key = derive_key(keys.brief_key.as_ref(), record_type.label());
    let (nonce, ciphertext) = sealed.split_at(NONCE_LEN);
    let nonce: &[u8; NONCE_LEN] = nonce.try_into().expect("fixed nonce length");
    Aes256Gcm::new((&*key).into())
        .decrypt(
            nonce.into(),
            Payload {
                msg: ciphertext,
                aad: clear,
            },
        )
        .map_err(|_| {
            let message = match record_type {
                RecordType::Brief => "That brief record does not verify: it was changed, or it was made with another key.",
                RecordType::Image => "That image record does not verify: it was changed, or it was made with another key.",
                RecordType::Answer => "That answer record does not verify: it was changed, or it was made with another key.",
                RecordType::Outcome => "That outcome record does not verify: it was changed, or it was made with another key.",
                RecordType::Cancellation => "That cancellation record does not verify: it was changed, or it was made with another key.",
            };
            Error::new(Refusal::Authentication, message)
            .at(if record_type == RecordType::Brief {
                5
            } else {
                7
            })
        })
}

pub(crate) fn seal_brief(
    credential: &Credential,
    brief_id: &str,
    plaintext: &[u8],
) -> Result<Vec<u8>> {
    RecordType::Brief.hold_to_cap(plaintext.len().saturating_add(BRIEF_OVERHEAD))?;
    let keys = brief_keys(credential, brief_id)?;
    let mut clear = header(RecordType::Brief, &keys);
    let sealed_key = briefingprotocol::seal(credential.inbox_public_key(), &clear, keys.brief_key.as_ref())
        .map_err(|error| {
            if error == "host entropy unavailable" {
                Error::new(Refusal::Randomness, "This computer couldn't get the random bytes it needs to encrypt the brief key. Try again.")
            } else {
                Error::new(Refusal::Credential, "The inbox's public key in the credential is not usable.")
            }
        })?;
    clear.extend_from_slice(&sealed_key);
    let mut record = seal_content(RecordType::Brief, &keys, &clear, plaintext)?;
    let sender = derive_key(credential.secret(), SENDER_LABEL);
    let tag = hmac(sender.as_ref(), &[&record]);
    record.extend_from_slice(&tag);
    Ok(record)
}

fn authenticate_brief<'a>(
    secret: &[u8],
    keys: &BriefKeys<'_>,
    record: &'a [u8],
) -> Result<(&'a [u8], &'a [u8])> {
    check_header(record, RecordType::Brief, keys, BRIEF_OVERHEAD)?;
    let (content, tag) = record.split_at(record.len() - SENDER_TAG_LEN);
    let sender = derive_key(secret, SENDER_LABEL);
    if !bool::from(hmac(sender.as_ref(), &[content]).ct_eq(tag)) {
        return Err(Error::new(
            Refusal::Authentication,
            "That brief record was not written by the environment it names, or it was changed.",
        )
        .at(3));
    }
    Ok(content.split_at(BRIEF_NONCE_OFFSET))
}

pub(crate) fn open_own_brief(
    credential: &Credential,
    brief_id: &str,
    record: &[u8],
) -> Result<Vec<u8>> {
    RecordType::Brief.hold_to_cap(record.len())?;
    let keys = brief_keys(credential, brief_id)?;
    let (clear, sealed) = authenticate_brief(credential.secret(), &keys, record)?;
    decrypt_content(RecordType::Brief, &keys, clear, sealed)
}

fn seal_simple(
    record_type: RecordType,
    keys: &BriefKeys<'_>,
    hash: Option<&[u8; 32]>,
    plaintext: &[u8],
) -> Result<Vec<u8>> {
    let mut clear = header(record_type, keys);
    if let Some(hash) = hash {
        clear.extend_from_slice(hash);
    }
    record_type.hold_to_cap(
        plaintext
            .len()
            .saturating_add(clear.len() + NONCE_LEN + GCM_TAG_LEN),
    )?;
    seal_content(record_type, keys, &clear, plaintext)
}

enum RecordBinding<'a> {
    None,
    Names(&'a [u8; 32]),
    #[cfg(test)]
    ListedAs(&'a str),
}

fn open_simple(
    record_type: RecordType,
    keys: &BriefKeys<'_>,
    binding: RecordBinding<'_>,
    record: &[u8],
) -> Result<Vec<u8>> {
    let nonce_offset = HEADER_LEN
        + if matches!(binding, RecordBinding::Names(_)) {
            32
        } else {
            0
        };
    check_header(
        record,
        record_type,
        keys,
        nonce_offset + NONCE_LEN + GCM_TAG_LEN,
    )?;
    match binding {
        RecordBinding::Names(hash) if !bool::from(record[HEADER_LEN..nonce_offset].ct_eq(hash)) => {
            let message = if record_type == RecordType::Answer {
                "That answer was written for a different brief record."
            } else {
                "That outcome follows a different answer record."
            };
            return Err(Error::new(Refusal::Hash, message).at(6));
        }
        #[cfg(test)]
        RecordBinding::ListedAs(hash) if hex::encode(record_hash(record)) != hash => {
            return Err(Error::new(Refusal::Hash, "That is not the image the brief lists.").at(6));
        }
        _ => {}
    }
    let (clear, sealed) = record.split_at(nonce_offset);
    decrypt_content(record_type, keys, clear, sealed)
}

pub(crate) fn seal_image(keys: &BriefKeys<'_>, image: &[u8]) -> Result<Vec<u8>> {
    seal_simple(RecordType::Image, keys, None, image)
}

pub(crate) fn open_answer(
    keys: &BriefKeys<'_>,
    record: &[u8],
    brief_hash: &[u8; 32],
) -> Result<Vec<u8>> {
    open_simple(
        RecordType::Answer,
        keys,
        RecordBinding::Names(brief_hash),
        record,
    )
}

pub(crate) fn seal_outcome(
    keys: &BriefKeys<'_>,
    answer_hash: &[u8; 32],
    plaintext: &[u8],
) -> Result<Vec<u8>> {
    seal_simple(RecordType::Outcome, keys, Some(answer_hash), plaintext)
}

pub(crate) fn open_outcome(
    keys: &BriefKeys<'_>,
    record: &[u8],
    answer_hash: &[u8; 32],
) -> Result<Vec<u8>> {
    open_simple(
        RecordType::Outcome,
        keys,
        RecordBinding::Names(answer_hash),
        record,
    )
}

pub(crate) fn seal_cancellation(keys: &BriefKeys<'_>, plaintext: &[u8]) -> Result<Vec<u8>> {
    seal_simple(RecordType::Cancellation, keys, None, plaintext)
}

pub(crate) fn open_cancellation(keys: &BriefKeys<'_>, record: &[u8]) -> Result<Vec<u8>> {
    open_simple(RecordType::Cancellation, keys, RecordBinding::None, record)
}

pub(crate) const MAX_PAIRING_SERVER_BYTES: usize = 100;
pub(crate) const MAX_PAIRING_NAME_BYTES: usize = 160;
const PAIRING_PREFIX: &str = "briefingprotocol://pair/";
const PAIRING_ID_LABEL: &[u8] = b"briefingprotocol/v1/pairing/id";
const PAIRING_CODE_LABEL: &str = "briefingprotocol/v1/pairing/code";
const PAIRING_SEAL_LABEL: &[u8] = b"briefingprotocol/v1/pairing/seal";
const PAIR_CODE_SECRET_START: usize = 2 + 32;
const PAIR_CODE_SECRET_END: usize = PAIR_CODE_SECRET_START + 16;
const SEALED_CREDENTIAL_TEXT_LEN: usize = 3307;

pub(crate) struct PairingKey {
    private_key: Zeroizing<[u8; 32]>,
    pub(crate) public_key: Vec<u8>,
}

impl PairingKey {
    pub(crate) fn generate() -> Result<Self> {
        let mut private_key = Zeroizing::new([0; 32]);
        fill_random(private_key.as_mut())?;
        Self::from_seed(private_key)
    }

    fn from_seed(private_key: Zeroizing<[u8; 32]>) -> Result<Self> {
        let public_key = briefingprotocol::xwing_public_key(private_key.as_ref())
            .map_err(|_| Error::new(Refusal::Malformed, "Could not make a one-time key."))?;
        Ok(Self {
            private_key,
            public_key,
        })
    }

    fn commitment(&self) -> [u8; 32] {
        let mut hash = Sha256::new();
        hash.update(PAIRING_ID_LABEL);
        hash.update(&self.public_key);
        hash.finalize().into()
    }
}

pub(crate) struct PairingCode {
    payload: Zeroizing<Vec<u8>>,
}

impl PairingCode {
    pub(crate) fn generate(key: &PairingKey, server: &str, name: &str) -> Result<Self> {
        let mut secret = Zeroizing::new([0; 16]);
        fill_random(secret.as_mut())?;
        Self::with_secret(key, &secret, server, name)
    }

    fn with_secret(key: &PairingKey, secret: &[u8; 16], server: &str, name: &str) -> Result<Self> {
        if server.is_empty()
            || server.len() > MAX_PAIRING_SERVER_BYTES
            || !server.bytes().all(|byte| byte.is_ascii_graphic())
            || name.is_empty()
            || name.len() > MAX_PAIRING_NAME_BYTES
        {
            return Err(Error::new(
                Refusal::Malformed,
                "The server or name does not fit a pairing link.",
            ));
        }
        let mut payload = Zeroizing::new(Vec::with_capacity(
            PAIR_CODE_SECRET_END + 4 + server.len() + name.len(),
        ));
        payload.extend_from_slice(&[1, 1]);
        payload.extend_from_slice(&key.commitment());
        payload.extend_from_slice(secret);
        for field in [server, name] {
            payload.extend_from_slice(&(field.len() as u16).to_be_bytes());
            payload.extend_from_slice(field.as_bytes());
        }
        Ok(Self { payload })
    }

    pub(crate) fn id(&self) -> String {
        format!(
            "pa_{}",
            hex::encode(&self.payload[2..PAIR_CODE_SECRET_START])
        )
    }

    pub(crate) fn link(&self) -> String {
        let mut text = String::from(PAIRING_PREFIX);
        URL_SAFE_NO_PAD.encode_string(&*self.payload, &mut text);
        text
    }

    fn info(&self) -> Zeroizing<Vec<u8>> {
        let mut info = Zeroizing::new(Vec::with_capacity(
            PAIRING_SEAL_LABEL.len() + self.payload.len(),
        ));
        info.extend_from_slice(PAIRING_SEAL_LABEL);
        info.extend_from_slice(&self.payload);
        info
    }

    fn tag(&self, sealed: &[u8]) -> [u8; 32] {
        let key = derive_key(
            &self.payload[PAIR_CODE_SECRET_START..PAIR_CODE_SECRET_END],
            PAIRING_CODE_LABEL,
        );
        hmac(key.as_ref(), &[&self.payload, sealed])
    }

    pub(crate) fn open_credential(
        self,
        key: PairingKey,
        sealed: &str,
        code_tag: &str,
    ) -> Result<Credential> {
        let malformed = || {
            Error::new(
                Refusal::Malformed,
                "What the app sent for this code is damaged and can't be decrypted.",
            )
            .at(1)
        };
        if sealed.len() != SEALED_CREDENTIAL_TEXT_LEN
            || code_tag.len() != 64
            || !code_tag
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        {
            return Err(malformed());
        }
        let sealed = URL_SAFE_NO_PAD.decode(sealed).map_err(|_| malformed())?;
        let code_tag = hex::decode(code_tag).map_err(|_| malformed())?;
        let authentication = |step| {
            Error::new(
                Refusal::Authentication,
                "What the app sent can't be decrypted with this code.",
            )
            .at(step)
        };
        if !bool::from(self.tag(&sealed).ct_eq(&code_tag)) {
            return Err(authentication(2));
        }
        let plaintext = briefingprotocol::open(key.private_key.as_ref(), &self.info(), &sealed)
            .map(Zeroizing::new)
            .map_err(|_| authentication(3))?;
        drop(key);
        Credential::from_bytes(plaintext).map_err(|_| {
            Error::new(
                Refusal::Credential,
                "What the app sent for this code isn't a valid credential.",
            )
            .at(4)
        })
    }
}

#[cfg(test)]
mod vectors;
