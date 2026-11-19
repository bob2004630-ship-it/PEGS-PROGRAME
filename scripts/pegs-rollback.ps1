<#
  Roll the stable worktree back to a previous commit.

  Data is not touched here. Use pegs-restore.ps1 for the data directory.
#>
[CmdletBinding()]
param(
  [ValidateSet('stable', 'dev')]
  [string]$Mode = 'stable',
  [string]$Commit = '',
  [switch]$Confirm
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'pegs-common.ps1')

$config = Get-PegsConfig -Mode $Mode
if (-not (Test-Path $config.Worktree)) { throw "Missing worktree: $($config.Worktree)" }

function Get-PowerShellHost {
  $pwsh = Get-Command pwsh.exe -ErrorAction SilentlyContinue
  if ($pwsh) { return $pwsh.Source }
  return (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe')
}

try {
  $dirty = git -C $config.Worktree status --porcelain
  if ($dirty) { throw "The $Mode worktree has uncommitted changes. Commit or discard them before rolling back.`n$dirty" }

  if (-not $Commit) {
    Write-Output "Recent commits in ${Mode}:"
    git -C $config.Worktree log --oneline -10
    Write-Output ''
    Write-Output "Re-run with -Commit <sha> -Confirm to roll back."
    exit 1
  }

  $target = (git -C $config.Worktree rev-parse $Commit).Trim()
  $current = (git -C $config.Worktree rev-parse HEAD).Trim()
  if (-not $Confirm) {
    Write-Output "Rollback plan for PEGS $Mode"
    Write-Output "  from: $current"
    Write-Output "  to  : $target"
    Write-Output 'Re-run with -Confirm to back up data, reset the worktree and rebuild.'
    exit 1
  }

  $ps = Get-PowerShellHost
  & $ps -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'pegs-backup.ps1') -Mode $Mode -Label 'pre-rollback' -Keep 30
  if ($LASTEXITCODE -ne 0) { throw 'Backup failed. Nothing was changed.' }

  git -C $config.Worktree reset --hard $target | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'git reset failed.' }

  $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if (-not $npm) { throw 'npm.cmd was not found in PATH.' }
  Push-Location $config.Worktree
  try {
    & $npm.Source run build
    if ($LASTEXITCODE -ne 0) { throw 'The rolled-back code did not build. The worktree is still at the target commit; inspect the build log.' }
  } finally {
    Pop-Location
  }

  Write-Output ''
  Write-Output "rolledBack=$($config.Worktree)"
  Write-Output "from=$($current.Substring(0, 7)) to=$($target.Substring(0, 7))"
  Write-Output 'Stop and start the launcher for this mode to use the rebuilt code.'
} catch {
  Write-Error $_.Exception.Message
  exit 1
}
