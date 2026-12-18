import "../../../../test/helpers/mock_hypervisor";

import { LifecycleHelper } from "../../../common/lifecycle_helper";
import { current } from "../../../hypervisor/current";
import { HyperWrapper } from "../../../hypervisor/managed_apps";
import { flushPluginAnnotations } from "../../base";
import { _entitySubApi } from "../api_entities";
import { EntityStore } from "./store";

/** Fake HA: helper collection (source of truth) separate from the state machine */
function fakeHA(opts: { collection: string[], state: string[] }) {
    const collection = new Set(opts.collection);
    const requests: string[] = [];
    const plugin: any = {
        [HyperWrapper]: { id: "ha" },
        state: Object.fromEntries(opts.state.map(id => [`input_boolean.${id}`, { state: "unavailable", attributes: { restored: true } }])),
        entityEvents: { emit: () => { } },
        request: async (type: string, payload: any) => {
            requests.push(type);
            if (type == "input_boolean/list") return [...collection].map(id => ({ id, name: id }));
            if (type == "input_boolean/create") {
                let id = payload.name, n = 2;
                while (collection.has(id)) id = `${payload.name}_${n++}`;
                collection.add(id);
                return { id };
            }
            if (type == "input_boolean/update") {
                if (!collection.has(payload.input_boolean_id)) throw { code: "not_found", message: `Unable to find input_boolean_id ${payload.input_boolean_id}` };
                return {};
            }
            throw new Error(`unexpected ${type}`);
        },
    };
    return { plugin, collection, requests };
}

async function startApp(plugin: any) {
    const application: any = { state: "starting", cleanups: new LifecycleHelper(), persistedStorage: { getValue: () => undefined, objectSet: () => { } } };
    (current as any).application = application;
    const store = Object.create(EntityStore.prototype);
    Object.assign(store, { plugin, application, tracked_entities: new Set() });
    vi.spyOn(EntityStore, "forApplication").mockReturnValue(store);

    const { input } = _entitySubApi(() => plugin) as any;
    class App {
        @input.boolean({ name: "Enable Door Alerts", id: "enable_door_alerts", auto_clean: false })
        accessor enabled;
    }
    await flushPluginAnnotations(new App());
}

describe("input helpers: existence is decided by HA's helper collection, not the state machine", () => {
    it("creates the helper when HA still has a (restored) state for it but no helper", async () => {
        const ha = fakeHA({ collection: [], state: ["enable_door_alerts"] });
        await startApp(ha.plugin);
        expect([...ha.collection]).toEqual(["enable_door_alerts"]);
    });

    it("does not create a duplicate when the helper exists but the state machine hasn't reported it", async () => {
        const ha = fakeHA({ collection: ["enable_door_alerts"], state: [] });
        await startApp(ha.plugin);
        expect([...ha.collection]).toEqual(["enable_door_alerts"]);
        expect(ha.requests).not.toContain("input_boolean/create");
    });
});
