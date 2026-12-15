<!-- category: Network and security -->
# Router and home network hardening

## Why

The router is the only device that faces the internet directly. A weak admin password, remote management, WPS
or UPnP each give an attacker (or a compromised gadget inside your network) a way in. These settings take
twenty minutes and stay valid for years.

> [!NOTE]
> Written for the TP-Link Archer VR2100v web UI (`http://192.168.1.1`). Menu names differ between firmware
> versions and languages; the German label is given in brackets where it helps. If an option is missing, your
> firmware (often an ISP build) may not offer it: note that and move on.

## Steps

1. Log in to the router UI from a wired PC and switch to the **Advanced** (Erweitert) view.
2. Set a long, unique admin password (System Tools → Administration / Systemtools → Administration). Store it
   in your password manager. Never reuse your Wi-Fi password.
3. Turn **remote management** off (Systemtools → Administration → Fernverwaltung). The UI then only answers
   from the LAN. If your ISP uses TR-069/CWMP (System Tools → CWMP Settings) for provisioning, leave it as your
   ISP requires, but turn off anything you set up yourself.
4. Turn off the **TP-Link cloud / Tether remote access** if you don't use it (TP-Link Cloud). Local Tether
   in the same Wi-Fi keeps working.
5. Turn **WPS** off on every band (Wireless → WPS). The WPS PIN can be brute-forced and the push button lets
   anyone near the router join.
6. Turn **UPnP** off (NAT Forwarding → UPnP). With UPnP any device inside, including a compromised smart plug,
   can open ports to the internet. Game consoles may complain about "strict NAT"; that is the trade-off.
7. Check **port forwarding / virtual servers** and **DMZ** (NAT Forwarding): both must be empty. Tailscale needs
   no forwarded ports.
8. Wi-Fi security: choose **WPA2/WPA3-Personal** (mixed) if the firmware offers it, otherwise **WPA2-PSK with
   AES** only. Never WEP, WPA or TKIP. Use a passphrase of 16+ random characters.
9. Set up the **guest network** (Wireless → Guest Network) with its own passphrase, and turn off "Allow guests
   to see each other and access my local network". Put cloud-only gadgets there: TV, smart speakers, voice
   assistants, Wi-Fi plugs you control only through their vendor app.
10. Keep devices that Home Assistant controls locally (and the Zigbee coordinator if it uses Ethernet or Wi-Fi)
    in the main LAN. The VR2100v has no VLANs, so the guest network is the only isolation it offers; see the note
    below.
11. Reserve IPs for your servers (Network → DHCP Server → Address Reservation), for example Windows PC
    `192.168.1.50`, ThinkPad `192.168.1.10`, Home Assistant VM `192.168.1.11`, Raspberry Pi `192.168.1.20`.
12. Update the firmware (System Tools → Firmware Upgrade, "Online upgrade" if offered). ISP builds are often
    updated automatically; check the version once a quarter anyway.
13. Check the router's **IPv6 firewall**: inbound connections from the internet must be blocked by default. If
    you don't need IPv6, turning it off removes that question entirely.
14. Once AdGuard Home runs on the Pi, set the DHCP server's primary DNS to the Pi (`192.168.1.20`). Leave the
    secondary DNS empty, or clients bypass the filter; if the Pi is down, switch it back here.
15. Send the router's log and traffic counters to Home HQ: follow the router monitoring setup from pull request
    #16 ("Router monitoring: syslog and SNMP"), which adds `scripts/setup-router.ps1`. It sets remote syslog
    (Systemtools → Systemprotokoll → Protokolleinstellungen) and a random read-only SNMP community.
16. In SNMP settings, keep only the read-only community. Delete or change any default `public`/`private`
    community and turn off SNMP write access.

> [!WARNING]
> SNMP v2c sends the community string in clear text. That is acceptable inside your LAN with a random,
> read-only community, but never expose SNMP to the internet or the guest network.

> [!TIP]
> If you later want real IoT isolation (smart devices in their own network that Home Assistant can still reach),
> that needs VLANs: put the VR2100v into modem/bridge mode or behind a router that supports them (for example
> OpenWrt or OPNsense), and a VLAN-capable access point. That is a recommendation for later, not needed now.

## Verify

- [ ] From the phone on mobile data, `http://<your public IP>` does not show the router login.
- [ ] Router UI: WPS, UPnP, remote management are off; port forwarding and DMZ are empty.
- [ ] A device on the guest network cannot open `http://192.168.1.1` or ping `192.168.1.50`.
- [ ] Home HQ → Monitoring shows router log lines (if you did step 15).
- [ ] The firmware version is the latest offered for your hardware version.
