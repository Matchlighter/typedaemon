import { EventEmitter } from 'events';
import { sharedListener } from './shared_listener';

describe('sharedListener', () => {
    it('attaches one listener to the emitter however many subscribe, and detaches with the last', () => {
        const em = new EventEmitter();
        const offs = Array.from({ length: 20 }, () => sharedListener(em, 'change', () => { }));
        expect(em.listenerCount('change')).toBe(1);
        offs.forEach(off => off());
        expect(em.listenerCount('change')).toBe(0);
    });

    it('returns to baseline after repeated subscribe/unsubscribe', () => {
        const em = new EventEmitter();
        const keep = sharedListener(em, 'change', () => { });
        for (let i = 0; i < 50; i++) sharedListener(em, 'change', () => { })();
        expect(em.listenerCount('change')).toBe(1);
        keep();
        expect(em.listenerCount('change')).toBe(0);
    });

    it('delivers the event args to every subscriber, each subscription separately (even of the same cb)', () => {
        const em = new EventEmitter();
        const cb = jest.fn();
        const off1 = sharedListener(em, 'change', cb);
        sharedListener(em, 'change', cb);
        em.emit('change', 1, 'x');
        expect(cb.mock.calls).toEqual([[1, 'x'], [1, 'x']]);
        off1();
        off1();
        em.emit('change', 2);
        expect(cb).toHaveBeenCalledTimes(3);
    });

    it('keeps events and emitters apart', () => {
        const a = new EventEmitter(), b = new EventEmitter();
        const onA = jest.fn(), onB = jest.fn(), onOther = jest.fn();
        sharedListener(a, 'change', onA);
        sharedListener(b, 'change', onB);
        sharedListener(a, 'other', onOther);
        a.emit('change');
        expect([onA.mock.calls.length, onB.mock.calls.length, onOther.mock.calls.length]).toEqual([1, 0, 0]);
    });

    it('like a plain listener, calls everyone subscribed when the event fired, whoever unsubscribes meanwhile', () => {
        const em = new EventEmitter();
        const second = jest.fn();
        let offSecond = () => { };
        sharedListener(em, 'change', () => offSecond());
        offSecond = sharedListener(em, 'change', second);
        em.emit('change');
        expect(second).toHaveBeenCalledTimes(1);
        em.emit('change');
        expect(second).toHaveBeenCalledTimes(1);
    });
});
