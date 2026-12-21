"""To-do lists through the entity bridge: HA properties in, HA's to-do services forwarded to TypeDaemon."""

import pytest

from homeassistant.components.todo import TodoListEntityFeature
from homeassistant.const import ATTR_SUPPORTED_FEATURES
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceNotSupported

from bridge import call_service, command, forwarded, register_entity, respond

UID = "td-app1-todo-chores"
ENTITY_ID = "todo.app_device_chores"

ITEMS = [
    {"summary": "Mow", "uid": "1", "status": "needs_action", "due": "2026-12-20"},
    {"summary": "Rake", "uid": "2", "status": "completed", "description": "Front yard"},
]
BASE = {"name": "Chores", "todo_items": ITEMS, "supported_features": ["create_todo_item", "set_due_date_on_item"]}
ALL_FEATURES = [
    "create_todo_item", "delete_todo_item", "update_todo_item", "move_todo_item",
    "set_due_date_on_item", "set_due_datetime_on_item", "set_description_on_item",
]


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "todo", UID, {**BASE, **props})
    await hass.async_block_till_done()
    return sub_id


async def get_items(hass: HomeAssistant) -> list[dict]:
    response = await hass.services.async_call(
        "todo", "get_items", {"entity_id": ENTITY_ID}, blocking=True, return_response=True
    )
    return response[ENTITY_ID]["items"]


async def test_state_counts_the_items_needing_action(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    state = hass.states.get(ENTITY_ID)
    assert state.state == "1"
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == (
        TodoListEntityFeature.CREATE_TODO_ITEM | TodoListEntityFeature.SET_DUE_DATE_ON_ITEM
    )
    assert await get_items(hass) == ITEMS


async def test_every_feature(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, supported_features=ALL_FEATURES)
    assert hass.states.get(ENTITY_ID).attributes[ATTR_SUPPORTED_FEATURES] == sum(TodoListEntityFeature)


async def test_datetime_due_with_zone(hass: HomeAssistant, ws) -> None:
    items = [{"summary": "Call", "uid": "1", "status": "needs_action", "due": "2026-12-20T09:30:00.000Z"}]
    await register(hass, ws, todo_items=items)
    assert hass.states.get(ENTITY_ID).state == "1"
    [item] = await get_items(hass)
    assert item["due"].startswith("2026-12-20T09:30:00")


async def test_item_added_in_ha_is_forwarded_as_json(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    call = call_service(hass, "todo", "add_item", ENTITY_ID, item="Sweep", due_date="2026-12-24")
    event = (await ws.receive_json())["event"]
    assert (event["service"], event["data"]) == (
        "create_todo_item",
        {"item": {"summary": "Sweep", "status": "needs_action", "due": "2026-12-24"}},
    )
    # The app adds the item and pushes its list
    items = [*ITEMS, {"summary": "Sweep", "uid": "3", "status": "needs_action", "due": "2026-12-24"}]
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="todo",
        ha_properties={**BASE, "todo_items": items},
    )
    assert msg["success"], msg
    await respond(ws, event["call_id"], response=None)
    await call
    assert hass.states.get(ENTITY_ID).state == "2"


async def test_services_are_forwarded(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, supported_features=ALL_FEATURES)

    call = call_service(hass, "todo", "update_item", ENTITY_ID, item="2", rename="Rake leaves", status="needs_action")
    event = (await ws.receive_json())["event"]
    assert (event["service"], event["data"]) == (
        "update_todo_item",
        {"item": {"summary": "Rake leaves", "uid": "2", "status": "needs_action", "description": "Front yard"}},
    )
    await respond(ws, event["call_id"], response=None)
    await call

    event = await forwarded(hass, ws, "todo", "remove_item", ENTITY_ID, item=["1", "2"])
    assert (event["service"], event["data"]) == ("delete_todo_items", {"uids": ["1", "2"]})


async def test_unsupported_feature_is_refused_by_ha(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    with pytest.raises(ServiceNotSupported):
        await call_service(hass, "todo", "remove_item", ENTITY_ID, item="1")


@pytest.mark.parametrize(
    "items",
    [
        [{"summary": "Mow", "status": "maybe"}],
        [{"summary": "Mow", "colour": "red"}],
        [{"summary": "Mow", "due": "soon"}],
        {"summary": "Mow"},
    ],
)
async def test_invalid_items_are_rejected(hass: HomeAssistant, ws, items) -> None:
    msg = await command(
        ws, "typedaemon/entity/register", unique_id=UID, domain="todo",
        ha_properties={**BASE, "todo_items": items},
    )
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get(ENTITY_ID) is None
