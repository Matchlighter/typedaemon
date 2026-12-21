"""Calendars through the entity bridge: HA properties in, HA's calendar methods forwarded to TypeDaemon."""

from datetime import timedelta

import pytest
from freezegun.api import FrozenDateTimeFactory
from pytest_homeassistant_custom_component.common import async_fire_time_changed

from homeassistant.components.calendar import CalendarEntityFeature
from homeassistant.const import ATTR_SUPPORTED_FEATURES, STATE_OFF, STATE_ON
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util
from homeassistant.util.dt import parse_datetime as hass_dt

from bridge import call_service, command, register_entity, respond

UID = "td-app1-calendar-bins"
ENTITY_ID = "calendar.app_device_bins"

NOW_EVENT = {"summary": "Recycling", "start": "2000-01-01T00:00:00+00:00", "end": "2100-01-01T00:00:00+00:00"}
ALL_FEATURES = ["create_event", "delete_event", "update_event"]


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "calendar", UID, {"name": "Bins", "event": None, **props})
    await hass.async_block_till_done()
    return sub_id


def get_events(hass: HomeAssistant, **data):
    return hass.async_create_task(
        hass.services.async_call(
            "calendar", "get_events", {"entity_id": ENTITY_ID, **data}, blocking=True, return_response=True
        )
    )


async def test_without_an_event_the_state_is_off(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)  # HA's own default for no event is to raise
    assert hass.states.get(ENTITY_ID).state == STATE_OFF


async def test_state_comes_from_the_event(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, event=NOW_EVENT)
    state = hass.states.get(ENTITY_ID)
    assert state.state == STATE_ON
    assert state.attributes["message"] == "Recycling"
    assert state.attributes["all_day"] is False

    # An all-day event
    await register(hass, ws, event={"summary": "Garden waste", "start": "2000-01-01", "end": "2100-01-01", "location": "Kerb"})
    state = hass.states.get(ENTITY_ID)
    assert (state.state, state.attributes["all_day"], state.attributes["location"]) == (STATE_ON, True, "Kerb")

    await register(hass, ws)
    assert hass.states.get(ENTITY_ID).state == STATE_OFF


async def test_state_turns_on_and_off_at_the_events_start_and_end(
    hass: HomeAssistant, ws, freezer: FrozenDateTimeFactory
) -> None:
    """HA's calendar schedules its own updates for the event's start and end, so the app needn't send it again"""
    now = dt_util.utcnow()
    start, end = now + timedelta(seconds=10), now + timedelta(seconds=20)
    await register(hass, ws, event={"summary": "Recycling", "start": start.isoformat(), "end": end.isoformat()})
    assert hass.states.get(ENTITY_ID).state == STATE_OFF

    for at, expected in ((start, STATE_ON), (end, STATE_OFF)):
        freezer.move_to(at + timedelta(seconds=1))
        async_fire_time_changed(hass)
        await hass.async_block_till_done()
        assert hass.states.get(ENTITY_ID).state == expected


async def test_features(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, supported_features=ALL_FEATURES)
    assert hass.states.get(ENTITY_ID).attributes[ATTR_SUPPORTED_FEATURES] == sum(CalendarEntityFeature)
    await register(hass, ws, supported_features=["delete_event"])
    assert hass.states.get(ENTITY_ID).attributes[ATTR_SUPPORTED_FEATURES] == CalendarEntityFeature.DELETE_EVENT


