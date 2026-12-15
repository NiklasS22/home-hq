<!-- category: Devices -->
# ThinkPad home server

## Why

The ThinkPad becomes the home server: Proxmox VE runs Home Assistant OS and a Debian VM for containers, with
snapshots and backups for both. A laptop is a good small server (low power, built-in UPS), but it needs a few
laptop-specific settings to run with the lid closed for years.

> [!NOTE]
> Proxmox VE 9.x (based on Debian 13 "trixie") is current as of late 2026. If you'd rather not run VMs, install
> plain **Debian 13** with Docker and follow the Raspberry Pi guide's SSH, update and firewall steps instead; you
> then run Home Assistant as a container (without HA apps) or on the Pi.

## Steps

### Hardware and BIOS

1. Use **Ethernet** (built-in port, a dock or a USB-C adapter). Proxmox bridges VMs onto the network, which does
   not work over Wi-Fi.
2. In the BIOS (F1 at boot): enable **Intel VT-x / AMD-V** and **VT-d / IOMMU**, set **Power On with AC Attach**
   (so it starts again after a power cut), and set a BIOS supervisor password.
3. Back up anything you still need from the laptop; the installer wipes the disk.

### Install Proxmox VE

4. Download the Proxmox VE ISO from proxmox.com, check its SHA256 checksum against the download page
   (`Get-FileHash .\proxmox-ve_*.iso`), and write it to a USB stick (Raspberry Pi Imager, Rufus or balenaEtcher).
5. Install with: target disk the internal SSD (ext4 is fine; ZFS only with 16 GB+ RAM), a strong root password,
   hostname `pve.home.arpa`, static IP `192.168.1.10/24`, gateway and DNS `192.168.1.1`. Reserve the same IP in
   the router.
6. Open `https://192.168.1.10:8006` and accept the self-signed certificate warning once.

### Updates and repositories

7. Without a subscription, switch to the no-subscription repository: **Datacenter → pve → Updates →
   Repositories**, disable the two `enterprise` entries and **Add → No-Subscription**. Then **Refresh** and
   **Upgrade** (or `apt update && apt full-upgrade` in the shell; never plain `apt upgrade` on Proxmox).
8. Updates: Proxmox recommends reviewing host updates rather than installing them unattended. Recommendation:
   install `unattended-upgrades` for **Debian security updates only** (the default origins), and run a full
   upgrade by hand every few weeks after taking a VM snapshot.

### Access and accounts

9. Enable **two-factor authentication** for `root@pam`: top right → root → **TFA** → Add TOTP (or a security
   key with WebAuthn).
10. Copy your SSH public key to the host (`ssh-copy-id root@192.168.1.10` from Git Bash, or paste it into
    `/root/.ssh/authorized_keys`), then add the same SSH hardening drop-in as on the Pi with
    `PermitRootLogin prohibit-password` (Proxmox cluster tools need root over SSH with keys).
11. Turn on the **Proxmox firewall**: Datacenter → Firewall → Options → enable. Before enabling, add rules on the
    datacenter level that allow TCP 8006 and 22 from `192.168.1.0/24` and from the `tailscale0` interface, or you
    lock yourself out.
12. Install Tailscale on the host as on the Pi (step 13 of the Pi guide, same `trixie` repository) and join with
    `--advertise-tags=tag:server`.

### Laptop settings

13. Ignore the lid switch, so closing the lid doesn't suspend the server:

    ```bash
    sed -i 's/^#\?HandleLidSwitch=.*/HandleLidSwitch=ignore/; s/^#\?HandleLidSwitchExternalPower=.*/HandleLidSwitchExternalPower=ignore/' /etc/systemd/logind.conf
    systemctl restart systemd-logind
    ```

14. Limit battery charging to about 80 % so the battery doesn't swell from sitting at 100 % (ThinkPads support
    charge thresholds):

    ```bash
    cat /sys/class/power_supply/BAT0/charge_control_end_threshold   # check it exists
    cat >/etc/systemd/system/battery-threshold.service <<'EOF'
    [Unit]
    Description=Limit battery charge to 80 percent
    [Service]
    Type=oneshot
    ExecStart=/bin/sh -c 'echo 75 > /sys/class/power_supply/BAT0/charge_control_start_threshold; echo 80 > /sys/class/power_supply/BAT0/charge_control_end_threshold'
    [Install]
    WantedBy=multi-user.target
    EOF
    systemctl enable --now battery-threshold.service
    ```

15. Turn the screen off after a minute to save power: add `consoleblank=60` to `GRUB_CMDLINE_LINUX_DEFAULT` in
    `/etc/default/grub` and run `update-grub` (with a ZFS install, add it to `/etc/kernel/cmdline` and run
    `proxmox-boot-tool refresh` instead).

### VMs

16. Create the **Home Assistant OS** VM following the [Home Assistant](06-home-assistant.md) guide.
17. Create a **Debian 13** VM (2 vCPU, 4 GB RAM, 32 GB disk) for Docker services such as Caddy and oauth2-proxy,
    and later Home HQ. Inside it, follow the Pi guide's SSH, updates, firewall and Tailscale steps, then install
    Docker from Docker's Debian repository.
18. Plug a USB disk in for backups and add it as storage (Datacenter → Storage → Add → Directory, content
    "VZDump backup file"). Schedule backups in [Backups and recovery](09-backups.md).

## Verify

- [ ] `https://192.168.1.10:8006` asks for a TOTP code after the password.
- [ ] Unplug the power for a minute: the laptop keeps running on battery; close the lid: it keeps running.
- [ ] `cat /sys/class/power_supply/BAT0/charge_control_end_threshold` prints `80` after a reboot.
- [ ] Datacenter → pve → Updates → Repositories shows no enterprise repository errors.
- [ ] Pull the plug, let the battery run flat (or shut down) and restore power: it boots on its own.
- [ ] `tailscale status` on the host shows `tag:server`.
