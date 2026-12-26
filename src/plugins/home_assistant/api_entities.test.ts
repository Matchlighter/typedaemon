// The app (`current.application`) is test/helpers/entity_api's: it logs the app's errors with console.error
vi.mock('../../hypervisor/logging', () => ({
    logMessage: vi.fn(),
    logPluginClientMessage: vi.fn(),
}));

import { BASE, fakePlugin, fakeStore, fakeWsStore, flush, lastState } from '../../../test/helpers/entity_api';
import { current } from '../../hypervisor/current';
import { flushPluginAnnotations } from '../base';
import { homeAssistantApi } from './api';
import { _entitySubApi } from './api_entities';
import { EntityStore } from './entity_api/store';
import { TDScene } from './entity_api/domains/scene';
import { TDSelect } from './entity_api/domains/select';
import { TDSensor } from './entity_api/domains/sensor';
import { TDSwitch } from './entity_api/domains/switch';
import type { WeatherState } from './entity_api/domains/weather';

/** The HA API, with entities registering into a fake store; `send` delivers an MQTT command to the entity (MQTT only) */
function setup(backend: "mqtt" | "websocket" = "mqtt") {
    const ctx: any = backend == "mqtt" ? fakeStore() : fakeWsStore();
    const registered: any[] = [];
    vi.spyOn(EntityStore, "forApplication").mockReturnValue({
        plugin: ctx.store.plugin ?? fakePlugin(),
        application: ctx.store.application,
        async registerEntity(entity: any) {
            registered.push(entity);
            entity._bound_store = ctx.store;
            await entity._register_in_ha();
        },
    } as any);
    const api = homeAssistantApi({} as any);
    const send = async (payload: string) => {
        const topic = `${BASE}/cmd`;
        ctx.subscriptions[topic](topic, payload);
        await flush();
    };
    return { api, send, published: ctx.published, registered };
}

afterEach(() => vi.restoreAllMocks());

/** The entity API factories (not part of the public API) */
const factories = _entitySubApi(() => ({}) as any).api_factories;

