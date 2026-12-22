"""Times created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.time import TimeEntity
from homeassistant.const import Platform

from .entity import bridge_platform

# native_value is parsed from ISO 8601 by domain_property_types
async_setup_entry = bridge_platform(Platform.TIME, TimeEntity, services={"async_set_value": "set_value"})
