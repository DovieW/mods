use super::follow;
use super::{
    config::{self, Config},
    native::{self, LocalItem},
    protocol::*,
};
use anyhow::{ensure, Context, Result};
use reqwest::blocking::{Client, RequestBuilder};
use rusqlite::{Connection, OptionalExtension};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use uuid::Uuid;

pub fn access_headers(base: &str) -> Result<reqwest::header::HeaderMap> {
    let mut headers = reqwest::header::HeaderMap::new();
    if base == super::trust::work_origin()? {
        let data =
            crate::broker::relay_access().context("provision the work access credential first")?;
        for (name, key) in [
            ("cf-access-client-id", "client_id"),
            ("cf-access-client-secret", "client_secret"),
        ] {
            let mut value = reqwest::header::HeaderValue::from_str(
                data[key].as_str().context("missing work credential")?,
            )?;
            value.set_sensitive(true);
            headers.insert(name, value);
        }
    }
    Ok(headers)
}

pub fn client(base: &str) -> Result<Client> {
    Ok(Client::builder()
        .default_headers(access_headers(base)?)
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build()?)
}

fn json_response<T: DeserializeOwned>(request: RequestBuilder) -> Result<T> {
    let response = request.send()?.error_for_status()?;
    let mut bytes = Vec::new();
    response.take(2 << 20).read_to_end(&mut bytes)?;
    Ok(serde_json::from_slice(&bytes)?)
}

pub fn call<T: DeserializeOwned>(
    client: &Client,
    base: &str,
    path: &str,
    token: &str,
    data: &impl Serialize,
) -> Result<T> {
    json_response(
        client
            .post(format!("{base}{path}"))
            .bearer_auth(token)
            .json(data),
    )
}

// A completion arriving immediately before wait must not be lost.
static DIRECT: (Mutex<bool>, std::sync::Condvar) = (Mutex::new(false), std::sync::Condvar::new());
pub fn wake_direct() {
    *DIRECT.0.lock().unwrap() = true;
    DIRECT.1.notify_one();
}

pub struct Receiver {
    pub base: String,
    pub token: String,
    client: Client,
}
impl Receiver {
    pub fn new(base: String, token: String) -> Result<Self> {
        Ok(Self {
            client: client(&base)?,
            base,
            token,
        })
    }
    fn get(&self, path: &str) -> RequestBuilder {
        self.client
            .get(format!("{}{path}", self.base))
            .bearer_auth(&self.token)
    }
    fn post<T: DeserializeOwned>(&self, path: &str, data: &impl Serialize) -> Result<T> {
        call(&self.client, &self.base, path, &self.token, data)
    }
    pub fn grant(&self) -> Result<PairGrant> {
        self.post("/v1/pairs", &serde_json::json!({}))
    }
    pub fn revoke(&self, id: Uuid) -> Result<()> {
        self.client
            .delete(format!("{}/v1/pairs/{id}", self.base))
            .bearer_auth(&self.token)
            .send()?
            .error_for_status()?;
        Ok(())
    }
    fn route(&self) -> &'static str {
        if self.base.starts_with("https://") {
            "relay"
        } else {
            "direct"
        }
    }
    fn inbox(&self, mode: &str) -> Result<Vec<Uuid>> {
        #[derive(Deserialize)]
        struct Inbox {
            ids: Vec<Uuid>,
        }
        let path = if mode.is_empty() {
            "/v1/inbox".into()
        } else {
            format!("/v1/inbox?mode={mode}")
        };
        Ok(json_response::<Inbox>(self.get(&path))?.ids)
    }
    fn transfer(&self, id: Uuid) -> Result<Transfer> {
        json_response(self.get(&format!("/v1/transfers/{id}")))
    }
    fn result(&self, id: Uuid, outcome: &Outcome) -> Result<()> {
        self.client
            .post(format!("{}/v1/transfers/{id}/result", self.base))
            .bearer_auth(&self.token)
            .json(outcome)
            .send()?
            .error_for_status()?;
        Ok(())
    }
    fn presence(&self, presence: &Presence) -> Result<()> {
        self.client
            .post(format!("{}/v1/presence", self.base))
            .bearer_auth(&self.token)
            .json(presence)
            .send()?
            .error_for_status()?;
        Ok(())
    }
}

