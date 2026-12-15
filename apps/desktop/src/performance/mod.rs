use metrics::{platform, Sample, Sampler};
use notify::{Event, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, BufRead, BufReader, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::mpsc,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

mod metrics;
#[cfg(windows)]
pub use metrics::platform::open;

const PROTOCOL: u64 = 1;
const INTERVAL: Duration = Duration::from_secs(15);
const DAY_MS: u64 = 86_400_000;
const LIMIT: u64 = 50_000_000;

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Settings {
    mode: Mode,
    mute: bool,
    system_cpu: bool,
    chrome_cpu: bool,
    low_ram: bool,
    system_threshold: u8,
    chrome_threshold: u8,
    ram_threshold: u8,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Off,
    Recording,
    Paused,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            mode: Mode::Off,
            mute: false,
            system_cpu: true,
            chrome_cpu: true,
            low_ram: true,
            system_threshold: 90,
            chrome_threshold: 60,
            ram_threshold: 10,
        }
    }
}

#[derive(Default, Deserialize, Serialize)]
struct Alert {
    #[serde(skip)]
    samples: u8,
    latched: bool,
    last: Option<u64>,
}

impl Alert {
    fn update(&mut self, above: Option<bool>, at: u64, muted: bool) -> bool {
        match above {
            None => self.samples = 0,
            Some(false) => {
                self.samples = 0;
                self.latched = false;
            }
            Some(true) => {
                self.samples = self.samples.saturating_add(1);
                if !muted
                    && self.samples >= 3
                    && !self.latched
                    && self
                        .last
                        .is_none_or(|last| at.saturating_sub(last) >= 600_000)
                {
                    self.latched = true;
                    self.last = Some(at);
                    return true;
                }
            }
        }
        false
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn directory() -> io::Result<PathBuf> {
    let (install, _) = crate::backend::install_paths()?;
    let dir = install.join("performance");
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&dir)?;
    }
    #[cfg(windows)]
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> io::Result<T> {
    Ok(serde_json::from_reader(BufReader::new(File::open(path)?))?)
}

fn replace(dir: &Path, filename: &str, value: &impl Serialize) -> io::Result<()> {
    let temporary = dir.join(format!(".{filename}.{}.tmp", std::process::id()));
    let mut file = File::create(&temporary)?;
    serde_json::to_writer(&mut file, value)?;
    drop(file);
    let result = fs::rename(&temporary, dir.join(filename));
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}

fn file_lock(dir: &Path, filename: &str) -> io::Result<File> {
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join(filename))
}

fn journal_name(hour: u64) -> String {
    format!("{hour}.jsonl")
}

fn journals(dir: &Path) -> io::Result<Vec<(u64, PathBuf, u64)>> {
    let mut files: Vec<_> = fs::read_dir(dir)?
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let hour = entry
                .file_name()
                .to_str()?
                .strip_suffix(".jsonl")?
                .parse::<u64>()
                .ok()?;
            Some((hour, entry.path(), entry.metadata().ok()?.len()))
        })
        .collect();
    files.sort_unstable_by_key(|entry| entry.0);
    Ok(files)
}

const HOUR_MS: u64 = 3_600_000;

fn trim(dir: &Path, at: u64) -> io::Result<()> {
    let files = journals(dir)?;
    let mut size = files.iter().map(|entry| entry.2).sum::<u64>();
    for (hour, path, bytes) in files {
        if hour.saturating_mul(HOUR_MS) < at.saturating_sub(7 * DAY_MS) || size > LIMIT {
            fs::remove_file(path)?;
            size = size.saturating_sub(bytes);
        }
    }
    let latest_path = dir.join("latest.json");
    if let Ok(sample) = read_json::<Value>(&latest_path) {
        if sample["at"]
            .as_u64()
            .is_some_and(|time| at.saturating_sub(time) > 7 * DAY_MS)
        {
            fs::remove_file(latest_path)?;
        }
    }
    Ok(())
}

fn save(dir: &Path, sample: &Sample) -> io::Result<()> {
    let mut line = serde_json::to_vec(sample)?;
    line.push(b'\n');
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join(journal_name(sample.at / HOUR_MS)))?
        .write_all(&line)?;
    replace(dir, "latest.json", sample)
}

fn settings(dir: &Path) -> io::Result<Settings> {
    match read_json(&dir.join("settings.json")) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Settings::default()),
        result => result,
    }
}

