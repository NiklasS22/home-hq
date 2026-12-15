<!-- category: Smart home -->
# Home Assistant

## Why

Home Assistant (HA) becomes the hub for devices and automations. Home HQ will read device states from it and
send commands through it, instead of talking to every integration on its own. Zigbee2MQTT and the MQTT broker
move into HA as apps, so one backup covers all of it.

## Install options

| Option | Good for | Trade-offs |
| --- | --- | --- |
| **HA OS in a Proxmox VM** (recommended here) | The ThinkPad server | Full HA with apps (formerly "add-ons"), built-in backups, Proxmox snapshots |
| HA OS on a Raspberry Pi 5 with SSD | Getting started before the ThinkPad is ready | Full HA, but the Pi is then dedicated to HA; DNS needs another box |
| HA Container (Docker) | People who run everything in Docker | No apps: Mosquitto and Zigbee2MQTT run as separate containers; you handle updates and backups |

## Steps

### Install HA OS on Proxmox

1. In the Proxmox shell, download the current **KVM/Proxmox (qcow2)** image link from Home Assistant's
   installation page (home-assistant.io → Installation → Alternative / Linux) and unpack it:

   ```bash
   cd /var/lib/vz/template && wget <link to haos_ova-*.qcow2.xz> && unxz haos_ova-*.qcow2.xz
   ```

2. Create the VM: **Create VM** → name `homeassistant`, no media, **BIOS: OVMF (UEFI)**, machine `q35`, add an EFI
   disk with **"Pre-Enroll keys" unticked**, delete the default disk, 2 cores, 4 GB RAM, network on `vmbr0`.
3. Import the image as its disk and make it bootable (replace `100` with the VM ID):

   ```bash
   qm importdisk 100 /var/lib/vz/template/haos_ova-*.qcow2 local-lvm
   qm set 100 --scsi0 local-lvm:vm-100-disk-1,discard=on,ssd=1 --boot order=scsi0
   qm resize 100 scsi0 32G
   ```

   Check the disk name with `qm config 100` if the import named it differently.
4. If the Zigbee coordinator is a USB stick: VM → Hardware → Add → **USB Device** → "Use USB Vendor/Device ID"
   and pick the stick. If it's an Ethernet coordinator, nothing to do.
5. Start the VM, reserve its IP in the router (`192.168.1.11`), open `http://192.168.1.11:8123` and create the
   owner account with a strong password. Turn on **multi-factor authentication** for it (Profile → Security).

### First setup

6. Settings → System → **Updates**: install pending updates. Settings → System → **Backups**: set up automatic
   backups (see [Backups and recovery](09-backups.md)); store the backup **encryption key / emergency kit** in
   your password manager.
7. Settings → Apps → **App store**: install **Mosquitto broker**, start it, enable "Start on boot" and "Watchdog".
8. Settings → People → Users: add a user `mqtt-zigbee` (no login, not admin) with a long random password for
   MQTT clients outside HA. Apps inside HA (Zigbee2MQTT) get broker credentials automatically.
9. Add the Zigbee2MQTT repository in the app store (⋮ → Repositories →
   `https://github.com/zigbee2mqtt/hassio-zigbee2mqtt`), then install **Zigbee2MQTT**.

### Move Zigbee2MQTT into HA without re-pairing

10. Stop the existing Zigbee2MQTT. Copy its data folder (at least `configuration.yaml`, `coordinator_backup.json`
    and `database.db`) to the app's data folder (the app's **Documentation** tab names the path, reachable with
    the **Samba share** or **Studio Code Server** app).
11. In the copied `configuration.yaml`, keep `advanced.network_key`, `pan_id`, `ext_pan_id` and `channel`
    unchanged: they are what lets the devices recognise the coordinator. Change only the `serial` section to the
    stick's path in the VM (or the coordinator's `tcp://` address) and the `mqtt` section to the HA broker (or leave
    it empty for the app to fill in).
12. Start the app and watch its **Log** tab until all devices are online. Never run the old and the new
    Zigbee2MQTT on the same coordinator at the same time.
13. Settings → Devices & services: the **MQTT** integration is discovered; accept it. Zigbee devices appear as HA
    devices through MQTT discovery.
14. To keep Home HQ's Devices tab live, enable the Zigbee2MQTT frontend on a fixed port with an auth token (the
    app's Configuration → Network and the `frontend` section) and set `ZIGBEE2MQTT_URL` / `ZIGBEE2MQTT_TOKEN` in
    Home HQ's `.env`.

### A token for Home HQ

15. Create a separate HA user **`homehq`** (Settings → People → Users → Add, **not** an administrator), log in as
    that user in a private browser window, open its **Profile → Security → Long-lived access tokens** and create a
    token named `Home HQ`. A non-admin user can read and control entities but cannot change HA's configuration.
16. Store the token in Home HQ's `.env` without it appearing on screen or in the shell history. Run in PowerShell
    in the Home HQ folder, paste the token at the prompt:

    ```powershell
    $envFile = Join-Path (Get-Location) '.env'
    $secure = Read-Host 'Home Assistant token' -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try {
      $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
      $lines = @(Get-Content $envFile | Where-Object { $_ -notmatch '^HOME_ASSISTANT_(URL|TOKEN)=' })
      $lines += 'HOME_ASSISTANT_URL=http://192.168.1.11:8123'
      $lines += "HOME_ASSISTANT_TOKEN=$token"
      [IO.File]::WriteAllLines($envFile, [string[]]$lines)
    } finally {
      [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
      Remove-Variable token -ErrorAction SilentlyContinue
    }
    Write-Host 'Saved HOME_ASSISTANT_URL and HOME_ASSISTANT_TOKEN to .env'
    ```

    The token is never printed. Don't paste it into chats, tickets or this repository; if it leaks, delete it in
    HA (same Profile page) and create a new one.

> [!NOTE]
> Home HQ does not read `HOME_ASSISTANT_URL` / `HOME_ASSISTANT_TOKEN` yet; this guide reserves the names.
> The plan for the integration: the API (never the browser) calls HA's REST API (`/api/states`) and WebSocket
> API (`subscribe_events` for live state changes). The **Devices** tab will then show HA entities next to the
> Zigbee2MQTT devices, and the **Control** tab will call HA services such as `light.turn_on` or `scene.turn_on`
> for admins only. The token stays on the server.

## Verify

- [ ] HA asks for a second factor after the password.
- [ ] A Zigbee device switched from HA changes state, and its state appears in Home HQ's Devices tab.
- [ ] Settings → System → Backups shows a successful automatic backup and the encryption key is in your password
      manager.
- [ ] The token works, without printing it (expected answer: `API running.`):

  ```powershell
  $t = (Select-String '^HOME_ASSISTANT_TOKEN=' .env).Line.Split('=', 2)[1]
  (Invoke-RestMethod http://192.168.1.11:8123/api/ -Headers @{ Authorization = "Bearer $t" }).message
  Remove-Variable t
  ```

- [ ] `.env` contains both lines (`Select-String '^HOME_ASSISTANT_' .env | ForEach-Object { $_.Line.Split('=')[0] }`
      prints only the names).
