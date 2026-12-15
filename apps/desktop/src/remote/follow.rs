//! An encrypted, zero-byte snapshot request and short-lived, single-use paste lease.
//! The v1 store transports opaque bytes. Legacy endpoints reject both inner verbs.
use super::{
    config::{self, Config},
    protocol::*,
};
use aes_gcm::{aead::Aead, Aes256Gcm, KeyInit};
use anyhow::{ensure, Context, Result};
use rand::{rngs::OsRng, RngCore};
use rusqlite::{Connection, OpenFlags};
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    path::Path,
    sync::Mutex,
    time::{Duration, Instant},
};
use uuid::Uuid;

const WINDOW: u64 = 600_000;
const BLOCK: u8 = 1;
const PASTE: u8 = 2;
const SEND: u8 = 3;
const BRIDGE: u8 = 4;
const RDP: u8 = 8;

#[derive(Clone, Default, Deserialize, PartialEq)]
pub(super) struct Settings {
    pub phones: Vec<Uuid>,
    pub apps: BTreeMap<String, String>,
    pub binding: String,
    #[serde(default)]
    pub phone_binding: String,
}
fn settings(root: &Path) -> Option<Settings> {
    if root.join("remote-send.disabled").exists() {
        return None;
    }
    let db = Connection::open_with_flags(
        root.join("preferences.sqlite"),
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .ok()?;
    let value: String = db
        .query_row(
            "SELECT value FROM preferences WHERE name='home.dictation'",
            [],
            |r| r.get(0),
        )
        .ok()?;
    serde_json::from_str(&value).ok()
}
fn approved(root: &Path, route: &str, pair: Uuid, key: &str) -> Result<(Uuid, Settings)> {
    let cfg = config::read(root)?;
    let id = approve_pair(&cfg, pair, route, key)?;
    let prefs = settings(root).context("dictation disabled")?;
    ensure!(prefs.phones.contains(&id), "device not approved");
    Ok((id, prefs))
}
fn approve_pair(cfg: &Config, pair: Uuid, route: &str, key: &str) -> Result<Uuid> {
    let trust = cfg.relationship(pair)?;
    ensure!(
        trust.route == route
            && trust.allow.iter().any(|s| s == "paste")
            && cfg.keys.get(&pair).is_some_and(|saved| saved == key),
        "paste not granted"
    );
    Ok(trust.device_id)
}

#[cfg(target_os = "linux")]
pub fn watch(root: &Path) -> Result<notify::RecommendedWatcher> {
    use notify::{RecursiveMode, Watcher};
    let location = root.to_owned();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if event.is_ok_and(|event| {
            !event.kind.is_access()
                && event.paths.iter().any(|p| {
                    matches!(
                        p.file_name().and_then(|v| v.to_str()),
                        Some(
                            "remote.json"
                                | "preferences.sqlite"
                                | "preferences.sqlite-journal"
                                | "remote-send.disabled"
                        )
                    )
                })
        }) {
            if let Ok(cfg) = config::read(&location) {
                configure(&location, &cfg);
            } else {
                super::input_clock::enable(false);
            }
        }
    })?;
    watcher.watch(root, RecursiveMode::NonRecursive)?;
    configure(root, &config::read(root)?);
    Ok(watcher)
}

