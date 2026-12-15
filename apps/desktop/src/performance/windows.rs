use super::{Counters, Process};
use std::{
    ffi::OsStr,
    io,
    mem::size_of,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::Command,
    ptr::null_mut,
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, FILETIME, HANDLE, INVALID_HANDLE_VALUE},
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        },
        ProcessStatus::{
            GetPerformanceInfo, GetProcessMemoryInfo, PERFORMANCE_INFORMATION,
            PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
        },
        RemoteDesktop::ProcessIdToSessionId,
        SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX},
        Threading::{
            GetCurrentProcessId, GetProcessIoCounters, GetProcessTimes, GetSystemTimes,
            OpenProcess, IO_COUNTERS, PROCESS_QUERY_LIMITED_INFORMATION,
        },
    },
};

struct Handle(HANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

fn ticks(value: FILETIME) -> u64 {
    (u64::from(value.dwHighDateTime) << 32) | u64::from(value.dwLowDateTime)
}

fn read_process(id: u32) -> Option<Process> {
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, id) };
    if handle.is_null() {
        return None;
    }
    let handle = Handle(handle);
    let [mut created, mut exited, mut kernel, mut user] = [FILETIME::default(); 4];
    if unsafe { GetProcessTimes(handle.0, &mut created, &mut exited, &mut kernel, &mut user) } == 0
    {
        return None;
    }
    let mut memory = PROCESS_MEMORY_COUNTERS_EX::default();
    memory.cb = size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
    let has_memory = unsafe {
        GetProcessMemoryInfo(
            handle.0,
            (&mut memory as *mut PROCESS_MEMORY_COUNTERS_EX).cast::<PROCESS_MEMORY_COUNTERS>(),
            memory.cb,
        )
    } != 0;
    let mut io = IO_COUNTERS::default();
    let has_io = unsafe { GetProcessIoCounters(handle.0, &mut io) } != 0;
    Some(Process {
        started: ticks(created),
        ticks: ticks(kernel).saturating_add(ticks(user)),
        resident: has_memory.then_some(memory.WorkingSetSize as u64),
        private: has_memory.then_some(memory.PrivateUsage as u64),
        io: has_io.then_some((io.ReadTransferCount, io.WriteTransferCount)),
    })
}

fn paging_file_usage() -> Option<f64> {
    use windows_sys::Win32::System::Performance::{
        PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterValue,
        PdhOpenQueryW, PDH_FMT_COUNTERVALUE, PDH_FMT_DOUBLE,
    };
    let name: Vec<u16> = "\\Paging File(_Total)\\% Usage\0".encode_utf16().collect();
    unsafe {
        let mut query = null_mut();
        if PdhOpenQueryW(std::ptr::null(), 0, &mut query) != 0 {
            return None;
        }
        let mut counter = null_mut();
        let mut value = PDH_FMT_COUNTERVALUE::default();
        let success = PdhAddEnglishCounterW(query, name.as_ptr(), 0, &mut counter) == 0
            && PdhCollectQueryData(query) == 0
            && PdhGetFormattedCounterValue(counter, PDH_FMT_DOUBLE, null_mut(), &mut value) == 0
            && value.CStatus <= 1;
        PdhCloseQuery(query);
        success
            .then(|| value.Anonymous.doubleValue)
            .filter(|value| value.is_finite())
    }
}

