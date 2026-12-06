use super::*;
use serde_json::Value;

const KEYS: &str = include_str!("../../vectors/crypto/keys.json");
const RECORDS: &str = include_str!("../../vectors/crypto/records.json");
const TAMPERED: &str = include_str!("../../vectors/crypto/tampered.json");
const PAIRING: &str = include_str!("../../vectors/crypto/pairing.json");
const SWIFT: &str = include_str!("../../vectors/crypto/from-swift.json");

fn json(text: &str) -> Value {
    serde_json::from_str(text).unwrap()
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap()
}

fn bytes(value: &Value) -> Vec<u8> {
    hex::decode(text(value)).unwrap()
}

fn fixed<const N: usize>(value: &Value) -> [u8; N] {
    bytes(value).try_into().unwrap()
}

fn cases(value: &Value) -> &[Value] {
    value.as_array().unwrap()
}

fn credential(environment: &Value) -> Credential {
    Credential::parse(text(&environment["credential"]["text"])).unwrap()
}

fn environment<'a>(keys: &'a Value, key_id: &str) -> &'a Value {
    cases(&keys["environments"])
        .iter()
        .find(|environment| environment["keyId"] == key_id)
        .unwrap()
}

#[test]
fn published_credentials_and_environment_key_derivations() {
    let vectors = json(KEYS);
    for environment in cases(&vectors["environments"]) {
        let credential = credential(environment);
        let credential_text = text(&environment["credential"]["text"]);
        assert_eq!(credential.key_id, text(&environment["keyId"]));
        assert_eq!(credential.secret(), bytes(&environment["secret"]["value"]));
        assert_eq!(
            credential.server_token(),
            text(&environment["serverToken"]["text"])
        );
        assert_eq!(
            hex::encode(record_hash(credential.server_token().as_bytes())),
            text(&environment["serverToken"]["hash"])
        );
        assert_eq!(
            credential.inbox_public_key(),
            bytes(&vectors["inbox"]["encryption"]["publicKey"])
        );
        assert_eq!(
            &credential.bytes[SIGNING_HASH_OFFSET..CHECK_OFFSET],
            bytes(&vectors["inbox"]["signing"]["publicKeyHash"])
        );
        assert_eq!(*credential.to_text(), credential_text);
        assert_eq!(
            *Credential::parse(&format!(" \t{credential_text}\r\n"))
                .unwrap()
                .to_text(),
            credential_text
        );
        assert!(Credential::parse(&format!("\u{feff}{credential_text}")).is_err());
        assert_eq!(
            derive_key(credential.secret(), SENDER_LABEL).as_ref(),
            bytes(&environment["senderKey"]["value"])
        );

        for brief in cases(&environment["briefs"]) {
            let keys = brief_keys(&credential, text(&brief["briefId"])).unwrap();
            assert_eq!(keys.brief_key.as_ref(), bytes(&brief["briefKey"]["value"]));
            for (record_type, field) in [
                (RecordType::Brief, "contentKey"),
                (RecordType::Image, "imageKey"),
                (RecordType::Answer, "answerKey"),
                (RecordType::Outcome, "outcomeKey"),
                (RecordType::Cancellation, "cancellationKey"),
            ] {
                assert_eq!(
                    derive_key(keys.brief_key.as_ref(), record_type.label()).as_ref(),
                    bytes(&brief[field]["value"]),
                    "{field}",
                );
            }
        }
    }
    for vector in cases(&vectors["acceptedCredentials"]) {
        assert!(
            Credential::parse(text(&vector["text"])).is_ok(),
            "{}",
            vector["case"]
        );
    }
    for vector in cases(&vectors["refusedCredentials"]) {
        let err = Credential::parse(text(&vector["text"]))
            .err()
            .expect("accepted a refused credential");
        assert_eq!(err.refusal, Refusal::Credential, "{}", vector["case"]);
    }
}

