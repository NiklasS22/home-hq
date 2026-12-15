# Creates or updates the ticket workflow labels (docs/adr/0002-ticket-lifecycle.md) on the GitHub repo.
# Safe to run again: existing labels get the colour and description below. Needs the GitHub CLI, signed in.
#   powershell -ExecutionPolicy Bypass -File .\scripts\setup-labels.ps1 [-Repo owner/name]
param([string]$Repo)
$ErrorActionPreference = 'Stop'

if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { throw 'GitHub CLI (gh) not found: https://cli.github.com' }
if (-not $Repo) { $Repo = (gh repo view --json nameWithOwner -q .nameWithOwner) }
if (-not $Repo) { throw 'Could not detect the repository; pass -Repo owner/name.' }

$labels = @(
  @('stage:idea',   'c5def5', 'Ticket stage: new idea or bug, not refined yet'),
  @('stage:refine', 'bfd4f2', 'Ticket stage: refiner is writing the ticket'),
  @('stage:ready',  '0e8a16', 'Ticket stage: approved by the product owner, may be built'),
  @('stage:build',  'fbca04', 'Ticket stage: developer agent is building it'),
  @('stage:verify', 'd93f0b', 'Ticket stage: CI and reviewer agent are checking it'),
  @('stage:review', '5319e7', 'Ticket stage: waiting for the product owner in Feature review'),
  @('stage:done',   '6a737d', 'Ticket stage: merged and deployed'),
  @('type:feature', 'a2eeef', 'New feature or improvement'),
  @('type:bug',     'd73a4a', 'Something does not work'),
  @('type:chore',   'ededed', 'Maintenance, docs, tooling'),
  @('size:S',       'c2e0c6', 'An hour or two, one area'),
  @('size:M',       'fef2c0', 'About a day, a few files'),
  @('size:L',       'f9d0c4', 'Several days or areas; needs a design note'),
  # Also set by the Home HQ API (server/src/github.js); keep colours in sync.
  @('changes-requested', 'f59e0b', 'Changes requested via Home HQ'),
  @('needs-rebase',      'ef4444', 'Merge or rebase onto the base branch and resolve conflicts')
)

foreach ($l in $labels) {
  gh label create $l[0] --repo $Repo --color $l[1] --description $l[2] --force | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Failed to create label $($l[0])" }
  Write-Host "ok  $($l[0])"
}
Write-Host "$($labels.Count) labels set on $Repo."
