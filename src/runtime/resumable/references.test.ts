import { Deferred, compileApp, useResumableHarness } from "../../../test/helpers/resumable";
import { defineReferenceType } from "./references";

/** Live objects, as a plugin's store would hold them; replaced on "restart" so identity must come from resolving */
class Thing { constructor(readonly id: string, public value = 0) { } }
const Things = { byId: new Map<string, Thing>(), get(id: string) { return this.byId.get(id) } };
const reload = () => { Things.byId = new Map([["a", new Thing("a", 1)], ["b", new Thing("b", 2)]]) };

defineReferenceType<string>("test:thing", {
    identify: (v) => v instanceof Thing && Things.get(v.id) === v ? v.id : undefined,
    resolve: (id) => {
        const t = Things.get(id);
        if (!t) throw new Error(`thing ${id} is gone`);
        return t;
    },
});

const source = `
import { resumable } from "typedaemon";
export class W {
    out;
    @resumable async m() {
        const t = Things.get("a");
        const held = { list: [t, t] };
        await Deferred.get("d");
        this.out = { same: t === Things.get("a"), shared: held.list[0] === held.list[1], value: t.value };
    }
}`;

describe("resumable references", () => {
    const h = useResumableHarness();

    beforeEach(reload);

    it("saves a registered live object by reference and resolves the live one on resume", async () => {
        const { W } = compileApp(source, { Deferred, Things });
        const w1 = new W();
        await h.boot({ APP: w1 });
        new Deferred("d");
        w1.m();
        const persisted = await h.shutdown();
        expect(JSON.stringify(persisted)).toContain('"kind":"test:thing","ref":"a"');

        reload();
        Things.get("a")!.value = 42;
        const w = new W();
        await h.boot({ APP: w });
        Deferred.get("d").resolve(1);
        await new Promise(r => setImmediate(r));
        expect(w.out).toEqual({ same: true, shared: true, value: 42 });
    });

    it("fails the resume when the object is gone", async () => {
        const { W } = compileApp(source, { Deferred, Things });
        const w1 = new W();
        await h.boot({ APP: w1 });
        new Deferred("d");
        w1.m();
        await h.shutdown();

        Things.byId = new Map();
        const store = await h.boot({ APP: new W() });
        expect(store.list().map(r => [r.status, (r as any).failure?.error])).toEqual([["failed", expect.stringContaining("thing a is gone")]]);
    });
});