fn phone_open_brief<'a>(
    keys: &'a Value,
    key_id: &'a str,
    brief_id: &'a str,
    record: &[u8],
) -> Result<(BriefKeys<'a>, Vec<u8>)> {
    let root = Zeroizing::new(fixed::<32>(&keys["root"]));
    let secret = derive_key(
        root.as_ref(),
        &format!("briefingprotocol/v1/environment/{key_id}"),
    );
    let mut keys = BriefKeys {
        key_id,
        brief_id,
        brief_key: Zeroizing::new([0; 32]),
    };
    let (clear, content) = authenticate_brief(secret.as_ref(), &keys, record)?;
    let seed = derive_key(root.as_ref(), "briefingprotocol/v1/inbox/x-wing");
    let brief_key = Zeroizing::new(
        briefingprotocol::open(seed.as_ref(), &clear[..HEADER_LEN], &clear[HEADER_LEN..])
            .map_err(|_| Error::new(Refusal::Authentication, "HPKE failed.").at(4))?,
    );
    keys.brief_key.copy_from_slice(&brief_key);
    let plaintext = decrypt_content(RecordType::Brief, &keys, clear, content)?;
    Ok((keys, plaintext))
}

fn open_record_set(records: &Value, key_vectors: &Value) {
    let key_id = text(&records["keyId"]);
    let brief_id = text(&records["briefId"]);
    let credential = credential(environment(key_vectors, key_id));
    let agent_keys = brief_keys(&credential, brief_id).unwrap();
    let brief = bytes(&records["brief"]["record"]);
    let answer = bytes(&records["answer"]["record"]);
    let brief_hash = record_hash(&brief);
    let answer_hash = record_hash(&answer);
    let content = bytes(&records["brief"]["plaintext"]);
    let (phone_keys, phone_content) =
        phone_open_brief(key_vectors, key_id, brief_id, &brief).unwrap();
    assert_eq!(phone_content, content);
    assert_eq!(phone_keys.brief_key.as_ref(), agent_keys.brief_key.as_ref());

    let listed_hash =
        json(std::str::from_utf8(&content).unwrap())["points"][0]["images"][0]["sha256"]
            .as_str()
            .unwrap()
            .to_owned();
    let image = open_simple(
        RecordType::Image,
        &phone_keys,
        RecordBinding::ListedAs(&listed_hash),
        &bytes(&records["image"]["record"]),
    );
    assert_eq!(image.unwrap(), bytes(&records["image"]["plaintext"]));
    assert_eq!(
        open_own_brief(&credential, brief_id, &brief).unwrap(),
        content
    );
    assert_eq!(
        open_answer(&agent_keys, &answer, &brief_hash).unwrap(),
        bytes(&records["answer"]["plaintext"])
    );
    assert_eq!(
        open_outcome(
            &agent_keys,
            &bytes(&records["outcome"]["record"]),
            &answer_hash
        )
        .unwrap(),
        bytes(&records["outcome"]["plaintext"]),
    );
    for name in ["cancellation", "cancellationWithoutReason"] {
        assert_eq!(
            open_cancellation(&agent_keys, &bytes(&records[name]["record"])).unwrap(),
            bytes(&records[name]["plaintext"])
        );
    }

    for name in [
        "brief",
        "image",
        "answer",
        "outcome",
        "cancellation",
        "cancellationWithoutReason",
    ] {
        let entry = &records[name];
        assert_eq!(
            hex::encode(record_hash(&bytes(&entry["record"]))),
            text(&entry["sha256"]),
            "{name}"
        );
        let parts = &entry["parts"];
        if !parts.is_null() {
            let key = fixed::<32>(&entry["key"]);
            let nonce = fixed::<12>(&parts["nonce"]);
            let cipher = Aes256Gcm::new((&key).into())
                .encrypt(
                    (&nonce).into(),
                    Payload {
                        msg: &bytes(&entry["plaintext"]),
                        aad: &bytes(&entry["additionalData"]),
                    },
                )
                .unwrap();
            assert_eq!(
                cipher,
                [bytes(&parts["ciphertext"]), bytes(&parts["gcmTag"])].concat(),
                "{name}"
            );
        }
    }
}

