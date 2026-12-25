import "../../../../test/helpers/mock_hypervisor";

import { observable, runInAction } from "mobx";
import { LifecycleHelper } from "../../../common/lifecycle_helper";
import { current } from "../../../hypervisor/current";
import { HyperWrapper } from "../../../hypervisor/managed_apps";
import { flushPluginAnnotations } from "../../base";
import { _entitySubApi } from "../api_entities";
import { SymbolAutocleaner } from "./auto_cleaning";
import { InputButton, InputEntity, datetimeServiceData } from "./input";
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

/** Starts an app made by `makeApp` (given `ha.input`), with its entities stored for `plugin` */
async function startApp(plugin: any, makeApp: (input: any) => new () => any) {
    const objectSet = vi.fn();
    const application: any = { state: "starting", cleanups: new LifecycleHelper(), persistedStorage: { getValue: () => undefined, objectSet } };
    (current as any).application = application;
    const store = Object.create(EntityStore.prototype);
    Object.assign(store, { plugin, application, tracked_entities: new Set() });
    vi.spyOn(EntityStore, "forApplication").mockReturnValue(store);

    const { input } = _entitySubApi(() => plugin) as any;
    await flushPluginAnnotations(new (makeApp(input))());
    return { objectSet };
}

const doorAlertsApp = ({ auto_clean = false } = {}) => (input: any) => class {
    @input.boolean({ name: "Enable Door Alerts", id: "enable_door_alerts", auto_clean })
    accessor enabled;
};

describe("input helpers: existence is decided by HA's helper collection, not the state machine", () => {
    it("creates the helper when HA still has a (restored) state for it but no helper", async () => {
        const ha = fakeHA({ collection: [], state: ["enable_door_alerts"] });
        await startApp(ha.plugin, doorAlertsApp());
        expect([...ha.collection]).toEqual(["enable_door_alerts"]);
    });

    it("does not create a duplicate when the helper exists but the state machine hasn't reported it", async () => {
        const ha = fakeHA({ collection: ["enable_door_alerts"], state: [] });
        await startApp(ha.plugin, doorAlertsApp());
        expect([...ha.collection]).toEqual(["enable_door_alerts"]);
        expect(ha.requests).not.toContain("input_boolean/create");
    });
});

/**
 * Fake of HA's helper collections (home-assistant/core 2026.10.4, `components/input_*` and `helpers/collection.py`):
 * `create` starts the helper at `initial`; `update` replaces the stored item and leaves the value alone; a restart
 * starts it at the stored `initial`, else at its last value. `input_number` drops a stored `initial` when loading.
 * Both require a `name`
 */
function fakeHelpers(domain: string, existing: { item: any, value: any }[] = []) {
    const helpers = new Map(existing.map(h => [h.item.id, { ...h }]));
    const plugin: any = {
        [HyperWrapper]: { id: "ha" },
        state: {},
        entityEvents: { emit: () => { } },
        request: async (type: string, payload: any) => {
            const { [`${domain}_id`]: id, ...data } = JSON.parse(JSON.stringify(payload));
            if (type == `${domain}/list`) return [...helpers.values()].map(h => h.item);
            if (!data.name) throw { code: "invalid_format", message: "required key not provided @ data['name']" };
            if (type == `${domain}/create`) {
                helpers.set(data.name, { item: { ...data, id: data.name }, value: data.initial });
                return helpers.get(data.name)!.item;
            }
            if (type == `${domain}/update`) return helpers.get(id)!.item = { ...data, id };
            throw new Error(`unexpected ${type}`);
        },
    };
    return {
        plugin,
        value: () => helpers.get("x")!.value,
        item: () => helpers.get("x")!.item,
        pick: (value: any) => { helpers.get("x")!.value = value },
        restart: () => {
            for (const h of helpers.values()) {
                if (domain == "input_number") delete h.item.initial;
                h.value = h.item.initial ?? h.value;
            }
        },
    };
}

