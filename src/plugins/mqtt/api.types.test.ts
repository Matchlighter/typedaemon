import { typeTest } from "../../../test/helpers/types";

declare const mqtt: import("./api").MqttApi;

describe("mqtt api typing", () => {
    typeTest("subscribe options don't require qos", () => {
        const off: () => void = mqtt.subscribe("a/b", { format: false }, () => { });
        class A {
            @mqtt.subscribe("a/b", { format: "json" }) on_message(_topic: string, _payload: any) { }
        }
        void off; void A;
    });
});
