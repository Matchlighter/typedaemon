import { EventEmitter } from 'events';
import { HyperWrapper } from '../../hypervisor/managed_apps';
import { HomeAssistantPlugin } from './plugin';
import { EntityStore } from './entity_api/store';

describe('HomeAssistantPlugin system entities ("always")', () => {
    const setup = (running: any[] = []) => {
        const hypervisor = Object.assign(new EventEmitter(), { listApplications: () => running });
        const cleanups: (() => void)[] = [];
        const plugin = Object.assign(Object.create(HomeAssistantPlugin.prototype), {
            [HyperWrapper]: { id: 'ha', hypervisor },
            addCleanup: (f: () => void) => cleanups.push(f),
        }) as HomeAssistantPlugin;
        const ensured: string[] = [];
        vi.spyOn(EntityStore, 'forApplication').mockImplementation((_pl, app: any) => ({ ensureSystemEntities: () => { ensured.push(app.id) } }) as any);
        plugin['watchAlwaysSystemEntities']();
        return { plugin, hypervisor, ensured, cleanups };
    };
    const app = (id: string, state: string, settings?: any) => ({
        id, state,
        pluginConfig: (pid: string) => pid == 'ha' ? settings : undefined,
        invoke: (f: () => any) => f(),
        logMessage: vi.fn(),
    });

    afterEach(() => vi.restoreAllMocks());

    it('ensures them for running apps set to "always", and as such apps start', () => {
        const { hypervisor, ensured, cleanups } = setup([
            app('running', 'started', { system_entities: 'always' }),
            app('lazy', 'started'),
        ]);
        expect(ensured).toEqual(['running']);

        hypervisor.emit('app_lifecycle', app('new', 'starting', { system_entities: 'always' }), 'starting');
        hypervisor.emit('app_lifecycle', app('off', 'starting', { system_entities: false }), 'starting');
        hypervisor.emit('app_lifecycle', app('new', 'started', { system_entities: 'always' }), 'started');
        expect(ensured).toEqual(['running', 'new']);

        cleanups.forEach(f => f());
        expect(hypervisor.listenerCount('app_lifecycle')).toBe(0);
    });

    it("logs an unknown value to the app's log instead of throwing", () => {
        const { hypervisor, ensured } = setup();
        const bad = app('bad', 'starting', { system_entities: 'awlays' });
        hypervisor.emit('app_lifecycle', bad, 'starting');
        expect(ensured).toEqual([]);
        expect(bad.logMessage).toHaveBeenCalledWith('error', expect.objectContaining({ message: expect.stringContaining("Unknown 'system_entities'") }));
    });
});
