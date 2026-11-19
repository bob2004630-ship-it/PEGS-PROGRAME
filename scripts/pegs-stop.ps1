<#
  Stop one PEGS mode without touching the other.

  The PID file and the command line are both checked; a process that merely
  happens to use the same port is never killed.
#>
[CmdletBinding()]
param(
  [ValidateSet('stable', 'dev')]
  [string]$Mode = 'stable',
  [switch]$ShowResult,
  [switch]$NoPrompt
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'pegs-common.ps1')

$config = Get-PegsConfig -Mode $Mode
$stopped = 0

try {
  if (Test-Path $config.PidFile) {
    $raw = Get-Content $config.PidFile -ErrorAction SilentlyContinue | Select-Object -First 1
    $serverPid = 0
    if ([int]::TryParse($raw, [ref]$serverPid) -and (Get-PegsModeStatus -Config $config -ProcessId $serverPid)) {
      Stop-Process -Id $serverPid -Force -ErrorAction SilentlyContinue
      $stopped += 1
    }
    Remove-Item $config.PidFile -Force -ErrorAction SilentlyContinue
    Remove-Item $config.RuntimeFile -Force -ErrorAction SilentlyContinue
  }

  if ($stopped -eq 0) {
    # Vite may run behind a wrapper process, so trusting only the PID file is
    # not enough. Match the worktree command line and the mode's port.
    $candidates = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
      Where-Object { Get-PegsModeStatus -Config $config -ProcessId $_.ProcessId }
    foreach ($candidate in $candidates) {
      Stop-Process -Id $candidate.ProcessId -Force -ErrorAction SilentlyContinue
      $stopped += 1
    }
  }

  $deadline = (Get-Date).AddSeconds(8)
  while ((Get-Date) -lt $deadline) {
    if (-not (Test-PegsApi -Config $config)) { break }
    Start-Sleep -Milliseconds 300
  }
  $stillOnline = Test-PegsApi -Config $config

  if ($ShowResult) {
    if ($NoPrompt) {
      if ($stillOnline) { Write-Output "PEGS $Mode is still answering on port $($config.Port)." }
      elseif ($stopped -gt 0) { Write-Output "PEGS $Mode has been stopped." }
      else { Write-Output "PEGS $Mode was not running." }
    } elseif ($stillOnline) {
      Show-PegsMessage "PEGS $Mode is still answering on port $($config.Port).`nClose the process that owns it, then try again."
    } elseif ($stopped -gt 0) {
      Show-PegsMessage "PEGS $Mode has been stopped."
    } else {
      Show-PegsMessage "PEGS $Mode was not running."
    }
  }
  exit 0
} catch {
  if ($NoPrompt) { Write-Error $_.Exception.Message }
  elseif ($ShowResult) { Show-PegsMessage -Kind Error "PEGS $Mode could not be stopped: $($_.Exception.Message)" }
  exit 1
}