describe("input helpers: accessor default and `initial`", () => {
    const domains: [string, any, any, (input: any) => any][] = [
        ["input_select", "B", "C", input => input.select(["A", "B", "C"], { name: "X" })],
        ["input_boolean", "on", "off", input => input.boolean({ name: "X" })],
        ["input_number", 5, 7, input => input.number({ name: "X", min: 1, max: 9 })],
        ["input_text", "b", "c", input => input.text({ name: "X" })],
        ["input_datetime", "07:30:00", "08:45:00", input => input.datetime({ name: "X", has_time: true })],
    ];

    it.each(domains)("%s: the default is set once, and a value picked in HA survives HA and app restarts", async (domain, dflt, picked, decorate) => {
        const ha = fakeHelpers(domain);
        const App = (input: any) => class { @decorate(input) accessor x = dflt };
        await startApp(ha.plugin, App);
        expect(ha.value()).toBe(dflt);
        expect(ha.item().name).toBe("X");

        ha.pick(picked);
        ha.restart();
        expect(ha.value()).toBe(picked);
        await startApp(ha.plugin, App);
        ha.restart();
        expect(ha.value()).toBe(picked);
    });

    it("clears the default an earlier version stored as `initial`, keeping the helper's value", async () => {
        const ha = fakeHelpers("input_select", [{ item: { id: "x", name: "X", options: ["A", "B", "C"], initial: "B" }, value: "C" }]);
        await startApp(ha.plugin, input => class { @input.select(["A", "B", "C"], { name: "X" }) accessor x = "B" });
        expect(ha.value()).toBe("C");
        ha.restart();
        expect(ha.value()).toBe("C");
    });

    it.each<[string, (input: any) => new () => any]>([
        ["input_select", input => class { @input.select(["A", "B", "C"], {}) accessor x = "B" }],
        ["input_button", input => class { @input.button({}) x() { } }],
    ])("%s: a helper without a `name` option is named by its id", async (domain, App) => {
        const ha = fakeHelpers(domain);
        await startApp(ha.plugin, App);
        expect(ha.item().name).toBe("x");
        expect(ha.item().initial).toBeUndefined();
    });

    it("stores an explicit `initial`, which wins over the default: HA resets the helper to it on every start", async () => {
        const ha = fakeHelpers("input_select");
        await startApp(ha.plugin, input => class { @input.select(["A", "B", "C"], { initial: "A" }) accessor x = "B" });
        expect(ha.value()).toBe("A");
        ha.pick("C");
        ha.restart();
        expect(ha.value()).toBe("A");
    });
});

describe("input helpers: assigning the value calls the domain's service", () => {
    const set = (domain: string, value: any) => {
        const callService = vi.fn(async (..._args: any[]) => { });
        const e = new InputEntity<any>("x", { domain });
        (e as any)._bound_store = { plugin: { callService } };
        e.state = value;
        return callService.mock.calls[0];
    };

    it.each<[string, any, string, Record<string, any>]>([
        ["input_boolean", true, "input_boolean.turn_on", {}],
        ["input_boolean", "on", "input_boolean.turn_on", {}],
        ["input_boolean", false, "input_boolean.turn_off", {}],
        ["input_boolean", "off", "input_boolean.turn_off", {}],
        ["input_number", 5, "input_number.set_value", { value: 5 }],
        ["input_text", "hi", "input_text.set_value", { value: "hi" }],
        ["input_select", "b", "input_select.select_option", { option: "b" }],
        ["input_datetime", "2026-03-04", "input_datetime.set_datetime", { date: "2026-03-04" }],
        ["input_datetime", new Date("2026-03-04T05:06:07Z"), "input_datetime.set_datetime", { timestamp: 1772600767 }],
    ])("%s = %j", (domain, value, service, data) => {
        expect(set(domain, value)).toEqual([service, { entity_id: `${domain}.x`, ...data }]);
    });

    it("datetimeServiceData picks date, time, datetime or timestamp", () => {
        expect(datetimeServiceData("07:30")).toEqual({ time: "07:30" });
        expect(datetimeServiceData("07:30:15")).toEqual({ time: "07:30:15" });
        expect(datetimeServiceData("2026-03-04 05:06:07")).toEqual({ datetime: "2026-03-04 05:06:07" });
        expect(datetimeServiceData(1700000000)).toEqual({ timestamp: 1700000000 });
    });
});

