<#
.SYNOPSIS
  Installs the Barbell Connector as a Windows service.

.DESCRIPTION
  Run from the unzipped BarbellConnector folder, in PowerShell opened with
  "Run as administrator". Needs nothing else installed: node.exe and the
  service wrapper ship in this folder.

  If config.json does not exist yet, you are asked for:
    - the Barbell address, connection ID and connector secret (from
      Barbell: Access -> Connections -> Connect -> Hikvision)
    - the terminal's IP address, username and password
  Secrets are typed hidden and written only to config.json, which is then
  locked so only SYSTEM and Administrators can read it.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install.ps1
#>
[CmdletBinding()]
param(
  [string]$InstallDir = "$env:ProgramFiles\BarbellConnector",
  [switch]$SkipDeviceTest
)
$ErrorActionPreference = 'Stop'

function Assert-Admin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  if (-not (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run this script in PowerShell opened with "Run as administrator".'
  }
}
function Read-Plain([string]$prompt, [string]$default = '') {
  $v = Read-Host ($(if ($default) { "$prompt [$default]" } else { $prompt }))
  if ([string]::IsNullOrWhiteSpace($v)) { return $default } else { return $v.Trim() }
}
function Read-Secret([string]$prompt) {
  $s = Read-Host $prompt -AsSecureString
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}

Assert-Admin
$src = Split-Path -Parent $MyInvocation.MyCommand.Path
foreach ($f in @('node\node.exe', 'app\src\cli.js', 'BarbellConnector.exe', 'BarbellConnector.xml')) {
  if (-not (Test-Path (Join-Path $src $f))) { throw "Missing $f -- unzip the whole BarbellConnector package first." }
}

# 1. Copy the program (keeps an existing config.json and data).
$svc = Get-Service -Name BarbellConnector -ErrorAction SilentlyContinue
if ($svc -and $svc.Status -ne 'Stopped') { Write-Host 'Stopping the running connector...'; Stop-Service BarbellConnector; Start-Sleep 2 }
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
if ((Resolve-Path $src).Path -ne (Resolve-Path $InstallDir).Path) {
  Copy-Item -Recurse -Force (Join-Path $src 'node'), (Join-Path $src 'app') $InstallDir
  Copy-Item -Force (Join-Path $src 'BarbellConnector.exe'), (Join-Path $src 'BarbellConnector.xml'), (Join-Path $src 'config.example.json'), (Join-Path $src 'uninstall.ps1'), (Join-Path $src 'README.txt') $InstallDir
}
$node = Join-Path $InstallDir 'node\node.exe'
$cli = Join-Path $InstallDir 'app\src\cli.js'
$config = Join-Path $InstallDir 'config.json'

# 2. Configuration.
if (-not (Test-Path $config)) {
  Write-Host "`nBarbell connection (from Barbell: Access -> Connections -> Hikvision)" -ForegroundColor Cyan
  $url = Read-Plain 'Barbell address (https://...)'
  $cid = Read-Plain 'Connection ID'
  $sec = Read-Secret 'Connector secret (64 characters, input hidden)'
  Write-Host "`nHikvision terminal on this network" -ForegroundColor Cyan
  $dhost = Read-Plain 'Terminal IP address' '192.168.1.64'
  $dport = [int](Read-Plain 'HTTP port' '80')
  $duser = Read-Plain 'Terminal username' 'admin'
  $dpass = Read-Secret 'Terminal password (input hidden)'
  $cfg = [ordered]@{
    barbell = [ordered]@{ url = $url; connectionId = $cid; connectorSecret = $sec }
    devices = @([ordered]@{ name = 'Reception terminal'; host = $dhost; port = $dport; https = $false; username = $duser; password = $dpass })
    heartbeatSeconds = 60; batchSize = 50; dataDir = 'data'; logDir = 'logs'; logLevel = 'info'
  }
  $cfg | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 $config
  $sec = $null; $dpass = $null
  Write-Host "Wrote $config"
}

# 3. Lock the config: SYSTEM and Administrators only.
& icacls $config /inheritance:r /grant:r '*S-1-5-18:F' '*S-1-5-32-544:F' | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $InstallDir 'data'), (Join-Path $InstallDir 'logs') | Out-Null
& icacls (Join-Path $InstallDir 'data') /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null

# 4. Checks before installing (read-only against the terminal).
& $node --disable-warning=ExperimentalWarning $cli check-config --config $config
if ($LASTEXITCODE -ne 0) { throw 'config.json has problems (see above). Fix it and run install.ps1 again.' }
if (-not $SkipDeviceTest) {
  Write-Host "`nTesting the terminal (10 s)..." -ForegroundColor Cyan
  & $node --disable-warning=ExperimentalWarning $cli test-device --config $config --seconds 10
  if ($LASTEXITCODE -ne 0) { Write-Warning 'The terminal test failed. The service will keep retrying, but check the IP, username and password.' }
}
Write-Host "`nTesting Barbell..." -ForegroundColor Cyan
& $node --disable-warning=ExperimentalWarning $cli test-cloud --config $config
if ($LASTEXITCODE -ne 0) { Write-Warning 'Barbell did not accept the connector. Check the address, connection ID and secret. Events are queued until it does.' }

# 5. Register and start the service.
Push-Location $InstallDir
try {
  if (-not (Get-Service -Name BarbellConnector -ErrorAction SilentlyContinue)) { & .\BarbellConnector.exe install; if ($LASTEXITCODE -ne 0) { throw 'service install failed' } }
  & .\BarbellConnector.exe start
} finally { Pop-Location }
Start-Sleep 3
Get-Service BarbellConnector | Format-Table -AutoSize Name, Status, StartType
Write-Host "Installed. Logs: $InstallDir\logs\connector.log   Status: node app\src\cli.js status --config config.json" -ForegroundColor Green
