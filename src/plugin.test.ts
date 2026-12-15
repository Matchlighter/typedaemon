import * as fs from "fs";
import { createRequire } from "module";
import * as os from "os";
import * as path from "path";

import { installDaemonModuleResolution, resolveDaemonModule } from "./common/daemon_modules";
import { TYPEDAEMON_PATH } from "./common/util";
import * as sdk from "./plugin";

import { current } from "./hypervisor/current";
import { BaseInstanceClient, HyperWrapper } from "./hypervisor/managed_apps";
import { Plugin, getOrCreateLocalData, makeApiExport } from "./plugins/base";
import { definePlugin } from "./plugins/definition";
import { plgmobx } from "./plugins/mobx";

describe("typedaemon/plugin", () => {
    test("exports the plugin SDK", () => {
        expect(Object.keys(sdk).sort()).toEqual([
            "BaseInstanceClient",
            "HyperWrapper",
            "Plugin",
            "RequireRestart",
            "assert_application_context",
            "bind_callback_env",
            "client_call_safe",
            "current",
            "definePlugin",
            "getOrCreateLocalData",
            "makeApiExport",
            "notePluginAnnotation",
            "peekLocalData",
            "plgmobx",
            "pluginAnnotationDecorator",
        ]);
    });

    test("re-exports the daemon's own objects, not copies", () => {
        expect(sdk.Plugin).toBe(Plugin);
        expect(sdk.BaseInstanceClient).toBe(BaseInstanceClient);
        expect(sdk.HyperWrapper).toBe(HyperWrapper);
        expect(sdk.current).toBe(current);
        expect(sdk.getOrCreateLocalData).toBe(getOrCreateLocalData);
        expect(sdk.makeApiExport).toBe(makeApiExport);
        expect(sdk.plgmobx).toBe(plgmobx);
        expect(sdk.definePlugin).toBe(definePlugin);
    });
});

describe("resolveDaemonModule", () => {
    test("maps TypeDaemon specifiers onto the running daemon's files", () => {
        expect(resolveDaemonModule("typedaemon/plugin")).toBe(path.join(TYPEDAEMON_PATH, "plugin.ts"));
        expect(resolveDaemonModule("typedaemon")).toBe(path.join(TYPEDAEMON_PATH, "index.ts"));
        expect(resolveDaemonModule("@td")).toBe(path.join(TYPEDAEMON_PATH, "index.ts"));
        expect(resolveDaemonModule("@td/ha")).toBe(path.join(TYPEDAEMON_PATH, "plugins/home_assistant/api.ts"));
        expect(resolveDaemonModule("@td/util/func")).toBe(path.join(TYPEDAEMON_PATH, "runtime/util/func.ts"));
    });

    test("leaves other requests alone", () => {
        expect(resolveDaemonModule("mobx")).toBeUndefined();
        expect(resolveDaemonModule("typedaemonx")).toBeUndefined();
        expect(resolveDaemonModule("./plugin")).toBeUndefined();
        expect(resolveDaemonModule("typedaemon/no_such_module")).toBeUndefined();
    });
});

describe("installDaemonModuleResolution", () => {
    test("any Node resolution of a TypeDaemon specifier, from anywhere, names the daemon's file", () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "td-resolve-"));
        try {
            // A package with its own copy of typedaemon next to it: still the daemon's
            fs.mkdirSync(path.join(dir, "node_modules/typedaemon"), { recursive: true });
            fs.writeFileSync(path.join(dir, "node_modules/typedaemon/package.json"), JSON.stringify({ name: "typedaemon", main: "index.js" }));
            fs.writeFileSync(path.join(dir, "node_modules/typedaemon/index.js"), "");

            installDaemonModuleResolution();
            const resolve = createRequire(path.join(dir, "x.js")).resolve;
            expect(resolve("typedaemon")).toBe(path.join(TYPEDAEMON_PATH, "index.ts"));
            expect(resolve("@td/ha")).toBe(path.join(TYPEDAEMON_PATH, "plugins/home_assistant/api.ts"));
            expect(resolve("fs")).toBe("fs");
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe("installDaemonModuleResolution, where Node lacks module.registerHooks", () => {
    afterEach(() => { vi.doUnmock("module"); vi.resetModules() });

    test("throws a clear error, and installs on a later call once it can", async () => {
        let registerHooks: unknown = undefined;
        vi.resetModules();
        vi.doMock("module", async (importOriginal) => {
            const original = await importOriginal<any>();
            return { ...original, default: original.default, get registerHooks() { return registerHooks } };
        });
        const { installDaemonModuleResolution: install } = await import("./common/daemon_modules.js");

        expect(() => install()).toThrow(/needs Node\.js 22\.15 or newer/);

        registerHooks = vi.fn();
        install();
        install();
        expect(registerHooks).toHaveBeenCalledOnce();
    });
});
