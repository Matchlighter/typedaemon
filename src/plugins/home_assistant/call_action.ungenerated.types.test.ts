// No `declare module "ha-typegen"` augmentation: service types not generated. Checked in its own program
// (tsconfig.spec.ungenerated.json), since augmentations in other type tests are global.
import { typeTest } from "../../../test/helpers/types";

declare const plugin: import("./plugin").HomeAssistantPlugin;
declare const api: import("./api").HomeAssistantApi;

describe("callAction typing (ungenerated)", () => {
    typeTest("any service, data and target are accepted", () => {
        const service: string = "light.turn_on";
        plugin.callAction("light.turn_on", { brightness: 100 }, { entity_id: "light.kitchen" });
        plugin.callAction(service, { anything: 1 });
        api.callAction("custom.thing");
        api.callAction(service, {}, { area_id: "kitchen" });
    });
});
