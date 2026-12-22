/**
 * Shared harness for entity domain tests. Import it BEFORE the module under test so the mocks below are registered
 * before the entity code (and its `ha`/`plgmobx`/`appmobx` imports) load.
 */
vi.mock('../../src/plugins', () => ({ ha: {} }));
// The app entities (and `ha.device()`s) are created in: default devices are its built-in ones
vi.mock('../../src/hypervisor/current', () => ({
    current: {
        application: {
            uuid: "app1", id: "app1", options: { human_name: "App Device" },
            logClientMessage: (_level: string, ...args: any[]) => console.error(...args),
        },
    },
}));
vi.mock('../../src/plugins/mobx', async () => {
    const mobx = await vi.importActual<typeof import('mobx')>('mobx');
    return { appmobx: mobx, plgmobx: { reaction: (_app: any, ...args: any[]) => (mobx.reaction as any)(...args) } };
});

import { MqttEntityBackend } from "../../src/plugins/home_assistant/entity_api/backends/mqtt";
import { WebsocketEntityBackend } from "../../src/plugins/home_assistant/entity_api/backends/websocket";
import { HyperWrapper } from "../../src/hypervisor/managed_apps";

/** The fake app's service device (entities' default), as the MQTT backend sends it */
export const APP_DEVICE_MQTT = { name: "App Device", manufacturer: "TypeDaemon", connections: [["td_app", "app1"]], identifiers: ["td-app1"] };
/** The fake app's service device, as the websocket backend sends it */
export const APP_DEVICE_WS = { ...APP_DEVICE_MQTT, entry_type: "service" };

/** Topic prefix of an entity created with id `"uuid:ent1"` */
export const BASE = "td/apps/app1/entities/ent1";

export type Published = { topic: string, payload: any, opts?: any };

/** In-memory entity store with an MQTT backend recording publishes, subscriptions and log messages */
export function fakeStore() {
    const subscriptions: Record<string, (topic: string, payload: any) => void> = {};
    const published: Published[] = [];
    const logs: { level: string, message: string }[] = [];
    const publish = (topic: string, payload: any, opts?: any) => { published.push({ topic, payload, opts }) };
    const backend = new MqttEntityBackend({
        system_topic: "td",
        application_topic: "td/apps/app1",
        api: () => ({
            publish,
            subscribe: (topic: string, cb: any) => {
                subscriptions[topic] = cb;
                return () => { delete subscriptions[topic] };
            },
        }) as any,
        connection: () => ({ publish }) as any,
        log: (level, ...args) => { logs.push({ level, message: args.join(" ") }) },
    });
    const store = {
        plugin: fakePlugin(),
        application: fakeApplication(),
        backend,
        backendFor: (kind: string) => {
            if (kind != backend.kind) throw new Error(`Unknown entity backend '${kind}'`);
            return backend;
        },
    };
    return { store, subscriptions, published, logs };
}

/** Stand-in for the store's `HomeAssistantPlugin` */
export const fakePlugin = () => ({ [HyperWrapper]: { id: "ha" } });

/** The app's persisted storage (the calls the entity API makes), in memory */
export function memoryStorage() {
    const kv: Record<string, any> = {};
    return {
        kv,
        getValue: (k: string) => kv[k],
        setValue: (k: string, v: any) => { kv[k] = v },
        objectSet: (k: string, sub: string, v: any) => {
            kv[k] ??= {};
            if (v === undefined) delete kv[k][sub]; else kv[k][sub] = v;
        },
    };
}

/** Stand-in for the entity's `ApplicationInstance`, with empty persisted storage */
export const fakeApplication = () => ({
    uuid: "app1",
    invoke: (f: (...a: any[]) => any, ...args: any[]) => f(...args),
    persistedStorage: { getValue: (_key: string): any => undefined, objectSet: () => { } },
});

/** Fake `home-assistant-js-websocket` connection recording subscriptions; `emit(i, event)` delivers an event to subscription `i` */
export function fakeWsConnection() {
    const listeners: Record<string, Set<() => void>> = {};
    const subs: { msg: any, options: any, unsubscribed: boolean, callback: (event: any) => void }[] = [];
    const conn = {
        connected: true,
        /** Make the next subscribeMessage fail with HA's error */
        failNext: undefined as undefined | { code: string, message: string },
        subscribeMessage: vi.fn(async (callback: any, msg: any, options?: any) => {
            if (conn.failNext) {
                const err = conn.failNext;
                conn.failNext = undefined;
                throw err;
            }
            const sub = { msg: { ...msg }, options, unsubscribed: false, callback };
            subs.push(sub);
            return async () => { sub.unsubscribed = true };
        }),
        addEventListener: (ev: string, f: () => void) => { (listeners[ev] ||= new Set()).add(f) },
        removeEventListener: (ev: string, f: () => void) => { listeners[ev]?.delete(f) },
        fire: (ev: string) => listeners[ev]?.forEach(f => f()),
        listenerCount: () => Object.values(listeners).reduce((n, s) => n + s.size, 0),
    };
    return { conn, subs };
}