pub fn record() -> io::Result<()> {
    #[cfg(windows)]
    platform::hide_own_console();
    let dir = directory()?;
    let owner = file_lock(&dir, "recorder.lock")?;
    match owner.try_lock() {
        Ok(()) => {}
        Err(std::fs::TryLockError::WouldBlock) => return Ok(()),
        Err(std::fs::TryLockError::Error(error)) => return Err(error),
    }
    let (watcher, changes) = watch(&dir, &["settings.json"])?;
    let _watcher = watcher;
    let lock = file_lock(&dir, "data.lock")?;
    let mut alerts: [Alert; 3] = read_json(&dir.join("alerts.json")).unwrap_or_default();
    let mut sampler = Sampler::default();
    let mut next = Instant::now();
    let mut last_hour = None;
    let mut last_sample = 0;
    let mut previous_rules = None;
    loop {
        let config = settings(&dir)?;
        match config.mode {
            Mode::Off => return Ok(()),
            Mode::Paused => {
                sampler = Sampler::default();
                previous_rules = None;
                changes.recv().map_err(io::Error::other)?;
                continue;
            }
            Mode::Recording => {}
        }
        match changes.recv_timeout(next.saturating_duration_since(Instant::now())) {
            Ok(()) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err(io::Error::other("Recorder watch closed"))
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        let at = now();
        next = Instant::now() + INTERVAL;
        if at.saturating_sub(last_sample) > 40_000 || at <= last_sample {
            sampler = Sampler::default();
            for alert in &mut alerts {
                alert.samples = 0;
            }
        }
        let Ok(sample) = sampler.sample(at) else {
            continue;
        };
        lock.lock()?;
        let latest_settings = settings(&dir)?;
        if latest_settings.mode != Mode::Recording {
            lock.unlock()?;
            continue;
        }
        save(&dir, &sample)?;
        if last_hour != Some(at / HOUR_MS) {
            trim(&dir, at)?;
            last_hour = Some(at / HOUR_MS);
        }
        last_sample = at;
        let previous = alerts.each_ref().map(|alert| (alert.latched, alert.last));
        let rules = [
            (latest_settings.system_cpu, latest_settings.system_threshold),
            (latest_settings.chrome_cpu, latest_settings.chrome_threshold),
            (latest_settings.low_ram, latest_settings.ram_threshold),
        ];
        for (index, alert) in alerts.iter_mut().enumerate() {
            if previous_rules
                .is_none_or(|previous: [(bool, u8); 3]| previous[index] != rules[index])
            {
                alert.samples = 0;
            }
        }
        previous_rules = Some(rules);
        let signals = [
            (
                latest_settings.system_cpu,
                sample
                    .system_cpu
                    .map(|value| value >= f64::from(latest_settings.system_threshold)),
                "System CPU stayed high",
            ),
            (
                latest_settings.chrome_cpu,
                (sample.chrome_processes > 0)
                    .then_some(sample.chrome_cpu)
                    .flatten()
                    .map(|value| value >= f64::from(latest_settings.chrome_threshold)),
                "Chrome CPU stayed high",
            ),
            (
                latest_settings.low_ram,
                Some(
                    100.0 * sample.ram_available as f64 / (sample.ram_total as f64)
                        < f64::from(latest_settings.ram_threshold),
                ),
                "Available system memory stayed low",
            ),
        ];
        let mut messages = Vec::new();
        for (alert, (enabled, condition, label)) in alerts.iter_mut().zip(signals) {
            if !enabled {
                alert.samples = 0;
                alert.latched = false;
            } else if alert.update(condition, at, latest_settings.mute) {
                messages.push(label);
            }
        }
        if previous != alerts.each_ref().map(|alert| (alert.latched, alert.last)) {
            replace(&dir, "alerts.json", &alerts)?;
        }
        lock.unlock()?;
        for message in messages {
            let result = platform::alert(message);
            replace(
                &dir,
                "notification.json",
                &json!({"at":at,"ok":result.is_ok()}),
            )?;
        }
    }
}

fn watch(
    dir: &Path,
    filenames: &'static [&'static str],
) -> io::Result<(notify::RecommendedWatcher, mpsc::Receiver<()>)> {
    let (send, receive) = mpsc::sync_channel(1);
    // Register before reading any initial state so changes during startup are queued.
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        if event.is_ok_and(|event| {
            (event.kind.is_modify() || event.kind.is_create() || event.kind.is_remove())
                && event.paths.iter().any(|path| {
                    path.file_name()
                        .is_some_and(|name| filenames.iter().any(|file| name == *file))
                })
        }) {
            let _ = send.try_send(());
        }
    })
    .map_err(io::Error::other)?;
    watcher
        .watch(dir, RecursiveMode::NonRecursive)
        .map_err(io::Error::other)?;
    Ok((watcher, receive))
}

fn latest(dir: &Path) -> Option<Value> {
    read_json(&dir.join("latest.json")).ok()
}

fn status(dir: &Path) -> io::Result<Value> {
    let owner = file_lock(dir, "recorder.lock")?;
    let running = match owner.try_lock() {
        Ok(()) => {
            owner.unlock()?;
            false
        }
        Err(std::fs::TryLockError::WouldBlock) => true,
        Err(std::fs::TryLockError::Error(error)) => return Err(error),
    };
    Ok(json!({
        "protocol":PROTOCOL,
        "version":crate::VERSION,
        "platform":std::env::consts::OS,
        "settings":settings(dir)?,
        "latest":latest(dir),
        "running":running,
        "notification":read_json::<Value>(&dir.join("notification.json")).ok(),
    }))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "kebab-case", deny_unknown_fields)]
enum Request {
    Status,
    HistoryIndex { since: u64 },
    History { hour: u64 },
    Configure { settings: Settings },
    Clear,
    TestAlert,
}

