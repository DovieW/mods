//! Notifications are hints only. A socket cannot deliver a command or alter the inbox filter.
use anyhow::{ensure, Context, Result};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender},
        Arc,
    },
    time::Duration,
};
use tungstenite::{
    client::{connect_with_config, IntoClientRequest},
    protocol::WebSocketConfig,
    stream::MaybeTlsStream,
};

pub struct Events {
    queue: Receiver<()>,
    connected: Arc<AtomicBool>,
}

impl Events {
    pub fn spawn(base: String, token: String) -> Self {
        let (sender, queue) = mpsc::sync_channel(1);
        let connected = Arc::new(AtomicBool::new(false));
        let online = Arc::clone(&connected);
        std::thread::spawn(move || {
            let mut delay = 2;
            loop {
                let _ = listen(&base, &token, &sender, &online);
                if online.swap(false, Ordering::Relaxed) {
                    delay = 2;
                }
                std::thread::sleep(Duration::from_secs(delay));
                delay = (delay * 2).min(45);
            }
        });
        Self { queue, connected }
    }

    pub fn mode(&self, hint: bool) -> &'static str {
        if hint {
            "websocket"
        } else if self.connected.load(Ordering::Relaxed) {
            "forced-polling"
        } else {
            "polling"
        }
    }

    pub fn wait(&self, timeout: Duration) -> bool {
        self.queue.recv_timeout(timeout).is_ok()
    }
}

fn listen(base: &str, token: &str, queue: &SyncSender<()>, connected: &AtomicBool) -> Result<()> {
    let host = base
        .strip_prefix("https://")
        .context("encrypted event route required")?;
    let mut request = format!("wss://{host}/v1/events").into_client_request()?;
    *request.headers_mut() = {
        let mut headers = request.headers().clone();
        headers.extend(super::receiver::access_headers(base)?);
        let mut credential = tungstenite::http::HeaderValue::from_str(&format!("Bearer {token}"))?;
        credential.set_sensitive(true);
        headers.insert("authorization", credential);
        headers
    };
    let config = WebSocketConfig::default()
        .max_message_size(Some(1024))
        .max_frame_size(Some(1024));
    let (mut socket, _) = connect_with_config(request, Some(config), 0)?;
    if let MaybeTlsStream::Rustls(tls) = socket.get_mut() {
        tls.sock.set_read_timeout(Some(Duration::from_secs(55)))?;
        tls.sock.set_write_timeout(Some(Duration::from_secs(5)))?;
    }
    loop {
        match socket.read()? {
            tungstenite::Message::Text(text) => {
                ensure!(
                    serde_json::from_str::<serde_json::Value>(&text)?
                        == serde_json::json!({"changed":true}),
                    "invalid hint"
                );
                connected.store(true, Ordering::Relaxed);
                let _ = queue.try_send(());
            }
            tungstenite::Message::Ping(_) | tungstenite::Message::Pong(_) => {
                socket.flush()?;
            }
            _ => return Ok(()),
        }
    }
}
