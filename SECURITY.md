# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub: open the **Security** tab of this repository and choose **Report a vulnerability** (a private security advisory). Don't open a public issue or pull request for it.

Include the version, how you run TypeDaemon (add-on or Docker), and steps to reproduce. I'll acknowledge the report and work with you on a fix and a disclosure date.

## Supported versions

Only the latest release gets security fixes.

## What's in scope

TypeDaemon runs your own code with access to your Home Assistant, so anything that lets an untrusted party run code or read secrets matters. Areas worth knowing about:

- **SSH server (port 7722).** Used by the `td` CLI. It accepts key logins only, as `root`, with the key in `.typedaemon/connection_key`. Whoever can read that file has full access to the container, so keep the config directory private. The add-on leaves the port unpublished unless you set a host port.
- **tailcat address.** With tailcat enabled, the tunnel address in `.typedaemon/connection_params` (`TD_TAILCAT_ADDR`) is a secret. It isn't a credential on its own, but anyone holding it can reach the SSH server.
- **Supervisor API.** The add-on has read-only access to the Supervisor's `info` endpoints (host network addresses, versions, other add-ons' info), used to tell `td` the host's IP. App code runs in the same container and can read them too.
- **HTTP plugin.** It serves app routes on port 9000 (published by the add-on) with no authentication of its own. Apps are responsible for authenticating their routes.
- **Dashboard.** Served on port 8099. By default it only accepts requests through the Supervisor ingress proxy. When you set `dashboard.token` for direct access, anyone with the token has full control of your apps.
- **Home Assistant token.** The long-lived access token for standalone installs lives in the config file. Don't commit it or share logs and configs that contain it. Under the add-on, the Supervisor token is used instead.

Problems in apps you write yourself, or in your Home Assistant, MQTT broker or network setup, are out of scope.
