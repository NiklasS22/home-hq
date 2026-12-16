<#
.SYNOPSIS
  Installs, updates or removes the Home HQ node agent on Windows (ADR 0004).
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File install.ps1 -Hub https://homepc.example.ts.net -Code ABCDE-FGHJK
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File install.ps1 -Uninstall
#>
[CmdletBinding()]
param(
  [string]$Hub,
  [string]$Code,
  [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'

# The hub replaces this placeholder with the SHA-256 of homehq-node.mjs when it serves the script.
$AgentSha256 = '__HOMEHQ_AGENT_SHA256__'

$TaskName = 'Home HQ node agent'
$AppDir = Join-Path $env:ProgramFiles 'HomeHQ Node'
$StateDir = Join-Path $env:ProgramData 'HomeHQ\node'
$AgentFile = Join-Path $AppDir 'homehq-node.mjs'
$MinNode = 18

function Stop-Agent {
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($task) { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue }
  Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains($AgentFile) } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

function Get-NodeMajor {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $cmd) { return 0 }
  $v = & $cmd.Source -p 'process.versions.node.split(".")[0]'
  if ($LASTEXITCODE -ne 0) { return 0 }
  return [int]$v
}

function Update-PathFromRegistry {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$machine;$user"
}

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this in PowerShell as administrator.'
}

if ($Uninstall) {
  Write-Output '==> Removing the Home HQ node agent'
  Stop-Agent
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  }
  foreach ($dir in @($AppDir, $StateDir)) {
    if (Test-Path $dir) { Remove-Item -Recurse -Force $dir }
  }
  Write-Output '==> Done. Remove the node in Home HQ too (Setup, Nodes) if it is still listed.'
  exit 0
}

if ($AgentSha256 -notmatch '^[0-9a-f]{64}$') {
  throw 'This script has no agent checksum: download it from your Home HQ with the command from the dashboard.'
}
if (-not $Hub) { throw '-Hub is required.' }
$Hub = $Hub.TrimEnd('/')
$hubUri = $null
if (-not [Uri]::TryCreate($Hub, [UriKind]::Absolute, [ref]$hubUri)) { throw 'The hub address must be a full https:// address.' }
$isLocal = @('localhost', '127.0.0.1') -contains $hubUri.Host
if (-not ($hubUri.Scheme -eq 'https' -or ($hubUri.Scheme -eq 'http' -and $isLocal))) {
  throw 'The hub address must start with https://'
}
if ($Code -and $Code -notmatch '^[A-Za-z0-9-]{10,12}$') { throw 'The pairing code must look like ABCDE-FGHJK.' }

if ((Get-NodeMajor) -lt $MinNode) {
  Write-Output '==> Installing Node.js LTS with winget'
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    throw 'winget is missing. Install Node.js LTS from https://nodejs.org and run this again.'
  }
  & winget install --id OpenJS.NodeJS.LTS --exact --scope machine --silent --accept-source-agreements --accept-package-agreements
  Update-PathFromRegistry
}
if ((Get-NodeMajor) -lt $MinNode) { throw "Node.js $MinNode or newer is needed." }
$NodeExe = (Get-Command node).Source

New-Item -ItemType Directory -Force -Path $AppDir | Out-Null
New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
# Only SYSTEM, Administrators and the agent's account (LocalService) may read the credentials. SIDs, so this works in
# every Windows language.
& icacls $StateDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-19:(OI)(CI)M' | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Could not restrict access to $StateDir" }

Write-Output "==> Downloading the agent from $Hub"
if ($PSVersionTable.PSVersion.Major -lt 6) {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
}
$tmp = Join-Path $env:TEMP ("homehq-node-{0}.mjs" -f [Guid]::NewGuid().ToString('N'))
try {
  Invoke-WebRequest -Uri "$Hub/node/homehq-node.mjs" -OutFile $tmp -UseBasicParsing -MaximumRedirection 0
  if ((Get-FileHash $tmp -Algorithm SHA256).Hash.ToLowerInvariant() -ne $AgentSha256) {
    throw "The agent's checksum does not match; nothing was installed."
  }
  Stop-Agent
  Copy-Item -Force $tmp $AgentFile
} finally {
  Remove-Item -Force $tmp -ErrorAction SilentlyContinue
}

if ($Code) {
  & $NodeExe $AgentFile enroll --hub $Hub --code $Code --state-dir $StateDir
  if ($LASTEXITCODE -ne 0) { throw 'Enrollment did not complete; the agent was not started.' }
} else {
  & $NodeExe $AgentFile status --state-dir $StateDir | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'This machine is not enrolled: run the command with -Code from the dashboard (Setup, Add node).' }
}

Write-Output '==> Registering the scheduled task'
$logFile = Join-Path $StateDir 'agent.log'
$action = New-ScheduledTaskAction -Execute $NodeExe -Argument "`"$AgentFile`" run --state-dir `"$StateDir`" --log-file `"$logFile`""
# The repeating trigger restarts the agent within 5 minutes if it ever exits; IgnoreNew keeps a single instance.
$triggers = @(
  (New-ScheduledTaskTrigger -AtStartup),
  (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5))
)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
$taskPrincipal = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\LOCALSERVICE' -LogonType ServiceAccount
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $triggers -Settings $settings -Principal $taskPrincipal `
  -Description 'Home HQ node agent (ADR 0004)' -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName
Write-Output "==> Done. The agent runs as LocalService; log: $logFile"
