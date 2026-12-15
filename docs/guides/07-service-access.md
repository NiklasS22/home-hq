<!-- category: Access -->
# Access service web UIs from Home HQ

## Why

Home HQ should be the one place to start from: every service UI one click away, at home and on the phone.
There are three levels, from "works today" to "one login for everything". Do them in order; each is useful on
its own.

## Why not just embed the UIs in Home HQ (iframes)?

Most service UIs refuse to be shown inside another site, on purpose:

- They send `X-Frame-Options: DENY` / `SAMEORIGIN` or `Content-Security-Policy: frame-ancestors 'self'`.
  Home Assistant, Proxmox, Keycloak and most admin UIs do this to prevent **clickjacking** (a malicious page
  overlaying invisible buttons of your admin UI).
- Home HQ is served over HTTPS on the phone; a browser blocks `http://` UIs inside an HTTPS page (mixed content).
- Login cookies of the embedded site count as third-party cookies and are often blocked, so the frame keeps
  showing a login page.

Turning those protections off (for example HA's `use_x_frame_options: false`) weakens the service for a small
convenience. What works instead:

- **Links that open in a new tab** (level 1), on the phone the browser switches tabs, which is fine.
- **Native cards** in Home HQ that show the data through the service's API (as the Devices and Monitoring tabs
  do), with a link to the full UI.
- **One HTTPS name per service** behind a reverse proxy (level 2), so every UI works the same at home and away.

## Steps

### Level 1: links in the services list (now)

1. Open Home HQ → Dashboard → file inspector, and edit `config/services.json` in the workspace folder
   (it starts as a copy of the placeholder list). Each entry is a name, URL, description and a lucide icon name:

   ```json
   {
     "groups": [
       {
         "name": "Home automation",
         "items": [
           { "name": "Home Assistant", "url": "http://192.168.1.11:8123", "description": "Automations and devices", "icon": "home" },
           { "name": "Zigbee2MQTT", "url": "http://192.168.1.11:8080", "description": "Zigbee devices", "icon": "radio" }
         ]
       },
       {
         "name": "Infrastructure",
         "items": [
           { "name": "Proxmox", "url": "https://192.168.1.10:8006", "description": "VMs and backups", "icon": "server" },
           { "name": "AdGuard Home", "url": "http://192.168.1.20:3000", "description": "DNS and blocking", "icon": "shield" },
           { "name": "Router", "url": "http://192.168.1.1", "description": "TP-Link VR2100v", "icon": "router" }
         ]
       }
     ]
   }
   ```

2. Only `http(s)` links are accepted (the API drops anything else). Home HQ checks each link's health and shows
   it next to the name.
3. These LAN addresses work at home only. Away from home, use the Tailscale names from level 2, or the
   Tailscale IPs while you have no proxy yet.

### Level 2: HTTPS names over Tailscale

The simplest way: `tailscale serve` on each machine gives it `https://<machine>.<tailnet>.ts.net` with a valid
certificate, reachable only from your tailnet.

4. On the machine running a service, publish it (examples; one HTTPS port per service, 443, 8443 and 10000 are
   allowed):

   ```bash
   sudo tailscale serve --bg --https=443 http://127.0.0.1:3000     # AdGuard Home on the Pi
   ```

   For Home Assistant OS, install the community **Tailscale** app and enable its "Proxy" option, which does the
   same for HA.
5. Home Assistant behind any proxy needs to trust it. In `configuration.yaml` (with the address of the proxy, here
   localhost for the Tailscale app, or the Caddy VM):

   ```yaml
   http:
     use_x_forwarded_for: true
     trusted_proxies:
       - 127.0.0.1
       - 192.168.1.12
   ```

6. Put the `https://….ts.net` URLs into `services.json`; they work at home too, as long as the device runs
   Tailscale.

### Level 3 (optional): Caddy and single sign-on

Once there are more than a handful of services, one reverse proxy on the Debian VM is tidier: one place for
HTTPS, names like `ha.home.example.com`, and a single Keycloak login in front of UIs that have no login of their
own (or a weak one).

7. Use a domain you own. Point a wildcard record `*.home.example.com` **in AdGuard Home** (DNS rewrites) to the
   Debian VM's LAN or Tailscale IP, not in public DNS. Caddy gets certificates with the **DNS-01** challenge, which
   needs no open port (requires a Caddy build with your DNS provider's module, e.g. `xcaddy build --with
   github.com/caddy-dns/cloudflare`, and an API token limited to that zone).
8. In Keycloak (realm `home`) add a confidential client `oauth2-proxy` with redirect URI
   `https://auth.home.example.com/oauth2/callback`, and run **oauth2-proxy** next to Caddy with
   `--provider=keycloak-oidc`, the client secret from a file or environment variable, and
   `--cookie-domain=.home.example.com`.
9. Protect a service with `forward_auth` in the `Caddyfile`:

   ```text
   (sso) {
     handle /oauth2/* {
       reverse_proxy oauth2-proxy:4180
     }
     forward_auth oauth2-proxy:4180 {
       uri /oauth2/auth
       copy_headers X-Auth-Request-User X-Auth-Request-Email
       @unauthorized status 401
       handle_response @unauthorized {
         redir * /oauth2/start?rd={scheme}://{host}{uri}
       }
     }
   }

   z2m.home.example.com {
     import sso
     reverse_proxy 192.168.1.11:8080
   }

   ha.home.example.com {
     # Home Assistant has its own login with MFA; no SSO in front, so its mobile app keeps working.
     reverse_proxy 192.168.1.11:8123
   }
   ```

10. Bind Caddy only to the LAN and Tailscale interfaces, and keep **no** port forwarding on the router.

> [!NOTE]
> Recommendation: level 2 (`tailscale serve`) covers the goal "every UI from the phone, securely" with no extra
> software. Level 3 is worth it if you want custom names, Keycloak in front of UIs without their own login, or to
> move Home HQ behind the same proxy later. Home Assistant has no built-in OIDC login; keep its own login with MFA.

## Verify

- [ ] Every service in Home HQ's services list shows as healthy and opens in a new tab.
- [ ] On the phone over mobile data (Tailscale on), each `https://` link opens without a certificate warning.
- [ ] With Tailscale off on the phone, none of them load.
- [ ] (Level 3) Opening `https://z2m.home.example.com` in a private window redirects to the Keycloak login.
