"""Custom entities whose data HA reads through dataclass properties and methods (the generic dataclass conversion).

Typed to-do lists and calendars: test_todo.py, test_calendar.py."""

from homeassistant.const import STATE_OFF, STATE_ON
from homeassistant.core import HomeAssistant
from homeassistant.util.dt import parse_datetime as hass_dt

from bridge import forwarded, register_entity, respond

CALENDAR_UID, CALENDAR_ID = "td-app1-calendar-bins", "calendar.app_device_bins"


async def test_custom_entity_converts_a_property_holding_a_list_of_dataclasses(hass: HomeAssistant, ws) -> None:
    """A custom entity of a domain with a dataclass-list property (to-do items) converts it, and forwards the
    service arguments as JSON. (Typed to-do lists: test_todo.py.)"""
    items = [{"summary": "Mow", "uid": "1", "status": "needs_action", "due": "2026-12-20"}]
    await register_entity(
        ws, "todo", "td-app1-todo-custom", {"name": "Custom", "todo_items": items, "supported_features": ["create_todo_item", "set_due_date_on_item"]},
        services=["create_todo_item"],
    )
    await hass.async_block_till_done()
    response = await hass.services.async_call(
        "todo", "get_items", {"entity_id": "todo.app_device_custom"}, blocking=True, return_response=True
    )
    assert response["todo.app_device_custom"]["items"] == items
    event = await forwarded(hass, ws, "todo", "add_item", "todo.app_device_custom", item="Sweep", due_date="2026-12-24")
    assert (event["service"], event["data"]) == (
        "create_todo_item",
        {"item": {"summary": "Sweep", "status": "needs_action", "due": "2026-12-24"}},
    )


async def register_calendar(hass: HomeAssistant, ws, **props) -> None:
    await register_entity(ws, "calendar", CALENDAR_UID, {"name": "Bins", **props}, services=["get_events"])
    await hass.async_block_till_done()


async def test_custom_entity_state_comes_from_a_property_HA_does_not_read_from_attr_from_the_event_property(hass: HomeAssistant, ws) -> None:
    await register_calendar(hass, ws)
    assert hass.states.get(CALENDAR_ID).state == STATE_OFF  # no event: HA's own default is to raise

    await register_calendar(
        hass, ws, event={"summary": "Recycling", "start": "2000-01-01T00:00:00+00:00", "end": "2100-01-01T00:00:00+00:00"}
    )
    state = hass.states.get(CALENDAR_ID)
    assert state.state == STATE_ON
    assert state.attributes["message"] == "Recycling"


async def test_custom_entity_returns_the_apps_data_of_a_method_converted_to_its_return_type(hass: HomeAssistant, ws) -> None:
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