#[derive(Default)]
struct Live {
    id: Option<Uuid>,
    last_presence: Option<Instant>,
}
impl Live {
    fn refresh(&mut self) {
        // Connections share the same OS session and never manufacture independent paste windows.
        type Session = (Option<(String, u64)>, Option<Uuid>);
        static ACTIVE: OnceLock<Mutex<Session>> = OnceLock::new();
        let mut session = ACTIVE
            .get_or_init(|| Mutex::new((None, None)))
            .lock()
            .unwrap();
        let current = native::watched_session();
        if current != session.0 {
            session.1 = current.as_ref().map(|_| Uuid::new_v4());
            session.0 = current;
        }
        if self.id != session.1 {
            self.id = session.1;
            self.last_presence = None;
        }
    }
    fn check(&mut self, expected: Option<Uuid>) -> Result<()> {
        self.refresh();
        ensure!(
            expected.is_some()
                && self.id == expected
                && self
                    .last_presence
                    .is_some_and(|last| last.elapsed() < Duration::from_secs(45)),
            "inactive paste session"
        );
        Ok(())
    }
}
struct Journal(Connection);
impl Journal {
    fn open(root: &Path) -> Result<Self> {
        let db = Connection::open(root.join("delivery.sqlite"))?;
        db.execute_batch(
            "PRAGMA synchronous=FULL;
            CREATE TABLE IF NOT EXISTS deliveries(id TEXT PRIMARY KEY, state TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS bindings(id TEXT PRIMARY KEY, digest BLOB NOT NULL);
            UPDATE deliveries SET state='outcome_unknown' WHERE state='attempting';",
        )?;
        Ok(Self(db))
    }
    fn bind(&self, device: Uuid, request: &Create) -> Result<()> {
        let digest = Sha256::digest(serde_json::to_vec(&(device, request))?);
        let id = request.id.to_string();
        self.0.execute(
            "INSERT OR IGNORE INTO bindings VALUES (?1,?2)",
            rusqlite::params![id, &digest[..]],
        )?;
        let stored: Vec<u8> =
            self.0
                .query_row("SELECT digest FROM bindings WHERE id=?1", [id], |r| {
                    r.get(0)
                })?;
        ensure!(
            stored == digest.as_slice(),
            "different transfer already owns this id"
        );
        Ok(())
    }
    fn state(&self, id: Uuid) -> Result<Option<String>> {
        Ok(self
            .0
            .query_row(
                "SELECT state FROM deliveries WHERE id=?1",
                [id.to_string()],
                |row| row.get(0),
            )
            .optional()?)
    }
    fn set(&self, id: Uuid, state: &str) -> Result<()> {
        self.0.execute("INSERT INTO deliveries VALUES (?1,?2) ON CONFLICT(id) DO UPDATE SET state=excluded.state",[&id.to_string(),state])?;
        Ok(())
    }
}

fn download(
    receiver: &Receiver,
    transfer: &Transfer,
    manifest: &Manifest,
    pair: &str,
    stage: &Path,
    live: &mut Live,
    folders: &[String],
) -> Result<Vec<LocalItem>> {
    let expected = &transfer.create;
    let chunks = parts(expected.bytes);
    let mut actual_parts = transfer.parts.clone();
    actual_parts.sort_unstable();
    ensure!(
        actual_parts == (1..=chunks).collect::<Vec<_>>(),
        "transfer chunks are incomplete"
    );
    let mut chunk = zeroize::Zeroizing::new(Vec::new());
    let mut index = 0;
    let mut cursor = 0usize;
    let mut items = Vec::new();
    let mut names = std::collections::HashSet::new();
    for item in &manifest.items {
        ensure!(
            names.insert(item.name.to_lowercase()),
            "duplicate item name"
        );
        let path = stage.join(&item.name);
        let mut output = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&path)?;
        let mut digest = Sha256::new();
        let mut remaining = item.bytes;
        while remaining > 0 {
            if cursor == chunk.len() {
                if expected.action == Action::Paste {
                    live.check(expected.paste_session)?;
                }
                if live
                    .last_presence
                    .is_none_or(|at| at.elapsed() >= Duration::from_secs(15))
                {
                    live.refresh();
                    receiver.presence(&Presence {
                        session: live.id,
                        folders: folders.to_vec(),
                    })?;
                    live.last_presence = Some(Instant::now());
                }
                index += 1;
                let size = part_size(expected.bytes, index)?;
                let response = receiver
                    .get(&format!("/v1/transfers/{}/chunks/{index}", expected.id))
                    .send()?
                    .error_for_status()?;
                let mut bytes = Vec::with_capacity(size + 16);
                response.take(size as u64 + 17).read_to_end(&mut bytes)?;
                ensure!(bytes.len() == size + 16, "encrypted chunk size mismatch");
                chunk = zeroize::Zeroizing::new(decrypt(pair, expected.id, index, &bytes)?);
                ensure!(chunk.len() == size, "plaintext chunk size mismatch");
                cursor = 0;
            }
            let length = remaining.min((chunk.len() - cursor) as u64) as usize;
            let slice = &chunk[cursor..cursor + length];
            output.write_all(slice)?;
            digest.update(slice);
            cursor += length;
            remaining -= length as u64;
        }
        ensure!(
            hex::encode(digest.finalize()) == item.sha256,
            "item digest mismatch"
        );
        items.push(LocalItem {
            kind: item.kind,
            mime: item.mime.clone(),
            name: item.name.clone(),
            path,
        });
    }
    ensure!(
        index == chunks && cursor == chunk.len(),
        "unexpected trailing plaintext"
    );
    Ok(items)
}

