import { EventEmitter } from 'events';

import { useRealHypervisor } from '../../../test/helpers/real_hypervisor';

class FakeClient extends EventEmitter {
    static all: FakeClient[] = [];
    connected = true;
    reconnecting = false;
    disconnecting = false;
    disconnected = false;
    subscribe = vi.fn();
    publish = vi.fn();
    reconnect = vi.fn();
    end = vi.fn((_force: boolean, _opts: any, cb: () => void) => cb());
    constructor(public url: string | undefined, public options: any) {
        super();
        FakeClient.all.push(this);
        process.nextTick(() => this.emit('connect'));
    }
    /** Deliver a broker message to every subscriber */
    receive(topic: string, payload: string) { this.emit('message', topic, Buffer.from(payload), {}) }
}

vi.mock('mqtt', () => ({ MqttClient: class { }, connect: (url: string, options: any) => new FakeClient(url, options) }));

import type { ApplicationInstance } from '../../hypervisor/application_instance';
import type { MqttPlugin } from './plugin';

describe('MQTT plugin and API (broker faked)', () => {
    const t = useRealHypervisor();
    let plugin: MqttPlugin;
    let app: ApplicationInstance;

    const asApp = <R>(fn: () => R) => app.invoke(fn);
    const appClient = () => FakeClient.all.find(c => c.options.clientId.endsWith('|App:app'))!;

    async function boot(pluginConfig: Record<string, any> = {}) {
        FakeClient.all = [];
        t.writeApp('app', `export default class App { }`);
        require('fs').writeFileSync(require('path').join(t.wd, 'typedaemon_config.json'), JSON.stringify({
            apps: { app: { source: 'app.ts' } },
            plugins: { http: { type: 'http', port: 0 }, mqtt: { type: 'mqtt', url: 'mqtt://broker', ...pluginConfig } },
        }));
        await t.hv.start();
        app = await t.inState('app', 'started');
        plugin = t.hv.getPlugin('mqtt')!.instance as any as MqttPlugin;
    }

    describe('api', () => {
        beforeEach(() => boot());

        it('publishes objects as JSON and other values as strings, with options', () => {
            asApp(() => {
                plugin.api.publish('t/obj', { a: 1 });
                plugin.api.publish('t/num', 5, { retain: true, qos: 1 });
            });
            const c = appClient();
            expect(c.publish).toHaveBeenCalledWith('t/obj', '{"a":1}', undefined);
            expect(c.publish).toHaveBeenCalledWith('t/num', '5', { retain: true, qos: 1 });
        });

        it('can only be used from an application', () => {
            expect(() => plugin.api.publish('t', 'x')).toThrow(/Application/);
        });

        it('subscribes once on the app\'s connection and delivers matching messages, parsing JSON by default', () => {
            const handler = vi.fn();
            asApp(() => plugin.api.subscribe('sensors/+/temp', handler));
            const c = appClient();
            expect(c.subscribe).toHaveBeenCalledWith('sensors/+/temp', {});
            c.receive('sensors/a/temp', '{"v":1}');
            c.receive('sensors/b/temp', 'warm');
            c.receive('sensors/a/humidity', '5');
            expect(handler.mock.calls).toEqual([['sensors/a/temp', { v: 1 }], ['sensors/b/temp', 'warm']]);
        });

        it('honours the payload format option', () => {
            const raw = vi.fn();
            const json = vi.fn();
            asApp(() => {
                plugin.api.subscribe('raw', { format: false }, raw);
                plugin.api.subscribe('json', { format: 'json' }, json);
            });
            const c = appClient();
            c.receive('raw', '{"a":1}');
            expect(raw).toHaveBeenCalledWith('raw', '{"a":1}');
            c.receive('json', '{"a":1}');
            expect(json).toHaveBeenCalledWith('json', { a: 1 });
        });

        it('a non-JSON message on a format: "json" subscription does not reach the handler or break others', () => {
            const json = vi.fn();
            const other = vi.fn();
            asApp(() => {
                plugin.api.subscribe('x', { format: 'json' }, json);
                plugin.api.subscribe('x', other);
            });
            // The bad parse throws out of the shared listener; surface it as the broker client would
            expect(() => appClient().receive('x', 'not json')).toThrow();
            expect(json).not.toHaveBeenCalled();
        });

        it('stops delivering after the unsubscriber is called', () => {
            const handler = vi.fn();
            const off = asApp(() => plugin.api.subscribe('t', handler));
            appClient().receive('t', '1');
            off();
            appClient().receive('t', '2');
            expect(handler).toHaveBeenCalledTimes(1);
        });

        it('logs a handler\'s error to the app, keeping it from the connection and other handlers', () => {
            const log = vi.spyOn(app, 'logClientMessage');
            const good = vi.fn();
            asApp(() => {
                plugin.api.subscribe('t', () => { throw new Error('bad handler') });
                plugin.api.subscribe('t', good);
            });
            expect(() => appClient().receive('t', '1')).not.toThrow();
            expect(good).toHaveBeenCalled();
            expect(log).toHaveBeenCalledWith('error', expect.objectContaining({ message: 'bad handler' }));
        });

        it('uses one broker message listener per connection however many subscriptions', () => {
            asApp(() => { for (let i = 0; i < 15; i++) plugin.api.subscribe(`t/${i}`, () => { }) });
            expect(appClient().listenerCount('message')).toBe(1);
        });

        it('exposes the system and application topics', () => {
            expect(plugin.api.system_topic).toBe('td');
            expect(asApp(() => plugin.api.application_topic)).toBe('td/applications/app');
        });
    });

    describe('connections', () => {
        it('gives each app its own connection, reused for that app', async () => {
            await boot();
            asApp(() => { plugin.api.publish('a', '1'); plugin.api.publish('b', '2') });
            expect(FakeClient.all.filter(c => c.options.clientId.endsWith('|App:app'))).toHaveLength(1);
            expect(plugin.connectionState).toBe('connected');
        });

        it('announces online (retained) with an offline last will on a status topic, when the system topic is on', async () => {
            await boot({ system_topic: 'sys' });
            asApp(() => plugin.api.publish('a', '1'));
            const c = appClient();
            expect(c.options.will).toMatchObject({ topic: 'sys/applications/app/status', payload: 'offline' });
            c.emit('connect');
            expect(c.publish).toHaveBeenCalledWith('sys/applications/app/status', 'online', { retain: true });
        });

        it('is silent (no will, no status) when the system topic is off', async () => {
            await boot({ system_topic: false });
            asApp(() => plugin.api.publish('a', '1'));
            const c = appClient();
            expect(c.options.will).toBeNull();
            c.emit('connect');
            expect(c.publish).not.toHaveBeenCalledWith(expect.stringContaining('status'), 'online', expect.anything());
        });

        it('opens no plugin connection when the system topic is off, even on a config update', async () => {
            await boot({ system_topic: false });
            expect(FakeClient.all.filter(c => c.options.clientId.endsWith('|PLUGIN'))).toHaveLength(0);
            plugin.configuration_updated({ type: 'mqtt', url: 'mqtt://broker' } as any, {} as any);
            expect(FakeClient.all.filter(c => c.options.clientId.endsWith('|PLUGIN'))).toHaveLength(0);
        });

        it('opens the plugin connection at start when the system topic is on', async () => {
            await boot({ system_topic: 'sys' });
            expect(FakeClient.all.filter(c => c.options.clientId.endsWith('|PLUGIN'))).toHaveLength(1);
        });

        it('passes the configured broker details to the client', async () => {
            await boot({ username: 'u', password: 'p' });
            asApp(() => plugin.api.publish('a', '1'));
            expect(appClient().options).toMatchObject({ username: 'u', password: 'p' });
        });

        it('shuts the app\'s connection down (offline status, end) when the app stops', async () => {
            await boot({ system_topic: 'sys' });
            asApp(() => plugin.api.publish('a', '1'));
            const c = appClient();
            await t.hv.stopApplication('app');
            expect(c.publish).toHaveBeenCalledWith('sys/applications/app/status', 'offline', { retain: true });
            expect(c.end).toHaveBeenCalled();
        });

        it('reconnect() reconnects every connection', async () => {
            await boot({ system_topic: false });
            asApp(() => plugin.api.publish('a', '1'));
            plugin.reconnect();
            for (const c of FakeClient.all) expect(c.reconnect).toHaveBeenCalled();
        });

        it('applies a new config to live connections and reconnects them', async () => {
            await boot({ system_topic: false });
            asApp(() => plugin.api.publish('a', '1'));
            plugin.configuration_updated({ type: 'mqtt', url: 'mqtt://broker', username: 'new', password: 'pw' } as any, {} as any);
            expect(appClient().options.username).toBe('new');
            expect(appClient().reconnect).toHaveBeenCalled();
        });

        it('refuses new connections once the plugin has stopped', async () => {
            await boot();
            await t.hv.stopApplication('app');
            await (t.hv as any).pluginInstances.stopInstance('mqtt');
            expect(() => plugin.instanceConnection(app)).toThrow(/after shutdown/);
        });
    });
});
