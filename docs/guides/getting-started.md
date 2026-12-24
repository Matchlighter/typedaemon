# Getting started

TypeDaemon runs automation apps written in TypeScript alongside Home Assistant. You write an app as a class or a plain module and list it in a config file. TypeDaemon runs it, restarts it when its code or config changes, and keeps it connected to Home Assistant and MQTT.

## Install

### Home Assistant add-on (recommended)

[![Open the TypeDaemon add-on in your Home Assistant](https://my.home-assistant.io/badges/supervisor_app.svg)](https://my.home-assistant.io/redirect/supervisor_app/?app=3c8781c6_typedaemon&repository_url=https%3A%2F%2Fgithub.com%2FMatchlighter%2Ftypedaemon%23hassio)

The button offers to add the TypeDaemon repository, then opens the add-on so you can install it. To do it by hand instead:

1. In Home Assistant, go to **Settings > Add-ons > Add-on Store**.
2. Open the menu in the top right, pick **Repositories**, and add `https://github.com/Matchlighter/typedaemon#hassio`.
3. Reload the page, and open the **TypeDaemon** add-on.
4. Install it.

Then start the add-on.

On first start TypeDaemon creates its config directory at `/config/typedaemon` (the `typedaemon/` folder in your HA config) with an example config and example apps. The add-on finds Home Assistant and the Mosquitto broker add-on through the Supervisor, so you don't need to enter URLs or tokens.

An MQTT broker is needed for the `mqtt` API and for entities that use MQTT: when MQTT is set up, every `ha.entity.*` entity is created through MQTT discovery by default. Set the HA plugin's `entities` option to `integration` to create entities through the TypeDaemon integration instead; MQTT is then only needed by the `mqtt` API. Without MQTT, entities use the integration if it's set up. A future release will make the integration the default when it's set up. Install the [Mosquitto broker add-on](https://my.home-assistant.io/redirect/supervisor_app/?app=core_mosquitto) and set up Home Assistant's [MQTT integration](https://my.home-assistant.io/redirect/config_flow_start/?domain=mqtt) before you start TypeDaemon. Reading state, calling services, helpers (`ha.input.*`), custom actions and camera streams (which use the integration) work without it. See [Entities](./entities#entity-backends) and [MQTT & HTTP](./mqtt-and-http).

A few features also need the TypeDaemon companion integration in Home Assistant. See [Companion Integration](./home-assistant#companion-integration).

### Docker

Running outside the add-on is not supported or tested; the add-on is the only supported setup. It may work: mount a directory at `/config` in the `ghcr.io/matchlighter/typedaemon` image (or point `TYPEDAEMON_CONFIG` elsewhere) and TypeDaemon creates its template config there. You then have to set the Home Assistant `url` and `access_token` and the MQTT connection details in the config yourself. There is no maintained compose file. A PR documenting a working setup is welcome.

## Set up your editor

TypeDaemon's API is documented through TypeScript types and JSDoc, so use an editor with TypeScript support. On a Home Assistant install the [Studio Code Server](https://github.com/hassio-addons/addon-vscode) add-on works well: open the `typedaemon` folder in it. Any VS Code setup that can reach the config directory works too.

TypeDaemon writes a generated `tsconfig.json` and its type definitions into `.typedaemon/` on first start and after each update, so imports from `@td` resolve in the editor. If types look stale, run `./td dev_env` (see [CLI & SSH](./cli)).

With the Home Assistant plugin enabled, TypeDaemon also generates types for your entity IDs, so `ha.states["light.` autocompletes the lights you have.

## The config directory

```
typedaemon/
├── typedaemon_config.ts   # plugins and apps
├── applications/          # your apps (any layout works)
├── tsconfig.json          # extends the generated one; don't edit
├── td                     # CLI wrapper
└── .typedaemon/           # generated files, app state, logs
```

## Your first app

Create `applications/hello.ts`:

```ts
import { Application, ha, lifecycle } from "@td";
import type { HassEntity } from "home-assistant-js-websocket";

export default class Hello extends Application {
    @lifecycle.on_started
    started() {
        console.log("Hello from TypeDaemon");
    }

    @ha.subscribe_state("binary_sensor.front_door")
    async door_changed(new_state: HassEntity) {
        if (new_state?.state == "on") {
            await ha.callService("notify.notify", { message: "Front door opened" });
        }
    }
}
```

Then add it to `apps` in `typedaemon_config.ts`:

```ts
import type { Configuration } from "@td";

export default async function (): Promise<Configuration> {
    return {
        plugins: {
            home_assistant: { type: "home_assistant" },
            mqtt: { type: "mqtt" },
        },
        apps: {
            hello: {
                source: "applications/hello.ts",
            },
        },
    }
}
```

Save, and TypeDaemon starts the app. You don't need to restart the add-on, because config and source changes are picked up as you save. The app's output appears on its **Logs** tab in the [admin dashboard](./dashboard).

## Next steps

- The example apps in your config directory (copied from [`skel/applications`](https://github.com/Matchlighter/typedaemon/tree/master/skel/applications)) show most features. [`full_app/index.ts`](https://github.com/Matchlighter/typedaemon/blob/master/skel/applications/full_app/index.ts) is a good tour.
- [Apps & config](./apps-and-config) covers the config file and how apps are structured.
- [Home Assistant](./home-assistant) covers states, services, events and actions.
- The [API reference](/api/) lists everything exported from `@td`.
