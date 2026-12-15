use std::{
    env, fs,
    os::unix::fs::OpenOptionsExt,
    path::PathBuf,
    process::{Command, Stdio},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use crate::backend;

const TRACKER: &str = "browser-mods-chatgpt-recency-v3";
const PREVIOUS_TRACKER: &str = "browser-mods-chatgpt-recency-v2";
const LEGACY_TRACKER: &str = "browser-mods-chatgpt-recency";
const TERMINAL_TRACKER: &str = "browser-mods-terminal-recency";
const TERMINAL_CLASSES: &str = r"/^(com\.mitchellh\.)?ghostty$|^(org\.kde\.)?konsole$|^(kitty|alacritty|wezterm|org\.wezfurlong\.wezterm|foot|gnome-terminal|org\.gnome\.terminal|org\.gnome\.console)$/i";
const KWIN: &str = "org.kde.KWin";
const SCRIPTING: &str = "org.kde.kwin.Scripting";
const TRACKING_SCRIPT: &str = r#"
function trackedWindow(window) {
    if (!window || !window.normalWindow || window.transient ||
        !CLASS_PATTERN.test(String(window.resourceClass))) return null;
    return { id: String(window.internalId), pid: window.pid };
}

let activeTarget = trackedWindow(workspace.activeWindow);
let recent = [];
workspace.windowActivated.connect(window => {
    const next = trackedWindow(window);
    if (activeTarget && (!next || next.id !== activeTarget.id)) {
        const at = Date.now();
        recent = [{ id: activeTarget.id, pid: activeTarget.pid, at }, ...recent
            .filter(entry => entry.id !== activeTarget.id && at - entry.at <= 3600000)]
            .slice(0, 32);
    }
    activeTarget = next;
});
if (registerShortcut("TRACKER_NAME", "Browser Mods recent window lookup", "", () => {
    const source = workspace.activeWindow;
    if (!recent.length || !source || !source.normalWindow || source.transient ||
        !/^google-chrome(-stable)?$/i.test(String(source.resourceClass))) {
        print("RECENT_MARKER none");
        return;
    }
    const windows = workspace.windowList();
    print("RECENT_MARKER " + JSON.stringify(recent
        .filter(entry => windows.some(window =>
            String(window.internalId) === entry.id && window.pid === entry.pid))
        .map(entry => entry.id + " " + entry.pid + " " + entry.at +
            " " + String(source.internalId))));
})) print("READY_MARKER ready");
"#;

#[derive(Clone, Copy)]
enum WindowKind {
    ChatGpt,
    Terminal,
}

impl WindowKind {
    fn tracker(self) -> &'static str {
        match self {
            Self::ChatGpt => TRACKER,
            Self::Terminal => TERMINAL_TRACKER,
        }
    }

    fn recent_marker(self) -> &'static str {
        match self {
            Self::ChatGpt => "BModsChatGPTRecent",
            Self::Terminal => "BModsTerminalRecent",
        }
    }

    fn ready_marker(self) -> &'static str {
        match self {
            Self::ChatGpt => "BModsChatGPTTracker",
            Self::Terminal => "BModsTerminalTracker",
        }
    }

    fn pattern(self) -> &'static str {
        match self {
            Self::ChatGpt => "/^chatgpt$/i",
            Self::Terminal => TERMINAL_CLASSES,
        }
    }

    fn matches_process(self, pid: u32) -> bool {
        let Ok(executable) = fs::read_link(format!("/proc/{pid}/exe")) else {
            return false;
        };
        match self {
            Self::ChatGpt => executable.as_os_str() == "/usr/lib/chatgpt/ChatGPT",
            Self::Terminal => matches!(
                executable.file_name().and_then(|name| name.to_str()),
                Some(
                    "ghostty"
                        | "konsole"
                        | "kitty"
                        | "alacritty"
                        | "wezterm"
                        | "wezterm-gui"
                        | "foot"
                        | "gnome-terminal-server"
                        | "kgx"
                )
            ),
        }
    }
}

fn run(program: &str, args: &[&str]) -> Result<String, &'static str> {
    let result = Command::new("/usr/bin/timeout")
        .args(["--kill-after=0.1s", "0.7s", program])
        .args(args)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|_| "desktop_unavailable")?;
    if !result.status.success() {
        return Err("desktop_unavailable");
    }
    String::from_utf8(result.stdout)
        .map(|value| value.trim().to_string())
        .map_err(|_| "desktop_unavailable")
}

fn dbus(args: &[&str]) -> Result<String, &'static str> {
    run("/usr/bin/qdbus6", args)
}

