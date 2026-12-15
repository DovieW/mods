#[cfg(target_os = "linux")]
mod plasma;

pub fn request(value: &serde_json::Value) -> Option<Result<Option<u64>, &'static str>> {
    let object = value.as_object()?;
    let action = object.get("action")?.as_str()?;
    match action {
        "chatgpt-status" if object.len() == 1 => Some(status().map(|()| None)),
        "chatgpt-track" if object.len() == 1 => Some(track(true).map(|()| None)),
        "chatgpt-untrack" if object.len() == 1 => Some(track(false).map(|()| None)),
        "chatgpt-recent" if object.len() == 2 => {
            let seconds = object.get("seconds")?.as_u64()?;
            (1..=3600)
                .contains(&seconds)
                .then(|| recent(seconds).map(Some))
        }
        "chatgpt-paste" if (3..=4).contains(&object.len()) => {
            let seconds = object.get("seconds")?.as_u64()?;
            let expires = object.get("expiresAt")?.as_u64()?;
            let expected = if object.len() == 4 {
                Some(object.get("expectedAt")?.as_u64()?)
            } else {
                None
            };
            (1..=3600)
                .contains(&seconds)
                .then(|| paste(seconds, expires, expected).map(|()| None))
        }
        _ => None,
    }
}

/// The web route receives a compositor window ID only. Chrome validates the
/// conversation and active tab before asking the helper for a keystroke.
pub fn web_request(value: &serde_json::Value) -> Option<serde_json::Value> {
    let object = value.as_object()?;
    let action = object.get("action")?.as_str()?;
    #[cfg(target_os = "linux")]
    let result = match action {
        "chatgpt-desktop-candidates" if object.len() == 2 => {
            let seconds = object.get("seconds")?.as_u64()?;
            (1..=3600).contains(&seconds).then_some(())?;
            plasma::candidates(seconds)
                .map(|candidates| serde_json::json!({"ok":true,"candidates":candidates}))
        }
        "chatgpt-desktop-paste" if object.len() == 5 => {
            let seconds = object.get("seconds")?.as_u64()?;
            (1..=3600).contains(&seconds).then_some(())?;
            let expires = object.get("expiresAt")?.as_u64()?;
            let at = object.get("expectedAt")?.as_u64()?;
            let window = object.get("key")?.as_str()?;
            plasma::paste(seconds, expires, Some(at), Some(window))
                .map(|()| serde_json::json!({"ok":true}))
        }
        "terminal-track" | "terminal-untrack" if object.len() == 1 => {
            plasma::track_terminal(action == "terminal-track")
                .map(|()| serde_json::json!({"ok":true}))
        }
        "terminal-candidates" if object.len() == 2 => {
            let seconds = object.get("seconds")?.as_u64()?;
            (1..=3600).contains(&seconds).then_some(())?;
            plasma::terminal_candidates(seconds)
                .map(|candidates| serde_json::json!({"ok":true,"candidates":candidates}))
        }
        "terminal-paste" if object.len() == 5 => {
            let seconds = object.get("seconds")?.as_u64()?;
            (1..=3600).contains(&seconds).then_some(())?;
            let expires = object.get("expiresAt")?.as_u64()?;
            let at = object.get("expectedAt")?.as_u64()?;
            let window = object.get("key")?.as_str()?;
            plasma::paste_terminal(seconds, expires, at, window)
                .map(|()| serde_json::json!({"ok":true}))
        }
        "chatgpt-web-status" if object.len() == 1 => {
            plasma::status().map(|()| serde_json::json!({"ok":true}))
        }
        "chatgpt-web-focus" if object.len() == 1 => {
            plasma::chrome_focus().map(|window| serde_json::json!({"ok":true,"window":window}))
        }
        "chatgpt-web-paste" if object.len() == 3 => {
            let window = object.get("window")?.as_str()?;
            let expires = object.get("expiresAt")?.as_u64()?;
            plasma::paste_in_chrome(window, expires).map(|()| serde_json::json!({"ok":true}))
        }
        _ => return None,
    };
    #[cfg(not(target_os = "linux"))]
    let result: Result<serde_json::Value, &'static str> = match action {
        "chatgpt-web-status" | "chatgpt-web-focus" | "chatgpt-web-paste" => Err("unsupported"),
        _ => return None,
    };
    Some(result.unwrap_or_else(|code| serde_json::json!({"ok":false,"code":code})))
}

fn status() -> Result<(), &'static str> {
    #[cfg(target_os = "linux")]
    return plasma::status();
    #[cfg(not(target_os = "linux"))]
    Err("unsupported")
}

fn track(enabled: bool) -> Result<(), &'static str> {
    #[cfg(target_os = "linux")]
    return plasma::track(enabled);
    #[cfg(not(target_os = "linux"))]
    {
        let _ = enabled;
        Err("unsupported")
    }
}

fn recent(seconds: u64) -> Result<u64, &'static str> {
    #[cfg(target_os = "linux")]
    return plasma::recent(seconds);
    #[cfg(not(target_os = "linux"))]
    {
        let _ = seconds;
        Err("unsupported")
    }
}

fn paste(seconds: u64, expires: u64, expected: Option<u64>) -> Result<(), &'static str> {
    #[cfg(target_os = "linux")]
    return plasma::paste(seconds, expires, expected, None);
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (seconds, expires, expected);
        Err("unsupported")
    }
}

#[cfg(target_os = "linux")]
pub(crate) use plasma::chrome_desktop_snapshot;
#[cfg(target_os = "linux")]
pub(crate) fn chrome_dark_reader_shortcut(expires: u64) -> Result<(), &'static str> {
    plasma::dark_reader_shortcut(expires)
}
