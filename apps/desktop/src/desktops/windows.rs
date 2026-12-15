use super::{title_hash, DesktopWindow, Direction};
use serde_json::{json, Value};
use std::time::{SystemTime, UNIX_EPOCH};
use windows::{
    core::GUID,
    Win32::{
        Foundation::HWND,
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
            COINIT_APARTMENTTHREADED,
        },
        UI::Shell::{IVirtualDesktopManager, VirtualDesktopManager},
    },
};
use windows_sys::{
    core::BOOL,
    Win32::Foundation::{HWND as Handle, LPARAM, RECT},
    Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_BINARY},
    Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, GetForegroundWindow, GetWindowRect, GetWindowTextW,
        GetWindowThreadProcessId, IsWindowVisible,
    },
};

struct Com;

impl Drop for Com {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

fn desktop_order() -> Result<Vec<GUID>, &'static str> {
    let key: Vec<_> = "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VirtualDesktops\0"
        .encode_utf16()
        .collect();
    let name: Vec<_> = "VirtualDesktopIDs\0".encode_utf16().collect();
    let mut bytes = [0u8; 16 * 128];
    let mut size = bytes.len() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            name.as_ptr(),
            RRF_RT_REG_BINARY,
            std::ptr::null_mut(),
            bytes.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if status != 0 || size == 0 || size as usize > bytes.len() || size % 16 != 0 {
        return Err("desktop_unavailable");
    }
    let guids = bytes[..size as usize]
        .chunks_exact(16)
        .map(|entry| {
            GUID::from_values(
                u32::from_le_bytes(entry[0..4].try_into().expect("a GUID field")),
                u16::from_le_bytes(entry[4..6].try_into().expect("a GUID field")),
                u16::from_le_bytes(entry[6..8].try_into().expect("a GUID field")),
                entry[8..16].try_into().expect("a GUID field"),
            )
        })
        .collect::<Vec<_>>();
    if guids
        .iter()
        .enumerate()
        .any(|(index, id)| guids[..index].contains(id))
    {
        return Err("desktop_unavailable");
    }
    Ok(guids)
}

fn process(window: Handle) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(window, &mut pid) };
    pid
}

fn browser_class(window: Handle) -> bool {
    let mut class = [0u16; 64];
    let count = unsafe { GetClassNameW(window, class.as_mut_ptr(), class.len() as i32) };
    count > 0 && String::from_utf16_lossy(&class[..count as usize]) == "Chrome_WidgetWin_1"
}

struct Search {
    pid: u32,
    found: Vec<Handle>,
}
unsafe extern "system" fn collect(window: Handle, param: LPARAM) -> BOOL {
    let search = &mut *(param as *mut Search);
    if process(window) == search.pid && browser_class(window) && IsWindowVisible(window) != 0 {
        search.found.push(window);
        if search.found.len() > 64 {
            return 0;
        }
    }
    1
}

pub(super) fn snapshot(direction: Direction) -> Result<Value, &'static str> {
    let source = unsafe { GetForegroundWindow() };
    let pid = process(source);
    if pid == 0 || !browser_class(source) {
        return Err("desktop_source");
    }
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok() }
        .map_err(|_| "desktop_unavailable")?;
    let _com = Com;
    let manager: IVirtualDesktopManager =
        unsafe { CoCreateInstance(&VirtualDesktopManager, None, CLSCTX_INPROC_SERVER) }
            .map_err(|_| "desktop_unavailable")?;
    let source_desktop =
        unsafe { manager.GetWindowDesktopId(HWND(source)) }.map_err(|_| "desktop_source")?;
    if !unsafe { manager.IsWindowOnCurrentVirtualDesktop(HWND(source)) }
        .map(|value| value.as_bool())
        .unwrap_or(false)
    {
        return Err("desktop_source");
    }
    let order = desktop_order()?;
    let position = order
        .iter()
        .position(|id| id == &source_desktop)
        .ok_or("desktop_unavailable")?;
    let neighbor = position
        .checked_add_signed(direction.step() as isize)
        .and_then(|index| order.get(index))
        .ok_or("desktop_edge")?;
    let mut search = Search {
        pid,
        found: Vec::new(),
    };
    if unsafe { EnumWindows(Some(collect), &mut search as *mut Search as LPARAM) } == 0 {
        return Err("desktop_ambiguous");
    }

    let salt = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "desktop_unavailable")?
        .as_micros()
        .to_string();
    let mut windows = Vec::new();
    for window in search.found {
        let Ok(desktop) = (unsafe { manager.GetWindowDesktopId(HWND(window)) }) else {
            continue;
        };
        let mut rect = RECT::default();
        if unsafe { GetWindowRect(window, &mut rect) } == 0 {
            continue;
        }
        let mut caption = [0u16; 4096];
        let length = unsafe { GetWindowTextW(window, caption.as_mut_ptr(), caption.len() as i32) };
        if length < 1 || length as usize >= caption.len() - 1 {
            continue;
        }
        windows.push(DesktopWindow {
            title: title_hash(
                &String::from_utf16_lossy(&caption[..length as usize]),
                &salt,
            ),
            left: rect.left,
            top: rect.top,
            width: rect.right - rect.left,
            height: rect.bottom - rect.top,
            source: window == source,
            destination: desktop == *neighbor,
        });
    }
    if unsafe { GetForegroundWindow() } != source {
        return Err("desktop_source");
    }
    Ok(json!({"ok":true,"salt":salt,"windows":windows}))
}
