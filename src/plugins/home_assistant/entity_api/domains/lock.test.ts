import { BASE, ENTITY_ENCODINGS, EncodedCommand, discovered, flush, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { LockState, TDLock } from "./lock";

const SERVICES = ["lock", "unlock", "open"] as const;

interface CommandCase {
    title: string;
    cmd: EncodedCommand;
    invokes: [string, any[]][];
}

const CASES: CommandCase[] = [
    { title: "lock", cmd: { mqtt: [["command", "LOCK"]], ws: ["lock"] }, invokes: [["lock", []]] },
    { title: "unlock", cmd: { mqtt: [["command", "UNLOCK"]], ws: ["unlock"] }, invokes: [["unlock", []]] },
    // With a code_format, HA sends the entered code (over MQTT, through the discovery command_template)
    { title: "unlock with a code", cmd: { mqtt: [["command", '{"command": "UNLOCK", "code": "1234"}']], ws: ["unlock", { code: "1234" }] }, invokes: [["unlock", ["1234"]]] },
    { title: "lock without a code (code_format set)", cmd: { mqtt: [["command", '{"command": "LOCK", "code": null}']], ws: ["lock"] }, invokes: [["lock", []]] },
    { title: "open", cmd: { mqtt: [["command", "OPEN"]], ws: ["open"] }, invokes: [["open", []]] },
    { title: "ignores unknown payloads", cmd: { mqtt: [["command", "bogus"]], ws: ["lock"] }, invokes: [["lock", []]] },
];

describe.each(Object.entries(ENTITY_ENCODINGS))("TDLock commands over %s", (name, connect) => {
    it.each(CASES.filter(c => name == "websocket" || c.title != "ignores unknown payloads"))("$title", async ({ cmd, invokes }) => {
        const lock = new TDLock("uuid:ent1");
        const calls = recordHandlers(lock, SERVICES);
        expect(await (await connect(lock))(cmd)).toEqual([]);
        expect(calls).toEqual(invokes);
    });

    it("fails commands without a handler, leaving the state", async () => {
        const lock = new TDLock("uuid:ent1");
        lock.state = "locked";
        expect(await (await connect(lock))({ mqtt: [["command", "UNLOCK"]], ws: ["unlock"] })).toEqual([expect.stringMatching(/No on_unlock handler/)]);
        expect(lock.state).toBe("locked");
    });
});

describe("TDLock websocket encoding", () => {
    it("reports unknown state as null", async () => {
        const { subs } = await wsRegistered(new TDLock("ent1"));
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {},
            is_locked: null, is_locking: null, is_unlocking: null, is_jammed: null, is_open: null, is_opening: null,
            supported_features: [],
        });
    });

    it("supports open only with an on_open handler", async () => {
        const lock = new TDLock("ent1");
        lock.on_open = () => { };
        const { subs } = await wsRegistered(lock);
        expect(subs[0].msg.ha_properties.supported_features).toEqual(["open"]);
    });

    it.each<[LockState, string]>([
        ["locked", "is_locked"], ["locking", "is_locking"], ["unlocking", "is_unlocking"],
        ["jammed", "is_jammed"], ["open", "is_open"], ["opening", "is_opening"],
    ])("maps state %s to %s only", async (state, prop) => {
        const lock = new TDLock("ent1");
        lock.state = state;
        const { subs } = await wsRegistered(lock);
        const props = subs[0].msg.ha_properties;
        for (const p of ["is_locked", "is_locking", "is_unlocking", "is_jammed", "is_open", "is_opening"]) {
            expect(props[p]).toBe(p == prop);
        }
    });

    it("passes code_format and follows state changes", async () => {
        const lock = new TDLock("ent1", { code_format: "^\\d{4}$" });
        lock.state = "unlocked";
        const { subs, requests } = await wsRegistered(lock);
        expect(subs[0].msg.ha_properties).toMatchObject({ code_format: "^\\d{4}$", is_locked: false });
        lock.state = "locked";
        await flush();
        expect(requests.pop().ha_properties).toMatchObject({ is_locked: true });
    });
});

describe("TDLock MQTT encoding", () => {
    it("discovers with the open payload when on_open is set, so HA offers open", async () => {
        const lock = new TDLock("uuid:ent1", { code_format: "^\\d{4}$" });
        lock.on_open = () => { };
        const { dd } = await discovered(lock);
        expect(dd).toMatchObject({ command_topic: `${BASE}/cmd`, payload_open: "OPEN", code_format: "^\\d{4}$" });
        expect((await discovered(new TDLock("uuid:ent2"))).dd.payload_open).toBeUndefined();
    });

    it("sends the entered code as JSON only when it has a code_format", async () => {
        const { dd } = await discovered(new TDLock("uuid:ent1", { code_format: "^\\d{4}$" }));
        expect(dd.command_template).toBe('{"command": "{{ value }}", "code": {{ code | tojson }}}');
        expect((await discovered(new TDLock("uuid:ent2"))).dd.command_template).toBeUndefined();
    });

    it("publishes its state upper-cased", async () => {
        const e = new TDLock("uuid:ent1");
        const { published } = await discovered(e);
        e.state = "locked";
        expect(JSON.parse(published.filter(p => p.topic == `${BASE}/stat`).pop()!.payload).state).toBe("LOCKED");
    });
});
