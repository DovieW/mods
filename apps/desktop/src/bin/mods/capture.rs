#[path = "glow.rs"]
mod glow;
// Fast path for the three existing KDE shortcuts. The KWin grant belongs
// only to the separate frame reader. This process owns the clipboard.
use anyhow::{ensure, Result};
use rusqlite::{Connection as Db, OpenFlags, OptionalExtension};
use std::{
    env,
    ffi::OsString,
    fs,
    io::{Read, Write},
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, ExitCode, Stdio},
    sync::Arc,
    time::Instant,
};
use wayland_client::{
    delegate_noop, event_created_child,
    globals::{registry_queue_init, GlobalListContents},
    protocol::{wl_registry::WlRegistry, wl_seat::WlSeat},
    Connection, Dispatch, QueueHandle,
};
use wayland_protocols::ext::data_control::v1::client::{
    ext_data_control_device_v1::{self as device, ExtDataControlDeviceV1 as Device},
    ext_data_control_manager_v1::ExtDataControlManagerV1 as Manager,
    ext_data_control_offer_v1::ExtDataControlOfferV1 as Offer,
    ext_data_control_source_v1::{self as source, ExtDataControlSourceV1 as Source},
};

const MIME: &str = "image/png";

fn directory(variable: &str, suffix: &str) -> Option<PathBuf> {
    env::var_os(variable)
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| env::var_os("HOME").map(|h| PathBuf::from(h).join(suffix)))
}

fn enabled(dir: &Path) -> Result<bool> {
    if dir.join("screenshot-tools.disabled").try_exists()? {
        return Ok(false);
    }
    let file = dir.join("preferences.sqlite");
    if !file.try_exists()? {
        return Ok(true);
    }
    ensure!(!file.is_symlink(), "Linked preferences");
    let db = Db::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let value: Option<String> = db
        .query_row(
            "SELECT value FROM preferences WHERE name='enabled.screenshot-tools'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    Ok(value.is_none_or(|v| v == "true"))
}

fn mode(pref: &str) -> &'static str {
    match pref.trim() {
        "all" => "all",
        "window" => "window",
        _ => "monitor",
    }
}

fn prepare(root: &Path) -> Option<std::process::Child> {
    prepare_script(&crate::feedback::script(root)?, "--await-copy")
}

fn complete(mut child: std::process::Child, target: &str) {
    if let Some(mut input) = child.stdin.take() {
        let _ = writeln!(input, "{target}");
    }
    crate::feedback::reap(child);
}

fn prepare_script(script: &Path, mode: &str) -> Option<std::process::Child> {
    Command::new(script)
        .args(["copied", mode])
        .process_group(0)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()
}

