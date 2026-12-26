import { bindFakeStore, discovered, fakeWsStore, flush, wsRegistered } from "../../../../../test/helpers/entity_api";
import { TDSelect } from "./select";

const make = () => new TDSelect("uuid:ent1", { name: "Mode", options: ["a", "b"] });

describe("TDSelect.set_options", () => {
    it("before registration, the registration carries the new options", async () => {
        const mqtt = make();
        await mqtt.set_options(["c"]);
        expect((await discovered(mqtt)).dd).toMatchObject({ name: "Mode", options: ["c"] });

        const ws = make();
        await ws.set_options(["c"]);
        const { subs, requests } = await wsRegistered(ws);
        expect(subs[0].msg.ha_properties.options).toEqual(["c"]);
        expect(requests).toEqual([]);
    });

    it("sends nothing between being bound to the app and registering in HA (eg during a backend switch)", async () => {
        const mqtt = make();
        const { published } = bindFakeStore(mqtt);
        await mqtt.set_options(["c"]);
        expect(published).toEqual([]);

        const ws = make();
        const ctx = fakeWsStore();
        (ws as any)._bound_store = ctx.store;
        await ws.set_options(["c"]);
        expect(ctx.requests).toEqual([]);
    });

    it("republishes discovery over MQTT", async () => {
        const select = make();
        const { discovery, published } = await discovered(select);
        const before = published.length;
        await select.set_options(["c", "d"]);
        expect(discovery()).toMatchObject({ name: "Mode", options: ["c", "d"] });
        expect(published).toHaveLength(before + 1);
    });

    it("updates the entity over the websocket", async () => {
        const select = make();
        const { requests } = await wsRegistered(select);
        await select.set_options(["c", "d"]);
        await flush();
        expect(requests).toEqual([expect.objectContaining({
            type: "typedaemon/entity/update",
            unique_id: "ent1",
            ha_properties: expect.objectContaining({ name: "Mode", options: ["c", "d"] }),
        })]);
    });

    it("sends nothing when the options are the same", async () => {
        const mqtt = make();
        const { published } = await discovered(mqtt);
        const before = published.length;
        await mqtt.set_options(["a", "b"]);
        expect(published).toHaveLength(before);

        const ws = make();
        const { requests } = await wsRegistered(ws);
        await ws.set_options(["a", "b"]);
        expect(requests).toEqual([]);
        await ws.set_options(["b", "a"]); // HA shows them in order
        expect(requests).toHaveLength(1);
    });

    it("checks HA's picks against the new options", async () => {
        const select = make();
        await wsRegistered(select);
        await select.set_options(["c"]);
        await expect(select.invoke("select_option", ["a"])).rejects.toThrow(/not one of the options/);
        await select.invoke("select_option", ["c"]);
        expect(select.state).toBe("c");
    });

    it("sends nothing after unlinking", async () => {
        const select = make();
        const { requests } = await wsRegistered(select);
        await select.unlink();
        requests.length = 0;
        await select.set_options(["c"]);
        expect(requests).toEqual([]);
    });

    it("leaves the caller's arrays and options object alone, and keeps its own copy", async () => {
        const options = { options: ["a"] };
        const select = new TDSelect("uuid:ent1", options);
        const next = ["b"];
        await select.set_options(next);
        next.push("c");
        expect(options.options).toEqual(["a"]);
        expect(select.options.options).toEqual(["b"]);
        const { requests } = await wsRegistered(select);
        await select.set_options(next); // changed in place since
        expect(requests).toHaveLength(1);
    });
});