fn replay_receipt(receiver: &Receiver, pair: &str, transfer: &Transfer, prior: &str) -> Result<()> {
    let id = transfer.create.id;
    let state = if prior == "attempting" {
        "outcome_unknown"
    } else {
        prior
    };
    if transfer.state == "queued" && state != "failed" {
        receiver.result(id, &sign(pair, id, "received")?)?;
    }
    if let Some(signature) = state.strip_prefix("focus:") {
        return receiver.result(
            id,
            &Outcome {
                state: "copied".into(),
                signature: signature.into(),
            },
        );
    }
    receiver.result(id, &sign(pair, id, state)?)
}

fn process(
    receiver: &Receiver,
    root: &Path,
    journal: &Mutex<Journal>,
    cfg: &Config,
    live: &mut Live,
    id: Uuid,
) -> Result<()> {
    parse_id(&id.to_string())?;
    let transfer = receiver.transfer(id)?;
    ensure!(transfer.create.id == id, "wrong transfer in inbox");
    if !matches!(transfer.state.as_str(), "queued" | "received") {
        return Ok(());
    }
    let pair = cfg
        .keys
        .get(&transfer.pair_id)
        .context("missing local pair key")?;
    if transfer.create.action == Action::Copy && transfer.create.bytes == 0 {
        let clear = decode(&transfer.create.manifest).and_then(|b| decrypt(pair, id, 0, &b));
        if clear
            .ok()
            .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
            .is_some_and(|v| v["action"] == "focus")
        {
            let device = cfg.relationship(transfer.pair_id)?.device_id;
            let db = journal.lock().unwrap();
            db.bind(device, &transfer.create)?;
            if let Some(state) = db.state(id)? {
                drop(db);
                return replay_receipt(receiver, pair, &transfer, &state);
            }
            db.set(id, "attempting")?;
            drop(db);
            live.refresh();
            let result = follow::snapshot(root, receiver.route(), &transfer, pair, live.id);
            let state = result.map_or_else(
                |_| "failed".to_string(),
                |v| format!("focus:{}", v.signature),
            );
            journal.lock().unwrap().set(id, &state)?;
            return replay_receipt(receiver, pair, &transfer, &state);
        }
    }
    let manifest = match manifest(&transfer.create, pair) {
        Ok(manifest) => manifest,
        Err(_) => {
            return receiver.result(id, &sign(pair, id, "failed")?);
        }
    };
    if !cfg.permits(transfer.pair_id, receiver.route(), &manifest) {
        return receiver.result(id, &sign(pair, id, "failed")?);
    }
    let device = cfg.relationship(transfer.pair_id)?.device_id;
    {
        let ledger = journal.lock().unwrap();
        ledger.bind(device, &transfer.create)?;
        if let Some(state) = ledger.state(id)? {
            drop(ledger);
            return replay_receipt(receiver, pair, &transfer, &state);
        }
    }
    let folders: Vec<String> = cfg.folders.keys().cloned().collect();
    let dir = root.join("clipboard");
    config::private_dir(&dir)?;
    let stage = tempfile::Builder::new()
        .prefix("transfer-")
        .tempdir_in(dir)?;
    let items = match download(
        receiver,
        &transfer,
        &manifest,
        pair,
        stage.path(),
        live,
        &folders,
    ) {
        Ok(items) => items,
        Err(error) if error.downcast_ref::<reqwest::Error>().is_some() => return Err(error),
        Err(_) => {
            return receiver.result(id, &sign(pair, id, "failed")?);
        }
    };
    if transfer.create.action == Action::Paste && live.check(transfer.create.paste_session).is_err()
    {
        return receiver.result(id, &sign(pair, id, "failed")?);
    }
    receiver.result(id, &sign(pair, id, "received")?)?;
    // Serialize only the local commit across transports. Network I/O never holds this lock.
    let journal = journal.lock().unwrap();
    if let Some(state) = journal.state(id)? {
        drop(journal);
        return replay_receipt(receiver, pair, &transfer, &state);
    }
    let current = config::read(root)?;
    if current.keys.get(&transfer.pair_id) != Some(pair)
        || !current.permits(transfer.pair_id, receiver.route(), &manifest)
        || root.join("remote-send.disabled").exists()
    {
        drop(journal);
        return receiver.result(id, &sign(pair, id, "failed")?);
    }
    let cfg = &current;
    // Persist before the first local side effect. A restart cannot repeat it.
    journal.set(id, "attempting")?;
    let state = if let Some(lease) = manifest.focus {
        // A refused request has not dispatched any keys. Once paste starts
        // every error is uncertain. No route or reconciliation may repeat it.
        let mut started = false;
        let result = (|| -> Result<()> {
            let guard =
                follow::Guard::claim(root, receiver.route(), transfer.pair_id, pair, lease)?;
            let mut check = |phase: &str| -> Result<()> {
                live.check(transfer.create.paste_session)?;
                guard.check(live.id, manifest.enter_after_paste, phase)?;
                live.check(transfer.create.paste_session)
            };
            check("check")?;
            native::copy(&items)?;
            native::verify_paste_clipboard(&items)?;
            check("paste")?;
            native::verify_paste_clipboard(&items)?;
            #[cfg(target_os = "linux")]
            super::input_clock::injected();
            started = true;
            native::paste(cfg.shift_paste)?;
            #[cfg(windows)]
            super::windows_focus::injected();
            if manifest.enter_after_paste {
                std::thread::sleep(Duration::from_millis(180));
                check("enter")?;
                #[cfg(target_os = "linux")]
                super::input_clock::injected();
                native::enter()?;
                #[cfg(windows)]
                super::windows_focus::injected();
            }
            Ok(())
        })();
        if result.is_ok() {
            "paste_requested"
        } else if started {
            "outcome_unknown"
        } else {
            "failed"
        }
    } else {
        match manifest.action {
            Action::Save => {
                let folder = manifest
                    .folder
                    .as_ref()
                    .and_then(|alias| cfg.folders.get(alias));
                match folder {
                    Some(folder) if native::save(&items, folder).is_ok() => "saved",
                    _ => "failed",
                }
            }
            Action::Copy | Action::Paste => {
                let may_paste = manifest.action == Action::Paste;
                if may_paste && live.check(transfer.create.paste_session).is_err() {
                    "failed"
                } else if native::copy(&items).is_err() {
                    eprintln!("remote send {id}: clipboard publication failed");
                    "failed"
                } else {
                    if native::uses_file_list(&items) {
                        let _ = stage.keep();
                    }
                    if !may_paste {
                        "copied"
                    } else if live.check(transfer.create.paste_session).is_err() {
                        "copied"
                    } else if native::verify_paste_clipboard(&items).is_err() {
                        eprintln!("remote send {id}: clipboard verification failed; paste skipped");
                        "failed"
                    } else if live.check(transfer.create.paste_session).is_err() {
                        "copied"
                    } else {
                        eprintln!("remote send {id}: clipboard ready; dispatching paste");
                        let dispatch = (|| -> Result<()> {
                            if manifest.select_all_before_paste {
                                native::select_all()?;
                            }
                            native::paste(cfg.shift_paste)?;
                            if manifest.enter_after_paste {
                                std::thread::sleep(Duration::from_millis(250));
                                live.check(transfer.create.paste_session)?;
                                native::enter()?;
                            }
                            Ok(())
                        })();
                        if dispatch.is_ok() {
                            "paste_requested"
                        } else {
                            "outcome_unknown"
                        }
                    }
                }
            }
        }
    };
    eprintln!("remote send {id}: {state}");
    journal.set(id, state)?;
    drop(journal);
    receiver.result(id, &sign(pair, id, state)?)
}

