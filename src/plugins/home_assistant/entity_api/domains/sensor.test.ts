import { discovered, lastState } from "../../../../../test/helpers/entity_api";
import { TDSensor } from "./sensor";

describe("TDSensor discovery", () => {
    it("defaults to measurement with a unit, and omits last_reset_value_template (HA rejects it)", async () => {
        const { dd } = await discovered(new TDSensor("uuid:ent1", { unit_of_measurement: "W" }));
        expect(dd.state_class).toBe("measurement");
        expect(dd).not.toHaveProperty("last_reset_value_template");
    });

    it("has no state_class by default without a unit (a text sensor isn't numeric)", async () => {
        const { dd } = await discovered(new TDSensor("uuid:ent1"));
        expect(dd).not.toHaveProperty("state_class");
    });

    it("omits last_reset_value_template for explicit measurement and total_increasing", async () => {
        for (const state_class of ["measurement", "total_increasing"] as const) {
            const { dd } = await discovered(new TDSensor("uuid:ent1", { state_class }));
            expect(dd.state_class).toBe(state_class);
            expect(dd).not.toHaveProperty("last_reset_value_template");
        }
    });

    it("keeps last_reset_value_template for total", async () => {
        const { dd } = await discovered(new TDSensor("uuid:ent1", { state_class: "total" }));
        expect(dd.state_class).toBe("total");
        expect(dd.last_reset_value_template).toContain("last_reset");
    });

    it("omits state_class for non-numeric device classes (HA rejects it)", async () => {
        const { dd } = await discovered(new TDSensor("uuid:ent1", { device_class: "timestamp" }));
        expect(dd).not.toHaveProperty("state_class");
    });
});

describe("TDSensor last_reset", () => {
    it("publishes null until updateWithReset, so HA keeps its own last_reset", async () => {
        const e = new TDSensor("uuid:ent1", { state_class: "total" });
        const { published } = await discovered(e);
        e.state = 5;
        expect(lastState(published)).toMatchObject({ state: 5, last_reset: null });
    });

    it("updateWithReset publishes the value and last_reset together", async () => {
        const e = new TDSensor("uuid:ent1", { state_class: "total" });
        const { published } = await discovered(e);
        const before = published.length;
        e.updateWithReset(0, new Date("2026-01-01T00:00:00Z"));
        expect(published.length - before).toBe(1);
        expect(lastState(published)).toMatchObject({ state: 0, last_reset: "2026-01-01T00:00:00.000Z" });

        e.state = 3;
        expect(lastState(published)).toMatchObject({ state: 3, last_reset: "2026-01-01T00:00:00.000Z" });
    });

    it("defaults the reset time to now", async () => {
        vi.useFakeTimers({ now: new Date("2026-02-03T04:05:06Z") });
        try {
            const e = new TDSensor("uuid:ent1", { state_class: "total" });
            const { published } = await discovered(e);
            e.updateWithReset(1);
            expect(lastState(published).last_reset).toBe("2026-02-03T04:05:06.000Z");
        } finally { vi.useRealTimers(); }
    });
});
