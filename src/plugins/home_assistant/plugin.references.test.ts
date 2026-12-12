import { HAWebMobXStore } from '@matchlighter/ha-mobx-store';
import { CurrentHypervisor } from '../../hypervisor/hypervisor';
import { resolveReference, saveReference } from '../../runtime/resumable/references';
import './plugin'; // registers the "ha" reference kind

const hass = (state: string) => ({
    config: {},
    states: { "light.kitchen": { entity_id: "light.kitchen", state, attributes: {}, last_changed: "", last_updated: "" } },
    entities: {}, devices: { dev1: { id: "dev1", name: "Bulb", labels: [] } }, areas: {}, floors: {}, labels: {},
}) as any;

describe('HA model references in resumables', () => {
    const plugins: Record<string, any> = {};
    const hv = {
        listPlugins: () => Object.entries(plugins).map(([id, instance]) => ({ id, instance })),
        getPlugin: (id: string) => plugins[id] && { id, instance: plugins[id] },
    } as any;
    const inHv = <T>(f: () => T) => CurrentHypervisor.run(hv, f);

    beforeEach(() => {
        for (const k of Object.keys(plugins)) delete plugins[k];
        plugins.other = { _synced_store: new HAWebMobXStore(hass("off")) };
        plugins.home_assistant = { _synced_store: new HAWebMobXStore(hass("on")) };
    });

    it('saves a store model as plugin + type + id, and resolves the live model (of that plugin) back', () => {
        const store = plugins.home_assistant._synced_store;
        const light = store.get("state", "light.kitchen");
        const saved = inHv(() => saveReference(light));
        expect(saved).toEqual({ kind: "ha", ref: { plugin: "home_assistant", type: "state", id: "light.kitchen" } });

        // A restart brings a new store; the reference finds the new live object
        plugins.home_assistant = { _synced_store: new HAWebMobXStore(hass("off")) };
        const resolved = inHv(() => resolveReference(JSON.parse(JSON.stringify(saved))));
        // (an unobserved frontend-store get() makes a new object each call, so compare what it is, not identity)
        expect(plugins.home_assistant._synced_store.identify(resolved)).toEqual({ type: "state", id: "light.kitchen" });
        expect((resolved as any).state).toBe("off");
    });

    it('leaves non-model objects alone', () => {
        expect(inHv(() => saveReference({ entity_id: "light.kitchen" }))).toBeUndefined();
    });

    it('fails clearly when the model or plugin is gone', () => {
        expect(() => inHv(() => resolveReference({ kind: "ha", ref: { plugin: "home_assistant", type: "device", id: "nope" } })))
            .toThrow(/HA device 'nope'.*no longer exists/);
        expect(() => inHv(() => resolveReference({ kind: "ha", ref: { plugin: "gone", type: "device", id: "dev1" } })))
            .toThrow(/plugin 'gone' isn't running/);
    });
});
