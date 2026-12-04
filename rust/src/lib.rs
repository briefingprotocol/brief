//! Single-shot X-Wing HPKE in base mode with HKDF-SHA256, AES-256-GCM and empty AAD.
use chacha20::ChaCha20Rng;
use hpke::{
    Deserializable, Kem, OpModeR, OpModeS, Serializable, aead::AesGcm256, kdf::HkdfSha256,
    rand_core::SeedableRng,
};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

// Keep all four operations on the suite compared with CryptoKit in xwing-kem.json.
type XWing = hpke::kem::XWingRejectNonContrib;
type PrivateKey = <XWing as Kem>::PrivateKey;
type PublicKey = <XWing as Kem>::PublicKey;
type Encapsulation = <XWing as Kem>::EncappedKey;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn xwing_public_key(seed: &[u8]) -> Result<Vec<u8>, String> {
    let key = PrivateKey::from_bytes(seed).map_err(|e| e.to_string())?;
    Ok(XWing::sk_to_pk(&key).to_bytes().to_vec())
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn check_public_key(bytes: &[u8]) -> bool {
    PublicKey::from_bytes(bytes).is_ok()
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn seal(public_key: &[u8], info: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, String> {
    seal_with_entropy(public_key, info, plaintext, getrandom::fill)
}

fn seal_with_entropy(
    public_key: &[u8],
    info: &[u8],
    plaintext: &[u8],
    fill: impl FnOnce(&mut [u8]) -> Result<(), getrandom::Error>,
) -> Result<Vec<u8>, String> {
    let key = PublicKey::from_bytes(public_key).map_err(|e| e.to_string())?;
    // HPKE requires an infallible RNG. Seed a new one before each seal so host failures can return.
    let mut seed = Zeroizing::new([0u8; 32]);
    fill(seed.as_mut()).map_err(|_| "host entropy unavailable")?;
    let mut rng = ChaCha20Rng::from_seed(*seed);
    let (enc, ciphertext) = hpke::single_shot_seal_with_rng::<AesGcm256, HkdfSha256, XWing>(
        &OpModeS::Base,
        &key,
        info,
        plaintext,
        &[],
        &mut rng,
    )
    .map_err(|e| e.to_string())?;
    Ok([enc.to_bytes().as_slice(), &ciphertext].concat())
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn open(seed: &[u8], info: &[u8], sealed: &[u8]) -> Result<Vec<u8>, String> {
    let (enc, ciphertext) = sealed
        .split_at_checked(Encapsulation::size())
        .ok_or("truncated encapsulation")?;
    let key = PrivateKey::from_bytes(seed).map_err(|e| e.to_string())?;
    let enc = Encapsulation::from_bytes(enc).map_err(|e| e.to_string())?;
    hpke::single_shot_open::<AesGcm256, HkdfSha256, XWing>(
        &OpModeR::Base,
        &key,
        &enc,
        info,
        ciphertext,
        &[],
    )
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seal_recovers_after_entropy_failure() {
        let seed = [0; 32];
        let pk = xwing_public_key(&seed).unwrap();
        let failed = seal_with_entropy(&pk, b"info", b"message", |_| {
            Err(getrandom::Error::UNEXPECTED)
        });
        assert_eq!(failed.unwrap_err(), "host entropy unavailable");

        let sealed = seal(&pk, b"info", b"message").unwrap();
        assert_eq!(open(&seed, b"info", &sealed).unwrap(), b"message");
    }
}
