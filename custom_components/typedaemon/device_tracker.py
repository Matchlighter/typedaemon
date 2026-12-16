"""Device trackers created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.device_tracker import SourceType, TrackerEntity
from homeassistant.const import Platform

from .entity import bridge_platform

# `TrackerEntity` (GPS/zone based, like HA's MQTT device tracker), not `BaseTrackerEntity`
async_setup_entry = bridge_platform(
    Platform.DEVICE_TRACKER,
    TrackerEntity,
    services={},
    property_types={"source_type": SourceType},
)
