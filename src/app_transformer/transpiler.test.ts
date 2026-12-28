import * as fs from "fs";
import * as os from "os";
import * as path from "path";

vi.mock("./transpile", async (importOriginal) => {
    const mod = await importOriginal<typeof import("./transpile")>();
    return { ...mod, transpileApp: vi.fn(mod.transpileApp) };
});

import { transpileApp } from "./transpile";
import { AppTranspiler } from "./transpiler";

/** With a real worker. `transpileApp` (mocked) only sees what is transpiled on this thread */
describe("AppTranspiler", () => {
    let dir: string;
    let transpiler: AppTranspiler;
    const file = (name: string) => path.join(dir, name);
    const write = (name: string, source: string) => { fs.writeFileSync(file(name), source); return source };
    const onThisThread = () => vi.mocked(transpileApp).mock.calls.map(c => path.basename(c[1]));

    beforeEach(() => {
        vi.mocked(transpileApp).mockClear();
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "td-transpiler-"));
        transpiler = new AppTranspiler();
    });
    afterEach(() => {
        transpiler.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it("prepares an entrypoint and its relative imports off this thread, cycles included", async () => {
        const main = write("main.ts", `import { a } from "./a"; export const main: number = a;`);
        const a = write("a.ts", `import * as m from "./main"; import "./data.json"; import "lodash"; export const a: number = 1; export const b = () => m;`);
        await transpiler.prepare(file("main.ts"));

        expect(transpiler.transpile(main, file("main.ts")).code).toContain("exports.main");
        expect(transpiler.transpile(a, file("a.ts")).map.sources).toHaveLength(1);
        expect(onThisThread()).toEqual([]);
    });

    it("gives the same output as transpiling on this thread, `resumable` macro included", async () => {
        const source = write("r.ts", `import { resumable } from "@td"; export class A { @resumable async run() { await 1; } }`);
        await transpiler.prepare(file("r.ts"));
        const prepared = transpiler.transpile(source, file("r.ts"));
        expect(onThisThread()).toEqual([]);
        expect(prepared.code).toBe(transpileApp(source, file("r.ts")).code);
    });

    it("transpiles a file again once its content changed", async () => {
        write("main.ts", `export const v = 1;`);
        await transpiler.prepare(file("main.ts"));
        const edited = write("main.ts", `export const v = 2;`);
        expect(transpiler.transpile(edited, file("main.ts")).code).toContain("2");
        expect(onThisThread()).toEqual(["main.ts"]);
    });

    it("leaves files that fail to transpile to `transpile`, which throws the error", async () => {
        const main = write("main.ts", `import "./broken";`);
        const broken = write("broken.ts", `const = ;`);
        await transpiler.prepare(file("main.ts"));
        await transpiler.prepare(file("missing.ts"));
        transpiler.transpile(main, file("main.ts"));
        expect(onThisThread()).toEqual([]);
        expect(() => transpiler.transpile(broken, file("broken.ts"))).toThrow(/broken\.ts/);
    });

    it("gives up on what a stopped worker had pending, and starts a new one later", async () => {
        write("main.ts", `export const v = 1;`);
        const pending = transpiler.prepare(file("main.ts"));
        await new Promise(r => setTimeout(r, 20));
        transpiler.close();
        await pending;
        await transpiler.prepare(file("main.ts"));
        transpiler.transpile(`export const v = 1;`, file("main.ts"));
        expect(onThisThread()).toEqual([]);
    });
});
