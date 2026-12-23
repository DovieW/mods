// Pass a known result only. Never forward URLs, image data or page titles.
use std::{
    env,
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

pub fn send(root: &Path, kind: &str) {
    let config = env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| env::var_os("HOME").map(|p| PathBuf::from(p).join(".config")));
    if config.is_none_or(|p| !p.join("mods/screenshot-feedback.json").is_file()) {
        return;
    }
    let script = root.join("platforms/linux/scripts/screenshot-feedback");
    if !script.is_file() {
        return;
    }
    if let Ok(mut child) = Command::new(script)
        .arg(kind)
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        let _ = std::thread::Builder::new().spawn(move || {
            let _ = child.wait();
        });
    }
}
