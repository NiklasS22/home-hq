# Connects Home HQ to your GitHub repository: saves GITHUB_REPO and GITHUB_TOKEN in .env and checks the token.
# The token is read hidden and written straight to .env; it is never printed.
#   powershell -ExecutionPolicy Bypass -File .\scripts\setup-github.ps1
param([string]$Repo)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$envFile = Join-Path $root '.env'
# Windows PowerShell 5.1 may not offer TLS 1.2 by default, which GitHub requires.
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function New-Secret([int]$Length = 28) {
  $chars = [char[]]'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  $buf = New-Object byte[] 64
  $sb = New-Object System.Text.StringBuilder
  try {
    while ($sb.Length -lt $Length) {
      $rng.GetBytes($buf)
      foreach ($b in $buf) {
        if ($b -lt 248 -and $sb.Length -lt $Length) { [void]$sb.Append($chars[$b % 62]) }  # 248 = 4 * 62
      }
    }
  } finally { $rng.Dispose() }
  $sb.ToString()
}

function Set-EnvValue([string]$File, [string]$Key, [string]$Value) {
  $out = New-Object System.Collections.Generic.List[string]
  $found = $false
  foreach ($line in [IO.File]::ReadAllLines($File)) {
    if ($line -match "^\s*#?\s*$Key=") {
      # Replaces the active line or the commented placeholder from .env.example.
      if (-not $found) { $out.Add("$Key=$Value") }
      $found = $true
    } else { $out.Add($line) }
  }
  if (-not $found) { $out.Add("$Key=$Value") }
  [IO.File]::WriteAllLines($File, $out.ToArray())  # UTF-8 without BOM
}

function Get-EnvValue([string]$File, [string]$Key) {
  foreach ($line in [IO.File]::ReadAllLines($File)) {
    if ($line -match "^\s*$Key=(.*)$") { return $Matches[1].Trim() }
  }
  return ''
}

# --- .env ---
if (-not (Test-Path $envFile)) {
  # Same as start.ps1's first run, so the Keycloak/DB passwords are random, not the example values.
  (Get-Content (Join-Path $root '.env.example')) `
    -replace '^KEYCLOAK_ADMIN_PASSWORD=.*', "KEYCLOAK_ADMIN_PASSWORD=$(New-Secret)" `
    -replace '^POSTGRES_PASSWORD=.*', "POSTGRES_PASSWORD=$(New-Secret)" | Set-Content $envFile
  Write-Host 'Created .env from .env.example with random passwords.'
}

# --- repository ---
$defaultRepo = Get-EnvValue $envFile 'GITHUB_REPO'
if (-not $defaultRepo) { $defaultRepo = 'NiklasS22/home-hq' }
if (-not $Repo) {
  $Repo = (Read-Host "GitHub repository (owner/name) [$defaultRepo]").Trim()
  if (-not $Repo) { $Repo = $defaultRepo }
}
if ($Repo -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') { Write-Host "Not a valid owner/name: $Repo"; exit 1 }

# --- token ---
$link = 'https://github.com/settings/personal-access-tokens/new?name=Home+HQ+dashboard&description=Lets+the+Home+HQ+dashboard+review+and+merge+PRs&contents=write&pull_requests=write&issues=write&checks=read&metadata=read'
Write-Host ''
Write-Host 'Create a fine-grained personal access token here (permissions are prefilled):'
Write-Host "  $link"
Write-Host "Under 'Repository access' choose 'Only select repositories' and pick only $($Repo.Split('/')[1])."
Write-Host 'Pick an expiration date (e.g. 90 days) and set a reminder to renew it.'
Write-Host ''
$hasToken = [bool](Get-EnvValue $envFile 'GITHUB_TOKEN')
$prompt = 'Paste the token (input is hidden)'
if ($hasToken) { $prompt += ', or press Enter to keep the saved one' }
$secure = Read-Host $prompt -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $token = ([Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)).Trim() }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }

if (-not $token) {
  if (-not $hasToken) { Write-Host 'No token entered, nothing changed.'; exit 1 }
  $token = Get-EnvValue $envFile 'GITHUB_TOKEN'
  Set-EnvValue $envFile 'GITHUB_REPO' $Repo
  Write-Host 'Kept the saved token. Saved GITHUB_REPO in .env.'
} else {
  if ($token -match '\s') { Write-Host 'The token contains spaces, nothing changed. Paste it again.'; exit 1 }
  Set-EnvValue $envFile 'GITHUB_REPO' $Repo
  Set-EnvValue $envFile 'GITHUB_TOKEN' $token
  Write-Host 'Saved GITHUB_REPO and GITHUB_TOKEN in .env.'
}

# --- verify (read-only requests; write access is not tested so nothing changes in the repo) ---
$headers = @{
  Authorization = "Bearer $token"
  Accept = 'application/vnd.github+json'
  'X-GitHub-Api-Version' = '2022-11-28'
  'User-Agent' = 'home-hq-setup'
}
function Test-Get([string]$Path) {
  try {
    Invoke-RestMethod -Uri "https://api.github.com$Path" -Headers $headers -Method Get -TimeoutSec 20
  } catch {
    $code = 0
    if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
    $script:lastStatus = $code
    $null
  }
}

Write-Host ''
Write-Host 'Checking the token against GitHub...'
$script:lastStatus = 0
$info = Test-Get "/repos/$Repo"
if (-not $info) {
  if ($script:lastStatus -eq 401) { Write-Host '  The token was rejected (401): wrong, expired or revoked.' }
  elseif ($script:lastStatus -eq 404) { Write-Host "  Repository $Repo not found with this token (404): check the name and that the token includes this repository." }
  else { Write-Host "  Could not reach the repository (status $($script:lastStatus))." }
  Write-Host 'The values are saved anyway; run this script again to fix them.'
  exit 1
}
Write-Host "  Repository: $($info.full_name) (private: $($info.private))"
$checks = [ordered]@{
  'Read pull requests' = "/repos/$Repo/pulls?per_page=1"
  'Read issues'        = "/repos/$Repo/issues?per_page=1"
  'Read contents'      = "/repos/$Repo/commits?per_page=1"
  'Read branches'      = "/repos/$Repo/branches?per_page=1"
}
foreach ($name in $checks.Keys) {
  $script:lastStatus = 200
  $null = Test-Get $checks[$name]
  if ($script:lastStatus -eq 200) { Write-Host "  [ok]   $name" }
  else { Write-Host "  [fail] $name (status $($script:lastStatus))" }
}
Write-Host '  (Write access - merging, closing and commenting on PRs - is not tested, to leave the repo untouched.)'
Write-Host ''
Write-Host 'Restart Home HQ to use it:  .\stop.ps1  then  .\start.ps1'
