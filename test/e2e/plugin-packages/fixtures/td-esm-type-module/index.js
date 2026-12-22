import * as fs from "node:fs";
import { Plugin, current, definePlugin } from "typedaemon/plugin";

class Probe extends Plugin {
    async initialize() {
        fs.writeFileSync("/config/probe-esm-type-module.json", JSON.stringify({
            // Only the daemon's own `current` knows these: a second copy of the SDK would not
            isCurrentPlugin: current.plugin?.instance === this,
            hasHypervisor: current.hypervisor != null,
            started_with: this.config.marker,
        }));
    }
    configuration_updated() { }
}

export default definePlugin({ load: () => Probe });
