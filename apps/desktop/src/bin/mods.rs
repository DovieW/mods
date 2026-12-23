//! Stable entry point. Keep Chrome native messaging in desktop-mods.
#[cfg(target_os = "linux")]
#[path = "mods/capture.rs"]
mod capture;
#[cfg(target_os = "linux")]
#[path = "../feedback.rs"]
mod feedback;
use std::env;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};

fn application(exe: &Path) -> PathBuf {
    let installed = exe.parent().expect("installation directory");
    if installed.join("ui/main.py").is_file() {
        return installed.to_owned();
    }
    #[cfg(debug_assertions)]
    return PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    #[cfg(not(debug_assertions))]
    installed.to_owned()
}

/// Installed only in the user's Programs\commands directory. Never interpret arguments in cmd.exe.
#[cfg(windows)]
fn shim(exe: &Path) -> std::io::Result<Option<ExitCode>> {
    let Some(dir) = exe.parent().filter(|d| d.ends_with("commands")) else {
        return Ok(None);
    };
    let base = dir.parent().ok_or(std::io::ErrorKind::InvalidData)?;
    let version = std::fs::read_to_string(base.join("current.txt"))?;
    let version = version.trim();
    if version.is_empty()
        || !version.as_bytes()[0].is_ascii_digit()
        || !version
            .chars()
            .all(|ch| ch.is_ascii_digit() || ".-rc".contains(ch))
    {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    let folder = base.join(version);
    let name = exe.file_stem().and_then(|x| x.to_str()).unwrap_or_default();
    let mut command = Command::new(folder.join(if name == "desktop-mods" {
        "desktop-mods.exe"
    } else {
        "mods.exe"
    }));
    match name {
        "mods" | "desktop-mods" => {}
        "skpaste" => {
            command.arg("_skpaste");
        }
        "luna-ocr" => {
            command.arg("_ocr");
        }
        "ai-customization" => {
            command.args(["ai", "open"]);
        }
        "dot-ai-customization" => {
            command.arg("_ai");
        }
        _ => return Err(std::io::ErrorKind::InvalidInput.into()),
    }
    let result = command.args(env::args_os().skip(1)).status()?;
    Ok(Some(ExitCode::from(result.code().unwrap_or(1) as u8)))
}

fn run() -> std::io::Result<ExitCode> {
    #[cfg(windows)]
    if let Some(result) = shim(&env::current_exe()?)? {
        return Ok(result);
    }
    let exe = env::current_exe()?;
    let root = application(&exe);
    if exe.file_stem() == Some(std::ffi::OsStr::new("screenshot-tools")) {
        let mut companion = Command::new(root.join(if cfg!(windows) {
            "browser-mods-ai.exe"
        } else {
            "browser-mods-ai"
        }));
        companion
            .arg("--desktop-screenshot-tools")
            .args(env::args_os().skip(1));
        return launch(companion);
    }
    let args: Vec<_> = env::args_os().skip(1).collect();
    #[cfg(target_os = "linux")]
    if let Some(result) = capture::run(&root, &args) {
        return Ok(result);
    }
    if args.len() == 1 && (args[0] == "--version" || args[0] == "version") {
        println!("Desktop Mods {}", env!("CARGO_PKG_VERSION"));
        return Ok(ExitCode::SUCCESS);
    }
    let python = if cfg!(windows) {
        "runtime/python.exe"
    } else {
        "runtime/bin/python3"
    };
    let mut runtime = root.join(python);
    if cfg!(debug_assertions) && !runtime.is_file() {
        runtime = env::var_os("MODS_PYTHON")
            .unwrap_or_else(|| "python3".into())
            .into();
    }
    let mut command = Command::new(runtime);
    command
        .args(["-I", "-B", "-X", "utf8"])
        .arg(root.join("ui/main.py"))
        .args(args)
        .env("MODS_VERSION", env!("CARGO_PKG_VERSION"))
        .env("MODS_LAUNCHER", env::current_exe()?);
    launch(command)
}

fn launch(mut command: Command) -> std::io::Result<ExitCode> {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        Err(command.exec())
    }
    #[cfg(windows)]
    {
        command
            .status()
            .map(|s| ExitCode::from(s.code().unwrap_or(1) as u8))
    }
}

fn main() -> ExitCode {
    run().unwrap_or_else(|e| {
        eprintln!("Desktop Mods runtime unavailable ({e}). Run dotfiles mods install to repair.");
        ExitCode::FAILURE
    })
}
