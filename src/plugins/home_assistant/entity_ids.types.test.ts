import { typeTest } from "../../../test/helpers/types";

import type * as TD from "../../index";

// What a generated `gen.ha_entities.<id>.d.ts` contributes (it augments ha-typegen, which @td re-exports)
declare module "ha-typegen" {
    interface HassTypegenConfig { loose: true }
    interface HassEntityIdRegistry {
        "light.kitchen": true;
        "light.porch": true;
        "sensor.humidity": true;
    }
    interface HassAreaRegistry {
        "living_room": { name: "Living Room"; aliases: ["Lounge"] };
    }
}

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
const assert = <T extends true>() => { };

describe("@td entity types", () => {
    typeTest("re-export ha-typegen's helpers, filled by its augmented registries", () => {
        assert<Equal<TD.HassEntityIds, "light.kitchen" | "light.porch" | "sensor.humidity">>();
        assert<Equal<TD.HassEntityIdsOf<"light">, "light.kitchen" | "light.porch">>();
        assert<Equal<TD.HassLightIds, "light.kitchen" | "light.porch">>();
        assert<Equal<TD.HassSensorIds, "sensor.humidity">>();
        assert<Equal<TD.HassAreaId, "living_room">>();
    });

    typeTest("stay loose: unknown entity IDs and record keys are accepted", () => {
        const known: TD.HassEntityIdLike = "light.kitchen";
        const unknown: TD.HassEntityIdLike = "light.not_generated";
        const target: TD.HassEntityServiceTarget = { entity_id: ["light.porch", "switch.other"], area_id: "living_room" };
        const states = {} as TD.HassEntityRecord<number>;
        const n: number = states["light.kitchen"] + states["sensor.other"];
        void [known, unknown, target, n];
    });
});
