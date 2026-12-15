use super::follow::Foreground;
use std::{ptr, sync::Mutex};
use windows::Win32::{System::Com::*, UI::Accessibility::*};
use windows_sys::Win32::{
    Foundation::CloseHandle,
    System::{RemoteDesktop::*, SystemInformation::GetTickCount64, Threading::*},
    UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
};

static INPUT: Mutex<(Option<u32>, Option<u32>)> = Mutex::new((None, None));
fn last() -> Option<u32> {
    let mut info = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as _,
        dwTime: 0,
    };
    (unsafe { GetLastInputInfo(&mut info) } != 0).then_some(info.dwTime)
}
pub fn injected() {
    INPUT.lock().unwrap().1 = last();
}
pub fn age() -> Option<u64> {
    let mut input = INPUT.lock().ok()?;
    let stamp = last()?;
    if Some(stamp) != input.1 {
        input.0 = Some(stamp);
        input.1 = None;
    }
    Some((unsafe { GetTickCount64() } as u32).wrapping_sub(input.0?) as u64)
}

fn session_info(class: WTS_INFO_CLASS) -> Option<Vec<u16>> {
    unsafe {
        let mut session = 0;
        let mut data = ptr::null_mut();
        let mut len = 0;
        if ProcessIdToSessionId(GetCurrentProcessId(), &mut session) == 0
            || WTSQuerySessionInformationW(ptr::null_mut(), session, class, &mut data, &mut len)
                == 0
            || data.is_null()
        {
            return None;
        }
        let value = std::slice::from_raw_parts(data, len as usize / 2).to_vec();
        WTSFreeMemory(data.cast());
        Some(value)
    }
}

fn edit(pid: u32) -> Option<usize> {
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok().ok()?;
        struct Apartment;
        impl Drop for Apartment {
            fn drop(&mut self) {
                unsafe { CoUninitialize() }
            }
        }
        let _apartment = Apartment;
        let automation: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
        let e = automation.GetFocusedElement().ok()?;
        if e.CurrentProcessId().ok()? as u32 != pid
            || !e.CurrentHasKeyboardFocus().ok()?.as_bool()
            || !e.CurrentIsEnabled().ok()?.as_bool()
            || e.CurrentIsPassword().ok()?.as_bool()
            || e.CurrentControlType().ok()? != UIA_EditControlTypeId
        {
            return None;
        }
        let pattern: IUIAutomationValuePattern = e.GetCurrentPatternAs(UIA_ValuePatternId).ok()?;
        if pattern.CurrentIsReadOnly().ok()?.as_bool() {
            return None;
        }
        let hwnd = e.CurrentNativeWindowHandle().ok()?.0;
        (!hwnd.is_null()).then_some(hwnd as usize)
    }
}

pub(super) fn foreground(binding: &str) -> Option<Foreground> {
    let rdp = match session_info(WTSClientProtocolType)?.first()? {
        0 => false,
        2 => {
            let client = String::from_utf16(&session_info(WTSClientName)?).ok()?;
            if binding.is_empty() || !client.trim_end_matches('\0').eq_ignore_ascii_case(binding) {
                return None;
            }
            true
        }
        _ => return None,
    };
    unsafe {
        let window = GetForegroundWindow();
        let mut pid = 0;
        if window.is_null() || GetWindowThreadProcessId(window, &mut pid) == 0 {
            return None;
        }
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let mut path = [0u16; 1024];
        let mut len = path.len() as u32;
        let ok = QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut len);
        CloseHandle(process);
        if ok == 0 {
            return None;
        }
        let app = String::from_utf16(&path[..len as usize])
            .ok()?
            .rsplit('\\')
            .next()?
            .to_lowercase();
        let browser = matches!(
            app.as_str(),
            "chrome.exe" | "msedge.exe" | "chromium.exe" | "brave.exe"
        );
        let control = if browser { 0 } else { edit(pid)? };
        if window != GetForegroundWindow() {
            return None;
        }
        Some(Foreground {
            app,
            identity: format!("{pid}:{window:p}:{control}"),
            browser,
            remmina: false,
            rdp,
        })
    }
}
