"""Weather entities through the entity bridge: condition and measurements in, forecasts from TypeDaemon's handlers."""

import pytest

from homeassistant.components.weather import WeatherEntityFeature
from homeassistant.const import ATTR_SUPPORTED_FEATURES
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError

from bridge import command, register_entity, respond

UID = "td-app1-weather-outside"
ENTITY_ID = "weather.app_device_outside"

FULL = {
    "name": "Outside",
    "condition": "sunny",
    "native_temperature": 21.5,
    "native_apparent_temperature": 20,
    "native_dew_point": 9,
    "humidity": 45,
    "native_pressure": 1013,
    "native_wind_speed": 12,
    "wind_bearing": "NW",
    "native_wind_gust_speed": 30,
    "native_visibility": 10,
    "uv_index": 4,
    "cloud_coverage": 20,
    "ozone": 300,
    "native_temperature_unit": "C",
    "native_pressure_unit": "hPa",
    "native_wind_speed_unit": "km/h",
    "native_visibility_unit": "km",
    "native_precipitation_unit": "mm",
    "precision": 0.5,
    "supported_features": ["forecast_daily", "forecast_twice_daily"],
}

DAILY = [{"datetime": "2026-12-21T00:00:00+00:00", "condition": "rainy", "native_temperature": 5, "native_templow": -2}]


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "weather", UID, {**FULL, **props})
    await hass.async_block_till_done()
    return sub_id


async def test_condition_measurements_and_features(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    state = hass.states.get(ENTITY_ID)
    assert state.state == "sunny"
    attrs = state.attributes
    assert attrs[ATTR_SUPPORTED_FEATURES] == WeatherEntityFeature.FORECAST_DAILY | WeatherEntityFeature.FORECAST_TWICE_DAILY
    # The test config's units are metric: HA shows the native values
    assert (attrs["temperature"], attrs["apparent_temperature"], attrs["dew_point"]) == (21.5, 20, 9)
    assert (attrs["humidity"], attrs["pressure"], attrs["visibility"]) == (45, 1013, 10)
    assert (attrs["wind_speed"], attrs["wind_bearing"], attrs["wind_gust_speed"]) == (12, "NW", 30)
    assert (attrs["uv_index"], attrs["cloud_coverage"], attrs["ozone"]) == (4, 20, 300)
    assert (attrs["temperature_unit"], attrs["pressure_unit"], attrs["wind_speed_unit"]) == ("°C", "hPa", "km/h")


async def test_native_units_are_converted(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, native_temperature=50, native_temperature_unit="F", native_wind_speed=10, native_wind_speed_unit="m/s")
    attrs = hass.states.get(ENTITY_ID).attributes
    assert attrs["temperature"] == 10
    assert attrs["wind_speed"] == 36


async def test_daily_forecast_is_fetched_from_typedaemon(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    call = hass.async_create_task(
        hass.services.async_call(
            "weather", "get_forecasts", {"entity_id": ENTITY_ID, "type": "daily"}, blocking=True, return_response=True
        )
    )
    event = (await ws.receive_json())["event"]
    assert (event["service"], event["data"]) == ("forecast_daily", {})
    await respond(ws, event["call_id"], response=DAILY)
    result = await call
    assert result[ENTITY_ID]["forecast"] == [
        {"datetime": "2026-12-21T00:00:00+00:00", "condition": "rainy", "temperature": 5.0, "templow": -2.0}
    ]


async def test_unoffered_forecast_is_refused_by_ha(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    with pytest.raises(HomeAssistantError):
        await hass.services.async_call(
            "weather", "get_forecasts", {"entity_id": ENTITY_ID, "type": "hourly"}, blocking=True, return_response=True
        )


async def test_forecast_subscription_updates_when_typedaemon_says_forecasts_changed(
    hass: HomeAssistant, ws, hass_ws_client
) -> None:
    await register(hass, ws)
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "weather/subscribe_forecast", "entity_id": ENTITY_ID, "forecast_type": "daily"})

    # Subscribing fetches the forecast
    event = (await ws.receive_json())["event"]
    assert event["service"] == "forecast_daily"
    await respond(ws, event["call_id"], response=DAILY)
    assert (await client.receive_json())["success"]
    assert (await client.receive_json())["event"]["forecast"][0]["temperature"] == 5.0

    msg = await command(ws, "typedaemon/entity/fire", unique_id=UID, domain="weather", forecast_types=["daily"])
    assert msg["success"], msg
    event = (await ws.receive_json())["event"]
    assert event["service"] == "forecast_daily"
    await respond(ws, event["call_id"], response=[{**DAILY[0], "native_temperature": 8}])
    assert (await client.receive_json())["event"]["forecast"][0]["temperature"] == 8.0


async def test_forecasts_changed_without_types_updates_all(hass: HomeAssistant, ws, hass_ws_client) -> None:
    await register(hass, ws)
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "weather/subscribe_forecast", "entity_id": ENTITY_ID, "forecast_type": "daily"})
    event = (await ws.receive_json())["event"]
    await respond(ws, event["call_id"], response=DAILY)
    await client.receive_json()
    await client.receive_json()

    assert (await command(ws, "typedaemon/entity/fire", unique_id=UID, domain="weather"))["success"]
    event = (await ws.receive_json())["event"]
    assert event["service"] == "forecast_daily"
    await respond(ws, event["call_id"], response=None)
    assert (await client.receive_json())["event"]["forecast"] is None


