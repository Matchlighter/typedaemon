// Imported nearly everywhere: keep value imports to leaf modules, or every importer pulls in the whole Hypervisor
import type { ApplicationInstance } from "./application_instance";
import { BaseInstance, CurrentHypervisor, CurrentInstanceStack } from "./managed_apps";
import type { PluginInstance } from "./plugin_instance";
import { implementCurrent } from "./safe_current";

export const current = {
    get applicationStack() { return CurrentInstanceStack.getStore() },
    get instance() {
        const stack = current.applicationStack || [];
        return stack[stack.length - 1];
    },
    get application() {
        return current.stackItem(inst => inst.kind == "application") as ApplicationInstance;
    },
    get plugin() {
        return current.stackItem(inst => inst.kind == "plugin") as PluginInstance;
    },
    get hypervisor() {
        return current.instance?.hypervisor || CurrentHypervisor.getStore();
    },
    stackItem(filter: (inst: BaseInstance<any, any, any>) => boolean) {
        const stack = current.applicationStack || [];
        for (let i = stack.length - 1; i >= 0; i--) {
            if (filter(stack[i])) return stack[i];
        }
        return null;
    },
}

implementCurrent(current);
