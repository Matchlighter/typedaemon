import { discovered } from "../../../../../test/helpers/entity_api";
import { CommandHandlers, EntityClass, InvalidServiceCall, OptimisticUpdates, ServiceValidators } from "./base";
import { TDFan } from "./fan";
import { TDSwitch } from "./switch";

type DemoServices = {
    set_level: [level: number];
    ping: [];
}

class DemoEntity extends EntityClass<number, DemoServices> {
    static domain = "demo";
    protected optimistic_updates(): OptimisticUpdates<DemoServices> {
        return { set_level: (level) => { this.state = level } };
    }
    protected service_validators(): ServiceValidators<DemoServices> {
        return { set_level: (level) => { if (level < 0) throw new InvalidServiceCall("level must be >= 0") } };
    }
}
interface DemoEntity extends CommandHandlers<DemoServices> { }

describe("EntityClass.invoke", () => {
    it("calls the on_<service> handler with the args when set", async () => {
        const e = new DemoEntity("uuid:ent1");
        e.on_set_level = vi.fn();
        await e.invoke("set_level", [5]);
        expect(e.on_set_level).toHaveBeenCalledWith(5);
        expect(e.state).toBeUndefined();
    });

    it("applies the optimistic update when no handler is set", async () => {
        const e = new DemoEntity("uuid:ent1");
        await e.invoke("set_level", [7]);
        expect(e.state).toBe(7);
    });

    it("refuses calls its validator rejects, before the handler or optimistic update", async () => {
        const e = new DemoEntity("uuid:ent1");
        await expect(e.invoke("set_level", [-1])).rejects.toThrow("level must be >= 0");
        expect(e.state).toBeUndefined();
        e.on_set_level = vi.fn();
        await expect(e.invoke("set_level", [-1])).rejects.toThrow(InvalidServiceCall);
        expect(e.on_set_level).not.toHaveBeenCalled();
    });

    it("refuses a service without handler or optimistic update (HA mustn't think it worked)", async () => {
        const e = new DemoEntity("uuid:ent1");
        await expect(e.invoke("ping", [])).rejects.toThrow(/No on_ping handler/);
        expect(e.state).toBeUndefined();
    });

    it("applies optimistic updates and calls handlers synchronously", () => {
        const e = new DemoEntity("uuid:ent1");
        void e.invoke("set_level", [3]);
        expect(e.state).toBe(3);
        e.on_ping = vi.fn();
        void e.invoke("ping", []);
        expect(e.on_ping).toHaveBeenCalledTimes(1);
    });

    it("waits for async handlers", async () => {
        const e = new DemoEntity("uuid:ent1");
        let done = false;
        e.on_set_level = async () => { await Promise.resolve(); done = true };
        await e.invoke("set_level", [1]);
        expect(done).toBe(true);
    });

    it("rejects with the handler's error, sync or async", async () => {
        const e = new DemoEntity("uuid:ent1");
        e.on_set_level = () => { throw new Error("sync boom") };
        await expect(e.invoke("set_level", [1])).rejects.toThrow("sync boom");
        e.on_set_level = async () => { throw new Error("async boom") };
        await expect(e.invoke("set_level", [1])).rejects.toThrow("async boom");
    });

    it("calls handlers with the entity as this", async () => {
        const e = new DemoEntity("uuid:ent1");
        let self: unknown;
        e.on_ping = function () { self = this };
        await e.invoke("ping", []);
        expect(self).toBe(e);
    });
});

describe("TDSwitch.invoke", () => {
    it("routes turn_on/turn_off to handlers, else sets state", async () => {
        const sw = new TDSwitch("uuid:ent1");
        await sw.invoke("turn_on", []);
        expect(sw.state).toBe(true);
        await sw.invoke("turn_off", []);
        expect(sw.state).toBe(false);
        sw.on_turn_on = vi.fn();
        await sw.invoke("turn_on", []);
        expect(sw.on_turn_on).toHaveBeenCalledTimes(1);
        expect(sw.state).toBe(false);
    });
});

describe("TDFan.invoke", () => {
    it("applies each service optimistically without handlers", async () => {
        const f = new TDFan("uuid:ent1", { percentage: true, preset_modes: ["eco"], oscillation: true, direction: true });
        await f.invoke("turn_on", []);
        expect(f.state).toBe(true);
        await f.invoke("set_percentage", [0]);
        expect([f.percentage, f.state]).toEqual([0, false]);
        await f.invoke("set_percentage", [60]);
        expect([f.percentage, f.state]).toEqual([60, true]);
        await f.invoke("set_preset_mode", ["eco"]);
        expect(f.preset_mode).toBe("eco");
        await f.invoke("set_oscillating", [true]);
        expect(f.oscillating).toBe(true);
        await f.invoke("set_direction", ["reverse"]);
        expect(f.direction).toBe("reverse");
        await f.invoke("turn_off", []);
        expect(f.state).toBe(false);
    });

    it("routes to handlers when set", async () => {
        const f = new TDFan("uuid:ent1", { percentage: true });
        f.on_set_percentage = vi.fn();
        await f.invoke("set_percentage", [40]);
        expect(f.on_set_percentage).toHaveBeenCalledWith(40);
        expect(f.percentage).toBeUndefined();
    });
});

describe("MQTT commands through invoke", () => {
    it("logs a handler's error instead of leaving the rejection unhandled", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => { });
        try {
            const sw = new TDSwitch("uuid:ent1");
            const { send } = await discovered(sw);
            sw.on_turn_on = async () => { throw new Error("boom") };
            send("command", "ON");
            await new Promise(r => setTimeout(r, 0));
            expect(errors).toHaveBeenCalledWith(expect.objectContaining({ message: "boom" }));
        } finally {
            errors.mockRestore();
        }
    });
});
