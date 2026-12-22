"""To-do lists created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.todo import TodoListEntity
from homeassistant.const import Platform

from .entity import bridge_platform

# The items come as JSON objects (see `bridge_entity_class`)
async_setup_entry = bridge_platform(
    Platform.TODO,
    TodoListEntity,
    services={
        "async_create_todo_item": "create_todo_item",
        "async_update_todo_item": "update_todo_item",
        "async_delete_todo_items": "delete_todo_items",
        "async_move_todo_item": "move_todo_item",
    },
)
