<#
  Promote dev to stable without losing data.

  The data directory is backed up first. Code only moves with a fast-forward
  merge; tests and the production build must pass, otherwise the stable worktree
  is reset to the previous commit.
#>
[CmdletBinding()]
param(
  [switch]$Confirm,
  [switch]$SkipTests
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'pegs-common.ps1')

$stable = Get-PegsConfig -Mode stable
$dev = Get-PegsConfig -Mode dev

function Get-PowerShellHost {
  $pwsh = Get-Command pwsh.exe -ErrorAction SilentlyContinue
  if ($pwsh) { return $pwsh.Source }
  return (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe')
}

function Invoke-Npm {
  param(
    [Parameter(Mandatory = $true)]
    [string[]]$TaskArgs
  )
  $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if (-not $npm) { throw 'npm.cmd was not found in PATH.' }
  $display = $TaskArgs -join ' '
  Push-Location $stable.Worktree
  try {
    & $npm.Source @TaskArgs
    if ($LASTEXITCODE -ne 0) { throw "npm $display failed." }
  } finally {
    Pop-Location
  }
}

try {
  foreach ($path in @($stable.Worktree, $dev.Worktree)) {
    if (-not (Test-Path $path)) { throw "Missing worktree: $path" }
  }
  $dirty = git -C $stable.Worktree status --porcelain
  if ($dirty) { throw "The stable worktree has uncommitted changes. Commit or discard them before upgrading:`n$dirty" }

  $previous = (git -C $stable.Worktree rev-parse HEAD).Trim()
  $incoming = (git -C $dev.Worktree rev-parse HEAD).Trim()
  $ahead = git -C $stable.Worktree log --oneline "$previous..$incoming"

  if (-not $Confirm) {
    Write-Output "PEGS stable upgrade plan"
    Write-Output "  stable worktree: $($stable.Worktree)"
    Write-Output "  stable HEAD    : $($previous.Substring(0, 7))"
    Write-Output "  dev HEAD       : $($incoming.Substring(0, 7))"
    Write-Output "  incoming       :"
    if ($ahead) { $ahead | ForEach-Object { Write-Output "    $_" } } else { Write-Output '    (nothing new)' }
    Write-Output ''
    Write-Output 'Re-run with -Confirm to: back up stable data, fast-forward stable, install if the lockfile changed, test, build and tag.'
    exit 1
  }

  Write-Output '1/5 Backing up stable data...'
  $ps = Get-PowerShellHost
  & $ps -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'pegs-backup.ps1') -Mode stable -Label 'pre-upgrade' -Keep 30
  if ($LASTEXITCODE -ne 0) { throw 'Backup failed. The upgrade was not started.' }

  Write-Output '2/5 Fast-forwarding stable...'
  git -C $stable.Worktree merge --ff-only dev
  if ($LASTEXITCODE -ne 0) { throw 'Fast-forward merge failed. Stable was not changed.' }

  $lockChanged = git -C $stable.Worktree diff --name-only "$previous..HEAD" -- package-lock.json
  if ($lockChanged) {
    Write-Output '3/5 package-lock.json changed, running npm ci...'
    Invoke-Npm @('ci')
  } else {
    Write-Output '3/5 package-lock.json unchanged.'
  }

  if (-not $SkipTests) {
    Write-Output '4/5 Running tests...'
    Invoke-Npm @('test')
  } else {
    Write-Output '4/5 Tests skipped by request.'
  }

  Write-Output '5/5 Building stable...'
  Invoke-Npm @('run', 'build')

  $tag = 'stable-' + (Get-Date).ToString('yyyyMMdd-HHmm')
  git -C $stable.Worktree tag $tag
  Write-Output ''
  Write-Output "upgraded=$($stable.Worktree)"
  Write-Output "from=$($previous.Substring(0, 7)) to=$($incoming.Substring(0, 7)) tag=$tag"
  Write-Output 'Stop and start the stable launcher to use the new build.'
} catch {
  $message = $_.Exception.Message
  Write-Error $message
  if ($previous -and (Test-Path $stable.Worktree)) {
    $now = (git -C $stable.Worktree rev-parse HEAD 2>$null).Trim()
    if ($now -and $now -ne $previous) {
      Write-Output "Rolling code back to $($previous.Substring(0, 7))..."
      git -C $stable.Worktree reset --hard $previous | Out-Null
    }
  }
  exit 1
}
