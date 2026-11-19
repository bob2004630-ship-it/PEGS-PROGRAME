<#
  PEGS shared runtime configuration (engineering isolation)

  One file decides where a mode lives. Stable and dev differ in every runtime
  dimension: code worktree, port, data directory, process id file, logs and
  browser profile. Nothing here writes to the data directory.
#>

function Get-PegsLayout {
  $repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
  $nested = Join-Path $repo '.pegs-worktrees'
  if (Test-Path $nested) {
    return [pscustomobject]@{
      Repo         = $repo
      ControlRoot  = $repo
      WorktreeRoot = $nested
    }
  }

  $parent = Split-Path $repo -Parent
  if ((Split-Path $repo -Leaf) -in @('stable', 'dev') -and (Split-Path $parent -Leaf) -eq '.pegs-worktrees') {
    return [pscustomobject]@{
      Repo         = $repo
      ControlRoot  = (Split-Path $parent -Parent)
      WorktreeRoot = $parent
    }
  }

  return [pscustomobject]@{
    Repo         = $repo
    ControlRoot  = $parent
    WorktreeRoot = (Join-Path $parent '.pegs-worktrees')
  }
}

function Get-PegsConfig {
  param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('stable', 'dev')]
    [string]$Mode
  )

  $layout = Get-PegsLayout
  $isStable = $Mode -eq 'stable'
  $portRaw = if ($isStable) { $env:PEGS_STABLE_PORT } else { $env:PEGS_DEV_PORT }
  $dataRaw = if ($isStable) { $env:PEGS_STABLE_DATA_DIR } else { $env:PEGS_DEV_DATA_DIR }

  $port = if ($portRaw) { [int]$portRaw } elseif ($isStable) { 4173 } else { 5174 }
  $dataDir = if ($dataRaw) {
    [IO.Path]::GetFullPath($dataRaw)
  } elseif ($isStable) {
    Join-Path $env:USERPROFILE 'PEGS\data'
  } else {
    Join-Path $env:USERPROFILE 'PEGS-dev\data'
  }

  $stateDir = if ($isStable) {
    Join-Path $env:LOCALAPPDATA 'PEGS\stable'
  } else {
    Join-Path $env:LOCALAPPDATA 'PEGS-dev\dev'
  }
  $browserProfile = if ($isStable) {
    Join-Path $env:LOCALAPPDATA 'PEGS\browser-stable'
  } else {
    Join-Path $env:LOCALAPPDATA 'PEGS-dev\browser-dev'
  }

  $worktree = Join-Path $layout.WorktreeRoot $Mode
  [pscustomobject]@{
    Mode           = $Mode
    IsStable       = $isStable
    Worktree       = [IO.Path]::GetFullPath($worktree)
    ControlRoot    = $layout.ControlRoot
    Port           = $port
    Url            = "http://127.0.0.1:$port/"
    HealthUrl      = "http://127.0.0.1:$port/api/growth/ai-status"
    DataDir        = [IO.Path]::GetFullPath($dataDir)
    DataParent     = Split-Path ([IO.Path]::GetFullPath($dataDir)) -Parent
    BackupRoot     = Join-Path (Split-Path ([IO.Path]::GetFullPath($dataDir)) -Parent) 'manual-backups'
    StateDir       = [IO.Path]::GetFullPath($stateDir)
    PidFile        = Join-Path $stateDir 'server.pid'
    RuntimeFile    = Join-Path $stateDir 'runtime.json'
    LogFile        = Join-Path $stateDir 'server.log'
    ErrFile        = Join-Path $stateDir 'server.err.log'
    BuildLog       = Join-Path $stateDir 'build.log'
    BrowserProfile = [IO.Path]::GetFullPath($browserProfile)
  }
}

function Ensure-PegsDirectory {
  param([Parameter(Mandatory = $true)][string]$Path)
  if (-not (Test-Path $Path)) {
    New-Item -ItemType Directory -Path $Path -Force | Out-Null
  }
}

