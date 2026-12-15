use aes_gcm::{aead::Aead, Aes256Gcm, KeyInit};
use anyhow::{anyhow, ensure, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub const LIMIT: u64 = 1 << 30;
pub const CHUNK: usize = 4 << 20;
pub const MANIFEST_LIMIT: usize = 256 << 10;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize, clap::ValueEnum)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Copy,
    Paste,
    Save,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize, clap::ValueEnum)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Text,
    Image,
    File,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Item {
    pub kind: Kind,
    pub name: String,
    pub mime: String,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Manifest {
    #[serde(skip)]
    pub focus: Option<Uuid>,
    pub id: Uuid,
    pub action: Action,
    #[serde(default)]
    pub paste_session: Option<Uuid>,
    pub folder: Option<String>,
    pub items: Vec<Item>,
    #[serde(default)]
    pub enter_after_paste: bool,
    #[serde(default)]
    pub select_all_before_paste: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Create {
    pub id: Uuid,
    pub action: Action,
    pub bytes: u64,
    pub manifest: String,
    pub paste_session: Option<Uuid>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Transfer {
    #[serde(flatten)]
    pub create: Create,
    pub pair_id: Uuid,
    pub state: String,
    pub parts: Vec<u32>,
    pub signature: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Outcome {
    pub state: String,
    pub signature: String,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Invite {
    pub version: u8,
    pub url: String,
    pub pair_id: Uuid,
    pub token: String,
    pub key: String,
    pub expires_at: u64,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct PairGrant {
    pub pair_id: Uuid,
    pub token: String,
    pub expires_at: u64,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Enrollment {
    pub receiver_id: Uuid,
    pub token: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Presence {
    pub session: Option<Uuid>,
    pub folders: Vec<String>,
}

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
pub fn random_secret() -> String {
    let mut bytes = [0; 32];
    OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}
pub fn decode(input: &str) -> Result<Vec<u8>> {
    Ok(URL_SAFE_NO_PAD.decode(input)?)
}
pub fn encode(input: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(input)
}

pub fn parse_id(raw: &str) -> Result<Uuid> {
    let id = Uuid::parse_str(raw)?;
    ensure!(
        id.get_version_num() == 4
            && id.get_variant() == uuid::Variant::RFC4122
            && id.to_string() == raw,
        "expected a canonical UUIDv4"
    );
    Ok(id)
}
pub fn parts(bytes: u64) -> u32 {
    bytes.div_ceil(CHUNK as u64) as u32
}
pub fn part_size(bytes: u64, index: u32) -> Result<usize> {
    ensure!(index > 0 && index <= parts(bytes), "invalid chunk index");
    let remaining = bytes - u64::from(index - 1) * CHUNK as u64;
    Ok(remaining.min(CHUNK as u64) as usize)
}
pub fn key_for(pair: &str, id: Uuid, label: &[u8]) -> Result<[u8; 32]> {
    let pair = zeroize::Zeroizing::new(decode(pair)?);
    ensure!(pair.len() == 32, "invalid pair key");
    let mut key = [0; 32];
    Hkdf::<Sha256>::new(Some(id.as_bytes()), &pair)
        .expand(label, &mut key)
        .map_err(|_| anyhow!("invalid key length"))?;
    Ok(key)
}
pub fn decrypt(pair: &str, id: Uuid, index: u32, body: &[u8]) -> Result<Vec<u8>> {
    let key = zeroize::Zeroizing::new(key_for(pair, id, b"remote-send/v1/payload")?);
    let mut nonce = [0; 12];
    nonce[8..].copy_from_slice(&index.to_be_bytes());
    Aes256Gcm::new((&*key).into())
        .decrypt((&nonce).into(), body)
        .map_err(|_| anyhow!("invalid ciphertext"))
}
pub fn sign(pair: &str, id: Uuid, state: &str) -> Result<Outcome> {
    let key = zeroize::Zeroizing::new(key_for(pair, id, b"remote-send/v1/result")?);
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(&*key)?;
    mac.update(format!("{id}\n{state}").as_bytes());
    Ok(Outcome {
        state: state.into(),
        signature: encode(&mac.finalize().into_bytes()),
    })
}

pub fn valid_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|end| {
            matches!(
                end,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    });
    !reserved
        && !name.is_empty()
        && name.len() <= 240
        && name != "."
        && name != ".."
        && !name.ends_with([' ', '.'])
        && !name
            .chars()
            .any(|c| c.is_control() || "/\\:<>*?|\"".contains(c))
}
pub fn valid_alias(alias: &str) -> bool {
    !alias.is_empty()
        && alias.len() <= 80
        && alias
            .chars()
            .all(|c| c.is_alphanumeric() || " _-".contains(c))
}

pub fn validate_create(create: &Create) -> Result<()> {
    parse_id(&create.id.to_string())?;
    ensure!(create.bytes <= LIMIT, "transfer exceeds byte limit");
    ensure!(
        create.manifest.len() <= MANIFEST_LIMIT * 2,
        "manifest too large"
    );
    let ciphertext = decode(&create.manifest)?;
    ensure!(
        (16..=MANIFEST_LIMIT + 16).contains(&ciphertext.len()),
        "invalid encrypted manifest size"
    );
    ensure!(
        (create.action == Action::Paste) == create.paste_session.is_some(),
        "invalid paste session"
    );
    if let Some(session) = create.paste_session {
        parse_id(&session.to_string())?;
    }
    Ok(())
}

pub fn manifest(transfer: &Create, pair: &str) -> Result<Manifest> {
    validate_create(transfer)?;
    let clear =
        zeroize::Zeroizing::new(decrypt(pair, transfer.id, 0, &decode(&transfer.manifest)?)?);
    // A distinct inner action makes an old receiver reject guarded text
    // instead of silently falling back to an ordinary paste.
    let mut value: serde_json::Value = serde_json::from_slice(&clear)?;
    let focus = if value["action"] == "dictate" {
        ensure!(transfer.action == Action::Paste && value["paste_session"].is_string());
        let id = parse_id(
            value["focus"]
                .as_str()
                .ok_or_else(|| anyhow!("missing focus lease"))?,
        )?;
        value["action"] = "paste".into();
        Some(id)
    } else {
        ensure!(value["focus"].is_null());
        None
    };
    let mut manifest: Manifest = serde_json::from_value(value)?;
    if let Some(id) = focus {
        ensure!(
            manifest.items.len() == 1
                && manifest.items[0].kind == Kind::Text
                && !manifest.select_all_before_paste
                && (1..=1_048_576).contains(&transfer.bytes)
        );
        manifest.focus = Some(id);
    }
    ensure!(
        manifest.id == transfer.id
            && manifest.action == transfer.action
            && (manifest.paste_session.is_none()
                || manifest.paste_session == transfer.paste_session),
        "encrypted metadata mismatch"
    );
    ensure!(
        !manifest.items.is_empty() && manifest.items.len() <= 256,
        "invalid item count"
    );
    ensure!(
        (manifest.action == Action::Save) == manifest.folder.is_some(),
        "invalid folder"
    );
    ensure!(
        manifest.folder.as_deref().is_none_or(valid_alias),
        "invalid folder alias"
    );
    ensure!(
        !manifest.select_all_before_paste || manifest.action == Action::Paste,
        "select all requires paste"
    );
    ensure!(
        !manifest.enter_after_paste
            || manifest.action == Action::Paste
                && manifest.items.len() == 1
                && manifest.items[0].kind == Kind::Text,
        "enter requires a single text paste"
    );
    let mut size = 0u64;
    for item in &manifest.items {
        ensure!(valid_name(&item.name), "invalid item name");
        ensure!(
            !item.mime.is_empty()
                && item.mime.len() <= 127
                && item.mime.bytes().all(|c| c.is_ascii_graphic()),
            "invalid MIME type"
        );
        ensure!(
            item.sha256.len() == 64
                && item
                    .sha256
                    .bytes()
                    .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)),
            "invalid digest"
        );
        size = size
            .checked_add(item.bytes)
            .ok_or_else(|| anyhow!("invalid total size"))?;
    }
    ensure!(size == transfer.bytes, "plaintext byte count mismatch");
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_accept_only_portable_single_components() {
        assert!(valid_name("vacation – 2026.png"));
        for bad in [
            "",
            ".",
            "..",
            "../elsewhere",
            "path\\file",
            "C:drive",
            "NUL.txt",
            "COM¹",
            "name. ",
            "x\x00y",
        ] {
            assert!(!valid_name(bad), "{bad:?}");
        }
    }

    #[test]
    fn chunks_are_bounded_and_indexed_from_one() {
        let bytes = CHUNK as u64 + 3;
        assert_eq!(parts(bytes), 2);
        assert_eq!(part_size(bytes, 1).unwrap(), CHUNK);
        assert_eq!(part_size(bytes, 2).unwrap(), 3);
        assert!(part_size(bytes, 0).is_err());
        assert!(part_size(bytes, 3).is_err());
        assert!(part_size(0, 1).is_err());
    }
}