fn request(dir: &Path, value: Value) -> io::Result<Value> {
    match serde_json::from_value(value)? {
        Request::Status => status(dir),
        Request::HistoryIndex { since } => {
            let cutoff = since.max(now().saturating_sub(7 * DAY_MS)) / HOUR_MS;
            let hours: Vec<u64> = journals(dir)?
                .into_iter()
                .map(|entry| entry.0)
                .filter(|hour| *hour >= cutoff)
                .collect();
            Ok(json!({"hours":hours}))
        }
        Request::History { hour } => {
            let lock = file_lock(dir, "data.lock")?;
            lock.lock_shared()?;
            let samples: Vec<Value> = match File::open(dir.join(journal_name(hour))) {
                Ok(mut file) => {
                    file.seek(SeekFrom::Start(0))?;
                    BufReader::new(file)
                        .lines()
                        .take(512)
                        .filter_map(|line| serde_json::from_str(&line.ok()?).ok())
                        .collect()
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
                Err(error) => return Err(error),
            };
            Ok(json!({"samples":samples}))
        }
        Request::Configure { settings: config } => {
            if [
                config.system_threshold,
                config.chrome_threshold,
                config.ram_threshold,
            ]
            .iter()
            .any(|threshold| !(1..=100).contains(threshold))
            {
                return Err(io::Error::other("Invalid threshold"));
            }
            // Serialize foreground requests. Avoid holding the data lock when running platform commands.
            let control = file_lock(dir, "control.lock")?;
            control.lock()?;
            let old = settings(dir)?;
            let lock = file_lock(dir, "data.lock")?;
            lock.lock()?;
            replace(dir, "settings.json", &config)?;
            lock.unlock()?;
            if config.mode == Mode::Off && old.mode != Mode::Off {
                platform::stop()?;
            } else if config.mode == Mode::Recording
                && (old.mode == Mode::Off || status(dir)?["running"] == false)
            {
                if let Err(error) = platform::start(&std::env::current_exe()?) {
                    lock.lock()?;
                    replace(dir, "settings.json", &old)?;
                    return Err(error);
                }
            }
            status(dir)
        }
        Request::Clear => {
            let lock = file_lock(dir, "data.lock")?;
            lock.lock()?;
            for (_, file, _) in journals(dir)? {
                fs::remove_file(file)?;
            }
            match fs::remove_file(dir.join("latest.json")) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
            status(dir)
        }
        Request::TestAlert => {
            let result = platform::alert("Browser Mods can show desktop performance alerts.");
            replace(
                dir,
                "notification.json",
                &json!({"at":now(),"ok":result.is_ok()}),
            )?;
            result?;
            status(dir)
        }
    }
}

pub fn serve(mut input: impl io::Read) -> io::Result<()> {
    let dir = directory()?;
    let lock = file_lock(&dir, "data.lock")?;
    lock.lock()?;
    trim(&dir, now())?;
    lock.unlock()?;
    let (watcher, changes) = watch(&dir, &["latest.json", "settings.json", "notification.json"])?;
    let _watcher = watcher;
    crate::respond(
        io::stdout().lock(),
        &json!({"type":"ready","value":status(&dir)?}),
    )?;
    let stream_dir = dir.clone();
    // stdout locks keep native message frames from interleaving. Closing stdin exits the process.
    thread::spawn(move || {
        while changes.recv().is_ok() {
            let Ok(value) = status(&stream_dir) else {
                continue;
            };
            if crate::respond(io::stdout().lock(), &json!({"type":"state","value":value})).is_err()
            {
                break;
            }
        }
    });
    while let Ok(mut value) = crate::read_request(&mut input) {
        let Some(id) = value
            .as_object_mut()
            .and_then(|object| object.remove("id"))
            .and_then(|id| id.as_u64())
        else {
            break;
        };
        let response = match request(&dir, value) {
            Ok(value) => json!({"type":"response","id":id,"value":value}),
            Err(error) => {
                eprintln!("Performance helper: {error}");
                json!({"type":"response","id":id,"error":"The desktop helper could not complete the request."})
            }
        };
        crate::respond(io::stdout().lock(), &response)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alerts_require_sustained_pressure_recovery_and_cooldown() {
        let mut alert = Alert::default();
        for (at, value) in [
            (0, Some(true)),
            (15_000, None),
            (30_000, Some(true)),
            (45_000, Some(true)),
        ] {
            assert!(!alert.update(value, at, false));
        }
        assert!(alert.update(Some(true), 60_000, false));
        assert!(!alert.update(Some(true), 1_000_000, false));
        assert!(!alert.update(Some(false), 1_015_000, false));
        assert!(!alert.update(Some(true), 1_030_000, true));
        assert!(!alert.update(Some(true), 1_045_000, true));
        assert!(!alert.update(Some(true), 1_060_000, true));
        assert!(alert.update(Some(true), 1_075_000, false));
        assert!(!alert.update(Some(false), 1_090_000, false));
        for at in [1_105_000, 1_120_000, 1_135_000] {
            assert!(!alert.update(Some(true), at, false));
        }
    }
}