pub fn read() -> io::Result<Counters> {
    let [mut idle, mut kernel, mut user] = [FILETIME::default(); 3];
    let mut memory = MEMORYSTATUSEX::default();
    memory.dwLength = size_of::<MEMORYSTATUSEX>() as u32;
    let mut info = PERFORMANCE_INFORMATION::default();
    let mut session = 0;
    unsafe {
        if GetSystemTimes(&mut idle, &mut kernel, &mut user) == 0
            || GlobalMemoryStatusEx(&mut memory) == 0
            || ProcessIdToSessionId(GetCurrentProcessId(), &mut session) == 0
        {
            return Err(io::Error::last_os_error());
        }
        if GetPerformanceInfo(&mut info, size_of::<PERFORMANCE_INFORMATION>() as u32) == 0 {
            return Err(io::Error::last_os_error());
        }
    }
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    let snapshot = Handle(snapshot);
    let mut entry = PROCESSENTRY32W::default();
    entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
    let mut found = unsafe { Process32FirstW(snapshot.0, &mut entry) };
    if found == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut chrome = std::collections::HashMap::new();
    while found != 0 {
        let end = entry
            .szExeFile
            .iter()
            .position(|byte| *byte == 0)
            .unwrap_or(entry.szExeFile.len());
        let name = String::from_utf16_lossy(&entry.szExeFile[..end]);
        if name.eq_ignore_ascii_case("chrome.exe") || name.eq_ignore_ascii_case("chromium.exe") {
            let id = entry.th32ProcessID;
            let mut owner = 0;
            if unsafe { ProcessIdToSessionId(id, &mut owner) } != 0 && owner == session {
                if let Some(process) = read_process(id) {
                    chrome.insert(id, process);
                }
            }
        }
        found = unsafe { Process32NextW(snapshot.0, &mut entry) };
    }
    let total = ticks(kernel).saturating_add(ticks(user));
    Ok(Counters {
        cpu: (total, total.saturating_sub(ticks(idle))),
        memory: (memory.ullAvailPhys, memory.ullTotalPhys),
        swap: (0, 0),
        commit: Some((
            (info.CommitTotal * info.PageSize) as u64,
            (info.CommitLimit * info.PageSize) as u64,
        )),
        pagefile: paging_file_usage(),
        pressure: (None, None),
        chrome,
    })
}

pub fn hide_own_console() {
    use windows_sys::Win32::{
        System::Console::{GetConsoleProcessList, GetConsoleWindow},
        UI::WindowsAndMessaging::{ShowWindow, SW_HIDE},
    };
    let mut processes = [0; 2];
    unsafe {
        // A recorder launched by Task Scheduler may receive a console of its own.
        // Leave an existing terminal alone when invoked from it.
        if GetConsoleProcessList(processes.as_mut_ptr(), processes.len() as u32) == 1 {
            let window = GetConsoleWindow();
            if !window.is_null() {
                ShowWindow(window, SW_HIDE);
            }
        }
    }
}

fn powershell(script: &str, binary: Option<&OsStr>) -> io::Result<()> {
    let root =
        std::env::var_os("SystemRoot").ok_or_else(|| io::Error::other("SystemRoot unavailable"))?;
    let mut command =
        Command::new(Path::new(&root).join("System32/WindowsPowerShell/v1.0/powershell.exe"));
    if let Some(binary) = binary {
        command.env("BROWSER_MODS_RECORDER_EXE", binary);
    }
    let result = command
        .creation_flags(0x08000000)
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .output()?;
    if result.status.success() {
        Ok(())
    } else {
        Err(io::Error::other("Windows task registration failed"))
    }
}

const TASK: &str = "Dovie Browser Mods Performance";

pub fn start(binary: &Path) -> io::Result<()> {
    powershell(
        &format!(
            r#"
        $ErrorActionPreference = 'Stop'
        $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
        $action = New-ScheduledTaskAction -Execute $env:BROWSER_MODS_RECORDER_EXE -Argument 'performance-record'
        $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
        $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
        Register-ScheduledTask -TaskName '{TASK}' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
        Start-ScheduledTask -TaskName '{TASK}'
    "#
        ),
        Some(binary.as_os_str()),
    )
}

pub fn stop() -> io::Result<()> {
    powershell(&format!("$ErrorActionPreference = 'Stop'; if (Get-ScheduledTask -TaskName '{TASK}' -ErrorAction SilentlyContinue) {{ Stop-ScheduledTask -TaskName '{TASK}'; Unregister-ScheduledTask -TaskName '{TASK}' -Confirm:$false }}"), None)
}