fn scripting(method: &str, args: &[&str]) -> Result<String, &'static str> {
    let method = format!("{SCRIPTING}.{method}");
    let mut command = vec![KWIN, "/Scripting", &method];
    command.extend_from_slice(args);
    dbus(&command)
}

struct Script {
    path: PathBuf,
    name: String,
}

impl Script {
    fn new(name: &str, body: &str) -> Result<Self, &'static str> {
        use std::io::Write;

        let runtime = env::var_os("XDG_RUNTIME_DIR").ok_or("desktop_unavailable")?;
        let path = PathBuf::from(runtime).join(format!("{name}-{}.js", std::process::id()));
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&path)
            .map_err(|_| "desktop_unavailable")?;
        let script = Self {
            path,
            name: name.into(),
        };
        file.write_all(body.as_bytes())
            .map_err(|_| "desktop_unavailable")?;
        Ok(script)
    }

    fn load(&self) -> Result<u32, &'static str> {
        let path = self.path.to_str().ok_or("desktop_unavailable")?;
        scripting("loadScript", &[path, &self.name])?
            .parse()
            .map_err(|_| "desktop_unavailable")
    }

    fn start(&self) -> Result<(), &'static str> {
        let occupied = dbus(&[KWIN])?;
        let mut reservations = ScriptSlots(Vec::new());
        for attempt in 0..8 {
            let id = self.load()?;
            let path = format!("/Scripting/Script{id}");
            if !occupied.lines().any(|line| line == path) {
                dbus(&[KWIN, &path, "org.kde.kwin.Script.run"])?;
                return Ok(());
            }
            if scripting("unloadScript", &[&self.name])? != "true" {
                return Err("desktop_unavailable");
            }
            // KWin allocates script IDs from the number of loaded scripts.
            // After an unload, an ID can still belong to a different script.
            // Keep an inert slot occupied until our script has its own path.
            let name = format!("browser-mods-script-slot-{}-{attempt}", std::process::id());
            reservations.0.push(Script::new(&name, "void 0;")?);
            if let Some(slot) = reservations.0.last() {
                slot.load()?;
            }
        }
        Err("desktop_unavailable")
    }
}

impl Drop for Script {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

struct ScriptSlots(Vec<Script>);

impl Drop for ScriptSlots {
    fn drop(&mut self) {
        for slot in self.0.iter().rev() {
            let _ = scripting("unloadScript", &[&slot.name]);
        }
    }
}

pub(super) fn status() -> Result<(), &'static str> {
    if !backend::ready() {
        return Err("input_unavailable");
    }
    scripting("isScriptLoaded", &[TRACKER]).map(|_| ())
}

fn unload_tracker(name: &str) -> Result<(), &'static str> {
    if scripting("isScriptLoaded", &[name])? == "true"
        && scripting("unloadScript", &[name])? != "true"
    {
        return Err("desktop_unavailable");
    }
    dbus(&[
        "org.kde.kglobalaccel",
        "/kglobalaccel",
        "org.kde.KGlobalAccel.unregister",
        "kwin",
        name,
    ])?;
    Ok(())
}

pub(super) fn track(enabled: bool) -> Result<(), &'static str> {
    for name in [LEGACY_TRACKER, PREVIOUS_TRACKER] {
        if scripting("isScriptLoaded", &[name])? == "true" {
            unload_tracker(name)?;
        }
    }
    track_window(WindowKind::ChatGpt, enabled)
}

pub(super) fn track_terminal(enabled: bool) -> Result<(), &'static str> {
    track_window(WindowKind::Terminal, enabled)
}

fn track_window(kind: WindowKind, enabled: bool) -> Result<(), &'static str> {
    let tracker = kind.tracker();
    match (enabled, scripting("isScriptLoaded", &[tracker])?.as_str()) {
        (false, "true" | "false") => {
            unload_tracker(tracker)?;
        }
        (true, "false") => {
            if !backend::ready() {
                return Err("input_unavailable");
            }
            let body = TRACKING_SCRIPT
                .replace("CLASS_PATTERN", kind.pattern())
                .replace("TRACKER_NAME", tracker)
                .replace("READY_MARKER", kind.ready_marker())
                .replace("RECENT_MARKER", kind.recent_marker());
            let script = Script::new(tracker, &body)?;
            let started = epoch()?;
            // KWin reads scripts asynchronously. Keep the file until the
            // tracker has registered its callback and acknowledged startup.
            let ready = script
                .start()
                .and_then(|()| reply(kind.ready_marker(), started, 12))
                .is_ok_and(|message| message == "ready");
            if !ready {
                let _ = unload_tracker(tracker);
                return Err("desktop_unavailable");
            }
        }
        (true, "true") => {}
        _ => return Err("desktop_unavailable"),
    }
    Ok(())
}

