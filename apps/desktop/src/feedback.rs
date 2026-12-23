// Pass a known result only. Never forward URLs, image data or page titles.
use std::{
    env,
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

pub fn script(root: &Path) -> Option<PathBuf> {
    let config = env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| env::var_os("HOME").map(|p| PathBuf::from(p).join(".config")));
    if config.is_none_or(|p| !p.join("mods/screenshot-feedback.json").is_file()) {
        return None;
    }
    let script = root.join("platforms/linux/scripts/screenshot-feedback");
    script.is_file().then_some(script)
}

pub fn reap(mut child: std::process::Child) {
    let _ = std::thread::Builder::new().spawn(move || {
        let _ = child.wait();
    });
}

pub fn send(root: &Path, kind: &str) {
    let Some(script) = script(root) else { return };
    if let Ok(child) = Command::new(script)
        .arg(kind)
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        reap(child);
    }
}
