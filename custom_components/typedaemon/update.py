"""Update entities created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.update import UpdateDeviceClass, UpdateEntity, UpdateEntityFeature
from homeassistant.const import Platform

from .entity import bridge_platform, flags

async_setup_entry = bridge_platform(
    Platform.UPDATE,
    UpdateEntity,
    services={"async_install": "install"},
    property_types={
        "supported_features": flags(UpdateEntityFeature),
        "device_class": UpdateDeviceClass,
    },
    # HA computes it (the integration brand icon); this reads what TypeDaemon sends instead, like HA's MQTT update
    attr_properties=("entity_picture",),
)