describe("input helpers: auto-clean", () => {
    const cleaner = () => (InputEntity as any)[SymbolAutocleaner];

    function fakeCollection(ids: string[]) {
        const requests: [string, any][] = [];
        const plugin = {
            request: async (type: string, payload: any) => {
                requests.push([type, payload]);
                return type.endsWith("/list") ? ids.map(id => ({ id })) : {};
            },
        };
        return { store: { plugin } as any, requests };
    }

    it("records the helper's id", () => {
        expect(cleaner().make_entry(new InputEntity("x", { domain: "input_boolean" }))).toEqual({ id: "x", domain: "input_boolean" });
    });

    it("deletes the helper", async () => {
        const { store, requests } = fakeCollection(["x"]);
        await cleaner().destroy_entity({ id: "x", domain: "input_boolean" }, store);
        expect(requests).toContainEqual(["input_boolean/delete", { input_boolean_id: "x" }]);
    });

    it("succeeds without deleting when HA no longer has the helper, or the entry names none", async () => {
        const { store, requests } = fakeCollection([]);
        await cleaner().destroy_entity({ id: "x", domain: "input_boolean" }, store);
        await cleaner().destroy_entity({ domain: "input_boolean" }, store);
        expect(requests.map(([type]) => type)).not.toContain("input_boolean/delete");
    });

    it("files decorator helpers under their domain's cleaner, with their id", async () => {
        const ha = fakeHA({ collection: ["enable_door_alerts"], state: [] });
        const { objectSet } = await startApp(ha.plugin, doorAlertsApp({ auto_clean: true }));
        expect(objectSet).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({
            cleaner_key: "td_input-input_boolean",
            cleaner_opts: { id: "enable_door_alerts", domain: "input_boolean" },
        }), expect.anything());
    });
});

describe("input helpers: input_button", () => {
    it("calls on_pressed for new presses only, until unlinked", async () => {
        const state = observable<Record<string, any>>({});
        const plugin = { state, request: async (type: string) => type.endsWith("/list") ? [{ id: "b" }] : {} };
        const b = new InputButton("b", {});
        (b as any)._bound_store = { plugin, application: { cleanups: new LifecycleHelper(), logMessage: () => { } } };
        b.on_pressed = vi.fn();
        await (b as any)._register_in_ha();

        const to = (s: string) => runInAction(() => { state["input_button.b"] = { state: s } });
        to("2026-01-01T00:00:00+00:00"); // state loading: the last press, not a new one
        to("2026-01-02T00:00:00+00:00"); // press
        to("unavailable"); // HA restarting...
        to("2026-01-02T00:00:00+00:00"); // ...restores the last press
        to("2026-01-03T00:00:00+00:00"); // press
        expect(b.on_pressed).toHaveBeenCalledTimes(2);

        await (b as any)._disposers.cleanup();
        to("2026-01-04T00:00:00+00:00");
        expect(b.on_pressed).toHaveBeenCalledTimes(2);
    });

    it("counts the first press of a never-pressed button", async () => {
        const state = observable<Record<string, any>>({ "input_button.b": { state: "unknown" } });
        const plugin = { state, request: async (type: string) => type.endsWith("/list") ? [{ id: "b" }] : {} };
        const b = new InputButton("b", {});
        (b as any)._bound_store = { plugin, application: { cleanups: new LifecycleHelper(), logMessage: () => { } } };
        b.on_pressed = vi.fn();
        await (b as any)._register_in_ha();

        runInAction(() => { state["input_button.b"] = { state: "2026-01-01T00:00:00+00:00" } });
        expect(b.on_pressed).toHaveBeenCalledTimes(1);
    });
});
