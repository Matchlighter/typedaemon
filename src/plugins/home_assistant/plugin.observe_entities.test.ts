import '../../hypervisor/hypervisor'; // load order: the plugin module is part of an import cycle rooted there
import { EventEmitter } from 'events';
import { HyperWrapper } from '../../hypervisor/managed_apps';
import { HomeAssistantPlugin } from './plugin';

// observeAppEntities runs once per dashboard subscriber × app (td-7w4.21): it must not fan out onto the shared emitters
describe('HomeAssistantPlugin.observeAppEntities', () => {
    const setup = () => {
        const plugin = Object.assign(Object.create(HomeAssistantPlugin.prototype), {
            [HyperWrapper]: { id: 'ha' },
            entityEvents: new EventEmitter(),
            appEntities: () => [],
        }) as HomeAssistantPlugin;
        const app = (id: string) => ({ id, persistedStorage: new EventEmitter() }) as any;
        return { plugin, app, entityEvents: plugin.entityEvents as unknown as EventEmitter };
    };

    it('notifies only for its app, and many observers share one listener per emitter', () => {
        const { plugin, app, entityEvents } = setup();
        const apps = ['a', 'b', 'c', 'd', 'e', 'f'].map(app);
        const cbs = apps.map(() => jest.fn());
        const offs = [...apps, ...apps].map((a, i) => plugin.observeAppEntities(a, cbs[i % apps.length]));
        expect(entityEvents.listenerCount('change')).toBe(1);
        expect(apps[0].persistedStorage.listenerCount('change')).toBe(1);

        entityEvents.emit('change', apps[1]);
        expect(cbs.map(c => c.mock.calls.length)).toEqual([0, 2, 0, 0, 0, 0]);

        offs.forEach(off => off());
        expect(entityEvents.listenerCount('change')).toBe(0);
        expect(apps[0].persistedStorage.listenerCount('change')).toBe(0);
    });
});