pub fn run(root: &Path, args: &[OsString]) -> Option<ExitCode> {
    if rustix::process::geteuid().is_root() || env::var_os("WAYLAND_DISPLAY").is_none() {
        return None;
    }
    let selected = match args {
        [cmd, target] if cmd == "_linux" && target == "capture-active-window" => "window",
        [cmd, target] if cmd == "_linux" && target == "capture-full-screen" => {
            let config = directory("XDG_CONFIG_HOME", ".config")?.join("mods");
            mode(&fs::read_to_string(config.join("screenshot-target")).unwrap_or_default())
        }
        [cmd, target, arg]
            if cmd == "_linux" && target == "capture-flameshot" && arg == "region" =>
        {
            "region"
        }
        [cmd] if cmd == "_publish-png" => "stdin",
        _ => return None,
    };
    let data = directory("XDG_DATA_HOME", ".local/share")?;
    let start = Instant::now();
    if !enabled(&data.join("desktop-mods")).unwrap_or(false) {
        eprintln!("Screenshot Tools unavailable. Check Desktop Mods settings.");
        return Some(ExitCode::FAILURE);
    }
    let mut native = None;
    let mut cue = None;
    let mut target = String::from("active");
    let bytes = if selected == "stdin" {
        // The compatibility scripts have already validated and unlinked their file.
        let mut png = Vec::new();
        if std::io::stdin()
            .take(270_000_001)
            .read_to_end(&mut png)
            .is_err()
            || png.len() > 270_000_000
            || !valid_png(&png)
        {
            return Some(ExitCode::FAILURE);
        }
        png
    } else {
        let exe = root.join("mods-kde-capture");
        if !data
            .join("applications/io.github.doview.mods.capture.desktop")
            .is_file()
            || !exe.is_file()
        {
            return None;
        }
        native = directory("XDG_CONFIG_HOME", ".config")
            .and_then(|p| glow::style(&p.join("mods/screenshot-feedback.json")));
        if native.is_none() {
            cue = prepare(root);
        }
        let output = Command::new(exe)
            .env("MODS_CUE_TARGET", "1")
            .arg(selected)
            .stdin(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .ok()?;
        // Never reopen a cancelled selector or write old data to the clipboard.
        if output.status.code() == Some(4) {
            return Some(ExitCode::SUCCESS);
        }
        if !output.status.success() || !valid_png(&output.stdout) {
            if selected == "region" && !matches!(output.status.code(), Some(3 | 127)) {
                return Some(ExitCode::FAILURE);
            }
            return None;
        }
        target = std::str::from_utf8(&output.stderr)
            .unwrap_or_default()
            .lines()
            .find_map(|line| line.strip_prefix("cue "))
            .unwrap_or("unknown")
            .to_owned();
        output.stdout
    };
    match publish(bytes, start, || {
        if let Some(style) = native {
            let script = crate::feedback::script(root);
            if style.extras {
                if let Some(path) = &script {
                    if let Ok(child) = Command::new(path).args(["copied", "--extras"]).spawn() {
                        crate::feedback::reap(child);
                    }
                }
            }
            let _ = std::thread::Builder::new().spawn(move || {
                if glow::show(style, &target).is_err() {
                    if let Some(script) = script {
                        if let Some(child) = prepare_script(&script, "--visual") {
                            complete(child, &target);
                        }
                    }
                }
            });
        } else if let Some(child) = cue {
            complete(child, &target);
        } else if selected == "stdin" {
            crate::feedback::send(root, "copied");
        }
    }) {
        Ok(()) => Some(ExitCode::SUCCESS),
        Err(e) => {
            eprintln!("Screenshot clipboard unavailable: {e}");
            Some(ExitCode::FAILURE)
        }
    }
}

fn valid_png(data: &[u8]) -> bool {
    data.len() >= 45 && data.starts_with(b"\x89PNG\r\n\x1a\n") && data.ends_with(b"IEND\xaeB`\x82")
}

struct Selection {
    png: Arc<Vec<u8>>,
    cancelled: bool,
}

impl Dispatch<WlRegistry, GlobalListContents> for Selection {
    fn event(
        _: &mut Self,
        _: &WlRegistry,
        _: wayland_client::protocol::wl_registry::Event,
        _: &GlobalListContents,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
    }
}
delegate_noop!(Selection: ignore WlSeat);
delegate_noop!(Selection: ignore Manager);
delegate_noop!(Selection: ignore Offer);
impl Dispatch<Device, ()> for Selection {
    fn event(
        state: &mut Self,
        _: &Device,
        event: device::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        match event {
            device::Event::DataOffer { id } => id.destroy(),
            device::Event::Finished => state.cancelled = true,
            _ => {}
        }
    }
    event_created_child!(Selection,Device,[device::EVT_DATA_OFFER_OPCODE=>(Offer,())]);
}
impl Dispatch<Source, ()> for Selection {
    fn event(
        state: &mut Self,
        _: &Source,
        event: source::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        match event {
            source::Event::Cancelled => state.cancelled = true,
            source::Event::Send { mime_type, fd } if mime_type == MIME => {
                // A slow history manager must not block the user's paste.
                if Arc::strong_count(&state.png) > 12 {
                    return;
                }
                let bytes = state.png.clone();
                let _ = std::thread::Builder::new().spawn(move || {
                    let _ = fs::File::from(fd).write_all(&bytes);
                });
            }
            _ => {}
        }
    }
}

fn publish(bytes: Vec<u8>, start: Instant, ready: impl FnOnce()) -> Result<()> {
    let connection = Connection::connect_to_env()?;
    let (globals, mut queue) = registry_queue_init::<Selection>(&connection)?;
    let qh = queue.handle();
    let seat: WlSeat = globals.bind(&qh, 1..=1, ())?;
    let Ok(manager) = globals.bind::<Manager, _, _>(&qh, 1..=1, ()) else {
        // Older compositors can still use wl-copy's older data control protocol.
        let mut file = tempfile::tempfile()?;
        file.write_all(&bytes)?;
        std::io::Seek::rewind(&mut file)?;
        return Err(Command::new("wl-copy")
            .args(["--foreground", "--type", MIME])
            .stdin(file)
            .exec()
            .into());
    };
    let device = manager.get_data_device(&seat, &qh, ());
    let source = manager.create_data_source(&qh, ());
    source.offer(MIME.into());
    device.set_selection(Some(&source));
    let mut state = Selection {
        png: Arc::new(bytes),
        cancelled: false,
    };
    queue.roundtrip(&mut state)?;
    if !state.cancelled {
        eprintln!("PNG ready in {} ms", start.elapsed().as_millis());
        ready();
    }
    while !state.cancelled {
        queue.blocking_dispatch(&mut state)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn malformed_or_truncated_capture_does_not_replace_clipboard() {
        assert!(!valid_png(b""));
        assert!(!valid_png(b"\x89PNG\r\n\x1a\n"));
        assert!(!valid_png(&[0; 128]));
    }
    #[test]
    fn selection_never_expands_unknown_targets() {
        assert_eq!(mode("all\n"), "all");
        assert_eq!(mode("window"), "window");
        assert_eq!(mode("alll"), "monitor");
        assert_eq!(mode(""), "monitor");
    }
    #[test]
    fn disabled_or_unreadable_never_captures() {
        let d = tempfile::tempdir().unwrap();
        assert!(enabled(d.path()).unwrap());
        let flag = d.path().join("screenshot-tools.disabled");
        fs::write(&flag, "").unwrap();
        assert!(!enabled(d.path()).unwrap());
        fs::remove_file(flag).unwrap();
        let db = Db::open(d.path().join("preferences.sqlite")).unwrap();
        assert!(enabled(d.path()).is_err());
        db.execute_batch("CREATE TABLE preferences (name TEXT PRIMARY KEY,value TEXT);INSERT INTO preferences VALUES ('enabled.screenshot-tools','false');").unwrap();
        assert!(!enabled(d.path()).unwrap());
    }
}
