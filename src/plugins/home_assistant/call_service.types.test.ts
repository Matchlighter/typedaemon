import type { HassEntityServiceTarget } from "ha-typegen";

import { typeTest } from "../../../test/helpers/types";

// Shaped like the generated `ha_entities.<id>.d.ts` (TD generates in loose mode)
declare module "ha-typegen" {
    interface HassTypegenConfig {
        loose: true;
    }
    interface HassServiceRegistry {
        "light.turn_on": {
            data: { brightness?: number };
            target: HassEntityServiceTarget<"light.kitchen">;
        };
        "notify.persistent_notification": {
            data: { message: string; title?: string };
        };
    }
}

declare const plugin: import("./plugin").HomeAssistantPlugin;
declare const api: import("./api").HomeAssistantApi;

describe("callService typing", () => {
    typeTest("plugin: types data and target of known services", () => {
        plugin.callService("light.turn_on", { brightness: 100 }, { entity_id: "light.kitchen" });
        plugin.callService("light.turn_on");
        plugin.callService("notify.persistent_notification", { message: "hi" });

        // @ts-expect-error wrong data type
        plugin.callService("light.turn_on", { brightness: "x" });
        // @ts-expect-error unknown data key
        plugin.callService("light.turn_on", { nope: 1 });
        // @ts-expect-error required field missing
        plugin.callService("notify.persistent_notification", {});
        // @ts-expect-error no target declared
        plugin.callService("notify.persistent_notification", { message: "hi" }, { entity_id: "light.kitchen" });
    });

    typeTest("plugin: unknown services stay callable (loose)", () => {
        plugin.callService("custom.thing", { anything: 1 }, { entity_id: "x.y" });
    });

    typeTest("plugin/api: a plain string service name is callable, untyped", () => {
        const service: string = "light.turn_on";
        plugin.callService(service);
        plugin.callService(service, { anything: 1 }, { entity_id: "light.kitchen" });
        api.callService(service, { anything: 1 });
    });

    typeTest("api: types data and target of known services", () => {
        api.callService("light.turn_on", { brightness: 100 }, { entity_id: "light.kitchen" });
        api.callService("custom.thing", { anything: 1 });

        // @ts-expect-error wrong data type
        api.callService("light.turn_on", { brightness: "x" });
        // @ts-expect-error required field missing
        api.callService("notify.persistent_notification");
        // @ts-expect-error no target declared
        api.callService("notify.persistent_notification", { message: "hi" }, { entity_id: "light.kitchen" });
    });
});
