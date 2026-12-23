use serde_json::{json, Value};
use std::{
    env, fs, io,
    path::PathBuf,
    process::{Child, Command, Stdio},
};

#[cfg(not(windows))]
pub const COMPANION: &str = "browser-mods-ai";
#[cfg(windows)]
pub const COMPANION: &str = "browser-mods-ai.exe";

fn key_path() -> Option<PathBuf> {
    #[cfg(target_os = "linux")]
    let config = env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))?
        .join("browser-mods");
    #[cfg(target_os = "windows")]
    let config = env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)?
        .join("Browser Mods")
        .join("Helper");
    Some(config.join("openai-api-key"))
}

fn valid_key(value: &str) -> bool {
    (20..=512).contains(&value.len())
        && value.starts_with("sk-")
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn api_key(action: &str) -> Result<String, &'static str> {
    // Preserve existing standalone credentials. Sharing follows the browser integration setting.
    match legacy_api_key() {
        Err("key_missing") => crate::broker::audio_access(action)
            .filter(|allowed| *allowed)
            .map(|_| "desktop".into())
            .ok_or("key_missing"),
        other => other,
    }
}

fn legacy_api_key() -> Result<String, &'static str> {
    if let Ok(value) = env::var("OPENAI_API_KEY") {
        if valid_key(value.trim()) {
            return Ok(value.trim().into());
        }
    }
    let path = key_path().ok_or("key_missing")?;
    let info = path.symlink_metadata().map_err(|_| "key_missing")?;
    if !info.is_file() || info.len() > 1024 {
        return Err("key_file_private");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if info.permissions().mode() & 0o077 != 0 {
            return Err("key_file_private");
        }
    }
    let data = fs::read_to_string(path).map_err(|_| "key_missing")?;
    if !valid_key(data.trim()) {
        return Err("key_invalid");
    }
    Ok(data.trim().into())
}

fn companion() -> Result<PathBuf, &'static str> {
    let path = env::current_exe()
        .ok()
        .map(|main| main.with_file_name(COMPANION))
        .ok_or("helper_missing")?;
    if !fs::symlink_metadata(&path).is_ok_and(|stat| stat.is_file()) {
        return Err("helper_missing");
    }
    Ok(path)
}

fn launch(output: Stdio, playwright: bool) -> Result<Child, &'static str> {
    let path = companion()?;
    let start_dir = path.parent().ok_or("helper_missing")?;
    let mut command = Command::new(&path);
    command
        .current_dir(start_dir)
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(output)
        .stderr(Stdio::null());
    if playwright {
        command.arg("--desktop-browser-actions");
    }
    // Only platform certificate and local audio discovery settings are inherited.
    for name in [
        "APPDATA",
        "HOME",
        "LOCALAPPDATA",
        "PATH",
        "PULSE_SERVER",
        "PULSE_COOKIE",
        "SSL_CERT_DIR",
        "SSL_CERT_FILE",
        "SYSTEMROOT",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "XDG_CONFIG_HOME",
        "XDG_DATA_HOME",
        "XDG_RUNTIME_DIR",
    ] {
        if let Some(value) = env::var_os(name) {
            command.env(name, value);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    command.spawn().map_err(|_| "helper_missing")
}

fn start(output: Stdio, request: &Value) -> Result<Child, &'static str> {
    // This operation always goes through inference.py and its account selection.
    let api_key = if request["action"] == "speech-transcribe" {
        String::from("desktop")
    } else {
        api_key(request["action"].as_str().unwrap_or(""))?
    };
    let mut child = launch(output, false)?;
    let sent = child.stdin.as_mut().is_some_and(|input| {
        crate::respond(input, &json!({"apiKey": api_key, "request": request})).is_ok()
    });
    if sent {
        Ok(child)
    } else {
        let _ = child.kill();
        let _ = child.wait();
        Err("helper_missing")
    }
}

fn single(request: &Value) -> Result<Value, &'static str> {
    let mut child = start(Stdio::piped(), request)?;
    drop(child.stdin.take());
    let answer = child
        .stdout
        .take()
        .and_then(|output| crate::read_request(output).ok());
    let _ = child.wait();
    answer.ok_or("openai_unavailable")
}

pub fn request(value: &Value) -> Option<Value> {
    let answer = match value["action"].as_str()? {
        "ai-status" if *value == json!({"action":"ai-status"}) => {
            companion().and_then(|_| api_key("ai-status")).map(|_| {
                json!({
                    "ok":true, "desktop":cfg!(target_os = "linux"), "meetingProtocol":2, "voiceNoteProtocol":1
                })
            })
        }
        "theme-choice" | "meeting-transcribe" | "meeting-summarize" => single(value),
        _ => return None,
    };
    Some(answer.unwrap_or_else(|code| json!({"ok":false, "code":code})))
}

pub fn serve(request: &Value) -> io::Result<()> {
    relay(start(Stdio::inherit(), request), "meeting_lost")
}

// The configured extension invokes a single approved operation. No provider
// credentials, API calls or extension-supplied process arguments are involved.
pub fn serve_playwright() -> io::Result<()> {
    relay(launch(Stdio::inherit(), true), "browser_action_lost")
}

fn relay(started: Result<Child, &'static str>, lost: &str) -> io::Result<()> {
    let mut child = match started {
        Ok(child) => child,
        Err(code) => {
            return crate::respond(io::stdout().lock(), &json!({"event":"error","code":code}))
        }
    };
    let mut child_input = child
        .stdin
        .take()
        .ok_or_else(|| io::Error::other("Missing companion input"))?;
    std::thread::spawn(move || {
        let mut input = io::stdin().lock();
        while let Ok(frame) = crate::read_request(&mut input) {
            if crate::respond(&mut child_input, &frame).is_err() || frame["action"] == "stop" {
                break;
            }
        }
    });
    let status = child.wait()?;
    if !status.success() {
        crate::respond(io::stdout().lock(), &json!({"event":"error","code":lost}))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credential_syntax_is_bounded() {
        assert!(valid_key("sk-test-native-content-1234"));
        assert!(!valid_key("sk-invalid\nHost:other"));
        assert!(!valid_key("sk-too-short"));
    }
}
