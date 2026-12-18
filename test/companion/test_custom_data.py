"""Custom entities whose data HA reads through dataclass properties and methods: to-do lists and calendars."""

import pytest

from homeassistant.const import STATE_OFF, STATE_ON
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util.dt import parse_datetime as hass_dt

from bridge import call_service, command, register_entity, respond

TODO_UID, TODO_ID = "td-app1-todo-chores", "todo.app_device_chores"
CALENDAR_UID, CALENDAR_ID = "td-app1-calendar-bins", "calendar.app_device_bins"

ITEMS = [
    {"summary": "Mow", "uid": "1", "status": "needs_action", "due": "2026-12-20"},
    {"summary": "Rake", "uid": "2", "status": "completed", "description": "Front yard"},
]


async def register_todo(hass: HomeAssistant, ws, items=ITEMS) -> None:
    await register_entity(
        ws,
        "todo",
        TODO_UID,
        {"name": "Chores", "todo_items": items, "supported_features": ["create_todo_item", "set_due_date_on_item"]},
        services=["create_todo_item"],
    )
    await hass.async_block_till_done()


async def test_todo_list_items_come_from_properties(hass: HomeAssistant, ws) -> None:
    await register_todo(hass, ws)
    assert hass.states.get(TODO_ID).state == "1"  # incomplete items
    response = await hass.services.async_call(
        "todo", "get_items", {"entity_id": TODO_ID}, blocking=True, return_response=True
    )
    assert response[TODO_ID]["items"] == [
        {"summary": "Mow", "uid": "1", "status": "needs_action", "due": "2026-12-20"},
        {"summary": "Rake", "uid": "2", "status": "completed", "description": "Front yard"},
    ]


async def test_item_added_in_ha_is_forwarded_as_json(hass: HomeAssistant, ws) -> None:
    await register_todo(hass, ws)
    call = call_service(hass, "todo", "add_item", TODO_ID, item="Sweep", due_date="2026-12-24")
    event = (await ws.receive_json())["event"]
    assert (event["service"], event["data"]) == (
        "create_todo_item",
        {"item": {"summary": "Sweep", "status": "needs_action", "due": "2026-12-24"}},
    )
    # The app adds the item and pushes its list
    items = [*ITEMS, {"summary": "Sweep", "uid": "3", "status": "needs_action", "due": "2026-12-24"}]
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=TODO_UID, domain="todo",
        ha_properties={"name": "Chores", "todo_items": items, "supported_features": ["create_todo_item"]},
    )
    assert msg["success"], msg
    await respond(ws, event["call_id"], response=None)
    await call
    assert hass.states.get(TODO_ID).state == "2"


@pytest.mark.parametrize(
    "items",
    [
        [{"summary": "Mow", "status": "maybe"}],
        [{"summary": "Mow", "colour": "red"}],
        [{"summary": "Mow", "due": "soon"}],
        {"summary": "Mow"},
    ],
)
async def test_invalid_todo_items_are_rejected(hass: HomeAssistant, ws, items) -> None:
    msg = await command(
        ws, "typedaemon/entity/register", unique_id=TODO_UID, domain="todo",
        ha_properties={"name": "Chores", "todo_items": items}, services=[],
    )
    assert msg["error"]["code"] == "invalid_format"


async def register_calendar(hass: HomeAssistant, ws, **props) -> None:
    await register_entity(ws, "calendar", CALENDAR_UID, {"name": "Bins", **props}, services=["get_events"])
    await hass.async_block_till_done()


async def test_calendar_state_comes_from_the_event_property(hass: HomeAssistant, ws) -> None:
    await register_calendar(hass, ws)
    assert hass.states.get(CALENDAR_ID).state == STATE_OFF  # no event: HA's own default is to raise

    await register_calendar(
        hass, ws, event={"summary": "Recycling", "start": "2000-01-01T00:00:00+00:00", "end": "2100-01-01T00:00:00+00:00"}
    )
    state = hass.states.get(CALENDAR_ID)
    assert state.state == STATE_ON
    assert state.attributes["message"] == "Recycling"


async def test_calendar_returns_the_apps_events_for_a_range(hass: HomeAssistant, ws) -> None:
    await register_calendar(hass, ws)
    call = hass.async_create_task(
        hass.services.async_call(
            "calendar",
            "get_events",
            {
                "entity_id": CALENDAR_ID,
                "start_date_time": "2026-12-16T00:00:00+00:00",
                "end_date_time": "2026-12-23T00:00:00+00:00",
            },
            blocking=True,
            return_response=True,
        )
    )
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
            {"summary": "Garden waste", "start": "2026-12-19", "end": "2026-12-20", "location": "Kerb"},
        ],
    )
    events = (await call)[CALENDAR_ID]["events"]
    assert [(e["summary"], e.get("location")) for e in events] == [("Recycling", None), ("Garden waste", "Kerb")]
    assert hass_dt(events[0]["start"]) == hass_dt("2026-12-17T07:00:00+00:00")
    assert (events[1]["start"], events[1]["end"]) == ("2026-12-19", "2026-12-20")


async def test_invalid_events_fail_the_call(hass: HomeAssistant, ws) -> None:
    await register_calendar(hass, ws)
    call = hass.async_create_task(
        hass.services.async_call(
            "calendar", "get_events", {"entity_id": CALENDAR_ID, "duration": {"days": 1}},
            blocking=True, return_response=True,
        )
    )
    event = (await ws.receive_json())["event"]
    await respond(ws, event["call_id"], response=[{"summary": "No start"}])
    with pytest.raises(HomeAssistantError, match="get_events"):
        await call
