"""The simple domains through the entity bridge: sensor, binary_sensor, button, notify, number, select, text, scene, device_tracker."""

from datetime import UTC, datetime

import pytest

from homeassistant.components.sensor import SensorStateClass
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError

from bridge import call_service, command, forwarded, register_entity

PREFIX = "td-app1"


async def register(hass: HomeAssistant, ws, domain: str, name: str, **props) -> str:
    """Register `domain` entity `name`; returns its entity id."""
    await register_entity(ws, domain, f"{PREFIX}-{domain}-{name}", {"name": name.title(), **props})
    await hass.async_block_till_done()
    return f"{domain}.app_device_{name}"


async def update(hass: HomeAssistant, ws, domain: str, name: str, **props) -> None:
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=f"{PREFIX}-{domain}-{name}", domain=domain,
        ha_properties={"name": name.title(), **props},
    )
    assert msg["success"], msg
    await hass.async_block_till_done()


async def invalid(ws, domain: str, **props) -> str:
    msg = await command(ws, "typedaemon/entity/register", unique_id=f"{PREFIX}-{domain}-x", domain=domain, ha_properties=props)
    return msg["error"]["code"]


class TestSensor:
    async def test_value_and_config(self, hass: HomeAssistant, ws) -> None:
        eid = await register(
            hass, ws, "sensor", "temp",
            native_value=21.5, device_class="temperature", state_class="measurement",
            native_unit_of_measurement="°C", suggested_display_precision=1,
        )
        state = hass.states.get(eid)
        assert state.state == "21.5"
        assert state.attributes["device_class"] == "temperature"
        assert state.attributes["state_class"] == SensorStateClass.MEASUREMENT
        assert state.attributes["unit_of_measurement"] == "°C"

    async def test_unknown_value_and_follows_updates(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "sensor", "temp", native_value=None)
        assert hass.states.get(eid).state == "unknown"
        await update(hass, ws, "sensor", "temp", native_value=3)
        assert hass.states.get(eid).state == "3"

    async def test_timestamp_value_is_parsed(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "sensor", "when", device_class="timestamp", native_value="2026-01-02T03:04:05.000Z")
        assert hass.states.get(eid).state == "2026-01-02T03:04:05+00:00"

    async def test_date_value_is_parsed(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "sensor", "day", device_class="date", native_value="2026-01-02T03:04:05.000Z")
        assert hass.states.get(eid).state == "2026-01-02"

    async def test_last_reset(self, hass: HomeAssistant, ws) -> None:
        eid = await register(
            hass, ws, "sensor", "energy", native_value=1, device_class="energy", state_class="total",
            native_unit_of_measurement="kWh", last_reset="2026-01-01T00:00:00.000Z",
        )
        assert hass.states.get(eid).attributes["last_reset"] == datetime(2026, 1, 1, tzinfo=UTC).isoformat()

    @pytest.mark.parametrize(
        "props",
        [{"device_class": "bogus"}, {"state_class": "bogus"}, {"last_reset": "yesterday"},
         {"device_class": "timestamp", "native_value": "not a time"}],
    )
    async def test_invalid_values_rejected(self, hass: HomeAssistant, ws, props) -> None:
        assert await invalid(ws, "sensor", **props) == "invalid_format"


class TestBinarySensor:
    @pytest.mark.parametrize(("is_on", "expected"), [(True, "on"), (False, "off"), (None, "unknown")])
    async def test_state(self, hass: HomeAssistant, ws, is_on, expected) -> None:
        eid = await register(hass, ws, "binary_sensor", "door", is_on=is_on, device_class="door")
        state = hass.states.get(eid)
        assert state.state == expected
        assert state.attributes["device_class"] == "door"

    async def test_follows_updates(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "binary_sensor", "door", is_on=False)
        await update(hass, ws, "binary_sensor", "door", is_on=True)
        assert hass.states.get(eid).state == "on"

    async def test_invalid_device_class(self, hass: HomeAssistant, ws) -> None:
        assert await invalid(ws, "binary_sensor", device_class="bogus") == "invalid_format"


class TestButton:
    async def test_press_is_forwarded(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "button", "go", device_class="restart")
        assert hass.states.get(eid).attributes["device_class"] == "restart"
        event = await forwarded(hass, ws, "button", "press", eid)
        assert (event["service"], event["data"]) == ("pressed", {})

    async def test_handler_error_reaches_the_caller(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "button", "go")
        call = call_service(hass, "button", "press", eid)
        event = (await ws.receive_json())["event"]
        await command(ws, "typedaemon/action/response", call_id=event["call_id"], error="nope")
        with pytest.raises(HomeAssistantError, match="nope"):
            await call


class TestNotify:
    async def test_message_is_forwarded(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "notify", "alert")
        event = await forwarded(hass, ws, "notify", "send_message", eid, message="hello")
        assert (event["service"], event["data"]) == ("send_message", {"message": "hello"})

    async def test_title_is_forwarded(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "notify", "alert")
        event = await forwarded(hass, ws, "notify", "send_message", eid, message="hello", title="Hi")
        assert event["data"] == {"message": "hello", "title": "Hi"}

    async def test_handler_error_reaches_the_caller(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "notify", "alert")
        call = call_service(hass, "notify", "send_message", eid, message="x")
        event = (await ws.receive_json())["event"]
        await command(ws, "typedaemon/action/response", call_id=event["call_id"], error="nope")
        with pytest.raises(HomeAssistantError, match="nope"):
            await call


