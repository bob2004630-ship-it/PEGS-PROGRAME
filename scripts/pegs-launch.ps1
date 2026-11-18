<#
  PEGS launcher (V0.3.2)

  Double-click entry point: starts the local PEGS server if it is not already
  running, waits until the API really answers, then opens the default browser.

  Design notes
  - Same origin as the manual dev server (http://localhost:5173) so the existing
    localStorage data (growth records, skill tree, analyses) stays visible.
  - No API key is stored here. If PEGS_AI_* is unset but the user-level
    DEEPSEEK_API_KEY exists, it is handed to the child process as a default.
  - Safe to run twice: an already healthy server is reused, never duplicated.
#>
[CmdletBinding()]
param(
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$Port = 5173
$Url = "http://localhost:$Port/"
$Health = "http://127.0.0.1:$Port/api/growth/ai-status"

$StateDir = Join-Path $env:LOCALAPPDATA 'PEGS'
if (-not (Test-Path $StateDir)) { New-Item -ItemType Directory -Path $StateDir -Force | Out-Null }
$PidFile = Join-Path $StateDir 'server.pid'
$LogFile = Join-Path $StateDir 'server.log'
$ErrFile = Join-Path $StateDir 'server.err.log'

function Show-PegsError([string]$Message) {
  Add-Type -AssemblyName System.Windows.Forms | Out-Null
  [System.Windows.Forms.MessageBox]::Show($Message, 'PEGS', 'OK', 'Error') | Out-Null
}

function Test-PegsApi {
  try {
    $response = Invoke-WebRequest -UseBasicParsing -Uri $Health -TimeoutSec 2
    if ($response.StatusCode -ne 200) { return $false }
    $payload = $response.Content | ConvertFrom-Json
    # The PEGS status endpoint always returns a `configured` flag.
    return ($null -ne $payload.PSObject.Properties['configured'])
  } catch {
    return $false
  }
}

function Test-PortOpen([int]$TargetPort) {
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $async = $client.BeginConnect('127.0.0.1', $TargetPort, $null, $null)
    if (-not $async.AsyncWaitHandle.WaitOne(400)) { return $false }
    $client.EndConnect($async)
    return $true
  } catch {
    return $false
  } finally {
    $client.Close()
  }
}

try {
  # 1. Already running: reuse it, just open the page.
  if (Test-PegsApi) {
    if (-not $NoBrowser) { Start-Process $Url }
    exit 0
  }

  # 2. Port taken by something that is not PEGS.
  if (Test-PortOpen $Port) {
    Show-PegsError "Port $Port is already used by another program.`n`nClose that program, then double-click PEGS again."
    exit 1
  }

  # 3. Toolchain checks.
  $vite = Join-Path $Root 'node_modules\vite\bin\vite.js'
  if (-not (Test-Path $vite)) {
    Show-PegsError "PEGS dependencies are missing.`n`nRun this once in $Root :`n    npm install"
    exit 1
  }
  $node = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $node) {
    Show-PegsError 'Node.js was not found in PATH. Install Node.js 20 or newer, then try again.'
    exit 1
  }

  # 4. AI defaults inherited from the existing user credential. Nothing is written to disk.
  if (-not $env:PEGS_AI_API_KEY -and $env:DEEPSEEK_API_KEY) {
    if (-not $env:PEGS_AI_PROVIDER) { $env:PEGS_AI_PROVIDER = 'openai-compatible' }
    if (-not $env:PEGS_AI_BASE_URL) { $env:PEGS_AI_BASE_URL = 'https://api.deepseek.com/v1' }
    if (-not $env:PEGS_AI_MODEL) { $env:PEGS_AI_MODEL = 'deepseek-chat' }
    $env:PEGS_AI_API_KEY = $env:DEEPSEEK_API_KEY
  }

  # 5. Start the same dev server the project already uses, hidden and IPv4-local only.
  $arguments = @($vite, '--host', '127.0.0.1', '--port', "$Port", '--strictPort')
  $process = Start-Process -FilePath $node.Source -ArgumentList $arguments -WorkingDirectory $Root -WindowStyle Hidden -RedirectStandardOutput $LogFile -RedirectStandardError $ErrFile -PassThru
  Set-Content -Path $PidFile -Value $process.Id -Encoding ASCII

  # 6. Wait for the API to answer, not merely for the port to open.
  $deadline = (Get-Date).AddSeconds(45)
  $online = $false
  while ((Get-Date) -lt $deadline) {
    if (Test-PegsApi) { $online = $true; break }
    if ($process.HasExited) { break }
    Start-Sleep -Milliseconds 400
  }

  if (-not $online) {
    if (-not $process.HasExited) { Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue }
    Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
    $detail = ''
    if (Test-Path $ErrFile) { $detail = (Get-Content $ErrFile -Tail 6 -ErrorAction SilentlyContinue) -join "`n" }
    if (-not $detail -and (Test-Path $LogFile)) { $detail = (Get-Content $LogFile -Tail 6 -ErrorAction SilentlyContinue) -join "`n" }
    Show-PegsError "PEGS did not start within 45 seconds.`n`nLog: $LogFile`n$detail"
    exit 1
  }

  if (-not $NoBrowser) { Start-Process $Url }
  exit 0
} catch {
  Show-PegsError "PEGS could not start: $($_.Exception.Message)"
  exit 1
}