describe("ha.entity decorators", () => {
    it("sensor publishes the decorated getter", async () => {
        const { api, published } = setup();
        class App {
            @api.entity.sensor({ id: "uuid:ent1" })
            get temp() { return 21 }
        }
        await flushPluginAnnotations(new App());
        await flush();
        expect(lastState(published)).toMatchObject({ state: 21 });
    });

    it("switch sets the decorated accessor on ON/OFF", async () => {
        const { api, send } = setup();
        class App {
            @api.entity.switch({ id: "uuid:ent1" })
            accessor on = false;
        }
        const app = new App();
        await flushPluginAnnotations(app);
        await send("ON");
        expect(app.on).toBe(true);
        await send("OFF");
        expect(app.on).toBe(false);
    });

    it.each([
        ["select", { options: ["a", "b"] }, "b", "b"],
        ["number", {}, "5", 5],
        ["text", {}, "hi", "hi"],
    ] as const)("%s sets the decorated accessor from HA's value", async (kind, options, payload, value) => {
        const { api, send } = setup();
        const decorator = (api.entity[kind] as any)({ id: "uuid:ent1", ...options });
        class App {
            @decorator
            accessor value: any = undefined;
        }
        const app = new App();
        await flushPluginAnnotations(app);
        await send(payload);
        expect(app.value).toBe(value);
    });

    it.each([
        ["date", "2026-12-18", "2026-12-19", "2026-12-19"],
        ["time", "07:30", "08:00", "08:00:00"],
    ] as const)("%s publishes the decorated accessor and sets it from HA's value", async (kind, initial, payload, value) => {
        const { api, send, published } = setup();
        const decorator = (api.entity[kind] as any)({ id: "uuid:ent1" });
        class App {
            @decorator
            accessor value: any = initial;
        }
        const app = new App();
        await flushPluginAnnotations(app);
        await flush();
        expect(lastState(published).state).toBe(kind == "time" ? "07:30:00" : initial);
        await send(payload);
        expect(app.value).toBe(value);
        expect(lastState(published).state).toBe(value);
    });

    it("datetime publishes the decorated accessor's Date in UTC", async () => {
        const { api, published } = setup();
        class App {
            @api.entity.datetime({ id: "uuid:ent1" })
            accessor when: Date | null = new Date("2026-12-16T02:30:00-05:00");
        }
        await flushPluginAnnotations(new App());
        await flush();
        expect(lastState(published).state).toBe("2026-12-16T07:30:00.000Z");
    });

    it("date statics are on the API: ha.entity.date.localDate", () => {
        const { api } = setup();
        expect(api.entity.date.localDate(new Date(2026, 11, 31, 23, 59))).toBe("2026-12-31");
    });

    it("button calls the decorated method on its instance", async () => {
        const { api, send } = setup();
        const presses: any[] = [];
        class App {
            @api.entity.button({ id: "uuid:ent1" })
            press() { presses.push(this) }
        }
        const app = new App();
        await flushPluginAnnotations(app);
        await send("PRESS");
        expect(presses).toEqual([app]);
    });

    it("scene calls the decorated method with the activation's arguments", async () => {
        const { api, send } = setup();
        const calls: any[] = [];
        class App {
            @api.entity.scene({ id: "uuid:ent1" })
            activate(...args: any[]) { calls.push([this, args]) }
        }
        const app = new App();
        await flushPluginAnnotations(app);
        await send("ON");
        expect(calls).toEqual([[app, []]]);
    });

    it("a decorated accessor's value is the entity's `state`, so every encoding sees it", async () => {
        const { api, registered } = setup();
        class App {
            @api.entity.number({ id: "uuid:ent1" })
            accessor value = 3;
        }
        const app = new App();
        await flushPluginAnnotations(app);
        expect(registered[0].state).toBe(3);
        app.value = 4;
        expect(registered[0].state).toBe(4);
    });

    it("checks decorated values with the class's `checkState`, logging refused ones as the app's error", async () => {
        const { api, registered } = setup();
        class EvenSensor extends TDSensor {
            protected checkState(value: any) {
                if (value % 2) throw new TypeError(`${value} is odd`);
                return value;
            }
        }
        const even = factories.stateOnlyApi(EvenSensor);
        class App {
            @even({ id: "uuid:ent1" })
            accessor value = 2;
        }
        const app = new App();
        await flushPluginAnnotations(app);
        const logged = vi.spyOn(console, "error").mockImplementation(() => { });
        app.value = 3;
        expect(registered[0].state).toBe(2);
        expect(logged).toHaveBeenCalledWith(expect.objectContaining({ message: "3 is odd" }));
    });

    it("applies decorated values through `applyDecoratedValue`, typed by its parameter", async () => {
        const { api, registered } = setup();
        class LocatedSensor extends TDSensor {
            applyDecoratedValue(value: { distance: number, latitude: number }) {
                this.setState(value.distance, { latitude: value.latitude });
            }
        }
        const located = factories.stateOnlyApi(LocatedSensor);
        class App {
            @located({ id: "uuid:ent1" })
            get where() { return { distance: 5, latitude: 40 } }

            // @ts-expect-error: not a LocatedSensor value
            @located({ id: "uuid:ent2" })
            get bad() { return 5 }
        }
        await flushPluginAnnotations(new App());
        expect(registered[0].state).toBe(5);
        expect(registered[0].state_attrs).toEqual({ latitude: 40 });
    });

    it("types a decorated value whose fields are all optional by `applyDecoratedValue`, not as the state", async () => {
        const { api, registered } = setup();
        class OptionalSensor extends TDSensor {
            applyDecoratedValue(value: { reading?: number } | null | undefined) { this.state = value?.reading }
        }
        const optional = factories.stateOnlyApi(OptionalSensor);
        class App {
            @optional({ id: "uuid:ent1" })
            get value(): { reading?: number } { return { reading: 7 } }
        }
        await flushPluginAnnotations(new App());
        expect(registered[0].state).toBe(7);
    });

    it("handlerMethodApi makes the decorated method the `on_<service>` handler, with the service's arguments", async () => {
        const { api, registered } = setup();
        const scene = factories.handlerMethodApi(TDScene, "pressed");
        const calls: any[] = [];
        class App {
            @scene({ id: "uuid:ent1" })
            activate(transition?: number) { calls.push([this, transition]) }

            // @ts-expect-error: `pressed` passes a number, not a string
            @scene({ id: "uuid:ent2" })
            wrong(transition: string) { }
        }
        const app = new App();
        await flushPluginAnnotations(app);
        await registered[0].invoke("pressed", [2]);
        expect(calls).toEqual([[app, 2]]);
    });

    it("optimisticRWApi sets the decorated accessor through the services' optimistic updates", async () => {
        const { api, send } = setup();
        const sw = factories.optimisticRWApi(TDSwitch, ["turn_on", "turn_off"]);
        class App {
            @sw({ id: "uuid:ent1" })
            accessor on = false;
        }
        const app = new App();
        await flushPluginAnnotations(app);
        await send("ON");
        expect(app.on).toBe(true);
        await send("OFF");
        expect(app.on).toBe(false);
    });

    it.each([
        ["valve", "closed", "OPEN", "open"],
        ["lawn_mower", "docked", "start_mowing", "mowing"],
    ] as const)("%s sets the decorated accessor from HA's commands", async (kind, initial, payload, value) => {
        const { api, registered } = setup();
        const decorator = (api.entity[kind] as any)({ id: "uuid:ent1" });
        class App {
            @decorator
            accessor state: string = initial;
        }
        const app = new App();
        await flushPluginAnnotations(app);
        await registered[0].handle_command(payload, kind == "valve" ? "command" : "start_mowing_command");
        expect(app.state).toBe(value);
        expect(registered[0].state).toBe(value);
    });

    it("refuses a decorated valve state HA doesn't know, keeping the last good one", async () => {
        const { api, registered } = setup();
        class App {
            @api.entity.valve({ id: "uuid:ent1" })
            accessor state: any = "open";
        }
        const app = new App();
        await flushPluginAnnotations(app);
        app.state = "ajar";
        expect(registered[0].state).toBe("open");
    });

    it.each([
        ["infrared_emitter", {}, { timings: [9000, -4500], modulation: 38000, repeat_count: 0 }],
        ["radio_frequency_transmitter", { frequency_ranges: [[433_000_000, 434_000_000]] }, { timings: [300, -900], repeat_count: 2, frequency: 433_920_000, modulation: "OOK" }],
    ] as const)("%s calls the decorated method with HA's command", async (kind, options, command) => {
        const { api, registered } = setup("websocket");
        const sent: any[] = [];
        const decorator = (api.entity[kind] as any)({ id: "uuid:ent1", ...options });
        class App {
            @decorator
            transmit(c: any) { sent.push([this, c]) }
        }
        const app = new App();
        await flushPluginAnnotations(app);
        await registered[0].invoke("send_command", [command]);
        expect(sent).toEqual([[app, command]]);
    });

    it("weather takes the condition and measurements from the decorated accessor", async () => {
        const { api, registered } = setup("websocket");
        class App {
            @api.entity.weather({ id: "uuid:ent1" })
            accessor now: WeatherState = { condition: "sunny", temperature: 21.5, humidity: 40 };

            // @ts-expect-error: a weather state, not a bare condition
            @api.entity.weather({ id: "uuid:ent2" })
            get bad() { return "sunny" }
        }
        const app = new App();
        await flushPluginAnnotations(app);
        const w = registered.find(e => e.uuid.endsWith("ent1"));
        expect([w.state, w.temperature, w.humidity]).toEqual(["sunny", 21.5, 40]);

        app.now = { condition: "rainy", wind_speed: 12 };
        expect([w.state, w.temperature, w.wind_speed]).toEqual(["rainy", undefined, 12]);

        // A condition HA doesn't know is refused whole: nothing of it applies
        app.now = { condition: "drizzly" as any, temperature: 3 };
        expect([w.state, w.temperature, w.wind_speed]).toEqual(["rainy", undefined, 12]);
    });

    it("notify calls the decorated method with each message", async () => {
        const { api, send } = setup();
        const calls: any[] = [];
        class App {
            @api.entity.notify({ id: "uuid:ent1" })
            alert(message: string, title?: string) { calls.push([this, message, title]) }
        }
        const app = new App();
        await flushPluginAnnotations(app);
        await send("hello");
        expect(calls).toEqual([[app, "hello", undefined]]);
    });

    it("geo_location takes the distance and coordinates from the decorated getter", async () => {
        const { api, registered } = setup("websocket");
        class App {
            @api.entity.geo_location({ id: "uuid:ent1", source: "feed" })
            get quake() { return { distance: 42.3, latitude: 35.1, longitude: -118.4 } }

            // @ts-expect-error: coordinates are required
            @api.entity.geo_location({ id: "uuid:ent2", source: "feed" })
            get bad() { return 5 }
        }
        await flushPluginAnnotations(new App());
        expect(registered[0].state).toBe(42.3);
        expect(registered[0].state_attrs).toEqual({ latitude: 35.1, longitude: -118.4 });
    });

    it("remote calls the decorated method for send_command", async () => {
        const { api, registered } = setup("websocket");
        const calls: any[] = [];
        class App {
            @api.entity.remote({ id: "uuid:ent1" })
            send(command: string[], options?: { device?: string }) { calls.push([this, command, options]) }
        }
        const app = new App();
        await flushPluginAnnotations(app);
        await registered[0].invoke("send_command", [["power"], { device: "tv" }]);
        expect(calls).toEqual([[app, ["power"], { device: "tv" }]]);
    });
});

