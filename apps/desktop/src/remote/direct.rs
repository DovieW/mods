use super::{config, protocol::*};
use anyhow::{anyhow, ensure, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    net::SocketAddr,
    path::{Path, PathBuf},
    time::Duration,
};
use tiny_http::{Header, Method, Request, Response, Server, StatusCode};
use uuid::Uuid;

type Reply = (u16, Value);
struct HttpError(u16, &'static str);
impl std::fmt::Display for HttpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.1)
    }
}
impl std::fmt::Debug for HttpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_tuple("HttpError").field(&self.0).finish()
    }
}
impl std::error::Error for HttpError {}

fn reject<T>(code: u16, message: &'static str) -> Result<T> {
    Err(HttpError(code, message).into())
}
fn json_ok(value: Value) -> Result<Reply> {
    Ok((200, value))
}
fn hash(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}
fn body(req: &mut Request, limit: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    req.as_reader()
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return reject(413, "request too large");
    }
    Ok(bytes)
}
fn read_json<T: serde::de::DeserializeOwned>(req: &mut Request) -> Result<T> {
    Ok(serde_json::from_slice(&body(
        req,
        MANIFEST_LIMIT * 2 + 8192,
    )?)?)
}
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Preferences {
    version: u8,
    id: Uuid,
    ciphertext: String,
    expires_at: u64,
}

