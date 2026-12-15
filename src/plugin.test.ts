import * as path from "path";

import { resolveDaemonModule } from "./common/daemon_modules";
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
