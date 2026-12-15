<!-- category: Plan -->
# Planned tech stack and architecture

## Why

Three machines, one router and a phone can easily turn into a pile of services nobody remembers. This page
fixes who runs what, so every other guide can refer to it. It is a **recommendation**, not a requirement:
where there is a real alternative, it says so.

## Roles at a glance

| Component | Runs on | Purpose | Status |
| --- | --- | --- | --- |
| Home HQ (web, API) + Keycloak | Windows PC | This dashboard, login for it and for other UIs later | Running |
| Zigbee2MQTT | Where it runs today, later the Home Assistant VM | Zigbee coordinator and devices | Running |
| TP-Link Archer VR2100v | Router | Internet, Wi-Fi, DHCP, syslog and SNMP to Home HQ | Running |
| Tailscale | Every device (PC, phone, Pi, ThinkPad, HA) | Encrypted access from anywhere, no open ports | Planned |
| Proxmox VE 9 | ThinkPad | Hypervisor for the heavier services and their backups | Planned |
| Home Assistant OS (VM) | ThinkPad (Proxmox) | Automations, devices, history; Mosquitto and Zigbee2MQTT as HA apps | Planned |
| Debian 13 VM with Docker | ThinkPad (Proxmox) | Caddy, oauth2-proxy, later Home HQ itself | Planned |
| AdGuard Home | Raspberry Pi | DNS for the LAN and the tailnet, ad and tracker blocking | Planned |
| Uptime Kuma (or Home HQ Monitoring) | Raspberry Pi | Checks that the ThinkPad services are up, from a second box | Optional |
| Caddy (reverse proxy, HTTPS) | Debian VM | One HTTPS name per service UI, optional single sign-on | Optional |
| restic + off-site storage | Windows PC, Debian VM | Encrypted backups of configs and data | Planned |
| Proxmox Backup Server or vzdump | ThinkPad → USB disk / Pi | Whole-VM backups | Planned |

## Diagram

```text
                    Internet
                       │   (no port forwarding)
              ┌────────┴────────┐
              │ Router VR2100v  │── guest Wi-Fi: TV, speakers, cloud-only gadgets
              │ 192.168.1.1     │
              └────────┬────────┘
       LAN 192.168.1.0/24 │ syslog + SNMP → Home HQ
   ┌───────────────┬──────┴─────────┬─────────────────────────┐
   │               │                │                         │
Windows PC     Raspberry Pi      ThinkPad (Proxmox VE)     Zigbee coordinator
Home HQ        AdGuard Home      ├─ Home Assistant OS VM   (USB or Ethernet)
Keycloak       Uptime Kuma       │   ├─ Mosquitto
restic         Tailscale         │   └─ Zigbee2MQTT
Tailscale                        ├─ Debian VM: Caddy, oauth2-proxy
                                 └─ Tailscale on the host

        Phone ── Tailscale (WireGuard) ──▶ Home HQ over HTTPS (tailscale serve)
```

## Why these roles

- **Home Assistant on the ThinkPad, not the Pi.** An x86 laptop has more RAM, an SSD instead of an SD card,
  and its battery acts as a small UPS. Proxmox gives one-click snapshots before HA updates and whole-VM backups.
  HA OS on a Pi 5 with an SSD is a fine alternative if you want HA running before the ThinkPad is set up; you
  can later restore an HA backup into the VM.
- **The Pi stays small and boring.** DNS should not go down when you reboot the ThinkPad for updates, so
  AdGuard Home lives on a separate, low-power box. The Pi can also watch the ThinkPad from the outside.
- **Zigbee coordinator.** A USB stick needs USB passthrough into the HA VM, which works but breaks if the USB
  path changes. A network (Ethernet) coordinator avoids that and can sit in the middle of the house.
  Recommendation: keep your current stick for now, prefer an Ethernet coordinator if you buy a new one.
- **Home HQ stays on the Windows PC for now.** It works, and moving it is a `docker compose up` on the Debian
  VM later. Keycloak moves with it.
- **Tailscale everywhere, no port forwarding.** Every web UI stays reachable only from your LAN and your
  tailnet. See [Tailscale, securely](03-tailscale.md).
- **Proxmox vs. plain Debian on the ThinkPad.** Plain Debian 13 with Docker is simpler and enough if you only
  run containers. Proxmox is the better fit here because Home Assistant OS wants to be a whole machine (its
  apps, updates and backups only work on HA OS), and a VM gives you that without a second computer.

## Steps

1. Read this page and adjust the table where your plan differs (edit `docs/guides/01-tech-stack.md`).
2. Harden the router first: [Router and home network hardening](02-router-hardening.md).
3. Set up Tailscale on the Windows PC and the phone with a policy: [Tailscale, securely](03-tailscale.md).
4. Reach Home HQ from the phone: [Phone access over Tailscale](08-phone-access.md).
5. Set up the Raspberry Pi with AdGuard Home: [Raspberry Pi base setup](04-raspberry-pi.md).
6. Set up the ThinkPad with Proxmox: [ThinkPad home server](05-thinkpad-server.md).
7. Install Home Assistant in a VM and move Zigbee2MQTT to it: [Home Assistant](06-home-assistant.md).
8. Put the service UIs into Home HQ: [Access service web UIs from Home HQ](07-service-access.md).
9. Set up backups and do a restore test: [Backups and recovery](09-backups.md).

## Verify

- [ ] Every machine in the table has a reserved IP in the router and a recognisable, non-personal hostname.
- [ ] No service is reachable from the internet (no port forwarding rules in the router).
- [ ] The table above matches what actually runs (update the status column as you go).
