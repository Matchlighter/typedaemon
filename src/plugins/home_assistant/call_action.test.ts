
import { homeAssistantApi } from "./api";
import { HomeAssistantPlugin } from "./plugin";

function setup(result: () => Promise<any> = async () => ({ context: { id: "ctx" }, response: null })) {
    const sendMessagePromise = vi.fn(async (_msg: any) => await result());
    const plugin: HomeAssistantPlugin = Object.create(HomeAssistantPlugin.prototype, {
        _ha_api: { value: { sendMessagePromise } },
    });
    return { plugin, api: homeAssistantApi(plugin), sent: () => sendMessagePromise.mock.calls.map(c => c[0]) };
}

const target = { entity_id: "light.kitchen" };

describe("ha.callAction", () => {
    it("calls the action without asking for a response", async () => {
        const { api, sent } = setup();
        await api.callAction("test.act", { x: 1 }, target);

        expect(sent()).toEqual([expect.objectContaining({
            type: "call_service", domain: "test", service: "act", service_data: { x: 1 }, target,
        })]);
        expect(sent()[0].return_response).toBeFalsy();
    });

    it("is also available as the deprecated callService", async () => {
        const { api, plugin, sent } = setup();
        await api.callAction("test.act", { x: 1 }, target);
        await api.callService("test.act", { x: 1 }, target);
        await plugin.callService("test.act", { x: 1 }, target);

        expect(sent()[1]).toEqual(sent()[0]);
        expect(sent()[2]).toEqual(sent()[0]);
    });
});

describe("ha.queryAction", () => {
    it("asks for the response and resolves with it", async () => {
        const { api, sent } = setup(async () => ({ context: { id: "ctx" }, response: { exit_code: 0 } }));

        expect(await api.queryAction("test.act", { x: 1 }, target)).toEqual({ exit_code: 0 });
        expect(sent()).toEqual([{
            type: "call_service", domain: "test", service: "act", service_data: { x: 1 }, target, return_response: true,
        }]);
    });

    it("rejects when HA does (eg the action returns no response)", async () => {
        const error = { code: "service_validation_error", message: "does not support responses" };
        const { api } = setup(() => Promise.reject(error));

        await expect(api.queryAction("test.act")).rejects.toBe(error);
    });
});
