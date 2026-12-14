<img src="icon/typedaemon-o3-upright-bg.svg" width="96" align="right" alt="">

# TypeDaemon

Write Home Assistant automations as typed TypeScript. Similar in principle to AppDaemon, with JavaScript/TypeScript instead of Python.

TypeDaemon runs your apps, reloads them when code or config changes, and keeps them connected to Home Assistant and MQTT. See the [example app](skel/applications/full_app/index.ts) for the flavor of the API.

Docs: <https://matchlighter.github.io/typedaemon/> ([guides](https://matchlighter.github.io/typedaemon/guides/getting-started), [API reference](https://matchlighter.github.io/typedaemon/api/)).

![Dashboard overview](docs/guides/dashboard/overview.png)

## What's in it

- Typed Home Assistant API: read states, call services and subscribe to changes, with entity IDs typed from your own instance. See [Home Assistant](https://matchlighter.github.io/typedaemon/guides/home-assistant).
- Entities over MQTT: expose sensors, switches, buttons, cameras and more as decorated class members. TypeDaemon removes them when an app stops declaring them. See [Entities](https://matchlighter.github.io/typedaemon/guides/entities) and [MQTT and HTTP](https://matchlighter.github.io/typedaemon/guides/mqtt-and-http).
- Schedules: time-of-day, sunrise/sunset, interval and limited cron schedules. See [Schedules](https://matchlighter.github.io/typedaemon/guides/schedules).
- Resumable scripts: `@resumable` methods keep their state across restarts. See [Resumable](https://matchlighter.github.io/typedaemon/guides/resumable).
- HTTP: register webhooks and HTTP handlers from apps. See [MQTT and HTTP](https://matchlighter.github.io/typedaemon/guides/mqtt-and-http#http).
- Config imports: split config across files and import one from another. See [Apps and config](https://matchlighter.github.io/typedaemon/guides/apps-and-config).
- Admin dashboard: live view of apps, entities, plugins, storage and logs, with restart and cleanup actions. See [Admin dashboard](https://matchlighter.github.io/typedaemon/guides/dashboard).
- CLI: `./td` runs commands in the container from your config directory. See [CLI and SSH](https://matchlighter.github.io/typedaemon/guides/cli).

![Apps page](docs/guides/dashboard/apps.png)

## Stability

TypeDaemon follows semver in the 0.x series. Breaking changes can land in any minor release (0.x to 0.y) and are called out in the changelog. Patch releases don't break things. Pin a minor version if you don't want surprises.

## Installation

### Home Assistant add-on (recommended)
1. Add the https://github.com/Matchlighter/typedaemon#hassio repository by:
    1. Navigating to Home Assistant Settings > Addons > Add-on Store
    2. Access the kebab menu in the upper right, and select "Repositories"
    3. Paste `https://github.com/Matchlighter/typedaemon#hassio` in the "Add" field, then click "ADD".
2. Reload the page
3. Find the TypeDaemon section and select the TypeDaemon addon
4. Install it

On first start TypeDaemon creates a template config at `/config/typedaemon`. Open it in your editor (Studio Code Server works well) and see [Getting started](https://matchlighter.github.io/typedaemon/guides/getting-started).

### Docker / Compose
Not supported or tested as an install method. The add-on is the only supported setup. The image (`ghcr.io/matchlighter/typedaemon`) reads its config directory from `TYPEDAEMON_CONFIG` (`/config` in the image) and creates a template config there, so running it standalone may work if you supply the Home Assistant URL and token and the MQTT details in the config yourself. There is no maintained compose file. See [Getting started](https://matchlighter.github.io/typedaemon/guides/getting-started#docker). A PR documenting a working setup is welcome.

### Companion integration
Custom Actions and stream cameras need the companion integration. Install it via [HACS](https://hacs.xyz) (custom repository `https://github.com/Matchlighter/typedaemon`, type *Integration*), restart Home Assistant, then add TypeDaemon under Settings > Devices & Services. Details in [Home Assistant](https://matchlighter.github.io/typedaemon/guides/home-assistant#companion-integration).

### Edge builds
The edge add-on is built from `master` and does not auto-update. See [CLI and SSH](https://matchlighter.github.io/typedaemon/guides/cli#edge-builds).

## LICENSE
TypeDaemon is licensed under the AGPLv3, with an additional permission ([LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md)): your own apps and config that use TypeDaemon only through its public API can be licensed however you like. Changes to TypeDaemon itself (including `@resumable`) stay AGPLv3. See the [license FAQ](https://matchlighter.github.io/typedaemon/license) for details. Not legal advice.
