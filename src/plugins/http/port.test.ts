import { DEFAULT_HTTP_PORT, resolveHttpPort } from './plugin';

describe('resolveHttpPort', () => {
    it('defaults to 9000', () => {
        expect(DEFAULT_HTTP_PORT).toBe(9000);
        expect(resolveHttpPort({ type: 'http' })).toBe(9000);
    });
    it('honours the configured port', () => expect(resolveHttpPort({ type: 'http', port: 9123 })).toBe(9123));
});
