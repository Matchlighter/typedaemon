import * as babel from "@babel/core";
import { SourceMapConsumer } from "source-map";

import { compileApp, useResumableHarness } from "../../test/helpers/resumable";
import { APP_BABEL_CONFIG } from ".";

describe("type-only members next to decorated accessors (td-hy4)", () => {
    const h = useResumableHarness();

    /** Like `persistence.property`: a member-expression decorator, which Babel hoists out of the class */
    const persistence = { property: (_target: any, _context: DecoratorContext): any => { } };

    it.each([
        ["abstract", `protected abstract readonly show: any;`],
        ["abstract computed", `abstract [KEY]: any;`],
        ["declare", `declare show: any;`],
        ["static declare", `static declare show: any;`],
        ["definite", `show!: any;`],
        ["definite private", `#show!: any;`],
        ["abstract computed method", `abstract [KEY](): any;`],
        ["abstract computed accessor", `abstract accessor [KEY]: any;`],
    ])("a class with an %s member before them runs", (kind, member) => {
        const { B } = compileApp(`
            const KEY = "show";
            abstract class A {
                ${member}
                @persistence.property accessor a = 1;
                @persistence.property accessor b = 2;
            }
            export class B extends A { }
        `, { persistence });
        const b = new B();
        expect([b.a, b.b]).toEqual([1, 2]);
        if (!kind.includes("accessor")) expect("show" in b).toBe(false); // Babel emits abstract accessors
    });

    it("an anonymous default-exported class runs", () => {
        const { default: A } = compileApp(`
            export default abstract class {
                abstract show: any;
                @persistence.property accessor a = 1;
            }
        `, { persistence });
        expect(new (class extends A { })().a).toBe(1);
    });

    it("a `declare` field leaves the inherited value alone", () => {
        const { B } = compileApp(`
            class A { options = { a: 1 }; }
            export class B extends A {
                declare options: { a: 1 };
                @persistence.property accessor b = 2;
            }
        `, { persistence });
        expect(new B().options).toEqual({ a: 1 });
    });

    it("a @resumable method in the class still runs", async () => {
        const { B } = compileApp(`
            import { resumable } from "typedaemon";
            abstract class A {
                abstract show: any;
                @persistence.property accessor a = 1;
                @resumable async m() { return await Promise.resolve(this.a); }
            }
            export class B extends A { }
        `, { persistence });
        const b = new B();
        await h.boot({ APP: b });
        expect(await b.m()).toBe(1);
    });

    it("source maps point at the original lines", async () => {
        const source = [
            `abstract class A {`,
            `    abstract show: any;`,
            `    @persistence.property accessor a = 1;`,
            `    boom() { throw new Error("boom"); }`,
            `}`,
        ].join("\n");
        const { code, map } = babel.transformSync(source, { ...APP_BABEL_CONFIG, filename: "/virtual/app.ts" })!;
        const lines = code!.split("\n");
        const line = lines.findIndex(l => l.includes("throw new Error(\"boom\")"));
        const consumer = await new SourceMapConsumer(map as any);
        expect(consumer.originalPositionFor({ line: line + 1, column: lines[line].indexOf("throw") })).toMatchObject({ line: 4, column: 13 });
    });
});
