import { observable, runInAction } from 'mobx';
import { HyperWrapper } from '../../hypervisor/managed_apps';
import { HomeAssistantPlugin } from './plugin';

// Apps start once plugins have: the HA plugin must not count as started before its store has synced
describe('HomeAssistantPlugin first sync', () => {
    const setup = () => {
        const registry = observable({ isInitialized: false });
        const store = observable({
            ha_config: undefined as any,
            registries: { stateRegistry: registry },
            get isInitialized() { return !!this.ha_config && registry.isInitialized },
        });
        const logMessage = vi.fn();
        const plugin = Object.assign(Object.create(HomeAssistantPlugin.prototype), {
            [HyperWrapper]: { id: 'ha', logMessage },
            _synced_store: store,
        }) as HomeAssistantPlugin;
        return { plugin, store, registry, logMessage, awaitFirstSync: () => (plugin as any).awaitFirstSync() as Promise<void> };
    };

    afterEach(() => { vi.useRealTimers() });

    it('waits until the store is initialized', async () => {
        const { store, registry, awaitFirstSync } = setup();
        let done = false;
        const p = awaitFirstSync().then(() => { done = true });
        await Promise.resolve();
        runInAction(() => { registry.isInitialized = true });
        await Promise.resolve();
        expect(done).toBe(false);
        runInAction(() => { store.ha_config = {} });
        await p;
        expect(done).toBe(true);
    });

    it('gives up with a warning naming what is pending', async () => {
        vi.useFakeTimers();
        const { awaitFirstSync, logMessage } = setup();
        const p = awaitFirstSync();
        await vi.advanceTimersByTimeAsync(30_000);
        await p;
        expect(logMessage).toHaveBeenCalledWith('warn', expect.stringMatching(/pending: stateRegistry, config/));
    });
});
