import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { HyperWrapper } from '../../hypervisor/managed_apps';
import { HomeAssistantPlugin } from './plugin';

const COMPATIBLE = async () => ({ protocol: 1, min_protocol: 1, version: "0.9.0", loaded: true });
const ABSENT = async () => { throw { code: "unknown_command", message: "Unknown command." } };
const BOTH = ["mqtt", "typedaemon"];

let operations_directory: string;
beforeEach(() => { operations_directory = fs.mkdtempSync(path.join(os.tmpdir(), "td-backend-kind-")) });
afterEach(() => { fs.rmSync(operations_directory, { recursive: true, force: true }) });

/** One TypeDaemon start: a plugin on the shared operations directory, with HA answering `info` to `typedaemon/info` */
function start({ entities, components = BOTH, state = "RUNNING", info = COMPATIBLE, mqtt = true }: { entities?: any, components?: string[], state?: string, info?: () => Promise<any>, mqtt?: boolean } = {}) {
    const logMessage = vi.fn();
    const request = vi.fn(info);
    const plugin = Object.create(HomeAssistantPlugin.prototype);
    const props = {
        config: { entities },
        _ha_api: { sendMessagePromise: async () => ({ components, state }) },
        request,
        mqttPlugin: () => mqtt ? {} : undefined,
        [HyperWrapper]: { id: "ha", logMessage, hypervisor: { operations_directory } },
    };
    for (const key of Reflect.ownKeys(props)) Object.defineProperty(plugin, key, { value: props[key as any], writable: true });
    return { plugin: plugin as HomeAssistantPlugin, logMessage, request, kind: () => (plugin as HomeAssistantPlugin).entityBackendKind() };
}

describe("HomeAssistantPlugin.entityBackendKind", () => {
    it("follows the `entities` option without asking HA", async () => {
        for (const [entities, kind] of [["mqtt", "mqtt"], ["integration", "websocket"]]) {
            const td = start({ entities });
            expect(await td.kind()).toBe(kind);
            expect(td.request).not.toHaveBeenCalled();
        }
        await expect(start({ entities: "pigeon" }).kind()).rejects.toThrow(/Unknown 'entities' option/);
    });

    it("defaults to the integration when it works, also with MQTT set up", async () => {
        expect(await start().kind()).toBe("websocket");
    });

    it("stays on the integration once used, whatever HA has loaded", async () => {
        await start().kind();
        expect(await start({ components: ["mqtt"], state: "STARTING", info: ABSENT }).kind()).toBe("websocket");
        expect(await start({ components: ["mqtt"], info: ABSENT }).kind()).toBe("websocket");
    });

    it("remembers a registration through the integration as using it", async () => {
        const { plugin } = start({ info: ABSENT });
        plugin.rememberIntegration();
        await vi.waitFor(() => expect(fs.readdirSync(operations_directory)).toHaveLength(1));
        await vi.waitFor(async () => expect(await start({ info: ABSENT }).kind()).toBe("websocket"));
    });

    it("forgets it with `entities: \"mqtt\"`", async () => {
        await start().kind();
        await start({ entities: "mqtt" }).kind();
        expect(await start({ info: ABSENT }).kind()).toBe("mqtt");
    });

    it.each([
        ["too old", ABSENT, /too old for entities/],
        ["not set up", async () => ({ ...await COMPATIBLE(), loaded: false }), /isn't set up/],
        ["not answering", async () => { throw new Error("Connection lost") }, /couldn't be checked/],
    ])("uses MQTT, for this start only, while a never-used integration is %s", async (_, info, message) => {
        const td = start({ info });
        expect(await td.kind()).toBe("mqtt");
        expect(td.logMessage.mock.calls).toEqual([["warn", expect.stringMatching(message)]]);
        expect(await start().kind()).toBe("websocket");
    });

    it("uses MQTT while HA is starting, though it hasn't loaded its MQTT integration either", async () => {
        const td = start({ components: [], state: "STARTING", info: ABSENT });
        expect(await td.kind()).toBe("mqtt");
        expect(td.logMessage).not.toHaveBeenCalled();
    });

    it.each([[true], [false]])("waits for the integration, with a warning, when nothing is set up (MQTT plugin: %s)", async (mqtt) => {
        const td = start({ components: [], info: ABSENT, mqtt });
        expect(await td.kind()).toBe("websocket");
        expect(td.logMessage).toHaveBeenCalledWith("warn", expect.stringMatching(/No entity backend is set up/));
        expect(await start({ components: ["mqtt"], info: ABSENT }).kind()).toBe("mqtt"); // Not remembered
    });

    it("picks once per start, so all apps get the same", async () => {
        const td = start({ info: ABSENT });
        expect(await Promise.all([td.kind(), td.kind()])).toEqual(["mqtt", "mqtt"]);
        td.request.mockImplementation(COMPATIBLE);
        expect(await td.kind()).toBe("mqtt");
        expect(td.request).toHaveBeenCalledTimes(1);
    });
});
