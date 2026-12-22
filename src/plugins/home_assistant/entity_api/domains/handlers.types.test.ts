import { typeTest } from "../../../../../test/helpers/types";

type TDClimate = import("./climate").TDClimate;
type TDCover = import("./cover").TDCover;
type TDWeather = import("./weather").TDWeather;
declare const climate: TDClimate;
declare const cover: TDCover;
declare const weather: TDWeather;

describe("domain command handler typing", () => {
    typeTest("exposes on_<service> handlers typed from the Services map", () => {
        climate.on_set_target_temperature = (t: number) => { };
        climate.on_set_target_temperature_range = ({ high, low }) => { void [high, low] };
        cover.on_set_position = (p: number) => { };
        cover.on_open = () => { };
        weather.on_forecast_daily = async () => [{ datetime: new Date(), condition: "sunny", native_temperature: 4 }];
        weather.on_forecast_hourly = () => null;
    });

    typeTest("rejects unknown or mistyped handlers", () => {
        // @ts-expect-error renamed to on_set_target_humidity
        climate.on_set_humidity = (h: number) => { };
        // @ts-expect-error wrong argument type
        cover.on_set_position = (p: string) => { };
        // @ts-expect-error a forecast has a datetime
        weather.on_forecast_daily = () => [{ condition: "sunny" }];
        // @ts-expect-error not one of HA's conditions
        weather.on_forecast_daily = () => [{ datetime: "2026-12-21", condition: "drizzle" }];
    });
});