const APP_ID: windows::core::PCWSTR = windows::core::w!("Dovie.BrowserMods.Performance");

fn shortcut() -> windows::core::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        core::{Interface, PCWSTR, PWSTR},
        Win32::{
            Storage::EnhancedStorage::PKEY_AppUserModel_ID,
            System::{
                Com::{
                    CoCreateInstance, IPersistFile,
                    StructuredStorage::{PROPVARIANT, PROPVARIANT_0_0, PROPVARIANT_0_0_0},
                    CLSCTX_INPROC_SERVER,
                },
                Variant::VT_LPWSTR,
            },
            UI::Shell::{IShellLinkW, PropertiesSystem::IPropertyStore, ShellLink},
        },
    };
    let path = PathBuf::from(std::env::var_os("APPDATA").ok_or_else(io::Error::last_os_error)?)
        .join("Microsoft/Windows/Start Menu/Programs/Browser Mods.lnk");
    if path.is_file() {
        return Ok(());
    }
    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>()
    };
    let exe = wide(&std::env::current_exe()?);
    let link = wide(&path);
    unsafe {
        let shell: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        shell.SetPath(PCWSTR(exe.as_ptr()))?;
        shell.SetArguments(windows::core::w!("performance-open"))?;
        let properties: IPropertyStore = shell.cast()?;
        // SetValue copies this borrowed, static UTF-16 string.
        let mut value = PROPVARIANT::default();
        value.Anonymous.Anonymous = std::mem::ManuallyDrop::new(PROPVARIANT_0_0 {
            vt: VT_LPWSTR,
            Anonymous: PROPVARIANT_0_0_0 {
                pwszVal: PWSTR(APP_ID.0.cast_mut()),
            },
            ..Default::default()
        });
        properties.SetValue(&PKEY_AppUserModel_ID, &value)?;
        properties.Commit()?;
        let file: IPersistFile = shell.cast()?;
        file.Save(PCWSTR(link.as_ptr()), true)?;
    }
    Ok(())
}

pub fn open() -> io::Result<()> {
    let (_, dir) = crate::backend::install_paths()?;
    let manifest: serde_json::Value =
        serde_json::from_slice(&std::fs::read(dir.join(format!("{}.json", crate::HOST)))?)?;
    let origin = manifest["allowed_origins"][0]
        .as_str()
        .filter(|value| crate::configured_caller(value))
        .ok_or_else(|| io::Error::other("Browser Mods extension is unavailable"))?;
    // Launch Chrome directly for an extension address (the default HTTP browser may differ).
    let locations = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"];
    let chrome = locations
        .into_iter()
        .filter_map(std::env::var_os)
        .map(|base| Path::new(&base).join("Google/Chrome/Application/chrome.exe"))
        .find(|path| path.is_file())
        .ok_or_else(|| io::Error::other("Chrome is unavailable"))?;
    Command::new(chrome)
        .arg(format!("{origin}performance.html"))
        .spawn()?;
    Ok(())
}

pub fn alert(body: &str) -> io::Result<()> {
    use windows::{
        core::HSTRING,
        Data::Xml::Dom::XmlDocument,
        Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
        UI::Notifications::{ToastNotification, ToastNotificationManager},
    };
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED)
            .ok()
            .map_err(io::Error::other)?;
    }
    let result = (|| -> windows::core::Result<()> {
        shortcut()?;
        let xml = XmlDocument::new()?;
        let safe = body
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        xml.LoadXml(&HSTRING::from(format!(
            r#"<toast><visual><binding template="ToastGeneric"><text>Browser performance</text><text>{safe}</text></binding></visual></toast>"#
        )))?;
        let app = HSTRING::from("Dovie.BrowserMods.Performance");
        ToastNotificationManager::CreateToastNotifierWithId(&app)?
            .Show(&ToastNotification::CreateToastNotification(&xml)?)
    })();
    unsafe {
        CoUninitialize();
    }
    result.map_err(io::Error::other)
}