struct Direct {
    db: Connection,
    directory: PathBuf,
    receiver_hash: Vec<u8>,
    name: String,
    presence: Presence,
    last_seen: u64,
}
impl Direct {
    fn authenticate(&self, req: &Request) -> Result<Option<Uuid>> {
        let Some(token) = req
            .headers()
            .iter()
            .find(|h| h.field.equiv("Authorization"))
            .and_then(|h| h.value.as_str().strip_prefix("Bearer "))
            .filter(|token| token.len() <= 256)
        else {
            return reject(401, "unauthorized");
        };
        let token = hash(token);
        if token == self.receiver_hash {
            return Ok(None);
        }
        let id: Option<String> = self
            .db
            .query_row(
                "SELECT id FROM pairs WHERE token=?1 AND (active=1 OR expires>?2)",
                params![token, now()],
                |row| row.get(0),
            )
            .optional()?;
        match id {
            Some(id) => Ok(Some(parse_id(&id)?)),
            None => reject(401, "unauthorized"),
        }
    }
    fn active(&self, pair: Uuid) -> Result<()> {
        let active: i64 = self.db.query_row(
            "SELECT active FROM pairs WHERE id=?1",
            [pair.to_string()],
            |row| row.get(0),
        )?;
        if active == 1 {
            Ok(())
        } else {
            reject(401, "claim invitation first")
        }
    }
    fn transfer(&self, id: Uuid) -> Result<(Transfer, Option<u64>)> {
        let row: Option<(String, Option<u64>)> = self
            .db
            .query_row(
                "SELECT value, expiry FROM transfers WHERE id=?1",
                [id.to_string()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((row, expiry)) = row else {
            return reject(404, "unknown transfer");
        };
        Ok((serde_json::from_str(&row)?, expiry))
    }
    fn store(&self, transfer: &Transfer, expiry: Option<u64>) -> Result<()> {
        self.db.execute(
            "UPDATE transfers SET value=?2,expiry=?3 WHERE id=?1",
            params![
                transfer.create.id.to_string(),
                serde_json::to_string(transfer)?,
                expiry
            ],
        )?;
        Ok(())
    }
    fn live(&self) -> bool {
        now().saturating_sub(self.last_seen) < 45
    }
    fn paste_live(&self, transfer: &Transfer) -> bool {
        self.live()
            && self.presence.session.is_some()
            && transfer.create.paste_session == self.presence.session
    }
    fn prune(&self) -> Result<()> {
        self.db
            .execute("DELETE FROM preferences WHERE expiry<=?1", [now()])?;
        let mut list = self
            .db
            .prepare("SELECT id,value,expiry FROM transfers WHERE expiry IS NOT NULL")?;
        let records = list.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, u64>(2)?,
            ))
        })?;
        for row in records {
            let (id, value, expiry) = row?;
            let mut transfer: Transfer = serde_json::from_str(&value)?;
            if expiry <= now()
                || (transfer.create.action == Action::Paste && !self.paste_live(&transfer))
            {
                transfer.state = "expired".into();
                self.store(&transfer, None)?;
                let _ = fs::remove_dir_all(self.directory.join(parse_id(&id)?.to_string()));
            }
        }
        Ok(())
    }
    fn drop_pair(&self, id: Uuid) -> Result<Reply> {
        self.db.execute(
            "DELETE FROM preferences WHERE pair=?1 OR pair='routines:'||?1",
            [id.to_string()],
        )?;
        self.db
            .execute("DELETE FROM pairs WHERE id=?1", [id.to_string()])?;
        let mut list = self
            .db
            .prepare("SELECT value FROM transfers WHERE pair_id=?1 AND expiry IS NOT NULL")?;
        let rows = list.query_map([id.to_string()], |r| r.get::<_, String>(0))?;
        for row in rows {
            let mut data: Transfer = serde_json::from_str(&row?)?;
            data.state = "canceled".into();
            self.store(&data, None)?;
            let _ = fs::remove_dir_all(self.directory.join(data.create.id.to_string()));
        }
        json_ok(json!({"ok":true}))
    }
    fn control(&mut self, req: &mut Request) -> Result<Reply> {
        let pair = self.authenticate(req)?;
        let method = req.method().clone();
        let url = req.url().to_string();
        let path = url.split('/').collect::<Vec<_>>();
        if pair.is_none() {
            match (&method, path.as_slice()) {
                (&Method::Post, ["", "v1", "pairs"]) => {
                    let grant = PairGrant {
                        pair_id: Uuid::new_v4(),
                        token: random_secret(),
                        expires_at: now() + 300,
                    };
                    self.db.execute(
                        "INSERT INTO pairs VALUES (?1,?2,?3,0)",
                        params![
                            grant.pair_id.to_string(),
                            hash(&grant.token),
                            grant.expires_at
                        ],
                    )?;
                    return json_ok(json!(grant));
                }
                (&Method::Get, ["", "v1", "pairs"]) => {
                    let mut list = self.db.prepare(
                        "SELECT id,active,expires FROM pairs WHERE active=1 OR expires>?1",
                    )?;
                    let pairs=list.query_map([now()],|r|Ok(json!({"pair_id":r.get::<_,String>(0)?,"active":r.get::<_,i64>(1)?==1,"expires_at":r.get::<_,u64>(2)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
                    return json_ok(json!({"pairs":pairs}));
                }
                (&Method::Delete, ["", "v1", "pairs", id]) => {
                    let id = parse_id(id)?;
                    return self.drop_pair(id);
                }
                (&Method::Delete, ["", "v1", "pairs", id, "routines"]) => {
                    let id = parse_id(id)?;
                    self.active(id)?;
                    self.db.execute(
                        "DELETE FROM preferences WHERE pair=?1",
                        [format!("routines:{id}")],
                    )?;
                    return json_ok(json!({"ok":true}));
                }
                (&Method::Put, ["", "v1", "pairs", id, scope @ ("preferences" | "routines")]) => {
                    let id = parse_id(id)?;
                    self.active(id)?;
                    let slot = if *scope == "routines" {
                        format!("routines:{id}")
                    } else {
                        id.to_string()
                    };
                    let data: Preferences = read_json(req)?;
                    parse_id(&data.id.to_string())?;
                    ensure!(
                        data.version == 1
                            && (now() + 1..=now() + 86400).contains(&data.expires_at)
                            && data.ciphertext.len() <= 87382
                            && (17..=65536).contains(&decode(&data.ciphertext)?.len()),
                        "invalid preferences"
                    );
                    let stored: Option<String> = self
                        .db
                        .query_row(
                            "SELECT value FROM preferences WHERE pair=?1",
                            [&slot],
                            |row| row.get(0),
                        )
                        .optional()?;
                    let value = serde_json::to_string(&data)?;
                    if let Some(prior) = stored {
                        if serde_json::from_str::<Preferences>(&prior)?.id == data.id
                            && prior != value
                        {
                            return reject(409, "immutable envelope");
                        }
                    }
                    self.db.execute(
                        "INSERT OR REPLACE INTO preferences VALUES (?1,?2,?3)",
                        params![slot, value, data.expires_at],
                    )?;
                    return json_ok(json!({"id":data.id}));
                }
                (&Method::Post, ["", "v1", "presence"]) => {
                    let presence: Presence = read_json(req)?;
                    ensure!(
                        presence.folders.iter().all(|alias| valid_alias(alias)),
                        "invalid aliases"
                    );
                    if let Some(id) = presence.session {
                        parse_id(&id.to_string())?;
                    }
                    self.presence = presence;
                    self.last_seen = now();
                    self.prune()?;
                    return json_ok(json!({"ok":true}));
                }
                (&Method::Get, ["", "v1", "inbox"]) => {
                    let mut query=self.db.prepare("SELECT value FROM transfers WHERE expiry IS NOT NULL AND committed IS NOT NULL ORDER BY committed,rowid")?;
                    let rows = query.query_map([], |r| r.get::<_, String>(0))?;
                    let mut ids = Vec::new();
                    for row in rows {
                        let transfer: Transfer = serde_json::from_str(&row?)?;
                        if matches!(transfer.state.as_str(), "queued" | "received") {
                            ids.push(transfer.create.id);
                        }
                    }
                    return json_ok(json!({"ids":ids}));
                }
                _ => {}
            }
        } else if let Some(id) = pair {
            if method == Method::Post && url == "/v1/claim" {
                self.db
                    .execute("UPDATE pairs SET active=1 WHERE id=?1", [id.to_string()])?;
                return json_ok(json!({"ok":true}));
            }
            self.active(id)?;
            if method == Method::Delete && url == "/v1/claim" {
                return self.drop_pair(id);
            }
            if method == Method::Get && (url == "/v1/preferences" || url == "/v1/routines") {
                let slot = if url == "/v1/routines" {
                    format!("routines:{id}")
                } else {
                    id.to_string()
                };
                let value: Option<String> = self
                    .db
                    .query_row(
                        "SELECT value FROM preferences WHERE pair=?1 AND expiry>?2",
                        params![slot, now()],
                        |row| row.get(0),
                    )
                    .optional()?;
                return match value {
                    Some(text) => json_ok(serde_json::from_str(&text)?),
                    None => reject(404, "no preferences"),
                };
            }
            if method == Method::Get && url == "/v1/capabilities" {
                return json_ok(
                    json!({"name":self.name,"online":self.live(),"session":if self.live(){self.presence.session}else{None},"folders":self.presence.folders,"paste_controls":true}),
                );
            }
            if method == Method::Post && url == "/v1/transfers" {
                let create: Create = read_json(req)?;
                validate_create(&create)?;
                if let Ok((existing, _)) = self.transfer(create.id) {
                    if existing.pair_id == id
                        && serde_json::to_value(&existing.create)? == serde_json::to_value(&create)?
                    {
                        return json_ok(json!(existing));
                    }
                    return reject(409, "transfer ID already used");
                }
                if !self.live() {
                    return reject(409, "receiver offline");
                }
                let transfer = Transfer {
                    create,
                    pair_id: id,
                    state: "uploading".into(),
                    parts: Vec::new(),
                    signature: None,
                };
                if transfer.create.action == Action::Paste && !self.paste_live(&transfer) {
                    return reject(409, "paste session ended");
                }
                self.db.execute(
                    "INSERT INTO transfers(id,pair_id,value,expiry) VALUES (?1,?2,?3,?4)",
                    params![
                        transfer.create.id.to_string(),
                        id.to_string(),
                        serde_json::to_string(&transfer)?,
                        now() + 86400
                    ],
                )?;
                return json_ok(json!(transfer));
            }
        }
        let ["", "v1", "transfers", id, tail @ ..] = path.as_slice() else {
            return reject(404, "unknown endpoint");
        };
        let id = parse_id(id)?;
        let (mut transfer, expiry) = self.transfer(id)?;
        if pair.is_some_and(|pair| pair != transfer.pair_id) {
            return reject(404, "unknown transfer");
        }
        let folder = self.directory.join(id.to_string());
        match (&method, tail, pair) {
            (&Method::Get, [], _) => json_ok(json!(transfer)),
            (&Method::Put, ["chunks", index], Some(_)) => {
                let index = index.parse::<u32>()?;
                let size = part_size(transfer.create.bytes, index)? + 16;
                let bytes = body(req, size)?;
                ensure!(bytes.len() == size, "incorrect ciphertext length");
                let path = folder.join(index.to_string());
                if path.is_file() && transfer.parts.contains(&index) {
                    if fs::read(&path)? == bytes {
                        return json_ok(json!({"ok":true}));
                    }
                    return reject(409, "chunk already committed");
                }
                if transfer.state != "uploading" {
                    return reject(409, "transfer is no longer uploading");
                }
                config::private_dir(&folder)?;
                let mut staged = tempfile::NamedTempFile::new_in(&folder)?;
                staged.write_all(&bytes)?;
                staged.as_file().sync_all()?;
                match staged.persist_noclobber(&path) {
                    Ok(_) => {}
                    Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
                        if fs::read(&path)? != bytes {
                            return reject(409, "chunk already committed");
                        }
                    }
                    Err(error) => return Err(error.into()),
                }
                transfer.parts.push(index);
                self.store(&transfer, expiry)?;
                json_ok(json!({"ok":true}))
            }
            (&Method::Post, ["complete"], Some(_)) => {
                if transfer.state != "uploading" {
                    if matches!(transfer.state.as_str(), "expired" | "canceled") {
                        return reject(409, "transfer ended");
                    }
                    return json_ok(json!(transfer));
                }
                if transfer.parts.len() != parts(transfer.create.bytes) as usize {
                    return reject(409, "chunks missing");
                }
                if !self.live()
                    || (transfer.create.action == Action::Paste && !self.paste_live(&transfer))
                {
                    return reject(409, "receiver or session unavailable");
                }
                transfer.state = "queued".into();
                let expiry = now()
                    + if transfer.create.action == Action::Paste {
                        60
                    } else {
                        86400
                    };
                self.db.execute(
                    "UPDATE transfers SET value=?2, expiry=?3, committed=?4 WHERE id=?1",
                    params![
                        id.to_string(),
                        serde_json::to_string(&transfer)?,
                        expiry,
                        now()
                    ],
                )?;
                super::receiver::wake_direct();
                json_ok(json!(transfer))
            }
            (&Method::Delete, [], Some(_)) => {
                if !matches!(transfer.state.as_str(), "uploading" | "queued" | "canceled") {
                    return reject(409, "transfer already processed");
                }
                transfer.state = "canceled".into();
                self.store(&transfer, None)?;
                let _ = fs::remove_dir_all(folder);
                json_ok(json!(transfer))
            }
            (&Method::Post, ["result"], None) => {
                let result: Outcome = read_json(req)?;
                ensure!(
                    decode(&result.signature)?.len() == 32,
                    "invalid result signature"
                );
                if transfer.state == result.state
                    && transfer.signature.as_deref() == Some(result.signature.as_str())
                {
                    return json_ok(json!({"ok":true}));
                }
                let accepted = matches!(transfer.state.as_str(), "queued" | "received");
                if !accepted {
                    return reject(409, "transfer has ended");
                }
                let terminal = matches!(
                    result.state.as_str(),
                    "copied" | "saved" | "paste_requested" | "failed" | "outcome_unknown"
                );
                ensure!(
                    terminal || result.state == "received",
                    "unknown result state"
                );
                transfer.state = result.state;
                transfer.signature = Some(result.signature);
                self.store(&transfer, if terminal { None } else { expiry })?;
                if terminal {
                    let _ = fs::remove_dir_all(folder);
                }
                json_ok(json!({"ok":true}))
            }
            _ => reject(404, "unknown endpoint"),
        }
    }
    fn chunk(&self, req: &Request) -> Result<Option<fs::File>> {
        let url = req.url();
        let parts = url.split('/').collect::<Vec<_>>();
        let ["", "v1", "transfers", id, "chunks", index] = parts.as_slice() else {
            return Ok(None);
        };
        if req.method() != &Method::Get {
            return Ok(None);
        }
        if self.authenticate(req)?.is_some() {
            return reject(401, "receiver credentials required");
        }
        let id = parse_id(id)?;
        let index = index.parse::<u32>()?;
        let (transfer, _) = self.transfer(id)?;
        if !matches!(transfer.state.as_str(), "queued" | "received")
            || !transfer.parts.contains(&index)
        {
            return reject(404, "chunk unavailable");
        }
        Ok(Some(fs::File::open(
            self.directory.join(id.to_string()).join(index.to_string()),
        )?))
    }
}

pub fn bind(root: &Path, listen: &str, name: String, token: &str) -> Result<Server> {
    let addr: SocketAddr = listen.parse()?;
    ensure!(
        addr.ip().is_loopback() && addr.port() != 0,
        "direct endpoint must use a fixed loopback address"
    );
    config::private_dir(&root.join("direct-chunks"))?;
    let _ = (name, token);
    Server::http(addr).map_err(|_| anyhow!("could not bind the local direct receiver"))
}
pub fn serve(server: Server, root: &Path, name: String, token: String) -> Result<()> {
    let db = Connection::open(root.join("direct.sqlite"))?;
    let mut direct = Direct::new(db, root, name, token)?;
    serve_requests(server, &mut direct)
}

impl Direct {
    fn new(db: Connection, root: &Path, name: String, token: String) -> Result<Self> {
        db.execute_batch("PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS preferences(pair TEXT PRIMARY KEY, value TEXT NOT NULL, expiry INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS pairs(id TEXT PRIMARY KEY, token BLOB NOT NULL, expires INTEGER NOT NULL, active INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS transfers(id TEXT PRIMARY KEY, pair_id TEXT NOT NULL, value TEXT NOT NULL, expiry INTEGER, committed INTEGER);")?;
        Ok(Direct {
            db,
            directory: root.join("direct-chunks"),
            receiver_hash: hash(&token),
            name,
            presence: Presence {
                session: None,
                folders: Vec::new(),
            },
            last_seen: 0,
        })
    }
}

fn serve_requests(server: Server, direct: &mut Direct) -> Result<()> {
    loop {
        direct.prune()?;
        let Some(mut req) = server.recv_timeout(Duration::from_secs(2))? else {
            continue;
        };
        let reply = match direct.chunk(&req) {
            Ok(Some(file)) => {
                let mime = Header::from_bytes("Content-Type", "application/octet-stream").unwrap();
                let _ = req.respond(
                    Response::from_file(file)
                        .with_header(mime)
                        .with_header(Header::from_bytes("Cache-Control", "no-store").unwrap()),
                );
                continue;
            }
            Ok(None) => direct.control(&mut req),
            Err(error) => Err(error),
        };
        let (status, data) = reply.unwrap_or_else(|error| {
            let (status, message) = error
                .downcast_ref::<HttpError>()
                .map_or((400, "invalid request"), |http| (http.0, http.1));
            (status, json!({"error":message}))
        });
        let _ = req.respond(
            Response::from_string(data.to_string())
                .with_status_code(StatusCode(status))
                .with_header(Header::from_bytes("Cache-Control", "no-store").unwrap())
                .with_header(Header::from_bytes("Content-Type", "application/json").unwrap()),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tiny_http::TestRequest;

    #[test]
    fn routine_delivery_is_separate_from_preferences_and_removed_on_revocation() -> Result<()> {
        let receiver = random_secret();
        let mut host = Direct::new(
            Connection::open_in_memory()?,
            Path::new("."),
            "Desktop".into(),
            receiver.clone(),
        )?;
        let pair = Uuid::new_v4();
        let phone = random_secret();
        host.db.execute(
            "INSERT INTO pairs VALUES (?1,?2,?3,1)",
            params![pair.to_string(), hash(&phone), now() + 300],
        )?;
        let mut request = |token: &str, method: Method, path: &str, body: &'static str| {
            let mut req = TestRequest::new()
                .with_method(method)
                .with_path(path)
                .with_header(
                    Header::from_bytes("Authorization", format!("Bearer {token}")).unwrap(),
                )
                .with_body(body)
                .into();
            host.control(&mut req)
        };
        let prefs = format!("/v1/pairs/{pair}/preferences");
        let routines = format!("/v1/pairs/{pair}/routines");
        let payload = |byte| -> &'static str {
            // tiny_http's test builder requires static bodies.
            Box::leak(
                json!({"version":1, "id":Uuid::new_v4(),
                "ciphertext":encode(&[byte;32]),"expires_at":now()+90})
                .to_string()
                .into_boxed_str(),
            )
        };
        let original = payload(1);
        let update = payload(2);
        request(&receiver, Method::Put, &prefs, original)?;
        assert!(request(&phone, Method::Get, "/v1/routines", "").is_err());
        assert!(request(&phone, Method::Put, &routines, update).is_err());
        request(&receiver, Method::Put, &routines, update)?;
        assert_eq!(
            request(&phone, Method::Get, "/v1/routines", "")?.1,
            serde_json::from_str::<Value>(update)?
        );
        request(&receiver, Method::Delete, &routines, "")?;
        assert!(request(&phone, Method::Get, "/v1/routines", "").is_err());
        assert_eq!(
            request(&phone, Method::Get, "/v1/preferences", "")?.1,
            serde_json::from_str::<Value>(original)?
        );
        request(&receiver, Method::Put, &routines, update)?;
        request(&receiver, Method::Delete, &format!("/v1/pairs/{pair}"), "")?;
        assert!(request(&phone, Method::Get, "/v1/routines", "").is_err());
        assert_eq!(
            host.db
                .query_row("SELECT COUNT(*) FROM preferences", [], |row| row
                    .get::<_, i64>(0))?,
            0
        );
        Ok(())
    }
}