async def test_get_events_returns_the_apps_events_for_a_range(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    call = get_events(hass, start_date_time="2026-12-16T00:00:00+00:00", end_date_time="2026-12-23T00:00:00+00:00")
    event = (await ws.receive_json())["event"]
    assert event["service"] == "get_events"
    # HA's range in its local time zone, without `hass`
    assert set(event["data"]) == {"start_date", "end_date"}
    assert [hass_dt(v) for v in (event["data"]["start_date"], event["data"]["end_date"])] == [
        hass_dt("2026-12-16T00:00:00+00:00"),
        hass_dt("2026-12-23T00:00:00+00:00"),
    ]
    await respond(
        ws,
        event["call_id"],
        response=[
            {"summary": "Recycling", "start": "2026-12-17T07:00:00+00:00", "end": "2026-12-17T08:00:00+00:00", "uid": "r1"},
            {"summary": "Garden waste", "start": "2026-12-19", "end": "2026-12-20", "location": "Kerb", "status": "tentative"},
        ],
    )
    events = (await call)[ENTITY_ID]["events"]
    assert [(e["summary"], e.get("location")) for e in events] == [("Recycling", None), ("Garden waste", "Kerb")]
    assert hass_dt(events[0]["start"]) == hass_dt("2026-12-17T07:00:00+00:00")
    # All-day events stay dates
    assert (events[1]["start"], events[1]["end"]) == ("2026-12-19", "2026-12-20")


async def test_invalid_events_fail_the_call(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    call = get_events(hass, duration={"days": 1})
    event = (await ws.receive_json())["event"]
    await respond(ws, event["call_id"], response=[{"summary": "No start"}])
    with pytest.raises(HomeAssistantError, match="get_events"):
        await call


async def test_events_created_in_ha_are_forwarded_as_json(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, supported_features=ALL_FEATURES)
    call = call_service(
        hass, "calendar", "create_event", ENTITY_ID,
        summary="Bins", start_date="2026-12-24", end_date="2026-12-25", location="Kerb",
    )
    event = (await ws.receive_json())["event"]
    assert event["service"] == "create_event"
    assert event["data"] == {"description": "", "summary": "Bins", "dtstart": "2026-12-24", "dtend": "2026-12-25", "location": "Kerb"}
    await respond(ws, event["call_id"], response=None)
    await call


async def test_update_and_delete_are_forwarded(hass: HomeAssistant, ws, hass_ws_client) -> None:
    await register(hass, ws, supported_features=ALL_FEATURES)
    client = await hass_ws_client(hass)

    await client.send_json_auto_id({
        "type": "calendar/event/delete", "entity_id": ENTITY_ID, "uid": "r1",
        "recurrence_id": "x", "recurrence_range": "THISANDFUTURE",
    })
    event = (await ws.receive_json())["event"]
    assert (event["service"], event["data"]) == (
        "delete_event", {"uid": "r1", "recurrence_id": "x", "recurrence_range": "THISANDFUTURE"}
    )
    await respond(ws, event["call_id"], response=None)
    assert (await client.receive_json())["success"]

    await client.send_json_auto_id({
        "type": "calendar/event/update", "entity_id": ENTITY_ID, "uid": "r1",
        "event": {"summary": "Recycling", "dtstart": "2026-12-17T07:00:00+00:00", "dtend": "2026-12-17T08:00:00+00:00"},
    })
    event = (await ws.receive_json())["event"]
    assert event["service"] == "update_event"
    assert event["data"]["uid"] == "r1"
    assert event["data"]["event"]["summary"] == "Recycling"
    assert hass_dt(event["data"]["event"]["dtstart"]) == hass_dt("2026-12-17T07:00:00+00:00")
    await respond(ws, event["call_id"], response=None)
    assert (await client.receive_json())["success"]


@pytest.mark.parametrize(
    "event",
    [
        {"summary": "A"},
        {"summary": "A", "start": "2026-12-19", "end": "2026-12-20T10:00:00+00:00"},
        {"summary": "A", "start": "2026-12-20", "end": "2026-12-19"},
        {"summary": "A", "start": "2026-12-19", "end": "2026-12-20", "status": "maybe"},
        "Bins",
    ],
)
async def test_invalid_events_are_rejected(hass: HomeAssistant, ws, event) -> None:
    msg = await command(ws, "typedaemon/entity/register", unique_id=UID, domain="calendar", ha_properties={"name": "Bins", "event": event})
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get(ENTITY_ID) is None
