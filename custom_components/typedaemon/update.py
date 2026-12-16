"""Update entities created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.update import UpdateEntity
from homeassistant.const import Platform

from .entity import bridge_platform

async_setup_entry = bridge_platform(
    Platform.UPDATE,
    UpdateEntity,
    services={"async_install": "install"},
    # HA computes it (the integration brand icon); this reads what TypeDaemon sends instead, like HA's MQTT update
    attr_properties=("entity_picture",),
)
