<img src="icon/typedaemon-o3-upright-bg.svg" width="96" align="right" alt="">

# TypeDaemon

Write Home Assistant automations as typed TypeScript. Similar in principle to AppDaemon, with JavaScript/TypeScript instead of Python.

TypeDaemon runs your apps, reloads them when code or config changes, and keeps them connected to Home Assistant and MQTT. See the [example app](skel/applications/full_app/index.ts) for the flavor of the API.

Docs: <https://matchlighter.github.io/typedaemon/> ([guides](https://matchlighter.github.io/typedaemon/guides/getting-started), [API reference](https://matchlighter.github.io/typedaemon/api/)).

![Dashboard overview](docs/guides/dashboard/overview.png)

## What's in it

- Typed Home Assistant API: read states, call services and subscribe to changes, with entity IDs typed from your own instance. See [Home Assistant](https://matchlighter.github.io/typedaemon/guides/home-assistant).
- Entities over MQTT or the companion integration: expose sensors, switches, buttons, cameras and more as decorated class members. TypeDaemon removes them when an app stops declaring them. See [Entities](https://matchlighter.github.io/typedaemon/guides/entities) and [MQTT and HTTP](https://matchlighter.github.io/typedaemon/guides/mqtt-and-http).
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

### Home Assistant add-on/app
[![Open the TypeDaemon add-on in your Home Assistant](https://my.home-assistant.io/badges/supervisor_app.svg)](https://my.home-assistant.io/redirect/supervisor_app/?app=3c8781c6_typedaemon&repository_url=https%3A%2F%2Fgithub.com%2FMatchlighter%2Ftypedaemon%23hassio)

The button offers to add the TypeDaemon repository, then opens the add-on so you can install it. To do it by hand instead:

1. Add the https://github.com/Matchlighter/typedaemon#hassio repository by:
    1. Navigating to Home Assistant Settings > Addons > Add-on Store
    2. Access the kebab menu in the upper right, and select "Repositories"
    3. Paste `https://github.com/Matchlighter/typedaemon#hassio` in the "Add" field, then click "ADD".
2. Reload the page
3. Find the TypeDaemon section and select the TypeDaemon addon
4. Install it

On first start TypeDaemon creates a template config at `/config/typedaemon`. Open it in your editor (Studio Code Server works well) and see [Getting started](https://matchlighter.github.io/typedaemon/guides/getting-started).

### MQTT
An MQTT broker is needed for the `mqtt` API and for entities that use MQTT: by default every `ha.entity.*` entity is created through MQTT discovery. Set the HA plugin's `entities` option to `integration` to create entities through the TypeDaemon integration instead; MQTT is then only needed by the `mqtt` API. Install the [Mosquitto broker add-on](https://my.home-assistant.io/redirect/supervisor_app/?app=core_mosquitto) and set up Home Assistant's [MQTT integration](https://my.home-assistant.io/redirect/config_flow_start/?domain=mqtt); the TypeDaemon add-on picks up the broker from the Supervisor. Reading state, calling services, helpers (`ha.input.*`), custom actions and camera streams work without it. See [MQTT and HTTP](https://matchlighter.github.io/typedaemon/guides/mqtt-and-http).

### Companion integration
Custom Actions and camera streams need the companion integration, as do entities if you set `entities: integration`.

1. Download *TypeDaemon* from the Marketplace:

   [![Open TypeDaemon in your Home Assistant Marketplace](https://my.home-assistant.io/badges/marketplace_repository.svg)](https://my.home-assistant.io/redirect/marketplace_repository/?owner=Matchlighter&repository=typedaemon&category=integration)

   Or add it there by hand: open the menu, choose **Custom repositories**, and add `https://github.com/Matchlighter/typedaemon` as type *Integration*.
2. Restart Home Assistant.
3. Add the integration (also under **Settings > Devices & Services > Add Integration**):

   [![Add the TypeDaemon integration to your Home Assistant](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=typedaemon)

Details in [Companion Integration](https://matchlighter.github.io/typedaemon/guides/home-assistant#companion-integration).

## Where thar be dragons

### Edge builds
The edge add-on is built from `master` and does not auto-update. See [CLI and SSH](https://matchlighter.github.io/typedaemon/guides/cli#edge-builds).

### LLM Usage
TypeDaemon is primarily human-developed, now with some support from LLMs. With 2 exceptions, everything was either written by me or reviewed, comprehended, and approved by me.

The two exceptions:
- The Web Dashboard - it was collaboratively designed using an LLM, but then implemented via an LLM. I have been using it almost since it was finished. It admittedly bares some of the classic signs of LLM-based development, but it also probably wouldn't exist at all at this stage otherwise.
- The guides - First, Sorry. Second, I'm a Software Engineer - being at odds with non-code documentation comes with the territory! Joking aside, the API docs and code comments were written by me, and these were intended to be the primary documentation. The guides on the other hand were LLM generated with reference to 1) my basic README and documentation, 2) my example apps, and 3) my complete set of live apps. I've reviewed them at a high level, but have not picked through them. They seem reasonable, but there are most likely some misses; I apologize and will fix as observed.

I'd jump at any respectfully-handled (see [CONTRIBUTING.md](CONTRIBUTING.md)) contributions tightening either of these.

## LICENSE
TypeDaemon is licensed under the AGPLv3, with an additional permission ([LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md)): your own apps and config that use TypeDaemon only through its public API can be licensed however you like. Changes to TypeDaemon itself (including `@resumable`) stay AGPLv3. See the [license FAQ](https://matchlighter.github.io/typedaemon/license) for details. Not legal advice.