async def test_forecast_fetch_failing_on_fire_is_logged_and_others_still_pushed(
    hass: HomeAssistant, ws, hass_ws_client, caplog: pytest.LogCaptureFixture
) -> None:
    await register(hass, ws)
    client = await hass_ws_client(hass)
    for forecast_type in ("daily", "twice_daily"):
        await client.send_json_auto_id(
            {"type": "weather/subscribe_forecast", "entity_id": ENTITY_ID, "forecast_type": forecast_type}
        )
        event = (await ws.receive_json())["event"]
        await respond(ws, event["call_id"], response=None)
        await client.receive_json()
        await client.receive_json()

    assert (await command(ws, "typedaemon/entity/fire", unique_id=UID, domain="weather"))["success"]
    event = (await ws.receive_json())["event"]
    assert event["service"] == "forecast_daily"
    await respond(ws, event["call_id"], error="bad forecast")
    event = (await ws.receive_json())["event"]
    assert event["service"] == "forecast_twice_daily"
    await respond(ws, event["call_id"], response=None)
    assert (await client.receive_json())["event"]["forecast"] is None
    await hass.async_block_till_done()
    assert "Error updating the daily forecast" in caplog.text
    assert "bad forecast" in caplog.text


async def test_fire_refuses_unknown_forecast_types(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    msg = await command(ws, "typedaemon/entity/fire", unique_id=UID, domain="weather", forecast_types=["weekly"])
    assert msg["error"]["code"] == "invalid_format"


async def test_fire_on_an_entity_that_is_not_fired_is_not_found(hass: HomeAssistant, ws) -> None:
    await register_entity(ws, "switch", "td-app1-switch-s", {"name": "S", "is_on": False})
    await hass.async_block_till_done()
    msg = await command(ws, "typedaemon/entity/fire", unique_id="td-app1-switch-s", domain="switch")
    assert msg["error"]["code"] == "not_found"


async def test_fire_on_a_missing_entity_is_not_found(hass: HomeAssistant, ws) -> None:
    msg = await command(ws, "typedaemon/entity/fire", unique_id=UID, domain="weather")
    assert msg["error"]["code"] == "not_found"


async def test_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="weather",
        ha_properties={**FULL, "condition": "snowy", "native_temperature": -3},
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    state = hass.states.get(ENTITY_ID)
    assert state.state == "snowy"
    assert state.attributes["temperature"] == -3


@pytest.mark.parametrize(
    "props",
    [
        {"condition": "drizzle"},
        {"supported_features": ["forecast_weekly"]},
        {"native_temperature_unit": "K"},
        {"native_pressure_unit": "psi"},
        {"native_wind_speed_unit": "furlongs"},
        {"native_visibility_unit": "m"},
        {"native_precipitation_unit": "cm"},
    ],
)
async def test_invalid_values_rejected(hass: HomeAssistant, ws, props) -> None:
    msg = await command(ws, "typedaemon/entity/register", unique_id=UID, domain="weather", ha_properties={**FULL, **props})
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get(ENTITY_ID) is None


async def test_forecast_error_reaches_ha_caller(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    call = hass.async_create_task(
        hass.services.async_call(
            "weather", "get_forecasts", {"entity_id": ENTITY_ID, "type": "daily"}, blocking=True, return_response=True
        )
    )
    event = (await ws.receive_json())["event"]
    await respond(ws, event["call_id"], error="No on_forecast_daily handler")
    with pytest.raises(HomeAssistantError, match="on_forecast_daily"):
        await call
