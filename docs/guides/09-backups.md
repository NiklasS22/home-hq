<!-- category: Operations -->
# Backups and recovery

## Why

A dead SSD, a botched update or ransomware on the PC should cost an evening, not your whole setup. Backups only
count if they are **encrypted**, **off-site** (one copy not in your home) and **tested** by restoring them.
Rule of thumb: 3 copies, 2 different media, 1 off-site.

## What to back up

| What | Where | Contains secrets | How |
| --- | --- | --- | --- |
| `.env` | Home HQ folder | **Yes** (passwords, tokens) | restic (encrypted) and a copy in your password manager |
| Keycloak data | `.local\keycloak-*\data` (Windows) or the Postgres volume (Docker) | Yes (password hashes) | Copy while stopped, or realm export |
| `server/data/` | Home HQ folder | Some (session data, router log) | restic |
| `workspace/config/` | Home HQ workspace folder | No | restic |
| Home Assistant backups | HA → Settings → System → Backups | Yes (tokens, Zigbee network key) | HA's own encrypted backups, copied off-site |
| Proxmox VMs | ThinkPad | Yes | vzdump or Proxmox Backup Server to the USB disk |
| Pi config | `/etc`, AdGuard config | Little | restic, or just this guide (it is quick to rebuild) |

> [!IMPORTANT]
> The backup password / HA encryption key is the one secret you must not lose and must not store only inside the
> backup. Put it in your password manager **and** on paper in a safe place.

## Steps

### Home HQ on the Windows PC (restic)

1. Install restic: `winget install restic.restic`. Choose an off-site target that supports SFTP or S3, for
   example a Hetzner Storage Box or Backblaze B2 (examples, not endorsements).
2. Store the repository password in a file only your Windows user can read (prompted, never printed):

   ```powershell
   $dir = Join-Path $env:LOCALAPPDATA 'restic'; New-Item -ItemType Directory -Force $dir | Out-Null
   $file = Join-Path $dir 'password.txt'
   $s = Read-Host 'restic repository password' -AsSecureString
   $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
   try { [IO.File]::WriteAllText($file, [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b)) }
   finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
   icacls $file /inheritance:r /grant:r "$($env:USERNAME):(R,W)" | Out-Null
   ```

3. Initialise the repository (the SFTP target is a placeholder):

   ```powershell
   $env:RESTIC_REPOSITORY = 'sftp:backup-user@backup.example.com:/home-hq'
   $env:RESTIC_PASSWORD_FILE = Join-Path $env:LOCALAPPDATA 'restic\password.txt'
   restic init
   ```

4. Stop Home HQ (`.\stop.ps1`) so Keycloak's database files are consistent, back up, start again:

   ```powershell
   restic backup .env server\data workspace\config (Resolve-Path .local\keycloak-*\data).Path --tag home-hq
   restic forget --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --prune
   ```

   With Docker, back up Postgres with `docker compose exec keycloak-db pg_dump -U keycloak keycloak > keycloak.sql`
   first and include `keycloak.sql`.
5. Schedule it weekly with Task Scheduler: a small script that sets the two environment variables from step 3
   and runs step 4, as your user, with "Run whether user is logged on or not".

### Home Assistant

6. HA → Settings → System → **Backups** → set up automatic backups: daily, keep 7, include Zigbee2MQTT and
   Mosquitto apps. Download the **emergency kit** with the encryption key into your password manager.
7. Add an off-site location: a network storage (the Pi or a NAS over SMB/NFS, Settings → System → Storage) and/or
   Home Assistant Cloud backup if you use Nabu Casa. HA encrypts its backups with the key from step 6.

### Proxmox

8. Datacenter → **Backup** → Add: all VMs, schedule nightly, storage = the USB disk, mode **Snapshot**,
   compression zstd, retention "keep daily 7, weekly 4". For deduplication and encryption at rest, run **Proxmox
   Backup Server** instead (recommendation once you have more VMs; it can run on the Pi's attached disk or a NAS).
9. Copy the Proxmox backups off-site with restic from the Debian VM or the host (same pattern as on the PC), or
   rely on the HA backup going off-site and rebuild the other VMs from these guides.

### Restore test (the step people skip)

10. Restore Home HQ's files into a temporary folder and compare:

    ```powershell
    restic restore latest --tag home-hq --target $env:TEMP\restore-test
    Get-ChildItem -Recurse $env:TEMP\restore-test | Measure-Object | Select-Object Count
    ```

    Check that `.env` is there (don't print it), then delete the folder: `Remove-Item -Recurse $env:TEMP\restore-test`.
11. Restore the latest HA backup into a fresh, temporary VM (Proxmox: create a second HA OS VM, choose "Restore
    from backup" during onboarding), log in, check a few entities, then delete the VM. Shut down the real HA first
    or keep the test VM off the network for Zigbee, so two coordinators never run at once.
12. Restore one Proxmox VM backup to a new VM ID and boot it with its network disconnected.
13. Put a calendar reminder for a restore test every 3 months.

## Verify

- [ ] `restic snapshots` lists weekly snapshots, the newest less than 8 days old.
- [ ] `restic check` reports no errors.
- [ ] HA shows the last backup as successful and uploaded to the off-site location.
- [ ] The restic password and HA encryption key are in the password manager and on paper.
- [ ] A restore test (steps 10 to 12) has been done in the last 3 months.
