import { APP_DEVICE_WS, bindFakeStore, fakeWsStore, flush, wsRegistered } from "../../../../../test/helpers/entity_api";
import { Autocleaner, SymbolAutocleaner } from "../auto_cleaning";
import { TDRemote } from "./remote";

const UID = "td-app1-remote-ent1";

/** Run the service on the registered entity as HA would; resolves to the error HA gets back, if any */
async function call(ent: TDRemote, service: string, data: Record<string, any> = {}) {
    const { subs, requests } = await wsRegistered(ent);
    subs[0].callback({ call_id: "c1", service, data });
    await flush();
    const response = requests.find(r => r.type == "typedaemon/action/response");
    return response?.error as string | undefined;
}

describe("TDRemote", () => {
    it("registers as a remote on the websocket backend, whatever the `entities` option", () => {
        const ent = new TDRemote("ent1");
        const ws = fakeWsStore();
        (ent as any)._bound_store = { ...ws.store, backend: bindFakeStore({}).store.backend };
        expect((ent as any).backend).toBe(ws.store.backend);
    });

    it("registers its state and activities", async () => {
        const ent = new TDRemote("ent1", { name: "TV", activity_list: ["Watch TV", "Listen"] });
        ent.setState(true, { source: "hdmi1" });
        ent.current_activity = "Watch TV";
        const { subs } = await wsRegistered(ent);
        expect(subs[0].msg).toEqual({
            type: "typedaemon/entity/register",
            unique_id: UID,
            domain: "remote",
            device: APP_DEVICE_WS,
            available: true,
            ha_properties: {
                name: "TV",
                extra_state_attributes: { source: "hdmi1" },
                is_on: true,
                activity_list: ["Watch TV", "Listen"],
                current_activity: "Watch TV",
                supported_features: ["activity"],
            },
        });
    });

    it("works without options: unknown state, no features", async () => {
        const { subs } = await wsRegistered(new TDRemote("ent1"));
        expect(subs[0].msg.ha_properties).toEqual({ name: "ent1", extra_state_attributes: {}, is_on: null, supported_features: [] });
    });

    it("offers learn/delete only with handlers set at registration", async () => {
        const ent = new TDRemote("ent1");
        ent.on_learn_command = () => { };
        const { subs } = await wsRegistered(ent);
        expect(subs[0].msg.ha_properties.supported_features).toEqual(["learn_command"]);

        const both = new TDRemote("ent1", { activity_list: ["a"] });
        both.on_learn_command = () => { };
        both.on_delete_command = () => { };
        expect((await wsRegistered(both)).subs[0].msg.ha_properties.supported_features).toEqual(["learn_command", "delete_command", "activity"]);
    });

    it("rejects an invalid activity_list on registration, not on construction", async () => {
        const ent = new TDRemote("ent1", { activity_list: [""] as string[] });
        await expect(wsRegistered(ent)).rejects.toThrow(/activity_list/);
    });

    it("pushes state and activity changes", async () => {
        const ent = new TDRemote("ent1", { activity_list: ["a", "b"] });
        const { requests } = await wsRegistered(ent);
        ent.state = true;
        ent.current_activity = "b";
        await flush();
        expect(requests.filter(r => r.ha_properties).pop().ha_properties).toMatchObject({ is_on: true, current_activity: "b" });
    });

    describe("services", () => {
        const handled = (...svcs: string[]) => {
            const ent = new TDRemote("ent1", { activity_list: ["Watch TV", "Listen"] });
            const calls: [string, any[]][] = [];
            for (const s of svcs) (ent as any)[`on_${s}`] = (...args: any[]) => { calls.push([s, args]) };
            return { ent, calls };
        };

        it("turn_on/turn_off, with an activity", async () => {
            const { ent, calls } = handled("turn_on", "turn_off");
            const { subs } = await wsRegistered(ent);
            subs[0].callback({ call_id: "1", service: "turn_on", data: {} });
            subs[0].callback({ call_id: "2", service: "turn_on", data: { activity: "Listen" } });
            subs[0].callback({ call_id: "3", service: "turn_off", data: {} });
            await flush();
            expect(calls).toEqual([["turn_on", []], ["turn_on", ["Listen"]], ["turn_off", []]]);
        });

        it("applies on/off and the activity optimistically", async () => {
            const ent = new TDRemote("ent1", { activity_list: ["Watch TV", "Listen"] });
            expect(await call(ent, "turn_on", { activity: "Listen" })).toBeUndefined();
            expect(ent.state).toBe(true);
            expect(ent.current_activity).toBe("Listen");
            expect(await call(new TDRemote("ent1"), "turn_off")).toBeUndefined();
        });

        it("refuses an unknown activity", async () => {
            const ent = new TDRemote("ent1", { activity_list: ["Watch TV"] });
            expect(await call(ent, "turn_on", { activity: "Nope" })).toMatch(/'Nope' is not one of the activities/);
            expect(ent.state).toBeUndefined();
        });

        it("send_command passes the commands and options", async () => {
            const { ent, calls } = handled("send_command");
            await call(ent, "send_command", { command: ["power", "mute"], device: "tv", num_repeats: 2, delay_secs: 0.5, hold_secs: 1 });
            expect(calls).toEqual([["send_command", [["power", "mute"], { device: "tv", num_repeats: 2, delay_secs: 0.5, hold_secs: 1 }]]]);
        });

        it("send_command without options and without a handler", async () => {
            const { ent, calls } = handled("send_command");
            await call(ent, "send_command", { command: ["power"] });
            expect(calls).toEqual([["send_command", [["power"], {}]]]);
            expect(await call(new TDRemote("ent1"), "send_command", { command: ["power"] })).toMatch(/No on_send_command handler/);
        });

        it("learn_command and delete_command", async () => {
            const { ent, calls } = handled("learn_command", "delete_command");
            await call(ent, "learn_command", { device: "tv", command: ["power"], command_type: "ir", alternative: true, timeout: 30 });
            await call(ent, "delete_command", { device: "tv", command: ["power"] });
            expect(calls).toEqual([
                ["learn_command", [{ device: "tv", command: ["power"], command_type: "ir", alternative: true, timeout: 30 }]],
                ["delete_command", [["power"], { device: "tv" }]],
            ]);
        });
    });

    it("autoclean removes a no-longer-declared remote through the websocket backend", async () => {
        const cleaner: Autocleaner = (TDRemote as any)[SymbolAutocleaner];
        const { store, requests } = await wsRegistered(new TDRemote("ent1"));
        const entry = JSON.parse(JSON.stringify(cleaner.make_entry(Object.assign(new TDRemote("ent1"), { _bound_store: store }))));
        expect(entry.backend).toBe("websocket");

        await cleaner.destroy_entity(entry, store as any);
        expect(requests).toEqual([{ type: "typedaemon/entity/remove", unique_id: UID, domain: "remote" }]);
    });
});
