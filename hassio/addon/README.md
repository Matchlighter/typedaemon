# TypeDaemon Add-on

Write Home Assistant automations, services, and entities in TypeScript. TypeDaemon runs your apps in a managed Node.js environment next to Home Assistant, with an admin dashboard in the sidebar and a `td` CLI for editing and debugging from your own machine.

- Apps are TypeScript classes: they can react to HA state, expose HA actions and entities, serve HTTP, and talk to MQTT.
- Apps live in `/config/typedaemon` (use the Samba or SSH add-on, or `td`, to edit them) and reload when files change.
- The admin dashboard is available through the Home Assistant sidebar (ingress).

The `mqtt` API, and entities when the TypeDaemon integration isn't set up in Home Assistant, need an MQTT broker, such as the Mosquitto broker add-on, with Home Assistant's MQTT integration set up.

Other features (custom actions, camera streams, entities over the integration) need the TypeDaemon companion integration. Install it from the [Marketplace](https://github.com/Matchlighter/typedaemon#companion-integration).

See the add-on's Documentation tab for installation and options, and the [TypeDaemon repository](https://github.com/Matchlighter/typedaemon) for guides and the API reference.