describe("ha.entity classes", () => {
    it("can be subclassed, and register as the subclass", async () => {
        const { api, published } = setup();
        class Mode extends api.entity.select {
            label = "Mode";
            pick(option: string) { this.state = option; return this.label }
            protected getStateFields() { return { label: this.label } }
        }
        const mode = new Mode("uuid:ent1", { options: ["a", "b"] });
        expect(mode).toBeInstanceOf(Mode);
        expect(mode).toBeInstanceOf(api.entity.select);
        expect(mode).toBeInstanceOf(TDSelect);
        expect(mode.domain).toBe("select");

        await api.registerEntity(mode);
        expect(mode.pick("b")).toBe("Mode");
        expect(lastState(published)).toMatchObject({ state: "b", label: "Mode" });

        class Hall extends Mode { pick(option: string) { return `hall ${super.pick(option)}` } }
        expect(new Hall("ent2", { options: ["a"] }).pick("a")).toBe("hall Mode");
    });

    it("created directly are plain entities", () => {
        const { api } = setup();
        const select = new api.entity.select("ent1", { options: ["a"] });
        expect(select).toBeInstanceOf(api.entity.select);
        expect(select.constructor).toBe(TDSelect);
    });

    it("helpers can be subclassed", () => {
        const { api } = setup();
        class Flag extends api.input.boolean { flip() { return "flipped" } }
        const flag = new Flag("flag", { domain: "input_boolean" });
        expect(flag).toBeInstanceOf(Flag);
        expect(flag.flip()).toBe("flipped");
    });
});

describe("registerEntity persist_state", () => {
    it("saves a state changed in place, not only a reassigned one", async () => {
        const { api } = setup();
        const saved = new Map<string, any>();
        (current.application as any).persistedStorage = {
            setValue: (k: string, v: any) => { saved.set(k, JSON.parse(JSON.stringify(v))) },
            getValue: (k: string) => saved.get(k),
            hasKey: (k: string) => saved.has(k),
        };
        try {
            const list = new api.entity.todo("uuid:list1");
            list.state = [{ uid: "1", summary: "Mow" }];
            // Persistence alone: the fake store has no integration backend
            vi.spyOn(list as any, "_register_in_ha").mockResolvedValue(undefined);
            await api.registerEntity(list, { persist_state: true });
            list.state.push({ uid: "2", summary: "Rake" });
            expect([...saved.values()].at(-1).state).toEqual([{ uid: "1", summary: "Mow" }, { uid: "2", summary: "Rake" }]);
            list.state[0].summary = "Mow lawn";
            expect([...saved.values()].at(-1).state[0].summary).toBe("Mow lawn");
        } finally {
            delete (current.application as any).persistedStorage;
        }
    });
});
