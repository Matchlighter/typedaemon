import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";

import { useTempDir } from "../../test/helpers/fs";
import { saveGeneratedTsconfig, saveGeneratedTypes } from "./generate_tsconfig";

describe("generated tsconfig", () => {
    const tmp = useTempDir();

    /** The files a user project's (skeleton) tsconfig, extending the generated one, compiles */
    async function programFiles() {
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
        return parsed.fileNames.map(f => path.relative(fs.realpathSync(tmp.dir), fs.realpathSync(f))).sort();
    }

    it("includes the project and the generated .d.ts files", async () => {
        expect(await programFiles()).toEqual([
            ".typedaemon/gen.globals.d.ts",
            ".typedaemon/gen.ha_entities.ha.d.ts",
            "applications/app.ts",
        ]);
    });
});
