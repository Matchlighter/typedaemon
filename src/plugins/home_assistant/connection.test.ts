import { partialHaConnection, resolveHaConnection } from './connection';

describe('resolveHaConnection', () => {
    it('uses the configured url and token', () => {
        expect(resolveHaConnection({ url: 'http://ha:8123', access_token: 't' }, {})).toEqual({ url: 'http://ha:8123', access_token: 't' });
    });

    it('does not treat an empty SUPERVISOR_TOKEN as the Supervisor', () => {
        expect(() => resolveHaConnection({}, { SUPERVISOR_TOKEN: '' })).toThrow(/`url` and `access_token`/);
        expect(partialHaConnection({}, { SUPERVISOR_TOKEN: '' }).url).toBeUndefined();
    });

    it('falls back to the Supervisor proxy and token under the Supervisor', () => {
        expect(resolveHaConnection({}, { SUPERVISOR_TOKEN: 's' })).toEqual({ url: 'http://supervisor/core', access_token: 's' });
        expect(resolveHaConnection({ url: 'http://ha:8123' }, { SUPERVISOR_TOKEN: 's' })).toEqual({ url: 'http://ha:8123', access_token: 's' });
    });

    it('explains what is missing outside the Supervisor', () => {
        expect(() => resolveHaConnection({}, {})).toThrow(/`url` and `access_token`/);
        expect(() => resolveHaConnection({ url: 'http://ha:8123' }, {})).toThrow(/`access_token`/);
        expect(() => resolveHaConnection({ access_token: 't' }, {})).toThrow(/`url`/);
    });
});
