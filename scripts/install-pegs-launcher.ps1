<#
  Install the single desktop entry point for PEGS.

  Desktop: exactly one shortcut named "PEGS", pointing at the stable launcher
  (real data, port 4173). Dev launch/stop entries and the older shortcuts live
  in scripts\launchers instead of the desktop.

  Re-running is safe and idempotent: the PEGS shortcut is overwritten in place
  and any extra PEGS*.lnk left by older installs is moved into
  scripts\launchers\archive rather than recreated on the desktop.

  Run once (or after upgrading):
    powershell -ExecutionPolicy Bypass -File scripts\install-pegs-launcher.ps1
#>
[CmdletBinding()]
param(
  [string]$DesktopPath = ''
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'pegs-common.ps1')

$layout = Get-PegsLayout
$stableLaunch = Join-Path $layout.WorktreeRoot 'stable\scripts\pegs-launch.ps1'
$archiveDir = Join-Path $layout.ControlRoot 'scripts\launchers\archive'

if (-not $DesktopPath) { $DesktopPath = [Environment]::GetFolderPath('Desktop') }
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$icon = Join-Path $layout.ControlRoot 'assets\pegs.ico'
if (-not (Test-Path $icon)) { $icon = $powershell }

foreach ($required in @($stableLaunch, $powershell)) {
  if (-not (Test-Path $required)) { throw "Missing required file: $required" }
}

$shell = New-Object -ComObject WScript.Shell

# 1. Move every other PEGS shortcut off the desktop. They stay usable in the
#    archive; nothing is deleted.
$stale = @(Get-ChildItem -Path $DesktopPath -Filter 'PEGS*.lnk' -File -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -ne 'PEGS.lnk' })
if ($stale.Count -gt 0) {
  if (-not (Test-Path $archiveDir)) { New-Item -ItemType Directory -Path $archiveDir -Force | Out-Null }
  foreach ($item in $stale) {
    $target = Join-Path $archiveDir $item.Name
    if (Test-Path $target) {
      $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
      $target = Join-Path $archiveDir ("{0}-{1}{2}" -f $item.BaseName, $stamp, $item.Extension)
    }
    Move-Item -LiteralPath $item.FullName -Destination $target
    Write-Output "archived=$($item.Name) -> $target"
  }
}

# 2. Create or refresh the one desktop shortcut.
$path = Join-Path $DesktopPath 'PEGS.lnk'
$shortcut = $shell.CreateShortcut($path)
$shortcut.TargetPath = $powershell
$shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$stableLaunch`" -Mode stable"
$shortcut.WorkingDirectory = $layout.ControlRoot
$shortcut.Description = 'PEGS (stable, real data)'
$shortcut.IconLocation = "$icon,0"
$shortcut.WindowStyle = 7
$shortcut.Save()

Write-Output "created=$path"
Write-Output "desktop_entries=$((Get-ChildItem -Path $DesktopPath -Filter 'PEGS*.lnk' -File).Count)"

# 3. Keep working dev/stop entries next to the archive in the control root, so
#    the project tool folder holds everything that is no longer on the desktop.
$toolDir = Join-Path $layout.ControlRoot 'scripts\launchers'
$sourceDir = Join-Path $layout.WorktreeRoot 'stable\scripts\launchers'
if (Test-Path $sourceDir) {
  foreach ($file in Get-ChildItem -Path $sourceDir -Filter '*.cmd' -File) {
    Copy-Item -LiteralPath $file.FullName -Destination (Join-Path $toolDir $file.Name) -Force
  }
  Write-Output "tools=$toolDir"
}
