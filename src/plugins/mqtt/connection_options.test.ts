import { mqttConnectionOptions } from './connection_options';

describe('mqttConnectionOptions', () => {
    it('honours host + port from config', () => {
        expect(mqttConnectionOptions({ type: 'mqtt', host: 'broker', port: 1884 })).toMatchObject({ host: 'broker', port: 1884 });
    });
    it('falls back to supervisor service host/port/credentials', () => {
        expect(mqttConnectionOptions({ type: 'mqtt' }, { host: 'core-mosquitto', port: 1883, username: 'u', password: 'p' }))
            .toEqual({ host: 'core-mosquitto', port: 1883, username: 'u', password: 'p' });
    });
    it('config wins over supervisor', () => {
        expect(mqttConnectionOptions({ type: 'mqtt', host: 'h', port: 1, username: 'a' }, { host: 'x', port: 2, username: 'b' }))
            .toMatchObject({ host: 'h', port: 1, username: 'a' });
    });
    it('omits unset keys so they cannot clobber a url', () => {
        expect(mqttConnectionOptions({ type: 'mqtt', url: 'mqtt://b:1883' })).toEqual({});
    });
});
