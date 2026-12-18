import { BASE, ENTITY_ENCODINGS, discovered, flush, lastState, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { TDUpdate } from "./update";

describe("TDUpdate MQTT encoding", () => {
    it("discovers with update options, command topic and payload_install", async () => {
        const { dd } = await discovered(new TDUpdate("uuid:ent1", {
            device_class: "firmware", title: "Fw", release_summary: "sum", release_url: "http://x", entity_picture: "http://p", display_precision: 1,
        }));
        expect(dd).toMatchObject({
            command_topic: `${BASE}/cmd`,
            payload_install: "INSTALL",
            state_topic: `${BASE}/stat`,
            device_class: "firmware", title: "Fw", release_summary: "sum", release_url: "http://x",
            entity_picture: "http://p", display_precision: 1,
        });
        expect(dd.value_template).toBeUndefined();
    });

    it("omits command_topic when no install handler is wanted", async () => {
        const { dd } = await discovered(new TDUpdate("uuid:ent1", { installable: false }));
        expect(dd.command_topic).toBeUndefined();
        expect(dd.payload_install).toBeUndefined();
    });

    it("publishes update info as top-level JSON fields", async () => {
        const e = new TDUpdate("uuid:ent1");
        const { published } = await discovered(e);
        e.setInfo({ installed_version: "1.0", latest_version: "1.1", in_progress: true, update_percentage: 40, title: "T" });
        expect(lastState(published)).toMatchObject({
            installed_version: "1.0", latest_version: "1.1", in_progress: true, update_percentage: 40, title: "T",
        });
        expect(e.state).toBe("1.0");
    });

    it("calls on_install for the install payload only", async () => {
        const e = new TDUpdate("uuid:ent1");
        const { subscriptions } = await discovered(e);
        const fn = vi.fn();
        e.on_install = fn;
        subscriptions[`${BASE}/cmd`](`${BASE}/cmd`, "nonsense");
        expect(fn).not.toHaveBeenCalled();
        subscriptions[`${BASE}/cmd`](`${BASE}/cmd`, "INSTALL");
        expect(fn).toHaveBeenCalledTimes(1);
    });
});

describe.each(Object.entries(ENTITY_ENCODINGS))("TDUpdate install over %s", (_name, connect) => {
    const cmd = { mqtt: [["command", "INSTALL"]], ws: ["install"] } as any;

    it("calls on_install", async () => {
        const e = new TDUpdate("uuid:ent1");
        const calls = recordHandlers(e, ["install"]);
        expect(await (await connect(e))(cmd)).toEqual([]);
        expect(calls).toEqual([["install", []]]);
    });
});

describe("TDUpdate service validation", () => {
    it("refuses install when not installable", async () => {
        const e = new TDUpdate("uuid:ent1", { installable: false });
        e.on_install = vi.fn();
        await expect(e.invoke("install", [])).rejects.toThrow(/install is not enabled/);
        expect(e.on_install).not.toHaveBeenCalled();
    });
});

describe("TDUpdate websocket encoding", () => {
    it("sends a minimal update", async () => {
        const { subs } = await wsRegistered(new TDUpdate("ent1"));
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {}, installed_version: null, latest_version: null, title: null, release_summary: null,
            release_url: null, entity_picture: null, update_percentage: null, in_progress: false, supported_features: ["progress", "install"],
        });
    });

    it("sends options, with info from the app winning", async () => {
        const e = new TDUpdate("ent1", { device_class: "firmware", title: "Fw", release_url: "http://x", display_precision: 1, installable: false });
        e.setInfo({ installed_version: "1.0", latest_version: "1.1", title: "New", update_percentage: 40 });
        const { subs, requests } = await wsRegistered(e);
        expect(subs[0].msg.ha_properties).toMatchObject({
            device_class: "firmware", display_precision: 1, installed_version: "1.0", latest_version: "1.1", title: "New",
            release_url: "http://x", update_percentage: 40, in_progress: true, supported_features: ["progress"],
        });
        e.setInfo({ installed_version: "1.1", latest_version: "1.1", in_progress: false });
        await flush();
        expect(requests.pop().ha_properties).toMatchObject({ installed_version: "1.1", in_progress: false, update_percentage: null });
    });
});
