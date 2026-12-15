<!-- category: Access -->
# Phone access over Tailscale

## Why

You want Home HQ on the phone over mobile data. The safe way: the phone joins your tailnet, Home HQ stays bound
to the PC's localhost, and `tailscale serve` puts HTTPS in front of it. Nothing is reachable from the internet.
HTTPS is also required: Keycloak's login library only works in a secure context, which plain `http://` on a LAN
or Tailscale IP is not.

## Steps

### On the Windows PC

1. Install Tailscale on the PC and sign in (see [Tailscale, securely](03-tailscale.md) for MagicDNS, HTTPS
   certificates and the policy). Note the PC's name, e.g. `homepc.<tailnet>.ts.net` (`tailscale status`).
2. Publish Home HQ and Keycloak on the tailnet with HTTPS, both still listening on `127.0.0.1`:

   ```powershell
   tailscale serve --bg --https=443  http://127.0.0.1:8088
   tailscale serve --bg --https=8443 http://127.0.0.1:8080
   tailscale serve status
   ```

3. Set the public URLs in `.env` (edit the file; replace the placeholder name). `BIND_ADDRESS` must be set
   explicitly, because `start.ps1` otherwise listens on all interfaces when the URLs aren't `localhost`:

   ```text
   DASHBOARD_URL=https://homepc.<tailnet>.ts.net
   KEYCLOAK_PUBLIC_URL=https://homepc.<tailnet>.ts.net:8443
   BIND_ADDRESS=127.0.0.1
   ```

4. Restart Home HQ: `.\stop.ps1` then `.\start.ps1`. Keycloak now uses `KEYCLOAK_PUBLIC_URL` as its hostname, so
   tokens carry the HTTPS issuer the API expects. With Docker, `docker compose up -d` does the same.

### In Keycloak

5. Open the admin console at `https://homepc.<tailnet>.ts.net:8443/admin/` (after step 4 Keycloak redirects
   there), realm **home** → Clients → **home-dashboard** → Settings:
   - **Valid redirect URIs**: add `https://homepc.<tailnet>.ts.net/*` (keep the `localhost` entries for use on
     the PC).
   - **Valid post logout redirect URIs**: `+`.
   - **Web origins**: `+` (same as the redirect URIs).
   - **Root URL** and **Home URL**: `https://homepc.<tailnet>.ts.net`.

   `DASHBOARD_URL` is only read when the realm is first imported, so this step is needed on an existing setup.
6. Realm settings → **General → Require SSL**: "external requests" (the default) is right: the PC itself uses
   `localhost`, everything else arrives over HTTPS through Tailscale.
7. Give your Keycloak user a second factor: Authentication → Required actions → enable **Configure OTP**, then
   Users → your user → Required user actions → Configure OTP. The phone then needs password + OTP once per
   session.

### On the phone

8. Install Tailscale from the App Store / Play Store, sign in with the same identity provider, approve the
   device in the admin console (and sign it if Tailnet Lock is on).
9. Open `https://homepc.<tailnet>.ts.net` in the browser, sign in, then **Add to Home Screen**.
10. Optional: in the Tailscale app enable **VPN On Demand** (iOS) or **Always-on VPN** (Android settings) so
    Home HQ opens without first toggling Tailscale.

## What not to do

> [!CAUTION]
> - **No port forwarding** of 8088, 8080, 443 or anything else on the router.
> - **No Tailscale Funnel**: it publishes the service to the whole internet.
> - **No `BIND_ADDRESS=0.0.0.0`** for this: the PC's ports would be open to the whole LAN, including the guest
>   network's neighbours if isolation fails.
> - **No exit node or subnet router** just for this; the phone only needs the PC.
> - Don't save the Keycloak password in a browser on a shared device, and don't disable key expiry on the phone.

## Verify

- [ ] On mobile data with Tailscale on, `https://homepc.<tailnet>.ts.net` shows the Keycloak login, then Home HQ.
- [ ] With Tailscale off, the address does not load.
- [ ] On the PC, `netstat -an | findstr ":8088 :8080"` shows `127.0.0.1` only, not `0.0.0.0`.
- [ ] `tailscale funnel status` lists nothing.
- [ ] Signing out on the phone returns to the login page; signing in again asks for the OTP.
