<!-- category: Network and security -->
# Tailscale, securely

## Why

Tailscale lets your phone and laptops reach Home HQ and the other UIs from anywhere without opening a single
port on the router. It is a good choice for a home, but "it's a VPN" is not a security model. This guide says
what Tailscale protects, what it doesn't, and how to lock it down.

## Threat model, honestly

| Risk | How likely | What protects you |
| --- | --- | --- |
| Someone on the internet scans your home | Constant | Nothing listens on the internet: no port forwarding, Tailscale connects outbound |
| Someone reads your traffic (café Wi-Fi, mobile network, Tailscale relays) | Low | WireGuard end-to-end encryption. DERP relays only see encrypted packets |
| Tailscale (the company) sees what you do | — | It sees **metadata**: device names, OS, IPs, who connects to whom and when. Not your traffic |
| Tailscale's coordination server is compromised and adds a rogue device | Very low | **Tailnet Lock**: new devices need a signature from one of your trusted devices |
| Your identity provider account (Google, Microsoft, GitHub…) is taken over | Medium | MFA (passkey or security key) on that account, device approval |
| **A phone or laptop is stolen, or malware runs on it** | **Highest** | Screen lock, key expiry, least-privilege policy, removing the device at once |

The last row is the one that matters most: whoever holds an unlocked device that is in your tailnet is "you".
The policy below makes sure a lost phone can reach Home HQ (which still asks for a Keycloak login) and nothing
else.

## Steps

### Account and devices

1. Protect the identity provider you sign in to Tailscale with: a passkey or hardware key, or at least an
   authenticator app. No SMS codes if you can avoid them.
2. In the admin console (login.tailscale.com) → **Settings → Device management**, turn on **Device approval**:
   new devices wait until you approve them.
3. Keep **key expiry** on (default 180 days) for phones and laptops. Re-authenticating twice a year is the price
   for a stolen device dropping out on its own.
4. Install Tailscale on the Windows PC (`winget install Tailscale.Tailscale`) and the phone (App Store / Play
   Store). Give devices neutral names (`homepc`, `phone-1`), not people's names: see the note on certificates.
5. On servers (ThinkPad host, Pi, later the Debian VM), join with a **tag** instead of your user, for example
   `sudo tailscale up --advertise-tags=tag:server`. Tagged devices belong to the tailnet, not to you, and have key
   expiry turned off by default, which is what you want for servers and only for them.
6. Turn on **MagicDNS** and **HTTPS certificates** (admin console → DNS). This gives every device a name like
   `homepc.<tailnet>.ts.net` and lets `tailscale serve` use a real certificate.

> [!IMPORTANT]
> HTTPS certificates are logged in public Certificate Transparency logs. Anyone can see the names
> `homepc.<tailnet>.ts.net` exist (not your IPs or content). Use neutral machine names and pick a random tailnet
> name in **Settings → General** before enabling HTTPS.

### Policy (who may reach what)

7. Open **Access controls** in the admin console and replace the default "everyone can reach everything" policy
   with a least-privilege one, starting from the example below. Replace the placeholder email and IP.
8. Use the policy's **tests** section: the admin console refuses to save a policy whose tests fail.
9. Enable **Tailnet Lock** (Settings → Tailnet Lock) once your devices are in: run `tailscale lock init` on a
   trusted device as the console guides you, with two signing devices (for example the Windows PC and the
   ThinkPad host). Store the disablement secrets it prints in your password manager, not in this repo.
   From then on, every new device must be signed with `tailscale lock sign` on a signing device.

### Features to keep off unless needed

10. **No exit node** and **no subnet router** unless you have a concrete need. A subnet router exposes your whole
    LAN (router UI, IoT devices) to every tailnet device the policy allows.
11. **Never use Tailscale Funnel** for Home HQ or Home Assistant. Funnel publishes a service to the whole internet.
    `tailscale serve` (tailnet only) is what you want.
12. Prefer `tailscale serve` over binding services to `0.0.0.0`: the service listens on `127.0.0.1` and only
    Tailscale reaches it, with HTTPS:

    ```powershell
    tailscale serve --bg --https=443 http://127.0.0.1:8088
    tailscale serve status
    ```

### SSH

13. Choose one: **Tailscale SSH** (identity from Tailscale, no keys to manage, `check` mode asks you to
    re-authenticate in the browser) or **plain OpenSSH with keys** over the tailnet. Tailscale SSH is easier; plain
    SSH keeps working if Tailscale's control plane is unavailable. Recommendation: Tailscale SSH with `check` for
    servers, plus plain SSH with keys from the LAN as a fallback.

