<#
  Restore one PEGS mode from a manual backup created by pegs-backup.ps1.

  This is deliberately explicit: the server is stopped first, the current data
  is moved aside (never deleted), and the restored state.json is validated
  before the new directory is put in place.
#>
[CmdletBinding()]
param(
  [ValidateSet('stable', 'dev')]
  [string]$Mode = 'stable',
  [Parameter(Mandatory = $true)]
  [string]$BackupPath,
  [switch]$Confirm
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'pegs-common.ps1')

$config = Get-PegsConfig -Mode $Mode
$source = [IO.Path]::GetFullPath($BackupPath)
$sourceData = Join-Path $source 'data'
$sourceState = Join-Path $sourceData 'state.json'

function Get-PowerShellHost {
  $pwsh = Get-Command pwsh.exe -ErrorAction SilentlyContinue
  if ($pwsh) { return $pwsh.Source }
  return (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe')
}

try {
  if (-not (Test-Path $sourceState)) {
    throw "Backup is incomplete: $sourceState was not found."
  }
  try {
    $state = Get-Content $sourceState -Raw -Encoding UTF8 | ConvertFrom-Json
  } catch {
    throw 'Backup state.json is not valid JSON. Restore refused.'
  }

  $backupTaskCount = if ($null -ne $state.tasks -and $null -ne $state.tasks.tasks) { @($state.tasks.tasks).Count } else { 0 }

  if (-not $Confirm) {
    Write-Output "Dry run for PEGS $Mode"
    Write-Output "  backup : $source"
    Write-Output "  target : $($config.DataDir)"
    Write-Output "  records: $(@($state.records).Count)  tasks: $backupTaskCount  revision: $($state.revision)"
    Write-Output ''
    Write-Output 'Re-run with -Confirm to stop the server, keep the current data aside and restore.'
    exit 1
  }

  Write-Output "Stopping PEGS $Mode..."
  $ps = Get-PowerShellHost
  & $ps -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'pegs-stop.ps1') -Mode $Mode | Out-Null

  Write-Output 'Creating a pre-restore safety backup...'
  & $ps -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'pegs-backup.ps1') -Mode $Mode -Label 'pre-restore' -Keep 0
  if ($LASTEXITCODE -ne 0) { throw 'Pre-restore safety backup failed. Nothing was changed.' }

  $stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
  $old = "$($config.DataDir).restore-old-$stamp"

  if (Test-Path $config.DataDir) { Move-Item -Path $config.DataDir -Destination $old }
  Ensure-PegsDirectory -Path $config.DataDir

  try {
    Copy-Item -Path (Join-Path $sourceData '*') -Destination $config.DataDir -Recurse -Force
    $restoredState = Join-Path $config.DataDir 'state.json'
    $check = Get-Content $restoredState -Raw -Encoding UTF8 | ConvertFrom-Json
    $restoredTaskCount = if ($null -ne $check.tasks -and $null -ne $check.tasks.tasks) { @($check.tasks.tasks).Count } else { 0 }
    if (@($check.records).Count -ne @($state.records).Count -or $restoredTaskCount -ne $backupTaskCount) {
      throw 'Restored record/task count does not match the backup.'
    }
  } catch {
    Remove-Item $config.DataDir -Recurse -Force -ErrorAction SilentlyContinue
    if (Test-Path $old) { Move-Item -Path $old -Destination $config.DataDir }
    throw "Restore failed and the previous data was put back: $($_.Exception.Message)"
  }

  Write-Output ''
  Write-Output "restored=$($config.DataDir)"
  Write-Output "previous=$old"
  Write-Output "records=$(@($check.records).Count) tasks=$restoredTaskCount revision=$($check.revision)"
  Write-Output 'The server was not restarted. Launch it with pegs-launch.ps1 when ready.'
} catch {
  Write-Error $_.Exception.Message
  exit 1
}
