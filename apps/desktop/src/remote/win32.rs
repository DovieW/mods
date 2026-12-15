use anyhow::{ensure, Result};
use std::{ffi::c_void, os::windows::ffi::OsStrExt, path::PathBuf, ptr};
use windows_sys::Win32::{
    Foundation::{GlobalFree, HWND},
    System::{
        DataExchange::*,
        Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE},
        RemoteDesktop::{
            ProcessIdToSessionId, WTSActive, WTSConnectState, WTSFreeMemory,
            WTSQuerySessionInformationW,
        },
        StationsAndDesktops::*,
        Threading::GetCurrentProcessId,
    },
    UI::{
        Input::KeyboardAndMouse::*,
        WindowsAndMessaging::{CreateWindowExW, DestroyWindow, HWND_MESSAGE},
    },
};

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}
fn bytes16(words: &[u16]) -> Vec<u8> {
    words.iter().flat_map(|word| word.to_le_bytes()).collect()
}
fn registered(name: &str) -> Result<u32> {
    let id = unsafe { RegisterClipboardFormatW(wide(name).as_ptr()) };
    ensure!(id != 0, "clipboard format unavailable");
    Ok(id)
}

struct Owner(HWND);
impl Drop for Owner {
    fn drop(&mut self) {
        unsafe {
            DestroyWindow(self.0);
        }
    }
}
struct Clipboard;
impl Drop for Clipboard {
    fn drop(&mut self) {
        unsafe {
            CloseClipboard();
        }
    }
}
struct Memory(*mut c_void);
impl Drop for Memory {
    fn drop(&mut self) {
        unsafe {
            GlobalFree(self.0);
        }
    }
}

fn publish(formats: Vec<(u32, Vec<u8>)>) -> Result<()> {
    let owner = Owner(unsafe {
        CreateWindowExW(
            0,
            wide("STATIC").as_ptr(),
            ptr::null(),
            0,
            0,
            0,
            0,
            0,
            HWND_MESSAGE,
            ptr::null_mut(),
            ptr::null_mut(),
            ptr::null(),
        )
    });
    ensure!(!owner.0.is_null(), "clipboard window unavailable");
    let mut blocks = Vec::new();
    for (format, bytes) in formats {
        let block = Memory(unsafe { GlobalAlloc(GMEM_MOVEABLE, bytes.len()) });
        ensure!(!block.0.is_null(), "clipboard allocation failed");
        let memory = unsafe { GlobalLock(block.0) };
        ensure!(!memory.is_null(), "clipboard memory unavailable");
        unsafe {
            ptr::copy_nonoverlapping(bytes.as_ptr(), memory.cast(), bytes.len());
            GlobalUnlock(block.0);
        }
        blocks.push((format, block));
    }
    let mut clipboard = None;
    for _ in 0..12 {
        if unsafe { OpenClipboard(owner.0) } != 0 {
            clipboard = Some(Clipboard);
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(15));
    }
    let _clipboard = clipboard.ok_or_else(|| anyhow::anyhow!("clipboard busy"))?;
    ensure!(
        unsafe { EmptyClipboard() } != 0,
        "could not clear clipboard"
    );
    for (format, block) in blocks {
        ensure!(
            !unsafe { SetClipboardData(format, block.0) }.is_null(),
            "could not publish clipboard data"
        );
        std::mem::forget(block);
    }
    Ok(())
}
pub fn text(text: &str) -> Result<()> {
    publish(vec![(13, bytes16(&wide(text)))])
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
    // BITMAPV5HEADER and top-down BGRA pixels.
    let mut dib = vec![0u8; 124];
    for (offset, value) in [
        (0, 124u32),
        (4, image.width()),
        (8, (-(image.height() as i32)) as u32),
        (16, 3),
        (20, image.as_raw().len() as u32),
        (40, 0x00ff0000),
        (44, 0x0000ff00),
        (48, 0x000000ff),
        (52, 0xff000000),
        (56, 0x73524742),
        (108, 4),
    ] {
        dib[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
    }
    dib[12..14].copy_from_slice(&1u16.to_le_bytes());
    dib[14..16].copy_from_slice(&32u16.to_le_bytes());
    for pixel in image.pixels() {
        dib.extend([pixel[2], pixel[1], pixel[0], pixel[3]]);
    }
    publish(vec![(17, dib), (registered("PNG")?, png)])
}
pub fn files(paths: &[PathBuf]) -> Result<()> {
    // DROPFILES followed by a double-NUL-terminated UTF-16 path list.
    let mut block = vec![0u8; 20];
    block[..4].copy_from_slice(&20u32.to_le_bytes());
    block[16..20].copy_from_slice(&1u32.to_le_bytes());
    for path in paths {
        ensure!(path.is_absolute(), "expected an absolute file path");
        let words = path
            .as_os_str()
            .encode_wide()
            .chain([0])
            .collect::<Vec<_>>();
        block.extend(bytes16(&words));
    }
    block.extend([0, 0]);
    publish(vec![
        (15, block),
        (
            registered("Preferred DropEffect")?,
            1u32.to_le_bytes().to_vec(),
        ),
    ])
}
pub fn paste(shift: bool) -> Result<()> {
    let chord: &[(u16, bool)] = if shift {
        &[
            (VK_CONTROL, false),
            (VK_SHIFT, false),
            (VK_V, false),
            (VK_V, true),
            (VK_SHIFT, true),
            (VK_CONTROL, true),
        ]
    } else {
        &[
            (VK_CONTROL, false),
            (VK_V, false),
            (VK_V, true),
            (VK_CONTROL, true),
        ]
    };
    send_keys(chord)
}

pub fn select_all() -> Result<()> {
    send_keys(&[
        (VK_CONTROL, false),
        (0x41, false),
        (0x41, true),
        (VK_CONTROL, true),
    ])
}

pub fn enter() -> Result<()> {
    send_keys(&[(VK_RETURN, false), (VK_RETURN, true)])
}

fn send_keys(chord: &[(u16, bool)]) -> Result<()> {
    let inputs = chord
        .iter()
        .map(|&(key, released)| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: key,
                    wScan: 0,
                    dwFlags: if released { KEYEVENTF_KEYUP } else { 0 },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        })
        .collect::<Vec<_>>();
    let sent = unsafe {
        SendInput(
            inputs.len() as u32,
            inputs.as_ptr(),
            std::mem::size_of::<INPUT>() as i32,
        )
    };
    ensure!(
        sent == inputs.len() as u32,
        "paste input delivery uncertain"
    );
    Ok(())
}
pub fn session() -> Option<String> {
    unsafe {
        let mut id = 0;
        if ProcessIdToSessionId(GetCurrentProcessId(), &mut id) == 0 || id == 0 {
            return None;
        }
        let mut buffer = ptr::null_mut();
        let mut size = 0;
        if WTSQuerySessionInformationW(ptr::null_mut(), id, WTSConnectState, &mut buffer, &mut size)
            == 0
            || buffer.is_null()
        {
            return None;
        }
        let active = size >= 4 && buffer.cast::<i32>().read_unaligned() == WTSActive;
        WTSFreeMemory(buffer.cast());
        if !active {
            return None;
        }
        let desktop = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
        if desktop.is_null() {
            return None;
        }
        let mut label = [0u16; 64];
        let success = GetUserObjectInformationW(
            desktop,
            UOI_NAME,
            label.as_mut_ptr().cast(),
            (label.len() * 2) as u32,
            ptr::null_mut(),
        );
        CloseDesktop(desktop);
        let end = label
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(label.len());
        (success != 0 && String::from_utf16_lossy(&label[..end]).eq_ignore_ascii_case("default"))
            .then(|| id.to_string())
    }
}

