//! A focused field holds a native port. The receiver asks it a fresh question
//! at each boundary. No browser state, hostnames or content are cached here.
use crate::remote::config;
use anyhow::{ensure, Result};
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, Read, Write},
    net::{TcpListener, TcpStream},
    path::Path,
    time::Duration,
};
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Answer {
    pub field: String,
    pub rule: String,
}
fn bounded(stream: &TcpStream) -> io::Result<()> {
    let timeout = Some(Duration::from_millis(450));
    stream.set_read_timeout(timeout)?;
    stream.set_write_timeout(timeout)
}
pub fn serve() -> Result<()> {
    let folder = config::root()?.join("focused-browser");
    config::private_dir(&folder)?;
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let port = listener.local_addr()?.port();
    let mut secret = [0u8; 32];
    OsRng.fill_bytes(&mut secret);
    let mut file = tempfile::Builder::new()
        .prefix(&format!("{port}-"))
        .tempfile_in(&folder)?;
    file.write_all(&secret)?;
    let path = file.path().to_owned();
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    // EOF follows blur, navigation, worker exit or removal. A pending
    // accept must not prolong the lifetime of a disconnected native port.
    std::thread::spawn(move || {
        let mut input = io::stdin().lock();
        while let Ok(value) = crate::read_request(&mut input) {
            if tx.send(value).is_err() {
                return;
            }
        }
        let _ = fs::remove_file(path);
        std::process::exit(0);
    });
    for client in listener.incoming() {
        let Ok(mut socket) = client else { break };
        bounded(&socket)?;
        let mut supplied = [0; 33];
        if socket.read_exact(&mut supplied).is_err() || supplied[..32] != secret {
            continue;
        }
        let phase = match supplied[32] {
            0 => "check",
            1 => "paste",
            2 => "enter",
            _ => continue,
        };
        let id = Uuid::new_v4().to_string();
        crate::respond(io::stdout().lock(), &json!({"id":id,"phase":phase}))?;
        let response = rx.recv_timeout(Duration::from_millis(420))?;
        ensure!(response["id"] == id);
        let answer = serde_json::from_value::<Answer>(response["answer"].clone())
            .ok()
            .filter(|a| {
                Uuid::parse_str(&a.field).is_ok()
                    && matches!(a.rule.as_str(), "enter" | "paste" | "default" | "block")
            });
        socket.write_all(&serde_json::to_vec(&answer)?)?;
    }
    Ok(())
}
pub fn check(root: &Path, phase: &str) -> Option<Answer> {
    let folder = root.join("focused-browser");
    let mut active = None;
    for (i, entry) in fs::read_dir(folder).ok()?.enumerate() {
        if i >= 24 {
            return None;
        }
        let entry = entry.ok()?;
        let name = entry.file_name();
        let port: u16 = name.to_str()?.split_once('-')?.0.parse().ok()?;
        if !entry.file_type().ok()?.is_file() {
            return None;
        }
        let secret: [u8; 32] = fs::read(entry.path()).ok()?.try_into().ok()?;
        let mut stream = match TcpStream::connect_timeout(
            &([127, 0, 0, 1], port).into(),
            Duration::from_millis(80),
        ) {
            Ok(s) => s,
            Err(e) if e.kind() == io::ErrorKind::ConnectionRefused => {
                let _ = fs::remove_file(entry.path());
                continue;
            }
            _ => return None,
        };
        bounded(&stream).ok()?;
        let mut query = secret.to_vec();
        query.push(match phase {
            "check" => 0,
            "paste" => 1,
            "enter" => 2,
            _ => return None,
        });
        stream.write_all(&query).ok()?;
        let value: Value = serde_json::from_reader(stream.take(256)).ok()?;
        if !value.is_null() {
            if active.is_some() {
                return None;
            }
            active = Some(serde_json::from_value(value).ok()?);
        }
    }
    active
}
