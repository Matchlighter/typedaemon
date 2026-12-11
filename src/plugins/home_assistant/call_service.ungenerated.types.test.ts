// No `declare module "ha-typegen"` augmentation: service types not generated. Checked in its own program
// (tsconfig.spec.ungenerated.json), since augmentations in other type tests are global.
import { typeTest } from "../../../test/helpers/types";

declare const plugin: import("./plugin").HomeAssistantPlugin;
declare const api: import("./api").HomeAssistantApi;

describe("callService typing (ungenerated)", () => {
    typeTest("any service, data and target are accepted", () => {
        const service: string = "light.turn_on";
        plugin.callService("light.turn_on", { brightness: 100 }, { entity_id: "light.kitchen" });
        plugin.callService(service, { anything: 1 });
        api.callService("custom.thing");
        api.callService(service, {}, { area_id: "kitchen" });
    });
});
