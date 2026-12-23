//! Only the registered native messaging origin reaches this adapter.
//! Requests specify a supported task. Endpoints and credential selection belong to Desktop.
use serde_json::{json, Value};
use std::env;
use std::io::Write;
use std::process::{Command, Stdio};

fn execute(operation: &str, data: &Value) -> Option<Value> {
    let exe = env::current_exe().ok()?;
    let folder = exe.parent()?;
    let runtime = if cfg!(windows) {
        "runtime/python.exe"
    } else {
        "runtime/bin/python3"
    };
    let mut command = Command::new(folder.join(runtime));
    command
        .args(["-I", "-B", "-X", "utf8"])
        .arg(folder.join("ui/broker.py"))
        .arg(operation)
        .current_dir(folder)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_clear();
    for key in [
        "HOME",
        "PATH",
        "USERPROFILE",
        "LOCALAPPDATA",
        "APPDATA",
        "SYSTEMROOT",
        "TEMP",
        "TMP",
        "XDG_CONFIG_HOME",
        "XDG_DATA_HOME",
        "XDG_RUNTIME_DIR",
        "SSL_CERT_DIR",
        "SSL_CERT_FILE",
    ] {
        if let Some(value) = env::var_os(key) {
            command.env(key, value);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().ok()?;
    let mut input = child.stdin.take()?;
    let sent = input.write_all(&serde_json::to_vec(data).ok()?);
    drop(input);
    let output = child.wait_with_output().ok()?;
    if sent.is_err() || !output.status.success() || output.stdout.len() > 960_000 {
        return None;
    }
    serde_json::from_slice(&output.stdout).ok()
}

pub fn request(data: &Value) -> Option<Value> {
    match data["action"].as_str()? {
        "mods-provider-status"
        | "mods-provider-text"
        | "mods-provider-request"
        | "mods-form-decisions"
        | "mods-speech-status"
        | "mods-speech-session"
        | "mods-device-status"
        | "mods-routines"
        | "mods-preferences" => Some(
            execute("browser", data)
                .unwrap_or_else(|| json!({"ok":false,"code":"desktop_unavailable"})),
        ),
        _ => None,
    }
}

// The private pipe is never serialized into a native messaging response.
pub fn audio_access(action: &str) -> Option<bool> {
    if !matches!(
        action,
        "ai-status"
            | "meeting-desktop"
            | "meeting-session"
            | "meeting-transcribe"
            | "meeting-summarize"
            | "voice-note"
    ) {
        return None;
    }
    execute("companion", &Value::Null)?["available"].as_bool()
}

#[cfg(test)]
mod tests {
    #[test]
    fn private_operations_are_not_messages() {
        assert!(super::request(&serde_json::json!({"action":"companion"})).is_none());
        assert!(super::audio_access("theme-choice").is_none());
    }
}

pub fn relay_access() -> Option<Value> {
    execute("relay-access", &Value::Null)
}
