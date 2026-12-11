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
    interface HassLabelRegistry {
        "climate": { name: "Climate Stuff" };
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

    typeTest("take area/label refs where TD filters by area/label", () => {
        assert<Equal<TD.HassLabelRef, "climate" | "Climate Stuff" | "id:climate" | "name:Climate Stuff">>();
        assert<Equal<TD.EntityTypesConfig["labels"], TD.HassLabelRefLike[]>>();

        const search = (criteria: TD.HassEntitySearch) => criteria;
        search({ area: "Lounge", labels: ["id:climate", ["Climate Stuff", "unknown_label"], /night/] });
        search({ area: ["living_room", "name:Living Room"], domain: "light" });
        search({ area: /^Liv/, labels: [(label: string) => label.length > 3] });
        search("light.*[area=Living Room]");
        // @ts-expect-error not a ref, regex or predicate
        search({ area: 42 });
    });
});
