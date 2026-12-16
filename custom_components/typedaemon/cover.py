"""Covers created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.cover import CoverDeviceClass, CoverEntity, CoverEntityFeature
from homeassistant.const import Platform

from .entity import bridge_platform, flags

async_setup_entry = bridge_platform(
    Platform.COVER,
    CoverEntity,
    services={
        "async_open_cover": "open",
        "async_close_cover": "close",
        "async_stop_cover": "stop",
        "async_set_cover_position": "set_position",
        # TypeDaemon turns these into set_tilt with the configured open/closed tilt value
        "async_open_cover_tilt": "open_tilt",
        "async_close_cover_tilt": "close_tilt",
        "async_set_cover_tilt_position": "set_tilt",
        "async_stop_cover_tilt": "stop_tilt",
    },
    property_types={
        "supported_features": flags(CoverEntityFeature),
        "device_class": CoverDeviceClass,
    },
)
