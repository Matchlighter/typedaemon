/**
 * Child-process entry for `runNodeHypervisor` (node_hypervisor.ts): boots a real Hypervisor over `<config dir>` in a
 * plain Node process, runs `<check file>` against it and prints its result, then shuts down.
 */
import * as path from "path";

import { HostModuleGraph } from "../../src/common/host_modules";
import { Hypervisor } from "../../src/hypervisor/hypervisor";
import { RESULT_MARKER } from "./node_hypervisor";

async function main([wd, checkFile]: string[]) {
    const hv = new Hypervisor({ working_directory: wd, no_watching: true });
    let result: any, error: any;
    try {
        await hv.start();
        // Loaded like a config file, so its `typedaemon/*` imports are the running daemon's modules
        const check = new HostModuleGraph().load(path.resolve(checkFile));
        result = await (check.default ?? check)(hv);
    } catch (ex) {
        error = ex?.stack ?? String(ex);
    }
    await hv.shutdown().catch(() => { });
    process.stdout.write("\n" + RESULT_MARKER + JSON.stringify({ result, error }) + "\n");
    process.exit(0);
}

if (require.main === module) main(process.argv.slice(2));
