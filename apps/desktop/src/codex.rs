use serde_json::{json, Value};

pub fn request(value: &Value) -> Option<Value> {
    let fields = value.as_object()?;
    let action = fields.get("action")?.as_str()?;
    #[cfg(target_os = "linux")]
    let result = match action {
        "codex-candidates" if fields.len() == 2 => {
            let seconds = fields.get("seconds")?.as_u64()?;
            (1..=3600).contains(&seconds).then_some(())?;
            linux::candidates(seconds)
        }
        "codex-paste" if fields.len() == 5 => {
            let key = fields.get("key")?.as_str()?;
            let at = fields.get("expectedAt")?.as_u64()?;
            let expires = fields.get("expiresAt")?.as_u64()?;
            let seconds = fields.get("seconds")?.as_u64()?;
            (1..=3600).contains(&seconds).then_some(())?;
            linux::paste(key, at, seconds, expires).map(|()| json!({"ok":true}))
        }
        _ => return None,
    };
    #[cfg(not(target_os = "linux"))]
    let result: Result<Value, &str> = match action {
        "codex-candidates" | "codex-paste" => Err("unsupported"),
        _ => return None,
    };
    Some(result.unwrap_or_else(|code| json!({"ok":false,"code":code})))
}

#[cfg(target_os = "linux")]
pub use linux::remember;

#[cfg(target_os = "linux")]
mod linux {
    use serde::{Deserialize, Serialize};
    use serde_json::{json, Value};
    use std::{
        env, fs,
        io::{BufRead, BufReader, Read, Write},
        os::unix::{
            fs::{DirBuilderExt, FileTypeExt, MetadataExt, OpenOptionsExt},
            net::UnixStream,
        },
        path::{Path, PathBuf},
        process::{Command, Stdio},
        time::{Duration, SystemTime, UNIX_EPOCH},
    };

    const LIMIT: usize = 32;
    const MAX_AGE: u64 = 3_600_000;
    const UNAVAILABLE: &str = "target_unavailable";
    const MAX_IMAGE: u64 = 32 * 1024 * 1024;

    #[derive(Serialize, Deserialize)]
    struct Target {
        socket: PathBuf,
        pane: String,
        terminal: String,
        session: Option<String>,
        pid: u32,
        birth: u64,
        at: u64,
    }

    impl Target {
        fn key(&self) -> String {
            format!("{}-{}", self.pid, self.birth)
        }

        fn current(&self) -> bool {
            inspect(&self.socket, &self.pane).is_ok_and(|current| {
                current.terminal == self.terminal
                    && current.session == self.session
                    && current.pid == self.pid
                    && current.birth == self.birth
            })
        }
    }

