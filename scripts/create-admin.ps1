# Makes a Home HQ admin: a user in Keycloak realm "home" with the realm roles "admin" and "user" plus the
# realm-management roles manage-users and view-users, so they can approve/merge PRs in the dashboard and manage users
# in the home realm's admin console (http://localhost:8080/admin/home/console/).
# With -AccessOnly it only grants the realm role "user": the dashboard refuses accounts without "user" or "admin".
#
#   powershell -ExecutionPolicy Bypass -File .\scripts\create-admin.ps1                          # new user (or promote if it exists)
#   powershell -ExecutionPolicy Bypass -File .\scripts\create-admin.ps1 -Username niklas -PromoteOnly   # promote an existing account
#   powershell -ExecutionPolicy Bypass -File .\scripts\create-admin.ps1 -Username anna -PromoteOnly -AccessOnly   # let a registered account in
#
# Needs Keycloak running (.\start.ps1). Uses kcadm.bat from the portable Keycloak in .local\ and the master admin
# login from .env. Passwords are never printed or passed as command-line arguments (see notes below).
param(
  [string]$Username,
  [switch]$PromoteOnly,
  [switch]$AccessOnly
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$local = Join-Path $root '.local'
$envFile = Join-Path $root '.env'
$realm = 'home'

function Get-PlainText([Security.SecureString]$Secure) {
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secure)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}

# --- config and tools ---
if (-not (Test-Path $envFile)) { Write-Host 'No .env found. Run .\start.ps1 first.'; exit 1 }
$cfg = @{}
foreach ($line in [IO.File]::ReadAllLines($envFile)) {
  if ($line -match '^\s*([A-Z_]+)=(.*)$') { $cfg[$Matches[1]] = $Matches[2].Trim() }
}
$adminUser = $cfg['KEYCLOAK_ADMIN_USER']
if (-not $adminUser) { $adminUser = 'admin' }
if (-not $cfg['KEYCLOAK_ADMIN_PASSWORD']) { Write-Host 'KEYCLOAK_ADMIN_PASSWORD is missing in .env.'; exit 1 }
$server = 'http://localhost:8080'

$jdk = Get-ChildItem $local -Directory -Filter 'jdk-21*' -ErrorAction SilentlyContinue | Select-Object -First 1
$kc = Get-ChildItem $local -Directory -Filter 'keycloak-*' -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
if (-not $jdk -or -not $kc) { Write-Host 'Portable Java/Keycloak not found in .local\. Run .\start.ps1 first.'; exit 1 }
$env:JAVA_HOME = $jdk.FullName
$kcadm = Join-Path $kc.FullName 'bin\kcadm.bat'

try { $null = Invoke-WebRequest "$server/realms/$realm" -UseBasicParsing -TimeoutSec 5 }
catch { Write-Host "Keycloak is not answering on $server. Start it with .\start.ps1 and try again."; exit 1 }

# --- who ---
if (-not $Username) { $Username = Read-Host 'Username (an existing account is promoted to admin)' }
$Username = $Username.Trim().ToLowerInvariant()
# Restrictive on purpose: the name is passed to kcadm.bat, and cmd.exe treats characters like & | < > ^ specially.
if ($Username -notmatch '^[a-z0-9._@-]{1,64}$') { Write-Host 'Use only letters, digits and . _ @ - in the username.'; exit 1 }

# Tradeoffs, so the master admin password never appears in a command line (visible in the process list):
# - The password goes to kcadm via the KC_CLI_PASSWORD environment variable (supported by recent Keycloak CLIs);
#   only this process and its children see it. Older CLIs ignore it; then we fall back to --password, which is
#   briefly visible to other processes of this PC.
# - kcadm keeps its access/refresh token in a config file. We use a temporary one under .local\ (gitignored)
#   instead of %USERPROFILE%\.keycloak\kcadm.config and delete it at the end, so no admin session is left behind.
# - The new user's password is sent as JSON on kcadm's stdin ("-f -"), never as an argument or a file.
$kcConfig = Join-Path $local ("kcadm-{0}.config" -f $PID)
$OutputEncoding = New-Object System.Text.UTF8Encoding $false   # stdin to kcadm as UTF-8

function Invoke-Kcadm([string[]]$KcArgs, [string]$Stdin) {
  # stdout is returned; stderr (kcadm's log lines) goes straight to the console. $LASTEXITCODE is kcadm's.
  if ($Stdin) { $Stdin | & $kcadm @KcArgs --config $kcConfig }
  else { & $kcadm @KcArgs --config $kcConfig }
}
function Get-UserIds {
  @(Invoke-Kcadm @('get', 'users', '-r', $realm, '-q', "username=$Username", '-q', 'exact=true', '--fields', 'id', '--format', 'csv', '--noquotes') |
    Where-Object { $_ -and $_.Trim() } | ForEach-Object { $_.Trim() })
}