#[cfg(target_os = "linux")]
fn configure(root: &Path, cfg: &Config) {
    let enabled = settings(root).is_some_and(|prefs| {
        cfg.keys.keys().any(|id| {
            cfg.relationship(*id).is_ok_and(|t| {
                prefs.phones.contains(&t.device_id) && t.allow.iter().any(|s| s == "paste")
            })
        })
    });
    super::input_clock::enable(enabled);
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub(super) struct Foreground {
    pub app: String,
    pub identity: String,
    pub browser: bool,
    pub remmina: bool,
    pub rdp: bool,
}
#[derive(Clone, PartialEq, Debug)]
struct Target {
    session: Uuid,
    foreground: Foreground,
    field: Option<String>,
    mode: u8,
    phone_rdp: bool,
}
fn policy(app: &str, site: &str) -> Option<u8> {
    if app == "block" || site == "block" {
        return None;
    }
    match (app, site) {
        ("enter" | "paste", "enter") | ("enter", "default") => Some(SEND),
        ("enter" | "paste", "paste") | ("paste", "default") => Some(PASTE),
        _ => None,
    }
}

#[cfg(target_os = "linux")]
fn foreground(binding: &str) -> Option<Foreground> {
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    let script = std::env::current_exe()
        .ok()?
        .parent()?
        .join("platforms/linux/scripts/mods-dictation-focus");
    let mut child = Command::new("/usr/bin/timeout")
        .args(["-k", "0.1", "1.2", "/usr/bin/python3", "-IB"])
        .arg(script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    child.stdin.take()?.write_all(binding.as_bytes()).ok()?;
    let result = child.wait_with_output().ok()?;
    let f: Foreground = serde_json::from_slice(&result.stdout).ok()?;
    if !result.status.success() || (f.remmina && !crate::rdp::active().ok()?) {
        return None;
    }
    Some(f)
}
#[cfg(target_os = "linux")]
use super::input_clock::age;
#[cfg(windows)]
use super::windows_focus::age;
#[cfg(windows)]
use super::windows_focus::foreground;

fn client_binding(prefs: &Settings, phone: bool) -> Option<&str> {
    if !phone {
        return Some(&prefs.binding);
    }
    let name = prefs.phone_binding.trim();
    (!name.is_empty() && !name.eq_ignore_ascii_case(prefs.binding.trim())).then_some(name)
}

fn target(
    root: &Path,
    prefs: &Settings,
    session: Uuid,
    phase: &str,
    phone_rdp: bool,
) -> Option<Target> {
    let foreground = foreground(client_binding(prefs, phone_rdp)?)?;
    if phone_rdp && !foreground.rdp {
        return None;
    }
    let app = prefs
        .apps
        .get(&foreground.app)
        .map_or("enter", String::as_str);
    if app == "block" {
        return None;
    }
    let (field, site) = if foreground.browser {
        let reply = crate::focus_channel::check(root, phase)?;
        (Some(reply.field), reply.rule)
    } else {
        (None, "default".to_owned())
    };
    let mut mode = policy(app, &site)?;
    if foreground.remmina {
        mode = BRIDGE;
    }
    if foreground.rdp {
        mode |= RDP;
    }
    Some(Target {
        session,
        foreground,
        field,
        mode,
        phone_rdp,
    })
}

#[derive(Clone)]
struct Lease {
    id: Uuid,
    device: Uuid,
    target: Target,
    expires: Instant,
    confirmed: bool,
}
static LEASES: Mutex<Vec<Lease>> = Mutex::new(Vec::new());
fn consume(id: Uuid, device: Uuid, confirmed: bool) -> Result<Lease> {
    let mut leases = LEASES.lock().unwrap();
    let i = leases
        .iter()
        .position(|l| {
            l.id == id
                && l.device == device
                && l.confirmed == confirmed
                && l.expires > Instant::now()
        })
        .context("expired target")?;
    Ok(leases.swap_remove(i))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Probe {
    action: String,
    id: Uuid,
    previous: Option<Uuid>,
    #[serde(default)]
    phone_rdp: bool,
}

fn seal(pair: &str, id: Uuid, age: u64, mode: u8, nonce: [u8; 12]) -> Result<Outcome> {
    let sample = ((age.min(0xff_ffff) as u32) << 8) | u32::from(mode);
    let key = zeroize::Zeroizing::new(key_for(pair, id, b"remote-send/v1/focus")?);
    let body = Aes256Gcm::new((&*key).into())
        .encrypt((&nonce).into(), sample.to_be_bytes().as_slice())
        .map_err(|_| anyhow::anyhow!("snapshot unavailable"))?;
    Ok(Outcome {
        state: "copied".into(),
        signature: encode(&[nonce.as_slice(), body.as_slice()].concat()),
    })
}

pub fn snapshot(
    root: &Path,
    route: &str,
    transfer: &Transfer,
    key: &str,
    session: Option<Uuid>,
) -> Result<Outcome> {
    let c = &transfer.create;
    ensure!(c.action == Action::Copy && c.bytes == 0 && transfer.parts.is_empty());
    validate_create(c)?;
    let q: Probe = serde_json::from_slice(&decrypt(key, c.id, 0, &decode(&c.manifest)?)?)?;
    ensure!(q.action == "focus" && q.id == c.id);
    let (device, prefs) = approved(root, route, transfer.pair_id, key)?;
    let elapsed = age().context("input clock not ready")?;
    let mut mode = 0;
    if elapsed < WINDOW + 10_000 || q.previous.is_some() {
        mode = BLOCK;
        if let Some(t) = session.and_then(|s| target(root, &prefs, s, "check", q.phone_rdp)) {
            let confirmed = q.previous.is_some();
            if let Some(previous) = q.previous {
                ensure!(
                    consume(previous, device, false)?.target == t,
                    "focus changed"
                );
            }
            mode = t.mode;
            let mut leases = LEASES.lock().unwrap();
            leases.retain(|l| l.expires > Instant::now());
            ensure!(leases.len() < 64 && !leases.iter().any(|l| l.id == c.id));
            leases.push(Lease {
                id: c.id,
                device,
                target: t,
                confirmed,
                expires: Instant::now() + Duration::from_secs(if confirmed { 6 } else { 60 }),
            });
        }
    }
    let mut nonce = [0; 12];
    OsRng.fill_bytes(&mut nonce);
    seal(key, c.id, elapsed, mode, nonce)
}

pub struct Guard<'a> {
    root: &'a Path,
    route: &'a str,
    pair: Uuid,
    key: &'a str,
    lease: Lease,
}
impl<'a> Guard<'a> {
    pub fn claim(
        root: &'a Path,
        route: &'a str,
        pair: Uuid,
        key: &'a str,
        id: Uuid,
    ) -> Result<Self> {
        let (device, _) = approved(root, route, pair, key)?;
        let lease = consume(id, device, true)?;
        ensure!(lease.target.mode != BRIDGE);
        Ok(Self {
            root,
            route,
            pair,
            key,
            lease,
        })
    }
    pub fn check(&self, session: Option<Uuid>, enter: bool, phase: &str) -> Result<()> {
        let (device, prefs) = approved(self.root, self.route, self.pair, self.key)?;
        let expected = &self.lease.target;
        ensure!(device == self.lease.device && session == Some(expected.session));
        ensure!(!enter || expected.mode & 7 == SEND);
        ensure!(age().is_some_and(|a| a < WINDOW));
        ensure!(
            target(
                self.root,
                &prefs,
                expected.session,
                phase,
                expected.phone_rdp
            )
            .as_ref()
                == Some(expected)
        );
        ensure!(self.lease.expires > Instant::now());
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn phone_rdp_never_uses_the_remmina_binding() {
        let mut prefs: Settings =
            serde_json::from_str(r#"{"binding":"Laptop","phones":[],"apps":{}}"#).unwrap();
        assert_eq!(client_binding(&prefs, false), Some("Laptop"));
        assert_eq!(client_binding(&prefs, true), None);
        prefs.phone_binding = "LAPTOP".into();
        assert_eq!(client_binding(&prefs, true), None);
        prefs.phone_binding = "Phone".into();
        assert_eq!(client_binding(&prefs, true), Some("Phone"));
        assert_eq!(client_binding(&prefs, false), Some("Laptop"));
        let old: Probe =
            serde_json::from_value(serde_json::json!({"id":Uuid::new_v4(),"action":"focus"}))
                .unwrap();
        assert!(!old.phone_rdp);
    }

    #[test]
    fn explicit_denials_win() {
        for value in ["default", "paste", "block", "enter"] {
            assert_eq!(policy("block", value), None);
        }
        assert_eq!(policy("enter", "block"), None);
        assert_eq!(policy("paste", "enter"), Some(SEND));
        assert_eq!(policy("enter", "paste"), Some(PASTE));
        assert_eq!(policy("enter", "default"), Some(SEND));
        assert_eq!(policy("enter", "unknown"), None);
    }

    #[test]
    fn android_snapshot_vector() {
        let result = seal(
            &encode(&[0; 32]),
            Uuid::parse_str("ee728770-9057-4ff2-b4d5-d67763a456ea").unwrap(),
            599999,
            11,
            [0; 12],
        )
        .unwrap();
        assert_eq!(
            result.signature,
            "AAAAAAAAAAAAAAAACMCrejw7PTCa5ivTHdSvbyR0IcM"
        );
    }
    #[test]
    fn only_the_same_device_can_consume_a_confirmed_ticket_once() {
        let id = Uuid::new_v4();
        let device = Uuid::new_v4();
        let target = Target {
            session: Uuid::new_v4(),
            foreground: Foreground {
                app: "editor".into(),
                identity: "field1".into(),
                browser: false,
                remmina: false,
                rdp: false,
            },
            field: None,
            mode: SEND,
            phone_rdp: false,
        };
        let mut other = target.clone();
        other.foreground.identity = "field2".into();
        assert_ne!(other, target);
        LEASES.lock().unwrap().push(Lease {
            id,
            device,
            target,
            confirmed: true,
            expires: Instant::now() + Duration::from_secs(5),
        });
        assert!(consume(id, Uuid::new_v4(), true).is_err());
        assert!(consume(id, device, false).is_err());
        assert!(consume(id, device, true).is_ok());
        assert!(consume(id, device, true).is_err());
    }
}