#[test]
fn published_records_from_node_and_cryptokit() {
    let keys = json(KEYS);
    let records = json(RECORDS);
    open_record_set(&records, &keys);
    open_record_set(&json(SWIFT), &keys);

    let device = &records["deviceOnly"];
    let key_id = text(&records["keyId"]);
    let brief_id = text(&records["briefId"]);
    let record = bytes(&device["brief"]["record"]);
    let credential = credential(environment(&keys, key_id));
    assert_eq!(
        open_own_brief(&credential, brief_id, &record)
            .unwrap_err()
            .refusal,
        Refusal::Authentication
    );
    let (device_keys, plaintext) = phone_open_brief(&keys, key_id, brief_id, &record).unwrap();
    assert_eq!(plaintext, bytes(&device["brief"]["plaintext"]));
    assert_eq!(
        device_keys.brief_key.as_ref(),
        bytes(&device["brief"]["briefKey"])
    );
    assert_eq!(
        open_answer(
            &device_keys,
            &bytes(&device["answer"]["record"]),
            &record_hash(&record)
        )
        .unwrap(),
        bytes(&device["answer"]["plaintext"]),
    );
    assert_eq!(
        open_simple(
            RecordType::Image,
            &device_keys,
            RecordBinding::ListedAs(text(&device["image"]["sha256"])),
            &bytes(&device["image"]["record"]),
        )
        .unwrap(),
        bytes(&device["image"]["plaintext"]),
    );
}

#[test]
fn writers_bind_native_records_to_the_same_keys_as_the_phone() {
    let vectors = json(KEYS);
    let env = &vectors["environments"][0];
    let credential = credential(env);
    let brief_id = new_brief_id().unwrap();
    let records = json(RECORDS);
    let content = bytes(&records["brief"]["plaintext"]);
    let agent_keys = brief_keys(&credential, &brief_id).unwrap();

    let brief = seal_brief(&credential, &brief_id, &content).unwrap();
    let (phone_keys, plaintext) =
        phone_open_brief(&vectors, &credential.key_id, &brief_id, &brief).unwrap();
    assert_eq!(plaintext, content);
    assert_eq!(phone_keys.brief_key.as_ref(), agent_keys.brief_key.as_ref());

    let image_bytes = bytes(&records["image"]["plaintext"]);
    let image = seal_image(&agent_keys, &image_bytes).unwrap();
    let listed_hash = hex::encode(record_hash(&image));
    assert_eq!(
        open_simple(
            RecordType::Image,
            &phone_keys,
            RecordBinding::ListedAs(&listed_hash),
            &image
        )
        .unwrap(),
        image_bytes,
    );

    let answer = seal_simple(
        RecordType::Answer,
        &phone_keys,
        Some(&record_hash(&brief)),
        b"answer",
    )
    .unwrap();
    let answer_hash = record_hash(&answer);
    assert_eq!(
        open_answer(&agent_keys, &answer, &record_hash(&brief)).unwrap(),
        b"answer"
    );
    let outcome = seal_outcome(&agent_keys, &answer_hash, b"outcome").unwrap();
    assert_eq!(
        open_outcome(&phone_keys, &outcome, &answer_hash).unwrap(),
        b"outcome"
    );
    let cancellation = seal_cancellation(&agent_keys, b"cancellation").unwrap();
    assert_eq!(
        open_cancellation(&phone_keys, &cancellation).unwrap(),
        b"cancellation"
    );
}

#[test]
fn size_cap_precedes_version_and_version_precedes_length() {
    let keys = json(KEYS);
    let credential = credential(&keys["environments"][0]);
    let brief_id = text(&keys["environments"][0]["briefs"][0]["briefId"]);
    let keys = brief_keys(&credential, brief_id).unwrap();
    for record_type in [
        RecordType::Brief,
        RecordType::Image,
        RecordType::Answer,
        RecordType::Outcome,
        RecordType::Cancellation,
    ] {
        let minimum = if record_type == RecordType::Brief {
            BRIEF_OVERHEAD
        } else {
            SIMPLE_OVERHEAD
        };
        let record = vec![2; record_type.cap() + 1];
        assert_eq!(
            check_header(&record, record_type, &keys, minimum)
                .unwrap_err()
                .refusal,
            Refusal::Size
        );
        assert_eq!(
            check_header(&[2], record_type, &keys, minimum)
                .unwrap_err()
                .refusal,
            Refusal::Version
        );
        assert_eq!(
            check_header(&[], record_type, &keys, minimum)
                .unwrap_err()
                .refusal,
            Refusal::Malformed
        );
    }
}

fn pairing_link<'a>(vectors: &'a Value, seal: &Value) -> &'a Value {
    cases(&vectors["links"])
        .iter()
        .find(|link| link["case"] == seal["link"])
        .unwrap()
}

fn pairing_code(vector: &Value) -> (PairingKey, PairingCode) {
    let key =
        PairingKey::from_seed(Zeroizing::new(fixed(&vector["oneTimeKey"]["privateKey"]))).unwrap();
    let code = PairingCode::with_secret(
        &key,
        &fixed(&vector["codeSecret"]),
        text(&vector["server"]),
        text(&vector["name"]),
    )
    .unwrap();
    (key, code)
}

