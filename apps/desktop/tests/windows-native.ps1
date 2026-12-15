param([Parameter(Mandatory=$true)][string]$Exe, [switch]$ClipboardOnly)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -and !$ClipboardOnly) {
    throw 'Hosted tests must never send keystrokes.'
}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$Exe = (Resolve-Path $Exe).Path
$root = Join-Path $env:TEMP ('desktop-mods-test-' + [Guid]::NewGuid().ToString())
New-Item -ItemType Directory $root | Out-Null
$oldData = $env:LOCALAPPDATA
$env:LOCALAPPDATA = $root
function Invoke-Local([string[]]$Arguments) {
    & $Exe remote local @Arguments | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Desktop Mods local command failed' }
}
try {
    $file = Join-Path $root 'sample.txt'
    $text = "Remote Send " + [Char]0x00E9 + [Environment]::NewLine + "second line"
    [IO.File]::WriteAllText($file,$text,[Text.UTF8Encoding]::new($false))
    Invoke-Local @('copy','text',$file)
    if ([Windows.Forms.Clipboard]::GetText() -cne $text) { throw 'Unicode text mismatch' }
    Invoke-Local @('copy','file',$file)
    if ([Windows.Forms.Clipboard]::GetFileDropList()[0] -ne $file) { throw 'CF_HDROP mismatch' }
    $png = Join-Path $root 'sample.png'
    $image = [Drawing.Bitmap]::new(2,1)
    $image.SetPixel(0,0,[Drawing.Color]::Red)
    $image.Save($png,[Drawing.Imaging.ImageFormat]::Png)
    $image.Dispose()
    Invoke-Local @('copy','image',$png)
    if (-not [Windows.Forms.Clipboard]::ContainsImage()) { throw 'Image format missing' }
    if ($ClipboardOnly) {
        Write-Output 'Windows native Unicode, file list and image clipboard formats passed.'
        return
    }

    $panel = [Windows.Forms.Form]::new()
    $panel.Text = 'Desktop Mods isolated paste test'
    $panel.TopMost = $true
    $editor = [Windows.Forms.TextBox]::new()
    $editor.Multiline = $true
    $editor.Dock = [Windows.Forms.DockStyle]::Fill
    $panel.Controls.Add($editor)
    $timer = [Windows.Forms.Timer]::new()
    $timer.Interval = 500
    $script:sent = $false
    $timer.Add_Tick({
        if (-not $script:sent) {
            $script:sent = $true
            Invoke-Local @('paste','text',$file)
        } else {
            $timer.Stop()
            $panel.Close()
        }
    })
    $panel.Add_Shown({ $null = $editor.Focus(); $timer.Start() })
    $null = $panel.ShowDialog()
    if ($editor.Text -cne $text) { throw 'Text did not reach the isolated editor' }
    $panel.Dispose()
    Write-Output 'Windows native text, image, file list and one paste into a dedicated editor passed.'
} finally {
    $env:LOCALAPPDATA = $oldData
    Remove-Item -Recurse -Force $root
}
