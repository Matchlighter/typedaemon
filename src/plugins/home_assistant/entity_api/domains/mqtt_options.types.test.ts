import { typeTest } from "../../../../../test/helpers/types";

type Entities = import("../../api").HomeAssistantApi["entity"];
declare const entity: Entities;

describe("`mqtt` entity options typing", () => {
    typeTest("takes each domain's MQTT discovery options under `mqtt`", () => {
        new entity.switch("s", { icon: "mdi:x", mqtt: { qos: 1, retain: true, optimistic: true, encoding: "" } });
        entity.switch({ id: "s", mqtt: { qos: 2 } });
        new entity.binary_sensor("b", { device_class: "motion", mqtt: { expire_after: 30, off_delay: 5 } });
        new entity.sensor("t", { mqtt: { expire_after: 30, last_reset_value_template: "{{ value_json.lr }}" } });
        new entity.text("x", { mqtt: { command_template: "{{ value }}" } });

        // @ts-expect-error read-only domains have no `retain`/`optimistic`
        new entity.sensor("t", { mqtt: { retain: true } });
        // @ts-expect-error HA's MQTT has no remote
        new entity.remote("r", { mqtt: { qos: 1 } });
        // @ts-expect-error not an MQTT option
        new entity.switch("s", { mqtt: { icon: "mdi:x" } });
    });

    typeTest("still takes them at the top level (deprecated, for one release)", () => {
        new entity.switch("s", { qos: 1, retain: true });
        entity.binary_sensor({ id: "b", expire_after: 30 });
        // @ts-expect-error only the domain's own MQTT options
        new entity.sensor("t", { retain: true });
    });
});
