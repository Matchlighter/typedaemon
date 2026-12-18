const mockApplication = {
    uuid: "app1",
    state: "started",
    invoke: (fn: Function, ...args: any[]) => fn(...args),
    logClientMessage: vi.fn(),
    cleanups: { append: vi.fn(), unorderedGroup: () => ({ addExposed: (f: Function) => f }) },
};

vi.mock('../../hypervisor/current', () => ({
    current: {
        get application() { return mockApplication },
    },
    assert_application_context: () => { },
}));

vi.mock('../../hypervisor/logging', () => ({
    logMessage: vi.fn(),
    logPluginClientMessage: vi.fn(),
}));

import { BASE, fakeStore, flush, lastState } from '../../../test/helpers/entity_api';
import { flushPluginAnnotations } from '../base';
import { homeAssistantApi } from './api';
import { EntityStore } from './entity_api/store';

/** The HA API, with entities registering into a fake MQTT store; `send` delivers an MQTT command to the entity */
function setup() {
    const ctx = fakeStore();
    vi.spyOn(EntityStore, "forApplication").mockReturnValue({
        plugin: ctx.store.plugin,
        application: ctx.store.application,
        async registerEntity(entity: any) {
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
    return { api, send, published: ctx.published };
}

afterEach(() => vi.restoreAllMocks());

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
});