class TestNumber:
    PROPS = {
        "native_value": 5, "native_min_value": 1, "native_max_value": 10, "native_step": 0.5,
        "mode": "slider", "native_unit_of_measurement": "%",
    }

    async def test_state_and_range(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "number", "level", **self.PROPS)
        state = hass.states.get(eid)
        assert state.state == "5"
        assert (state.attributes["min"], state.attributes["max"], state.attributes["step"]) == (1, 10, 0.5)
        assert state.attributes["mode"] == "slider"
        assert state.attributes["unit_of_measurement"] == "%"

    async def test_set_value_is_forwarded(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "number", "level", **self.PROPS)
        event = await forwarded(hass, ws, "number", "set_value", eid, value=7.5)
        assert (event["service"], event["data"]) == ("set_value", {"value": 7.5})

    async def test_out_of_range_refused_by_ha(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "number", "level", **self.PROPS)
        with pytest.raises((HomeAssistantError, ServiceValidationError, ValueError)):
            await call_service(hass, "number", "set_value", eid, value=11)

    @pytest.mark.parametrize("props", [{"mode": "bogus"}, {"device_class": "bogus"}])
    async def test_invalid_values_rejected(self, hass: HomeAssistant, ws, props) -> None:
        assert await invalid(ws, "number", **props) == "invalid_format"


class TestSelect:
    async def test_state_and_options(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "select", "mode", options=["a", "b"], current_option="b")
        state = hass.states.get(eid)
        assert state.state == "b"
        assert state.attributes["options"] == ["a", "b"]

    async def test_select_option_is_forwarded(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "select", "mode", options=["a", "b"], current_option="a")
        event = await forwarded(hass, ws, "select", "select_option", eid, option="b")
        assert (event["service"], event["data"]) == ("select_option", {"option": "b"})

    async def test_unknown_option_refused_by_ha(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "select", "mode", options=["a", "b"], current_option="a")
        with pytest.raises(ServiceValidationError):
            await call_service(hass, "select", "select_option", eid, option="c")

    async def test_next_goes_through_select_option(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "select", "mode", options=["a", "b"], current_option="a")
        event = await forwarded(hass, ws, "select", "select_next", eid)
        assert event["data"] == {"option": "b"}


class TestText:
    PROPS = {"native_value": "hi", "native_min": 1, "native_max": 8, "mode": "password", "pattern": "^[a-z]+$"}

    async def test_state_and_constraints(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "text", "note", **self.PROPS)
        state = hass.states.get(eid)
        assert state.state == "hi"
        assert (state.attributes["min"], state.attributes["max"]) == (1, 8)
        assert state.attributes["mode"] == "password"
        assert state.attributes["pattern"] == "^[a-z]+$"

    async def test_set_value_is_forwarded(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "text", "note", **self.PROPS)
        event = await forwarded(hass, ws, "text", "set_value", eid, value="abc")
        assert (event["service"], event["data"]) == ("set_value", {"value": "abc"})

    @pytest.mark.parametrize("value", ["", "waytoolongvalue", "UPPER"])
    async def test_invalid_values_refused_by_ha(self, hass: HomeAssistant, ws, value) -> None:
        eid = await register(hass, ws, "text", "note", **self.PROPS)
        with pytest.raises(ValueError):
            await call_service(hass, "text", "set_value", eid, value=value)

    async def test_invalid_mode(self, hass: HomeAssistant, ws) -> None:
        assert await invalid(ws, "text", mode="bogus") == "invalid_format"


class TestScene:
    async def test_activation_is_forwarded(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "scene", "movie")
        assert hass.states.get(eid).state == "unknown"
        event = await forwarded(hass, ws, "scene", "turn_on", eid)
        assert (event["service"], event["data"]) == ("pressed", {})
        # HA records the activation time as the scene's state
        assert hass.states.get(eid).state != "unknown"


class TestDeviceTracker:
    @pytest.mark.parametrize("location", ["home", "not_home"])
    async def test_location_name_is_the_state(self, hass: HomeAssistant, ws, location) -> None:
        eid = await register(hass, ws, "device_tracker", "phone", location_name=location, source_type="router")
        state = hass.states.get(eid)
        assert state.state == location
        assert state.attributes["source_type"] == "router"

    async def test_gps_without_location_name_uses_zones(self, hass: HomeAssistant, ws) -> None:
        eid = await register(
            hass, ws, "device_tracker", "phone", location_name=None, latitude=1.0, longitude=2.0, location_accuracy=5,
        )
        state = hass.states.get(eid)
        assert state.state == "not_home"
        assert (state.attributes["latitude"], state.attributes["longitude"], state.attributes["gps_accuracy"]) == (1.0, 2.0, 5)

    async def test_follows_updates(self, hass: HomeAssistant, ws) -> None:
        eid = await register(hass, ws, "device_tracker", "phone", location_name="home")
        await update(hass, ws, "device_tracker", "phone", location_name="not_home")
        assert hass.states.get(eid).state == "not_home"

    async def test_invalid_source_type(self, hass: HomeAssistant, ws) -> None:
        assert await invalid(ws, "device_tracker", source_type="telepathy") == "invalid_format"