function Test-PegsApi {
  param([Parameter(Mandatory = $true)]$Config)
  try {
    $response = Invoke-WebRequest -UseBasicParsing -Uri $Config.HealthUrl -TimeoutSec 2
    if ($response.StatusCode -ne 200) { return $false }
    $payload = $response.Content | ConvertFrom-Json
    return ($null -ne $payload.PSObject.Properties['configured'])
  } catch {
    return $false
  }
}

function Test-PegsPort {
  param([Parameter(Mandatory = $true)][int]$Port)
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $async = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
    if (-not $async.AsyncWaitHandle.WaitOne(400)) { return $false }
    $client.EndConnect($async)
    return $true
  } catch {
    return $false
  } finally {
    $client.Close()
  }
}

function Show-PegsMessage {
  param(
    [Parameter(Mandatory = $true)][string]$Message,
    [ValidateSet('Information', 'Error')][string]$Kind = 'Information'
  )
  try {
    Add-Type -AssemblyName System.Windows.Forms | Out-Null
    $icon = if ($Kind -eq 'Error') { 'Error' } else { 'Information' }
    [System.Windows.Forms.MessageBox]::Show($Message, 'PEGS', 'OK', $icon) | Out-Null
  } catch {
    if ($Kind -eq 'Error') { Write-Error $Message } else { Write-Output $Message }
  }
}

function Open-PegsBrowser {
  param(
    [Parameter(Mandatory = $true)]$Config,
    [switch]$NoBrowser
  )
  if ($NoBrowser) { return }

  Ensure-PegsDirectory -Path $Config.BrowserProfile
  $programFilesX86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
  $programFiles = [Environment]::GetEnvironmentVariable('ProgramFiles')
  $candidates = @()
  if ($programFilesX86) {
    $candidates += Join-Path $programFilesX86 'Microsoft\Edge\Application\msedge.exe'
    $candidates += Join-Path $programFilesX86 'Google\Chrome\Application\chrome.exe'
  }
  if ($programFiles) {
    $candidates += Join-Path $programFiles 'Microsoft\Edge\Application\msedge.exe'
    $candidates += Join-Path $programFiles 'Google\Chrome\Application\chrome.exe'
  }
  $candidates = $candidates | Where-Object { $_ -and (Test-Path $_) }

  $browser = $candidates | Select-Object -First 1
  if ($browser) {
    Start-Process -FilePath $browser -ArgumentList @(
      "--user-data-dir=$($Config.BrowserProfile)",
      '--no-first-run',
      '--no-default-browser-check',
      $Config.Url
    ) | Out-Null
  } else {
    # Origin (port) isolation still keeps localStorage separate; the profile
    # directory is the stronger guarantee when a Chromium browser is present.
    Start-Process $Config.Url
  }
}

function Set-PegsAiDefaults {
  if (-not $env:PEGS_AI_API_KEY -and $env:DEEPSEEK_API_KEY) {
    if (-not $env:PEGS_AI_PROVIDER) { $env:PEGS_AI_PROVIDER = 'openai-compatible' }
    if (-not $env:PEGS_AI_BASE_URL) { $env:PEGS_AI_BASE_URL = 'https://api.deepseek.com/v1' }
    if (-not $env:PEGS_AI_MODEL) { $env:PEGS_AI_MODEL = 'deepseek-chat' }
    $env:PEGS_AI_API_KEY = $env:DEEPSEEK_API_KEY
  }
}

function Get-PegsNode {
  $node = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $node) { return $null }
  return $node.Source
}

function Get-PegsModeStatus {
  param(
    [Parameter(Mandatory = $true)]$Config,
    [Parameter(Mandatory = $true)][int]$ProcessId
  )
  $process = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
  if (-not $process -or $process.ProcessName -ne 'node') { return $false }
  $info = Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction SilentlyContinue
  if (-not $info -or -not $info.CommandLine) { return $false }
  if ($Config.IsStable) { return ($info.CommandLine -like '*dist-server*server*index.js*') }
  return ($info.CommandLine -like '*vite*' -and $info.CommandLine -like "*--port*$($Config.Port)*")
}
