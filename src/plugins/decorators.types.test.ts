import { typeTest } from "../../test/helpers/types";

declare const ha: import("./home_assistant/api").HomeAssistantApi;
declare const on_started: typeof import("../runtime/lifescycle").on_started;

describe("callback_or_decorator2 typing", () => {
    typeTest("decorated methods may return a value (TS1270)", () => {
        class A {
            @ha.action("announce", {}) async announce(_data: { message: string }) { return { announced: true } }
            @ha.action("sync", {}) sync_action() { return { ok: 1 } }
            @on_started started() { return 5 }
            @ha.subscribe_state("light.x") on_state() { return "x" }
            @ha.subscribe_events("x") async on_event() { return 5 }
        }
        void A;
    });

    typeTest("direct callback form still returns the unsubscribe fn", () => {
        const off: () => Promise<void> = ha.subscribe_events("x")(() => { });
        void off;
    });

    typeTest("ha.action response must still be object-ish", () => {
        class A {
            // @ts-expect-error HA action responses must be objects
            @ha.action("bad", {}) bad() { return 5 }
        }
        void A;
    });
});
