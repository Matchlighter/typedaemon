"""Water heaters created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.water_heater import WaterHeaterEntity, WaterHeaterEntityFeature
from homeassistant.const import Platform

from .entity import SystemTemperatureUnit, bridge_platform, flags, temperature_unit_type

async_setup_entry = bridge_platform(
    Platform.WATER_HEATER,
    WaterHeaterEntity,
    services={
        "async_turn_on": "turn_on",
        "async_turn_off": "turn_off",
        # A temperature and optionally a mode; TypeDaemon splits it like HA's MQTT water heater does
        "async_set_temperature": "set_temperature",
        "async_set_operation_mode": "set_mode",
    },
    property_types={
        "supported_features": flags(WaterHeaterEntityFeature),
        "temperature_unit": temperature_unit_type,
    },
    mixins=(SystemTemperatureUnit,),
)
