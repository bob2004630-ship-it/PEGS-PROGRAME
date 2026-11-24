<#
  Create a verified manual backup of one PEGS mode's data directory.

  The server already keeps rolling backups inside the data directory. This
  script is the human-controlled layer: it writes a timestamped copy outside
  that directory, with a manifest and a SHA-256 of state.json.
#>
[CmdletBinding()]
param(
  [ValidateSet('stable', 'dev')]
  [string]$Mode = 'stable',
  [string]$Label = 'manual',
  [int]$Keep = 30
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'pegs-common.ps1')

$config = Get-PegsConfig -Mode $Mode

function Get-StateSummary([string]$StatePath) {
  if (-not (Test-Path $StatePath)) { return $null }
  try {
    $state = Get-Content $StatePath -Raw -Encoding UTF8 | ConvertFrom-Json
    $taskCount = if ($null -ne $state.tasks -and $null -ne $state.tasks.tasks) { @($state.tasks.tasks).Count } else { 0 }
    $taskEventCount = if ($null -ne $state.tasks -and $null -ne $state.tasks.events) { @($state.tasks.events).Count } else { 0 }
    return [pscustomobject]@{
      revision   = $state.revision
      records    = @($state.records).Count
      knowledge  = @($state.knowledge.entities).Count
      skills     = @($state.skills.nodes).Count
      tasks      = $taskCount
      taskEvents = $taskEventCount
      updatedAt  = $state.updatedAt
    }
  } catch {
    return $null
  }
}

try {
  if (-not (Test-Path $config.DataDir)) {
    throw "Data directory does not exist: $($config.DataDir)"
  }
  $statePath = Join-Path $config.DataDir 'state.json'
  if (-not (Test-Path $statePath)) {
    throw "state.json is missing in $($config.DataDir)"
  }
  $parsed = Get-StateSummary $statePath
  if ($null -eq $parsed) {
    throw "state.json is not valid JSON. Backup refused so the damaged file is not mistaken for a good copy."
  }

  Ensure-PegsDirectory -Path $config.BackupRoot
  $stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
  $safeLabel = ($Label -replace '[^a-zA-Z0-9_-]', '-')
  $final = Join-Path $config.BackupRoot "$stamp-$safeLabel"
  $staging = Join-Path $config.BackupRoot ".tmp-$stamp"
  if (Test-Path $staging) { Remove-Item $staging -Recurse -Force }
  $stagingData = Join-Path $staging 'data'
  Ensure-PegsDirectory -Path $stagingData

  Copy-Item -Path (Join-Path $config.DataDir '*') -Destination $stagingData -Recurse -Force
  $copiedState = Join-Path $stagingData 'state.json'
  $copied = Get-StateSummary $copiedState
  if ($null -eq $copied -or $copied.records -ne $parsed.records -or $copied.tasks -ne $parsed.tasks) {
    Remove-Item $staging -Recurse -Force -ErrorAction SilentlyContinue
    throw 'Backup verification failed: the copied state.json does not match the source.'
  }

  $commit = ''
  try { $commit = (git -C $config.Worktree rev-parse --short HEAD 2>$null).Trim() } catch { }
  $files = Get-ChildItem $stagingData -Recurse -File
  $manifest = [pscustomobject]@{
    app         = 'PEGS'
    mode        = $Mode
    label       = $Label
    createdAt   = (Get-Date).ToString('o')
    dataDir     = $config.DataDir
    worktree    = $config.Worktree
    commit      = $commit
    sourceState = $parsed
    fileCount   = @($files).Count
    totalBytes  = ($files | Measure-Object -Property Length -Sum).Sum
    stateSha256 = (Get-FileHash $copiedState -Algorithm SHA256).Hash
  }
  $manifest | ConvertTo-Json -Depth 6 | Set-Content -Path (Join-Path $staging 'manifest.json') -Encoding UTF8
  Move-Item -Path $staging -Destination $final

  if ($Keep -gt 0) {
    # Retention policy:
    # - Manual, yearly, and pre-restore backups are never auto-deleted.
    # - Keep newest $Keep automated backups, 1 monthly checkpoint per month (last 24 months),
    #   and 1 annual recovery point per calendar year indefinitely.
    $allStamped = Get-ChildItem $config.BackupRoot -Directory |
      Where-Object { $_.Name -match '^(\d{4})(\d{2})(\d{2})-(\d{6})-(.+)$' } |
      Sort-Object Name -Descending

    $keepSet = New-Object 'System.Collections.Generic.HashSet[string]'
    $seenMonths = New-Object 'System.Collections.Generic.HashSet[string]'
    $seenYears = New-Object 'System.Collections.Generic.HashSet[string]'
    $autoIndex = 0
    $monthCutoff = (Get-Date).AddMonths(-24).ToString('yyyyMM')

    foreach ($item in $allStamped) {
      if ($item.Name -match '^(\d{4})(\d{2})(\d{2})-(\d{6})-(.+)$') {
        $year = $Matches[1]
        $month = "$($Matches[1])$($Matches[2])"
        $tag = $Matches[5]
        $isProtected = ($tag -eq 'manual' -or $tag -eq 'yearly' -or $tag -eq 'pre-restore')

        if ($isProtected) {
          [void]$keepSet.Add($item.Name)
        }
        if ($seenYears.Add($year)) {
          [void]$keepSet.Add($item.Name)
        }
        if ($month -ge $monthCutoff -and $seenMonths.Add($month)) {
          [void]$keepSet.Add($item.Name)
        }
        if (-not $isProtected) {
          if ($autoIndex -lt $Keep) {
            [void]$keepSet.Add($item.Name)
          }
          $autoIndex += 1
        }
      }
    }

    foreach ($item in $allStamped) {
      if (-not $keepSet.Contains($item.Name)) {
        Remove-Item $item.FullName -Recurse -Force -ErrorAction SilentlyContinue
      }
    }
  }

  Write-Output "backup=$final"
  Write-Output "records=$($parsed.records) knowledge=$($parsed.knowledge) skills=$($parsed.skills) tasks=$($parsed.tasks) revision=$($parsed.revision)"
} catch {
  Write-Error $_.Exception.Message
  exit 1
}
