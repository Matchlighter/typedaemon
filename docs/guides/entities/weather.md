# Weather

`ha.entity.weather`'s state is the current condition, one of HA's (`"sunny"`, `"rainy"`, `"clear-night"`, ...); assigning another throws. The current measurements are properties: `temperature`, `apparent_temperature`, `dew_point`, `humidity`, `pressure`, `wind_speed`, `wind_bearing`, `wind_gust_speed`, `visibility`, `uv_index`, `cloud_coverage` and `ozone`. They are in the units the `temperature_unit`, `pressure_unit`, `wind_speed_unit` and `visibility_unit` options give (HA's system units by default), and HA converts them to the user's units.

HA asks for forecasts through `on_forecast_daily`, `on_forecast_hourly` and `on_forecast_twice_daily`, which return a list of forecasts (each with a `datetime`, and `is_daytime` in twice-daily ones) or `null`. HA offers a forecast kind only if its handler is set when the entity registers. HA asks again when something subscribes to the forecast; call `forecasts_changed()` (or `forecasts_changed("daily")`) when they change so open dashboards update.

```ts
const weather = new ha.entity.weather("outside", { name: "Outside", temperature_unit: "C", wind_speed_unit: "km/h" });
weather.on_forecast_daily = () => this.daily.map(d => ({ datetime: d.date, condition: d.condition, native_temperature: d.high, native_templow: d.low }));
await ha.registerEntity(weather);

weather.state = "partlycloudy";
weather.temperature = 12.5;
weather.forecasts_changed("daily");
```

Or decorate a getter or accessor that returns the condition and the measurements together (a `WeatherState`; a measurement left out is unknown):

```ts
@ha.entity.weather({ id: "outside", name: "Outside", temperature_unit: "C" })
get outside(): WeatherState {
    const s = this.station;
    return { condition: s.raining ? "rainy" : "sunny", temperature: s.temp, humidity: s.rh };
}
```

Weather always uses the integration backend, whatever the `entities` option says.
