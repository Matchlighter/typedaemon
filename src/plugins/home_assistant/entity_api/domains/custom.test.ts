import { discovered, ENTITY_ENCODINGS, flush, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { TDCustomEntity } from "./custom";

const player = (options: Partial<ConstructorParameters<typeof TDCustomEntity>[1]> = {}) => new TDCustomEntity<string>("ent1", {
    domain: "media_player",
    services: ["turn_on", "turn_off"],
    ha_properties: (e) => ({ state: e.state ?? null, supported_features: ["turn_on", "turn_off"] }),
    ...options,
});

describe("TDCustomEntity MQTT encoding", () => {
    it("merges static or computed discovery data", async () => {
        expect((await discovered(new TDCustomEntity("uuid:ent1", { domain: "media_player", discovery_data: { foo: "bar" } }))).dd.foo).toBe("bar");
        expect((await discovered(new TDCustomEntity("uuid:ent1", { domain: "media_player", discovery_data: e => ({ id: (e as any).options.name ?? "n" }) }))).dd.id).toBe("n");
    });
});

describe("TDCustomEntity websocket encoding", () => {
    it("registers as a custom entity of its domain with its services and raw properties", async () => {
        const e = player({ icon: "mdi:television" });
        e.state = "off";
        const { subs } = await wsRegistered(e);
        expect(subs[0].msg).toMatchObject({
            type: "typedaemon/entity/register",
            domain: "media_player",
            services: ["turn_on", "turn_off"],
            ha_properties: {
                name: "ent1", extra_state_attributes: {}, icon: "mdi:television",
                state: "off", supported_features: ["turn_on", "turn_off"],
            },
        });
    });

    it("sends an empty service list without services, static properties as given", async () => {
        const { subs } = await wsRegistered(new TDCustomEntity("ent1", { domain: "media_player", ha_properties: { volume_level: 0.5 } }));
        expect(subs[0].msg.services).toEqual([]);
        expect(subs[0].msg.ha_properties).toEqual({ name: "ent1", extra_state_attributes: {}, volume_level: 0.5 });
    });

    it("re-sends computed properties when what they read changes", async () => {
        const e = player();
        const { requests } = await wsRegistered(e);
        e.state = "on";
        await flush();
        expect(requests.pop()).toMatchObject({ type: "typedaemon/entity/update", ha_properties: { state: "on" } });
    });

    it("hands HA's raw service data to on_<service>", async () => {
        const e = player();
        const calls = recordHandlers(e, ["turn_on", "turn_off"]);
        const deliver = await ENTITY_ENCODINGS.websocket(e);
        expect(await deliver({ mqtt: [], ws: ["turn_on", { speed: 2 }] })).toEqual([]);
        expect(await deliver({ mqtt: [], ws: ["turn_off"] })).toEqual([]);
        expect(calls).toEqual([["turn_on", [{ speed: 2 }]], ["turn_off", [{}]]]);
    });

    it("refuses listed services without a handler, and unlisted ones", async () => {
        const deliver = await ENTITY_ENCODINGS.websocket(player());
        expect(await deliver({ mqtt: [], ws: ["turn_off"] })).toEqual([expect.stringMatching(/has no on_turn_off handler/)]);
        expect(await deliver({ mqtt: [], ws: ["media_pause"] })).toEqual([expect.stringMatching(/does not support service 'media_pause'/)]);
    });

    it("reports a handler's error to the HA caller", async () => {
        const e = player();
        e.on_turn_off = () => { throw new Error("stuck") };
        const deliver = await ENTITY_ENCODINGS.websocket(e);
        expect(await deliver({ mqtt: [], ws: ["turn_off"] })).toEqual(["stuck"]);
    });
});
