import "../../test/helpers/mock_hypervisor";

import { EventEmitter } from "events";
import { autorun } from "mobx";
import { useTempDir } from "../../test/helpers/fs";
import { ApplicationInstance } from "./application_instance";
import { CrossCallStore } from "./cross_call";

describe("CrossCallStore.crossQueryProperty in a derivation", () => {
    const tmp = useTempDir("td-crossquery-");

    const fakeApp = (uuid: string, state: string, instance: any = {}) => Object.create(ApplicationInstance.prototype, {
        uuid: { value: uuid }, state: { value: state, writable: true }, instance: { value: instance }, invoke: { value: (fn: () => any) => fn() },
    }) as ApplicationInstance;

    const setup = () => {
        const apps: Record<string, any> = { dst: fakeApp('dst', 'stopped', { x: 1 }), other: fakeApp('other', 'started') };
        const hv = Object.assign(new EventEmitter(), { operations_directory: tmp.path(), getApplication: (id: string) => apps[id] });
        return { hv, apps, store: new CrossCallStore(hv as any) };
    };

    it("removes its app_lifecycle listener once unobserved (no leak across observe cycles)", () => {
        const { hv, store, apps } = setup();
        for (let i = 0; i < 20; i++) {
            const dispose = autorun(() => store.crossQueryProperty(apps.src, 'dst', 'x', { fallback: 'undefined' }));
            expect(hv.listenerCount('app_lifecycle')).toBe(1);
            expect(() => dispose()).not.toThrow();
        }
        expect(hv.listenerCount('app_lifecycle')).toBe(0);
    });

    it("re-evaluates when the destination app starts, not on other apps' lifecycle", () => {
        const { hv, store, apps } = setup();
        const seen: any[] = [];
        const dispose = autorun(() => { seen.push(store.crossQueryProperty(apps.src, 'dst', 'x', { fallback: 'undefined' })) });
        hv.emit('app_lifecycle', apps.other, 'started');
        expect(seen).toEqual([undefined]);
        apps.dst.state = 'started';
        hv.emit('app_lifecycle', apps.dst, 'started');
        expect(seen).toEqual([undefined, 1]);
        dispose();
    });

    it("re-evaluates when an already-started destination stops", () => {
        const { hv, store, apps } = setup();
        apps.dst.state = 'started';
        const seen: any[] = [];
        const dispose = autorun(() => { seen.push(store.crossQueryProperty(apps.src, 'dst', 'x', { fallback: 'undefined' })) });
        apps.dst.state = 'stopping';
        hv.emit('app_lifecycle', apps.dst, 'stopping');
        expect(seen).toEqual([1, undefined]);
        dispose();
    });
});
