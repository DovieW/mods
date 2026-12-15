#[cfg(windows)]
use serde::Serialize;
use serde_json::{json, Value};

#[cfg(windows)]
#[path = "desktops/windows.rs"]
mod windows;

#[derive(Clone, Copy)]
pub(crate) enum Direction {
    Left,
    Right,
}

impl Direction {
    pub(crate) fn step(self) -> i32 {
        match self {
            Self::Left => -1,
            Self::Right => 1,
        }
    }
}

#[cfg(windows)]
#[derive(Serialize)]
pub(crate) struct DesktopWindow {
    pub(crate) title: u32,
    pub(crate) left: i32,
    pub(crate) top: i32,
    pub(crate) width: i32,
    pub(crate) height: i32,
    pub(crate) source: bool,
    pub(crate) destination: bool,
}

#[cfg(any(windows, test))]
fn title_hash(title: &str, salt: &str) -> u32 {
    let title = [
        " - Google Chrome for Testing",
        " - Google Chrome",
        " - Chromium",
    ]
    .iter()
    .find_map(|suffix| title.strip_suffix(suffix))
    .unwrap_or(title);
    salt.encode_utf16()
        .chain(title.trim().encode_utf16())
        .fold(2_166_136_261u32, |hash, c| {
            (hash ^ u32::from(c)).wrapping_mul(16_777_619)
        })
}

#[cfg(target_os = "linux")]
fn snapshot(direction: Direction) -> Result<Value, &'static str> {
    crate::chatgpt::chrome_desktop_snapshot(direction)
}

#[cfg(windows)]
fn snapshot(direction: Direction) -> Result<Value, &'static str> {
    windows::snapshot(direction)
}

pub(crate) fn request(value: &Value) -> Option<Value> {
    if value["action"] != "chrome-desktop-neighbor" {
        return None;
    }
    let response = if value.as_object().is_some_and(|data| data.len() == 2) {
        match value["direction"].as_str() {
            Some("left") => snapshot(Direction::Left),
            Some("right") => snapshot(Direction::Right),
            _ => Err("invalid_request"),
        }
    } else {
        Err("invalid_request")
    };
    Some(response.unwrap_or_else(|code| json!({"ok":false, "code":code})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_desktop_requests_with_extra_arguments() {
        assert_eq!(
            request(&json!({"action":"chrome-desktop-neighbor","direction":"left","target":55})),
            Some(json!({"ok":false,"code":"invalid_request"}))
        );
    }

    #[test]
    fn hashes_only_the_normalized_tab_title() {
        assert_eq!(
            title_hash("New Tab - Google Chrome", "test"),
            title_hash("New Tab", "test")
        );
        assert_ne!(
            title_hash("New Tab", "test"),
            title_hash("New Tab", "other")
        );
    }
}
