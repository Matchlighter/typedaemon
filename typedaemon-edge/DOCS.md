# TypeDaemon Add-on
## Installation

The installation of this add-on is pretty straightforward and not different in comparison to installing any other Home Assistant add-on.

[![Open the TypeDaemon add-on in your Home Assistant](https://my.home-assistant.io/badges/supervisor_app.svg)](https://my.home-assistant.io/redirect/supervisor_app/?app=3c8781c6_typedaemon&repository_url=https%3A%2F%2Fgithub.com%2FMatchlighter%2Ftypedaemon%23hassio)

The button offers to add the TypeDaemon repository, then opens the add-on so you can install it. To do it by hand instead:

1. Add the https://github.com/Matchlighter/typedaemon#hassio repository by:
    1. Navigating to Home Assistant Settings > Addons > Add-on Store
    2. Access the kebab menu in the upper right, and select "Repositories"
    3. Paste `https://github.com/Matchlighter/typedaemon#hassio` in the "Add" field, then click "ADD".
2. Reload the page
3. Find the TypeDaemon section and select the TypeDaemon addon
4. Install it

After the first start, TypeDaemon creates its config directory at `/config/typedaemon` (visible as `typedaemon/` in your Home Assistant config share) with a starter `typedaemon_config.ts` and example apps in `applications/`. Open the **TypeDaemon** panel in the sidebar for the admin dashboard.

For the Home Assistant connection, add a `home_assistant` plugin to `typedaemon_config.ts`. See the [Home Assistant guide](https://github.com/Matchlighter/typedaemon/blob/master/docs/guides/home-assistant.md).

## Configuration

**Note**: _Remember to restart the add-on when the configuration is changed._

Example add-on configuration:

```json
{
  "tailcat": false
}
```

### Option: `tailcat`

Reach TypeDaemon's SSH server (used by `td` and remote development) through a [tailcat](https://github.com/tailscale/tailcat) tunnel, with no open port. Restart the add-on after changing. The tailcat address is written to `typedaemon/.typedaemon/connection_params`; anyone with it can reach SSH (the login key is still required), so keep it private.

## Network

| Port | Default host port | Purpose |
| --- | --- | --- |
| `9000/tcp` | `9000` | The `http` plugin: HTTP routes and API served by your apps. |
| `7722/tcp` | disabled | SSH, for the `td` CLI and remote development. Set a host port in the add-on's Network section to reach it directly; `td` then connects to the host's LAN IP on that port (set `TD_SSH_HOST=host:port` to override). |

The admin dashboard listens on port `8099` and is only reachable through Home Assistant's ingress proxy unless you set `dashboard.token` in your TypeDaemon config.

## MQTT

An MQTT broker is needed for the `mqtt` API and for entities that use MQTT: by default every `ha.entity.*` entity is created through MQTT discovery. Set the HA plugin's `entities` option to `integration` to create entities through the TypeDaemon integration instead; MQTT is then only needed by the `mqtt` API. Install the [Mosquitto broker add-on](https://my.home-assistant.io/redirect/supervisor_app/?app=core_mosquitto) and set up Home Assistant's [MQTT integration](https://my.home-assistant.io/redirect/config_flow_start/?domain=mqtt); this add-on picks up the broker from the Supervisor. Reading state, calling services, helpers (`ha.input.*`), custom actions and camera streams work without it.

## Companion integration

Custom actions and camera streams, and entities if you set `entities: integration`, need the TypeDaemon integration in Home Assistant (Home Assistant 2025.4 or newer).

1. Download *TypeDaemon* from the Marketplace:

   [![Open TypeDaemon in your Home Assistant Marketplace](https://my.home-assistant.io/badges/marketplace_repository.svg)](https://my.home-assistant.io/redirect/marketplace_repository/?owner=Matchlighter&repository=typedaemon&category=integration)

   Or add it there by hand: open the menu, choose **Custom repositories**, and add `https://github.com/Matchlighter/typedaemon` as type *Integration*.
2. Restart Home Assistant.
3. Add the integration (also under **Settings > Devices & Services > Add Integration**):

   [![Add the TypeDaemon integration to your Home Assistant](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=typedaemon)
