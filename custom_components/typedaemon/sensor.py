"""Sensors created by TypeDaemon through the entity bridge (see entity.py)."""

from __future__ import annotations

from typing import Any

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity, SensorStateClass
from homeassistant.const import Platform
from homeassistant.util import dt as dt_util

from .entity import InvalidProperties, bridge_platform, datetime_type


class SensorMixin:
    """Sensor behaviour of TypeDaemon's sensors on top of HA's `SensorEntity`."""

    @classmethod
    def coerce_properties(cls, properties: dict[str, Any]) -> dict[str, Any]:
        """Also turn the ISO string TypeDaemon sends as the value of date/timestamp sensors into a date/datetime."""
        coerced = super().coerce_properties(properties)
        value = coerced.get("native_value")
        if not isinstance(value, str):
            return coerced
        device_class = coerced.get("device_class")
        if device_class == SensorDeviceClass.TIMESTAMP:
            parsed = dt_util.parse_datetime(value)
        elif device_class == SensorDeviceClass.DATE:
            parsed = dt_util.parse_date(value[:10])
        else:
            return coerced
        if parsed is None:
            raise InvalidProperties(f"Invalid native_value: '{value}' is not a {device_class} (ISO 8601 expected)")
        coerced["native_value"] = parsed
        return coerced


async_setup_entry = bridge_platform(
    Platform.SENSOR,
    SensorEntity,
    services={},
    property_types={
        "device_class": SensorDeviceClass,
        "state_class": SensorStateClass,
        "last_reset": datetime_type,
    },
    mixins=(SensorMixin,),
)
