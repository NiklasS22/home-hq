# Creates (or repairs) the Keycloak client "home-hq-users" that the dashboard's Setup > Maintenance > Users section
# uses: a confidential client with only a service account, whose service account holds the realm-management roles
# view-users and manage-users of realm "home" (nothing else). Its secret is HOME_HQ_USERS_CLIENT_SECRET in .env.
# start.ps1 runs this by itself when that secret is missing or Keycloak no longer accepts it.
#
#   powershell -ExecutionPolicy Bypass -File .\scripts\setup-users-client.ps1
#
# Uses kcadm.bat from the portable Keycloak in .local\ and the master admin login from .env, like create-admin.ps1.
# Neither the master password nor the client secret is printed or passed as a command-line argument.
param([string]$Server = 'http://localhost:8080')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$local = Join-Path $root '.local'
$envFile = Join-Path $root '.env'
$realm = 'home'
$clientId = 'home-hq-users'

if (-not (Test-Path $envFile)) { Write-Host 'No .env found. Run .\start.ps1 first.'; exit 1 }
$cfg = @{}
foreach ($line in [IO.File]::ReadAllLines($envFile)) {
  if ($line -match '^\s*([A-Z_]+)=(.*)$') { $cfg[$Matches[1]] = $Matches[2].Trim() }
}
$secret = $cfg['HOME_HQ_USERS_CLIENT_SECRET']
if (-not $secret) { Write-Host 'HOME_HQ_USERS_CLIENT_SECRET is missing in .env (start.ps1 generates it).'; exit 1 }
$adminUser = $cfg['KEYCLOAK_ADMIN_USER']
if (-not $adminUser) { $adminUser = 'admin' }
if (-not $cfg['KEYCLOAK_ADMIN_PASSWORD']) { Write-Host 'KEYCLOAK_ADMIN_PASSWORD is missing in .env.'; exit 1 }

$jdk = Get-ChildItem $local -Directory -Filter 'jdk-21*' -ErrorAction SilentlyContinue | Select-Object -First 1
$kc = Get-ChildItem $local -Directory -Filter 'keycloak-*' -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
if (-not $jdk -or -not $kc) { Write-Host 'Portable Java/Keycloak not found in .local\. Run .\start.ps1 first.'; exit 1 }
$env:JAVA_HOME = $jdk.FullName
$kcadm = Join-Path $kc.FullName 'bin\kcadm.bat'

# Temporary kcadm config (token cache) under .local\, deleted at the end; see create-admin.ps1 for the reasoning.
$kcConfig = Join-Path $local ("kcadm-users-{0}.config" -f $PID)
$OutputEncoding = New-Object System.Text.UTF8Encoding $false
# With console code page 65001 Windows PowerShell 5.1 still writes a BOM to native stdin unless this is BOM-free too,
# and kcadm rejects JSON that starts with one.
$prevInputEncoding = $null
try { $prevInputEncoding = [Console]::InputEncoding; [Console]::InputEncoding = $OutputEncoding } catch { }

function Invoke-Kcadm([string[]]$KcArgs, [string]$Stdin) {
  if ($Stdin) { $Stdin | & $kcadm @KcArgs --config $kcConfig }
  else { & $kcadm @KcArgs --config $kcConfig }
}

$failed = $false
# kcadm logs to stderr; under 'Stop' Windows PowerShell 5.1 turns that into an error whenever output is redirected
# (e.g. when update.ps1 runs start.ps1). Failures are caught through $LASTEXITCODE instead.
$ErrorActionPreference = 'Continue'
try {
  $env:KC_CLI_PASSWORD = $cfg['KEYCLOAK_ADMIN_PASSWORD']
  $null = '' | & $kcadm config credentials --config $kcConfig --server $Server --realm master --user $adminUser
  if ($LASTEXITCODE -ne 0) {
    $null = & $kcadm config credentials --config $kcConfig --server $Server --realm master --user $adminUser --password $cfg['KEYCLOAK_ADMIN_PASSWORD']
  }
  Remove-Item Env:\KC_CLI_PASSWORD -ErrorAction SilentlyContinue
  if ($LASTEXITCODE -ne 0) { throw 'Keycloak login failed. Check KEYCLOAK_ADMIN_USER/KEYCLOAK_ADMIN_PASSWORD in .env.' }

  $client = [ordered]@{
    clientId = $clientId
    name = 'Home HQ user management'
    description = 'Service account for the dashboard Maintenance > Users section (view-users, manage-users only)'
    enabled = $true
    protocol = 'openid-connect'
    publicClient = $false
    clientAuthenticatorType = 'client-secret'
    secret = $secret
    serviceAccountsEnabled = $true
    standardFlowEnabled = $false
    implicitFlowEnabled = $false
    directAccessGrantsEnabled = $false
    frontchannelLogout = $false
    fullScopeAllowed = $true
  }
  # Secret travels on kcadm's stdin as JSON, never as an argument.
  $json = $client | ConvertTo-Json -Compress
  $ids = @(Invoke-Kcadm @('get', 'clients', '-r', $realm, '-q', "clientId=$clientId", '--fields', 'id', '--format', 'csv', '--noquotes') |
    Where-Object { $_ -and $_.Trim() } | ForEach-Object { $_.Trim() })
  if ($LASTEXITCODE -ne 0) { throw 'Could not list clients.' }
  if ($ids.Count -gt 0) {
    $null = Invoke-Kcadm @('update', "clients/$($ids[0])", '-r', $realm, '-f', '-') $json
    if ($LASTEXITCODE -ne 0) { throw "Updating client '$clientId' failed." }
    Write-Host "Updated Keycloak client '$clientId'."
  } else {
    $null = Invoke-Kcadm @('create', 'clients', '-r', $realm, '-f', '-') $json
    if ($LASTEXITCODE -ne 0) { throw "Creating client '$clientId' failed." }
    Write-Host "Created Keycloak client '$clientId'."
  }
  $json = $null

  $null = Invoke-Kcadm @('add-roles', '-r', $realm, '--uusername', "service-account-$clientId", '--cclientid', 'realm-management', '--rolename', 'manage-users', '--rolename', 'view-users')
  if ($LASTEXITCODE -ne 0) { throw 'Granting manage-users/view-users to the service account failed.' }
  Write-Host "Service account 'service-account-$clientId' has view-users and manage-users in realm '$realm'."
} catch {
  Write-Host "Error: $($_.Exception.Message)"
  $failed = $true
} finally {
  Remove-Item Env:\KC_CLI_PASSWORD -ErrorAction SilentlyContinue
  if (Test-Path $kcConfig) { Remove-Item $kcConfig -Force }
  if ($prevInputEncoding) { try { [Console]::InputEncoding = $prevInputEncoding } catch { } }
}
if ($failed) { exit 1 }
