import { ENTITY_ENCODINGS, fakeStore, fakeWsStore, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { Autocleaner, SymbolAutocleaner } from "../auto_cleaning";
import { RadioFrequencyCommand, TDRadioFrequencyTransmitter } from "./radio_frequency";

const RANGES: [number, number][] = [[433_050_000, 434_790_000]];
const OOK: RadioFrequencyCommand = { frequency: 433_920_000, modulation: "OOK", repeat_count: 3, symbol_rate: 2000, output_power: 10, timings: [350, -1050, 1050, -350] };

const entity = () => new TDRadioFrequencyTransmitter("ent1", { frequency_ranges: RANGES });

describe("TDRadioFrequencyTransmitter", () => {
    it("registers as a transmitter with its frequency ranges over the websocket", async () => {
        const { subs } = await wsRegistered(new TDRadioFrequencyTransmitter("ent1", { icon: "mdi:antenna", frequency_ranges: RANGES }));
        expect(subs[0].msg.unique_id).toBe("td-app1-radio_frequency_transmitter-ent1");
        expect(subs[0].msg.domain).toBe("radio_frequency");
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {}, icon: "mdi:antenna", supported_frequency_ranges: RANGES,
        });
        expect(subs[0].msg.services).toBeUndefined();
    });

    it("uses the integration backend whatever the `entities` option", () => {
        const e = entity();
        const ws = fakeWsStore();
        (e as any)._bound_store = { ...ws.store, backend: fakeStore().store.backend };
        expect((e as any).backend).toBe(ws.store.backend);
    });

    it("sends commands HA forwards, with their optional fields", async () => {
        const e = entity();
        const calls = recordHandlers(e, ["send_command"]);
        const errors = await (await ENTITY_ENCODINGS.websocket(e))({ mqtt: [], ws: ["send_command", { command: OOK }] });
        expect(errors).toEqual([]);
        expect(calls).toEqual([["send_command", [OOK]]]);
    });

    it("accepts a command without symbol_rate and output_power", async () => {
        const e = entity();
        const calls = recordHandlers(e, ["send_command"]);
        const { symbol_rate, output_power, ...min } = OOK;
        expect(await (await ENTITY_ENCODINGS.websocket(e))({ mqtt: [], ws: ["send_command", { command: min }] })).toEqual([]);
        expect(calls).toEqual([["send_command", [min]]]);
    });

    it("refuses commands without a handler", async () => {
        const errors = await (await ENTITY_ENCODINGS.websocket(entity()))({ mqtt: [], ws: ["send_command", { command: OOK }] });
        expect(errors).toEqual([expect.stringMatching(/No on_send_command handler/)]);
    });

    it.each([
        ["no timings", { ...OOK, timings: [] }],
        ["non-integer timings", { ...OOK, timings: [350.5] }],
        ["a missing frequency", { ...OOK, frequency: undefined }],
        ["a non-positive frequency", { ...OOK, frequency: 0 }],
        ["another modulation", { ...OOK, modulation: "FSK" }],
        ["a negative repeat count", { ...OOK, repeat_count: -1 }],
        ["a bad symbol rate", { ...OOK, symbol_rate: 0 }],
        ["a non-numeric output power", { ...OOK, output_power: "high" }],
    ])("refuses %s", async (_what, command) => {
        const e = entity();
        const calls = recordHandlers(e, ["send_command"]);
        const errors = await (await ENTITY_ENCODINGS.websocket(e))({ mqtt: [], ws: ["send_command", { command }] });
        expect(calls).toEqual([]);
        expect(errors).toEqual([expect.stringMatching(/Invalid radio frequency command/)]);
    });

    it.each([
        ["none", []],
        ["an inverted range", [[2, 1]]],
        ["a non-integer", [[1.5, 3]]],
    ])("refuses %s as frequency ranges", async (_what, ranges) => {
        await expect(wsRegistered(new TDRadioFrequencyTransmitter("ent1", { frequency_ranges: ranges as any }))).rejects.toThrow(/frequency_ranges/);
    });

    it("can be auto-cleaned, which rebuilds it without options", async () => {
        const cleaner: Autocleaner = (TDRadioFrequencyTransmitter as any)[SymbolAutocleaner];
        const { store, requests } = fakeWsStore();
        await cleaner.destroy_entity({ id: "ent1", domain: "radio_frequency", backend: "websocket" }, store as any);
        expect(requests).toContainEqual(expect.objectContaining({ type: "typedaemon/entity/remove", unique_id: "td-app1-radio_frequency_transmitter-ent1" }));
    });
});
