# Setup guides

Step-by-step guides for the home setup around Home HQ. They are shown in Home HQ's **Setup** tab, where each
numbered step and each "Verify" item gets a checkbox (saved in the browser, per guide).

| Guide | Category |
| --- | --- |
| [Planned tech stack and architecture](01-tech-stack.md) | Plan |
| [Router and home network hardening](02-router-hardening.md) | Network and security |
| [Tailscale, securely](03-tailscale.md) | Network and security |
| [Raspberry Pi base setup](04-raspberry-pi.md) | Devices |
| [ThinkPad home server](05-thinkpad-server.md) | Devices |
| [Home Assistant](06-home-assistant.md) | Smart home |
| [Access service web UIs from Home HQ](07-service-access.md) | Access |
| [Phone access over Tailscale](08-phone-access.md) | Access |
| [Backups and recovery](09-backups.md) | Operations |

## Writing a guide

- One file per guide, named `NN-short-name.md`; the number sets the order in the tab.
- First line: `<!-- category: Name -->` (groups the guide in the tab's list). Then a `# Title`.
- Sections: a short **Why**, numbered **Steps**, and **Verify** as a task list (`- [ ] ...`).
- The tab renders a safe subset of Markdown: headings, paragraphs, lists, task lists, code blocks, tables,
  links, blockquotes and callouts (`> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]`).
  No raw HTML, images or Mermaid.
- Ticks are keyed by the text of a step, so rewording a step unticks it.
- Use placeholders only: `192.168.1.x` addresses, `example.com`, `<tailnet>.ts.net`. No real names, addresses,
  emails or secrets: this repository is public.
