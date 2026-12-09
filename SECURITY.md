# Security Policy

## Reporting a vulnerability

Use GitHub private vulnerability reporting. On the repository page, open the Security tab and click "Report a vulnerability". Please do not open a public issue for a security problem.

Include what you found, the steps to reproduce it, and the version or commit. This is a personal project, so replies may take a while. There is no bug bounty.

## Scope

In scope:
- The dashboard server and its REST and WebSocket routes
- The supervisor and task execution
- The channel adapters (Telegram, WhatsApp)
- The install and model-download scripts (`scripts/fetch-models.mjs`)
- The Tauri desktop shell

Out of scope:
- Anything that needs an attacker who already has shell access to your machine
- Behaviour of the agents' own LLM provider
- Vulnerabilities in third-party packages with no ExSecAI-specific impact (report those upstream)
- WhatsApp account bans (see the README)
- Social engineering, and denial of service from a trusted user

## Trust model

ExSecAI is built for one user on a machine they control.

- Agents run with your user's rights. They can read and write files, run shell commands and use a browser. That is the product, not a bug. Do not run it against data or on a machine you cannot afford to expose.
- **Authentication.** Set `DASHBOARD_PASS` (user `DASHBOARD_USER`, default `admin`) and every HTTP request, the `/api/stream` event stream and every WebSocket upgrade needs Basic credentials; there is no loopback exemption. Without it there is no login. Basic auth over plain HTTP sends the password in clear text: use the HTTPS port or a VPN. `/hooks` and the trigger webhook keep their own tokens. **`tailscale serve`/`funnel` and any reverse proxy reach the dashboard from 127.0.0.1, so a loopback bind does not protect it behind one: set `DASHBOARD_PASS` before you put one in front.** The app's own same-box callers (supervisor, tools, `exsecai` CLI) pass the login with a random token the server writes to `CONFIG/.local-token` in the data root at every boot and accepts as the `x-exsecai-local-token` header; treat that file like a password, and send it only to `127.0.0.1`. With no password, a request whose `Host` is not a literal `127.d.d.d` address, `localhost` or `[::1]`, and not a name listed in `EXSECAI_ALLOWED_HOSTS`, gets 403 (DNS rebinding; a name such as `127.example.com` does not count as loopback), unless `EXSECAI_ALLOW_OPEN_NETWORK=1`. `EXSECAI_ALLOWED_HOSTS` is a comma list of extra host names (no port) the dashboard answers to when it has no password, for example `box.tailnet.ts.net`. **Adding a proxy or tailnet name to `EXSECAI_ALLOWED_HOSTS` without `DASHBOARD_PASS` opens the dashboard, with its terminals and agent chat, to everyone who can reach that name.** Set `DASHBOARD_PASS` first. Cross-site WebSocket upgrades and state-changing requests (Origin differs from Host) get 403, and no CORS headers are sent.
- **Network binding.** The server binds IPv4 only and defaults to `127.0.0.1`. `HOST` sets the bind address; when HTTPS certificates load, plain HTTP on port 3001 stays on `127.0.0.1` and HTTPS on 3002 uses `HOST`; `HTTP_HOST` overrides the HTTP address. If any bind address is not loopback, the server refuses to start unless `DASHBOARD_PASS` is set or `EXSECAI_ALLOW_OPEN_NETWORK=1` accepts the risk. `run_dashboard.bat` calls an optional, gitignored `run_dashboard.local.bat` where you set these for your machine.
- Do not expose the dashboard to the internet. If you need remote access, put it behind a VPN or an authenticating proxy.
- Secrets: API keys go in `.env` or the config in your data root. Do not commit them. Channel tokens (Telegram bot token, WhatsApp session in `CONFIG/whatsapp-session`) are stored on disk in the data root.
- Channels are off by default. Use the allow-lists (`allowed_user_ids`) so only you can command the agents.
- Downloaded models are pinned by SHA-256 in `install/models.lock.json`.
