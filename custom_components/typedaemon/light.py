"""Lights created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.light import ColorMode, LightEntity, LightEntityFeature
from homeassistant.const import Platform

from .entity import bridge_platform, flags

COLOR_PROPERTIES = ("hs_color", "xy_color", "rgb_color", "rgbw_color", "rgbww_color")


def color_modes(value):
    """`supported_color_modes`: a list of mode names -> HA's set of ColorMode."""
    if isinstance(value, str):
        raise ValueError("expected a list of color modes")
    return {ColorMode(mode) for mode in value}


async_setup_entry = bridge_platform(
    Platform.LIGHT,
    LightEntity,
    services={"async_turn_on": "turn_on", "async_turn_off": "turn_off"},
    property_types={
        "supported_features": flags(LightEntityFeature),
        "supported_color_modes": color_modes,
        "color_mode": ColorMode,
        # JSON has lists; HA's color conversions want tuples
        **{prop: tuple for prop in COLOR_PROPERTIES},
    },
)
