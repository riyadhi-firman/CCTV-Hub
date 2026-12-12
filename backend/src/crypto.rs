use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use anyhow::{bail, Context, Result};
use argon2::{
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Algorithm, Argon2, Params, Version,
};
use base64::Engine as _;
use rand::RngCore;
use sha2::{Digest, Sha256};

const NONCE_LEN: usize = 12;

pub fn hash_password_argon2id(password: &str) -> Result<String> {
    let salt = SaltString::generate(&mut rand::thread_rng());
    let params = Params::new(19_456, 2, 1, None)
        .map_err(|e| anyhow::anyhow!("Invalid Argon2id params: {e}"))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let hash = argon2
        .hash_password(password.as_bytes(), &salt)
        .map_err(|e| anyhow::anyhow!("Argon2id hashing failed: {e}"))?;
    Ok(hash.to_string())
}

pub fn verify_password_argon2id(password: &str, encoded_hash: &str) -> Result<bool> {
    let parsed = PasswordHash::new(encoded_hash)
        .map_err(|e| anyhow::anyhow!("Invalid stored password hash: {e}"))?;
    Ok(Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok())
}

pub fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

/// Encrypts device credentials using AES-256-GCM with a fresh random 96-bit nonce.
/// Output format: base64(nonce[12] || ciphertext || tag[16]).
pub fn encrypt_device_secret(key: &[u8; 32], plaintext: &str) -> Result<String> {
    let cipher = Aes256Gcm::new_from_slice(key).context("Failed to initialize AES-256-GCM")?;
    let mut nonce_bytes = [0u8; NONCE_LEN];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .map_err(|e| anyhow::anyhow!("AES-256-GCM encryption failed: {e}"))?;

    let mut payload = Vec::with_capacity(NONCE_LEN + ciphertext.len());
    payload.extend_from_slice(&nonce_bytes);
    payload.extend_from_slice(&ciphertext);
    Ok(base64::engine::general_purpose::STANDARD.encode(payload))
}

pub fn decrypt_device_secret(key: &[u8; 32], encoded: &str) -> Result<String> {
    let payload = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .context("Invalid encrypted credential payload")?;
    if payload.len() <= NONCE_LEN {
        bail!("Encrypted credential payload is truncated");
    }
    let (nonce_bytes, ciphertext) = payload.split_at(NONCE_LEN);
    let cipher = Aes256Gcm::new_from_slice(key).context("Failed to initialize AES-256-GCM")?;
    let nonce = Nonce::from_slice(nonce_bytes);
    let plaintext = cipher
        .decrypt(nonce, ciphertext)
        .map_err(|_| anyhow::anyhow!("Failed to decrypt device credential"))?;
    String::from_utf8(plaintext).context("Decrypted credential is not valid UTF-8")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn argon2id_roundtrip() {
        let hash = hash_password_argon2id("SuperStrongPass!99").expect("hash should succeed");
        assert!(hash.starts_with("$argon2id$"));
        assert!(verify_password_argon2id("SuperStrongPass!99", &hash).expect("verify"));
        assert!(!verify_password_argon2id("WrongPass", &hash).expect("verify"));
    }

    #[test]
    fn aes_256_gcm_roundtrip_and_unique_nonces() {
        let key = [0x42u8; 32];
        let secret = "DVR_Admin#2026";
        let c1 = encrypt_device_secret(&key, secret).expect("encrypt 1");
        let c2 = encrypt_device_secret(&key, secret).expect("encrypt 2");
        assert_ne!(c1, c2, "each encryption must use a fresh random nonce");
        assert_eq!(decrypt_device_secret(&key, &c1).expect("decrypt 1"), secret);
        assert_eq!(decrypt_device_secret(&key, &c2).expect("decrypt 2"), secret);
    }

    #[test]
    fn aes_256_gcm_rejects_tampered_ciphertext() {
        let key = [0x11u8; 32];
        let mut raw = base64::engine::general_purpose::STANDARD
            .decode(encrypt_device_secret(&key, "secret").expect("encrypt"))
            .expect("decode");
        let last = raw.len() - 1;
        raw[last] ^= 0xFF;
        let tampered = base64::engine::general_purpose::STANDARD.encode(raw);
        assert!(decrypt_device_secret(&key, &tampered).is_err());
    }
}
