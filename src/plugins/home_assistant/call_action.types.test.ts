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

describe("callAction typing", () => {
    typeTest("plugin: types data and target of known services", () => {
        plugin.callAction("light.turn_on", { brightness: 100 }, { entity_id: "light.kitchen" });
        plugin.callAction("light.turn_on");
        plugin.callAction("notify.persistent_notification", { message: "hi" });

        // @ts-expect-error wrong data type
        plugin.callAction("light.turn_on", { brightness: "x" });
        // @ts-expect-error unknown data key
        plugin.callAction("light.turn_on", { nope: 1 });
        // @ts-expect-error required field missing
        plugin.callAction("notify.persistent_notification", {});
        // @ts-expect-error no target declared
        plugin.callAction("notify.persistent_notification", { message: "hi" }, { entity_id: "light.kitchen" });
    });

    typeTest("plugin: unknown services stay callable (loose)", () => {
        plugin.callAction("custom.thing", { anything: 1 }, { entity_id: "x.y" });
    });

    typeTest("plugin/api: a plain string service name is callable, untyped", () => {
        const service: string = "light.turn_on";
        plugin.callAction(service);
        plugin.callAction(service, { anything: 1 }, { entity_id: "light.kitchen" });
        api.callAction(service, { anything: 1 });
    });

    typeTest("api: types data and target of known services", () => {
        api.callAction("light.turn_on", { brightness: 100 }, { entity_id: "light.kitchen" });
        api.callAction("custom.thing", { anything: 1 });

        // @ts-expect-error wrong data type
        api.callAction("light.turn_on", { brightness: "x" });
        // @ts-expect-error required field missing
        api.callAction("notify.persistent_notification");
        // @ts-expect-error no target declared
        api.callAction("notify.persistent_notification", { message: "hi" }, { entity_id: "light.kitchen" });
    });

    typeTest("queryAction: typed like callAction", () => {
        api.queryAction("light.turn_on", { brightness: 100 }, { entity_id: "light.kitchen" });
        plugin.queryAction("custom.thing", { anything: 1 });

        // @ts-expect-error wrong data type
        api.queryAction("light.turn_on", { brightness: "x" });
        // @ts-expect-error required field missing
        plugin.queryAction("notify.persistent_notification", {});
    });

    typeTest("callService (deprecated): still typed", () => {
        api.callService("light.turn_on", { brightness: 100 }, { entity_id: "light.kitchen" });
        plugin.callService("custom.thing", { anything: 1 });

        // @ts-expect-error wrong data type
        api.callService("light.turn_on", { brightness: "x" });
        // @ts-expect-error wrong data type
        plugin.callService("light.turn_on", { brightness: "x" });
    });
});
