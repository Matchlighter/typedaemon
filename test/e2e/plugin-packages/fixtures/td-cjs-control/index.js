const fs = require("node:fs");
const { Plugin, current, definePlugin } = require("typedaemon/plugin");

class Probe extends Plugin {
    async initialize() {
        fs.writeFileSync("/config/probe-cjs-control.json", JSON.stringify({
            // Only the daemon's own `current` knows these: a second copy of the SDK would not
            isCurrentPlugin: current.plugin?.instance === this,
            hasHypervisor: current.hypervisor != null,
            started_with: this.config.marker,
        }));
    }
    configuration_updated() { }
}

module.exports = definePlugin({ load: () => Probe });