fn epoch() -> Result<Duration, &'static str> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "desktop_unavailable")
}

fn reply(prefix: &str, since: Duration, attempts: usize) -> Result<String, &'static str> {
    let since = format!("@{}.{:06}", since.as_secs(), since.subsec_micros());
    for attempt in 0..attempts {
        if attempt > 0 {
            thread::sleep(Duration::from_millis(45));
        }
        if let Ok(output) = run(
            "/usr/bin/journalctl",
            &[
                "--user",
                "--no-pager",
                "-o",
                "cat",
                "--since",
                &since,
                "-u",
                "plasma-kwin_wayland.service",
                "-u",
                "plasma-kwin_x11.service",
                "-n",
                "1",
                "--grep",
                &format!("^js: {prefix} "),
            ],
        ) {
            if let Some(value) = output.strip_prefix(&format!("js: {prefix} ")) {
                return Ok(value.to_string());
            }
        }
    }
    Err("desktop_unavailable")
}

fn window_id(id: &str) -> bool {
    let Some(id) = id.strip_prefix('{').and_then(|id| id.strip_suffix('}')) else {
        return false;
    };
    id.len() == 36
        && id.split('-').map(str::len).eq([8, 4, 4, 4, 12])
        && id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
}

struct Target {
    id: String,
    pid: u32,
    source: String,
    at: u64,
}

fn target(response: &str, now: u64, seconds: u64) -> Option<Target> {
    let mut fields = response.split_ascii_whitespace();
    let (id, pid, at, source) = (
        fields.next()?,
        fields.next()?.parse::<u32>().ok()?,
        fields.next()?.parse::<u64>().ok()?,
        fields.next()?,
    );
    let age = now.checked_sub(at)?;
    if fields.next().is_some()
        || !window_id(id)
        || !window_id(source)
        || id == source
        || pid == 0
        || age > seconds * 1000
    {
        return None;
    }
    Some(Target {
        id: id.into(),
        pid,
        source: source.into(),
        at,
    })
}

fn observe(kind: WindowKind, seconds: u64) -> Result<Vec<Target>, &'static str> {
    let requested = epoch()?;
    match kind {
        WindowKind::ChatGpt => track(true)?,
        WindowKind::Terminal if scripting("isScriptLoaded", &[kind.tracker()])? != "true" => {
            return Ok(Vec::new())
        }
        WindowKind::Terminal => {}
    }
    dbus(&[
        "org.kde.kglobalaccel",
        "/component/kwin",
        "org.kde.kglobalaccel.Component.invokeShortcut",
        kind.tracker(),
    ])?;
    let response = reply(kind.recent_marker(), requested, 3)?;
    if response == "none" {
        return Ok(Vec::new());
    }
    let records =
        serde_json::from_str::<Vec<String>>(&response).map_err(|_| "desktop_unavailable")?;
    let now = epoch()?.as_millis() as u64;
    if !backend::ready() {
        return Err("input_unavailable");
    }
    Ok(records
        .iter()
        .take(32)
        .filter_map(|record| target(record, now, seconds))
        .filter(|target| kind.matches_process(target.pid))
        .collect())
}

pub(super) fn candidates(seconds: u64) -> Result<Vec<serde_json::Value>, &'static str> {
    window_candidates(WindowKind::ChatGpt, seconds)
}

pub(super) fn terminal_candidates(seconds: u64) -> Result<Vec<serde_json::Value>, &'static str> {
    window_candidates(WindowKind::Terminal, seconds)
}

fn window_candidates(
    kind: WindowKind,
    seconds: u64,
) -> Result<Vec<serde_json::Value>, &'static str> {
    Ok(observe(kind, seconds)?
        .into_iter()
        .map(|target| serde_json::json!({"key":target.id,"at":target.at}))
        .collect())
}

pub(super) fn recent(seconds: u64) -> Result<u64, &'static str> {
    observe(WindowKind::ChatGpt, seconds)?
        .first()
        .map(|target| target.at)
        .ok_or("no_recent_chatgpt")
}

