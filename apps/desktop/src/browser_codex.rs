use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
#[cfg(not(windows))]
use std::io::{BufRead, BufReader, Write};
use std::{
    env, fs,
    io::{self, Read},
    path::PathBuf,
    process::{Command, ExitCode, Stdio},
};

fn state_root() -> Result<PathBuf> {
    #[cfg(windows)]
    let root = env::var_os("LOCALAPPDATA").map(PathBuf::from);
    #[cfg(not(windows))]
    let root = env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|p| PathBuf::from(p).join(".local/share")));
    Ok(root
        .context("user_directory_missing")?
        .join("desktop-mods")
        .join("browser-codex"))
}

fn profile(value: &Value) -> Result<&str> {
    let id = value["profile"].as_str().unwrap_or_default();
    if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        bail!("invalid_profile");
    }
    Ok(id)
}

#[cfg(windows)]
fn distro_file() -> Result<PathBuf> {
    Ok(state_root()?.join("wsl-distribution"))
}

#[cfg(windows)]
fn distro_name(value: &str) -> Result<&str> {
    if value.is_empty()
        || value.len() > 128
        || value.starts_with('-')
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.- ".contains(&b))
    {
        bail!("invalid_distro");
    }
    Ok(value)
}

#[cfg(windows)]
pub fn configure(distro: &str) -> Result<()> {
    distro_name(distro)?;
    let path = distro_file()?;
    fs::create_dir_all(path.parent().context("user_directory_missing")?)?;
    fs::write(path, distro)?;
    Ok(())
}

#[cfg(windows)]
pub fn launch(mut input: impl Read + Send + 'static, first: Value) -> Result<()> {
    use std::os::windows::process::CommandExt;
    profile(&first)?;
    let setting = fs::read_to_string(distro_file()?).context("wsl_not_configured")?;
    let distro = distro_name(setting.trim())?;
    let wsl = PathBuf::from(env::var_os("SystemRoot").context("wsl_missing")?)
        .join("System32")
        .join("wsl.exe");
    if !wsl.is_file() {
        bail!("wsl_missing");
    }
    let launcher = "exec \"$HOME/.local/bin/desktop-mods\" browser-codex companion";
    let mut child = Command::new(wsl)
        .args([
            "--distribution",
            distro,
            "--exec",
            "/bin/sh",
            "-c",
            launcher,
        ])
        .creation_flags(0x08000000)
        .stdin(Stdio::piped())
        .stdout(Stdio::inherit())
        .stderr(Stdio::null())
        .spawn()
        .context("wsl_launch_failed")?;
    let mut writer = child.stdin.take().context("wsl_launch_failed")?;
    crate::respond(&mut writer, &first)?;
    std::thread::spawn(move || {
        let _ = io::copy(&mut input, &mut writer);
    });
    if !child.wait()?.success() {
        bail!("wsl_companion_unavailable");
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn launch(input: impl Read + Send + 'static, first: Value) -> Result<()> {
    use fs2::FileExt;
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    let root = state_root()?.join(profile(&first)?);
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&root)?;
    let metadata = root.symlink_metadata()?;
    if !metadata.is_dir() || metadata.permissions().mode() & 0o077 != 0 {
        bail!("codex_state_not_private");
    }
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(root.join("session.lock"))?;
    lock.try_lock_exclusive().context("codex_profile_busy")?;
    let installed = PathBuf::from(env::var_os("HOME").context("user_directory_missing")?)
        .join(".local/bin/codex");
    let codex = if installed.is_file() {
        installed
    } else {
        PathBuf::from("codex")
    };
    let mut child = Command::new(codex)
        .args(["app-server", "--stdio"])
        .args([
            "--enable",
            "shell_tool",
            "--enable",
            "unified_exec",
            "--disable",
            "hooks",
            "--disable",
            "apps",
            "--disable",
            "plugins",
            "--disable",
            "browser_use",
            "--disable",
            "multi_agent_v2",
            "--disable",
            "memories",
            "-c",
            "web_search=\"disabled\"",
            "-c",
            "approval_policy=\"never\"",
            "-c",
            "sandbox_mode=\"read-only\"",
            "-c",
            "mcp_servers={}",
        ])
        .current_dir(&root)
        .env("CODEX_HOME", &root)
        .env("CODEX_SQLITE_HOME", &root)
        .env_remove("OPENAI_API_KEY")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .context("codex_missing")?;
    let mut writer = child.stdin.take().context("codex_missing")?;
    let reader = child.stdout.take().context("codex_missing")?;
    let mut reader = BufReader::new(reader);
    let mut output = io::stdout().lock();
    let environment = if first["environment"] == "wsl" {
        "WSL"
    } else {
        "Local Linux"
    };
    let result = (|| -> Result<()> {
        std::thread::spawn(move || {
            let mut input = input;
            while let Ok(frame) = crate::read_request(&mut input) {
                if frame["action"] != "codex-rpc" || !frame["message"].is_object() {
                    break;
                }
                let mut rpc = frame["message"].clone();
                if let Some(method) = rpc["method"].as_str() {
                    if !matches!(
                        method,
                        "initialize"
                            | "initialized"
                            | "account/read"
                            | "account/login/start"
                            | "account/login/cancel"
                            | "model/list"
                            | "thread/start"
                            | "thread/resume"
                            | "thread/turns/list"
                            | "thread/items/list"
                            | "thread/delete"
                            | "thread/name/set"
                            | "turn/start"
                            | "turn/interrupt"
                    ) {
                        break;
                    }
                }
                if let Some(method) = rpc["method"].as_str() {
                    let may_override = match method {
                        "thread/start" | "thread/resume" | "turn/start" => [
                            "config",
                            "modelProvider",
                            "permissions",
                            "path",
                            "history",
                            "runtimeWorkspaceRoots",
                        ]
                        .iter()
                        .any(|key| rpc["params"].get(*key).is_some()),
                        "account/login/start" => rpc["params"]["type"] != "chatgptDeviceCode",
                        _ => false,
                    };
                    if may_override {
                        break;
                    }
                    if method == "turn/start" {
                        if rpc["params"].get("cyberAccessProgram").is_none() {
                            rpc["params"]["cyberAccessProgram"] = json!("standard");
                        }
                        rpc["params"]["environments"] = json!([]);
                        rpc["params"]["approvalPolicy"] = json!("never");
                    }
                }
                if serde_json::to_writer(&mut writer, &rpc).is_err()
                    || writer.write_all(b"\n").is_err()
                    || writer.flush().is_err()
                {
                    break;
                }
            }
        });
        crate::respond(
            &mut output,
            &json!({"event":"codex-ready","protocol":1,"environment":environment}),
        )?;
        loop {
            let mut line = Vec::new();
            if reader
                .by_ref()
                .take(1_048_576)
                .read_until(b'\n', &mut line)?
                == 0
            {
                break;
            }
            if line.len() >= 1_048_576 {
                bail!("codex_frame_too_large");
            }
            let message: Value = serde_json::from_slice(&line)?;
            crate::respond(&mut output, &json!({"event":"codex-rpc","message":message}))?;
        }
        Ok(())
    })();
    let _ = child.kill();
    let _ = child.wait();
    result
}

pub fn report(error: anyhow::Error) -> ExitCode {
    let code = error.to_string();
    let _ = crate::respond(
        io::stdout().lock(),
        &json!({"event":"codex-error","code":code}),
    );
    ExitCode::FAILURE
}
