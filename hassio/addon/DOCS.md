# TypeDaemon Add-on
## Installation

The installation of this add-on is pretty straightforward and not different in comparison to installing any other Home Assistant add-on.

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

An MQTT broker is needed for the `mqtt` API and for entities that use MQTT: by default every `ha.entity.*` entity is created through MQTT discovery, and snapshot cameras always are. Set the HA plugin's `entities` option to `integration` to create entities through the TypeDaemon integration instead; MQTT is then only needed by snapshot cameras and the `mqtt` API. Install the Mosquitto broker add-on and set up Home Assistant's MQTT integration; this add-on picks up the broker from the Supervisor. Reading state, calling services, helpers (`ha.input.*`), custom actions and stream cameras work without it.

## Companion integration

Custom actions and stream cameras, and entities if you set `entities: integration`, need the TypeDaemon integration in Home Assistant (Home Assistant 2024.6 or newer). Install it with the Marketplace: add `https://github.com/Matchlighter/typedaemon` as a custom repository of type *Integration*, download *TypeDaemon*, restart Home Assistant, then add it under Settings > Devices & Services.
