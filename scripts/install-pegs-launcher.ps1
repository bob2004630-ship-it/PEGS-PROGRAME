<#
  Creates the desktop entry points for PEGS (V0.3.2).

  Run once:  powershell -ExecutionPolicy Bypass -File scripts\install-pegs-launcher.ps1
  It only writes two .lnk files on the current user's desktop; the project itself
  is not modified and no data is touched.
#>
[CmdletBinding()]
param(
  [string]$DesktopPath = ''
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (-not $DesktopPath) { $DesktopPath = [Environment]::GetFolderPath('Desktop') }

$launchScript = Join-Path $Root 'scripts\pegs-launch.ps1'
$stopScript = Join-Path $Root 'scripts\pegs-stop.ps1'
$icon = Join-Path $Root 'assets\pegs.ico'
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

foreach ($required in @($launchScript, $stopScript, $powershell)) {
  if (-not (Test-Path $required)) { throw "Missing required file: $required" }
}
if (-not (Test-Path $icon)) { $icon = $powershell }

$shell = New-Object -ComObject WScript.Shell

function New-PegsShortcut([string]$Name, [string]$Script, [string]$Arguments, [string]$Description) {
  $path = Join-Path $DesktopPath "$Name.lnk"
  $shortcut = $shell.CreateShortcut($path)
  $shortcut.TargetPath = $powershell
  $shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Script`" $Arguments".Trim()
  $shortcut.WorkingDirectory = $Root
  $shortcut.Description = $Description
  $shortcut.IconLocation = "$icon,0"
  $shortcut.WindowStyle = 7
  $shortcut.Save()
  return $path
}

$startShortcut = New-PegsShortcut -Name 'PEGS' -Script $launchScript -Arguments '' -Description 'Open PEGS (personal growth system)'
$stopShortcut = New-PegsShortcut -Name 'PEGS Stop' -Script $stopScript -Arguments '-ShowResult' -Description 'Stop the local PEGS server'

Write-Output "start=$startShortcut"
Write-Output "stop=$stopShortcut"
