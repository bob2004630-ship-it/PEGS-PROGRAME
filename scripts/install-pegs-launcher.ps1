<#
  Create the two desktop entry points (stable and dev) plus their stop entries.

  Run once:
    powershell -ExecutionPolicy Bypass -File scripts\install-pegs-launcher.ps1

  The old single PEGS shortcut is left untouched; remove it manually if desired.
#>
[CmdletBinding()]
param(
  [string]$DesktopPath = ''
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'pegs-common.ps1')

$layout = Get-PegsLayout
$stableRoot = Join-Path $layout.WorktreeRoot 'stable'
$devRoot = Join-Path $layout.WorktreeRoot 'dev'
$stableLaunch = Join-Path $stableRoot 'scripts\pegs-launch.ps1'
$devLaunch = Join-Path $devRoot 'scripts\pegs-launch.ps1'
$stableStop = Join-Path $stableRoot 'scripts\pegs-stop.ps1'
$devStop = Join-Path $devRoot 'scripts\pegs-stop.ps1'

if (-not $DesktopPath) { $DesktopPath = [Environment]::GetFolderPath('Desktop') }
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$icon = Join-Path $layout.ControlRoot 'assets\pegs.ico'
if (-not (Test-Path $icon)) { $icon = $powershell }

foreach ($required in @($stableLaunch, $devLaunch, $stableStop, $devStop, $powershell)) {
  if (-not (Test-Path $required)) { throw "Missing required file: $required" }
}

$shell = New-Object -ComObject WScript.Shell

function New-PegsShortcut([string]$Name, [string]$Script, [string]$Arguments, [string]$Description) {
  $path = Join-Path $DesktopPath "$Name.lnk"
  $shortcut = $shell.CreateShortcut($path)
  $shortcut.TargetPath = $powershell
  $shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Script`" $Arguments".Trim()
  $shortcut.WorkingDirectory = $layout.ControlRoot
  $shortcut.Description = $Description
  $shortcut.IconLocation = "$icon,0"
  $shortcut.WindowStyle = 7
  $shortcut.Save()
  return $path
}

$paths = @()
$paths += New-PegsShortcut -Name 'PEGS Stable' -Script $stableLaunch -Arguments '-Mode stable' -Description 'PEGS stable (real data, port 4173)'
$paths += New-PegsShortcut -Name 'PEGS Dev' -Script $devLaunch -Arguments '-Mode dev' -Description 'PEGS dev (isolated data, port 5174)'
$paths += New-PegsShortcut -Name 'PEGS Stable Stop' -Script $stableStop -Arguments '-Mode stable -ShowResult' -Description 'Stop the PEGS stable server'
$paths += New-PegsShortcut -Name 'PEGS Dev Stop' -Script $devStop -Arguments '-Mode dev -ShowResult' -Description 'Stop the PEGS dev server'

$paths | ForEach-Object { Write-Output "created=$_" }
