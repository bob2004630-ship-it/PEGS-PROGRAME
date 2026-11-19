<#
  PEGS mode launcher (stable / dev)

  Stable serves the production build from the stable worktree on 4173.
  Dev serves the Vite app from the dev worktree on 5174.
  Each mode has its own data directory, PID file, logs and browser profile.
#>
[CmdletBinding()]
param(
  [ValidateSet('stable', 'dev')]
  [string]$Mode = 'stable',
  [switch]$NoBrowser,
  [switch]$Rebuild,
  [switch]$NoPrompt
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'pegs-common.ps1')

$config = Get-PegsConfig -Mode $Mode
Ensure-PegsDirectory -Path $config.StateDir

function Fail([string]$Message) {
  if ($NoPrompt) { Write-Error $Message } else { Show-PegsMessage -Kind Error -Message $Message }
  exit 1
}

function Invoke-PegsBuild {
  if (-not (Test-Path (Join-Path $config.Worktree 'package.json'))) {
    Fail "Stable worktree is missing:`n$($config.Worktree)"
  }
  $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if (-not $npm) { Fail 'npm.cmd was not found in PATH.' }
  Push-Location $config.Worktree
  try {
    & $npm.Source run build *> $config.BuildLog
    if ($LASTEXITCODE -ne 0) {
      $tail = Get-Content $config.BuildLog -Tail 12 -ErrorAction SilentlyContinue
      Fail "Stable build failed.`n`nLog: $($config.BuildLog)`n$($tail -join "`n")"
    }
  } finally {
    Pop-Location
  }
}

try {
  if (-not (Test-Path $config.Worktree)) {
    Fail "The $Mode worktree does not exist:`n$($config.Worktree)`n`nCreate it with:`n  git worktree add .pegs-worktrees\$Mode $Mode"
  }

  if (Test-PegsApi -Config $config) {
    Open-PegsBrowser -Config $config -NoBrowser:$NoBrowser
    exit 0
  }

  if (Test-PegsPort -Port $config.Port) {
    Fail "Port $($config.Port) is used by another program.`n`nClose it, then start PEGS $Mode again."
  }

  $node = Get-PegsNode
  if (-not $node) { Fail 'Node.js was not found in PATH. Install Node.js 22 or newer.' }
  if (-not (Test-Path (Join-Path $config.Worktree 'node_modules'))) {
    Fail "Dependencies are missing in the $Mode worktree.`n`nRun once:`n  cd $($config.Worktree)`n  npm ci"
  }

  $arguments = @()
  if ($config.IsStable) {
    $distIndex = Join-Path $config.Worktree 'dist\index.html'
    $distServer = Join-Path $config.Worktree 'dist-server\server\index.js'
    if ($Rebuild -or -not (Test-Path $distIndex) -or -not (Test-Path $distServer)) {
      Invoke-PegsBuild
    }
    $arguments = @('dist-server\server\index.js')
  } else {
    $vite = Join-Path $config.Worktree 'node_modules\vite\bin\vite.js'
    if (-not (Test-Path $vite)) {
      Fail "Vite is missing in the dev worktree.`n`nRun once:`n  cd $($config.Worktree)`n  npm ci"
    }
    $arguments = @($vite, '--host', '127.0.0.1', '--port', "$($config.Port)", '--strictPort')
  }

  Set-PegsAiDefaults
  $env:PORT = "$($config.Port)"
  $env:PEGS_DATA_DIR = $config.DataDir
  $env:PEGS_APP_MODE = $Mode
  $env:PEGS_WORKTREE = $config.Worktree
  Ensure-PegsDirectory -Path $config.DataDir

  $process = Start-Process -FilePath $node -ArgumentList $arguments `
    -WorkingDirectory $config.Worktree -WindowStyle Hidden `
    -RedirectStandardOutput $config.LogFile -RedirectStandardError $config.ErrFile -PassThru
  Set-Content -Path $config.PidFile -Value $process.Id -Encoding ASCII

  $commit = ''
  try { $commit = (git -C $config.Worktree rev-parse --short HEAD 2>$null).Trim() } catch { }
  [pscustomobject]@{
    mode      = $Mode
    port      = $config.Port
    url       = $config.Url
    dataDir   = $config.DataDir
    worktree  = $config.Worktree
    pid       = $process.Id
    commit    = $commit
    startedAt = (Get-Date).ToString('o')
  } | ConvertTo-Json | Set-Content -Path $config.RuntimeFile -Encoding UTF8

  $deadline = (Get-Date).AddSeconds(60)
  $online = $false
  while ((Get-Date) -lt $deadline) {
    if (Test-PegsApi -Config $config) { $online = $true; break }
    if ($process.HasExited) { break }
    Start-Sleep -Milliseconds 400
  }

  if (-not $online) {
    if (-not $process.HasExited) { Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue }
    Remove-Item $config.PidFile -Force -ErrorAction SilentlyContinue
    $detail = ''
    if (Test-Path $config.ErrFile) { $detail = (Get-Content $config.ErrFile -Tail 8 -ErrorAction SilentlyContinue) -join "`n" }
    if (-not $detail -and (Test-Path $config.LogFile)) { $detail = (Get-Content $config.LogFile -Tail 8 -ErrorAction SilentlyContinue) -join "`n" }
    Fail "PEGS $Mode did not start within 60 seconds.`n`nLog: $($config.LogFile)`n$detail"
  }

  # Vite can spawn the real listener as a child process. Record the listener so
  # the stop script targets the process that actually owns the port.
  try {
    $listener = Get-NetTCPConnection -State Listen -LocalPort $config.Port -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($listener -and $listener.OwningProcess -gt 0) {
      Set-Content -Path $config.PidFile -Value $listener.OwningProcess -Encoding ASCII
      $runtime = Get-Content $config.RuntimeFile -Raw | ConvertFrom-Json
      $runtime.pid = $listener.OwningProcess
      $runtime | ConvertTo-Json | Set-Content -Path $config.RuntimeFile -Encoding UTF8
    }
  } catch { }

  Open-PegsBrowser -Config $config -NoBrowser:$NoBrowser
  exit 0
} catch {
  Fail "PEGS $Mode could not start: $($_.Exception.Message)"
}
