import { APP_DEVICE_WS, fakeStore, fakeWsStore, flush, wsRegistered } from "../../../../../test/helpers/entity_api";
import { Autocleaner, SymbolAutocleaner } from "../auto_cleaning";
import { TDWeather } from "./weather";

const UID = "td-app1-weather-ent1";

describe("TDWeather", () => {
    it("registers on the websocket backend, whatever the `entities` option", () => {
        const ent = new TDWeather("ent1");
        const ws = fakeWsStore();
        (ent as any)._bound_store = { ...ws.store, backend: fakeStore().store.backend };
        expect((ent as any).backend).toBe(ws.store.backend);
    });

    it("registers its condition, measurements and units", async () => {
        const ent = new TDWeather("ent1", {
            name: "Outside", temperature_unit: "C", pressure_unit: "hPa", wind_speed_unit: "km/h",
            visibility_unit: "km", precipitation_unit: "mm", precision: 0.5,
        });
        ent.state = "sunny";
        Object.assign(ent, {
            temperature: 21.5, apparent_temperature: 20, dew_point: 9, humidity: 45, pressure: 1013,
            wind_speed: 12, wind_bearing: "NW", wind_gust_speed: 30, visibility: 10, uv_index: 4, cloud_coverage: 20, ozone: 300,
        });
        const { subs } = await wsRegistered(ent);

        expect(subs[0].msg).toEqual({
            type: "typedaemon/entity/register",
            unique_id: UID,
            domain: "weather",
            device: APP_DEVICE_WS,
            available: true,
            ha_properties: {
                name: "Outside",
                extra_state_attributes: {},
                condition: "sunny",
                native_temperature: 21.5,
                native_apparent_temperature: 20,
                native_dew_point: 9,
                humidity: 45,
                native_pressure: 1013,
                native_wind_speed: 12,
                wind_bearing: "NW",
                native_wind_gust_speed: 30,
                native_visibility: 10,
                uv_index: 4,
                cloud_coverage: 20,
                ozone: 300,
                native_temperature_unit: "C",
                native_pressure_unit: "hPa",
                native_wind_speed_unit: "km/h",
                native_visibility_unit: "km",
                native_precipitation_unit: "mm",
                precision: 0.5,
                supported_features: [],
            },
        });
    });

    it("sends unset measurements as null and leaves unset units to HA", async () => {
        const { subs } = await wsRegistered(new TDWeather("ent1"));
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {}, condition: null,
            native_temperature: null, native_apparent_temperature: null, native_dew_point: null, humidity: null,
            native_pressure: null, native_wind_speed: null, wind_bearing: null, native_wind_gust_speed: null,
            native_visibility: null, uv_index: null, cloud_coverage: null, ozone: null,
            supported_features: [],
        });
    });

    it("pushes measurement changes", async () => {
        const ent = new TDWeather("ent1");
        const { requests } = await wsRegistered(ent);
        ent.temperature = 3;
        ent.state = "snowy";
        await flush();
        expect(requests.at(-1)).toMatchObject({
            type: "typedaemon/entity/update", ha_properties: { condition: "snowy", native_temperature: 3 },
        });
    });

    it("refuses a condition HA doesn't have", () => {
        const ent = new TDWeather("uuid:ent1");
        expect(() => { ent.state = "drizzle" as any }).toThrow(/'drizzle' is not a valid weather condition/);
    });

    it("serializes the condition from getState(), which a decorated accessor supplies", async () => {
        const ent = new TDWeather("ent1");
        (ent as any).getState = () => "fog";
        const { subs } = await wsRegistered(ent);
        expect(subs[0].msg.ha_properties.condition).toBe("fog");
    });

    it.each([
        [{ temperature_unit: "K" }, /temperature_unit/],
        [{ pressure_unit: "psi" }, /pressure_unit/],
        [{ wind_speed_unit: "furlongs" }, /wind_speed_unit/],
        [{ visibility_unit: "m" }, /visibility_unit/],
        [{ precipitation_unit: "cm" }, /precipitation_unit/],
        [{ precision: 0.25 }, /precision/],
    ])("refuses invalid option %o at registration", async (options, error) => {
        const ent = new TDWeather("ent1", options as any);
        await expect(wsRegistered(ent)).rejects.toThrow(error);
    });

    describe("forecasts", () => {
        const daily = [
            { datetime: "2026-12-21T00:00:00+00:00", condition: "sunny", native_temperature: 5, native_templow: -2 },
        ];

        it("offers the forecast types whose handlers are set at registration", async () => {
            const ent = new TDWeather("ent1");
            ent.on_forecast_daily = () => daily as any;
            ent.on_forecast_twice_daily = () => [];
            const { subs } = await wsRegistered(ent);
            expect(subs[0].msg.ha_properties.supported_features).toEqual(["forecast_daily", "forecast_twice_daily"]);
        });

        async function call(ent: TDWeather, service: string) {
            const ctx = await wsRegistered(ent);
            ctx.subs[0].callback({ call_id: "c1", service, data: {} });
            await flush();
            return ctx.requests.find(r => r.type == "typedaemon/action/response");
        }

        it("answers HA's forecast request with the handler's forecasts", async () => {
            const ent = new TDWeather("ent1");
            ent.on_forecast_hourly = async () => [{ datetime: new Date("2026-12-21T10:00:00Z"), native_temperature: 4, is_daytime: true }];
            expect(await call(ent, "forecast_hourly")).toEqual({
                type: "typedaemon/action/response", call_id: "c1",
                response: [{ datetime: "2026-12-21T10:00:00.000Z", native_temperature: 4, is_daytime: true }],
            });
        });

        it("answers null when the handler has no forecast", async () => {
            const ent = new TDWeather("ent1");
            ent.on_forecast_daily = () => null;
            expect(await call(ent, "forecast_daily")).toMatchObject({ response: null });
        });

        it("fails HA's request without a handler", async () => {
            expect(await call(new TDWeather("ent1"), "forecast_daily")).toMatchObject({ error: expect.stringMatching(/on_forecast_daily/) });
        });

        it.each([
            ["forecast_daily", [{ native_temperature: 4 }], /datetime/],
            ["forecast_daily", [{ datetime: "tomorrow" }], /datetime/],
            ["forecast_daily", [{ datetime: "2026-12-21" }], /datetime/],
            ["forecast_daily", [{ datetime: "2026-12-21T10:00:00" }], /UTC offset/],
            ["forecast_daily", [{ datetime: "2026-02-30T10:00:00Z" }], /datetime/],
            ["forecast_daily", [{ datetime: new Date(NaN) }], /datetime/],
            ["forecast_daily", [{ datetime: "2026-12-21T00:00:00Z", condition: "drizzle" }], /'drizzle' is not a weather condition/],
            ["forecast_daily", "sunny", /list of forecasts/],
            ["forecast_twice_daily", [{ datetime: "2026-12-21T00:00:00Z" }], /is_daytime/],
        ])("refuses an invalid %s result %j", async (service, result, error) => {
            const ent = new TDWeather("ent1");
            (ent as any)[`on_${service}`] = () => result;
            expect(await call(ent, service)).toMatchObject({ error: expect.stringMatching(error) });
        });

        it("forecasts_changed() has HA fetch the forecasts again", async () => {
            const ent = new TDWeather("ent1");
            const { requests } = await wsRegistered(ent);
            ent.forecasts_changed();
            ent.forecasts_changed("daily", "hourly");
            await flush();
            expect(requests).toEqual([
                { type: "typedaemon/entity/fire", unique_id: UID, domain: "weather" },
                { type: "typedaemon/entity/fire", unique_id: UID, domain: "weather", forecast_types: ["daily", "hourly"] },
            ]);
        });
    });

    it("autoclean removes a no-longer-declared weather entity through the websocket backend", async () => {
        const cleaner: Autocleaner = (TDWeather as any)[SymbolAutocleaner];
        const { store, requests } = await wsRegistered(new TDWeather("ent1", { temperature_unit: "F" }));
        const entry = JSON.parse(JSON.stringify(cleaner.make_entry(Object.assign(new TDWeather("ent1"), { _bound_store: store }))));
        expect(entry.backend).toBe("websocket");

        // Built without options
        await cleaner.destroy_entity(entry, store as any);
        expect(requests).toEqual([{ type: "typedaemon/entity/remove", unique_id: UID, domain: "weather" }]);
    });
});
