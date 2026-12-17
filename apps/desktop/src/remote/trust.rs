//! Device associations originate only from a local invitation. No name or address matching.
use super::{config, protocol::*, receiver::Receiver};
use anyhow::{ensure, Context, Result};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::{collections::BTreeMap, path::Path};
use uuid::Uuid;

// A package may supply only the reviewed origin. Never derive a credential
// destination from a pairing, environment variable or arbitrary sidecar.
const ORIGIN_PIN: &str = "9c3088a6b03e33dac268ab0ed3940ad9d26bdfc20d4d32b2f5f76511b71babd2";

fn pinned_origin(data: &str, pin: &str) -> Result<String> {
    use sha2::Digest;
    ensure!(
        hex::encode(Sha256::digest(data)) == pin,
        "invalid managed origin"
    );
    config::endpoint(data.trim())
}

pub fn work_origin() -> Result<&'static str> {
    static ORIGIN: std::sync::OnceLock<Result<String>> = std::sync::OnceLock::new();
    let origin = ORIGIN.get_or_init(|| {
        let path = std::env::current_exe()?.with_file_name("managed-origin");
        match std::fs::read_to_string(path) {
            Ok(data) => pinned_origin(&data, ORIGIN_PIN),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                Ok("https://relay.example.invalid".into())
            }
            Err(e) => Err(e.into()),
        }
    });
    origin
        .as_deref()
        .map_err(|_| anyhow::anyhow!("invalid managed origin"))
}
const LEGACY: &[&str] = &["clipboard", "file", "paste"];
const CAPABILITIES: &[&str] = &["clipboard", "file", "paste", "preferences"];

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Relationship {
    pub device_id: Uuid,
    pub name: String,
    pub route: String,
    pub allow: Vec<String>,
}

impl config::Config {
    pub fn relationship(&self, id: Uuid) -> Result<Relationship> {
        ensure!(self.keys.contains_key(&id), "unknown or revoked pairing");
        Ok(self
            .trust
            .get(&id)
            .cloned()
            .unwrap_or_else(|| Relationship {
                device_id: id,
                name: "Existing pairing".into(),
                route: if self.listen.is_some() {
                    "direct"
                } else {
                    "relay"
                }
                .into(),
                allow: LEGACY.iter().map(|s| s.to_string()).collect(),
            }))
    }

    pub fn permits(&self, id: Uuid, route: &str, manifest: &Manifest) -> bool {
        let Ok(trust) = self.relationship(id) else {
            return false;
        };
        let grants = |name: &str| trust.allow.iter().any(|s| s == name);
        route == trust.route
            && grants(match manifest.action {
                Action::Copy => "clipboard",
                Action::Paste => "paste",
                Action::Save => "file",
            })
            && (!manifest.items.iter().any(|item| item.kind == Kind::File) || grants("file"))
    }

    pub fn keep_legacy_routes(&mut self) -> Result<()> {
        for id in self.keys.keys().copied().collect::<Vec<_>>() {
            let trust = self.relationship(id)?;
            self.trust.insert(id, trust);
        }
        Ok(())
    }

    pub fn receiver_for(&self, route: &str) -> Result<Receiver> {
        let (base, receiver) = match route {
            "direct" => (
                format!(
                    "http://{}",
                    self.listen
                        .as_deref()
                        .context("configure a direct listener first")?
                ),
                self.receiver.as_ref(),
            ),
            "relay" => (
                self.relay_url.clone().context("enroll the relay first")?,
                self.relay_receiver.as_ref().or_else(|| {
                    self.listen
                        .is_none()
                        .then_some(self.receiver.as_ref())
                        .flatten()
                }),
            ),
            _ => anyhow::bail!("invalid route"),
        };
        Receiver::new(base, receiver.context("missing enrollment")?.token.clone())
    }