fn expire_clipboard_files(root: &Path) {
    let Ok(entries) = fs::read_dir(root.join("clipboard")) else {
        return;
    };
    for entry in entries.flatten() {
        let removable = entry.file_name().to_string_lossy().starts_with("transfer-")
            && entry.file_type().is_ok_and(|kind| kind.is_dir())
            && entry
                .metadata()
                .and_then(|info| info.modified())
                .ok()
                .and_then(|modified| modified.elapsed().ok())
                .is_some_and(|age| age >= Duration::from_secs(86400));
        if removable {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

pub fn run(receivers: Vec<Receiver>, root: &Path) -> Result<()> {
    ensure!(!receivers.is_empty(), "configure a receiver route");
    let journal = Arc::new(Mutex::new(Journal::open(root)?));
    native::watch_sessions();
    #[cfg(target_os = "linux")]
    let _watch = follow::watch(root).ok();
    let mut clients = receivers.into_iter();
    let primary = clients.next().unwrap();
    for receiver in clients {
        let journal = Arc::clone(&journal);
        let path = root.to_owned();
        std::thread::spawn(move || {
            if poll(receiver, &path, journal, false).is_err() {
                eprintln!("Relay unavailable. The direct receiver remains active.");
            }
        });
    }
    poll(primary, root, journal, true)
}

fn poll(
    receiver: Receiver,
    root: &Path,
    journal: Arc<Mutex<Journal>>,
    primary: bool,
) -> Result<()> {
    let mut live = Live::default();
    let mut last_cleaned = None;
    let mut next_revoke = Instant::now();
    let events = (receiver.route() == "relay")
        .then(|| super::events::Events::spawn(receiver.base.clone(), receiver.token.clone()));
    let mut next_poll = Instant::now();
    let mut hint = false;
    loop {
        if primary
            && last_cleaned.is_none_or(|at: Instant| at.elapsed() >= Duration::from_secs(3600))
        {
            expire_clipboard_files(root);
            last_cleaned = Some(Instant::now());
        }
        let cfg = config::read(root)?;
        if primary && !cfg.revocations.is_empty() && next_revoke <= Instant::now() {
            next_revoke = Instant::now() + Duration::from_secs(45);
            let path = root.to_owned();
            std::thread::spawn(move || {
                if let Ok(file) = fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .open(path.join("configuration.lock"))
                {
                    if fs2::FileExt::try_lock_exclusive(&file).is_ok() {
                        if let Ok(mut fresh) = config::read(&path) {
                            let _ = super::trust::retry_revocations(&path, &mut fresh);
                        }
                    }
                }
            });
        }
        let folders = cfg.folders.keys().cloned().collect();
        live.refresh();
        if live
            .last_presence
            .is_none_or(|at| at.elapsed() >= Duration::from_secs(15))
        {
            if receiver
                .presence(&Presence {
                    session: live.id,
                    folders,
                })
                .is_err()
            {
                live.last_presence = None;
                std::thread::sleep(Duration::from_secs(3));
                continue;
            }
            live.last_presence = Some(Instant::now());
        }
        let mut modes = vec![];
        if hint {
            modes.push(if events.is_some() { "websocket" } else { "" })
        }
        if next_poll <= Instant::now() && (!hint || events.is_some()) {
            modes.push(events.as_ref().map_or("", |e| e.mode(false)));
            next_poll = Instant::now() + Duration::from_secs(2);
        }
        for mode in modes {
            if let Ok(ids) = receiver.inbox(mode) {
                for id in ids {
                    if process(&receiver, root, &journal, &cfg, &mut live, id).is_err() {
                        // Credentials, paths and message data are excluded from logs.
                        eprintln!("Remote Send delivery deferred");
                    }
                }
            }
        }
        let timeout = next_poll.saturating_duration_since(Instant::now());
        hint = if let Some(events) = &events {
            events.wait(timeout)
        } else {
            let (mut pending, _) = DIRECT
                .1
                .wait_timeout_while(DIRECT.0.lock().unwrap(), timeout, |ready| !*ready)
                .unwrap();
            std::mem::take(&mut *pending)
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_transfer_id_is_bound_to_the_logical_device_and_immutable_manifest() {
        let root = tempfile::tempdir().unwrap();
        let ledger = Journal::open(root.path()).unwrap();
        let device = Uuid::new_v4();
        let mut request = Create {
            id: Uuid::new_v4(),
            action: Action::Paste,
            bytes: 3,
            manifest: "immutable".into(),
            paste_session: Some(Uuid::new_v4()),
        };
        ledger.bind(device, &request).unwrap();
        ledger.bind(device, &request).unwrap();
        assert!(ledger.bind(Uuid::new_v4(), &request).is_err());
        request.paste_session = Some(Uuid::new_v4());
        assert!(ledger.bind(device, &request).is_err());
    }

    #[test]
    fn reopening_marks_interrupted_dispatch_unknown_and_keeps_completed_receipts() {
        let root = tempfile::tempdir().unwrap();
        let pending = Uuid::new_v4();
        let completed = Uuid::new_v4();
        {
            let journal = Journal::open(root.path()).unwrap();
            journal.set(pending, "attempting").unwrap();
            journal.set(completed, "paste_requested").unwrap();
        }
        let journal = Journal::open(root.path()).unwrap();
        assert_eq!(
            journal.state(pending).unwrap().as_deref(),
            Some("outcome_unknown")
        );
        assert_eq!(
            journal.state(completed).unwrap().as_deref(),
            Some("paste_requested")
        );
    }
}