static SESSION_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static WATCHING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn session_epoch() -> Option<u64> {
    use std::sync::atomic::Ordering::SeqCst;
    WATCHING.load(SeqCst).then(|| SESSION_EPOCH.load(SeqCst))
}

pub fn watch_sessions() {
    use std::sync::atomic::Ordering::SeqCst;
    use windows_sys::Win32::{
        Foundation::{LPARAM, LRESULT, WPARAM},
        System::{
            LibraryLoader::GetModuleHandleW,
            RemoteDesktop::{
                WTSRegisterSessionNotification, WTSUnRegisterSessionNotification,
                NOTIFY_FOR_THIS_SESSION,
            },
        },
        UI::WindowsAndMessaging::*,
    };
    unsafe extern "system" fn events(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
        if message == WM_WTSSESSION_CHANGE {
            SESSION_EPOCH.fetch_add(1, SeqCst);
        }
        unsafe { DefWindowProcW(window, message, w, l) }
    }
    std::thread::spawn(|| unsafe {
        let label = wide("DovieDesktopModsSessionWatcher");
        let module = GetModuleHandleW(ptr::null());
        let class = WNDCLASSW {
            lpfnWndProc: Some(events),
            hInstance: module,
            lpszClassName: label.as_ptr(),
            ..Default::default()
        };
        if RegisterClassW(&class) == 0 {
            return;
        }
        let window = Owner(CreateWindowExW(
            0,
            label.as_ptr(),
            ptr::null(),
            0,
            0,
            0,
            0,
            0,
            ptr::null_mut(),
            ptr::null_mut(),
            module,
            ptr::null(),
        ));
        if window.0.is_null()
            || WTSRegisterSessionNotification(window.0, NOTIFY_FOR_THIS_SESSION) == 0
        {
            return;
        }
        SESSION_EPOCH.fetch_add(1, SeqCst);
        WATCHING.store(true, SeqCst);
        let mut message = MSG::default();
        while GetMessageW(&mut message, ptr::null_mut(), 0, 0) > 0 {
            DispatchMessageW(&message);
        }
        WATCHING.store(false, SeqCst);
        WTSUnRegisterSessionNotification(window.0);
    });
}

pub fn verify_text(expected: Vec<u8>) -> Result<()> {
    let bytes = bytes16(&wide(std::str::from_utf8(&expected)?));
    unsafe {
        ensure!(OpenClipboard(ptr::null_mut()) != 0);
        let _clipboard = Clipboard;
        let block = GetClipboardData(13);
        ensure!(
            !block.is_null()
                && windows_sys::Win32::System::Memory::GlobalSize(block) >= bytes.len()
        );
        let data = GlobalLock(block);
        ensure!(!data.is_null());
        let same = std::slice::from_raw_parts(data.cast::<u8>(), bytes.len()) == bytes;
        GlobalUnlock(block);
        ensure!(same);
    }
    Ok(())
}
