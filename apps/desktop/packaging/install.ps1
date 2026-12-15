# Per-user installation. Start the tray on first install and preserve existing startup choices.
[CmdletBinding()]
param([switch]$Start, [switch]$MigrateBrowser, [switch]$EnablePalette,
      [switch]$Check, [switch]$Rollback, [switch]$Offline)
$ErrorActionPreference = 'Stop'
$base = Join-Path $env:LOCALAPPDATA 'Desktop Mods\Programs'
$current = Join-Path $base 'current.txt'
$previous = Join-Path $base 'previous.txt'
$commands = Join-Path $base 'commands'
$source = $PSScriptRoot
function Read-Selection([string]$File) {
    if (Test-Path -LiteralPath $File) {
        $value = [IO.File]::ReadAllText($File).Trim()
        if ($value -notmatch '^\d+\.\d+\.\d+(-rc\.\d+)?$') { throw 'Invalid version selection' }
        return $value
    }
}
function Write-Selection([string]$File, [string]$Value) {
    $stage = "$File-" + [guid]::NewGuid()
    [IO.File]::WriteAllText($stage, $Value, [Text.Encoding]::ASCII)
    if (Test-Path $File) { [IO.File]::Replace($stage, $File, "$stage.bak"); Remove-Item "$stage.bak" }
    else { [IO.File]::Move($stage, $File) }
}
function Test-Package([string]$Folder) {
    $info = & "$Folder\runtime\python.exe" -I -B -X utf8 "$Folder\activate.py" --verify
    if ($LASTEXITCODE -ne 0) { throw 'Invalid Desktop Mods package' }
    return ($info | ConvertFrom-Json)
}
$old = Read-Selection $current
if ($Rollback) {
    $prior = Read-Selection $previous
    if (!$prior) { throw 'No previous Desktop Mods selection' }
    $source = Join-Path $base $prior
}
$release = Test-Package $source
$version = $release.version
$destination = Join-Path $base $version
if ($Check) {
    [pscustomobject]@{ verified=$true; version=$version; selected=($old -eq $version) } | ConvertTo-Json -Compress
    return
}
New-Item -ItemType Directory -Force $base | Out-Null
$lock = [IO.File]::Open((Join-Path $base 'installation.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
    if ((Read-Selection $current) -ne $old) { throw 'Selection changed during verification' }
    if (!(Test-Path -LiteralPath $destination)) {
        $stage = Join-Path $base ('.install-' + [Guid]::NewGuid())
        try {
            Copy-Item -Recurse -Force -LiteralPath $source -Destination $stage
            $null = Test-Package $stage
            Move-Item -LiteralPath $stage -Destination $destination
        } finally {
            if (Test-Path -LiteralPath $stage) { Remove-Item -Recurse -Force -LiteralPath $stage }
        }
    } else {
        $null = Test-Package $destination
        if ((Get-FileHash "$source\manifest.json").Hash -ne (Get-FileHash "$destination\manifest.json").Hash) {
            throw 'Installed version differs. Preserve both releases and investigate.'
        }
    }
    New-Item -ItemType Directory -Force $commands | Out-Null
    foreach ($command in 'mods','desktop-mods','skpaste','ai-customization','luna-ocr','dot-ai-customization') {
        # Stable command shims may be in use and need no rewrite during an upgrade.
        if (!(Test-Path "$commands\$command.exe")) {
            Copy-Item -LiteralPath "$destination\mods.exe" -Destination "$commands\$command.exe"
        }
    }
    $pending = @()
    $changedTasks = @()
    if (!$Offline) {
        $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
        $tasks = @(
            @{Name='Dovie Desktop Mods Receiver'; Exe='desktop-mods.exe'; Args='remote run'; Enable=$Start},
            @{Name='Dovie Desktop Mods Palette'; Exe='mods.exe'; Args='--background'; Enable=($EnablePalette -or !$old)}
        )
        foreach ($task in $tasks) {
            $existing = Get-ScheduledTask -TaskName $task.Name -ErrorAction SilentlyContinue
            if (!$existing -and !$task.Enable) { continue }
            if ($existing) {
                $runningPath = $existing.Actions[0].Execute
                if ($existing.Actions.Count -ne 1 -or !$runningPath.StartsWith("$base\", 'OrdinalIgnoreCase') -or
                    [IO.Path]::GetFileName($runningPath) -ne $task.Exe -or $existing.Actions[0].Arguments -ne $task.Args) {
                    throw 'Unmanaged task. Review it in Task Scheduler before installing.'
                }
                if ($existing.State -eq 'Running' -and $runningPath -eq "$destination\$($task.Exe)") { continue }
            }
            $active = $existing -and $existing.State -eq 'Running'
            if ($active -and $task.Exe -eq 'mods.exe') {
                & $runningPath _can-restart 2>$null
                if ($LASTEXITCODE -ne 0) { $pending += $task.Name; continue }
            }
            $action = New-ScheduledTaskAction -Execute "$destination\$($task.Exe)" -Argument $task.Args
            $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
            $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
            $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
            $xml = if ($existing) { Export-ScheduledTask -TaskName $task.Name }
            $changedTasks += @{Name=$task.Name; Prior=$xml; Running=$active}
            if ($active) { Stop-ScheduledTask -TaskName $task.Name }
            Register-ScheduledTask -TaskName $task.Name -Action $action -Principal $principal -Trigger $trigger -Settings $settings -Force | Out-Null
            if ($task.Enable -or $active) {
                Start-ScheduledTask -TaskName $task.Name
                Start-Sleep -Seconds 2
                if ((Get-ScheduledTask -TaskName $task.Name).State -ne 'Running') { throw 'Could not confirm startup' }
            } elseif ($existing.State -eq 'Disabled') {
                Disable-ScheduledTask -TaskName $task.Name | Out-Null
            }
        }
        $path = [Environment]::GetEnvironmentVariable('Path','User')
        if (($path -split ';') -notcontains $commands) {
            [Environment]::SetEnvironmentVariable('Path', ($path.TrimEnd(';') + ';' + $commands).TrimStart(';'), 'User')
        }
        $shell = New-Object -ComObject WScript.Shell
        foreach ($entry in @(@{Name="Dovie's Desktop Mods"; Args=''}, @{Name='AI Customization'; Args='ai open'})) {
            $shortcut = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Programs')) ($entry.Name + '.lnk')))
            $shortcut.TargetPath = "$destination\mods-gui.exe"
            $shortcut.Arguments = $entry.Args
            $shortcut.WorkingDirectory = $destination
            $shortcut.IconLocation = "$destination\mods.ico,0"
            $shortcut.Save()
        }
        $manifest = Join-Path $env:LOCALAPPDATA 'Browser Mods\Helper\com.doview.browser_mods.json'
        if ($MigrateBrowser -or ($old -and (Test-Path $manifest) -and
            ((Get-Content -Raw -LiteralPath $manifest | ConvertFrom-Json).path -eq "$base\$old\desktop-mods.exe"))) {
            & "$destination\desktop-mods.exe" browser-host migrate | Out-Null
            if ($LASTEXITCODE -ne 0) { throw 'Browser Mods migration failed' }
        }
    }
    if ($old -and $version -ne $old) { Write-Selection $previous $old }
    Write-Selection $current $version
    $pruned = @()
    if ($old -and !$Rollback -and !$pending.Count -and (Test-Path $previous)) {
        try {
            $keep = @(Get-Process | ForEach-Object { if ($_.Path -like "$base\*") { $_.Path } })
            $keep += @(Get-ScheduledTask | ForEach-Object { $_.Actions.Execute } | Where-Object { $_ -like "$base\*" })
            # Only ASCII version components cross the Windows PowerShell pipe.
            $versions = @($keep | ForEach-Object { $_.Substring($base.Length + 1).Split('\')[0] })
            $output = ConvertTo-Json -InputObject $versions -Compress |
                & "$destination\runtime\python.exe" -I -B -X utf8 "$destination\activate.py" --prune-installed
            if ($LASTEXITCODE -eq 0) { $pruned = @($output | ConvertFrom-Json) }
        } catch { Write-Warning 'Old versions retained. Cleanup could not verify the installation.' }
    }
    [pscustomobject]@{pruned=$pruned; version=$version; previous=$old; pending_reopen=$pending; selected=$true} | ConvertTo-Json -Compress
} catch {
    foreach ($task in $changedTasks) {
        Stop-ScheduledTask -TaskName $task.Name -ErrorAction SilentlyContinue
        if ($task.Prior) {
            Register-ScheduledTask -TaskName $task.Name -Xml $task.Prior -Force | Out-Null
            if ($task.Running) { Start-ScheduledTask -TaskName $task.Name }
        } else { Unregister-ScheduledTask -TaskName $task.Name -Confirm:$false -ErrorAction SilentlyContinue }
    }
    throw
} finally {
    $lock.Dispose()
}