fn active_chrome() -> Result<(String, u64), &'static str> {
    if !backend::ready() {
        return Err("input_unavailable");
    }
    let name = format!("browser-mods-chrome-focus-{}", std::process::id());
    let marker = format!("BModsChromeFocus{}", std::process::id());
    let body = format!(
        r#"
const window = workspace.activeWindow;
if (window && window.normalWindow && !window.transient &&
    /^google-chrome(-stable)?$/i.test(String(window.resourceClass)))
    print("{marker} " + String(window.internalId) + " " + window.pid + " " + Date.now());
else
    print("{marker} none");
"#
    );
    let script = Script::new(&name, &body)?;
    let started = epoch()?;
    let observed = script.start().and_then(|()| reply(&marker, started, 3));
    let _ = scripting("unloadScript", &[&name]);
    let response = observed?;
    let mut fields = response.split_ascii_whitespace();
    let window = fields
        .next()
        .filter(|window| window_id(window))
        .ok_or("focus_unconfirmed")?;
    let pid = fields
        .next()
        .and_then(|value| value.parse::<u32>().ok())
        .ok_or("focus_unconfirmed")?;
    let at = fields
        .next()
        .and_then(|value| value.parse::<u64>().ok())
        .ok_or("focus_unconfirmed")?;
    if fields.next().is_some()
        || !fs::read_link(format!("/proc/{pid}/exe"))
            .is_ok_and(|exe| exe.as_os_str() == "/opt/google/chrome/chrome")
    {
        return Err("focus_unconfirmed");
    }
    Ok((window.into(), at))
}

pub(super) fn chrome_focus() -> Result<String, &'static str> {
    active_chrome().map(|(window, _)| window)
}

pub(super) fn dark_reader_shortcut(expires: u64) -> Result<(), &'static str> {
    let (_, at) = active_chrome()?;
    let now = epoch()?.as_millis() as u64;
    if now > expires || !now.checked_sub(at).is_some_and(|age| age <= 250) {
        return Err("focus_unconfirmed");
    }
    backend::dark_reader_keypress()
}

pub(super) fn paste_in_chrome(window: &str, expires: u64) -> Result<(), &'static str> {
    if !window_id(window) {
        return Err("focus_unconfirmed");
    }
    let now = epoch()?.as_millis() as u64;
    if expires < now || expires - now > 1200 {
        return Err("expired");
    }
    let (active, confirmed_at) = active_chrome().map_err(|_| "target_unavailable")?;
    let now = epoch()?.as_millis() as u64;
    if active != window || !now.checked_sub(confirmed_at).is_some_and(|age| age <= 250) {
        return Err("target_unavailable");
    }
    if now > expires {
        return Err("expired");
    }
    backend::paste()
}

pub(super) fn paste(
    seconds: u64,
    expires: u64,
    expected: Option<u64>,
    window: Option<&str>,
) -> Result<(), &'static str> {
    paste_window(WindowKind::ChatGpt, seconds, expires, expected, window)
}

pub(super) fn paste_terminal(
    seconds: u64,
    expires: u64,
    expected: u64,
    window: &str,
) -> Result<(), &'static str> {
    paste_window(
        WindowKind::Terminal,
        seconds,
        expires,
        Some(expected),
        Some(window),
    )
}

fn paste_window(
    kind: WindowKind,
    seconds: u64,
    expires: u64,
    expected: Option<u64>,
    window: Option<&str>,
) -> Result<(), &'static str> {
    let now = epoch()?.as_millis() as u64;
    if expires < now || expires - now > 5000 {
        return Err("expired");
    }
    let target = observe(kind, seconds)
        .map_err(|_| "target_unavailable")?
        .into_iter()
        .find(|target| {
            expected.is_none_or(|at| at == target.at) && window.is_none_or(|id| id == target.id)
        })
        .ok_or("target_unavailable")?;
    let expires = expires.min(target.at + seconds * 1000);
    let now = epoch()?;
    let name = format!("browser-mods-chatgpt-focus-{}", std::process::id());
    let marker = format!("BModsChatGPTFocus{}", std::process::id());
    let body = format!(
        r#"
const source = workspace.activeWindow;
const isTarget = window => window && String(window.internalId) === "{id}";
const target = workspace.windowList().find(window =>
    isTarget(window) && window.pid === {pid} &&
    window.normalWindow && !window.transient &&
    {class_pattern}.test(String(window.resourceClass)));
if (Date.now() <= {expires} && source && String(source.internalId) === "{source}" && target) {{
    workspace.activeWindow = target;
    if (isTarget(workspace.activeWindow)) {{
        workspace.windowActivated.connect(window => {{
            if (!isTarget(window)) print("{marker} changed");
        }});
        print("{marker} " + Date.now());
    }} else {{
        print("{marker} changed");
    }}
}} else {{
    print("{marker} changed");
}}
"#,
        id = target.id,
        pid = target.pid,
        class_pattern = kind.pattern(),
        source = target.source
    );
    let script = Script::new(&name, &body)?;
    let focused = script
        .start()
        .and_then(|()| reply(&marker, now, 3))
        .ok()
        .and_then(|value| value.parse::<u128>().ok())
        .is_some_and(|focused_at| {
            epoch().is_ok_and(|now| {
                let now = now.as_millis();
                now <= expires.into() && now.checked_sub(focused_at).is_some_and(|age| age <= 250)
            })
        });
    let pasted = if focused {
        backend::paste()
    } else {
        Err("target_unavailable")
    };
    let _ = scripting("unloadScript", &[&name]);
    pasted
}