    fn now() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |time| time.as_millis() as u64)
    }

    fn directory() -> Result<PathBuf, &'static str> {
        let runtime = PathBuf::from(env::var_os("XDG_RUNTIME_DIR").ok_or(UNAVAILABLE)?);
        let folder = runtime.join("browser-mods-codex");
        match fs::DirBuilder::new().mode(0o700).create(&folder) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err(UNAVAILABLE),
        }
        let info = folder.symlink_metadata().map_err(|_| UNAVAILABLE)?;
        if !info.is_dir()
            || info.mode() & 0o077 != 0
            || runtime.metadata().map_err(|_| UNAVAILABLE)?.uid() != info.uid()
        {
            return Err(UNAVAILABLE);
        }
        Ok(folder)
    }

    fn herdr(socket: &Path, method: &str, params: Value) -> Result<Value, &'static str> {
        let info = socket.symlink_metadata().map_err(|_| UNAVAILABLE)?;
        let home = PathBuf::from(env::var_os("HOME").ok_or(UNAVAILABLE)?);
        if !info.file_type().is_socket()
            || info.uid() != home.metadata().map_err(|_| UNAVAILABLE)?.uid()
        {
            return Err(UNAVAILABLE);
        }
        let mut stream = UnixStream::connect(socket).map_err(|_| UNAVAILABLE)?;
        let timeout = Some(Duration::from_millis(350));
        stream.set_read_timeout(timeout).map_err(|_| UNAVAILABLE)?;
        stream.set_write_timeout(timeout).map_err(|_| UNAVAILABLE)?;
        let request = json!({"id":"browser-mods","method":method,"params":params});
        writeln!(stream, "{request}").map_err(|_| UNAVAILABLE)?;
        let mut line = String::new();
        BufReader::new(stream)
            .take(65536)
            .read_line(&mut line)
            .map_err(|_| UNAVAILABLE)?;
        let response = serde_json::from_str::<Value>(&line).map_err(|_| UNAVAILABLE)?;
        if response["id"] != "browser-mods" || response.get("error").is_some() {
            return Err(UNAVAILABLE);
        }
        response.get("result").cloned().ok_or(UNAVAILABLE)
    }

    fn birth(pid: u32) -> Option<u64> {
        let file = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        file.rsplit_once(')')?
            .1
            .split_whitespace()
            .nth(19)?
            .parse()
            .ok()
    }

    fn inspect(socket: &Path, pane: &str) -> Result<Target, &'static str> {
        let result = herdr(socket, "pane.get", json!({"pane_id":pane}))?;
        let entry = &result["pane"];
        if entry["agent"] != "codex"
            || !matches!(entry["agent_status"].as_str(), Some("idle" | "done"))
        {
            return Err(UNAVAILABLE);
        }
        let terminal = entry["terminal_id"].as_str().ok_or(UNAVAILABLE)?;
        let session = entry["agent_session"]["value"].as_str().map(str::to_owned);
        let result = herdr(socket, "pane.process_info", json!({"pane_id":pane}))?;
        let processes = result["process_info"]["foreground_processes"]
            .as_array()
            .ok_or(UNAVAILABLE)?;
        let mut codex = processes.iter().filter_map(|process| {
            if process["name"] != "codex" {
                return None;
            }
            let pid = u32::try_from(process["pid"].as_u64()?).ok()?;
            let executable = fs::read_link(format!("/proc/{pid}/exe")).ok()?;
            (executable.file_name()?.to_str()? == "codex"
                && fs::read(format!("/proc/{pid}/environ"))
                    .ok()?
                    .split(|&byte| byte == 0)
                    .any(|entry| {
                        entry.strip_prefix(b"HERDR_SOCKET_PATH=")
                            == Some(socket.as_os_str().as_encoded_bytes())
                    }))
            .then_some(pid)
        });
        let pid = codex.next().ok_or(UNAVAILABLE)?;
        if codex.next().is_some() {
            return Err(UNAVAILABLE);
        }
        Ok(Target {
            socket: socket.to_owned(),
            pane: pane.into(),
            terminal: terminal.into(),
            session,
            pid,
            birth: birth(pid).ok_or(UNAVAILABLE)?,
            at: now(),
        })
    }

    fn entries(folder: &Path) -> Vec<Target> {
        let time = now();
        let mut entries = Vec::new();
        if let Ok(files) = fs::read_dir(folder) {
            for file in files.flatten() {
                let path = file.path();
                let Ok(info) = path.symlink_metadata() else {
                    continue;
                };
                if !info.is_file() {
                    continue;
                }
                if path.extension().is_some_and(|ext| ext == "png") {
                    if info
                        .modified()
                        .ok()
                        .and_then(|at| at.elapsed().ok())
                        .is_some_and(|age| age.as_secs() > 86400)
                    {
                        let _ = fs::remove_file(path);
                    }
                    continue;
                }
                if !path.extension().is_some_and(|ext| ext == "json") || info.len() > 4096 {
                    continue;
                }
                let Some(target) = fs::read(&path)
                    .ok()
                    .and_then(|bytes| serde_json::from_slice::<Target>(&bytes).ok())
                else {
                    continue;
                };
                if time
                    .checked_sub(target.at)
                    .is_some_and(|age| age <= MAX_AGE)
                    && birth(target.pid) == Some(target.birth)
                {
                    entries.push(target);
                } else {
                    let _ = fs::remove_file(path);
                }
            }
        }
        entries.sort_by_key(|entry| std::cmp::Reverse(entry.at));
        for removed in entries.iter().skip(LIMIT) {
            let _ = fs::remove_file(folder.join(format!("{}.json", removed.key())));
        }
        entries.truncate(LIMIT);
        entries
    }

    pub fn remember() -> Result<(), &'static str> {
        let pane = env::var("HERDR_PANE_ID").map_err(|_| UNAVAILABLE)?;
        let socket = PathBuf::from(env::var_os("HERDR_SOCKET_PATH").ok_or(UNAVAILABLE)?);
        let entry = inspect(&socket, &pane)?;
        let folder = directory()?;
        let temporary = folder.join(format!("remember-{}.tmp", std::process::id()));
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&temporary)
            .map_err(|_| UNAVAILABLE)?;
        let saved = serde_json::to_writer(&mut file, &entry).is_ok()
            && fs::rename(&temporary, folder.join(format!("{}.json", entry.key()))).is_ok();
        if !saved {
            let _ = fs::remove_file(&temporary);
            return Err(UNAVAILABLE);
        }
        entries(&folder);
        Ok(())
    }

    pub fn candidates(seconds: u64) -> Result<Value, &'static str> {
        let time = now();
        let candidates: Vec<_> = entries(&directory()?)
            .into_iter()
            .filter(|entry| {
                time.checked_sub(entry.at)
                    .is_some_and(|age| age <= seconds * 1000)
            })
            .map(|entry| json!({"at":entry.at,"key":entry.key()}))
            .collect();
        Ok(json!({"ok":true,"candidates":candidates}))
    }

    fn screenshot(folder: &Path) -> Result<PathBuf, &'static str> {
        let path = folder.join(format!("screenshot-{}-{}.png", now(), std::process::id()));
        let mut child = Command::new("/usr/bin/timeout")
            .args(["1.5s", "/usr/bin/wl-paste", "--type", "image/png"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| UNAVAILABLE)?;
        let mut bytes = Vec::new();
        let result = child
            .stdout
            .take()
            .ok_or(UNAVAILABLE)?
            .take(MAX_IMAGE + 1)
            .read_to_end(&mut bytes);
        let status = child.wait().map_err(|_| UNAVAILABLE)?;
        if result.is_err()
            || !status.success()
            || bytes.len() as u64 > MAX_IMAGE
            || !bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        {
            return Err(UNAVAILABLE);
        }
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)
            .map_err(|_| UNAVAILABLE)?;
        if file.write_all(&bytes).is_err() {
            let _ = fs::remove_file(&path);
            return Err(UNAVAILABLE);
        }
        Ok(path)
    }

    pub fn paste(key: &str, at: u64, seconds: u64, expires: u64) -> Result<(), &'static str> {
        let time = now();
        if expires < time
            || expires - time > 5000
            || time.checked_sub(at).is_none_or(|age| age > seconds * 1000)
        {
            return Err(UNAVAILABLE);
        }
        let folder = directory()?;
        let target = entries(&folder)
            .into_iter()
            .find(|entry| entry.key() == key && entry.at == at)
            .ok_or(UNAVAILABLE)?;
        if !target.current() {
            return Err(UNAVAILABLE);
        }
        let path = screenshot(&folder)?;
        let Some(path_text) = path.to_str().filter(|path| {
            path.bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"/-._".contains(&byte))
        }) else {
            let _ = fs::remove_file(&path);
            return Err(UNAVAILABLE);
        };
        if !target.current() || now() > expires || now().saturating_sub(at) > seconds * 1000 {
            let _ = fs::remove_file(&path);
            return Err(UNAVAILABLE);
        }
        // The bracketed paste contains a filename only. Never send Enter.
        // A lost reply after dispatch is ambiguous and must prevent fallback.
        herdr(
            &target.socket,
            "pane.send_text",
            json!({
                "pane_id":target.pane, "text":format!("\x1b[200~{path_text}\x1b[201~")
            }),
        )
        .map_err(|_| "codex_paste_uncertain")?;
        Ok(())
    }
}
