const fs = require("node:fs");
const { Plugin, HyperWrapper, current, definePlugin } = require("typedaemon/plugin");

class Probe extends Plugin {
    async initialize() {
        fs.writeFileSync("/config/probe-cjs-control.json", JSON.stringify({
            // Only the daemon's own Plugin/HyperWrapper/current give these: a second copy of the SDK would not
            wrapped: this[HyperWrapper] != null,
            hasHypervisor: current.hypervisor != null,
            started_with: this.config.marker,
        }));
    }
    configuration_updated() { }
}

module.exports = definePlugin({ load: () => Probe });