#[test]
fn published_pairing_links_and_seals() {
    let pairing = json(PAIRING);
    let swift = json(SWIFT);
    for link in cases(&pairing["links"]) {
        let (key, code) = pairing_code(link);
        assert_eq!(key.public_key, bytes(&link["oneTimeKey"]["publicKey"]));
        assert_eq!(code.payload.as_slice(), bytes(&link["payload"]));
        assert_eq!(code.info().as_slice(), bytes(&link["sealInfo"]));
        assert_eq!(code.link(), text(&link["text"]));
        assert_eq!(code.id(), text(&link["pairingId"]["text"]));
    }
    for seal in cases(&pairing["seals"])
        .iter()
        .chain(std::iter::once(&swift["pairing"]))
    {
        let (key, code) = pairing_code(pairing_link(&pairing, seal));
        assert_eq!(code.info().as_slice(), bytes(&seal["info"]));
        let credential = code
            .open_credential(key, text(&seal["sealedCredential"]), text(&seal["codeTag"]))
            .unwrap();
        assert_eq!(credential.bytes.as_slice(), bytes(&seal["plaintext"]));
    }
    for seal in cases(&pairing["refusedSeals"]) {
        let (key, code) = pairing_code(pairing_link(&pairing, seal));
        let error = code
            .open_credential(key, text(&seal["sealedCredential"]), text(&seal["codeTag"]))
            .err()
            .expect("accepted a refused pairing seal");
        assert_eq!(
            error.refusal.to_string(),
            text(&seal["refusal"]),
            "{}",
            seal["case"]
        );
    }
}

#[test]
fn rejects_all_published_tampered_records() {
    use crate::plaintext::{read_cancellation, read_content, read_outcome, read_response};

    let keys = json(KEYS);
    let records = json(RECORDS);
    let content = read_content(&bytes(&records["brief"]["plaintext"])).unwrap();
    for vector in cases(&json(TAMPERED)["cases"]) {
        let name = text(&vector["name"]);
        let key_id = text(&vector["keyId"]);
        let brief_id = text(&vector["briefId"]);
        let credential = credential(environment(&keys, key_id));
        let agent_keys = brief_keys(&credential, brief_id).unwrap();
        let record = bytes(&vector["record"]);
        let record_type = text(&vector["type"]);
        let plaintext_case = text(&vector["why"]).contains("A reader refuses a plaintext");
        for reader in cases(&vector["readBy"]) {
            let received = match record_type {
                "brief" if reader == "device" => {
                    phone_open_brief(&keys, key_id, brief_id, &record).map(|(_, bytes)| bytes)
                }
                "brief" => open_own_brief(&credential, brief_id, &record),
                "image" => open_simple(
                    RecordType::Image,
                    &agent_keys,
                    RecordBinding::ListedAs(text(&vector["sha256"])),
                    &record,
                ),
                "answer" => open_answer(&agent_keys, &record, &fixed(&vector["namedHash"])),
                "outcome" => open_outcome(&agent_keys, &record, &fixed(&vector["namedHash"])),
                "cancellation" => open_cancellation(&agent_keys, &record),
                _ => panic!("unknown record type in vector {name}"),
            };
            if plaintext_case {
                let plaintext = received.unwrap_or_else(|err| {
                    panic!("{name}: should pass authentication before plaintext checks: {err}")
                });
                let rejected = match record_type {
                    "brief" => read_content(&plaintext).is_err(),
                    "answer" => read_response(&plaintext, &content).is_err(),
                    "outcome" => read_outcome(&plaintext).is_err(),
                    "cancellation" => read_cancellation(&plaintext).is_err(),
                    _ => panic!("unknown plaintext type in vector {name}"),
                };
                assert!(rejected, "{name}: accepted invalid plaintext");
            } else {
                let err = received
                    .err()
                    .unwrap_or_else(|| panic!("{name}: {reader} accepted a tampered record"));
                if let Some(refusal) = vector["refusal"].as_str() {
                    assert_eq!(err.refusal.to_string(), refusal, "{name}, {reader}");
                    assert_eq!(
                        u64::from(err.step),
                        vector["step"].as_u64().unwrap(),
                        "{name}, {reader}"
                    );
                }
            }
        }
    }
}