/**
 * In-memory entity store with a websocket backend recording subscriptions, one-shot requests and log messages.
 * `ownerKey`: the instance's owner key the backend sends (none by default)
 */
export function fakeWsStore({ ownerKey }: { ownerKey?: string } = {}) {
    const { conn, subs } = fakeWsConnection();
    const requests: any[] = [];
    const logs: { level: string, message: string }[] = [];
    const backend = new WebsocketEntityBackend({
        connection: () => conn as any,
        request: async (type: string, params: any) => { requests.push({ type, ...params }) },
        log: (level, ...args) => { logs.push({ level, message: args.join(" ") }) },
        ownerKey: () => ownerKey,
    });
    const store = {
        application: fakeApplication(),
        tracked_entities: new Set<any>(),
        backend,
        backendFor: (kind: string) => {
            if (kind != backend.kind) throw new Error(`Unknown entity backend '${kind}'`);
            return backend;
        },
    };
    return { store, conn, subs, requests, logs };
}

/** Bind and register an entity with a fresh websocket store */
export async function wsRegistered(entity: object) {
    const ctx = fakeWsStore();
    (entity as any)._bound_store = ctx.store;
    await (entity as any)._register_in_ha();
    await flush();
    return ctx;
}

/** Let pending promise callbacks (and mobx reactions they trigger) run */
export const flush = () => new Promise(r => setImmediate(r));

/** Bind an entity to a fresh fake store without registering it */
export function bindFakeStore(entity: object) {
    const ctx = fakeStore();
    (entity as any)._bound_store = ctx.store;
    return ctx;
}

/** Bind and register an entity; returns the (latest) discovery payload and a `send(key, payload)` command helper */
export async function discovered(entity: object) {
    const ctx = bindFakeStore(entity);
    await (entity as any)._register_in_ha();
    const discovery = () => {
        const msgs = ctx.published.filter(p => p.topic.startsWith("homeassistant/") && p.topic.endsWith("/config"));
        return JSON.parse(msgs[msgs.length - 1].payload);
    };
    const send = (key: string, payload: any) => {
        const t = key == "command" ? `${BASE}/cmd` : `${BASE}/cmd/${key}`;
        ctx.subscriptions[t](t, payload);
    };
    return { ...ctx, send, discovery, dd: discovery() };
}

/** Last JSON payload published to the entity's state topic */
export const lastState = (published: Published[]) => JSON.parse(published.filter(p => p.topic == `${BASE}/stat`).pop()!.payload);

/** One command from HA as each entity encoding carries it */
export interface EncodedCommand {
    /** MQTT messages, in order: `[command key, payload]` (key as for `send`) */
    mqtt: [key: string, payload: any][];
    /** Websocket service call: `[service, data]` */
    ws: [service: string, data?: Record<string, any>];
}

/** Delivers commands to a registered entity over one encoding; resolves with the errors the encoding reported */
export type EncodingDriver = (cmd: EncodedCommand) => Promise<string[]>;

const errorMessage = (ex: any) => String(ex?.message ?? ex);

/**
 * Register an entity with each backend's fake store. Run domain command tests over both with
 * `describe.each(Object.entries(ENTITY_ENCODINGS))` so both encodings are held to the same `invoke` calls.
 */
export const ENTITY_ENCODINGS: Record<"mqtt" | "websocket", (entity: object) => Promise<EncodingDriver>> = {
    async mqtt(entity) {
        const { send } = await discovered(entity);
        return async ({ mqtt }) => {
            // The (fake) app logs a handler's (async) error with console.error
            const spy = vi.spyOn(console, "error").mockImplementation(() => { });
            try {
                for (const [key, payload] of mqtt) send(key, payload);
                await flush();
                return spy.mock.calls.map(c => errorMessage(c[0]));
            } finally {
                spy.mockRestore();
            }
        };
    },
    async websocket(entity) {
        const ctx = await wsRegistered(entity);
        let n = 0;
        return async ({ ws: [service, data] }) => {
            const call_id = `c${++n}`;
            const spy = vi.spyOn(console, "error").mockImplementation(() => { });
            try {
                ctx.subs[0].callback({ call_id, service, data: data ?? {} });
                await flush();
            } finally {
                spy.mockRestore();
            }
            const reply = ctx.requests.find(r => r.type == "typedaemon/action/response" && r.call_id == call_id);
            if (!reply) throw new Error(`No response to ${service}`);
            return "error" in reply ? [reply.error] : [];
        };
    },
};

/**
 * Set an `on_<service>` handler for each of `services` on `entity`, recording `[service, args]` per call, in order.
 */
export function recordHandlers(entity: object, services: readonly string[]) {
    const calls: [string, any[]][] = [];
    for (const s of services) (entity as any)[`on_${s}`] = (...args: any[]) => { calls.push([s, args]) };
    return calls;
}
