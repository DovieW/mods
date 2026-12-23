use serde_json::{json, Value};
use std::{
    env, fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::ExitCode,
};

mod backend;
mod broker;
mod browser_agent;
mod browser_codex;
mod chatgpt;
#[cfg(windows)]
mod clipboard_history;
mod codex;
mod codex_local;
mod desktops;
#[cfg(target_os = "linux")]
mod feedback;
mod focus_channel;
mod migration;
mod openai;
mod performance;
mod rdp;
mod remote;
#[cfg(target_os = "linux")]
mod website_time;

const HOST: &str = "com.doview.browser_mods";
const VERSION: &str = "0.6.3";

fn extension_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|c| (b'a'..=b'p').contains(&c))
}

fn read_request(mut input: impl Read) -> io::Result<Value> {
    let mut size = [0; 4];
    input.read_exact(&mut size)?;
    let size = u32::from_ne_bytes(size) as usize;
    if !(1..=1_048_576).contains(&size) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid message size",
        ));
    }
    let mut body = vec![0; size];
    input.read_exact(&mut body)?;
    Ok(serde_json::from_slice(&body)?)
}

fn respond(mut output: impl Write, message: &Value) -> io::Result<()> {
    let body = serde_json::to_vec(message)?;
    output.write_all(&(body.len() as u32).to_ne_bytes())?;
    output.write_all(&body)?;
    output.flush()
}

fn dark_reader_request(value: &Value) -> Result<(), &'static str> {
    let expires = value["expires"].as_u64().ok_or("invalid_request")?;
    if value.as_object().is_none_or(|fields| fields.len() != 2) {
        return Err("invalid_request");
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "expired")?
        .as_millis() as u64;
    if expires < now || expires - now > 1200 {
        return Err("expired");
    }
    #[cfg(target_os = "linux")]
    return chatgpt::chrome_dark_reader_shortcut(expires);
    #[cfg(target_os = "windows")]
    return backend::dark_reader_keypress();
}

#[cfg(target_os = "linux")]
fn screenshot_event(value: &Value) -> Option<&str> {
    let expected = if value["surface"] == "page" { 3 } else { 2 };
    if value.as_object()?.len() != expected || value["action"] != "screenshot-feedback" {
        return None;
    }
    let event = value["event"].as_str()?;
    matches!(event, "copied" | "attached" | "captured" | "saved").then_some(event)
}

