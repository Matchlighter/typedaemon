"""Climate entities created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.climate import (
    ClimateEntity,
    ClimateEntityFeature,
    HVACAction,
    HVACMode,
)
from homeassistant.const import Platform

from .entity import SystemTemperatureUnit, bridge_platform, enum_list, flags, temperature_unit_type

async_setup_entry = bridge_platform(
    Platform.CLIMATE,
    ClimateEntity,
    services={
        "async_turn_on": "turn_on",
        "async_turn_off": "turn_off",
        # One HA call for a mode and up to three setpoints; TypeDaemon splits it like HA's MQTT climate does
        "async_set_temperature": "set_temperature",
        "async_set_hvac_mode": "set_mode",
        "async_set_humidity": "set_target_humidity",
        "async_set_fan_mode": "set_fan_mode",
        "async_set_swing_mode": "set_swing_mode",
        "async_set_preset_mode": "set_preset_mode",
    },
    property_types={
        "supported_features": flags(ClimateEntityFeature),
        "hvac_mode": HVACMode,
        "hvac_modes": enum_list(HVACMode),
        "hvac_action": HVACAction,
        "temperature_unit": temperature_unit_type,
    },
    mixins=(SystemTemperatureUnit,),
)