    pub fn routes(&self) -> Vec<&'static str> {
        let mut routes = vec![];
        if self.listen.is_some() {
            routes.push("direct")
        }
        if self.relay_url.is_some() {
            routes.push("relay")
        }
        routes
    }
}

#[derive(Serialize)]
struct Route {
    kind: String,
    url: String,
    #[serde(flatten)]
    grant: PairGrant,
}

impl Route {
    fn proof(&self, device: Uuid, allow: &[String], key: &str) -> Result<String> {
        let secret = zeroize::Zeroizing::new(key_for(key, device, b"mods/routes/v1")?);
        let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(&*secret)?;
        mac.update(
            format!(
                "{}\n{}\n{}\n{}\n{}\n{}\n{}",
                device,
                allow.join(","),
                self.kind,
                self.url,
                self.grant.pair_id,
                self.grant.token,
                self.grant.expires_at
            )
            .as_bytes(),
        );
        Ok(encode(&mac.finalize().into_bytes()))
    }
}

// Change only the signed address advertised to the sender. The receiver always
// obtains the grant through its own authenticated gateway.
fn phone_origin(configured: Option<&str>, value: &str) -> Result<String> {
    ensure!(
        configured == Some(work_origin()?),
        "expected a work receiver"
    );
    let origin = config::endpoint(value)?;
    let parsed = url::Url::parse(&origin)?;
    let host = parsed.host_str().unwrap_or_default();
    ensure!(
        host.ends_with(".ts.net")
            && host.split('.').count() >= 4
            && host.split('.').all(|label| !label.is_empty()
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')),
        "expected a full Tailnet HTTPS origin for Mods Relay"
    );
    Ok(origin)
}

pub fn invite(
    root: &Path,
    name: String,
    mut allow: Vec<String>,
    link: Option<Uuid>,
    work: bool,
    personal_relay: Option<String>,
) -> Result<()> {
    ensure!(
        !name.trim().is_empty() && name.len() <= 100 && !name.chars().any(char::is_control),
        "invalid label"
    );
    let mut cfg = config::read(root)?;
    cfg.keep_legacy_routes()?;
    ensure!(
        !work || personal_relay.is_none(),
        "choose a single destination"
    );
    let phone = personal_relay
        .as_deref()
        .map(|url| phone_origin(cfg.relay_url.as_deref(), url))
        .transpose()?;
    allow.sort();
    allow.dedup();
    ensure!(
        !allow.is_empty() && allow.iter().all(|a| CAPABILITIES.contains(&a.as_str())),
        "select an allowed capability"
    );
    let key = if let Some(id) = link {
        let original = cfg.relationship(id)?;
        ensure!(
            original.device_id == id && original.allow == allow,
            "keep existing capabilities when linking a route"
        );
        cfg.keys[&id].clone()
    } else {
        random_secret()
    };
    let mut routes = Vec::new();
    for kind in cfg.routes() {
        if (work || phone.is_some()) && kind == "direct"
            || link.is_some_and(|id| {
                cfg.trust
                    .values()
                    .any(|t| t.device_id == id && t.route == kind)
            })
        {
            continue;
        }
        let url = if let Some(origin) = &phone {
            origin.clone()
        } else if work {
            work_origin()?.into()
        } else if kind == "direct" {
            cfg.direct_url.clone().context("missing direct URL")?
        } else {
            cfg.relay_url.clone().context("missing relay URL")?
        };
        let grant = cfg.receiver_for(kind)?.grant()?;
        ensure!(
            !cfg.keys.contains_key(&grant.pair_id)
                && !cfg.revocations.contains_key(&grant.pair_id)
                && decode(&grant.token)?.len() == 32
                && (now()..=now() + 360).contains(&grant.expires_at),
            "invalid grant"
        );
        routes.push(Route {
            kind: kind.into(),
            url,
            grant,
        });
    }
    ensure!(!routes.is_empty(), "no additional route available");
    let id = link.unwrap_or(routes[0].grant.pair_id);
    let mut bundle = serde_json::json!({"version":2,"device_id":id,"allow":allow,"routes":[]});
    // A route addition contains only a proof. Only a device that already holds the original key can use it.
    if link.is_none() {
        bundle["key"] = serde_json::json!(key)
    }
    for route in routes {
        let mut entry = serde_json::to_value(&route)?;
        entry["proof"] = serde_json::json!(route.proof(id, &allow, &key)?);
        bundle["routes"].as_array_mut().unwrap().push(entry);
        ensure!(
            cfg.keys.insert(route.grant.pair_id, key.clone()).is_none(),
            "duplicate route"
        );
        cfg.trust.insert(
            route.grant.pair_id,
            Relationship {
                device_id: id,
                name: name.clone(),
                route: route.kind,
                allow: allow.clone(),
            },
        );
    }
    config::write(root, &cfg)?;
    println!("{}", encode(&serde_json::to_vec(&bundle)?));
    Ok(())
}

pub fn revoke(root: &Path, requested: Uuid) -> Result<()> {
    let mut cfg = config::read(root)?;
    cfg.keep_legacy_routes()?;
    if let Ok(trust) = cfg.relationship(requested) {
        for (id, record) in std::mem::take(&mut cfg.trust) {
            if record.device_id == trust.device_id {
                cfg.keys.remove(&id);
                cfg.revocations.insert(id, record.route);
            } else {
                cfg.trust.insert(id, record);
            }
        }
        // Disable decryption locally before contacting either route, including during an outage.
        config::write(root, &cfg)?;
    }
    retry_revocations(root, &mut cfg)?;
    ensure!(
        cfg.revocations.is_empty(),
        "revoked locally; some routes are offline. Propagation will retry"
    );
    Ok(())
}

pub fn retry_revocations(root: &Path, cfg: &mut config::Config) -> Result<()> {
    let mut remaining = BTreeMap::new();
    for (&id, route) in &cfg.revocations {
        if cfg
            .receiver_for(route)
            .and_then(|client| client.revoke(id))
            .is_err()
        {
            remaining.insert(id, route.clone());
        }
    }
    if remaining != cfg.revocations {
        cfg.revocations = remaining;
        config::write(root, cfg)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn managed_origin_rejects_substitution() {
        use sha2::Digest;
        let example = "https://relay.example.org";
        let pin = hex::encode(Sha256::digest(example));
        assert_eq!(pinned_origin(example, &pin).unwrap(), example);
        assert!(pinned_origin("https://other.example.org", &pin).is_err());
    }

    #[test]
    fn work_receiver_advertises_only_a_personal_tailnet_origin() {
        let url = "https://relay.example.ts.net:10000";
        assert_eq!(
            phone_origin(Some(work_origin().unwrap()), url).unwrap(),
            url
        );
        assert!(phone_origin(Some(url), url).is_err());
        for invalid in [
            work_origin().unwrap(),
            "https://relay.ts.net",
            "https://relay.example.ts.net.invalid",
            "http://relay.example.ts.net",
            "https://relay.example.ts.net/path",
            "https://user@relay.example.ts.net",
        ] {
            assert!(phone_origin(Some(work_origin().unwrap()), invalid).is_err());
        }
    }

    #[test]
    fn preserve_legacy_relay_pairs_when_adding_a_direct_listener() {
        let mut cfg = super::super::new("sample".into());
        let id = Uuid::new_v4();
        cfg.relay_url = Some("https://relay.example".into());
        cfg.keys.insert(id, random_secret());
        cfg.keep_legacy_routes().unwrap();
        cfg.listen = Some("127.0.0.1:8877".into());
        let record = cfg.relationship(id).unwrap();
        assert_eq!(record.route, "relay");
        assert_eq!(record.allow, LEGACY);
        assert!(!record.allow.contains(&"preferences".into()));
        cfg.keys.remove(&id);
        assert!(cfg.relationship(id).is_err());
    }
}
