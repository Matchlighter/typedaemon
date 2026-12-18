import { autocleanEntities, autoCleanEntitiesKey, entityBackendsKey, registerAutocleaner, type AutoCleanEntry } from "./auto_cleaning";
import { HyperWrapper } from "../../../hypervisor/managed_apps";

function setup(registry: Record<string, AutoCleanEntry>, tracked: string[] = []) {
    const plugin = { [HyperWrapper]: { id: 'ha' } } as any;
    const key = autoCleanEntitiesKey(plugin);
    const kv: Record<string, any> = { [key]: registry };
    const destroyed: any[] = [];
    registerAutocleaner({ key: 'test', make_entry: () => ({}), destroy_entity: async (opts) => { destroyed.push(opts) } });
    const store = {
        plugin,
        tracked_entities: new Set(tracked.map(uuid => ({ uuid, domain: 'sensor' }))),
        application: {
            persistedStorage: {
                getValue: (k: string) => kv[k],
                setValue: (k: string, v: any) => { kv[k] = v },
                objectSet: (k: string, sub: string, v: any) => { if (v === undefined) delete kv[k][sub]; else kv[k][sub] = v },
            },
        },
    } as any;
    return { store, kv, destroyed, key };
}

const entry = (uuid: string): AutoCleanEntry => ({ uuid, cleaner_key: 'test', cleaner_opts: { id: uuid } });

describe('autocleanEntities', () => {
    it('destroys every entry the app no longer tracks and keeps the tracked ones', async () => {
        const { store, kv, destroyed, key } = setup({ 'a-sensor': entry('a'), 'b-sensor': entry('b') }, ['b']);
        expect(await autocleanEntities(store)).toEqual([]);
        expect(destroyed).toEqual([{ id: 'a' }]);
        expect(Object.keys(kv[key])).toEqual(['b-sensor']);
    });

    it('forgets where removed entities were created, and only those (hand-registered ones stay)', async () => {
        const { store, kv } = setup({ 'a-sensor': entry('a'), 'b-sensor': entry('b') }, ['b']);
        const backends = entityBackendsKey(store.plugin);
        kv[backends] = { 'a-sensor': entry('a'), 'b-sensor': entry('b'), 'h-sensor': entry('h') };
        await autocleanEntities(store);
        expect(Object.keys(kv[backends])).toEqual(['b-sensor', 'h-sensor']);
    });

    it('keeps an entry whose HA removal failed (so a later run retries it) and reports it', async () => {
        const { store, kv, destroyed, key } = setup({ 'a-sensor': { ...entry('a'), cleaner_key: 'boom' }, 'b-sensor': entry('b') });
        registerAutocleaner({ key: 'boom', make_entry: () => ({}), destroy_entity: async () => { throw new Error('ha down') } });
        const failures = await autocleanEntities(store);
        expect(failures).toEqual([{ uuid: 'a', error: expect.objectContaining({ message: 'ha down' }) }]);
        expect(destroyed).toEqual([{ id: 'b' }]);
        expect(Object.keys(kv[key])).toEqual(['a-sensor']);
    });
});
