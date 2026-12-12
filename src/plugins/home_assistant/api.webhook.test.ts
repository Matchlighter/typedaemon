const mockApplication = {
    uuid: "My-App",
    invoke: (fn: Function, ...args: any[]) => fn(...args),
    logClientMessage: vi.fn(),
    cleanups: {
        unorderedGroup: () => ({ addExposed: (f: Function) => f }),
    },
};

vi.mock('../../hypervisor/current', () => ({
    current: {
        get application() { return mockApplication },
    }
}));

vi.mock('../../hypervisor/logging', () => ({
    logMessage: vi.fn(),
    logPluginClientMessage: vi.fn(),
}));

import { flushPluginAnnotations } from '../base';
import { homeAssistantApi } from './api';

function setup() {
    let handler: (payload: any) => any;
    const unsubscribe = vi.fn();
    const plugin: any = {
        request: vi.fn(async () => null),
        _ha_api: {
            subscribeMessage: vi.fn(async (cb) => {
                handler = cb;
                return unsubscribe;
            }),
        },
    };
    const api = homeAssistantApi(plugin);
    return { api, plugin, unsubscribe, call: (payload) => handler(payload) };
}

const event = { payload: { x: 1 }, headers: { "X-Test": "yes" }, params: { a: "1" } };

describe("ha.webhook", () => {
    it("registers the webhook with the TypeDaemon integration, defaulting to GET and not local-only", () => {
        const { api, plugin } = setup();
        api.webhook("my_hook")(() => { });

        expect(plugin._ha_api.subscribeMessage).toHaveBeenCalledWith(expect.any(Function), {
            type: "typedaemon/webhook/register",
            webhook_id: "my_hook",
            name: "my_hook",
            allowed_methods: ["GET"],
            local_only: false,
        }, { resubscribe: true });
    });

    it("passes name and allowed_methods", () => {
        const { api, plugin } = setup();
        api.webhook("my_hook", { name: "My Hook", allowed_methods: ["POST", "PUT"] })(() => { });

        const message = plugin._ha_api.subscribeMessage.mock.calls[0][1];
        expect(message.name).toBe("My Hook");
        expect(message.allowed_methods).toEqual(["POST", "PUT"]);
    });

    it("passes local_only", () => {
        const { api, plugin } = setup();
        api.webhook("my_hook", { local_only: true })(() => { });

        expect(plugin._ha_api.subscribeMessage.mock.calls[0][1].local_only).toBe(true);
    });

    it("calls the handler with the request", () => {
        const { api, call } = setup();
        const handler = vi.fn();
        api.webhook("my_hook")(handler);

        call(event);

        expect(handler).toHaveBeenCalledWith(event);
    });

    it("calls a decorated method on its instance", async () => {
        const { api, call } = setup();
        const received: any[] = [];

        class App {
            @api.webhook("my_hook")
            on_hook(payload) { received.push([this, payload]) }
        }
        const app = new App();
        await flushPluginAnnotations(app);

        call(event);
        expect(received).toEqual([[app, event]]);
    });

    it("unregisters when disposed", async () => {
        const { api, unsubscribe } = setup();
        const dispose = api.webhook("my_hook")(() => { });

        await new Promise(setImmediate);
        await dispose();

        expect(unsubscribe).toHaveBeenCalled();
    });
});

// Type-level: the handler's payload is typed by the type parameter
function _typing(api: ReturnType<typeof homeAssistantApi>) {
    api.webhook<{ x: number }>("my_hook")((p) => { const x: number = p.payload.x; });
    // @ts-expect-error payload is { x: number }
    api.webhook<{ x: number }>("my_hook")((p) => { const x: string = p.payload.x; });
}
