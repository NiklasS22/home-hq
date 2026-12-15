<!-- category: Devices -->
# Raspberry Pi base setup

## Why

The Pi becomes the small, always-on box for DNS (AdGuard Home) and outside monitoring. It must be boring and
safe: keys-only SSH, automatic security updates, a firewall and Tailscale, nothing else exposed.

> [!NOTE]
> Written for Raspberry Pi OS Lite (64-bit), which is based on Debian 13 "trixie" as of late 2026. Pi 4 or Pi 5;
> boot from an SSD or a good USB stick rather than a microSD card if you can (fewer corrupted cards). If you
> decide to run Home Assistant OS on the Pi instead (see the tech stack page), skip this guide: HA OS is an
> appliance and manages its own updates.

## Steps

### Install

1. On the Windows PC, create an SSH key if you don't have one (press Enter to accept the default path, and set
   a passphrase):

   ```powershell
   ssh-keygen -t ed25519 -C "homepc"
   Get-Content $env:USERPROFILE\.ssh\id_ed25519.pub
   ```

2. Install **Raspberry Pi Imager** (`winget install RaspberryPiFoundation.RaspberryPiImager`), choose your Pi
   model, **Raspberry Pi OS Lite (64-bit)** and the target disk.
3. In the Imager's OS customisation: hostname `pi` (neutral, not a name), a username that isn't `pi` or
   `admin`, a strong password (needed for `sudo`), your time zone and keyboard. Under **Services**: enable SSH with
   **"Allow public-key authentication only"** and paste the `.pub` line from step 1. Skip Wi-Fi if the Pi uses
   Ethernet (recommended).
4. Boot the Pi on Ethernet, find it in the router's DHCP list and reserve `192.168.1.20` for it (see the router
   guide). Reboot the Pi so it picks up the reserved address.
5. Connect: `ssh <user>@192.168.1.20`.

### Updates

6. Update everything once:

   ```bash
   sudo apt update && sudo apt full-upgrade -y && sudo reboot
   ```

7. Turn on automatic security updates:

   ```bash
   sudo apt install -y unattended-upgrades apt-listchanges
   sudo dpkg-reconfigure -plow unattended-upgrades   # answer "Yes"
   ```

8. Optionally let it reboot itself at night when a kernel update needs it: in
   `/etc/apt/apt.conf.d/50unattended-upgrades` set `Unattended-Upgrade::Automatic-Reboot "true";` and
   `Unattended-Upgrade::Automatic-Reboot-Time "04:00";`. Recommendation: yes for the Pi, since DNS is back within
   a minute.

### SSH

9. Make the keys-only rule explicit, independent of what the image set:

   ```bash
   sudo tee /etc/ssh/sshd_config.d/10-hardening.conf >/dev/null <<'EOF'
   PasswordAuthentication no
   KbdInteractiveAuthentication no
   PermitRootLogin no
   AllowUsers <user>
   EOF
   sudo sshd -t && sudo systemctl reload ssh
   ```

10. Keep your current SSH session open and test a new one from the PC before closing it.

### Firewall

11. Install `ufw` and allow only SSH and DNS from the LAN, plus anything over Tailscale that the tailnet policy
    allows:

    ```bash
    sudo apt install -y ufw
    sudo ufw default deny incoming
    sudo ufw default allow outgoing
    sudo ufw allow from 192.168.1.0/24 to any port 22 proto tcp
    sudo ufw allow from 192.168.1.0/24 to any port 53
    sudo ufw allow in on tailscale0
    sudo ufw enable
    sudo ufw status verbose
    ```

12. If you don't use Wi-Fi and Bluetooth on the Pi, turn them off: add `dtoverlay=disable-wifi` and
    `dtoverlay=disable-bt` to `/boot/firmware/config.txt` and reboot.

### Tailscale

13. Install Tailscale from its signed package repository (the `install.sh` script does the same, but reading
    four commands is easier than reading a script):

    ```bash
    curl -fsSL https://pkgs.tailscale.com/stable/debian/trixie.noarmor.gpg | sudo tee /usr/share/keyrings/tailscale-archive-keyring.gpg >/dev/null
    curl -fsSL https://pkgs.tailscale.com/stable/debian/trixie.tailscale-keyring.list | sudo tee /etc/apt/sources.list.d/tailscale.list
    sudo apt update && sudo apt install -y tailscale
    sudo tailscale up --advertise-tags=tag:server
    ```

14. Open the login link it prints, approve the device in the admin console and, if Tailnet Lock is on, sign it
    from a signing device (see [Tailscale, securely](03-tailscale.md)).

### AdGuard Home

15. Install AdGuard Home with its own installer or as a Docker container (recommendation: the native install, one
    less moving part on the Pi). Follow the official instructions at github.com/AdguardTeam/AdGuardHome. Bind the
    admin UI to the LAN address, set a strong admin password, and choose encrypted upstream resolvers
    (DNS-over-HTTPS or DNS-over-TLS, e.g. Quad9 or Cloudflare).
16. Point the router's DHCP DNS to `192.168.1.20` (router guide, step 14). In the Tailscale admin console → DNS,
    you can add the Pi's Tailscale IP as a nameserver so tailnet devices use it too (optional; if the Pi is down,
    name resolution on those devices fails until you remove it).
17. Add the AdGuard Home UI to Home HQ's services list (see [Access service web UIs](07-service-access.md)).

## Verify

- [ ] `ssh -o PreferredAuthentications=password <user>@192.168.1.20` is refused ("Permission denied (publickey)").
- [ ] `sudo ufw status` shows only the rules above; `sudo unattended-upgrade --dry-run` runs without errors.
- [ ] `tailscale status` lists the Pi with `tag:server`; the admin console shows "Expiry disabled".
- [ ] `nslookup example.com 192.168.1.20` from the PC answers, and the AdGuard query log shows the query.
- [ ] After a reboot, the Pi comes back with the same IP and AdGuard Home starts on its own.
