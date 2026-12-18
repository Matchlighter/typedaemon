import { discovered, ENTITY_ENCODINGS, flush, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { TDCustomEntity } from "./custom";

const mower = (options: Partial<ConstructorParameters<typeof TDCustomEntity>[1]> = {}) => new TDCustomEntity<string>("ent1", {
    domain: "lawn_mower",
    services: ["start_mowing", "dock"],
    ha_properties: (e) => ({ activity: e.state ?? null, supported_features: ["start_mowing", "dock"] }),
    ...options,
});

describe("TDCustomEntity MQTT encoding", () => {
    it("merges static or computed discovery data", async () => {
        expect((await discovered(new TDCustomEntity("uuid:ent1", { domain: "lawn_mower", discovery_data: { foo: "bar" } }))).dd.foo).toBe("bar");
        expect((await discovered(new TDCustomEntity("uuid:ent1", { domain: "lawn_mower", discovery_data: e => ({ id: (e as any).options.name ?? "n" }) }))).dd.id).toBe("n");
    });
});

describe("TDCustomEntity websocket encoding", () => {
    it("registers as a custom entity of its domain with its services and raw properties", async () => {
        const e = mower({ icon: "mdi:robot-mower" });
        e.state = "docked";
        const { subs } = await wsRegistered(e);
        expect(subs[0].msg).toMatchObject({
            type: "typedaemon/entity/register",
            domain: "lawn_mower",
            services: ["start_mowing", "dock"],
            ha_properties: {
                name: "ent1", extra_state_attributes: {}, icon: "mdi:robot-mower",
                activity: "docked", supported_features: ["start_mowing", "dock"],
            },
        });
    });

    it("sends an empty service list without services, static properties as given", async () => {
        const { subs } = await wsRegistered(new TDCustomEntity("ent1", { domain: "valve", ha_properties: { reports_position: true } }));
        expect(subs[0].msg.services).toEqual([]);
        expect(subs[0].msg.ha_properties).toEqual({ name: "ent1", extra_state_attributes: {}, reports_position: true });
    });

    it("re-sends computed properties when what they read changes", async () => {
        const e = mower();
        const { requests } = await wsRegistered(e);
        e.state = "mowing";
        await flush();
        expect(requests.pop()).toMatchObject({ type: "typedaemon/entity/update", ha_properties: { activity: "mowing" } });
    });

    it("hands HA's raw service data to on_<service>", async () => {
        const e = mower();
        const calls = recordHandlers(e, ["start_mowing", "dock"]);
        const deliver = await ENTITY_ENCODINGS.websocket(e);
        expect(await deliver({ mqtt: [], ws: ["start_mowing", { speed: 2 }] })).toEqual([]);
        expect(await deliver({ mqtt: [], ws: ["dock"] })).toEqual([]);
        expect(calls).toEqual([["start_mowing", [{ speed: 2 }]], ["dock", [{}]]]);
    });

    it("refuses listed services without a handler, and unlisted ones", async () => {
        const deliver = await ENTITY_ENCODINGS.websocket(mower());
        expect(await deliver({ mqtt: [], ws: ["dock"] })).toEqual([expect.stringMatching(/has no on_dock handler/)]);
        expect(await deliver({ mqtt: [], ws: ["pause"] })).toEqual([expect.stringMatching(/does not support service 'pause'/)]);
    });

    it("reports a handler's error to the HA caller", async () => {
        const e = mower();
        e.on_dock = () => { throw new Error("stuck") };
        const deliver = await ENTITY_ENCODINGS.websocket(e);
        expect(await deliver({ mqtt: [], ws: ["dock"] })).toEqual(["stuck"]);
    });
});
