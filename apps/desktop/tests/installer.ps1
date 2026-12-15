# Disposable Windows runner. Offline installation must never touch user tasks or registration.
param([Parameter(Mandatory=$true)][string]$Package)
$ErrorActionPreference = "Stop"
$Package = (Resolve-Path $Package).Path
$original = $env:LOCALAPPDATA
$folder = Join-Path ([IO.Path]::GetTempPath()) ("mods-" + [guid]::NewGuid().ToString("N"))
$env:LOCALAPPDATA = $folder
$install = Join-Path $Package "install.ps1"
try {
    $base = Join-Path $folder "Desktop Mods\Programs"
    $check = & $install -Offline -Check | ConvertFrom-Json
    if (!$check.verified -or (Test-Path $base)) { throw "Check modified the test profile" }
    $result = & $install -Offline | ConvertFrom-Json
    if (!$result.selected -or $result.previous) { throw "First selection failed" }
    $commands = Join-Path $base "commands"
    $catalog = & "$commands\mods.exe" list --json | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $catalog.Count -lt 10) { throw "No installed catalog" }
    & "$commands\desktop-mods.exe" --desktop-version
    if ($LASTEXITCODE -ne 0) { throw "No installed host" }
    $check = & $install -Offline -Check | ConvertFrom-Json
    if (!$check.selected) { throw "Installed release was not selected" }
    # Exercise the versioned GUI executable from Git Bash with a cold, isolated Qt session.
    if ($env:GITHUB_ACTIONS -eq 'true') {
        $app = Join-Path $base $check.version
        $bash = Join-Path $env:ProgramFiles 'Git\bin\bash.exe'
        $launch = [Diagnostics.ProcessStartInfo]::new($bash)
        $launch.WorkingDirectory = $app
        $launch.UseShellExecute = $false
        foreach ($arg in @('--noprofile','--norc','-c','./mods-gui.exe')) { $launch.ArgumentList.Add($arg) }
        $process = [Diagnostics.Process]::Start($launch)
        try {
            if (!$process.WaitForExit(30000)) { throw 'Git Bash GUI activation timed out' }
            if ($process.ExitCode -ne 0) { throw 'GUI launcher returned failure' }
            if (!(Test-Path "$folder\desktop-mods\.ui-token")) { throw 'No active GUI session' }
            $shown = $false
            for ($attempt = 0; $attempt -lt 40; $attempt++) {
                $catalogProcess = Get-Process python -ErrorAction SilentlyContinue | Where-Object {
                    $_.Path -eq "$app\runtime\python.exe" -and $_.MainWindowHandle -ne 0 -and
                    $_.MainWindowTitle -eq "Dovie's Desktop Mods"
                }
                if ($catalogProcess) { $shown = $true; break }
                Start-Sleep -Milliseconds 125
            }
            if (!$shown) { throw 'No visible native catalog window after Git Bash activation' }
            Write-Output 'Verified a visible native Desktop Mods catalog from Git Bash.'
        } finally {
            if (!$process.HasExited) { $process.Kill($true) }
            Get-Process python -ErrorAction SilentlyContinue | Where-Object {
                $_.Path -eq "$app\runtime\python.exe"
            } | Stop-Process -Force
        }
    }
    $rerun = & $install -Offline | ConvertFrom-Json
    if ($rerun.previous -ne $check.version) { throw "Repeated install changed the version" }
} finally {
    $env:LOCALAPPDATA = $original
    if (Test-Path $folder) { Remove-Item -LiteralPath $folder -Recurse -Force }
}
