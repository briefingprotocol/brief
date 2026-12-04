use aes_gcm::{Aes256Gcm, KeyInit, aead::Aead};
use briefingprotocol::{check_public_key, open, seal, xwing_public_key};
use hkdf::Hkdf;
use hpke::{
    Deserializable, Kem, OpModeR,
    aead::AesGcm256,
    kdf::HkdfSha256,
    kem::{XWing, XWingRejectNonContrib},
};
use serde_json::{Value, json};
use sha2::Sha256;
use std::fs;

const VECTORS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../vectors/crypto");
const KEM_VECTORS: &str = "xwing-kem.json";

fn fixture(name: &str) -> Value {
    let path = std::path::Path::new(VECTORS).join(name);
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

fn bytes(entry: &Value, field: &str) -> Vec<u8> {
    hex::decode(entry[field].as_str().unwrap()).unwrap()
}

fn decap<K: Kem>(seed: &[u8], ct: &[u8]) -> Result<Vec<u8>, hpke::HpkeError> {
    let key = K::PrivateKey::from_bytes(seed)?;
    let enc = K::EncappedKey::from_bytes(ct)?;
    Ok(K::decap(&key, None, &enc)?.0.as_slice().to_vec())
}

fn open_with_kem<K: Kem>(
    seed: &[u8],
    enc: &[u8],
    info: &[u8],
    ciphertext: &[u8],
) -> Result<Vec<u8>, hpke::HpkeError> {
    hpke::single_shot_open::<AesGcm256, HkdfSha256, K>(
        &OpModeR::Base,
        &K::PrivateKey::from_bytes(seed)?,
        &K::EncappedKey::from_bytes(enc)?,
        info,
        ciphertext,
        &[],
    )
}

#[test]
fn draft_11_appendix_c() {
    let vectors = fixture(KEM_VECTORS);
    let draft = vectors["draft"].as_array().unwrap();
    assert_eq!(draft.len(), 3);
    for v in draft {
        let seed = bytes(v, "seed");
        let pk = bytes(v, "pk");
        let ct = bytes(v, "ct");
        let ss = bytes(v, "ss");
        assert_eq!(seed, bytes(v, "sk"));
        assert_eq!(xwing_public_key(&seed).unwrap(), pk);
        assert!(check_public_key(&pk));
        assert_eq!(decap::<XWing>(&seed, &ct).unwrap(), ss);
        assert_eq!(decap::<XWingRejectNonContrib>(&seed, &ct).unwrap(), ss);

        // Only the underlying KEM exposes fixed coins. The shipping interface always draws its own.
        let ek = x_wing::EncapsulationKey::try_from(pk.as_slice()).unwrap();
        let coins = bytes(v, "eseed");
        let (actual_ct, actual_ss) =
            ek.encapsulate_deterministic(coins.as_slice().try_into().unwrap());
        assert_eq!(actual_ct.as_slice(), ct);
        assert_eq!(actual_ss.as_slice(), ss);
    }
}

#[test]
fn public_key_import_and_base_mode_seals() {
    let vectors = fixture(KEM_VECTORS);
    let seed = bytes(&vectors["draft"][0], "seed");
    let pk = xwing_public_key(&seed).unwrap();
    let info = bytes(&vectors, "info");
    let message = bytes(&vectors, "plaintext");
    let keys = vectors["publicKeys"].as_array().unwrap();
    let base_names = ["ordinary", "short", "long", "noncanonical-mlkem"];
    let encodings = recipient_encodings(&pk);
    assert_eq!(keys.len(), base_names.len() + encodings.len());
    for (case, name) in keys.iter().zip(base_names) {
        assert_eq!(case["name"], name);
    }
    for (case, (name, point)) in keys[base_names.len()..].iter().zip(encodings) {
        assert_eq!(case["name"], name);
        assert_eq!(bytes(case, "pk"), [&pk[..1184], &point].concat(), "{name}");
    }
    for case in keys {
        let public_key = bytes(case, "pk");
        assert_eq!(
            seal(&public_key, &info, &message).is_ok(),
            case["coreSeal"],
            "{}",
            case["name"]
        );
        assert_eq!(
            check_public_key(&public_key),
            case["accepted"],
            "{}",
            case["name"]
        );
    }
    for plaintext in [&message[..], &[]] {
        let wire = seal(&pk, &info, plaintext).unwrap();
        assert_eq!(open(&seed, &info, &wire).unwrap(), plaintext);
        assert_ne!(wire, seal(&pk, &info, plaintext).unwrap());
        assert!(open(&seed, b"another context", &wire).is_err());
        assert!(open(&seed, &info, &wire[..wire.len() - 1]).is_err());
        assert!(open(&seed, &info, &wire[..1119]).is_err());
    }
    assert!(xwing_public_key(&seed[..31]).is_err());
    assert!(seal(&pk[..1215], &info, &message).is_err());
    let interop = &vectors["interop"];
    assert_eq!(
        open(&seed, &info, &bytes(interop, "coreSeal")).unwrap(),
        message
    );
    assert_eq!(
        open(&seed, &info, &bytes(interop, "cryptoKitSeal")).unwrap(),
        message
    );
}

// Test-only RFC 9180 §§4, 5.1 schedule. A normal sender cannot request a specific enc.
fn fixture_seal(shared_secret: &[u8], enc: &[u8], info: &[u8], message: &[u8]) -> Vec<u8> {
    const SUITE: &[u8] = b"HPKE-v1HPKE\x64\x7a\x00\x01\x00\x02";
    let extract = |salt: &[u8], label: &[u8], ikm: &[u8]| {
        Hkdf::<Sha256>::extract(Some(salt), &[SUITE, label, ikm].concat())
    };
    let psk_id_hash = extract(&[], b"psk_id_hash", &[]).0;
    let info_hash = extract(&[], b"info_hash", info).0;
    let context = [&[0u8][..], &psk_id_hash, &info_hash].concat();
    let (_, secret) = extract(shared_secret, b"secret", &[]);
    let expand = |label: &[u8], out: &mut [u8]| {
        let len = (out.len() as u16).to_be_bytes();
        secret
            .expand_multi_info(&[&len, SUITE, label, &context], out)
            .unwrap();
    };
    let mut key = [0u8; 32];
    let mut nonce = [0u8; 12];
    expand(b"key", &mut key);
    expand(b"base_nonce", &mut nonce);
    let ciphertext = Aes256Gcm::new(&key.into())
        .encrypt(&nonce.into(), message)
        .unwrap();
    [enc, &ciphertext].concat()
}

const LOW_ORDER_NAMES: [&str; 7] = [
    "zero",
    "one",
    "order-eight-a",
    "order-eight-b",
    "p-minus-one",
    "p",
    "p-plus-one",
];

fn flip_high_bit(mut point: [u8; 32]) -> [u8; 32] {
    point[31] ^= 0x80;
    point
}

fn low_order_encodings() -> Vec<(String, [u8; 32])> {
    let points = LOW_ORDER_NAMES.into_iter().zip(
        curve25519_dalek::constants::X25519_LOW_ORDER_POINTS
            .iter()
            .map(|point| point.to_bytes()),
    );
    points
        .clone()
        .map(|(name, point)| (name.to_owned(), point))
        .chain(points.map(|(name, point)| (format!("{name}-high-bit"), flip_high_bit(point))))
        .collect()
}

fn recipient_encodings(pk: &[u8]) -> Vec<(String, [u8; 32])> {
    let mut encodings = low_order_encodings();
    encodings.push((
        "ordinary-high-bit".to_owned(),
        flip_high_bit(pk[1184..].try_into().unwrap()),
    ));
    encodings
}

fn accepted_encodings(ct: &[u8]) -> [(&'static str, [u8; 32]); 3] {
    let mut max = [0xff; 32];
    max[31] = 0x7f;
    let mut p_plus_two = max;
    p_plus_two[0] = 0xef;
    [
        ("p-plus-two", p_plus_two),
        ("two-to-255-minus-one", max),
        (
            "ordinary-high-bit",
            flip_high_bit(ct[1088..].try_into().unwrap()),
        ),
    ]
}

#[test]
fn x25519_encodings_and_authenticated_seals() {
    let vectors = fixture(KEM_VECTORS);
    let ordinary = &vectors["draft"][0];
    let seed = bytes(ordinary, "seed");
    let info = bytes(&vectors, "info");
    let message = bytes(&vectors, "plaintext");
    let control = fixture_seal(
        &bytes(ordinary, "ss"),
        &bytes(ordinary, "ct"),
        &info,
        &message,
    );
    assert_eq!(open(&seed, &info, &control).unwrap(), message);

    let ordinary_ct = bytes(ordinary, "ct");
    let low_order = vectors["lowOrder"].as_array().unwrap();
    let accepted = vectors["acceptedNoncanonical"].as_array().unwrap();
    let low_points = low_order_encodings();
    let accepted_points = accepted_encodings(&ordinary_ct);
    assert_eq!(low_order.len(), low_points.len());
    assert_eq!(accepted.len(), accepted_points.len());
    let cases = low_order
        .iter()
        .zip(low_points.iter().map(|(n, p)| (n.as_str(), *p)))
        .chain(accepted.iter().zip(accepted_points));
    for (v, (name, point)) in cases {
        assert_eq!(v["name"], name);
        let ct = bytes(v, "ct");
        assert_eq!(ct[..1088], ordinary_ct[..1088]);
        assert_eq!(&ct[1088..], point);
        assert_eq!(bytes(v, "point"), point);
        let shared_secret = decap::<XWing>(&seed, &ct);
        assert_eq!(shared_secret.is_ok(), v["xWingDecap"], "{name}");
        let shared_secret = shared_secret.unwrap();
        assert_eq!(shared_secret, bytes(v, "ss"), "{name}");
        let contributes = v["rejectNonContribDecap"].as_bool().unwrap();
        assert_eq!(
            decap::<XWingRejectNonContrib>(&seed, &ct).ok(),
            contributes.then(|| shared_secret.clone()),
            "{name}"
        );

        let wire = bytes(v, "sealed");
        assert_eq!(fixture_seal(&shared_secret, &ct, &info, &message), wire);
        // The tag must authenticate under the accepting variant before a rejection is meaningful.
        let ciphertext = &wire[ct.len()..];
        assert_eq!(
            open_with_kem::<XWing>(&seed, &ct, &info, ciphertext).unwrap(),
            message
        );
        assert_eq!(
            open_with_kem::<XWingRejectNonContrib>(&seed, &ct, &info, ciphertext).ok(),
            contributes.then(|| message.clone()),
            "{name}"
        );
        let crypto_kit_open = v["cryptoKitOpen"].as_bool().unwrap();
        let crypto_kit_decap = v["cryptoKitDecap"].as_bool().unwrap();
        assert_eq!(crypto_kit_open, crypto_kit_decap, "{}", v["name"]);
        assert_eq!(
            open(&seed, &info, &wire).ok(),
            crypto_kit_open.then(|| message.clone()),
            "{}",
            v["name"]
        );
    }
}

#[test]
fn authenticated_brief_encapsulations() {
    let keys = fixture("keys.json");
    let tampered = fixture("tampered.json");
    let env = &keys["environments"][0];
    let seed = bytes(&keys["inbox"]["encryption"], "privateKey");
    let expected = bytes(&env["briefs"][0]["briefKey"], "value");
    for (name, point) in low_order_encodings() {
        let case_name = format!("brief-low-order-{name}");
        let case = tampered["cases"]
            .as_array()
            .unwrap()
            .iter()
            .find(|case| case["name"] == case_name)
            .unwrap();
        let record = bytes(case, "record");
        let info = &record[..53];
        let enc = &record[53..1173];
        let ciphertext = &record[1173..1221];
        assert_eq!(enc[1088..], point, "{name}");
        assert_eq!(
            open_with_kem::<XWing>(&seed, enc, info, ciphertext).unwrap(),
            expected,
            "{name}"
        );
        assert!(
            open_with_kem::<XWingRejectNonContrib>(&seed, enc, info, ciphertext).is_err(),
            "{name}"
        );
    }
}

#[test]
#[ignore = "called by the brief record vector generator"]
fn print_record_shared_secrets() {
    let keys = fixture("keys.json");
    let encryption = &keys["inbox"]["encryption"];
    let seed = bytes(encryption, "privateKey");
    let pk = bytes(encryption, "publicKey");
    assert_eq!(xwing_public_key(&seed).unwrap(), pk);
    let recipient = x_wing::EncapsulationKey::try_from(pk.as_slice()).unwrap();
    let coins = bytes(&fixture(KEM_VECTORS)["draft"][0], "eseed");
    let (ordinary_ct, _) =
        recipient.encapsulate_deterministic(coins.as_slice().try_into().unwrap());

    // Keep a valid ML-KEM encapsulation for this inbox so only the X25519 verdict varies.
    let mut cases = serde_json::Map::new();
    for (name, point) in low_order_encodings() {
        let ct = [&ordinary_ct[..1088], &point].concat();
        let ss = decap::<XWing>(&seed, &ct).unwrap();
        assert!(decap::<XWingRejectNonContrib>(&seed, &ct).is_err());
        cases.insert(name, json!({"ct": hex::encode(ct), "ss": hex::encode(ss)}));
    }
    println!("RECORD_SHARED_SECRETS={}", Value::Object(cases));
}

#[test]
#[ignore = "refresh Rust-generated cases when changing xwing-kem.json"]
fn generate_fixture() {
    let mut v = fixture(KEM_VECTORS);
    let first = &v["draft"][0];
    let seed = bytes(first, "seed");
    let pk = bytes(first, "pk");
    let ct = bytes(first, "ct");
    let info = bytes(&v, "info");
    let message = bytes(&v, "plaintext");
    let mut keys = Vec::new();
    // Preserve measured third-party verdicts when refreshing Rust's fields.
    let previous = |array: &str, name: &str| {
        v[array]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["name"] == name)
            .cloned()
            .unwrap_or_else(|| json!({"name":name}))
    };
    let mut key_case = |name: &str, pk: &[u8]| {
        let mut entry = previous("publicKeys", name);
        entry["pk"] = json!(hex::encode(pk));
        entry["accepted"] = json!(check_public_key(pk));
        entry["coreSeal"] = json!(seal(pk, &info, &message).is_ok());
        keys.push(entry);
    };
    key_case("ordinary", &pk);
    key_case("short", &pk[..pk.len() - 1]);
    key_case("long", &[pk.as_slice(), &[0]].concat());
    let mut noncanonical = pk.clone();
    // The first 12-bit ML-KEM coefficient exceeds q-1.
    noncanonical[..2].fill(0xff);
    key_case("noncanonical-mlkem", &noncanonical);

    for (name, point) in recipient_encodings(&pk) {
        key_case(&name, &[&pk[..1184], &point].concat());
    }
    let enc_case = |array: &str, name: &str, point: &[u8; 32]| {
        let enc = [&ct[..1088], point].concat();
        let shared_secret = decap::<XWing>(&seed, &enc).unwrap();
        let mut entry = previous(array, name);
        entry["point"] = json!(hex::encode(point));
        entry["ct"] = json!(hex::encode(&enc));
        entry["ss"] = json!(hex::encode(&shared_secret));
        entry["sealed"] = json!(hex::encode(fixture_seal(
            &shared_secret,
            &enc,
            &info,
            &message
        )));
        entry["xWingDecap"] = json!(true);
        entry["rejectNonContribDecap"] = json!(decap::<XWingRejectNonContrib>(&seed, &enc).is_ok());
        entry
    };
    let low_order: Vec<_> = low_order_encodings()
        .iter()
        .map(|(name, point)| enc_case("lowOrder", name, point))
        .collect();
    let accepted: Vec<_> = accepted_encodings(&ct)
        .iter()
        .map(|(name, point)| enc_case("acceptedNoncanonical", name, point))
        .collect();
    v["publicKeys"] = json!(keys);
    v["lowOrder"] = json!(low_order);
    v["acceptedNoncanonical"] = json!(accepted);
    if v["interop"]["coreSeal"].is_null() {
        v["interop"]["coreSeal"] = json!(hex::encode(seal(&pk, &info, &message).unwrap()));
    }
    fs::write(
        std::path::Path::new(VECTORS).join(KEM_VECTORS),
        format!("{}\n", serde_json::to_string_pretty(&v).unwrap()),
    )
    .unwrap();
}