### When a device is lost

14. Write down the procedure now: admin console → **Machines** → the device → **Remove**. Then sign out of the
    identity provider on that device (Google/Microsoft "sign out of all sessions"), and in Keycloak (Users → your
    user → Sessions → Sign out). Removing it in Tailscale cuts its network access immediately.
15. Phone: screen lock with a PIN of 6+ digits plus biometrics, automatic lock after a short time, and remote wipe
    enabled (Find My / Find My Device).

## Example policy for this home

Grants deny everything that isn't listed. `homehq` is a host alias for the Windows PC's Tailscale IP (find it
with `tailscale ip -4`), so the policy works before Home HQ moves to a tagged server.

```jsonc
{
  "groups": {
    "group:admins": ["you@example.com"],
    "group:family": ["you@example.com"]
  },
  "tagOwners": {
    "tag:server": ["group:admins"],
    "tag:iot":    ["group:admins"]
  },
  "hosts": {
    "homehq": "100.64.0.10"
  },
  "postures": {
    // Optional: tell laptops from phones. Remove if your plan doesn't offer device posture.
    "posture:computer": ["node:os IN ['windows', 'macos', 'linux']"]
  },
  "grants": [
    // Everyone: Home HQ and its Keycloak login over HTTPS, nothing else.
    { "src": ["group:family"], "dst": ["homehq"], "ip": ["tcp:443", "tcp:8443"] },

    // Admins on a computer: web UIs and SSH on servers and the Home HQ PC.
    { "src": ["group:admins"], "srcPosture": ["posture:computer"], "dst": ["tag:server", "homehq"], "ip": ["*"] },

    // Admins on the phone: Home Assistant's UI as well.
    { "src": ["group:admins"], "dst": ["tag:server"], "ip": ["tcp:443", "tcp:8123"] },

    // Home HQ (on the PC) may call Home Assistant's API and check that server UIs are up.
    { "src": ["homehq"], "dst": ["tag:server"], "ip": ["tcp:443", "tcp:8123"] }

    // tag:iot gets no grants: such devices can be reached from nothing and reach nothing.
  ],
  "ssh": [
    {
      "action": "check",
      "src": ["group:admins"],
      "dst": ["tag:server"],
      "users": ["autogroup:nonroot"],
      "checkPeriod": "12h"
    }
  ],
  "tests": [
    { "src": "you@example.com", "accept": ["homehq:443"] },
    { "src": "tag:iot", "deny": ["homehq:443", "tag:server:22"] }
  ]
}
```

> [!NOTE]
> Grants, `hosts`, `postures`/`srcPosture` and `ssh` check mode are documented in Tailscale's policy syntax
> reference (tailscale.com/docs). Device posture conditions may depend on your plan; if the console rejects the
> `postures` block, drop it and the `srcPosture` line. With only one admin, `group:admins` and `group:family`
> are the same person; add family members to `group:family` only.

## Headscale (self-hosted coordination)

Headscale is an open-source replacement for Tailscale's coordination server; the official Tailscale apps can
use it. Trade-offs:

- **Pro:** device list, keys and metadata stay on your server. No account at Tailscale.
- **Con:** the Headscale server must be reachable from the internet (a VPS or a forwarded port with TLS), which
  is exactly the exposed surface you avoid otherwise. You patch it, back it up and monitor it.
- **Con:** fewer features (no Tailnet Lock, no admin console, policy support is a subset), and phone setup is
  more fiddly.

Recommendation: stay with hosted Tailscale plus Tailnet Lock. Tailnet Lock removes the main reason to self-host
(trusting the coordination server with adding devices) without running an internet-facing service.

## Verify

- [ ] Admin console → Machines lists only your devices, servers show a `tag:server` badge and "Expiry disabled".
- [ ] Device approval and Tailnet Lock show as enabled.
- [ ] From the phone, `https://homepc.<tailnet>.ts.net` opens Home HQ; `http://homepc:3389` or SSH to a server
      does not connect.
- [ ] The policy's tests pass (the console saves the policy without errors).
- [ ] `tailscale serve status` shows only the services you meant, and `tailscale funnel status` shows nothing.
- [ ] The lost-device procedure is written down where you'll find it without the lost device.
