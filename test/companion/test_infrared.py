"""Infrared entities through the entity bridge: emitters (HA's commands forwarded to TypeDaemon as `send_command`) and
receivers (signals TypeDaemon pushes with typedaemon/entity/fire)."""

import pytest

from homeassistant.components import infrared
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from infrared_protocols.commands.nec import NECCommand

from bridge import command, register_entity, respond

EMITTER_UID = "td-app1-infrared_emitter-tv"
EMITTER_ID = "infrared.app_device_tv"
RECEIVER_UID = "td-app1-infrared_receiver-remote"
RECEIVER_ID = "infrared.app_device_remote"


async def register_emitter(hass: HomeAssistant, ws, **props) -> None:
    await register_entity(ws, "infrared", EMITTER_UID, {"name": "TV", "device_class": "emitter", **props})
    await hass.async_block_till_done()


async def test_emitter_forwards_commands_as_raw_timings(hass: HomeAssistant, ws) -> None:
    await register_emitter(hass, ws)
    state = hass.states.get(EMITTER_ID)
    assert state.state == "unknown"
    assert state.attributes["device_class"] == "emitter"

    nec = NECCommand(address=0x04, command=0x08, repeat_count=1)
    send = hass.async_create_task(infrared.async_send_command(hass, EMITTER_ID, nec))
    event = (await ws.receive_json())["event"]
    assert event["service"] == "send_command"
    assert event["data"] == {
        "command": {"timings": nec.get_raw_timings(), "modulation": 38000, "repeat_count": 1},
    }
    await respond(ws, event["call_id"], response=None)
    await send
    assert hass.states.get(EMITTER_ID).state not in ("unknown", "unavailable")


async def register_receiver(hass: HomeAssistant, ws, **props) -> None:
    await register_entity(ws, "infrared", RECEIVER_UID, {"name": "Remote", "device_class": "receiver", **props})
    await hass.async_block_till_done()


async def fire_signal(hass: HomeAssistant, ws, **data):
    msg = await command(ws, "typedaemon/entity/fire", unique_id=RECEIVER_UID, domain="infrared", **data)
    await hass.async_block_till_done()
    return msg


async def test_receiver_reports_signals(hass: HomeAssistant, ws) -> None:
    await register_receiver(hass, ws)
    assert hass.states.get(RECEIVER_ID).state == "unknown"
    assert hass.states.get(RECEIVER_ID).attributes["device_class"] == "receiver"
    received = []
    infrared.async_subscribe_receiver(hass, RECEIVER_ID, received.append)

    msg = await fire_signal(hass, ws, signal={"timings": [9000, -4500, 560], "modulation": 38000})
    assert msg["success"], msg
    assert received == [infrared.InfraredReceivedSignal([9000, -4500, 560], 38000)]
    assert hass.states.get(RECEIVER_ID).state not in ("unknown", "unavailable")

    assert (await fire_signal(hass, ws, signal={"timings": [560]}))["success"]
    assert received[-1] == infrared.InfraredReceivedSignal([560], None)

    # 0 and 1 are ints, not the bools they compare equal to
    assert (await fire_signal(hass, ws, signal={"timings": [1, 0, -1], "modulation": 1}))["success"]
    assert received[-1] == infrared.InfraredReceivedSignal([1, 0, -1], 1)


async def test_emitter_command_error_reaches_the_caller(hass: HomeAssistant, ws) -> None:
    await register_emitter(hass, ws)
    send = hass.async_create_task(infrared.async_send_command(hass, EMITTER_ID, NECCommand(address=1, command=2)))
    event = (await ws.receive_json())["event"]
    await respond(ws, event["call_id"], error="no blaster")
    with pytest.raises(HomeAssistantError, match="no blaster"):
        await send


@pytest.mark.parametrize(
    "signal",
    [{}, {"timings": []}, {"timings": ["9000"]}, {"timings": [True]}, {"timings": [1.5]},
     {"timings": [560], "modulation": "38k"}, {"timings": [560], "modulation": 0},
     {"timings": [560], "modulation": True}],
)
async def test_invalid_signals_refused(hass: HomeAssistant, ws, signal) -> None:
    await register_receiver(hass, ws)
    msg = await fire_signal(hass, ws, signal=signal)
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get(RECEIVER_ID).state == "unknown"


async def test_signal_needs_a_registered_receiver(hass: HomeAssistant, ws) -> None:
    assert (await fire_signal(hass, ws, signal={"timings": [560]}))["error"]["code"] == "not_found"
    await register_emitter(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/fire", unique_id=EMITTER_UID, domain="infrared", signal={"timings": [560]}
    )
    assert msg["error"]["code"] == "not_found"
    await register_receiver(hass, ws)
    assert (await fire_signal(hass, ws))["error"]["code"] == "not_found"


@pytest.mark.parametrize("props", [{}, {"device_class": "transmitter"}])
async def test_role_required(hass: HomeAssistant, ws, props) -> None:
    msg = await command(
        ws, "typedaemon/entity/register", unique_id=EMITTER_UID, domain="infrared",
        ha_properties={"name": "TV", **props},
    )
    assert msg["error"]["code"] == "invalid_format"


async def test_role_cannot_change_on_update(hass: HomeAssistant, ws) -> None:
    await register_emitter(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=EMITTER_UID, domain="infrared",
        ha_properties={"name": "TV", "device_class": "receiver"},
    )
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get(EMITTER_ID).attributes["device_class"] == "emitter"


async def test_re_registering_with_another_role_replaces_the_entity(hass: HomeAssistant, ws) -> None:
    await register_emitter(hass, ws)
    await register_entity(ws, "infrared", EMITTER_UID, {"name": "TV", "device_class": "receiver"})
    await hass.async_block_till_done()
    assert hass.states.get(EMITTER_ID).attributes["device_class"] == "receiver"
    msg = await command(
        ws, "typedaemon/entity/fire", unique_id=EMITTER_UID, domain="infrared", signal={"timings": [560]}
    )
    assert msg["success"], msg