$failed = $false

try {
  Write-Host "Logging in to Keycloak as master admin '$adminUser'..."
  $env:KC_CLI_PASSWORD = $cfg['KEYCLOAK_ADMIN_PASSWORD']
  # Empty stdin: if this CLI ignores KC_CLI_PASSWORD it fails instead of waiting for a typed password.
  $null = '' | & $kcadm config credentials --config $kcConfig --server $server --realm master --user $adminUser
  if ($LASTEXITCODE -ne 0) {
    Write-Host 'Retrying login with the password as an argument (older Keycloak CLI)...'
    $null = & $kcadm config credentials --config $kcConfig --server $server --realm master --user $adminUser --password $cfg['KEYCLOAK_ADMIN_PASSWORD']
  }
  Remove-Item Env:\KC_CLI_PASSWORD -ErrorAction SilentlyContinue
  if ($LASTEXITCODE -ne 0) { throw 'Keycloak login failed. Check KEYCLOAK_ADMIN_USER/KEYCLOAK_ADMIN_PASSWORD in .env (they only apply to the first Keycloak start).' }

  $ids = Get-UserIds
  if ($LASTEXITCODE -ne 0) { throw 'Could not search users.' }
  $exists = $ids.Count -gt 0

  if (-not $exists) {
    if ($PromoteOnly) { throw "No user '$Username' in realm '$realm'. Register in the dashboard first, or run without -PromoteOnly." }
    $email = (Read-Host 'Email').Trim()
    if ($email -notmatch '^[^@\s]+@[^@\s]+\.[^@\s]+$') { throw 'That does not look like an email address.' }
    $p1 = Read-Host 'Password (at least 10 characters, hidden)' -AsSecureString
    $p2 = Read-Host 'Repeat password' -AsSecureString
    $pw = Get-PlainText $p1
    $same = $pw -ceq (Get-PlainText $p2)
    if (-not $same) { throw 'The passwords do not match. Nothing was created.' }
    if ($pw.Length -lt 10 -or $pw -eq $Username) { throw 'The password must have at least 10 characters and differ from the username. Nothing was created.' }

    $userJson = @{ username = $Username; email = $email; enabled = $true; emailVerified = $true } | ConvertTo-Json -Compress
    $null = Invoke-Kcadm @('create', 'users', '-r', $realm, '-f', '-') $userJson
    if ($LASTEXITCODE -ne 0) { throw 'Creating the user failed (see the message above, e.g. email already used).' }
    $ids = Get-UserIds
    if ($ids.Count -lt 1) { throw 'The user was created but could not be found again.' }
    $id = $ids[0]

    $pwJson = @{ type = 'password'; value = $pw; temporary = $false } | ConvertTo-Json -Compress
    $null = Invoke-Kcadm @('update', "users/$id/reset-password", '-r', $realm, '-f', '-') $pwJson
    $pwOk = $LASTEXITCODE -eq 0
    $pw = $null; $pwJson = $null
    if ($pwOk) { Write-Host "Created user '$Username' with the password you entered." }
    else { Write-Host "Created user '$Username', but setting the password failed (password policy?). Set it in the admin console: Users > $Username > Credentials." }
  } else {
    Write-Host "User '$Username' exists; granting $(if ($AccessOnly) { 'access' } else { 'admin' }) (password unchanged)."
  }

  $null = Invoke-Kcadm @('add-roles', '-r', $realm, '--uusername', $Username, '--rolename', 'user')
  if ($LASTEXITCODE -ne 0) { throw 'Granting the realm role "user" failed.' }
  if ($AccessOnly) {
    Write-Host ''
    Write-Host "Done: '$Username' can use the dashboard (realm role 'user'). Sign out and back in to pick it up."
    return
  }
  $null = Invoke-Kcadm @('add-roles', '-r', $realm, '--uusername', $Username, '--rolename', 'admin')
  if ($LASTEXITCODE -ne 0) { throw 'Granting the realm role "admin" failed.' }
  $null = Invoke-Kcadm @('add-roles', '-r', $realm, '--uusername', $Username, '--cclientid', 'realm-management', '--rolename', 'manage-users', '--rolename', 'view-users')
  if ($LASTEXITCODE -ne 0) { throw 'Granting realm-management roles failed.' }

  Write-Host ''
  Write-Host "Done: '$Username' is an admin of realm '$realm'."
  Write-Host 'Sign out of the dashboard and back in so the new role shows up.'
  Write-Host "Manage users at $server/admin/$realm/console/ (log in with this account)."
} catch {
  Write-Host "Error: $($_.Exception.Message)"
  $failed = $true
} finally {
  Remove-Item Env:\KC_CLI_PASSWORD -ErrorAction SilentlyContinue
  if (Test-Path $kcConfig) { Remove-Item $kcConfig -Force }
}
if ($failed) { exit 1 }
