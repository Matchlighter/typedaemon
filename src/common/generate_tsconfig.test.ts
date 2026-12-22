import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";

import { useTempDir } from "../../test/helpers/fs";
import { generatePluginRegistry, saveGeneratedTsconfig, saveGeneratedTypes } from "./generate_tsconfig";

describe("generated tsconfig", () => {
    const tmp = useTempDir();

    /** A user project's (skeleton) tsconfig, extending the generated one, parsed */
    async function userTsconfig() {
        const hv = { working_directory: tmp.dir, operations_directory: tmp.path(".typedaemon"), currentConfig: {} } as any;
        await saveGeneratedTsconfig(hv);
        await saveGeneratedTypes(hv, "ha_entities.ha", "export {};\n");
        fs.mkdirSync(tmp.path(".typedaemon/app_environments/app"), { recursive: true });
        tmp.write(".typedaemon/app_environments/app/stale.ts", "");
        fs.mkdirSync(tmp.path("applications"));
        tmp.write("applications/app.ts", "");
        fs.copyFileSync(path.join(__dirname, "../../skel/tsconfig.json"), tmp.path("tsconfig.json"));

        const parsed = ts.getParsedCommandLineOfConfigFile(tmp.path("tsconfig.json"), {}, {
            ...ts.sys,
            onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(String(d.messageText)) },
        });
        return parsed;
    }

    const relative = (f: string) => path.relative(fs.realpathSync(tmp.dir), fs.realpathSync(f));

    /** The files the user project compiles */
    async function programFiles() {
        return (await userTsconfig()).fileNames.map(relative).sort();
    }

    function writePackage(dir: string) {
        fs.mkdirSync(tmp.path(dir), { recursive: true });
        tmp.write(`${dir}/package.json`, JSON.stringify({ name: "ha-typegen", types: "./index.d.ts" }));
        tmp.write(`${dir}/index.d.ts`, "export {};\n");
    }

    it("includes the project and the generated .d.ts files", async () => {
        expect(await programFiles()).toEqual([
            ".typedaemon/gen.globals.d.ts",
            ".typedaemon/gen.ha_entities.ha.d.ts",
            "applications/app.ts",
        ]);
    });

    it("resolves ha-typegen to the one copy in .typedaemon, which the generated types augment", async () => {
        writePackage(".typedaemon/node_modules/ha-typegen");
        writePackage("node_modules/ha-typegen");
        const { options } = await userTsconfig();

        const { resolvedModule } = ts.resolveModuleName("ha-typegen", tmp.path("applications/app.ts"), options, ts.sys);
        expect(relative(resolvedModule.resolvedFileName)).toBe(".typedaemon/node_modules/ha-typegen/index.d.ts");
    });
});

const hv = (plugins: any) => ({ currentConfig: { plugins } }) as any;

describe("generatePluginRegistry", () => {
    it("maps plugin ids that have a type to it", () => {
        const out = generatePluginRegistry(hv({
            garage: { type: "mqtt" },
            "my-counter": { type: "counter", source: "./c.ts" },
            local: { source: "./l.ts" },
        }));
        expect(out).toContain(`declare module "@td"`);
        expect(out).toContain(`"garage": "mqtt";`);
        expect(out).toContain(`"my-counter": "counter";`);
        expect(out).not.toContain("local");
    });

    it("is empty without plugins", () => {
        expect(generatePluginRegistry(hv(undefined))).toContain("interface PluginIdRegistry {\n    }");
    });
});
