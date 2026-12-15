#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(windows)]
fn launch() -> std::io::Result<std::process::ExitStatus> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    let file = std::env::current_exe()?.with_file_name("mods.exe");
    // Wait for the activation client, not the background Qt session. GUI
    // processes launched from Explorer may have no valid console handles.
    Command::new(file)
        .args(std::env::args_os().skip(1))
        // The GUI shortcut must never inherit a headless Qt backend from a shell.
        .env("QT_QPA_PLATFORM", "windows")
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
}

#[cfg(windows)]
fn main() -> std::process::ExitCode {
    use std::process::ExitCode;
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
    let reason = match launch() {
        Ok(status) if status.success() => return ExitCode::SUCCESS,
        Ok(status) => format!("Activation failed ({status})."),
        Err(error) => format!("The launcher could not start mods.exe ({error})."),
    };
    let message = format!(
        "{reason}\n\nRun mods.exe from a terminal for details. If the application is missing, repair the installation.\0"
    );
    let text: Vec<u16> = message.encode_utf16().collect();
    let title: Vec<u16> = "Desktop Mods\0".encode_utf16().collect();
    // Both NUL-terminated buffers outlive this synchronous call.
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONERROR,
        );
    }
    ExitCode::FAILURE
}

#[cfg(not(windows))]
fn main() {}