#[cfg(target_os = "linux")]
fn page_cue(root: &Path, kind: &str) -> Option<Value> {
    use std::io::BufRead;
    // Read just the visual response. A sound or notification can finish later.
    let mut process = std::process::Command::new(feedback::script(root)?)
        .args([kind, "--page"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .spawn()
        .ok()?;
    let mut line = String::new();
    let out = process.stdout.take()?;
    feedback::reap(process);
    io::BufReader::new(out.take(4096))
        .read_line(&mut line)
        .ok()?;
    serde_json::from_str(&line).ok()
}

fn handle(
    request: io::Result<Value>,
    send: fn() -> Result<(), &'static str>,
    rdp_active: fn() -> io::Result<bool>,
) -> Value {
    match request {
        #[cfg(target_os = "linux")]
        Ok(value) if value["action"] == "screenshot-feedback" => {
            let Some(kind) = screenshot_event(&value) else {
                return json!({"ok":false,"code":"invalid_request"});
            };
            if let Ok(exe) = env::current_exe() {
                if let Some(root) = exe.parent() {
                    if value["surface"] == "page" {
                        let cue = page_cue(root, kind);
                        return json!({"ok":true, "visual":cue});
                    }
                    feedback::send(root, kind);
                }
            }
            json!({"ok":true})
        }
        Ok(value) if value == json!({"action":"status"}) => {
            json!({"ok":true,"version":VERSION,"ready":backend::ready()})
        }
        Ok(value) if value == json!({"action":"bitwarden-autofill-alt-b"}) => match send() {
            Ok(()) => json!({"ok":true}),
            Err(code) => json!({"ok":false,"code":code}),
        },
        Ok(value) if value == json!({"action":"rdp-session-status"}) => match rdp_active() {
            Ok(active) => json!({"ok":true,"active":active}),
            Err(_) => json!({"ok":false,"code":"rdp_status_unavailable"}),
        },
        Ok(value) if value["action"] == "dark-reader-toggle-site" => {
            match dark_reader_request(&value) {
                Ok(()) => json!({"ok":true}),
                Err(code) => json!({"ok":false,"code":code}),
            }
        }
        #[cfg(target_os = "linux")]
        Ok(value)
            if matches!(
                value["action"].as_str(),
                Some(
                    "website-time-status"
                        | "website-time-write"
                        | "website-time-focus-status"
                        | "website-time-focus-write"
                )
            ) =>
        {
            website_time::request(&value)
                .unwrap_or_else(|| json!({"ok":false,"code":"invalid_request"}))
        }
        Ok(value) => broker::request(&value)
            .or_else(|| openai::request(&value))
            .or_else(|| codex::request(&value))
            .or_else(|| chatgpt::web_request(&value))
            .or_else(|| desktops::request(&value))
            .unwrap_or_else(|| match chatgpt::request(&value) {
                Some(Ok(Some(at))) => json!({"ok":true,"at":at}),
                Some(Ok(None)) if value["action"] == "chatgpt-status" => {
                    json!({"ok":true,"protocol":2})
                }
                Some(Ok(None)) => json!({"ok":true}),
                Some(Err(code)) => json!({"ok":false,"code":code}),
                None => json!({"ok":false,"code":"invalid_request"}),
            }),
        _ => json!({"ok":false,"code":"invalid_request"}),
    }
}

fn install(id: &str) -> Result<PathBuf, Box<dyn std::error::Error>> {
    if !extension_id(id) {
        return Err("Expected the 32-character Browser Mods extension ID".into());
    }
    let (install_dir, manifest_dir) = backend::install_paths()?;
    fs::create_dir_all(&install_dir)?;
    fs::create_dir_all(&manifest_dir)?;
    let source = env::current_exe()?;
    let binary = install_dir.join(format!("browser-mods-helper{}", env::consts::EXE_SUFFIX));
    let companion = source.with_file_name(openai::COMPANION);
    let installed_companion = install_dir.join(openai::COMPANION);
    if !fs::symlink_metadata(&companion).is_ok_and(|stat| stat.is_file()) {
        return Err("Extract the entire helper archive before installing.".into());
    }
    if companion != installed_companion {
        let staged = install_dir.join(format!("browser-mods-ai.{}.tmp", std::process::id()));
        fs::copy(companion, &staged)?;
        fs::rename(staged, installed_companion)?;
    }
    if source != binary {
        let staged = install_dir.join(format!("browser-mods-helper.{}.tmp", std::process::id()));
        fs::copy(&source, &staged)?;
        fs::rename(staged, &binary)?;
    }
    let manifest = manifest_dir.join(format!("{HOST}.json"));
    let staged = manifest.with_extension(format!("{}.tmp", std::process::id()));
    fs::write(
        &staged,
        serde_json::to_vec_pretty(&json!({
            "name":HOST,
            "description":"Browser Mods desktop helper",
            "path":binary,
            "type":"stdio",
            "allowed_origins":[format!("chrome-extension://{id}/")]
        }))?,
    )?;
    fs::rename(staged, &manifest)?;
    backend::register(&manifest)?;
    Ok(manifest)
}

fn configured_caller(argument: &str) -> bool {
    let Ok((_, directory)) = backend::install_paths() else {
        return false;
    };
    let manifest = directory.join(format!("{HOST}.json"));
    let Some(id) = argument.strip_prefix("chrome-extension://") else {
        return false;
    };
    let Some(id) = id.strip_suffix("/") else {
        return false;
    };
    if !extension_id(id) {
        return false;
    }
    let Ok(data) = fs::read(manifest) else {
        return false;
    };
    let Ok(value) = serde_json::from_slice::<Value>(&data) else {
        return false;
    };
    value["allowed_origins"] == json!([argument])
}

fn main() -> ExitCode {
    let args: Vec<_> = env::args().skip(1).collect();
    match args.as_slice() {
        #[cfg(windows)]
        [cmd] if cmd == "clipboard-history-image" => match clipboard_history::latest_image() {
            Ok(()) => ExitCode::SUCCESS,
            Err(_) => ExitCode::FAILURE,
        },
        [command, action] if command == "browser-codex" && action == "localhost" => {
            match codex_local::run() {
                Ok(()) => ExitCode::SUCCESS,
                Err(error) => {
                    eprintln!("{error}");
                    ExitCode::FAILURE
                }
            }
        }
        [command, action] if command == "browser-codex" && action == "stdio-bridge" => {
            let first = match read_request(io::stdin()) {
                Ok(value) if value["action"] == "codex-session" && value["protocol"] == 1 => value,
                _ => return browser_codex::report(anyhow::anyhow!("invalid_protocol")),
            };
            match browser_codex::launch(io::stdin(), first) {
                Ok(()) => ExitCode::SUCCESS,
                Err(error) => browser_codex::report(error),
            }
        }
        #[cfg(windows)]
        [command, action, distro] if command == "browser-codex" && action == "set-wsl" => {
            match browser_codex::configure(distro) {
                Ok(()) => ExitCode::SUCCESS,
                Err(error) => {
                    eprintln!("{error}");
                    ExitCode::FAILURE
                }
            }
        }
        #[cfg(not(windows))]
        [command, action] if command == "browser-codex" && action == "companion" => {
            let first = match read_request(io::stdin()) {
                Ok(mut value) if value["action"] == "codex-session" && value["protocol"] == 1 => {
                    value["environment"] = json!("wsl");
                    value
                }
                _ => return browser_codex::report(anyhow::anyhow!("invalid_protocol")),
            };
            match browser_codex::launch(io::stdin(), first) {
                Ok(()) => ExitCode::SUCCESS,
                Err(error) => browser_codex::report(error),
            }
        }
        [command, port] if command == "browser-agent" => match browser_agent::cli(port) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("{error}");
                ExitCode::FAILURE
            }
        },
        [command, rest @ ..] if command == "remote" => remote::entry(rest),
        [command, rest @ ..] if command == "browser-host" => migration::entry(rest),
        [command] if command == "--desktop-version" => {
            println!("Desktop Mods {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        [command, id] if command == "install" => match install(id) {
            Ok(manifest) => {
                println!("Installed {}", manifest.display());
                ExitCode::SUCCESS
            }
            Err(error) => {
                eprintln!("{error}");
                ExitCode::FAILURE
            }
        },
        #[cfg(target_os = "linux")]
        [command] if command == "remember-codex" => match codex::remember() {
            Ok(()) => {
                println!("Remembered this Codex pane for screenshots.");
                ExitCode::SUCCESS
            }
            Err(_) => {
                eprintln!("Could not verify an idle local Codex pane in Herdr.");
                ExitCode::FAILURE
            }
        },
        [command] if command == "--version" => {
            println!("Browser Mods helper {VERSION}");
            ExitCode::SUCCESS
        }
        #[cfg(windows)]
        [command] if command == "performance-open" => match performance::open() {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("{error}");
                ExitCode::FAILURE
            }
        },
        [command] if command == "performance-record" => match performance::record() {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("{error}");
                ExitCode::FAILURE
            }
        },
        [caller, ..] if configured_caller(caller) => {
            let mut input = io::stdin().lock();
            let request = read_request(&mut input);
            if let Ok(value) = &request {
                if *value == json!({"action":"dictation-focus","protocol":1}) {
                    drop(input);
                    return if focus_channel::serve().is_ok() {
                        ExitCode::SUCCESS
                    } else {
                        ExitCode::FAILURE
                    };
                }
                if *value == json!({"action":"browser-playwright","protocol":1}) {
                    drop(input);
                    return if openai::serve_playwright().is_ok() {
                        ExitCode::SUCCESS
                    } else {
                        ExitCode::FAILURE
                    };
                }
                if value["action"] == "browser-agent" && value["protocol"] == 1 {
                    drop(input);
                    return match browser_agent::serve(value) {
                        Ok(()) => ExitCode::SUCCESS,
                        Err(error) => {
                            eprintln!("{error}");
                            ExitCode::FAILURE
                        }
                    };
                }
                if value["action"] == "codex-session" && value["protocol"] == 1 {
                    drop(input);
                    return match browser_codex::launch(io::stdin(), value.clone()) {
                        Ok(()) => ExitCode::SUCCESS,
                        Err(error) => browser_codex::report(error),
                    };
                }
                if *value == json!({"action":"meeting-desktop","protocol":1})
                    || (value["action"] == "meeting-session" && value["protocol"] == 2)
                    || (value["action"] == "speech-transcribe" && value["protocol"] == 1)
                    || (value["action"] == "voice-note" && value["protocol"] == 1)
                {
                    drop(input);
                    return if openai::serve(value).is_ok() {
                        ExitCode::SUCCESS
                    } else {
                        ExitCode::FAILURE
                    };
                }
            }
            if request
                .as_ref()
                .is_ok_and(|value| *value == json!({"action":"performance","protocol":1}))
            {
                return match performance::serve(input) {
                    Ok(()) => ExitCode::SUCCESS,
                    Err(error) => {
                        eprintln!("{error}");
                        ExitCode::FAILURE
                    }
                };
            }
            let message = handle(request, backend::send, rdp::active);
            if respond(io::stdout().lock(), &message).is_ok() {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }
        _ => {
            eprintln!(
                "Usage: {} install EXTENSION_ID",
                Path::new(&env::args().next().unwrap_or_default()).display()
            );
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    #[cfg(target_os = "linux")]
    fn screenshot_feedback_accepts_only_fixed_outcomes() {
        assert_eq!(
            screenshot_event(
                &json!({"action":"screenshot-feedback","event":"copied","surface":"page"})
            ),
            Some("copied")
        );
        assert_eq!(
            screenshot_event(
                &json!({"action":"screenshot-feedback","event":"copied","surface":"page","url":"extra"})
            ),
            None
        );
        for event in ["copied", "attached", "captured", "saved"] {
            assert_eq!(
                screenshot_event(&json!({"action":"screenshot-feedback","event":event})),
                Some(event)
            );
        }
        for value in [
            json!({"action":"screenshot-feedback","event":"copied","text":"not allowed"}),
            json!({"action":"screenshot-feedback","event":"capture"}),
            json!({"action":"screenshot-feedback","event":null}),
        ] {
            assert!(screenshot_event(&value).is_none());
        }
    }
    use super::*;
    #[test]
    fn rejects_expired_or_extra_dark_reader_arguments() {
        assert_eq!(
            dark_reader_request(&json!({"action":"dark-reader-toggle-site","expires":0})),
            Err("expired"),
        );
        assert_eq!(
            dark_reader_request(&json!({"action":"dark-reader-toggle-site","expires":0,"key":"A"})),
            Err("invalid_request"),
        );
    }
    #[test]
    fn validates_framing_and_only_accepts_the_fixed_shortcut() {
        fn sent() -> Result<(), &'static str> {
            Ok(())
        }
        fn unexpected() -> Result<(), &'static str> {
            panic!("Invalid input sent a shortcut")
        }
        let mut frame = Vec::new();
        respond(&mut frame, &json!({"action":"bitwarden-autofill-alt-b"})).unwrap();
        assert_eq!(
            handle(read_request(frame.as_slice()), sent, || Ok(false)),
            json!({"ok":true})
        );
        assert_eq!(
            handle(
                Ok(json!({"action":"bitwarden-autofill"})),
                unexpected,
                || Ok(false)
            )["code"],
            "invalid_request"
        );
        frame.clear();
        respond(
            &mut frame,
            &json!({"action":"bitwarden-autofill-alt-b","key":"A"}),
        )
        .unwrap();
        assert_eq!(
            handle(read_request(frame.as_slice()), unexpected, || Ok(false))["code"],
            "invalid_request"
        );
        assert_eq!(
            handle(read_request([255u8; 4].as_slice()), unexpected, || Ok(
                false
            ))["code"],
            "invalid_request"
        );
        frame.clear();
        respond(&mut frame, &json!({"action":"rdp-session-status"})).unwrap();
        for active in [false, true] {
            let detect = if active {
                (|| Ok(true)) as fn() -> _
            } else {
                || Ok(false)
            };
            assert_eq!(
                handle(read_request(frame.as_slice()), unexpected, detect),
                json!({"ok": true, "active": active})
            );
        }
    }
}
