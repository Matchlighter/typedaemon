import * as fs from "node:fs";
import { Plugin, HyperWrapper, current, definePlugin } from "typedaemon/plugin";

class Probe extends Plugin {
    async initialize() {
        fs.writeFileSync("/config/probe-esm-type-module.json", JSON.stringify({
            // Only the daemon's own Plugin/HyperWrapper/current give these: a second copy of the SDK would not
            wrapped: this[HyperWrapper] != null,
            hasHypervisor: current.hypervisor != null,
            started_with: this.config.marker,
        }));
    }
    configuration_updated() { }
}

export default definePlugin({ load: () => Probe });
