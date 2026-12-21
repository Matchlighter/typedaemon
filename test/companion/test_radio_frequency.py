"""Radio frequency transmitters through the entity bridge: HA's commands forwarded to TypeDaemon as `send_command`."""

import pytest

from homeassistant.components import radio_frequency
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from rf_protocols.commands.kaku import KakuCommand
from rf_protocols.commands.ook import OOKCommand

from bridge import DEVICE, command, register_entity, respond

UID = "td-app1-radio_frequency_transmitter-blaster"
ENTITY_ID = "radio_frequency.app_device_blaster"
RANGES = [[433_050_000, 434_790_000]]


async def register(hass: HomeAssistant, ws, **props) -> None:
    await register_entity(ws, "radio_frequency", UID, {"name": "Blaster", "supported_frequency_ranges": RANGES, **props})
    await hass.async_block_till_done()


async def send(hass: HomeAssistant, ws, cmd, response=None) -> dict:
    task = hass.async_create_task(radio_frequency.async_send_command(hass, ENTITY_ID, cmd))
    event = (await ws.receive_json())["event"]
    await respond(ws, event["call_id"], response=response)
    await task
    return event


async def test_ook_command_forwarded_losslessly(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    assert hass.states.get(ENTITY_ID).state == "unknown"

    cmd = OOKCommand(frequency=433_920_000, timings=[350, -1050, 1050, -350], repeat_count=3, symbol_rate=2000, output_power=10.5)
    event = await send(hass, ws, cmd)
    assert event["service"] == "send_command"
    assert event["data"] == {
        "command": {
            "frequency": 433_920_000, "modulation": "OOK", "repeat_count": 3, "symbol_rate": 2000,
            "output_power": 10.5, "timings": [350, -1050, 1050, -350],
        },
    }
    assert hass.states.get(ENTITY_ID).state not in ("unknown", "unavailable")


async def test_unset_optionals_are_left_out(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    event = await send(hass, ws, OOKCommand(frequency=433_920_000, timings=[350, -1050]))
    assert event["data"] == {
        "command": {"frequency": 433_920_000, "modulation": "OOK", "repeat_count": 0, "timings": [350, -1050]},
    }


async def test_protocol_commands_forward_as_raw_timings(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    cmd = KakuCommand(id=1, group=False, channel=2, on=True)
    event = await send(hass, ws, cmd)
    assert event["data"]["command"]["timings"] == cmd.get_raw_timings()
    assert event["data"]["command"]["frequency"] == cmd.frequency


async def test_transmitter_is_picked_by_frequency(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    assert radio_frequency.async_get_transmitters(hass, 433_920_000, radio_frequency.ModulationType.OOK) == [ENTITY_ID]
    assert radio_frequency.async_get_transmitters(hass, 868_000_000, radio_frequency.ModulationType.OOK) == []


async def test_ranges_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="radio_frequency",
        ha_properties={"name": "Blaster", "supported_frequency_ranges": [[868_000_000, 869_000_000]]},
    )
    assert msg["success"], msg
    assert radio_frequency.async_get_transmitters(hass, 868_500_000, radio_frequency.ModulationType.OOK) == [ENTITY_ID]


async def test_command_error_reaches_the_caller(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    task = hass.async_create_task(
        radio_frequency.async_send_command(hass, ENTITY_ID, OOKCommand(frequency=433_920_000, timings=[1, -1]))
    )
    event = (await ws.receive_json())["event"]
    await respond(ws, event["call_id"], error="no blaster")
    with pytest.raises(HomeAssistantError, match="no blaster"):
        await task


@pytest.mark.parametrize(
    "ranges",
    [[], [[2, 1]], [[0, 1]], [[1.5, 3]], [[True, 3]], [[1, 2, 3]], "433"],
    ids=["none", "inverted", "zero", "float", "bool", "triple", "string"],
)
async def test_invalid_ranges_are_refused(hass: HomeAssistant, ws, ranges) -> None:
    msg = await command(
        ws, "typedaemon/entity/register", unique_id=UID, domain="radio_frequency", device=DEVICE,
        ha_properties={"name": "Blaster", "supported_frequency_ranges": ranges},
    )
    assert not msg["success"]
    assert "supported_frequency_ranges" in msg["error"]["message"]


@pytest.mark.parametrize("props", [{}, {"supported_frequency_ranges": None}], ids=["missing", "null"])
async def test_ranges_are_required(hass: HomeAssistant, ws, props) -> None:
    # HA's transmitter lookup iterates every transmitter's ranges: one without would break RF for all of them
    msg = await command(
        ws, "typedaemon/entity/register", unique_id=UID, domain="radio_frequency", device=DEVICE,
        ha_properties={"name": "Blaster", **props},
    )
    assert not msg["success"]
    assert "supported_frequency_ranges" in msg["error"]["message"]
    await register(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="radio_frequency", ha_properties={"name": "Blaster", **props}
    )
    assert not msg["success"]
    assert radio_frequency.async_get_transmitters(hass, 433_920_000, radio_frequency.ModulationType.OOK) == [ENTITY_ID]


def test_modulations_match_typedaemon() -> None:
    # TypeDaemon refuses modulations it doesn't list: update RADIO_FREQUENCY_MODULATIONS (radio_frequency.ts) with HA's
    assert {m.value for m in radio_frequency.ModulationType} == {"OOK"}
