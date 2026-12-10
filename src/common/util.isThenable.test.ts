import { isThenable } from './util';

describe('isThenable', () => {
    it('accepts promises and thenables', () => {
        expect(isThenable(Promise.resolve())).toBe(true);
        expect(isThenable({ then() { } })).toBe(true);
    });

    it('rejects everything else without throwing', () => {
        for (const v of [null, undefined, 0, 'then', {}, { then: 1 }, () => { }]) expect(isThenable(v)).toBe(false);
    });
});
