# MQTT & HTTP plugins

Besides Home Assistant, TypeDaemon ships two plugins. **MQTT** talks to your broker; it also carries the [entities](./entities) your apps create. **HTTP** lets apps serve their own HTTP endpoints.

```ts
plugins: {
    mqtt: {
        type: "mqtt",
        // Only needed outside the add-on:
        // host: "mqtt.lan",
        // port: 1883,
        // username: "",
        // password: "",
    },
    http: { type: "http" },
},
```

As an add-on, TypeDaemon gets the broker details from the Supervisor (the Mosquitto add-on). The API exports are [`mqtt`](/api/variables/_td.mqtt) and [`http`](/api/variables/_td.http).

## MQTT

```ts
import { Application, lifecycle, mqtt } from "@td";

export default class Bridge extends Application {
    // Payloads are JSON-parsed when they look like JSON
    @mqtt.subscribe("zigbee2mqtt/office_button")
    button(topic: string, payload: any) {
        if (payload.action == "single") mqtt.publish("zigbee2mqtt/office_lamp/set", { state: "TOGGLE" });
    }

    // Wildcards work; format: false keeps the raw string
    @mqtt.subscribe("tele/+/LWT", { qos: 0, format: false })
    lwt(topic: string, payload: string) {
        console.log(topic.split("/")[1], payload);
    }

    // Published again whenever the value changes
    @mqtt.published("home/office/occupied", { retain: true })
    accessor occupied = false;

    @lifecycle.on_started
    started() {
        const unsubscribe = mqtt.subscribe("home/+/temperature", (topic, payload) => {
            console.log(topic, payload);
        });
        mqtt.publish(`${mqtt.application_topic}/hello`, "world");
    }
}
```

- `mqtt.subscribe(topic, options?, callback?)` works as a decorator or with a callback, and accepts `+` and `#` wildcards. Payloads are parsed as JSON when possible. Use `format: "json"` to require JSON, or `format: false` for the raw string. The other options are passed to the MQTT client, which currently requires `qos` whenever you pass options.
- `mqtt.publish(topic, message, options?)` sends a string, number or object; objects are sent as JSON.
- `@mqtt.published(topic)` on a getter or accessor publishes the value whenever it changes. On a getter it works like a MobX `computed`.
- `mqtt.application_topic` is a topic prefix reserved for the app (`td/applications/<app uuid>`), and `mqtt.system_topic` is TypeDaemon's own prefix. Set `system_topic` in the plugin config to change `td`.

Each app has its own connection to the broker, which is closed with all its subscriptions when the app stops.

## HTTP

With the `http` plugin configured, apps can serve requests. TypeDaemon uses [Express](https://expressjs.com/) under the hood, so handlers receive Express `req` and `res` objects, and JSON request bodies are parsed for you.

```ts
import { Application, http, lifecycle } from "@td";
import type { Request, Response } from "express";

export default class Bridge extends Application {
    @lifecycle.on_started
    started() {
        http.handle.get("/status")((req, res) => {
            res.json({ ok: true });
        });
        http.serve_static("/files", "./public");
    }

    @http.handle.post("/occupied")
    set_occupied(req: Request, res: Response) {
        console.log(req.body.occupied);
        res.sendStatus(204);
    }
}
```

- `http.handle.get(path)`, `.post`, `.put`, `.delete`, `.head`, `.options` and `.all` register a route, as a decorator or with a callback. `http.handle("GET", path)` takes the method as a string.
- `http.serve_static(prefix, directory)` serves files from a directory relative to the app's source.

### Websockets

`http.ws(path)` accepts websocket connections on `path`, as a decorator or with a callback. The handler receives a [`ws`](https://github.com/websockets/ws) `WebSocket` and the upgrade request. The request is an Express request, as HTTP handlers get: `req.params` holds the path params, and `req.query`, `req.path` and `req.get(header)` work as usual.

```ts
import { Application, http } from "@td";
import type { WebSocketRequest } from "@td";
import type { WebSocket } from "ws";

export default class Bridge extends Application {
    @http.ws("/rooms/:room")
    join(socket: WebSocket, req: WebSocketRequest) {
        socket.send(`joined ${req.params.room}`);
        socket.on("message", data => socket.send(`echo ${data}`));
    }
}
```

The socket's listeners run as the app, like its other callbacks. If the handler throws (or its promise rejects), the error goes to the app's log and the socket is closed with code 1011. A listener that throws is handled the same way, after the event's other listeners have run; a throwing `close` listener is only logged, since the socket is already closing. Upgrades on a path with no `ws` route are refused with a 404. The socket is served at `ws://<host>:9000/app/<app uuid>/rooms/<room>`.

The plugin listens on port **9000** by default (`port` in the plugin config changes it), and each app's routes live under `/app/<app uuid>/`. The routes above are served at `http://<host>:9000/app/bridge/status` and so on. The add-on publishes port 9000 on the host, so with the add-on keep the default (a different port is not published). The dashboard is not served by this plugin, so its ingress is unaffected. The app's **HTTP** tab in the [dashboard](./dashboard) lists its routes, static mounts and websockets with copyable URLs.

Routes are removed when the app stops, and open connections to it are closed. Its websockets are closed cleanly with code 1001 ("going away"); a client that does not answer the close within about 2 seconds is disconnected. A port change or shutdown closes every open websocket the same way.

`http.fetch` is the standard `fetch`, for making requests of your own.

To add a plugin type of your own, see [Writing plugins](./plugins).
