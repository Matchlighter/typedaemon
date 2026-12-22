"""Calendars created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.calendar import CalendarEntity
from homeassistant.const import Platform

from .entity import bridge_platform

# The event comes as a JSON object, and is read from `_attr_event`, which HA's class doesn't (see `bridge_entity_class`).
# HA's class schedules its own state updates for the event's start and end.
async_setup_entry = bridge_platform(
    Platform.CALENDAR,
    CalendarEntity,
    services={
        "async_get_events": "get_events",
        "async_create_event": "create_event",
        "async_update_event": "update_event",
        "async_delete_event": "delete_event",
    },
)
