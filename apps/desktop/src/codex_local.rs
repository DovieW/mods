use anyhow::{bail, ensure, Context, Result};
use rand::RngCore;
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    net::TcpListener,
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    time::Duration,
};
use tungstenite::{
    accept_hdr,
    handshake::server::{Request, Response},
    protocol::Role,
    Message, WebSocket,
};

const ORIGIN: &str = "chrome-extension://heohbljjdnlklnheaohejlgkakcbfdhe";

pub fn run() -> Result<()> {
    let listener = TcpListener::bind("127.0.0.1:8878")?;
    let mut random = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut random);
    let code = hex::encode(random);
    eprintln!(
        "Desktop Mods localhost is listening on 127.0.0.1:8878.\nPairing code (one use)\n{code}"
    );
    let pairing = Arc::new(Mutex::new(Some(code)));
    let tokens = Arc::new(Mutex::new(HashSet::<String>::new()));
    for incoming in listener.incoming() {
        let stream = incoming?;
        let pairing = pairing.clone();
        let tokens = tokens.clone();
        std::thread::spawn(move || {
            let result = (|| -> Result<()> {
                stream.set_read_timeout(Some(Duration::from_secs(20)))?;
                let write_stream = stream.try_clone()?;
                let mut socket = accept_hdr(stream, |request: &Request, response: Response| {
                    if request
                        .headers()
                        .get("origin")
                        .and_then(|v| v.to_str().ok())
                        != Some(ORIGIN)
                        || request.uri().path() != "/codex"
                    {
                        return Err(tungstenite::http::Response::builder()
                            .status(403)
                            .body(Some("Forbidden".into()))
                            .unwrap());
                    }
                    Ok(response)
                })?;
                let auth: Value = serde_json::from_str(socket.read()?.to_text()?)?;
                let token = if let Some(code) = auth["pair"].as_str() {
                    let mut pending = pairing.lock().unwrap();
                    ensure!(pending.as_deref() == Some(code), "invalid_pairing_code");
                    *pending = None;
                    let token =
                        uuid::Uuid::new_v4().to_string() + &uuid::Uuid::new_v4().to_string();
                    tokens.lock().unwrap().insert(token.clone());
                    socket.send(Message::Text(json!({"paired":token}).to_string().into()))?;
                    token
                } else {
                    auth["token"].as_str().context("missing_token")?.to_string()
                };
                ensure!(tokens.lock().unwrap().contains(&token), "invalid_token");
                let first: Value = serde_json::from_str(socket.read()?.to_text()?)?;
                ensure!(
                    first["action"] == "codex-session" && first["protocol"] == 1,
                    "invalid_session"
                );
                let mut child = Command::new(std::env::current_exe()?)
                    .args(["browser-codex", "stdio-bridge"])
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .spawn()?;
                let mut input = child.stdin.take().context("missing_stdin")?;
                crate::respond(&mut input, &first)?;
                let mut output = child.stdout.take().context("missing_stdout")?;
                let mut writer = WebSocket::from_raw_socket(write_stream, Role::Server, None);
                let reading = std::thread::spawn(move || {
                    while let Ok(frame) = crate::read_request(&mut output) {
                        if writer
                            .send(Message::Text(frame.to_string().into()))
                            .is_err()
                        {
                            break;
                        }
                    }
                    let _ = writer.close(None);
                });
                socket.get_mut().set_read_timeout(None)?;
                while let Ok(message) = socket.read() {
                    if message.is_close() {
                        break;
                    }
                    if !message.is_text() {
                        continue;
                    }
                    let Ok(text) = message.to_text() else {
                        break;
                    };
                    if text.len() > 1_048_576 {
                        break;
                    }
                    let Ok(value) = serde_json::from_str::<Value>(text) else {
                        break;
                    };
                    if crate::respond(&mut input, &value).is_err() {
                        break;
                    }
                }
                drop(input);
                let _ = child.kill();
                let _ = child.wait();
                let _ = reading.join();
                Ok(())
            })();
            if result.is_err() {
                eprintln!("Localhost Codex connection ended.");
            }
        });
    }
    bail!("localhost_listener_stopped")
}
