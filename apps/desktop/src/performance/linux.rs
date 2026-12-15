use super::{Counters, Process};
use std::{fs, io, os::unix::fs::MetadataExt, path::Path, process::Command};

const SERVICE: &str = "browser-mods-performance.service";

fn number(fields: &[&str], index: usize) -> Option<u64> {
    fields.get(index)?.parse().ok()
}

fn property(data: &str, key: &str) -> Option<u64> {
    data.lines().find_map(|line| {
        line.strip_prefix(key)?
            .split_whitespace()
            .next()?
            .parse()
            .ok()
    })
}

fn process(dir: &Path, uid: u32) -> Option<Process> {
    if dir.metadata().ok()?.uid() != uid {
        return None;
    }
    let executable = fs::read_link(dir.join("exe")).ok()?;
    if !matches!(
        executable.file_name()?.to_str()?,
        "chrome"
            | "chromium"
            | "chromium-browser"
            | "google-chrome"
            | "chrome (deleted)"
            | "chromium (deleted)"
    ) {
        return None;
    }
    let stat = fs::read_to_string(dir.join("stat")).ok()?;
    let fields: Vec<_> = stat.rsplit_once(')')?.1.split_whitespace().collect();
    let status = fs::read_to_string(dir.join("status")).ok();
    let io = fs::read_to_string(dir.join("io")).ok().and_then(|data| {
        Some((
            property(&data, "read_bytes:")?,
            property(&data, "write_bytes:")?,
        ))
    });
    Some(Process {
        started: number(&fields, 19)?,
        ticks: number(&fields, 11)?.saturating_add(number(&fields, 12)?),
        resident: status
            .and_then(|status| property(&status, "VmRSS:"))
            .map(|kb| kb * 1024),
        private: None,
        io,
    })
}

fn pressure(kind: &str) -> Option<f64> {
    let data = fs::read_to_string(Path::new("/proc/pressure").join(kind)).ok()?;
    data.lines().find_map(|line| {
        line.strip_prefix("some avg10=")?
            .split_whitespace()
            .next()?
            .parse()
            .ok()
    })
}

pub fn read() -> io::Result<Counters> {
    let stat = fs::read_to_string("/proc/stat")?;
    let fields: Vec<_> = stat
        .lines()
        .next()
        .unwrap_or_default()
        .split_whitespace()
        .skip(1)
        .take(8)
        .collect();
    let ticks: u64 = fields
        .iter()
        .filter_map(|field| field.parse::<u64>().ok())
        .sum();
    let idle = number(&fields, 3).unwrap_or(0) + number(&fields, 4).unwrap_or(0);
    let memory = fs::read_to_string("/proc/meminfo")?;
    let get = |key| property(&memory, key).unwrap_or(0) * 1024;
    let total = get("MemTotal:");
    let available = property(&memory, "MemAvailable:")
        .map(|kb| kb * 1024)
        .ok_or_else(|| io::Error::other("MemAvailable unavailable"))?;
    if total == 0 || ticks == 0 {
        return Err(io::Error::other("Invalid system counters"));
    }
    let swap = get("SwapTotal:");
    let uid = fs::metadata("/proc/self")?.uid();
    let chrome = fs::read_dir("/proc")?
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let id = entry.file_name().to_str()?.parse().ok()?;
            Some((id, process(&entry.path(), uid)?))
        })
        .collect();
    Ok(Counters {
        cpu: (ticks, ticks.saturating_sub(idle)),
        memory: (available, total),
        swap: (swap.saturating_sub(get("SwapFree:")), swap),
        commit: None,
        pagefile: None,
        pressure: (pressure("cpu"), pressure("memory")),
        chrome,
    })
}

fn systemctl(args: &[&str]) -> io::Result<()> {
    let status = Command::new("/usr/bin/systemctl")
        .arg("--user")
        .args(args)
        .output()?;
    if status.status.success() {
        Ok(())
    } else {
        Err(io::Error::other("User systemd command failed"))
    }
}

pub fn start(binary: &Path) -> io::Result<()> {
    use std::os::unix::ffi::OsStrExt;
    let home = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|value| !value.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| Path::new(&home).join(".config")))
        .ok_or_else(|| io::Error::other("User config directory unavailable"))?;
    let dir = home.join("systemd/user");
    fs::create_dir_all(&dir)?;
    let mut path = String::new();
    for byte in binary.as_os_str().as_bytes() {
        match byte {
            b'%' => path.push_str("%%"),
            b'$' => path.push_str("$$"),
            b'/' | b'.' | b'_' | b'-' | b'0'..=b'9' | b'A'..=b'Z' | b'a'..=b'z' => {
                path.push(char::from(*byte))
            }
            other => path.push_str(&format!("\\x{other:02x}")),
        }
    }
    fs::write(dir.join(SERVICE), format!(
        "[Unit]\nDescription=Browser Mods performance recorder\nPartOf=graphical-session.target\n\n[Service]\nExecStart=\"{path}\" performance-record\nRestart=on-failure\nRestartSec=15\nUMask=0077\nNice=10\n\n[Install]\nWantedBy=graphical-session.target\n"
    ))?;
    systemctl(&["daemon-reload"])?;
    systemctl(&["enable", "--now", SERVICE])
}

pub fn stop() -> io::Result<()> {
    systemctl(&["disable", "--now", SERVICE])
}

pub fn alert(body: &str) -> io::Result<()> {
    let status = Command::new("/usr/bin/notify-send")
        .args([
            "-a",
            "Browser Mods",
            "-i",
            "utilities-system-monitor",
            "Browser performance",
            body,
        ])
        .output()?;
    if status.status.success() {
        Ok(())
    } else {
        Err(io::Error::other("Desktop notification failed"))
    }
}