#[cfg(test)]
mod tests {
    use super::{paste_in_chrome, target};

    #[test]
    fn chrome_paste_rejects_invalid_or_expired_requests() {
        assert_eq!(paste_in_chrome("invalid", 1), Err("focus_unconfirmed"));
        assert_eq!(
            paste_in_chrome("{11111111-1111-1111-1111-111111111111}", 1),
            Err("expired")
        );
    }

    #[test]
    fn recent_window_response_requires_exact_ids_and_fresh_timestamp() {
        let id = "{11111111-1111-1111-1111-111111111111}";
        let source = "{22222222-2222-2222-2222-222222222222}";
        let response = format!("{id} 123 4000 {source}");
        assert_eq!(target(&response, 5000, 1).unwrap().pid, 123);
        assert!(target(&response, 5001, 1).is_none());
        assert!(target(&response, 3999, 1).is_none());
        assert!(target(&format!("{response} extra"), 5000, 1).is_none());
        assert!(target(&format!("invalid 123 4000 {source}"), 5000, 1).is_none());
        assert!(target(&format!("{id} 123 4000 {id}"), 5000, 1).is_none());
    }
}

pub(crate) fn chrome_desktop_snapshot(
    direction: crate::desktops::Direction,
) -> Result<serde_json::Value, &'static str> {
    use serde_json::Value;
    let started = epoch()?;
    let marker = format!("BModsDesktop{}{}", std::process::id(), started.as_micros());
    let step = direction.step();
    let script = format!(
        r#"
(function () {{
    const source = workspace.activeWindow;
    function isChrome(window) {{
        return window && window.normalWindow && !window.transient &&
            /^(google-chrome(-stable|-for-testing)?|chromium(-browser)?)$/i.test(String(window.resourceClass));
    }}
    function titleHash(caption) {{
        const title = "{marker}" + String(caption).replace(/ - (Google Chrome( for Testing)?|Chromium)$/, "").trim();
        let hash = 2166136261;
        for (let i = 0; i < title.length; i++) hash = Math.imul(hash ^ title.charCodeAt(i), 16777619);
        return hash >>> 0;
    }}
    if (!isChrome(source) || source.onAllDesktops) {{
        print("{marker} " + JSON.stringify({{ok:false, code:"desktop_source"}}));
        return;
    }}
    const desktops = workspace.desktops;
    const current = desktops.findIndex(desktop => desktop.id === workspace.currentDesktop.id);
    const column = current % workspace.desktopGridWidth;
    const next = current + ({step});
    if (current < 0 || column + ({step}) < 0 || column + ({step}) >= workspace.desktopGridWidth ||
        next < 0 || next >= desktops.length) {{
        print("{marker} " + JSON.stringify({{ok:false, code:"desktop_edge"}}));
        return;
    }}
    const destination = desktops[next].id;
    const candidates = workspace.windowList().filter(window => isChrome(window) && window.pid === source.pid);
    if (candidates.length > 64) {{
        print("{marker} " + JSON.stringify({{ok:false, code:"desktop_ambiguous"}}));
        return;
    }}
    const windows = candidates.map(window => ({{
        title: titleHash(window.caption),
        left: Math.round(window.frameGeometry.x),
        top: Math.round(window.frameGeometry.y),
        width: Math.round(window.frameGeometry.width),
        height: Math.round(window.frameGeometry.height),
        source: window.internalId.toString() === source.internalId.toString(),
        destination: !window.onAllDesktops && window.desktops.length === 1 &&
            window.desktops[0].id === destination &&
            (!window.activities.length || window.activities.includes(workspace.currentActivity))
    }}));
    print("{marker} " + JSON.stringify({{ok:true, salt:"{marker}", windows}}));
}})();
"#
    );
    let native = Script::new(&marker, &script)?;
    let observed = native.start().and_then(|()| reply(&marker, started, 6));
    let _ = scripting("unloadScript", &[&marker]);
    let value: Value = serde_json::from_str(&observed?).map_err(|_| "desktop_unavailable")?;
    Ok(value)
}
