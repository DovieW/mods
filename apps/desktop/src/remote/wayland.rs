use anyhow::{ensure, Context, Result};
use std::{
    fs,
    os::unix::fs::{FileTypeExt, MetadataExt},
    path::PathBuf,
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use wl_clipboard_rs::copy::{MimeSource, MimeType, Options, Source};

fn source(mime: &str, bytes: Vec<u8>) -> MimeSource {
    MimeSource {
        mime_type: MimeType::Specific(mime.into()),
        source: Source::Bytes(bytes.into_boxed_slice()),
    }
}
static HOLD: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub fn hold_clipboard() {
    HOLD.store(true, std::sync::atomic::Ordering::Relaxed);
}
fn publish(sources: Vec<MimeSource>) -> Result<()> {
    if HOLD.load(std::sync::atomic::Ordering::Relaxed) {
        use std::io::Write;
        let mut options = Options::new();
        options.foreground(true);
        let prepared = options.prepare_copy_multi(sources)?;
        println!("ready");
        std::io::stdout().flush()?;
        return Ok(prepared.serve()?);
    }
    Ok(Options::new().copy_multi(sources)?)
}
pub fn text(value: &str) -> Result<()> {
    publish(vec![MimeSource {
        mime_type: MimeType::Text,
        source: Source::Bytes(value.as_bytes().into()),
    }])
}
pub fn image(image: &image::RgbaImage) -> Result<()> {
    use image::ImageEncoder;
    let mut png = Vec::new();
    image::codecs::png::PngEncoder::new(&mut png).write_image(
        image,
        image.width(),
        image.height(),
        image::ExtendedColorType::Rgba8,
    )?;
    publish(vec![source("image/png", png)])
}
pub fn files(paths: &[PathBuf]) -> Result<()> {
    let mut uri_list = String::new();
    for path in paths {
        let canonical = path.canonicalize()?;
        let url = url::Url::from_file_path(canonical)
            .map_err(|()| anyhow::anyhow!("invalid file path"))?;
        uri_list.push_str(url.as_str());
        uri_list.push_str("\r\n");
    }
    publish(vec![
        source("text/uri-list", uri_list.as_bytes().to_vec()),
        source("application/x-kde4-urilist", uri_list.into_bytes()),
        source("application/x-kde-cutselection", b"0".to_vec()),
    ])
}
pub fn verify_text(expected: Vec<u8>) -> Result<()> {
    use std::io::Read;
    use std::sync::atomic::{AtomicBool, Ordering};
    use wl_clipboard_rs::paste::{get_contents, ClipboardType, MimeType, Seat};
    static VERIFYING: AtomicBool = AtomicBool::new(false);
    ensure!(
        !VERIFYING.swap(true, Ordering::AcqRel),
        "clipboard verifier busy"
    );
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    if let Err(error) = std::thread::Builder::new()
        .name("clipboard-check".into())
        .spawn(move || {
            let deadline = Instant::now() + Duration::from_millis(700);
            let confirmed = loop {
                let matches =
                    get_contents(ClipboardType::Regular, Seat::Unspecified, MimeType::Text)
                        .ok()
                        .is_some_and(|(reader, _)| {
                            let mut actual = Vec::new();
                            reader
                                .take(expected.len() as u64 + 1)
                                .read_to_end(&mut actual)
                                .is_ok()
                                && actual == expected
                        });
                if matches || Instant::now() >= deadline {
                    break matches;
                }
                std::thread::sleep(Duration::from_millis(30));
            };
            VERIFYING.store(false, Ordering::Release);
            let _ = sender.send(confirmed);
        })
    {
        VERIFYING.store(false, Ordering::Release);
        return Err(error.into());
    }
    ensure!(
        receiver
            .recv_timeout(Duration::from_millis(850))
            .unwrap_or(false),
        "clipboard did not contain the transfer"
    );
    Ok(())
}

pub fn paste(shift: bool) -> Result<()> {
    send_keys(if shift {
        &["29:1", "42:1", "47:1", "47:0", "42:0", "29:0"]
    } else {
        &["29:1", "47:1", "47:0", "29:0"]
    })
}

pub fn select_all() -> Result<()> {
    send_keys(&["29:1", "30:1", "30:0", "29:0"])
}

pub fn enter() -> Result<()> {
    send_keys(&["28:1", "28:0"])
}

fn send_keys(keys: &[&str]) -> Result<()> {
    let runtime =
        PathBuf::from(std::env::var_os("XDG_RUNTIME_DIR").context("no user runtime directory")?);
    let socket = runtime.join(".ydotool_socket");
    let info = fs::symlink_metadata(&socket)?;
    ensure!(
        info.file_type().is_socket()
            && info.uid() == fs::metadata(&runtime)?.uid()
            && info.mode() & 0o077 == 0,
        "unsafe or unavailable ydotool socket"
    );
    let mut child = Command::new("/usr/bin/ydotool")
        .env("YDOTOOL_SOCKET", socket)
        .arg("key")
        .args(keys)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let deadline = Instant::now() + Duration::from_secs(2);
    while Instant::now() < deadline {
        if let Some(status) = child.try_wait()? {
            ensure!(status.success(), "paste input delivery uncertain");
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let _ = child.kill();
    let _ = child.wait();
    anyhow::bail!("paste input delivery uncertain")
}
pub fn session() -> Option<String> {
    if std::env::var_os("WAYLAND_DISPLAY").is_none() {
        return None;
    }
    let runtime = PathBuf::from(std::env::var_os("XDG_RUNTIME_DIR")?);
    let uid = fs::metadata(runtime).ok()?.uid().to_string();
    let output = Command::new("/usr/bin/loginctl")
        .args(["show-user", &uid, "--property=Display", "--value"])
        .output()
        .ok()?;
    let session = std::str::from_utf8(&output.stdout).ok()?.trim();
    if !output.status.success() || session.is_empty() {
        return None;
    }
    let info = Command::new("/usr/bin/loginctl")
        .args([
            "show-session",
            session,
            "--property=Active",
            "--property=LockedHint",
            "--property=Type",
        ])
        .output()
        .ok()?;
    let values = std::str::from_utf8(&info.stdout).ok()?;
    (info.status.success()
        && ["Active=yes", "LockedHint=no", "Type=wayland"]
            .iter()
            .all(|value| values.lines().any(|line| line == *value)))
    .then(|| session.into())
}

static SESSION_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static WATCHING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn session_epoch() -> Option<u64> {
    use std::sync::atomic::Ordering::SeqCst;
    WATCHING.load(SeqCst).then(|| SESSION_EPOCH.load(SeqCst))
}

pub fn watch_sessions() {
    use std::{
        io::{BufRead, BufReader},
        sync::atomic::Ordering::SeqCst,
    };
    std::thread::spawn(|| loop {
        if let Ok(mut monitor) = Command::new("/usr/bin/gdbus")
            .args(["monitor", "--system", "--dest", "org.freedesktop.login1"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
        {
            if let Some(output) = monitor.stdout.take() {
                for line in BufReader::new(output).lines().map_while(Result::ok) {
                    if line.contains("is owned by") {
                        SESSION_EPOCH.fetch_add(1, SeqCst);
                        WATCHING.store(true, SeqCst);
                    } else if line.contains("does not have an owner") {
                        WATCHING.store(false, SeqCst);
                    } else if line.contains("org.freedesktop.login1.Session.Lock")
                        || line.contains("org.freedesktop.login1.Session.Unlock")
                        || (line.contains("org.freedesktop.login1.Session")
                            && (line.contains("LockedHint") || line.contains("'Active'")))
                    {
                        SESSION_EPOCH.fetch_add(1, SeqCst);
                    }
                }
            }
            let _ = monitor.wait();
        }
        WATCHING.store(false, SeqCst);
        std::thread::sleep(Duration::from_secs(3));
    });
}
