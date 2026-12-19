<#
.SYNOPSIS
  Stops and removes the Barbell Connector service.
.PARAMETER RemoveFiles
  Also delete the install folder, including config.json (credentials),
  the local event queue and logs. Undelivered events in the queue are lost.
#>
[CmdletBinding()]
param(
  [string]$InstallDir = "$env:ProgramFiles\BarbellConnector",
  [switch]$RemoveFiles
)
$ErrorActionPreference = 'Stop'
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this script in PowerShell opened with "Run as administrator".'
}
$exe = Join-Path $InstallDir 'BarbellConnector.exe'
if (Get-Service -Name BarbellConnector -ErrorAction SilentlyContinue) {
  if (Test-Path $exe) {
    & $exe stop
    & $exe uninstall
  } else {
    Stop-Service BarbellConnector -ErrorAction SilentlyContinue
    & sc.exe delete BarbellConnector | Out-Null
  }
  Write-Host 'Service removed.'
} else {
  Write-Host 'Service was not installed.'
}
if ($RemoveFiles) {
  $node = Join-Path $InstallDir 'node\node.exe'
  $cli = Join-Path $InstallDir 'app\src\cli.js'
  if ((Test-Path $node) -and (Test-Path (Join-Path $InstallDir 'config.json'))) {
    & $node --disable-warning=ExperimentalWarning $cli status --config (Join-Path $InstallDir 'config.json')
  }
  Remove-Item -Recurse -Force $InstallDir
  Write-Host "Deleted $InstallDir (including credentials and any undelivered events)."
} else {
  Write-Host "Files kept in $InstallDir. Re-run with -RemoveFiles to delete them (this deletes config.json with its credentials)."
}
Write-Host 'Also: in Barbell, disconnect the Hikvision connection (or rotate its secret) if this PC is being retired.'
