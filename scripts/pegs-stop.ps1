<#
  PEGS stop (V0.3.2)

  Stops only the server this project started: the PID written by pegs-launch.ps1
  is verified to be a node process running this project's vite before it is
  stopped. Browser data is untouched, because all PEGS data lives in localStorage.
#>
[CmdletBinding()]
param(
  [switch]$ShowResult
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$Port = 5173
$Health = "http://127.0.0.1:$Port/api/growth/ai-status"

$StateDir = Join-Path $env:LOCALAPPDATA 'PEGS'
$PidFile = Join-Path $StateDir 'server.pid'

function Show-PegsInfo([string]$Message) {
  Add-Type -AssemblyName System.Windows.Forms | Out-Null
  [System.Windows.Forms.MessageBox]::Show($Message, 'PEGS', 'OK', 'Information') | Out-Null
}

function Test-PegsApi {
  try {
    $response = Invoke-WebRequest -UseBasicParsing -Uri $Health -TimeoutSec 2
    if ($response.StatusCode -ne 200) { return $false }
    $payload = $response.Content | ConvertFrom-Json
    return ($null -ne $payload.PSObject.Properties['configured'])
  } catch {
    return $false
  }
}

$stopped = 0
$blocked = @()

try {
  # 1. Preferred path: the PID file written at launch.
  if (Test-Path $PidFile) {
    $rawPid = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
    $serverPid = 0
    if ([int]::TryParse($rawPid, [ref]$serverPid)) {
      $process = Get-Process -Id $serverPid -ErrorAction SilentlyContinue
      if ($process -and $process.ProcessName -eq 'node') {
        $commandLine = (Get-CimInstance Win32_Process -Filter "ProcessId=$serverPid" -ErrorAction SilentlyContinue).CommandLine
        if ($commandLine -and $commandLine -like "*$Root*vite*") {
          Stop-Process -Id $serverPid -Force -ErrorAction SilentlyContinue
          $stopped += 1
        } else {
          $blocked += $serverPid
        }
      }
    }
    Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
  }

  # 2. Fallback: a vite process that belongs to this project (e.g. started by hand).
  if ($stopped -eq 0) {
    $candidates = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -and $_.CommandLine -like "*$Root*vite*" -and $_.CommandLine -like "*--port*5173*" }
    foreach ($candidate in $candidates) {
      Stop-Process -Id $candidate.ProcessId -Force -ErrorAction SilentlyContinue
      $stopped += 1
    }
  }

  # 3. Confirm the endpoint is actually gone.
  $deadline = (Get-Date).AddSeconds(6)
  while ((Get-Date) -lt $deadline) {
    if (-not (Test-PegsApi)) { break }
    Start-Sleep -Milliseconds 300
  }
  $stillOnline = Test-PegsApi

  if ($ShowResult) {
    if ($stillOnline) {
      Show-PegsInfo "PEGS is still answering on port $Port.`nClose the terminal or process that owns it, then try again."
    } elseif ($stopped -gt 0) {
      Show-PegsInfo 'PEGS has been stopped.'
    } else {
      Show-PegsInfo 'PEGS was not running.'
    }
  }
  exit 0
} catch {
  if ($ShowResult) { Show-PegsInfo "PEGS could not be stopped: $($_.Exception.Message)" }
  exit 1
}
